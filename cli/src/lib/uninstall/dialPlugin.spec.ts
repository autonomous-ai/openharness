/**
 * The uninstall's plugin step against a fake `claude` and a fake `codex`, each in throwaway homes: runs that answer as
 * Claude Code 2.1.332 and codex-cli 0.172.0 do, change what those change in the home they are pointed at, and record
 * each call with that home. Homes that share `plugins/` share what is installed, as an Orca account's do. The real
 * `claude` and `codex`, ~/.claude and ~/.codex are never touched.
 */
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDialCodexPluginSetup } from '../../cable/dialCodexPluginSetup.js'
import { createDialPluginSetup } from '../../cable/dialPluginSetup.js'
import { harnessPath } from '../../config/harnessHome.js'
import { runDeviceCommand } from '../../deviceClaude/command.js'
import type { ClaudeAnswer, ClaudePluginFiles, ClaudeRun } from '../../devices/claudePlugin.js'
import { installedRoot, type CodexRun } from '../../devices/codexPlugin.js'
import * as trust from '../../devices/codexPluginTrust.js'
import { DIAL_SKILLS, DIAL_SKILL_NAMES } from '../../devices/dialSkill.js'
import * as records from '../../devices/dialSkillFiles.js'
import { DIAL_SETUP_FILE, DIAL_SKILL_FILE, readPluginHomes, readRemoved, readSetup, readWritten, writePluginHomes, writeRemoved, writeSetup, type DialEngine, type DialSetupRecord } from '../../devices/dialSkillFiles.js'
import { recordRunning } from '../../testing/engineRunRecord.js'
import { engineRuns, type EngineHold } from '../engineRuns.js'
import { DIAL_PLUGIN_STEP_MS, removeDialPlugin, type DialPluginDeps, type DialPluginRemoval } from './dialPlugin.js'

// Copies of the modules, so a test can fail the trust records' removal, and one read of the records.
vi.mock('../../devices/codexPluginTrust.js', async (original) => ({ ...await original<object>() }))
vi.mock('../../devices/dialSkillFiles.js', async (original) => ({ ...await original<object>() }))

const onWindows = process.platform === 'win32'
const PLUGIN = 'harness-device@openharness'
const LIST = 'plugin list --json'
const MARKETPLACES = 'plugin marketplace list --json'
const UNINSTALL = `plugin uninstall ${PLUGIN} --scope user`
const DISABLE = `plugin disable ${PLUGIN} --scope user`
const REMOVE = `plugin remove ${PLUGIN}`
const MARKETPLACE_REMOVE = 'plugin marketplace remove openharness'
const VERSION = '0.7.3'
const LATER = '0.7.4'
const GITHUB = { source: 'github', repo: 'autonomous-ai/openharness' }
const OWN_GIT = '[marketplaces.openharness]\nsource_type = "git"\nsource = "https://github.com/autonomous-ai/openharness.git"\n'
const table = (id: string, enabled = true): string => `[plugins."${id}"]\nenabled = ${enabled}\n`
const TRUST = `[hooks.state."${PLUGIN}:hooks/codex.json:permission_request:0:0"]\ntrusted_hash = "sha256:aa"\ntrusted_content_hash = "sha256:bb"\n`
const OTHER_TRUST = '[hooks.state."other@mine:hooks.json:stop:0:0"]\ntrusted_hash = "sha256:cc"\n'
/** An older release's skill: Harness's marker line, other text. */
const OLD_SKILL = DIAL_SKILLS.claude.replace('The person has a Harness dial', 'You have a Harness dial')
const FILES: ClaudePluginFiles = {
  files: {
    '.claude-plugin/marketplace.json': '{"name":"openharness"}\n',
    'plugins/harness-device/hooks/codex.json': '{"hooks":{"PermissionRequest":[{"matcher":"*","hooks":[{"type":"command","command":"fixture","timeout":5}]}]}}\n',
    'plugins/harness-device/hooks/asked': '#!/bin/sh\n',
  },
  executable: ['plugins/harness-device/hooks/asked'],
}

type Answer = Partial<ClaudeAnswer>
type Settings = { enabledPlugins?: Record<string, boolean>; extraKnownMarketplaces?: Record<string, { source: Record<string, string> }> }

const cleanup: Array<() => void> = []
let root = ''
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'dial-uninstall-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  root = realpathSync.native(dir)
  // Windows judges a skills folder by the profile it is in.
  vi.stubEnv('USERPROFILE', root)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const step of cleanup.splice(0).reverse()) step()
})

const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'))
const textOf = (path: string): string | null => existsSync(path) ? readFileSync(path, 'utf8') : null

function rig(over: Partial<DialPluginDeps> = {}) {
  const at = (...names: string[]): string => join(root, ...names)
  const [dataDir, folder, claudeHome, codexHome] = [at('data'), at('harness', 'claude-marketplace'), at('.claude'), at('.codex')]
  for (const dir of [dataDir, folder, claudeHome, codexHome]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  /** Each call, as `<engine> <home>: <arguments>`. */
  const calls: string[] = []
  const timeouts: number[] = []
  /** How long each call waits for its engine's turn. */
  const waits: Array<number | undefined> = []
  /** What each engine's turn was found to be, free where it says nothing, and each ask of it. */
  const turns: Partial<Record<DialEngine, EngineHold>> = {}
  const holds: Array<[DialEngine, number]> = []
  /** Each home an engine was looked for in, as `<engine> <home>`. */
  const looked: string[] = []
  /** How many calls there were each time the step said that it starts. */
  const started: number[] = []
  /** A call's answer in place of what it does, by the call as [calls] holds it. */
  const answers = new Map<string, Answer | Error>()
  const missing = new Set<DialEngine>()
  const state = { now: 0, /** Sees each call before it is answered. */ on: (_call: string): void => {} }
  const tildify = (path: string): string => path.startsWith(root) ? `~${path.slice(root.length).split(sep).join('/')}` : path

  const asked = (engine: DialEngine, home: string, args: string[], timeoutMs: number, waitMs?: number): Answer | null => {
    const call = `${engine} ${tildify(home)}: ${args.join(' ')}`
    calls.push(call)
    timeouts.push(timeoutMs)
    waits.push(waitMs)
    state.on(call)
    const answer = answers.get(call)
    if (answer instanceof Error) throw answer
    return answer ?? null
  }
  const reply = (stdout = ''): ClaudeAnswer => ({ code: 0, stdout, stderr: '' })
  const failed = (answer: Answer): ClaudeAnswer => ({ code: 1, stdout: '', stderr: `Error: ${root}/secret is read-only\n`, ...answer })

  const settingsFile = (home: string): string => join(home, 'settings.json')
  const settings = (home: string): Settings => existsSync(settingsFile(home)) ? json(settingsFile(home)) as Settings : {}
  const installedFile = (home: string): string => join(home, 'plugins', 'installed.json')
  const installed = (home: string): string[] => existsSync(installedFile(home)) ? json(installedFile(home)) as string[] : []
  const change = (home: string, edit: (now: Required<Settings>) => void): void => {
    const now = { enabledPlugins: {}, extraKnownMarketplaces: {}, ...settings(home) }
    edit(now)
    writeFileSync(settingsFile(home), JSON.stringify(now))
  }
  const install = (home: string, ids: string[]): void => {
    mkdirSync(join(home, 'plugins'), { recursive: true })
    writeFileSync(installedFile(home), JSON.stringify(ids))
  }
  const claudeIn = (home: string): ClaudeRun => async (args, timeoutMs, waitMs) => {
    const answer = asked('claude', home, args, timeoutMs, waitMs)
    if (answer) return failed(answer)
    const call = args.join(' ')
    if (call === '--version') return reply('2.1.332 (Claude Code)\n')
    if (call === LIST) return reply(JSON.stringify(installed(home).map((id) => ({ id, scope: 'user', enabled: settings(home).enabledPlugins?.[id] === true, version: '1' }))))
    if (call === MARKETPLACES) {
      return reply(JSON.stringify(Object.entries(settings(home).extraKnownMarketplaces ?? {}).map(([name, { source }]) => ({ name, ...source }))))
    }
    if (call === `plugin marketplace add ${folder}`) change(home, (now) => { now.extraKnownMarketplaces.openharness = { source: { source: 'directory', path: folder } } })
    if (call === MARKETPLACE_REMOVE) change(home, (now) => { delete now.extraKnownMarketplaces.openharness })
    if (call === `plugin install ${PLUGIN} --scope user`) {
      install(home, [...installed(home), PLUGIN])
      change(home, (now) => { now.enabledPlugins[PLUGIN] = true })
    }
    if (call === UNINSTALL) {
      install(home, installed(home).filter((id) => id !== PLUGIN))
      change(home, (now) => { delete now.enabledPlugins[PLUGIN] })
    }
    if (call === DISABLE) change(home, (now) => { now.enabledPlugins[PLUGIN] = false })
    return reply()
  }

  const configFile = (home: string): string => join(home, 'config.toml')
  const config = (home: string): string => textOf(configFile(home)) ?? ''
  const codexIn = (home: string): CodexRun => async (args, timeoutMs, waitMs) => {
    const answer = asked('codex', home, args, timeoutMs, waitMs)
    if (answer) return failed(answer)
    const call = args.join(' ')
    const write = (text: string): void => writeFileSync(configFile(home), text)
    if (call === '--version') return reply('codex-cli 0.172.0\n')
    if (call === `plugin marketplace add ${folder}`) write(`${config(home)}${harnessToml()}`)
    if (call === `plugin add ${PLUGIN} --json`) {
      cpSync(join(folder, 'plugins', 'harness-device'), installedRoot(home), { recursive: true })
      write(`${config(home)}${table(PLUGIN)}`)
      return reply(JSON.stringify({ installedPath: installedRoot(home) }))
    }
    if (call === REMOVE) write(config(home).replace(table(PLUGIN), '').replace(table(PLUGIN, false), ''))
    if (call === MARKETPLACE_REMOVE) write(config(home).replace(harnessToml(), ''))
    return reply()
  }
  const harnessToml = (): string => `[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(folder)}\n`

  const find = <Run>(engine: DialEngine, home: string, run: (home: string) => Run): Run | null => {
    looked.push(`${engine} ${tildify(home)}`)
    return missing.has(engine) ? null : run(home)
  }
  const deps: DialPluginDeps = {
    platform: 'darwin', dataDir, folder, claudeHome, codexHome, tildify,
    claudeIn: async (home) => find('claude', home, claudeIn), codexIn: async (home) => find('codex', home, codexIn),
    hold: async (engine, waitMs) => {
      holds.push([engine, waitMs])
      return turns[engine] ?? null
    },
    // The record as [turns] has it.
    running: async (engine) => {
      const turn = turns[engine]
      if (turn && 'unrecorded' in turn) throw new Error(turn.unrecorded)
      return turn ? [turn.busy] : []
    },
    starting: () => { started.push(calls.length) }, now: () => state.now, ...over,
  }

  /** A Claude Code home with the plugin installed, on or off, from Harness's marketplace folder or another [source],
   *  and [others] beside it. */
  const claude = (home: string, { on = true, source = { source: 'directory', path: folder }, others = [] }: { on?: boolean; source?: Record<string, string> | null; others?: string[] } = {}): string => {
    mkdirSync(home, { recursive: true })
    install(home, [PLUGIN, ...others])
    change(home, (now) => {
      now.enabledPlugins[PLUGIN] = on
      for (const id of others) now.enabledPlugins[id] = true
      if (source) now.extraKnownMarketplaces.openharness = { source }
    })
    return home
  }
  /** An Orca account's Claude Code home: its `plugins/` the default home's. */
  const orca = (name: string, on = true): string => {
    const home = at(name)
    mkdirSync(home)
    mkdirSync(join(claudeHome, 'plugins'), { recursive: true })
    symlinkSync(join(claudeHome, 'plugins'), join(home, 'plugins'), 'junction')
    change(home, (now) => { now.enabledPlugins[PLUGIN] = on })
    return home
  }
  /** A Codex home whose config.toml is [text]. */
  const codex = (home: string, text: string): string => {
    mkdirSync(home, { recursive: true })
    writeFileSync(configFile(home), text)
    return home
  }
  /** [text] as the dial skill in [home]'s `skills/`, under [name], whose path is the answer. */
  const skill = (home: string, text = DIAL_SKILLS.claude, name = 'dial'): string => {
    mkdirSync(join(home, 'skills', name), { recursive: true, mode: 0o700 })
    writeFileSync(join(home, 'skills', name, 'SKILL.md'), text)
    return join(home, 'skills')
  }
  const setup = (record: Partial<DialSetupRecord>): void => {
    expect(writeSetup(dataDir, { dial: true, homes: { claude: [], codex: [] }, pluginHomes: [], ...record })).toBeUndefined()
  }
  const marks = (): unknown => {
    const file = join(dataDir, DIAL_SKILL_FILE)
    try {
      return (json(file) as { removed?: unknown }).removed
    } catch {
      return undefined
    }
  }
  /** One run, whatever it does leaving the person's removals as they were. */
  const run = async (keepData = false): Promise<DialPluginRemoval> => {
    const before = JSON.stringify(marks())
    const removal = await removeDialPlugin(deps, { keepData })
    expect(JSON.stringify(marks())).toBe(before)
    return removal
  }
  /** The calls that change something. */
  const changes = (): string[] => calls.filter((call) => !/: (--version|plugin (marketplace )?list --json)$/.test(call))
  return { at, dataDir, folder, claudeHome, codexHome, calls, changes, timeouts, waits, turns, holds, looked, started, answers, missing, state, deps, settings, change, config, configFile, harnessToml, claude, orca, codex, skill, setup, run }
}
type Rig = ReturnType<typeof rig>

const NOTHING: DialPluginRemoval = { done: [], notes: [], problems: [] }
const CLAUDE_OUT = 'removed the Harness Device plugin from Claude Code'
const CLAUDE_MARKETPLACE_OUT = "removed Harness's plugin marketplace from Claude Code"
const CLAUDE_MARKETPLACE_KEPT = "kept Harness's plugin marketplace in Claude Code: another plugin comes from it, but its folder goes with Harness"
const CODEX_OUT = 'removed the Harness Device plugin from Codex'
const CODEX_TRUST_OUT = "removed Codex's trust records of the Harness Device plugin from ~/.codex/config.toml"
const CODEX_MARKETPLACE_OUT = "removed Harness's plugin marketplace from Codex"
const ORCA_STAYS_OFF = 'Claude Code in Orca accounts stays off after a later install: `harness device claude enable` turns it back on'
const CLAUDE_COMMAND = `claude plugin uninstall ${PLUGIN}`
const CODEX_COMMAND = `codex plugin remove ${PLUGIN}`
const claudeLeft = (reason: string): string => `Harness could not take the Harness Device plugin out of Claude Code (${reason}): run \`${CLAUDE_COMMAND}\` from your home folder`
const codexLeft = (reason: string): string => `Harness could not take the Harness Device plugin out of Codex (${reason}): run \`${CODEX_COMMAND}\``

describe('Claude Code', () => {
  it('on: uninstalled, then the marketplace, each call bounded as `disable` bounds it', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    r.setup({ plugin: VERSION })
    expect(await r.run()).toEqual({ ...NOTHING, done: [CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT] })
    expect(r.changes()).toEqual([`claude ~/.claude: ${UNINSTALL}`, `claude ~/.claude: ${MARKETPLACE_REMOVE}`])
    expect(r.settings(r.claudeHome)).toEqual({ enabledPlugins: {}, extraKnownMarketplaces: {} })
    expect(new Set(r.timeouts)).toEqual(new Set([15_000]))
  })

  it.each([true, false])('turned off by the person: uninstalled all the same (recorded %s)', async (recorded) => {
    const r = rig()
    r.claude(r.claudeHome, { on: false })
    r.setup(recorded ? { plugin: VERSION } : {})
    expect(await r.run()).toEqual({ ...NOTHING, done: [CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT] })
  })

  it.each([false, true])('absent: neither engine is looked for nor run, whatever the records hold, but for Harness\'s own marketplace (keepData %s)', async (keepData) => {
    const r = rig()
    const orca = r.orca('orca', false)
    r.setup({ plugin: VERSION, pluginHomes: [orca], codexPlugin: { [r.codexHome]: VERSION } })
    expect(await r.run(keepData)).toEqual(NOTHING)
    for (const source of [GITHUB, { source: 'directory', path: tmpdir() }]) {
      r.change(r.claudeHome, (now) => { now.extraKnownMarketplaces.openharness = { source } })
      r.codex(r.codexHome, OWN_GIT + TRUST)
      expect(await r.run(keepData)).toEqual(NOTHING)
    }
    // Never in a home that shares the default's plugins.
    r.change(orca, (now) => { now.extraKnownMarketplaces.openharness = { source: { source: 'directory', path: r.folder } } })
    expect(await r.run(keepData)).toEqual(NOTHING)
    expect([r.calls, r.looked]).toEqual([[], []])
  })

  // `harness device claude disable` uninstalls the plugin and keeps the marketplace.
  it.each([false, true])('absent, the settings naming Harness\'s folder: the trust records and the marketplace go, and a second run starts nothing (keepData %s)', async (keepData) => {
    const r = rig()
    const [work, linked] = [r.at('work'), r.at('linked-folder')]
    mkdirSync(work)
    symlinkSync(r.folder, linked, 'junction')
    for (const [home, path] of [[r.claudeHome, r.folder], [work, linked]]) {
      r.change(home, (now) => { now.extraKnownMarketplaces = { other: { source: GITHUB }, openharness: { source: { source: 'directory', path } } } })
    }
    r.setup({ pluginHomes: [work] })
    writeRemoved(r.dataDir, 'claude', true)
    expect(await r.run(keepData)).toEqual({ ...NOTHING, done: [CLAUDE_MARKETPLACE_OUT, `${CLAUDE_MARKETPLACE_OUT} in ~/work`] })
    expect(r.changes()).toEqual([`claude ~/.claude: ${MARKETPLACE_REMOVE}`, `claude ~/work: ${MARKETPLACE_REMOVE}`])
    for (const home of [r.claudeHome, work]) expect(r.settings(home).extraKnownMarketplaces).toEqual({ other: { source: GITHUB } })
    r.calls.length = r.looked.length = 0
    expect(await r.run(keepData)).toEqual(NOTHING)
    expect([r.calls, r.looked]).toEqual([[], []])
  })

  it('absent, its marketplace not taken out: nothing to say with no claude, a problem with one that fails or once the time is up', async () => {
    const r = rig()
    r.change(r.claudeHome, (now) => { now.extraKnownMarketplaces.openharness = { source: { source: 'directory', path: r.folder } } })
    r.missing.add('claude')
    expect(await r.run()).toEqual(NOTHING)
    r.missing.clear()
    const left = (reason: string) => `Harness could not take its plugin marketplace out of Claude Code (${reason}): run \`claude plugin marketplace remove openharness\` from your home folder`
    r.answers.set(`claude ~/.claude: ${MARKETPLACE_REMOVE}`, { code: 1 })
    expect(await r.run()).toEqual({ ...NOTHING, problems: [left('exit 1')] })
    const calls = r.calls.length
    let asked = 0
    r.deps.now = () => asked++ === 0 ? 0 : DIAL_PLUGIN_STEP_MS
    expect(await r.run()).toEqual({ ...NOTHING, problems: [left('timeout')] })
    expect(r.calls).toHaveLength(calls)
  })

  // Harness added the GitHub marketplace itself before it carried its own (638248490b).
  it.each<[string, (r: Rig) => void]>([
    ['the plugin\'s version in dial-setup.json', (r) => r.setup({ plugin: VERSION })],
    ['its own skills folder in dial-skill.json', (r) => writeRemoved(r.dataDir, 'claude', false, [r.skill(r.claudeHome, 'mine\n')])],
    ['its own skills folder through a link in dial-skill.json', (r) => {
      writeRemoved(r.dataDir, 'claude', false, [r.skill(r.at('dotfiles'), 'mine\n')])
      symlinkSync(r.at('dotfiles', 'skills'), join(r.claudeHome, 'skills'), 'junction')
    }],
    ['an Orca list that names it', (r) => writePluginHomes(r.dataDir, [r.claudeHome])],
  ])('recorded by %s: out though its marketplace is GitHub\'s, and that marketplace stays', async (_, record) => {
    const r = rig()
    r.claude(r.claudeHome, { source: GITHUB })
    record(r)
    expect(await r.run()).toEqual({ ...NOTHING, done: [CLAUDE_OUT] })
    expect(r.changes()).toEqual([`claude ~/.claude: ${UNINSTALL}`])
    expect(r.settings(r.claudeHome).extraKnownMarketplaces).toEqual({ openharness: { source: GITHUB } })
  })

  // A skills folder in dial-setup.json only says where to look: the devices write the skill into homes whose plugin is
  // the person's own.
  it.each<[string, (r: Rig) => void]>([
    ['its own skills folder in dial-setup.json', (r) => r.setup({ homes: { claude: [r.skill(r.claudeHome, 'mine\n')], codex: [] } })],
    ['another home\'s skills folder in dial-skill.json', (r) => writeRemoved(r.dataDir, 'claude', false, [r.skill(r.at('work'), 'mine\n')])],
    ['a skills folder in dial-skill.json it no longer has', (r) => writeRemoved(r.dataDir, 'claude', false, [join(r.claudeHome, 'skills')])],
    ['its own skills folder in dial-skill.json as Codex\'s', (r) => writeRemoved(r.dataDir, 'codex', false, [r.skill(r.claudeHome, 'mine\n')])],
    ['another home in an Orca list', (r) => writePluginHomes(r.dataDir, [r.orca('orca', false)])],
    ['a Codex home', (r) => r.setup({ codexPlugin: { [r.codexHome]: VERSION } })],
  ])('%s is no record of the plugin: the person\'s own is kept and said, Harness\'s is out', async (_, record) => {
    const r = rig()
    r.claude(r.claudeHome, { source: GITHUB })
    record(r)
    expect(await r.run()).toEqual({ ...NOTHING, notes: ['kept the Harness Device plugin in Claude Code: you added it yourself'] })
    expect(r.changes()).toEqual([])
    r.change(r.claudeHome, (now) => { now.extraKnownMarketplaces.openharness = { source: { source: 'directory', path: r.folder } } })
    expect(await r.run()).toEqual({ ...NOTHING, done: [CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT] })
  })

  it('a moved home named by its skills folder alone: recorded by dial-skill.json, and by its marketplace for dial-setup.json', async () => {
    const r = rig()
    const [command, service] = [r.claude(r.at('command'), { source: GITHUB }), r.claude(r.at('service'), { source: GITHUB })]
    const skills = [command, service].map((home) => r.skill(home, 'mine\n'))
    r.setup({ homes: { claude: [skills[1]], codex: [] } })
    writeRemoved(r.dataDir, 'claude', false, [skills[0]])
    expect(await r.run()).toEqual({ ...NOTHING, done: [`${CLAUDE_OUT} in ~/command`], notes: ['kept the Harness Device plugin in Claude Code in ~/service: you added it yourself'] })
    expect(r.changes()).toEqual([`claude ~/command: ${UNINSTALL}`])
  })

  // Its files are the default's, so whose they are is the same for both: one kept on would name files that are gone.
  it.each<[string, Partial<DialSetupRecord>, string[], string[]]>([
    ['recorded in the default home: off there first, whatever names it', { plugin: VERSION }, ['turned the Harness Device plugin off in ~/orca', CLAUDE_OUT], [ORCA_STAYS_OFF]],
    ['recorded in neither: kept and said in both', {}, [], ['kept the Harness Device plugin in Claude Code in ~/orca: you added it yourself', 'kept the Harness Device plugin in Claude Code: you added it yourself']],
  ])('a home that shares the default\'s plugins, known by its skills folder alone, %s', async (_, record, done, notes) => {
    const r = rig()
    r.claude(r.claudeHome, { source: GITHUB })
    const orca = r.orca('orca')
    r.change(orca, (now) => { now.extraKnownMarketplaces.openharness = { source: GITHUB } })
    r.setup({ ...record, homes: { claude: [r.skill(orca, 'mine\n')], codex: [] } })
    expect(await r.run()).toEqual({ ...NOTHING, done, notes })
  })

  it('not recorded, from Harness\'s own folder: out', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    expect(await r.run()).toEqual({ ...NOTHING, done: [CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT] })
  })

  it.each([['the person\'s own', GITHUB], ['another folder', { source: 'directory', path: tmpdir() }], ['none', null]])('not recorded, its marketplace %s: kept and said', async (_, source) => {
    const r = rig()
    r.claude(r.claudeHome, { source })
    expect(await r.run()).toEqual({ ...NOTHING, notes: ['kept the Harness Device plugin in Claude Code: you added it yourself'] })
    expect(r.changes()).toEqual([])
  })

  it('not recorded, its marketplace not known: nothing is changed, and that is a problem', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    r.answers.set(`claude ~/.claude: ${MARKETPLACES}`, { stdout: 'not json', code: 0 })
    expect(await r.run()).toEqual({ ...NOTHING, problems: [claudeLeft('not json')] })
    expect(r.changes()).toEqual([])
  })

  it('a home that shares the default\'s plugins is turned off before its uninstall, and is never uninstalled in', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    const [a, b, off] = [r.orca('orca-a'), r.orca('orca-b'), r.orca('orca-off', false)]
    r.change(a, (now) => { now.extraKnownMarketplaces.openharness = { source: { source: 'directory', path: r.folder } } })
    r.setup({ plugin: VERSION, pluginHomes: [a, off] })
    writePluginHomes(r.dataDir, [b, a])
    expect(await r.run()).toEqual({
      ...NOTHING,
      done: ['turned the Harness Device plugin off in ~/orca-a', 'turned the Harness Device plugin off in ~/orca-b', CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT],
      notes: [ORCA_STAYS_OFF],
    })
    expect(r.changes()).toEqual([
      `claude ~/orca-a: ${DISABLE}`, `claude ~/orca-b: ${DISABLE}`, `claude ~/.claude: ${UNINSTALL}`, `claude ~/.claude: ${MARKETPLACE_REMOVE}`,
    ])
    expect(r.looked).not.toContain('claude ~/orca-off')
  })

  it('a shared home that fails keeps neither the next one nor the default from going', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    const [a, b] = [r.orca('orca a\'s'), r.orca('orca-b')]
    r.setup({ plugin: VERSION, pluginHomes: [a, b] })
    r.answers.set(`claude ~/orca a's: ${DISABLE}`, { code: 1 })
    const { done, problems } = await r.run()
    expect(done).toEqual(['turned the Harness Device plugin off in ~/orca-b', CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT])
    // Never its uninstall, which would take the files every home names.
    expect(problems).toEqual([`Harness could not turn the Harness Device plugin off in ~/orca a's (exit 1): run \`CLAUDE_CONFIG_DIR='${a.replace('\'', '\'\\\'\'')}' claude plugin disable ${PLUGIN}\` from ~/orca a's`])
  })

  it('a home the person moved, with plugins of its own, is uninstalled in by name, known by its skills folder or an Orca list', async () => {
    const r = rig()
    const [work, play] = [r.claude(r.at('work')), r.claude(r.at('play'), { on: false, source: GITHUB })]
    r.setup({ homes: { claude: [join(work, 'skills')], codex: [] } })
    writePluginHomes(r.dataDir, [play])
    expect(await r.run()).toEqual({
      ...NOTHING,
      done: [`${CLAUDE_OUT} in ~/play`, `${CLAUDE_OUT} in ~/work`, `${CLAUDE_MARKETPLACE_OUT} in ~/work`],
    })
    expect(r.changes()).toEqual([`claude ~/play: ${UNINSTALL}`, `claude ~/work: ${UNINSTALL}`, `claude ~/work: ${MARKETPLACE_REMOVE}`])
  })

  it('a home reached twice, the default\'s own path among them, is one; one that is gone is passed', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    const orca = r.orca('orca')
    symlinkSync(orca, r.at('link'), 'junction')
    symlinkSync(r.claudeHome, r.at('default-link'), 'junction')
    r.setup({ plugin: VERSION, pluginHomes: [orca, r.at('link'), r.at('default-link'), r.at('gone')] })
    expect((await r.run()).problems).toEqual([])
    expect(r.looked).toEqual(['claude ~/orca', 'claude ~/.claude'])
  })

  it('no claude: a note where it is on, with the command, and nothing where it is off', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    const orca = r.orca('orca')
    r.claude(r.at('work'), { on: false })
    r.setup({ plugin: VERSION, pluginHomes: [orca], homes: { claude: [r.at('work', 'skills')], codex: [] } })
    r.missing.add('claude')
    expect(await r.run()).toEqual({
      ...NOTHING,
      notes: [
        `Claude Code was not found, so the Harness Device plugin is still on in ~/orca: once it is back, run \`CLAUDE_CONFIG_DIR='${orca}' claude plugin disable ${PLUGIN}\` from ~/orca`,
        `Claude Code was not found, so the Harness Device plugin is still on: once it is back, run \`${CLAUDE_COMMAND}\` from your home folder`,
      ],
    })
  })

  it.each<[string, Answer, string]>([
    ['fails', { code: 1 }, 'exit 1'],
    ['runs out its time', { code: null, timedOut: true }, 'timeout'],
    ['does not start', { code: null }, 'no answer'],
  ])('a claude that %s is a problem with the command that finishes it, in fixed words, and the rest is done', async (_, answer, reason) => {
    const r = rig()
    r.claude(r.claudeHome)
    r.codex(r.codexHome, table(PLUGIN) + r.harnessToml())
    const skills = r.skill(r.claudeHome)
    r.setup({ plugin: VERSION, homes: { claude: [skills], codex: [] } })
    r.answers.set(`claude ~/.claude: ${UNINSTALL}`, answer)
    const removal = await r.run()
    expect(removal).toEqual({ ...NOTHING, done: [CODEX_OUT, CODEX_MARKETPLACE_OUT, 'removed the dial skill from ~/.claude/skills'], problems: [claudeLeft(reason)] })
    expect(JSON.stringify(removal)).not.toContain('secret')
  })

  it('on Windows a launcher Harness does not run is a problem, and another home\'s command is PowerShell\'s', async () => {
    const r = rig({ platform: 'win32' })
    r.claude(r.claudeHome)
    const work = r.claude(r.at('it\'s'))
    r.setup({ plugin: VERSION, pluginHomes: [work] })
    for (const home of ['~/.claude', '~/it\'s']) r.answers.set(`claude ${home}: --version`, { code: null, refused: true })
    expect((await r.run()).problems).toEqual([
      claudeLeft('launcher'),
      `Harness could not take the Harness Device plugin out of Claude Code in ~/it's (launcher): run \`$env:CLAUDE_CONFIG_DIR='${work.replace('\'', '\'\'')}'; ${CLAUDE_COMMAND}\` from ~/it's`,
    ])
    expect(r.changes()).toEqual([])
  })

  it('on Windows the desktop app\'s Claude.exe is no Claude Code: a note, as with none, and it is asked nothing more', async () => {
    const r = rig({ platform: 'win32' })
    r.claude(r.claudeHome)
    r.setup({ plugin: VERSION })
    r.answers.set('claude ~/.claude: --version', { code: 0, stdout: 'Claude 1.2.3\n' })
    expect(await r.run()).toEqual({ ...NOTHING, notes: [`Claude Code was not found, so the Harness Device plugin is still on: once it is back, run \`${CLAUDE_COMMAND}\` from your home folder`] })
    expect(new Set(r.calls)).toEqual(new Set(['claude ~/.claude: --version']))
  })

  it('settings that say nothing: a problem where Harness set the plugin up, nothing where it did not', async () => {
    const r = rig()
    writeFileSync(join(r.claudeHome, 'settings.json'), '{ broken')
    expect(await r.run()).toEqual(NOTHING)
    // A skills folder is no record of the plugin, and still says that Harness was here.
    for (const record of [{ plugin: VERSION }, { homes: { claude: [join(r.claudeHome, 'skills')], codex: [] } }]) {
      r.setup(record)
      expect(await r.run()).toEqual({ ...NOTHING, problems: [claudeLeft('settings not read')] })
    }
    expect(r.calls).toEqual([])
  })

  it('never says it is out while the settings still hold it on', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    r.setup({ plugin: VERSION })
    const work = r.claude(r.at('work'))
    r.setup({ plugin: VERSION, pluginHomes: [work] })
    // On in the settings with nothing installed under it: Claude Code lists nothing to uninstall.
    for (const home of ['~/.claude', '~/work']) r.answers.set(`claude ${home}: ${LIST}`, { code: 0, stdout: '[]' })
    expect(await r.run()).toEqual({
      ...NOTHING, problems: [
        `Harness could not take the Harness Device plugin out of Claude Code (not listed): run \`claude plugin disable ${PLUGIN}\` from your home folder`,
        `Harness could not take the Harness Device plugin out of Claude Code in ~/work (not listed): run \`CLAUDE_CONFIG_DIR='${work}' claude plugin disable ${PLUGIN}\` from ~/work`,
      ],
    })
  })

  it('an entry off with nothing installed under it is no plugin taken out: its marketplace goes', async () => {
    const r = rig()
    r.claude(r.claudeHome, { on: false })
    r.setup({ plugin: VERSION })
    r.answers.set(`claude ~/.claude: ${LIST}`, { code: 0, stdout: '[]' })
    expect(await r.run()).toEqual({ ...NOTHING, done: [CLAUDE_MARKETPLACE_OUT] })
    expect(r.changes()).toEqual([`claude ~/.claude: ${MARKETPLACE_REMOVE}`])
  })

  it('settings that name no marketplace: none is looked for', async () => {
    const r = rig()
    r.claude(r.claudeHome, { source: null })
    r.setup({ plugin: VERSION })
    expect(await r.run()).toEqual({ ...NOTHING, done: [CLAUDE_OUT] })
    expect(r.calls).toEqual([`claude ~/.claude: ${LIST}`, `claude ~/.claude: ${UNINSTALL}`])
  })

  // A removal takes every plugin of it: one the settings name, which Claude Code can install at its next start, too.
  it.each<[string, { listed: boolean; entry?: unknown }]>([
    ['installed and on', { listed: true, entry: true }],
    ['in the settings alone, on', { listed: false, entry: true }],
    ['in the settings alone, off', { listed: false, entry: false }],
    ['in the settings alone, with another value', { listed: false, entry: ['1.0.0'] }],
    ['listed alone', { listed: true }],
  ])('the marketplace stays while another plugin of it is %s, and that its folder goes is said', async (_, { listed, entry }) => {
    const r = rig()
    r.claude(r.claudeHome, { others: listed ? ['harness@openharness'] : [] })
    r.change(r.claudeHome, ({ enabledPlugins }) => {
      if (entry === undefined) delete enabledPlugins['harness@openharness']
      else enabledPlugins['harness@openharness'] = entry as boolean
    })
    r.setup({ plugin: VERSION })
    expect(await r.run()).toEqual({ ...NOTHING, done: [CLAUDE_OUT], notes: [CLAUDE_MARKETPLACE_KEPT] })
    expect(r.settings(r.claudeHome).extraKnownMarketplaces).toHaveProperty('openharness')
    // The same with the plugin gone already.
    expect(await r.run()).toEqual({ ...NOTHING, notes: [CLAUDE_MARKETPLACE_KEPT] })
    expect(r.changes()).toEqual([`claude ~/.claude: ${UNINSTALL}`])
  })

  it('the marketplace kept with keepData keeps its folder, so nothing is said of it', async () => {
    const r = rig()
    r.claude(r.claudeHome, { others: ['harness@openharness'] })
    const text = table(PLUGIN) + table('harness@openharness') + r.harnessToml()
    r.codex(r.codexHome, text)
    r.setup({ plugin: VERSION })
    expect(await r.run(true)).toEqual({ ...NOTHING, done: [CLAUDE_OUT, CODEX_OUT] })
    expect(r.settings(r.claudeHome).extraKnownMarketplaces).toHaveProperty('openharness')
    expect(r.config(r.codexHome)).toBe(text.replace(table(PLUGIN), ''))
  })

  it('a marketplace that would not go is a problem with its own command', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    r.setup({ plugin: VERSION })
    r.answers.set(`claude ~/.claude: ${MARKETPLACE_REMOVE}`, { code: 1 })
    expect(await r.run()).toEqual({
      ...NOTHING, done: [CLAUDE_OUT],
      problems: ['Harness could not take its plugin marketplace out of Claude Code (exit 1): run `claude plugin marketplace remove openharness` from your home folder'],
    })
  })
})

describe('Codex', () => {
  it.each([['on', true], ['off', false]])('%s: removed, its trust records and the marketplace with it, every other byte kept', async (_, on) => {
    const r = rig()
    r.codex(r.codexHome, `model = "gpt-5"\n${table(PLUGIN, on)}${TRUST}${OTHER_TRUST}${r.harnessToml()}`)
    expect(await r.run()).toEqual({ ...NOTHING, done: [CODEX_OUT, CODEX_TRUST_OUT, CODEX_MARKETPLACE_OUT] })
    expect(r.changes()).toEqual([`codex ~/.codex: ${REMOVE}`, `codex ~/.codex: ${MARKETPLACE_REMOVE}`])
    expect(r.config(r.codexHome)).toBe(`model = "gpt-5"\n${OTHER_TRUST}`)
    expect(new Set(r.timeouts)).toEqual(new Set([15_000]))
  })

  it('the person\'s own marketplace: untouched, and said while the plugin is on', async () => {
    const r = rig()
    const text = table(PLUGIN) + TRUST + OWN_GIT
    r.codex(r.codexHome, text)
    r.setup({ codexPlugin: { [r.codexHome]: VERSION } })
    expect(await r.run()).toEqual({ ...NOTHING, notes: ['kept the Harness Device plugin in Codex: you added it yourself'] })
    expect(r.config(r.codexHome)).toBe(text)
    r.codex(r.codexHome, table(PLUGIN, false) + OWN_GIT)
    expect(await r.run()).toEqual(NOTHING)
    expect([r.calls, r.looked]).toEqual([[], []])
  })

  it('no marketplace left: out of a home the record names, kept and said in one it does not', async () => {
    const r = rig()
    const named = r.codex(r.at('named'), table(PLUGIN) + TRUST)
    const other = r.codex(r.at('other'), table(PLUGIN) + TRUST)
    r.setup({ codexPlugin: { [named]: VERSION, [r.at('gone')]: VERSION }, homes: { claude: [], codex: [join(other, 'skills')] } })
    expect(await r.run()).toEqual({
      done: [`${CODEX_OUT} in ~/named`, "removed Codex's trust records of the Harness Device plugin from ~/named/config.toml"],
      notes: ['kept the Harness Device plugin in Codex in ~/other: you added it yourself'],
      problems: [],
    })
    expect(r.changes()).toEqual([`codex ~/named: ${REMOVE}`])
  })

  it('a home known by its skills folder, the command\'s or the service\'s', async () => {
    const r = rig()
    const [a, b] = [r.codex(r.at('a'), table(PLUGIN) + r.harnessToml()), r.codex(r.at('b'), table(PLUGIN) + r.harnessToml())]
    r.setup({ homes: { claude: [], codex: [join(a, 'skills')] } })
    writeRemoved(r.dataDir, 'codex', false, [join(b, 'skills'), join(a, 'skills')])
    expect((await r.run()).done).toEqual([`${CODEX_OUT} in ~/a`, `${CODEX_MARKETPLACE_OUT} in ~/a`, `${CODEX_OUT} in ~/b`, `${CODEX_MARKETPLACE_OUT} in ~/b`])
  })

  it('what Codex writes into config.toml as it removes the plugin is kept', async () => {
    const r = rig()
    r.codex(r.codexHome, table(PLUGIN) + TRUST + r.harnessToml())
    r.state.on = (call) => { if (call.endsWith(REMOVE)) writeFileSync(r.configFile(r.codexHome), `${r.config(r.codexHome)}\n[tui]\ntheme = "dark"\n`) }
    expect((await r.run()).problems).toEqual([])
    expect(r.config(r.codexHome)).toBe('\n[tui]\ntheme = "dark"\n')
  })

  it('trust records that could not be removed are a problem, and the marketplace goes all the same', async () => {
    const r = rig()
    r.codex(r.codexHome, table(PLUGIN) + TRUST + r.harnessToml())
    vi.spyOn(trust, 'removePluginTrust').mockReturnValue({ ok: false, kind: 'changed' })
    expect(await r.run()).toEqual({
      ...NOTHING, done: [CODEX_OUT, CODEX_MARKETPLACE_OUT],
      problems: [`Codex's trust records of the Harness Device plugin are still in ~/.codex/config.toml (changed): remove its hooks.state tables that name ${PLUGIN}`],
    })
  })

  it('a plugin that would not go keeps its trust records and its marketplace', async () => {
    const r = rig()
    const text = table(PLUGIN) + TRUST + r.harnessToml()
    r.codex(r.codexHome, text)
    r.answers.set(`codex ~/.codex: ${REMOVE}`, { code: 1 })
    const removal = await r.run()
    expect(removal).toEqual({ ...NOTHING, problems: [codexLeft('exit 1')] })
    expect(JSON.stringify(removal)).not.toContain('secret')
    expect(r.config(r.codexHome)).toBe(text)
  })

  it.each<[string, (r: Rig) => string]>([
    ['as it was', (r) => r.config(r.codexHome)],
    ['off', (r) => r.config(r.codexHome).replace('enabled = true', 'enabled = false')],
    ['in a config.toml that cannot be read', () => 'not = = toml'],
  ])('a plugin Codex says it removed and leaves %s: a problem, and its trust records, its marketplace and its record stay', async (_, leaves) => {
    const r = rig()
    r.codex(r.codexHome, table(PLUGIN) + TRUST + r.harnessToml())
    r.setup({ codexPlugin: { [r.codexHome]: VERSION } })
    const left = leaves(r)
    r.state.on = (call) => { if (call.endsWith(REMOVE)) writeFileSync(r.configFile(r.codexHome), left) }
    r.answers.set(`codex ~/.codex: ${REMOVE}`, { code: 0 })
    expect(await r.run()).toEqual({ ...NOTHING, problems: [codexLeft('still there')] })
    expect(r.config(r.codexHome)).toBe(left)
    expect(r.changes()).toEqual([`codex ~/.codex: ${REMOVE}`])
    expect(readSetup(r.dataDir).codexPlugin).toEqual({ [r.codexHome]: VERSION })
  })

  it.each<[string, Answer, string]>([
    ['too old', { code: 0, stdout: 'codex-cli 0.171.0\n' }, 'unsupported'],
    ['one Harness does not run', { code: null, refused: true }, 'launcher'],
    ['out of its time', { code: null, timedOut: true }, 'timeout'],
  ])('a codex %s is a problem, named with its home where it is not the default', async (_, answer, reason) => {
    const r = rig()
    const named = r.codex(r.at('named'), table(PLUGIN) + r.harnessToml())
    r.setup({ codexPlugin: { [named]: VERSION } })
    r.answers.set('codex ~/named: --version', answer)
    expect(await r.run()).toEqual({
      ...NOTHING, problems: [`Harness could not take the Harness Device plugin out of Codex in ~/named (${reason}): run \`CODEX_HOME='${named}' ${CODEX_COMMAND}\``],
    })
  })

  it('no codex: a note where it is on, nothing where it is off', async () => {
    const r = rig()
    const off = r.codex(r.at('off'), table(PLUGIN, false) + r.harnessToml())
    r.codex(r.codexHome, table(PLUGIN) + r.harnessToml())
    r.setup({ codexPlugin: { [off]: VERSION } })
    r.missing.add('codex')
    expect(await r.run()).toEqual({ ...NOTHING, notes: [`Codex was not found, so the Harness Device plugin is still on: once it is back, run \`${CODEX_COMMAND}\``] })
  })

  it('a config.toml that cannot be read: a problem where Harness set the plugin up, nothing where it did not', async () => {
    const r = rig()
    r.codex(r.codexHome, 'not = = toml')
    expect(await r.run()).toEqual(NOTHING)
    r.setup({ codexPlugin: { [r.codexHome]: VERSION } })
    expect(await r.run()).toEqual({ ...NOTHING, problems: [codexLeft('config.toml not read')] })
    expect(r.calls).toEqual([])
  })

  it('the marketplace stays while another plugin of it is installed, and one that would not go is a problem', async () => {
    const r = rig()
    const kept = r.codex(r.at('kept'), table(PLUGIN) + table('harness@openharness') + r.harnessToml())
    r.codex(r.codexHome, table(PLUGIN) + r.harnessToml())
    r.setup({ codexPlugin: { [kept]: VERSION } })
    r.answers.set(`codex ~/.codex: ${MARKETPLACE_REMOVE}`, { code: 1 })
    const problems = ['Harness could not take its plugin marketplace out of Codex (exit 1): run `codex plugin marketplace remove openharness`']
    const notes = ["kept Harness's plugin marketplace in Codex in ~/kept: another plugin comes from it, but its folder goes with Harness"]
    expect(await r.run()).toEqual({ done: [CODEX_OUT, `${CODEX_OUT} in ~/kept`], notes, problems })
    expect(r.config(kept)).toBe(table('harness@openharness') + r.harnessToml())
    // Tried again with the plugin gone already, and no codex is run for the kept one.
    r.setup({ codexPlugin: { [kept]: VERSION } })
    r.calls.length = 0
    expect(await r.run()).toEqual({ done: [], notes, problems })
    expect(r.calls.filter((call) => call.startsWith('codex ~/kept'))).toEqual([])
  })

  // `harness device codex disable` removes the plugin and keeps the marketplace and Codex's trust records.
  it.each([false, true])('absent, config.toml naming Harness\'s folder: the trust records and the marketplace go, and a second run starts nothing (keepData %s)', async (keepData) => {
    const r = rig()
    const other = r.codex(r.at('other'), `model = "gpt-5"\n${r.harnessToml()}`)
    r.codex(r.codexHome, OTHER_TRUST + r.harnessToml() + TRUST)
    r.setup({ homes: { claude: [], codex: [join(other, 'skills')] } })
    expect(await r.run(keepData)).toEqual({ ...NOTHING, done: [CODEX_TRUST_OUT, CODEX_MARKETPLACE_OUT, `${CODEX_MARKETPLACE_OUT} in ~/other`] })
    expect(r.changes()).toEqual([`codex ~/.codex: ${MARKETPLACE_REMOVE}`, `codex ~/other: ${MARKETPLACE_REMOVE}`])
    expect([r.config(r.codexHome), r.config(other)]).toEqual([OTHER_TRUST, 'model = "gpt-5"\n'])
    r.calls.length = r.looked.length = 0
    expect(await r.run(keepData)).toEqual(NOTHING)
    expect([r.calls, r.looked]).toEqual([[], []])
  })

  it('absent, the trust records not removed: a problem, and the marketplace goes all the same', async () => {
    const r = rig()
    r.codex(r.codexHome, TRUST + r.harnessToml())
    vi.spyOn(trust, 'removePluginTrust').mockReturnValue({ ok: false, kind: 'changed' })
    expect(await r.run()).toEqual({
      ...NOTHING, done: [CODEX_MARKETPLACE_OUT],
      problems: [`Codex's trust records of the Harness Device plugin are still in ~/.codex/config.toml (changed): remove its hooks.state tables that name ${PLUGIN}`],
    })
  })

  it('absent, the marketplace not removed: a problem, and the trust records go all the same', async () => {
    const r = rig()
    r.codex(r.codexHome, TRUST + r.harnessToml())
    r.answers.set(`codex ~/.codex: ${MARKETPLACE_REMOVE}`, { code: 1 })
    expect(await r.run()).toEqual({
      ...NOTHING, done: [CODEX_TRUST_OUT],
      problems: ['Harness could not take its plugin marketplace out of Codex (exit 1): run `codex plugin marketplace remove openharness`'],
    })
    expect(r.config(r.codexHome)).toBe(r.harnessToml())
  })

  it.each([['the person\'s own', OWN_GIT], ['not there', '']])('absent, the marketplace %s: untouched', async (_, marketplace) => {
    const r = rig()
    r.codex(r.codexHome, TRUST + marketplace)
    expect(await r.run()).toEqual(NOTHING)
    expect([r.config(r.codexHome), r.looked]).toEqual([TRUST + marketplace, []])
  })

  it('absent with no codex: nothing to say', async () => {
    const r = rig()
    r.codex(r.codexHome, r.harnessToml())
    r.missing.add('codex')
    expect(await r.run()).toEqual(NOTHING)
  })
})

describe('the dial skill', () => {
  it('goes from each recorded folder and both default homes, only as Harness wrote it', async () => {
    const r = rig()
    const [setup, command, edited, theirs] = [r.skill(r.at('a')), r.skill(r.at('b')), r.skill(r.at('c'), OLD_SKILL), r.skill(r.at('d'), '---\nname: dial\n---\nmine\n')]
    r.skill(r.claudeHome)
    r.skill(r.codexHome, DIAL_SKILLS.codex, DIAL_SKILL_NAMES.codex)
    r.setup({ homes: { claude: [setup], codex: [edited] } })
    writeRemoved(r.dataDir, 'codex', false, [command, theirs, setup])
    const removal = await r.run()
    expect(removal.done.sort()).toEqual(['~/.claude/skills', '~/.codex/skills', '~/a/skills', '~/b/skills'].map((folder) => `removed the dial skill from ${folder}`))
    expect(removal).toMatchObject({ notes: ["left ~/c/skills/dial/SKILL.md: it is not this version's text. Delete it if you do not want it"], problems: [] })
    expect(existsSync(join(setup, 'dial'))).toBe(false)
    expect(textOf(join(edited, 'dial', 'SKILL.md'))).toBe(OLD_SKILL)
    expect(textOf(join(theirs, 'dial', 'SKILL.md'))).toBe('---\nname: dial\n---\nmine\n')
    expect(r.calls).toEqual([])
  })

  // A Codex home a release before #6075 wrote into still holds Codex's text under dial, until the devices move it.
  it('a Codex home\'s skill under both names: this release\'s goes, the older text stays and is said, and the home stays recorded', async () => {
    const r = rig()
    const older = DIAL_SKILLS.codex.replace(`name: ${DIAL_SKILL_NAMES.codex}`, 'name: dial')
    r.skill(r.codexHome, older)
    const skills = r.skill(r.codexHome, DIAL_SKILLS.codex, DIAL_SKILL_NAMES.codex)
    r.setup({ homes: { claude: [], codex: [skills] } })
    expect(await r.run()).toEqual({
      ...NOTHING, done: ['removed the dial skill from ~/.codex/skills'],
      notes: ["left ~/.codex/skills/dial/SKILL.md: it is not this version's text. Delete it if you do not want it"],
    })
    expect(existsSync(join(skills, DIAL_SKILL_NAMES.codex))).toBe(false)
    expect(textOf(join(skills, 'dial', 'SKILL.md'))).toBe(older)
    expect(readSetup(r.dataDir).homes.codex).toEqual([skills])
  })

  it('one folder of both engines\' is cleared once', async () => {
    const r = rig()
    const skills = r.skill(r.claudeHome)
    symlinkSync(skills, join(r.codexHome, 'skills'), 'junction')
    r.setup({ homes: { claude: [skills], codex: [skills] } })
    expect(await r.run()).toEqual({ ...NOTHING, done: ['removed the dial skill from ~/.claude/skills'] })
  })

  it.skipIf(onWindows)('one that could not be removed is a problem, and the next one goes', async () => {
    const r = rig()
    const shut = r.skill(r.claudeHome)
    r.skill(r.codexHome, DIAL_SKILLS.codex, DIAL_SKILL_NAMES.codex)
    chmodSync(join(shut, 'dial'), 0o500)
    cleanup.push(() => chmodSync(join(shut, 'dial'), 0o700))
    expect(await r.run()).toEqual({
      ...NOTHING, done: ['removed the dial skill from ~/.codex/skills'],
      problems: ['could not remove ~/.claude/skills/dial/SKILL.md: delete it yourself'],
    })
  })
})

describe('its start', () => {
  it('is said once, before the first command', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    r.codex(r.codexHome, table(PLUGIN) + r.harnessToml())
    r.setup({ plugin: VERSION, pluginHomes: [r.orca('orca')] })
    expect((await r.run()).problems).toEqual([])
    expect(r.started).toEqual([0])
  })

  it('is said for a marketplace alone too', async () => {
    const r = rig()
    r.codex(r.codexHome, r.harnessToml())
    expect((await r.run()).done).toEqual([CODEX_MARKETPLACE_OUT])
    expect(r.started).toEqual([0])
  })

  // The wait for an engine's turn shows nothing by itself.
  it.each<[string, DialEngine[], string[]]>([
    ['of Claude Code', ['claude'], ['starting', 'hold claude', 'hold codex']],
    ['of Codex', ['codex'], ['hold claude', 'starting', 'hold codex']],
    ['of both', ['claude', 'codex'], ['starting', 'hold claude', 'hold codex']],
    ['of neither', [], ['hold claude', 'hold codex']],
  ])('is said once before an engine\'s turn is waited for, where the record shows a command of that engine: %s', async (_, engines, said) => {
    const r = rig()
    const seen: string[] = []
    Object.assign(r.deps, {
      starting: () => { seen.push('starting') },
      hold: async (engine: DialEngine) => {
        seen.push(`hold ${engine}`)
        return null
      },
      running: async (engine: DialEngine) => engines.includes(engine) ? [{ engine, words: 'plugin list', pid: 4242, began: 0, left: false }] : [],
    })
    await r.run()
    expect(seen).toEqual(said)
  })

  it.each<[string, (r: Rig) => void]>([
    ['nothing is there but the skill', (r) => { r.skill(r.claudeHome) }],
    ['no engine is found', (r) => {
      r.claude(r.claudeHome)
      r.codex(r.codexHome, table(PLUGIN) + r.harnessToml())
      for (const engine of ['claude', 'codex'] as const) r.missing.add(engine)
    }],
    ['what is there is the person\'s own', (r) => { r.codex(r.codexHome, table(PLUGIN) + OWN_GIT) }],
    ['the marketplace left has another plugin', (r) => { r.codex(r.codexHome, table('harness@openharness') + r.harnessToml()) }],
    ['the time is up before it', (r) => {
      let asked = 0
      r.deps.now = () => asked++ === 0 ? 0 : DIAL_PLUGIN_STEP_MS
      r.claude(r.claudeHome)
    }],
  ])('is not said when no command runs: %s', async (_, there) => {
    const r = rig()
    there(r)
    await r.run()
    expect([r.calls, r.started]).toEqual([[], []])
  })
})

describe('bounds', () => {
  it('once the step\'s time is up nothing more is run or looked for, each home left is a problem, and the skills still go', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    const work = r.claude(r.at('work'))
    r.codex(r.codexHome, table(PLUGIN) + r.harnessToml())
    r.skill(r.claudeHome)
    r.setup({ plugin: VERSION, pluginHomes: [work] })
    r.state.on = () => { r.state.now = DIAL_PLUGIN_STEP_MS }
    expect(DIAL_PLUGIN_STEP_MS).toBe(120_000)
    expect(await r.run()).toEqual({
      ...NOTHING, done: ['removed the dial skill from ~/.claude/skills'],
      problems: [
        claudeLeft('timeout'),
        `Harness could not take the Harness Device plugin out of Claude Code in ~/work (timeout): run \`CLAUDE_CONFIG_DIR='${work}' ${CLAUDE_COMMAND}\` from ~/work`,
        codexLeft('timeout'),
      ],
    })
    // The call under way ends by its own bound; the next is not made.
    expect(r.calls).toEqual([`claude ~/.claude: ${LIST}`])
    expect(r.looked).toEqual(['claude ~/.claude'])
  })

  it('a home under way when the time is up makes no further call', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    r.setup({ plugin: VERSION })
    r.state.on = (call) => { if (call.endsWith(UNINSTALL)) r.state.now = DIAL_PLUGIN_STEP_MS }
    expect(await r.run()).toEqual({
      ...NOTHING, done: [CLAUDE_OUT],
      problems: ['Harness could not take its plugin marketplace out of Claude Code (timeout): run `claude plugin marketplace remove openharness` from your home folder'],
    })
    expect(r.calls.at(-1)).toBe(`claude ~/.claude: ${UNINSTALL}`)
  })

  it('a lookup or a run that throws is that home\'s problem, and the rest goes on', async () => {
    const r = rig({ claudeIn: () => { throw new Error('a secret path') } })
    r.claude(r.claudeHome)
    r.codex(r.codexHome, table(PLUGIN) + r.harnessToml())
    r.skill(r.codexHome)
    r.setup({ plugin: VERSION })
    r.answers.set(`codex ~/.codex: ${REMOVE}`, new Error('a secret path'))
    const removal = await r.run()
    expect(removal).toEqual({ ...NOTHING, done: ['removed the dial skill from ~/.codex/skills'], problems: [claudeLeft('error'), codexLeft('error')] })
  })
})

// The engines' commands can refresh the login's token as they run, so none is ended (lib/engineCommand.ts): one past its
// time goes on by itself, and may still be writing its home's files. Two at once on one login could both refresh it, so
// its engine is asked nothing more in any home.
describe('a command still running past its time', () => {
  // Said as it was typed, never by the record's words.
  const STILL_RUNNING: Answer = { code: null, timedOut: true, running: { engine: 'codex', words: 'command', pid: 4242, began: 0, left: true } }
  const still = (command: string, next: string, what: string, where = ''): string => `\`${command}\` is still running${where}: let it end, then run ${next} if ${what}`
  const PLUGIN_THERE = 'the Harness Device plugin is still there'
  const MARKETPLACE_THERE = "Harness's plugin marketplace is still there"
  const CLAUDE_NEXT = `\`${CLAUDE_COMMAND}\` from your home folder`
  const CLAUDE_MARKETPLACE_NEXT = '`claude plugin marketplace remove openharness` from your home folder'

  it.each<[string, string, string[], string | ((path: string) => string)]>([
    ['~/.claude', LIST, [], still(`claude ${LIST}`, CLAUDE_NEXT, PLUGIN_THERE)],
    ['~/.claude', UNINSTALL, [], still(`claude ${UNINSTALL}`, CLAUDE_NEXT, PLUGIN_THERE)],
    ['~/.claude', MARKETPLACES, [CLAUDE_OUT], still(`claude ${MARKETPLACES}`, CLAUDE_MARKETPLACE_NEXT, MARKETPLACE_THERE)],
    ['~/.claude', MARKETPLACE_REMOVE, [CLAUDE_OUT], still(`claude ${MARKETPLACE_REMOVE}`, CLAUDE_MARKETPLACE_NEXT, MARKETPLACE_THERE)],
    ['~/work', UNINSTALL, [], (path) => still(`claude ${UNINSTALL}`, `\`CLAUDE_CONFIG_DIR='${path}' ${CLAUDE_COMMAND}\` from ~/work`, PLUGIN_THERE, ' in ~/work')],
    ['~/work', MARKETPLACE_REMOVE, [`${CLAUDE_OUT} in ~/work`], (path) => still(`claude ${MARKETPLACE_REMOVE}`, `\`CLAUDE_CONFIG_DIR='${path}' claude plugin marketplace remove openharness\` from ~/work`, MARKETPLACE_THERE, ' in ~/work')],
    ['~/.codex', '--version', [], still('codex --version', `\`${CODEX_COMMAND}\``, PLUGIN_THERE)],
    ['~/.codex', REMOVE, [], still(`codex ${REMOVE}`, `\`${CODEX_COMMAND}\``, PLUGIN_THERE)],
    ['~/.codex', MARKETPLACE_REMOVE, [CODEX_OUT, CODEX_TRUST_OUT], still(`codex ${MARKETPLACE_REMOVE}`, '`codex plugin marketplace remove openharness`', MARKETPLACE_THERE)],
    ['~/named', REMOVE, [], (path) => still(`codex ${REMOVE}`, `\`CODEX_HOME='${path}' ${CODEX_COMMAND}\``, PLUGIN_THERE, ' in ~/named')],
    // Only its marketplace is left to a command still running: the plugin is out, and a later install sets it up again.
  ])('in %s, `%s`: named, nothing more is done there or in its engine\'s next home, their records stay but a plugin\'s that is out, and the other homes are done', async (name, command, done, problem) => {
    const r = rig()
    const [claude, work] = [r.claude(r.claudeHome), r.claude(r.at('work'))]
    const [codex, named] = [r.codexHome, r.at('named')].map((home) => r.codex(home, table(PLUGIN) + TRUST + r.harnessToml()))
    const skills = { claude: [claude, work].map((home) => r.skill(home)), codex: [codex, named].map((home) => r.skill(home)) }
    r.setup({ plugin: VERSION, pluginHomes: [work], codexPlugin: { [codex]: VERSION, [named]: VERSION }, homes: skills })
    for (const engine of ['claude', 'codex'] as const) writeRemoved(r.dataDir, engine, false, skills[engine])
    writePluginHomes(r.dataDir, [work])
    const out: Record<string, string[]> = {
      '~/.claude': [CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT],
      '~/work': [`${CLAUDE_OUT} in ~/work`, `${CLAUDE_MARKETPLACE_OUT} in ~/work`],
      '~/.codex': [CODEX_OUT, CODEX_TRUST_OUT, CODEX_MARKETPLACE_OUT],
      '~/named': [`${CODEX_OUT} in ~/named`, CODEX_TRUST_OUT.replace('~/.codex', '~/named'), `${CODEX_MARKETPLACE_OUT} in ~/named`],
    }
    const path = r.at(name.slice(2))
    const engine = path === claude || path === work ? 'claude' : 'codex'
    const next: Record<string, { home: string; problem: string }> = {
      '~/.claude': { home: work, problem: still(`claude ${command}`, `\`CLAUDE_CONFIG_DIR='${work}' ${CLAUDE_COMMAND}\` from ~/work`, `${PLUGIN_THERE} in ~/work`) },
      '~/.codex': { home: named, problem: still(`codex ${command}`, `\`CODEX_HOME='${named}' ${CODEX_COMMAND}\``, `${PLUGIN_THERE} in ~/named`) },
    }
    const after = next[name]
    const untouched = after ? [after.home] : []
    const files = (): Array<string | null> => [path, ...untouched].flatMap((home) => ['settings.json', 'config.toml', join('plugins', 'installed.json')].map((file) => textOf(join(home, file))))
    let left: Array<string | null> = []
    r.state.on = (call) => { if (call === `${engine} ${name}: ${command}`) left = files() }
    r.answers.set(`${engine} ${name}: ${command}`, STILL_RUNNING)

    const removal = await r.run(true)

    expect(removal).toMatchObject({ problems: [typeof problem === 'string' ? problem : problem(path), ...after ? [after.problem] : []], running: true })
    const leftIn = [path, ...untouched]
    const shown = leftIn.map((home) => r.deps.tildify(home))
    for (const home of shown) delete out[home]
    expect(removal.done.sort()).toEqual([...done, ...Object.entries(out).flatMap(([home, lines]) => [...lines, `removed the dial skill from ${home}/skills`])].sort())
    expect(r.calls.filter((call) => call.startsWith(`${engine} `)).at(-1)).toBe(`${engine} ${name}: ${command}`)
    expect(files()).toEqual(left)
    for (const home of leftIn) expect(textOf(join(home, 'skills', 'dial', 'SKILL.md'))).toBe(DIAL_SKILLS.claude)
    expect(removal.notes).toEqual(shown.map((home) => `left ${home}/skills/dial/SKILL.md, as \`${engine} ${command}\` is still running: delete it if you do not want it`))
    const only = (folders: string[]): string[] => folders.filter((skill) => leftIn.some((home) => skill === join(home, 'skills')))
    const written = { claude: only(skills.claude), codex: only(skills.codex) }
    const stay = [...done.length === 0 ? [path] : [], ...untouched]
    const pluginHomes = [work].filter((home) => stay.includes(home))
    const codexPlugin = Object.fromEntries([codex, named].filter((home) => stay.includes(home)).map((home) => [home, VERSION]))
    expect(readSetup(r.dataDir)).toEqual({
      dial: true, homes: written, pluginHomes, ...(stay.includes(claude) ? { plugin: VERSION } : {}),
      ...(Object.keys(codexPlugin).length ? { codexPlugin } : {}),
    })
    expect(readWritten(r.dataDir)).toEqual(written)
    expect(readPluginHomes(r.dataDir)).toEqual({ homes: pluginHomes })
  })

  it('in a home no record names, which asks whose the plugin is: named, and nothing more is done', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    r.answers.set(`claude ~/.claude: ${MARKETPLACES}`, STILL_RUNNING)
    expect(await r.run()).toEqual({ ...NOTHING, running: true, problems: [still(`claude ${MARKETPLACES}`, CLAUDE_NEXT, PLUGIN_THERE)] })
    expect(r.calls).toEqual([`claude ~/.claude: ${MARKETPLACES}`])
  })

  it('in an Orca account: no command of Claude Code runs in any other home, each named with its own', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    const [a, b] = [r.orca('orca-a'), r.orca('orca-b')]
    const work = r.claude(r.at('work'))
    symlinkSync(r.skill(r.claudeHome), join(a, 'skills'), 'junction')
    r.setup({ plugin: VERSION, pluginHomes: [a, b, work] })
    r.answers.set(`claude ~/orca-a: ${DISABLE}`, STILL_RUNNING)
    const line = (next: string, what: string): string => still(`claude ${DISABLE}`, next, what, ' in ~/orca-a')
    const disable = (home: string, name: string): string => `\`CLAUDE_CONFIG_DIR='${home}' claude plugin disable ${PLUGIN}\` from ${name}`
    expect(await r.run(true)).toEqual({
      ...NOTHING, running: true,
      notes: [`left ~/.claude/skills/dial/SKILL.md, as \`claude ${DISABLE}\` is still running: delete it if you do not want it`],
      problems: [
        line(disable(a, '~/orca-a'), 'the Harness Device plugin is still on'),
        line(disable(b, '~/orca-b'), 'the Harness Device plugin is still on in ~/orca-b'),
        line(CLAUDE_NEXT, `${PLUGIN_THERE} in ~/.claude`),
        line(`\`CLAUDE_CONFIG_DIR='${work}' ${CLAUDE_COMMAND}\` from ~/work`, `${PLUGIN_THERE} in ~/work`),
      ],
    })
    expect(r.calls).toEqual([`claude ~/orca-a: ${LIST}`, `claude ~/orca-a: ${DISABLE}`])
    expect(readSetup(r.dataDir)).toMatchObject({ plugin: VERSION, pluginHomes: [a, b, work] })
  })

  it('in Codex: no command runs and no config.toml is written in a home unrelated to it, what stays in each is said, and one with nothing to do loses its skill', async () => {
    const r = rig()
    const texts: Record<string, string> = {
      '.codex': table(PLUGIN) + TRUST + r.harnessToml(),
      on: table(PLUGIN) + TRUST + r.harnessToml(),
      gone: TRUST + r.harnessToml(),
      'gone-untrusted': r.harnessToml(),
      'other-plugin': TRUST + table('harness@openharness') + r.harnessToml(),
      'other-plugin-untrusted': table('harness@openharness') + r.harnessToml(),
      empty: '',
    }
    const homes = Object.entries(texts).map(([name, text]) => r.codex(r.at(name), text))
    const skills = homes.map((home) => r.skill(home))
    r.claude(r.claudeHome)
    r.setup({ plugin: VERSION, homes: { claude: [], codex: skills } })
    r.answers.set(`codex ~/.codex: ${REMOVE}`, STILL_RUNNING)
    const command = (name: string, words: string): string => `\`CODEX_HOME='${r.at(name)}' codex ${words}\``
    const trusted = (name: string): string => `\`codex ${REMOVE}\` is still running: let it end, then remove Codex's trust records of the Harness Device plugin from ~/${name}/config.toml: its hooks.state tables that name ${PLUGIN}`
    const note = (name: string): string => `left ~/${name}/skills/dial/SKILL.md, as \`codex ${REMOVE}\` is still running: delete it if you do not want it`
    expect(await r.run(true)).toEqual({
      running: true,
      done: [CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT, 'removed the dial skill from ~/other-plugin-untrusted/skills', 'removed the dial skill from ~/empty/skills'],
      problems: [
        still(`codex ${REMOVE}`, `\`${CODEX_COMMAND}\``, PLUGIN_THERE),
        still(`codex ${REMOVE}`, command('on', REMOVE), `${PLUGIN_THERE} in ~/on`),
        trusted('gone'),
        still(`codex ${REMOVE}`, command('gone', MARKETPLACE_REMOVE), `${MARKETPLACE_THERE} in ~/gone`),
        still(`codex ${REMOVE}`, command('gone-untrusted', MARKETPLACE_REMOVE), `${MARKETPLACE_THERE} in ~/gone-untrusted`),
        trusted('other-plugin'),
      ],
      notes: ['.codex', 'on', 'gone', 'gone-untrusted', 'other-plugin'].map(note),
    })
    expect(r.calls.filter((call) => call.startsWith('codex '))).toEqual(['codex ~/.codex: --version', `codex ~/.codex: ${REMOVE}`])
    expect(homes.map((home) => r.config(home))).toEqual(Object.values(texts))
  })

  it.each([
    ['the plugin gone already', ''],
    ['the plugin there', table(PLUGIN)],
  ])('removing Codex\'s marketplace, %s: the trust records had gone before it, and config.toml is not written again', async (_, plugin) => {
    const r = rig()
    r.codex(r.codexHome, plugin + TRUST + r.harnessToml())
    r.setup({ codexPlugin: { [r.codexHome]: VERSION } })
    r.answers.set(`codex ~/.codex: ${MARKETPLACE_REMOVE}`, STILL_RUNNING)
    expect((await r.run()).problems).toEqual([still(`codex ${MARKETPLACE_REMOVE}`, '`codex plugin marketplace remove openharness`', MARKETPLACE_THERE)])
    expect(r.config(r.codexHome)).toBe(r.harnessToml())
  })

  // A `--version` no answer came to is not the desktop app's.
  it('on Windows, as it is asked whether it is the desktop app: named, and not said to be missing', async () => {
    const r = rig({ platform: 'win32' })
    r.claude(r.claudeHome)
    r.setup({ plugin: VERSION })
    r.answers.set(`claude ~/.claude: ${LIST}`, { code: 0, stdout: '[]' })
    r.state.on = (call) => { if (call.endsWith(LIST)) r.answers.set('claude ~/.claude: --version', STILL_RUNNING) }
    expect(await r.run()).toEqual({ ...NOTHING, running: true, problems: [still('claude --version', `\`claude plugin disable ${PLUGIN}\` from your home folder`, PLUGIN_THERE)] })
  })
})

// The record holds its fixed words and no home: whose home it is in is not known, so none is done.
describe('another\'s command of an engine', () => {
  const PLUGIN_THERE = 'the Harness Device plugin is still there'
  const MARKETPLACE_THERE = "Harness's plugin marketplace is still there"
  const CLAUDE_NEXT = `\`${CLAUDE_COMMAND}\` from your home folder`
  const busy = (engine: DialEngine, words: string) => ({ busy: { engine, words, pid: 4242, began: 0, left: false } })
  const BUSY = (engine: DialEngine, words: string): Answer => ({ code: null, busy: true, running: busy(engine, words).busy })
  const still = (command: string, next: string, what: string): string => `\`${command}\` is still running: let it end, then run ${next} if ${what}`
  const note = (name: string, command: string): string => `left ${name}/skills/dial/SKILL.md, as \`${command}\` is still running: delete it if you do not want it`
  const codexIn = (path: string, words = REMOVE): string => `\`CODEX_HOME='${path}' codex ${words}\``
  const claudeIn = (path: string, name: string, words = `plugin uninstall ${PLUGIN}`): string => `\`CLAUDE_CONFIG_DIR='${path}' claude ${words}\` from ${name}`
  const records = (r: Rig): Array<string | null> => [DIAL_SETUP_FILE, DIAL_SKILL_FILE].map((file) => textOf(join(r.dataDir, file)))

  it.each([false, true])('of Codex, found first: each home a record names is left and named, whatever its file says, and Claude Code\'s are done (keepData %s)', async (keepData) => {
    const r = rig()
    r.turns.codex = busy('codex', 'plugin add')
    r.claude(r.claudeHome)
    const texts: Record<string, string> = {
      '.codex': table(PLUGIN) + TRUST + r.harnessToml(), named: '', own: table(PLUGIN) + OWN_GIT, skilled: '', broken: '= broken', off: table(PLUGIN, false) + r.harnessToml(),
    }
    const homes = Object.entries(texts).map(([name, text]) => r.codex(r.at(name), text))
    const skills = homes.map((home) => r.skill(home))
    r.setup({ plugin: VERSION, codexPlugin: { [r.codexHome]: VERSION, [r.at('named')]: VERSION }, homes: { claude: [], codex: skills } })
    writeRemoved(r.dataDir, 'codex', false, skills)
    const written = readWritten(r.dataDir)
    const names = ['.codex', 'named', 'own', 'skilled', 'broken', 'off']
    expect(await r.run(keepData)).toEqual({
      running: true,
      done: [CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT],
      problems: names.map((name) => still('codex plugin add', name === '.codex' ? `\`${CODEX_COMMAND}\`` : codexIn(r.at(name)), `${PLUGIN_THERE} in ~/${name}`)),
      notes: names.map((name) => note(`~/${name}`, 'codex plugin add')),
    })
    expect(r.calls.filter((call) => call.startsWith('codex '))).toEqual([])
    expect(r.looked.filter((home) => home.startsWith('codex '))).toEqual([])
    expect(homes.map((home) => r.config(home))).toEqual(Object.values(texts))
    expect(readSetup(r.dataDir)).toMatchObject({ codexPlugin: { [r.codexHome]: VERSION, [r.at('named')]: VERSION }, homes: { codex: skills } })
    expect(readWritten(r.dataDir)).toEqual(written)
  })

  it.each([false, true])('of Claude Code, found first: each home a record names is left and named, Orca accounts too, and Codex\'s are done (keepData %s)', async (keepData) => {
    const r = rig()
    r.turns.claude = busy('claude', 'plugin marketplace add')
    const command = 'claude plugin marketplace add'
    const orca = r.orca('orca', false)
    const byCommand = r.orca('orca-command')
    const work = r.at('work')
    const [inWork, inDefault] = [r.skill(work), r.skill(r.claudeHome)]
    r.codex(r.codexHome, table(PLUGIN) + TRUST + r.harnessToml())
    r.setup({ plugin: VERSION, pluginHomes: [orca], codexPlugin: { [r.codexHome]: VERSION }, homes: { claude: [inWork, inDefault], codex: [] } })
    writePluginHomes(r.dataDir, [byCommand])
    expect(await r.run(keepData)).toEqual({
      running: true,
      done: [CODEX_OUT, CODEX_TRUST_OUT, CODEX_MARKETPLACE_OUT],
      problems: [
        still(command, claudeIn(orca, '~/orca', `plugin disable ${PLUGIN}`), 'the Harness Device plugin is still on in ~/orca'),
        still(command, claudeIn(byCommand, '~/orca-command', `plugin disable ${PLUGIN}`), 'the Harness Device plugin is still on in ~/orca-command'),
        still(command, CLAUDE_NEXT, `${PLUGIN_THERE} in ~/.claude`),
        still(command, claudeIn(work, '~/work'), `${PLUGIN_THERE} in ~/work`),
      ],
      notes: [note('~/work', command), note('~/.claude', command)],
    })
    expect(r.calls.filter((call) => call.startsWith('claude '))).toEqual([])
    expect([r.settings(orca), r.settings(byCommand)].map(({ enabledPlugins }) => enabledPlugins)).toEqual([{ [PLUGIN]: false }, { [PLUGIN]: true }])
    expect(readSetup(r.dataDir)).toMatchObject({ plugin: VERSION, pluginHomes: [orca], homes: { claude: [inWork, inDefault] } })
    expect(readPluginHomes(r.dataDir)).toEqual({ homes: [byCommand] })
  })

  // The devices record a home with its skill, before the plugin is added to it.
  it('found first: the default home is named by its skill alone, through a link too, and the folder the link leads to is no home', async () => {
    const r = rig()
    r.turns.claude = busy('claude', 'plugin install')
    r.turns.codex = busy('codex', 'plugin add')
    const shared = r.skill(r.claudeHome)
    symlinkSync(shared, join(r.codexHome, 'skills'), 'junction')
    r.setup({ homes: { claude: [shared], codex: [shared] } })
    expect((await r.run()).problems).toEqual([
      still('claude plugin install', CLAUDE_NEXT, `${PLUGIN_THERE} in ~/.claude`),
      still('codex plugin add', `\`${CODEX_COMMAND}\``, `${PLUGIN_THERE} in ~/.codex`),
    ])
  })

  it('a home left for it keeps its skill, and its record, in a folder that a home of the other engine shares', async () => {
    const r = rig()
    r.turns.codex = busy('codex', 'plugin add')
    const shared = r.skill(r.claudeHome)
    symlinkSync(shared, join(r.codexHome, 'skills'), 'junction')
    r.setup({ homes: { claude: [shared], codex: [shared] } })
    expect((await r.run()).notes).toEqual([note('~/.claude', 'codex plugin add')])
    expect(textOf(join(shared, 'dial', 'SKILL.md'))).toBe(DIAL_SKILLS.claude)
    expect(readSetup(r.dataDir).homes).toEqual({ claude: [shared], codex: [shared] })
  })

  it('found first: the default home of a person whose dial is in another home alone is not named', async () => {
    const r = rig()
    r.turns.claude = busy('claude', 'plugin install')
    r.setup({ homes: { claude: [r.skill(r.at('work'))], codex: [] } })
    expect((await r.run()).problems).toEqual([still('claude plugin install', claudeIn(r.at('work'), '~/work'), `${PLUGIN_THERE} in ~/work`)])
  })

  it.each<[string, (r: Rig) => void, (r: Rig) => string[]]>([
    ['the plugin on in Claude Code', (r) => { r.claude(r.claudeHome) }, () => [still('claude plugin list', CLAUDE_NEXT, `${PLUGIN_THERE} in ~/.claude`)]],
    ['the plugin off in Claude Code', (r) => { r.claude(r.claudeHome, { on: false }) }, () => [still('claude plugin list', CLAUDE_NEXT, `${PLUGIN_THERE} in ~/.claude`)]],
    ['the marketplace in Claude Code', (r) => { r.change(r.claudeHome, (now) => { now.extraKnownMarketplaces.openharness = { source: { source: 'directory', path: r.folder } } }) },
      () => [still('claude plugin list', '`claude plugin marketplace remove openharness` from your home folder', `${MARKETPLACE_THERE} in ~/.claude`)]],
    ['the plugin on in Codex', (r) => { r.codex(r.codexHome, table(PLUGIN) + TRUST + r.harnessToml()) }, () => [still('codex plugin list', `\`${CODEX_COMMAND}\``, `${PLUGIN_THERE} in ~/.codex`)]],
    ['the marketplace and trust records in Codex', (r) => { r.codex(r.codexHome, TRUST + r.harnessToml()) }, () => [
      `\`codex plugin list\` is still running: let it end, then remove Codex's trust records of the Harness Device plugin from ~/.codex/config.toml: its hooks.state tables that name ${PLUGIN}`,
      still('codex plugin list', '`codex plugin marketplace remove openharness`', `${MARKETPLACE_THERE} in ~/.codex`),
    ]],
  ])('found first, no record: %s is left and named, its engine not looked for', async (_, there, problems) => {
    const r = rig()
    there(r)
    const files = (): Array<string | null> => [textOf(join(r.claudeHome, 'settings.json')), r.config(r.codexHome)]
    const before = files()
    r.turns.claude = busy('claude', 'plugin list')
    r.turns.codex = busy('codex', 'plugin list')
    expect(await r.run()).toEqual({ ...NOTHING, running: true, problems: problems(r) })
    expect([r.calls, r.looked, r.started]).toEqual([[], [], [0]])
    expect(files()).toEqual(before)
  })

  it('found first, by a person who never had a dial: no line', async () => {
    const r = rig()
    r.change(r.claudeHome, (now) => { now.enabledPlugins['other@mine'] = true })
    r.codex(r.codexHome, table('other@mine') + OTHER_TRUST)
    const before = records(r)
    r.turns.claude = busy('claude', 'mcp list')
    r.turns.codex = busy('codex', 'plugin list')
    expect(await r.run()).toMatchObject(NOTHING)
    expect([r.calls, r.looked, records(r)]).toEqual([[], [], before])
  })

  it.each<[string, string, string]>([
    ['as the plugin is taken out', UNINSTALL, 'claude'],
    ['as it is asked what is there', LIST, 'claude'],
    ['as Codex is asked its version', '--version', 'codex'],
    ['as the plugin is taken out of Codex', REMOVE, 'codex'],
  ])('met later, %s: named by its fixed words, with no home, and the homes left from there on are named', async (_, command, name) => {
    const r = rig()
    const engine = name as DialEngine
    r.claude(r.claudeHome)
    const work = r.claude(r.at('work'))
    for (const home of [r.codexHome, r.at('named')]) r.codex(home, table(PLUGIN) + TRUST + r.harnessToml())
    const skills = r.skill(engine === 'claude' ? work : r.at('named'))
    r.setup({ plugin: VERSION, pluginHomes: [work], codexPlugin: { [r.codexHome]: VERSION, [r.at('named')]: VERSION }, homes: { claude: [], codex: [], [engine]: [skills] } })
    r.answers.set(`${engine} ~/.${engine}: ${command}`, BUSY(engine, 'plugin update'))
    const removal = await r.run()
    const line = `${engine} plugin update`
    expect(removal).toMatchObject({
      running: true,
      problems: engine === 'claude'
        ? [still(line, CLAUDE_NEXT, `${PLUGIN_THERE} in ~/.claude`), still(line, claudeIn(work, '~/work'), `${PLUGIN_THERE} in ~/work`)]
        : [still(line, `\`${CODEX_COMMAND}\``, `${PLUGIN_THERE} in ~/.codex`), still(line, codexIn(r.at('named')), `${PLUGIN_THERE} in ~/named`)],
      notes: [note(engine === 'claude' ? '~/work' : '~/named', line)],
    })
    expect(r.calls.filter((call) => call.startsWith(`${engine} `)).at(-1)).toBe(`${engine} ~/.${engine}: ${command}`)
    expect(removal.done).toContain(engine === 'claude' ? CODEX_OUT : CLAUDE_OUT)
    expect(textOf(join(skills, 'dial', 'SKILL.md'))).toBe(DIAL_SKILLS.claude)
  })

  // claudeStatus answers no version for one that was not asked, as it does for the desktop app's.
  it('met on Windows, as it is asked whether it is the desktop app: named, and Claude Code not said to be missing', async () => {
    const r = rig({ platform: 'win32' })
    r.claude(r.claudeHome)
    r.setup({ plugin: VERSION })
    r.answers.set(`claude ~/.claude: ${LIST}`, { code: 0, stdout: '[]' })
    r.state.on = (call) => { if (call.endsWith(LIST)) r.answers.set('claude ~/.claude: --version', BUSY('claude', 'mcp list')) }
    expect(await r.run()).toEqual({ ...NOTHING, running: true, problems: [still('claude mcp list', `\`claude plugin disable ${PLUGIN}\` from your home folder`, `${PLUGIN_THERE} in ~/.claude`)] })
  })

  it('in time as the uninstall starts, ended within the wait: the plugin goes, and nothing is said of it', async () => {
    const r = rig()
    r.codex(r.codexHome, table(PLUGIN) + TRUST + r.harnessToml())
    r.setup({ codexPlugin: { [r.codexHome]: VERSION } })
    const undo = recordRunning(r.dataDir, { engine: 'codex', words: 'plugin add', inTime: true })
    cleanup.push(undo)
    let slept = 0
    const runs = engineRuns(r.dataDir, undefined, { sleep: async () => { if (++slept === 3) undo() } })
    r.deps.hold = (engine, waitMs) => runs.hold(engine, waitMs)
    expect(await r.run()).toEqual({ ...NOTHING, done: [CODEX_OUT, CODEX_TRUST_OUT, CODEX_MARKETPLACE_OUT] })
    expect(slept).toBe(3)
  })

  it('is waited for 15 s at most, and no longer than the step has left: before each engine\'s first home, and by each call', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    r.codex(r.codexHome, table(PLUGIN) + r.harnessToml())
    r.setup({ plugin: VERSION })
    r.state.on = (call) => {
      if (call.endsWith(UNINSTALL)) r.state.now = DIAL_PLUGIN_STEP_MS - 4_000
      if (call === 'codex ~/.codex: --version') r.state.now = DIAL_PLUGIN_STEP_MS
    }
    await r.run()
    expect(r.holds).toEqual([['claude', 15_000], ['codex', 4_000]])
    expect(r.waits).toEqual([15_000, 15_000, 4_000, 4_000, 4_000, 4_000])
    const late = rig()
    let asked = 0
    late.deps.now = () => asked++ === 0 ? 0 : DIAL_PLUGIN_STEP_MS + 1
    await late.run()
    expect(late.holds).toEqual([['claude', 0], ['codex', 0]])
  })

  it('is asked of before its engine\'s first file is read', async () => {
    const r = rig()
    r.deps.hold = async (engine) => {
      // What the command under way wrote before it ended.
      if (engine === 'claude') r.claude(r.claudeHome)
      else r.codex(r.codexHome, table(PLUGIN) + r.harnessToml())
      return null
    }
    expect((await r.run()).done).toEqual([CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT, CODEX_OUT, CODEX_MARKETPLACE_OUT])
  })
})

describe('a command that cannot be recorded', () => {
  const UNRECORDED: Answer = { code: null, unrecorded: 'ENOSPC' }

  it.each([false, true])('found first: each home with something to take out says so and is untouched, and nothing is said to run (keepData %s)', async (keepData) => {
    const r = rig()
    r.claude(r.claudeHome)
    const orca = r.orca('orca')
    const [gone, empty, named] = [r.codex(r.at('gone'), TRUST + r.harnessToml()), r.codex(r.at('empty'), ''), r.codex(r.at('named'), table(PLUGIN) + TRUST)]
    r.codex(r.codexHome, table(PLUGIN) + TRUST + r.harnessToml())
    const skills = [gone, empty].map((home) => r.skill(home))
    r.setup({ plugin: VERSION, pluginHomes: [orca], codexPlugin: { [r.codexHome]: VERSION, [named]: VERSION }, homes: { claude: [], codex: skills } })
    const texts = [r.codexHome, gone, empty, named].map((home) => r.config(home))
    for (const engine of ['claude', 'codex'] as const) r.turns[engine] = { unrecorded: 'ENOSPC' }
    expect(await r.run(keepData)).toEqual({
      done: ['removed the dial skill from ~/gone/skills', 'removed the dial skill from ~/empty/skills'],
      notes: [],
      problems: [
        `Harness could not turn the Harness Device plugin off in ~/orca (record ENOSPC): run \`CLAUDE_CONFIG_DIR='${orca}' claude plugin disable ${PLUGIN}\` from ~/orca`,
        claudeLeft('record ENOSPC'),
        codexLeft('record ENOSPC'),
        `Harness could not take the Harness Device plugin out of Codex in ~/named (record ENOSPC): run \`CODEX_HOME='${named}' ${CODEX_COMMAND}\``,
        `Codex's trust records of the Harness Device plugin are still in ~/gone/config.toml (record ENOSPC): remove its hooks.state tables that name ${PLUGIN}`,
        `Harness could not take its plugin marketplace out of Codex in ~/gone (record ENOSPC): run \`CODEX_HOME='${gone}' codex ${MARKETPLACE_REMOVE}\``,
      ],
    })
    expect([r.calls, r.started]).toEqual([[], []])
    expect([r.codexHome, gone, empty, named].map((home) => r.config(home))).toEqual(texts)
    expect(readSetup(r.dataDir)).toMatchObject({ plugin: VERSION, pluginHomes: [orca], codexPlugin: { [r.codexHome]: VERSION, [named]: VERSION } })
  })

  it.each([false, true])('met by a call: that home and its engine\'s next ones say so, the other engine\'s are done (keepData %s)', async (keepData) => {
    const r = rig()
    r.claude(r.claudeHome)
    const work = r.claude(r.at('work'))
    r.codex(r.codexHome, table(PLUGIN) + r.harnessToml())
    r.setup({ plugin: VERSION, pluginHomes: [work] })
    r.answers.set(`claude ~/.claude: ${UNINSTALL}`, UNRECORDED)
    expect(await r.run(keepData)).toEqual({
      ...NOTHING, done: [CODEX_OUT, CODEX_MARKETPLACE_OUT],
      problems: [
        claudeLeft('record ENOSPC'),
        `Harness could not take the Harness Device plugin out of Claude Code in ~/work (record ENOSPC): run \`CLAUDE_CONFIG_DIR='${work}' ${CLAUDE_COMMAND}\` from ~/work`,
      ],
    })
    expect(r.calls.filter((call) => call.startsWith('claude '))).toEqual([`claude ~/.claude: ${LIST}`, `claude ~/.claude: ${UNINSTALL}`])
  })

  it('met on Windows, as it is asked whether it is the desktop app: said, and Claude Code not said to be missing', async () => {
    const r = rig({ platform: 'win32' })
    r.claude(r.claudeHome)
    r.setup({ plugin: VERSION })
    r.answers.set(`claude ~/.claude: ${LIST}`, { code: 0, stdout: '[]' })
    r.state.on = (call) => { if (call.endsWith(LIST)) r.answers.set('claude ~/.claude: --version', UNRECORDED) }
    expect(await r.run()).toEqual({
      ...NOTHING, problems: [`Harness could not take the Harness Device plugin out of Claude Code (record ENOSPC): run \`claude plugin disable ${PLUGIN}\` from your home folder`],
    })
  })

  it('with nothing to take out: nothing to say', async () => {
    const r = rig()
    for (const engine of ['claude', 'codex'] as const) r.turns[engine] = { unrecorded: 'EACCES' }
    expect(await r.run()).toEqual(NOTHING)
  })
})

describe('the records', () => {
  /** Everything set up and on: the default homes, an Orca account, a moved Claude Code home and another Codex home, with
   *  the skill in each record. */
  function everything(r: Rig) {
    r.claude(r.claudeHome)
    const orca = r.orca('orca')
    const command = r.orca('orca-command')
    const work = r.claude(r.at('work'))
    const named = r.codex(r.at('named'), table(PLUGIN) + TRUST + r.harnessToml())
    r.codex(r.codexHome, table(PLUGIN) + TRUST + r.harnessToml())
    const skills = { claude: r.skill(r.claudeHome), work: r.skill(work), codex: r.skill(r.codexHome) }
    r.setup({
      plugin: VERSION, vscode: VERSION, orca: VERSION, pluginHomes: [orca, work], codexPlugin: { [r.codexHome]: VERSION, [named]: VERSION },
      homes: { claude: [skills.claude, skills.work], codex: [skills.codex] },
    })
    writeRemoved(r.dataDir, 'cursor', true)
    writeRemoved(r.dataDir, 'claude', false, [skills.claude])
    writeRemoved(r.dataDir, 'codex', false, [skills.codex])
    writePluginHomes(r.dataDir, [command])
    return { orca, command, work, named, skills }
  }
  const bytes = (r: Rig): Array<string | null> => [DIAL_SETUP_FILE, DIAL_SKILL_FILE].map((name) => textOf(join(r.dataDir, name)))

  // Without keepData too: the data can outlive the uninstall (a file Windows holds, a data folder of the person's own).
  it.each([false, true])('what was taken out leaves both, and the rest of both stays (keepData %s)', async (keepData) => {
    const r = rig()
    everything(r)
    expect((await r.run(keepData)).problems).toEqual([])
    expect(json(join(r.dataDir, DIAL_SETUP_FILE))).toEqual({ dial: true, vscode: VERSION, orca: VERSION, homes: { claude: [], codex: [] }, pluginHomes: [] })
    expect(json(join(r.dataDir, DIAL_SKILL_FILE))).toEqual({ removed: { cursor: true } })
  })

  it('keepData: a home that was off, a skill gone, edited or the person\'s, and what failed keep theirs', async () => {
    const r = rig()
    r.claude(r.claudeHome, { on: false })
    const [off, failing] = [r.orca('orca-off', false), r.orca('orca-failing')]
    const codexOff = r.codex(r.at('codex-off'), table(PLUGIN, false) + r.harnessToml())
    const codexFailing = r.codex(r.at('codex-failing'), table(PLUGIN) + r.harnessToml())
    const gone = r.at('gone', 'skills')
    const [edited, theirs, written] = [r.skill(r.at('c'), OLD_SKILL), r.skill(r.at('d'), 'mine\n'), r.skill(r.at('e'))]
    r.setup({
      plugin: VERSION, pluginHomes: [off, failing], codexPlugin: { [codexOff]: VERSION, [codexFailing]: VERSION },
      homes: { claude: [gone, edited, written], codex: [theirs, written] },
    })
    writeRemoved(r.dataDir, 'codex', true, [written, edited])
    writePluginHomes(r.dataDir, [failing, off])
    r.answers.set(`claude ~/orca-failing: ${DISABLE}`, { code: 1 })
    r.answers.set(`codex ~/codex-failing: ${REMOVE}`, { code: 1 })
    expect((await r.run(true)).problems).toHaveLength(2)
    expect(readSetup(r.dataDir)).toEqual({
      dial: true, plugin: VERSION, pluginHomes: [off, failing], codexPlugin: { [codexOff]: VERSION, [codexFailing]: VERSION },
      homes: { claude: [gone, edited], codex: [theirs] },
    })
    expect(json(join(r.dataDir, DIAL_SKILL_FILE))).toEqual({ removed: { codex: true }, homes: { claude: [], codex: [edited] }, pluginHomes: [failing, off] })
  })

  // `claude plugin disable` leaves false, which the devices service reads as the person's (cable/dialPluginSetup.ts).
  it.each([false, true])('an Orca account turned off stays off after a later install, and that is said once, with what turns it on (keepData %s)', async (keepData) => {
    const r = rig()
    r.claude(r.claudeHome)
    const [a, b] = [r.orca('orca-a'), r.orca('orca-b')]
    r.setup({ plugin: VERSION, pluginHomes: [a, b] })
    expect(await r.run(keepData)).toEqual({
      ...NOTHING, done: ['turned the Harness Device plugin off in ~/orca-a', 'turned the Harness Device plugin off in ~/orca-b', CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT],
      notes: [ORCA_STAYS_OFF],
    })
    expect([a, b].map((home) => r.settings(home).enabledPlugins)).toEqual([{ [PLUGIN]: false }, { [PLUGIN]: false }])
  })

  it.each([false, true])('with no Orca account turned off now nothing is said of them (keepData %s)', async (keepData) => {
    const r = rig()
    r.claude(r.claudeHome)
    const [off, failing, work] = [r.orca('orca-off', false), r.orca('orca-failing'), r.claude(r.at('work'))]
    r.setup({ plugin: VERSION, pluginHomes: [off, failing, work] })
    r.answers.set(`claude ~/orca-failing: ${DISABLE}`, { code: 1 })
    const { done, notes } = await r.run(keepData)
    expect(done).toContain(CLAUDE_OUT)
    expect(notes).toEqual([])
  })

  it.each([false, true])('with nothing taken out nothing is written (keepData %s)', async (keepData) => {
    const r = rig()
    r.setup({ plugin: VERSION })
    writeRemoved(r.dataDir, 'claude', true)
    // A spelling of its own, which a write would lose.
    for (const name of [DIAL_SETUP_FILE, DIAL_SKILL_FILE]) writeFileSync(join(r.dataDir, name), ` ${textOf(join(r.dataDir, name))}`)
    const before = bytes(r)
    expect(await r.run(keepData)).toEqual(NOTHING)
    expect(bytes(r)).toEqual(before)
  })

  /** The devices' two plugin passes of a later CLI, over the records as they are now. */
  async function laterInstall(r: Rig): Promise<void> {
    const record = (part: Partial<DialSetupRecord>): boolean => writeSetup(r.dataDir, { ...readSetup(r.dataDir), ...part }) === undefined
    const plugin = { folder: r.folder, files: () => FILES }
    const count = (): void => {}
    await createDialPluginSetup({
      platform: r.deps.platform, version: LATER, home: r.claudeHome, plugin, count, now: () => 0,
      claude: async () => r.deps.claudeIn(r.claudeHome), claudeIn: async (home) => r.deps.claudeIn(home),
      orca: () => ({ homes: [], answered: true }), enabledByCommand: () => readPluginHomes(r.dataDir),
      pluginHomes: () => readSetup(r.dataDir).pluginHomes, recordPluginHomes: (pluginHomes) => record({ pluginHomes }),
      wanted: () => readRemoved(r.dataDir).claude !== true, recorded: () => readSetup(r.dataDir).plugin, record: (version) => record({ plugin: version }),
    }).pass()
    await codexSetup(r, LATER, r.codexHome).pass()
  }

  /** The devices' setup of Codex's plugin in [served], by a CLI at [version] that starts at [now]. */
  function codexSetup(r: Rig, version: string, served: string, now = 0) {
    return createDialCodexPluginSetup({
      platform: process.platform, version, plugin: { folder: r.folder, files: () => FILES }, count: () => {}, now: () => now, trust: trust.writePluginTrust,
      codex: async (home) => r.deps.codexIn(home), homes: () => [served],
      held: async () => false, codexRuns: async () => 'none', codexTurns: async () => [], free: async () => false, log: () => {}, pluginState: () => {}, codexVersion: () => {},
      wanted: () => readRemoved(r.dataDir).codex !== true, recorded: () => readSetup(r.dataDir).codexPlugin ?? {},
      record: (home, next) => {
        const codexPlugin = { ...readSetup(r.dataDir).codexPlugin }
        if (next === null) delete codexPlugin[home]
        else codexPlugin[home] = next
        return writeSetup(r.dataDir, { ...readSetup(r.dataDir), codexPlugin }) === undefined
      },
    })
  }

  // What the devices owe goes with their process: from there the record alone says where the plugin is.
  it.each(['a later disable', 'the uninstall'])('a plugin add left in a home that is not the default, a disable while it runs, the devices gone: %s takes it out once it ended', async (by) => {
    const r = rig()
    const work = r.codex(r.at('work'), '')
    const marketplace = harnessPath('claude-marketplace', r.at('account'))
    mkdirSync(dirname(marketplace), { recursive: true })
    symlinkSync(r.folder, marketplace, 'junction')
    const disable = async () => {
      const said: string[] = []
      const no = () => { throw new Error('codex disable asks for none of it') }
      const code = await runDeviceCommand(['codex', 'disable'], {
        dataDir: r.dataDir, home: r.at('account'), defaultClaudeHome: r.claudeHome, codexHome: r.codexHome, platform: 'darwin', port: 0, env: {}, cwd: '/',
        codexIn: (home) => async (...call) => (await r.deps.codexIn(home))!(...call),
        stdin: (async function* () {})(), codex: no, claude: no, claudeIn: no, claudeFiles: no, orcaHomes: no, vscode: no, orca: no, write: no,
        out: (line) => { said.push(line) }, err: (line) => { said.push(line) },
      })
      return { code, said }
    }
    r.setup({})
    const add = `plugin add ${PLUGIN} --json`
    r.answers.set(`codex ~/work: ${add}`, { code: null, timedOut: true, running: { engine: 'codex', words: 'plugin add', pid: 4242, began: 0, left: true } })
    await codexSetup(r, VERSION, work).pass()
    const ended = recordRunning(r.dataDir, { engine: 'codex', words: 'plugin add', minutes: 0 })
    try {
      expect(await disable()).toEqual({ code: 1, said: ['Codex has been working (plugin add) for 1 minute. Try again in a minute.'] })
      r.answers.clear()
      await (await r.deps.codexIn(work))!(add.split(' '), 0)
    } finally {
      ended()
    }
    // Another devices process, its hour up.
    await codexSetup(r, VERSION, work, 4_000_000).pass()
    expect(r.config(work)).toContain(table(PLUGIN))

    if (by === 'a later disable') expect(await disable()).toEqual({ code: 0, said: [] })
    else {
      expect(await r.run(true)).toEqual({ ...NOTHING, done: [`${CODEX_OUT} in ~/work`, `${CODEX_MARKETPLACE_OUT} in ~/work`] })
      expect(readSetup(r.dataDir).codexPlugin).toBeUndefined()
    }
    expect(r.config(work)).not.toContain(PLUGIN)
  })

  it.each([false, true])('a later install over records that stayed sets the plugin up again in both engines (keepData %s)', async (keepData) => {
    const r = rig()
    everything(r)
    await r.run(keepData)
    expect([r.settings(r.claudeHome).enabledPlugins, r.config(r.codexHome)]).toEqual([{}, ''])
    await laterInstall(r)
    expect(r.settings(r.claudeHome)).toMatchObject({ enabledPlugins: { [PLUGIN]: true }, extraKnownMarketplaces: { openharness: { source: { path: r.folder } } } })
    expect(r.config(r.codexHome)).toContain(table(PLUGIN))
    expect(readSetup(r.dataDir)).toMatchObject({ plugin: LATER, codexPlugin: { [r.codexHome]: LATER } })
  })

  it('keepData: a later install leaves a plugin the person had turned off as they left it', async () => {
    const r = rig()
    r.claude(r.claudeHome, { on: false })
    r.codex(r.codexHome, table(PLUGIN, false) + r.harnessToml())
    r.setup({ plugin: VERSION, codexPlugin: { [r.codexHome]: VERSION } })
    expect((await r.run(true)).done).toEqual([CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT, CODEX_OUT, CODEX_MARKETPLACE_OUT])
    await laterInstall(r)
    expect(r.settings(r.claudeHome).enabledPlugins).toEqual({})
    expect(r.config(r.codexHome)).not.toContain(PLUGIN)
  })

  // With no version recorded a later install would take the plugin gone as never set up, and turn it on.
  it('keepData: a plugin off with no version recorded stays as the person left it, in this step and a later install', async () => {
    const r = rig()
    r.claude(r.claudeHome, { on: false })
    const [work, listed] = [r.claude(r.at('work'), { on: false }), r.claude(r.at('listed'), { on: false })]
    const [own, other] = [table(PLUGIN, false) + TRUST + r.harnessToml(), table(PLUGIN, false) + r.harnessToml()]
    const codex = r.codex(r.at('codex'), other)
    r.codex(r.codexHome, own)
    r.setup({ pluginHomes: [listed], homes: { claude: [join(work, 'skills')], codex: [join(codex, 'skills')] } })
    const before = [r.claudeHome, work, listed].map(r.settings)
    expect(await r.run(true)).toEqual(NOTHING)
    expect([r.calls, r.looked]).toEqual([[], []])
    expect([[r.claudeHome, work, listed].map(r.settings), r.config(r.codexHome), r.config(codex)]).toEqual([before, own, other])
    await laterInstall(r)
    expect(r.settings(r.claudeHome)).toEqual(before[0])
    expect(r.config(r.codexHome)).toBe(own)
  })

  // A later install sets such a home up as a first one, and would turn it on there.
  it('keepData: a plugin off in a home whose plugin add was left stays as the person left it, in this step and a later install', async () => {
    const r = rig()
    const own = table(PLUGIN, false) + TRUST + r.harnessToml()
    r.codex(r.codexHome, own)
    r.setup({ codexPlugin: { [r.codexHome]: '0.0.0' } })
    expect(await r.run(true)).toEqual(NOTHING)
    expect([r.calls, r.looked]).toEqual([[], []])
    await laterInstall(r)
    expect(r.config(r.codexHome)).toBe(own)
  })

  it.each([false, true])('a home whose plugin add was left: the plugin goes, with no marketplace left too, and its record (keepData %s)', async (keepData) => {
    const r = rig()
    const work = r.codex(r.at('work'), table(PLUGIN) + r.harnessToml())
    const bare = r.codex(r.at('bare'), table(PLUGIN))
    r.setup({ codexPlugin: { [work]: '0.0.0', [bare]: '0.0.0' } })
    expect((await r.run(keepData)).done).toEqual([`${CODEX_OUT} in ~/work`, `${CODEX_MARKETPLACE_OUT} in ~/work`, `${CODEX_OUT} in ~/bare`])
    expect(readSetup(r.dataDir).codexPlugin).toBeUndefined()
  })

  it('keepData: a plugin off whose record cannot be read stays as the person left it', async () => {
    const r = rig()
    r.claude(r.claudeHome, { on: false })
    r.codex(r.codexHome, table(PLUGIN, false) + r.harnessToml())
    mkdirSync(join(r.dataDir, DIAL_SETUP_FILE))
    expect((await r.run(true)).done).toEqual([])
    expect(r.calls).toEqual([])
  })

  it('a record that cannot be read is a problem and is not written; the other is, and the default homes are done', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    const skills = r.skill(r.claudeHome)
    writeRemoved(r.dataDir, 'claude', false, [skills])
    // A folder at its path opens on some systems and reads on none.
    mkdirSync(join(r.dataDir, DIAL_SETUP_FILE))
    expect(await r.run(true)).toEqual({
      ...NOTHING, done: [CLAUDE_OUT, CLAUDE_MARKETPLACE_OUT, 'removed the dial skill from ~/.claude/skills'],
      problems: ['could not read ~/data/dial-setup.json: homes only it names may still have the Harness Device plugin and the dial skill'],
    })
    expect(readWritten(r.dataDir).claude).toEqual([])
    expect(existsSync(join(r.dataDir, DIAL_SETUP_FILE))).toBe(true)
  })

  it('neither record read: both are said and nothing is written', async () => {
    const r = rig()
    r.claude(r.claudeHome)
    r.skill(r.claudeHome)
    for (const name of [DIAL_SETUP_FILE, DIAL_SKILL_FILE]) mkdirSync(join(r.dataDir, name))
    expect((await r.run(true)).problems).toEqual([DIAL_SETUP_FILE, DIAL_SKILL_FILE]
      .map((name) => `could not read ~/data/${name}: homes only it names may still have the Harness Device plugin and the dial skill`))
    expect(r.settings(r.claudeHome).enabledPlugins).toEqual({})
  })

  it('the person\'s removal marks not read: the folders stay recorded, as a write would lose the marks', async () => {
    const r = rig()
    const skills = r.skill(r.claudeHome)
    writeRemoved(r.dataDir, 'claude', true, [skills])
    vi.spyOn(records, 'readRemoved').mockReturnValue({ unread: true })
    const before = bytes(r)
    expect(await r.run(true)).toMatchObject({ done: ['removed the dial skill from ~/.claude/skills'], problems: [expect.stringContaining('could not read ~/data/dial-skill.json')] })
    expect(bytes(r)).toEqual(before)
  })

  // Without keepData the files go next, and the uninstall says by name each one that stays.
  it.skipIf(onWindows).each([[false, 'a note'], [true, 'a problem']])('a record that could not be saved (keepData %s) is %s', async (keepData) => {
    const r = rig()
    everything(r)
    chmodSync(r.dataDir, 0o500)
    cleanup.push(() => chmodSync(r.dataDir, 0o700))
    const unsaved = [DIAL_SETUP_FILE, DIAL_SKILL_FILE].map((name) => `could not save ~/data/${name} (EACCES): a later install may leave the dial off where it was taken out`)
    const { notes, problems } = await r.run(keepData)
    expect({ notes, problems }).toEqual(keepData ? { notes: [ORCA_STAYS_OFF], problems: unsaved } : { notes: [ORCA_STAYS_OFF, ...unsaved], problems: [] })
  })

  it.each([false, true])('run again after a full pass (keepData %s): no call, and nothing to say', async (keepData) => {
    const r = rig()
    everything(r)
    expect(await r.run(keepData)).toMatchObject({ done: expect.arrayContaining([CLAUDE_OUT, CODEX_OUT]), problems: [] })
    r.calls.length = 0
    r.looked.length = 0
    expect(await r.run(keepData)).toEqual(NOTHING)
    expect([r.calls, r.looked]).toEqual([[], []])
  })
})
