/**
 * The dial setup's Codex plugin pass against a fake `codex` in each throwaway Codex home: a run that answers as
 * codex-cli 0.172.0 does (codexPlugin.spec.ts's), writing what Codex writes into that home, with a fake clock and the
 * trust writer watched. The real `codex` and ~/.codex are never touched.
 */
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeAnswer, ClaudePluginFiles, ClaudeRun } from '../devices/claudePlugin.js'
import * as codexPlugin from '../devices/codexPlugin.js'
import { carriedCodexHash, type CodexRun, HASHES_ON_FAILURE_CODEX, installedRoot, MIN_CODEX } from '../devices/codexPlugin.js'
import { readConfigText, writePluginTrust } from '../devices/codexPluginTrust.js'
import { MAX_HOMES } from '../devices/dialSkillFiles.js'
import { RACY_WINDOW_MS } from '../engines/kit/identityScan.js'
import type { DialCodexPluginState, DialCodexVersion } from '../lib/dialUsageContract.js'
import type { RunningCommand } from '../lib/engineRuns.js'
import { CODEX_SETUP_COUNTS, createDialCodexPluginSetup, TURN_GRACE_MS, TURN_HOLD_MS, type DialCodexPluginSetup, type DialCodexPluginSetupDeps } from './dialCodexPluginSetup.js'
import { createEngineTally } from './engineTally.js'

// A copy of the module, so a test can watch what the pass asks of it.
vi.mock('../devices/codexPlugin.js', async (original) => ({ ...await original<object>() }))
/** Paths whose stat a test froze: each answers its first stat after, as a Windows folder does within one tick, whose
 *  size is 0 and whose times move per ~15.6 ms (#4924). */
const frozen = vi.hoisted(() => ({ paths: new Set<string>(), first: new Map<string, unknown>() }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  const statSync = ((...args: Parameters<typeof actual.statSync>) => {
    const path = String(args[0])
    if (!frozen.paths.has(path)) return actual.statSync(...args)
    if (!frozen.first.has(path)) frozen.first.set(path, actual.statSync(...args))
    return frozen.first.get(path)
  }) as typeof actual.statSync
  return { ...actual, statSync }
})

const PLUGIN = 'harness-device@openharness'
const ADD = `plugin add ${PLUGIN} --json`
const REMOVE = `plugin remove ${PLUGIN}`
const OWN_GIT = '[marketplaces.openharness]\nsource_type = "git"\nsource = "https://github.com/autonomous-ai/openharness.git"\n'
const HOUR = 3_600_000
const VERSION = '0.6.59'
/** What a home whose `plugin add` was left is recorded under. */
const NOT_SET_UP = '0.0.0'
const WAITS = '[device] codex plugin · update waits · codex may run'
const APPLIED = '[device] codex plugin · update applied'
const TURN_WAITS = '[device] codex plugin · update waits · codex turn'
const HOLD_ENDED = '[device] codex plugin · codex turn · hold ended · 30 min'

/** The device plugin as Codex installs it (codexPluginTrust.spec.ts's tree), under the marketplace folder's path. */
const DEVICE: Readonly<Record<string, string>> = {
  '.codex-plugin/plugin.json': '{"name":"harness-device","hooks":"./hooks/codex.json"}\n',
  'hooks/codex.json': '{"hooks":{"PermissionRequest":[{"matcher":"*","hooks":[{"type":"command","command":"fixture permission","onFailure":"continue","timeout":5}]}],"PreToolUse":[{"matcher":"request_user_input","hooks":[{"type":"command","command":"fixture question","onFailure":"continue","timeout":5}]}]}}\n',
  'hooks/codex-asked': '#!/bin/sh\nexit 0\n',
  'README.md': 'fixture\n',
}
const carried = (device: Readonly<Record<string, string>> = DEVICE): ClaudePluginFiles => ({
  files: {
    '.claude-plugin/marketplace.json': '{"name":"openharness","plugins":[{"name":"harness-device","source":"./plugins/harness-device"}]}\n',
    ...Object.fromEntries(Object.entries(device).map(([path, text]) => [`plugins/harness-device/${path}`, text])),
  },
  executable: ['plugins/harness-device/hooks/codex-asked'],
})
const FILES = carried()
const EXPECTED = carriedCodexHash(FILES, process.platform)

const folders: string[] = []
/** Folders a spec made unreadable, made readable again before they are removed. */
const locked: string[] = []
afterEach(() => {
  frozen.paths.clear()
  frozen.first.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const dir of locked.splice(0)) chmodSync(dir, 0o700)
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'dial-codex-'))
  folders.push(dir)
  return realpathSync(dir)
}

/** A Codex home, by its real path, with [config] as its config.toml, or none. */
function codexHome(config?: string): string {
  const home = join(temp(), '.codex')
  mkdirSync(home)
  if (config !== undefined) writeFileSync(join(home, 'config.toml'), config)
  return home
}
const configFile = (home: string): string => join(home, 'config.toml')
const configOf = (home: string): string => readFileSync(configFile(home), 'utf8')
/** The trust records' fingerprints in [home]'s config.toml, by key. */
const contentHashes = (home: string): unknown[] => {
  const state = (parseToml(configOf(home)) as { hooks?: { state?: Record<string, { trusted_content_hash?: unknown }> } }).hooks?.state ?? {}
  return Object.keys(state).sort().map((key) => state[key].trusted_content_hash)
}
/** [home]'s config.toml without its trust records, as another writer could leave it. */
const withoutTrust = (home: string): void => {
  const text = configOf(home)
  writeFileSync(configFile(home), text.slice(0, text.indexOf('[hooks.state')))
}

/** The carried copy written into [home] as Codex installs it, with no `codex` run, old as an install is by the next pass:
 *  a folder made this moment is inside the racy window, whose stamp is never kept (#4924). */
const installCarried = (home: string): void => {
  for (const [path, text] of Object.entries(DEVICE)) {
    mkdirSync(join(installedRoot(home), path, '..'), { recursive: true })
    writeFileSync(join(installedRoot(home), path), text)
  }
  touch(home)
}

let tick = 0
/** A new time on the installed folder, as Codex's own reinstall or a file added by hand gives it. */
const touch = (home: string): void => {
  const at = new Date(Date.UTC(2020, 0, 1) + ++tick * 1000)
  utimesSync(installedRoot(home), at, at)
}

/** A file standing for one `codex` binary, which a test can touch as an upgrade does. */
const binary = (): string => {
  const bin = join(temp(), 'codex')
  writeFileSync(bin, '')
  return bin
}

const working: RunningCommand = { engine: 'codex', words: 'plugin add', pid: 4242, began: 0, left: true }
/** This call's own command, left at its time; one not started beside another that runs; one that could not be recorded. */
const LEFT: ClaudeAnswer = { code: null, stdout: '', stderr: '', timedOut: true, running: working }
const BUSY: ClaudeAnswer = { code: null, stdout: '', stderr: '', busy: true, running: working }
const UNRECORDED: ClaudeAnswer = { code: null, stdout: '', stderr: '', unrecorded: 'ENOSPC' }
/** Each with what the setup counts of it. */
const NOT_OVER: Array<[reason: string, answer: ClaudeAnswer]> = [['busy', BUSY], ['still running', LEFT], ['record ENOSPC', UNRECORDED]]

interface FakeOptions {
  /** Read at each `--version`, so a spec can change it. */
  version?: string
  /** Calls that exit 1, with a line naming the home as Codex's own does. */
  fail?: string[]
  /** Calls answered so, which change nothing. */
  instead?: Record<string, ClaudeAnswer>
  /** Sees each call before it is answered. */
  on?: (call: string) => void
  /** Changes the copy `plugin add` made, as a marketplace that is not the carried copy would. */
  installed?: (root: string) => void
  /** What `plugin add` prints in place of its JSON, its copy made. */
  printed?: string
  /** The binary the run names, whose `--version` answer is kept by its path and time (codexPlugin.ts askVersion). */
  bin?: string
}

/**
 * A `codex` for [home] that answers as codex-cli 0.172.0: `marketplace add` records the folder by its canonical path,
 * `plugin add` copies the marketplace's plugin into the cache, turns it on and prints its JSON, `plugin remove` takes
 * both out again.
 */
function fakeCodex(home: string, folder: string, options: FakeOptions = {}) {
  const { fail = [], instead = {}, on, installed, printed, bin } = options
  const calls: string[] = []
  const append = (text: string): void => writeFileSync(configFile(home), `${existsSync(configFile(home)) ? configOf(home) : ''}${text}`)
  const answer = (stdout = ''): ClaudeAnswer => ({ code: 0, stdout, stderr: '' })
  const run: ClaudeRun = async (args) => {
    const call = args.join(' ')
    calls.push(call)
    on?.(call)
    if (instead[call]) return instead[call]
    if (fail.includes(call)) return { code: 1, stdout: '', stderr: `Error: ${home}/config.toml is read-only\n` }
    if (call === '--version') return answer(`codex-cli ${options.version ?? MIN_CODEX}\n`)
    if (call === `plugin marketplace add ${folder}`) {
      append(`[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(realpathSync(folder))}\n`)
    }
    if (call === ADD) {
      rmSync(installedRoot(home), { recursive: true, force: true })
      cpSync(join(folder, 'plugins', 'harness-device'), installedRoot(home), { recursive: true })
      installed?.(installedRoot(home))
      // Old, as an install is by the next pass: a folder made this moment is inside the racy window (#4924).
      touch(home)
      if (!configOf(home).includes(`[plugins."${PLUGIN}"]`)) append(`[plugins."${PLUGIN}"]\nenabled = true\n`)
      return answer(printed ?? JSON.stringify({ pluginId: PLUGIN, version: 'local', installedPath: installedRoot(home) }))
    }
    if (call === REMOVE) {
      rmSync(installedRoot(home), { recursive: true, force: true })
      writeFileSync(configFile(home), configOf(home).replace(`[plugins."${PLUGIN}"]\nenabled = true\n`, ''))
    }
    return answer()
  }
  return { run: bin === undefined ? run : Object.assign(run, { bin }), calls }
}

type Counted = [string] | [string, string]

/** A pass over throwaway Codex homes: Codex found in each, wanted, this CLI carrying the fixture copy, and a record that
 *  refuses a 65th home as dialHomeSetup's does. */
function rig(over: Partial<DialCodexPluginSetupDeps> = {}) {
  const marketplace = join(temp(), 'claude-marketplace')
  const state = {
    homes: [] as string[],
    wanted: true as boolean | undefined,
    recorded: {} as Record<string, string>,
    saves: true,
    now: 0,
    /** What cli.js carries: null in a run from the sources. */
    files: FILES as ClaudePluginFiles | null,
    found: true,
    /** Whether a command of Codex's has its turn, as the record says. */
    held: false,
    /** Which Codex runs on this computer, as the process table says. */
    running: 'none' as 'live' | 'daemon' | 'none',
    /** How long ago each Codex agent the devices list as working was last active. */
    turns: [] as number[],
  }
  const options = new Map<string, FakeOptions>()
  const fakes = new Map<string, ReturnType<typeof fakeCodex>>()
  /** [home]'s `codex`, made at its first use with that home's options. */
  const fake = (home: string): ReturnType<typeof fakeCodex> => {
    let codex = fakes.get(home)
    if (!codex) fakes.set(home, codex = fakeCodex(home, marketplace, options.get(home)))
    return codex
  }
  /** Each lookup of Codex: a step's, and each pass's that reached a home, for Codex's version. */
  const looked: string[] = []
  const shells: boolean[] = []
  const counted: Counted[] = []
  const records: Array<[string, string | null]> = []
  const trust = vi.fn<DialCodexPluginSetupDeps['trust']>((home, root, expected) => writePluginTrust(home, root, expected))
  const wanted = vi.fn(() => state.wanted)
  const held = vi.fn(async () => state.held)
  const codexRuns = vi.fn(async () => state.running)
  const codexTurns = vi.fn(async () => state.turns)
  /** free()'s one answer, which a test gives: until then it waits, as for a command of Codex's within its time. */
  let answer!: (isFree: boolean) => void
  const freed = new Promise<boolean>((resolve) => { answer = resolve })
  const free = vi.fn(() => freed)
  const logs: string[] = []
  const states: DialCodexPluginState[] = []
  const versions: DialCodexVersion[] = []
  const deps: DialCodexPluginSetupDeps = {
    platform: process.platform,
    version: VERSION,
    codex: async (home, shell) => {
      looked.push(home)
      shells.push(shell)
      return state.found ? fake(home).run : null
    },
    plugin: { folder: marketplace, files: () => state.files },
    homes: () => state.homes,
    wanted,
    recorded: () => state.recorded,
    record: (home, version) => {
      records.push([home, version])
      if (!state.saves) return false
      const next = { ...state.recorded }
      if (version === null) delete next[home]
      else if (!Object.hasOwn(next, home) && Object.keys(next).length >= MAX_HOMES) return false
      else next[home] = version
      state.recorded = next
      return true
    },
    trust,
    held,
    codexRuns,
    codexTurns,
    free,
    log: (line) => { logs.push(line) },
    now: () => state.now,
    count: (kind, reason) => { counted.push(reason === undefined ? [kind] : [kind, reason]) },
    pluginState: (state) => { states.push(state) },
    codexVersion: (version) => { versions.push(version) },
    ...over,
  }
  /** Another devices process over the same record, as after a CLI update. */
  const make = (more: Partial<DialCodexPluginSetupDeps> = {}) => createDialCodexPluginSetup({ ...deps, ...more })
  const setup = make()
  /** The states [pass] told, alone: what earlier passes told is cleared first. */
  const told = async (pass: DialCodexPluginSetup = setup): Promise<DialCodexPluginState[]> => {
    states.length = 0
    await pass.pass()
    return [...states]
  }
  /** The versions [pass] told, alone. */
  const toldVersions = async (pass: DialCodexPluginSetup = setup): Promise<DialCodexVersion[]> => {
    versions.length = 0
    await pass.pass()
    return [...versions]
  }
  return { setup, make, told, toldVersions, state, options, fake, looked, shells, counted, records, trust, wanted, held, codexRuns, codexTurns, free, answerFree: (isFree: boolean) => answer(isFree), logs, marketplace }
}

/** Sets the setup's clock and the wall clock askVersion keeps its answers by (codexPlugin.ts) to [ms] past now. */
function clocks(r: ReturnType<typeof rig>): (ms: number) => void {
  vi.useFakeTimers({ toFake: ['Date'] })
  const start = Date.now()
  return (ms) => {
    r.state.now = ms
    vi.setSystemTime(start + ms)
  }
}

/** What runs once the event loop turns: a pass started unawaited runs to its end on promises alone. */
const settled = (): Promise<unknown> => new Promise((resolve) => setImmediate(resolve))

describe('createDialCodexPluginSetup', () => {
  it('counts what the plugin setup counts, then untrusted and skipped', () => {
    expect(CODEX_SETUP_COUNTS).toEqual(['set up', 'updated', 'failed', 'left removed', 'untrusted', 'skipped'])
  })

  it('installs once into each home it serves, by real path, and records this version for each', async () => {
    const r = rig()
    const a = codexHome(), b = codexHome()
    const link = join(temp(), 'b')
    symlinkSync(b, link, 'junction')
    r.state.homes = [a, b, a, link]
    for (const home of [a, b]) r.options.set(home, { bin: binary() })
    await r.setup.pass()
    // Codex's version through the pass's last lookup, whose binary's answer is kept.
    expect(r.looked).toEqual([a, b])
    for (const home of [a, b]) expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])
    expect(r.state.recorded).toEqual({ [a]: VERSION, [b]: VERSION })
    expect(r.counted).toEqual([['set up'], ['set up']])

    // Then the first home's, for Codex's version alone.
    await r.setup.pass()
    expect(r.looked).toEqual([a, b, a])
    for (const home of [a, b]) expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])
  })

  // A dial elsewhere seen while the start's pass runs (#5597): the pass asked then runs once more after it.
  it('a pass asked while one runs runs once more after it, and serves the homes as they are then', async () => {
    const r = rig()
    const a = codexHome(), b = codexHome()
    for (const home of [a, b]) r.options.set(home, { bin: binary() })
    r.state.homes = [a]
    let open!: () => void
    const gate = new Promise<void>((resolve) => { open = resolve })
    const setup = r.make({ codex: async (home) => {
      await gate
      return r.fake(home).run
    } })
    const first = setup.pass()
    // The first pass waits on its lookup, its homes read.
    await settled()
    const second = setup.pass()
    r.state.homes = [a, b]
    open()
    await Promise.all([first, second])
    expect(r.state.recorded).toEqual({ [a]: VERSION, [b]: VERSION })
    expect(r.fake(b).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])
  })

  it('trust is written after the install and again after an update', async () => {
    const r = rig()
    const home = codexHome('model = "gpt-5"\n')
    r.state.homes = [home]
    r.options.set(home, { bin: binary() })
    await r.setup.pass()
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])

    // A CLI update carrying a changed file: another process, at another version. Codex's binary is unchanged, so its
    // version is not asked again.
    const changed = carried({ ...DEVICE, 'README.md': 'fixture, updated\n' })
    await r.make({ version: '0.6.60', plugin: { folder: r.marketplace, files: () => changed } }).pass()
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD, ADD])
    const updated = carriedCodexHash(changed, process.platform)
    expect(updated).not.toBe(EXPECTED)
    expect(contentHashes(home)).toEqual([updated, updated])
    expect(r.state.recorded).toEqual({ [home]: '0.6.60' })
    expect(r.counted).toEqual([['set up'], ['updated']])
  })

  it('a CLI update that changes no plugin file runs no codex, leaves the folder, and writes nothing while trust holds', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { bin: binary() })
    await r.setup.pass()
    const calls = [...r.fake(home).calls]
    const { ino, mtimeMs } = statSync(installedRoot(home))
    const config = configOf(home)

    await r.make({ version: '0.6.60' }).pass()
    expect(r.fake(home).calls).toEqual(calls)
    expect(statSync(installedRoot(home))).toMatchObject({ ino, mtimeMs })
    expect(configOf(home)).toBe(config)
    expect(r.records).toEqual([[home, VERSION]])
    expect(r.counted).toEqual([['set up']])
  })

  it('a home whose trust records lack the carried copy is healed at the first pass after an update, with no codex', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { bin: binary() })
    await r.setup.pass()
    const calls = [...r.fake(home).calls]
    withoutTrust(home)

    await r.make({ version: '0.6.60' }).pass()
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
    expect(r.fake(home).calls).toEqual(calls)
  })

  it('a home with the carried copy installed and on but no record is trusted and recorded with no codex, and counted set up', async () => {
    const r = rig()
    const home = codexHome(`[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(r.marketplace)}\n[plugins."${PLUGIN}"]\nenabled = true\n`)
    installCarried(home)
    r.state.homes = [home]
    await r.setup.pass()
    // Only Codex's version is asked.
    expect(r.fake(home).calls).toEqual(['--version'])
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
    expect(r.state.recorded).toEqual({ [home]: VERSION })
    expect(r.counted).toEqual([['set up']])
  })

  it('a pass with every home current runs no codex and computes no fingerprint while neither stat changed', async () => {
    const r = rig()
    const hashed = vi.spyOn(codexPlugin, 'carriedCodexHash')
    r.state.homes = [codexHome(), codexHome()]
    await r.setup.pass()
    expect(r.looked).toHaveLength(2)
    r.wanted.mockClear()
    r.trust.mockClear()

    // Codex is looked up for its version alone.
    await r.setup.pass()
    await r.setup.pass()
    expect(r.looked).toHaveLength(4)
    expect(r.wanted).not.toHaveBeenCalled()
    expect(r.trust).not.toHaveBeenCalled()
    // The carried copy's, once a process.
    expect(hashed).toHaveBeenCalledTimes(1)
  })

  it('looks again at a plugin folder changed in the same tick as a look', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    // Dated ahead: an mtime ahead of the clock is always inside the racy window, so a stall cannot age the frozen folder out of it (#4924).
    const future = new Date(Date.now() + 60_000)
    utimesSync(installedRoot(home), future, future)
    frozen.paths.add(installedRoot(home))
    await r.setup.pass()
    r.trust.mockClear()

    // A file added within the same tick: the folder's stat is the one the last look took.
    writeFileSync(join(installedRoot(home), 'added.md'), 'added\n')
    await r.setup.pass()
    expect(r.trust).toHaveBeenCalledWith(home, installedRoot(home), EXPECTED)
  })

  it('a folder inside the racy window is looked at once more, then kept, with no codex step but its version', async () => {
    const r = rig()
    const at = clocks(r)
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    const calls = r.fake(home).calls.length
    // A whole second, which every filesystem keeps exactly: NTFS can round a fraction up past the window's edge below.
    const changed = new Date(Math.floor(Date.now() / 1000) * 1000)
    utimesSync(installedRoot(home), changed, changed)
    r.trust.mockClear()

    await r.setup.pass()
    expect(r.trust).toHaveBeenCalledTimes(1)
    await r.setup.pass()
    expect(r.trust).toHaveBeenCalledTimes(2)
    at(RACY_WINDOW_MS)
    await r.setup.pass()
    expect(r.trust).toHaveBeenCalledTimes(3)
    await r.setup.pass()
    expect(r.trust).toHaveBeenCalledTimes(3)
    expect(new Set(r.fake(home).calls.slice(calls))).toEqual(new Set(['--version']))
  })

  it('the re-check writes trust again for a folder that matches', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    r.trust.mockClear()
    withoutTrust(home)
    expect(contentHashes(home)).toEqual([])

    await r.setup.pass()
    expect(r.trust).toHaveBeenCalledTimes(1)
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
    // Codex's version alone, each pass.
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD, '--version', '--version'])
    expect(r.counted).toEqual([['set up']])
  })

  it('the re-check after Codex reinstalled the same copy', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    r.trust.mockClear()
    rmSync(installedRoot(home), { recursive: true, force: true })
    cpSync(join(r.marketplace, 'plugins', 'harness-device'), installedRoot(home), { recursive: true })
    touch(home)
    writeFileSync(configFile(home), configOf(home).replaceAll(EXPECTED, `sha256:${'0'.repeat(64)}`))

    await r.setup.pass()
    expect(r.trust).toHaveBeenCalledTimes(1)
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD, '--version', '--version'])
  })

  it('a change to config.toml right after an install\'s trust write is checked', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    // Another writer drops the records while the pass reads dial-skill.json after the install.
    let added = false
    r.options.set(home, { on: (call) => { if (call === ADD) added = true } })
    r.wanted.mockImplementation(() => {
      if (added) withoutTrust(home)
      added = false
      return r.state.wanted
    })
    await r.setup.pass()
    await r.setup.pass()
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
  })

  /** A rig whose re-check runs [then] once, right after the trust write, while [racing]. */
  function racing(then: (home: string, root: string) => void) {
    const race = { on: false }
    const trust = vi.fn<DialCodexPluginSetupDeps['trust']>((home, root, expected) => {
      const wrote = writePluginTrust(home, root, expected)
      if (race.on) then(home, root)
      race.on = false
      return wrote
    })
    return { ...rig({ trust }), race }
  }

  it('a change to config.toml right after a re-check\'s write is checked at the next pass', async () => {
    const r = racing((home) => withoutTrust(home))
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    withoutTrust(home)
    r.race.on = true
    await r.setup.pass()
    await r.setup.pass()
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
  })

  it('a change to the installed folder right after a re-check\'s fingerprint is checked at the next pass', async () => {
    // Codex reinstalls another copy just after the folder was fingerprinted.
    const r = racing((home, root) => {
      writeFileSync(join(root, 'README.md'), 'fixture, edited\n')
      touch(home)
    })
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    touch(home)
    r.race.on = true
    await r.setup.pass()
    await r.setup.pass()
    expect(r.counted).toEqual([['set up'], ['updated']])
  })

  it('a folder edited after it was trusted is added again from Harness\'s folder, then trusted', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    /** config.toml as each `plugin add` starts. */
    const atAdd: string[] = []
    r.options.set(home, { on: (call) => { if (call === ADD) atAdd.push(configOf(home)) } })
    await r.setup.pass()
    const config = configOf(home)
    appendFileSync(join(installedRoot(home), 'README.md'), 'edited\n')
    touch(home)

    await r.setup.pass()
    expect(r.fake(home).calls.slice(-3)).toEqual(['--version', ADD, '--version'])
    // Never trusted while it differs: config.toml is as the setup left it when the add starts.
    expect(atAdd).toHaveLength(2)
    expect(atAdd[1]).toBe(config)
    expect(readFileSync(join(installedRoot(home), 'README.md'), 'utf8')).toBe(DEVICE['README.md'])
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
    expect(r.counted).toEqual([['set up'], ['updated']])
  })

  it('a copy Codex installs that is not the carried one is set up untrusted, and said once', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    // As a GitHub `main` holds the plugin's tests beside it.
    r.options.set(home, { installed: (root) => {
      mkdirSync(join(root, 'test'))
      writeFileSync(join(root, 'test', 'case.mjs'), 'test\n')
    } })
    await r.setup.pass()
    expect(contentHashes(home)).toEqual([])
    expect(r.state.recorded).toEqual({ [home]: VERSION })
    expect(r.counted).toEqual([['set up'], ['untrusted', 'differs']])
  })

  it('an add that leaves the folder differing is said untrusted once and waits its hour: one add, not one a pass', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    // From the second add on, a copy that is not the carried one, as a marketplace that is not Harness's gives.
    let theirs = false
    r.options.set(home, { installed: (root) => { if (theirs) writeFileSync(join(root, 'README.md'), 'fixture, theirs\n') } })
    await r.setup.pass()
    theirs = true
    appendFileSync(join(installedRoot(home), 'README.md'), 'edited\n')
    r.trust.mockClear()
    const adds = (): number => r.fake(home).calls.filter((call) => call === ADD).length
    for (let at = 0; at < 3; at++) {
      touch(home)
      await r.setup.pass()
    }
    expect(adds()).toBe(2)
    expect(r.trust).toHaveBeenCalledTimes(1)
    expect(r.counted).toEqual([['set up'], ['updated'], ['untrusted', 'differs']])

    r.state.now += HOUR
    await r.setup.pass()
    expect(adds()).toBe(3)
    expect(r.counted).toEqual([['set up'], ['updated'], ['untrusted', 'differs'], ['updated']])
  })

  /** [home] set up, then another process at a later version whose carried copy has a changed file. */
  async function changedLater(r: ReturnType<typeof rig>, home: string) {
    r.state.homes = [home]
    await r.setup.pass()
    const changed = carried({ ...DEVICE, 'README.md': 'fixture, updated\n' })
    return { later: r.make({ version: '0.6.60', plugin: { folder: r.marketplace, files: () => changed } }), changed }
  }

  it('a changed plugin waits while Codex may run: no codex command, the folder untouched', async () => {
    const r = rig()
    const home = codexHome()
    r.options.set(home, { bin: binary() })
    const { later, changed } = await changedLater(r, home)
    const calls = [...r.fake(home).calls]
    const { ino } = statSync(installedRoot(home))
    r.trust.mockClear()

    r.state.running = 'live'
    await later.pass()
    await later.pass()
    expect(r.fake(home).calls).toEqual(calls)
    expect(statSync(installedRoot(home)).ino).toBe(ino)
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
    // While it waits, only its stats and the table are read: the folder is fingerprinted once.
    expect(r.trust).toHaveBeenCalledTimes(1)

    r.state.running = 'none'
    await later.pass()
    expect(r.fake(home).calls.slice(calls.length)).toEqual([ADD])
    const updated = carriedCodexHash(changed, process.platform)
    expect(contentHashes(home)).toEqual([updated, updated])
  })

  it('the process table is asked only while a swap is due, once a pass', async () => {
    const r = rig()
    const homes = [codexHome(), codexHome(), codexHome()]
    r.state.homes = homes
    await r.setup.pass()
    r.trust.mockClear()
    // A process's first pass looks at each home: all three are the carried copy.
    await r.make({ version: '0.6.60' }).pass()
    expect(r.trust).toHaveBeenCalledTimes(3)
    expect(r.codexRuns).not.toHaveBeenCalled()

    const changed = carried({ ...DEVICE, 'README.md': 'fixture, updated\n' })
    const later = r.make({ version: '0.6.61', plugin: { folder: r.marketplace, files: () => changed } })
    r.state.running = 'live'
    await later.pass()
    expect(r.codexRuns).toHaveBeenCalledTimes(1)
    await later.pass()
    expect(r.codexRuns).toHaveBeenCalledTimes(2)
  })

  it('a home with no plugin installed is set up at once: the table is not asked', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.state.running = 'live'
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD, '--version'])
    expect(r.codexRuns).not.toHaveBeenCalled()
  })

  it('the wait is logged once when it starts and once when the swap ran, never at each pass, with no name or path', async () => {
    const r = rig()
    const home = codexHome()
    const { later } = await changedLater(r, home)
    r.state.running = 'live'
    for (let at = 0; at < 3; at++) await later.pass()
    expect(r.logs).toEqual([WAITS])

    r.state.running = 'none'
    await later.pass()
    await later.pass()
    expect(r.logs).toEqual([WAITS, APPLIED])
    for (const line of r.logs) expect(line).not.toContain(home)
  })

  it('a home turned off while its swap waits gets no add, and no applied line', async () => {
    const r = rig()
    const home = codexHome()
    r.options.set(home, { bin: binary() })
    const { later } = await changedLater(r, home)
    const calls = [...r.fake(home).calls]
    r.state.running = 'live'
    await later.pass()
    expect(r.logs).toEqual([WAITS])

    writeFileSync(configFile(home), configOf(home).replace(`[plugins."${PLUGIN}"]\nenabled = true\n`, `[plugins."${PLUGIN}"]\nenabled = false\n`))
    r.state.running = 'none'
    await later.pass()
    await later.pass()
    expect(r.fake(home).calls).toEqual(calls)
    expect(r.logs).toEqual([WAITS])
  })

  it('a swap that waited, then met Harness\'s own codex command, is said applied once it runs as that command ends', async () => {
    const r = rig()
    const home = codexHome()
    const instead: Record<string, ClaudeAnswer> = {}
    r.options.set(home, { instead })
    const { later } = await changedLater(r, home)
    r.state.running = 'live'
    await later.pass()
    expect(r.logs).toEqual([WAITS])

    r.state.running = 'none'
    instead[ADD] = BUSY
    await later.pass()
    expect(r.logs).toEqual([WAITS])

    delete instead[ADD]
    r.answerFree(true)
    await vi.waitFor(() => expect(r.logs).toEqual([WAITS, APPLIED, '[device] codex plugin · busy ended · 0 s']))
  })

  it.each([
    ['no codex is found', (r: ReturnType<typeof rig>) => { r.state.found = false }, (r: ReturnType<typeof rig>) => { r.state.found = true }],
    ['the codex is too old', (_r: ReturnType<typeof rig>, options: FakeOptions) => { options.version = '0.171.9' }, (r: ReturnType<typeof rig>, options: FakeOptions) => {
      delete options.version
      r.state.now += HOUR
    }],
  ])('a swap that waited, then could not run as %s, still waits: no second waits line, said applied once it runs', async (_, stop, back) => {
    const r = rig()
    const home = codexHome()
    const options: FakeOptions = {}
    r.options.set(home, options)
    const { later } = await changedLater(r, home)
    const adds = (): number => r.fake(home).calls.filter((call) => call === ADD).length
    r.state.running = 'live'
    await later.pass()
    expect(r.logs).toEqual([WAITS])

    r.state.running = 'none'
    stop(r, options)
    await later.pass()
    expect(adds()).toBe(1)
    expect(r.logs).toEqual([WAITS])

    back(r, options)
    r.state.running = 'live'
    await later.pass()
    expect(r.logs).toEqual([WAITS])

    r.state.running = 'none'
    await later.pass()
    expect(adds()).toBe(2)
    expect(r.logs).toEqual([WAITS, APPLIED])
  })

  it('a home set up at once while another waits is no applied line: that wait ends with no swap', async () => {
    const r = rig()
    const home = codexHome()
    const { later } = await changedLater(r, home)
    r.state.running = 'live'
    await later.pass()
    expect(r.logs).toEqual([WAITS])

    // Nothing installed there, so nothing to wait for.
    const other = codexHome()
    r.state.homes = [home, other]
    await later.pass()
    expect(r.fake(other).calls).toContain(ADD)

    writeFileSync(configFile(home), configOf(home).replace(`[plugins."${PLUGIN}"]\nenabled = true\n`, `[plugins."${PLUGIN}"]\nenabled = false\n`))
    r.state.running = 'none'
    await later.pass()
    expect(r.logs).toEqual([WAITS])
  })

  // The TUIs' managed daemon alone (docs/plans/2026-12-07-codex-plugin-daemon-design.md): a process with no client and
  // no turn, which fingerprints no folder. Past the start's grace unless a spec is of it.
  it('only the managed daemon and no Codex turn: the changed copy is added and trusted at once', async () => {
    const r = rig()
    const home = codexHome()
    const { later, changed } = await changedLater(r, home)
    const calls = [...r.fake(home).calls]
    r.state.now += TURN_GRACE_MS
    r.state.running = 'daemon'
    await later.pass()
    expect(r.fake(home).calls.slice(calls.length)).toEqual(['--version', ADD, '--version'])
    const updated = carriedCodexHash(changed, process.platform)
    expect(contentHashes(home)).toEqual([updated, updated])
    expect(r.logs).toEqual([])
  })

  it('a Codex turn last active 5 minutes ago holds the swap, said once as a codex turn', async () => {
    const r = rig()
    const home = codexHome()
    r.options.set(home, { bin: binary() })
    const { later } = await changedLater(r, home)
    const calls = [...r.fake(home).calls]
    const { ino } = statSync(installedRoot(home))
    r.state.now += TURN_GRACE_MS
    r.state.running = 'daemon'
    r.state.turns = [300_000]
    for (let at = 0; at < 3; at++) await later.pass()
    expect(r.fake(home).calls).toEqual(calls)
    expect(statSync(installedRoot(home)).ino).toBe(ino)
    expect(r.logs).toEqual([TURN_WAITS])

    r.state.turns = []
    await later.pass()
    expect(r.fake(home).calls.slice(calls.length)).toEqual([ADD])
    expect(r.logs).toEqual([TURN_WAITS, APPLIED])
  })

  it('a turn started 40 minutes ago and last active 1 minute ago still holds', async () => {
    const r = rig()
    const home = codexHome()
    r.options.set(home, { bin: binary() })
    const { later } = await changedLater(r, home)
    const calls = [...r.fake(home).calls]
    r.state.now += TURN_GRACE_MS
    r.state.running = 'daemon'
    r.state.turns = [60_000]
    await later.pass()
    expect(r.fake(home).calls).toEqual(calls)
  })

  it.each([TURN_HOLD_MS, 31 * 60_000])('a turn with no activity for 30 minutes releases the swap, said hold ended once (%i ms)', async (age) => {
    const r = rig()
    const home = codexHome()
    r.options.set(home, { bin: binary() })
    const { later } = await changedLater(r, home)
    const calls = [...r.fake(home).calls]
    r.state.now += TURN_GRACE_MS
    r.state.running = 'daemon'
    r.state.turns = [TURN_HOLD_MS - 1]
    await later.pass()
    expect(r.fake(home).calls).toEqual(calls)

    r.state.turns = [age]
    await later.pass()
    await later.pass()
    expect(r.fake(home).calls.slice(calls.length)).toEqual([ADD])
    expect(r.logs).toEqual([TURN_WAITS, HOLD_ENDED, APPLIED])
  })

  it('a turn\'s hold the 30 minutes released, whose add then met Harness\'s own codex command, is said ended once and applied as that command ends', async () => {
    const r = rig()
    const home = codexHome()
    const instead: Record<string, ClaudeAnswer> = {}
    r.options.set(home, { instead })
    const { later } = await changedLater(r, home)
    r.state.now += TURN_GRACE_MS
    r.state.running = 'daemon'
    r.state.turns = [60_000]
    await later.pass()
    expect(r.logs).toEqual([TURN_WAITS])

    r.state.turns = [TURN_HOLD_MS]
    instead[ADD] = BUSY
    // That pass, and a scan's while the command runs: the same turn, still past the bound.
    await later.pass()
    await later.pass()
    expect(r.logs).toEqual([TURN_WAITS, HOLD_ENDED])

    delete instead[ADD]
    r.answerFree(true)
    await vi.waitFor(() => expect(r.logs).toEqual([TURN_WAITS, HOLD_ENDED, APPLIED, '[device] codex plugin · busy ended · 0 s']))
  })

  it('within 10 minutes of the devices\' start, the daemon alone and no turn known waits as a codex turn', async () => {
    const r = rig()
    const home = codexHome()
    r.options.set(home, { bin: binary() })
    const { later } = await changedLater(r, home)
    const calls = [...r.fake(home).calls]
    r.state.running = 'daemon'
    await later.pass()
    expect(r.fake(home).calls).toEqual(calls)
    expect(r.codexTurns).not.toHaveBeenCalled()
    expect(r.logs).toEqual([TURN_WAITS])

    r.state.now = TURN_GRACE_MS - 1
    await later.pass()
    expect(r.fake(home).calls).toEqual(calls)

    r.state.now = TURN_GRACE_MS
    await later.pass()
    expect(r.fake(home).calls.slice(calls.length)).toEqual([ADD])
    expect(r.logs).toEqual([TURN_WAITS, APPLIED])
  })

  it('the grace holds no home where no Codex runs, and a live Codex waits as today', async () => {
    const none = rig()
    const home = codexHome()
    const { later } = await changedLater(none, home)
    const calls = [...none.fake(home).calls]
    await later.pass()
    expect(none.fake(home).calls.slice(calls.length)).toEqual(['--version', ADD, '--version'])
    expect(none.codexRuns).toHaveBeenCalledTimes(1)
    expect(none.codexTurns).not.toHaveBeenCalled()

    const live = rig()
    const other = codexHome()
    live.options.set(other, { bin: binary() })
    const { later: liveLater } = await changedLater(live, other)
    const before = [...live.fake(other).calls]
    live.state.running = 'live'
    await liveLater.pass()
    live.state.now += TURN_GRACE_MS
    await liveLater.pass()
    expect(live.fake(other).calls).toEqual(before)
    expect(live.logs).toEqual([WAITS])
    expect(live.codexTurns).not.toHaveBeenCalled()
  })

  it('the wait\'s line follows its reason, once per change', async () => {
    const r = rig()
    const home = codexHome()
    r.options.set(home, { bin: binary() })
    const { later } = await changedLater(r, home)
    const calls = [...r.fake(home).calls]
    r.state.now += TURN_GRACE_MS
    r.state.turns = [60_000]
    for (const running of ['live', 'daemon', 'live'] as const) {
      r.state.running = running
      await later.pass()
      await later.pass()
    }
    expect(r.fake(home).calls).toEqual(calls)
    expect(r.logs).toEqual([WAITS, TURN_WAITS, WAITS])
  })

  it('the turns are asked only for the daemon alone, past the grace, once a pass', async () => {
    const r = rig()
    r.state.homes = [codexHome(), codexHome(), codexHome()]
    await r.setup.pass()
    const changed = carried({ ...DEVICE, 'README.md': 'fixture, updated\n' })
    const later = r.make({ version: '0.6.60', plugin: { folder: r.marketplace, files: () => changed } })
    r.state.now += TURN_GRACE_MS
    r.state.running = 'daemon'
    r.state.turns = [60_000]
    await later.pass()
    expect(r.codexTurns).toHaveBeenCalledTimes(1)
    await later.pass()
    expect(r.codexTurns).toHaveBeenCalledTimes(2)

    for (const running of ['live', 'none'] as const) {
      r.state.running = running
      await later.pass()
    }
    expect(r.codexTurns).toHaveBeenCalledTimes(2)
    for (const home of r.state.homes) expect(r.fake(home).calls.filter((call) => call === ADD)).toHaveLength(2)
  })

  it('the reporting Mac\'s case: a home recorded at 0.7.14 whose folder differs, with the daemon alone, is swapped and trusted at the next pass', async () => {
    const r = rig()
    const home = codexHome(`[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(r.marketplace)}\n[plugins."${PLUGIN}"]\nenabled = true\n`)
    // 0.7.14's copy, which 0.7.14 trusted: the records hold its fingerprint, not the carried copy's.
    installCarried(home)
    writeFileSync(join(installedRoot(home), 'README.md'), 'fixture, 0.7.14\n')
    const old = carriedCodexHash(carried({ ...DEVICE, 'README.md': 'fixture, 0.7.14\n' }), process.platform)
    expect(writePluginTrust(home, installedRoot(home), old)).toMatchObject({ ok: true })
    expect(contentHashes(home)).toEqual([old, old])
    r.state.homes = [home]
    r.state.recorded = { [home]: '0.7.14' }

    const later = r.make({ version: '0.7.22' })
    r.state.now += TURN_GRACE_MS
    r.state.running = 'daemon'
    await later.pass()
    expect(r.fake(home).calls).toEqual(['--version', ADD, '--version'])
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
    expect(r.state.recorded).toEqual({ [home]: '0.7.22' })
  })

  // docs/plans/2026-12-07-codex-0174-hook-trust-design.md: Codex 0.173+ hashes onFailure into each hook, so the copy that
  // carried it is trusted by records no hook matches, and every one of its hooks already fails: no hold delays its swap.
  describe('a copy whose hooks Codex 0.173+ already fails', () => {
    const hook = (command: string, onFailure: boolean) => ({ type: 'command', command, ...onFailure && { onFailure: 'continue' }, timeout: 5 })
    const hooks = (onFailure: boolean): string => `${JSON.stringify({ hooks: {
      PermissionRequest: [{ matcher: '*', hooks: [hook('fixture permission', onFailure)] }],
      PreToolUse: [{ matcher: 'request_user_input', hooks: [hook('fixture question', onFailure)] }],
      SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [hook('fixture start', onFailure)] }],
      Stop: [{ hooks: [hook('fixture stop', onFailure)] }],
    } })}\n`
    const FAILING_APPLIED = '[device] codex plugin · update applied · hooks already failing'
    const current = carried({ ...DEVICE, 'hooks/codex.json': hooks(false) })
    const updated = carriedCodexHash(current, process.platform)

    /** A home recorded at 0.7.22 holding [codexJson] as its installed hooks file, trusted as 0.7.22 trusted it, with
     *  Codex at [version]; and the next CLI, carrying the copy with no onFailure. */
    function installedWith(r: ReturnType<typeof rig>, codexJson: string, version: string, readme = DEVICE['README.md']) {
      const old = { ...DEVICE, 'hooks/codex.json': codexJson, 'README.md': readme }
      const home = codexHome(`[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(r.marketplace)}\n[plugins."${PLUGIN}"]\nenabled = true\n`)
      for (const [path, text] of Object.entries(old)) {
        mkdirSync(join(installedRoot(home), path, '..'), { recursive: true })
        writeFileSync(join(installedRoot(home), path), text)
      }
      touch(home)
      const oldHash = carriedCodexHash(carried(old), process.platform)
      // A hooks file that does not parse gets no records.
      writePluginTrust(home, installedRoot(home), oldHash)
      r.state.homes = [home]
      r.state.recorded = { [home]: '0.7.22' }
      r.options.set(home, { version })
      return { home, oldHash, records: contentHashes(home), later: r.make({ version: '0.7.23', plugin: { folder: r.marketplace, files: () => current } }) }
    }
    /** [home]'s copy and records left as they were, and the change said to wait for a running Codex. */
    const waited = (r: ReturnType<typeof rig>, home: string, codexJson: string, records: unknown[]): void => {
      expect(r.fake(home).calls).not.toContain(ADD)
      expect(readFileSync(join(installedRoot(home), 'hooks/codex.json'), 'utf8')).toBe(codexJson)
      expect(contentHashes(home)).toEqual(records)
      expect(r.state.recorded).toEqual({ [home]: '0.7.22' })
      expect(r.logs).toEqual([WAITS])
    }

    it('a live TUI, the copy with onFailure, Codex 0.174.0: updated and trusted at once, said once', async () => {
      const r = rig()
      const { home, oldHash, records, later } = installedWith(r, hooks(true), '0.174.0')
      expect(records).toEqual(Array(4).fill(oldHash))
      r.state.running = 'live'
      await later.pass()
      expect(r.fake(home).calls.filter((call) => call === ADD)).toHaveLength(1)
      expect(readFileSync(join(installedRoot(home), 'hooks/codex.json'), 'utf8')).toBe(hooks(false))
      expect(updated).not.toBe(oldHash)
      expect(contentHashes(home)).toEqual(Array(4).fill(updated))
      expect(r.state.recorded).toEqual({ [home]: '0.7.23' })
      await later.pass()
      expect(r.logs).toEqual([FAILING_APPLIED])
    })

    it('a live TUI, the copy with onFailure, Codex 0.172.0: it still waits, as its hooks run there', async () => {
      const r = rig()
      const { home, records, later } = installedWith(r, hooks(true), '0.172.0')
      r.state.running = 'live'
      await later.pass()
      waited(r, home, hooks(true), records)
    })

    it('a live TUI, a healthy copy differing only in its README, Codex 0.174.0: it still waits', async () => {
      const r = rig()
      const { home, records, later } = installedWith(r, hooks(false), '0.174.0', 'fixture, 0.7.22\n')
      r.state.running = 'live'
      await later.pass()
      waited(r, home, hooks(false), records)
    })

    it('the daemon with a turn active 5 minutes ago, the copy with onFailure, Codex 0.174.0: updated at once', async () => {
      const r = rig()
      const { home, later } = installedWith(r, hooks(true), '0.174.0')
      r.state.now += TURN_GRACE_MS
      r.state.running = 'daemon'
      r.state.turns = [300_000]
      await later.pass()
      expect(readFileSync(join(installedRoot(home), 'hooks/codex.json'), 'utf8')).toBe(hooks(false))
      expect(contentHashes(home)).toEqual(Array(4).fill(updated))
      expect(r.logs).toEqual([FAILING_APPLIED])
    })

    it.each([
      ['not JSON', `${hooks(true).slice(0, -3)}\n`],
      ['past 1 MiB', `${hooks(true)}${' '.repeat(1024 * 1024)}`],
    ])('a live TUI, Codex 0.174.0, an installed codex.json %s with onFailure: the hold stays', async (_, codexJson) => {
      const r = rig()
      const { home, records, later } = installedWith(r, codexJson, '0.174.0')
      r.state.running = 'live'
      await later.pass()
      waited(r, home, codexJson, records)
    })

    it.each([
      ['empty', ''],
      ['with no hooks', '{}\n'],
    ])('a live TUI, Codex 0.174.0, an installed codex.json %s: the hold stays', async (_, codexJson) => {
      const r = rig()
      const { home, records, later } = installedWith(r, codexJson, '0.174.0')
      r.state.running = 'live'
      await later.pass()
      waited(r, home, codexJson, records)
    })

    // A pre-release of 0.173.0 may predate onFailure's hash; one past it does not.
    it.each([HASHES_ON_FAILURE_CODEX, '0.173.1-alpha.1'])('a live TUI, the copy with onFailure, Codex %s: updated at once', async (version) => {
      const r = rig()
      const { home, later } = installedWith(r, hooks(true), version)
      r.state.running = 'live'
      await later.pass()
      expect(readFileSync(join(installedRoot(home), 'hooks/codex.json'), 'utf8')).toBe(hooks(false))
      expect(r.logs).toEqual([FAILING_APPLIED])
    })

    it.each<[string, FakeOptions]>([
      ['that is a pre-release of 0.173.0', { version: '0.173.0-alpha.2' }],
      ['naming no version', { version: 'dev' }],
      ['whose --version fails', { fail: ['--version'] }],
      ['whose --version another command held', { instead: { '--version': BUSY } }],
      ['whose --version could not be recorded', { instead: { '--version': UNRECORDED } }],
    ])('a live TUI, the copy with onFailure, a Codex %s: the hold stays', async (_, options) => {
      const r = rig()
      const { home, records, later } = installedWith(r, hooks(true), '0.174.0')
      r.options.set(home, options)
      r.state.running = 'live'
      await later.pass()
      waited(r, home, hooks(true), records)
    })

    // The hour after a failed --version is its binary's (codexVersionNow): a held swap does not ask it again sooner.
    it('a live TUI, the copy with onFailure, a --version that fails: asked once in its hour, not at each pass', async () => {
      const r = rig()
      const at = clocks(r)
      const { home, records, later } = installedWith(r, hooks(true), '0.174.0')
      r.options.set(home, { fail: ['--version'], bin: binary() })
      r.state.running = 'live'
      await later.pass()
      at(60_000)
      await later.pass()
      waited(r, home, hooks(true), records)
      expect(r.fake(home).calls).toEqual(['--version'])
    })
  })

  it('a home whose openharness marketplace is the person\'s own is skipped: nothing installed, nothing written, said once', async () => {
    const r = rig()
    const own = codexHome(OWN_GIT), other = codexHome()
    const before = configOf(own)
    const mtime = statSync(configFile(own)).mtimeMs
    r.state.homes = [own, other]
    for (let at = 0; at < 3; at++) {
      r.state.now = at * HOUR
      await r.setup.pass()
    }
    expect(r.looked).not.toContain(own)
    expect(r.records.filter(([home]) => home === own)).toEqual([])
    expect(r.trust.mock.calls.filter(([home]) => home === own)).toEqual([])
    expect(configOf(own)).toBe(before)
    expect(statSync(configFile(own)).mtimeMs).toBe(mtime)
    expect(existsSync(join(own, 'plugins'))).toBe(false)
    expect(r.counted).toEqual([['skipped', 'own marketplace'], ['set up']])
    expect(r.state.recorded).toEqual({ [other]: VERSION })
  })

  it('a recorded home whose marketplace became the person\'s own is skipped from then on and leaves the record', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { bin: binary() })
    await r.setup.pass()
    r.trust.mockClear()
    // The person removed Harness's marketplace and added GitHub's.
    writeFileSync(configFile(home), configOf(home).replace(/\[marketplaces\.openharness\][^[]*/, OWN_GIT))
    const asked = vi.spyOn(codexPlugin, 'codexHomeState')

    await r.setup.pass()
    expect(asked).toHaveBeenCalledWith(home, r.marketplace)
    expect(r.trust).not.toHaveBeenCalled()
    expect(r.records).toEqual([[home, VERSION], [home, null]])
    expect(r.state.recorded).toEqual({})
    expect(r.counted).toEqual([['set up'], ['skipped', 'own marketplace']])
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])

    r.state.now = HOUR - 1
    await r.setup.pass()
    r.state.now = 2 * HOUR
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])
    expect(r.counted).toEqual([['set up'], ['skipped', 'own marketplace']])
    expect(r.state.recorded).toEqual({})
  })

  it('no 65th home is installed into', async () => {
    const r = rig()
    const full = Array.from({ length: MAX_HOMES }, () => codexHome())
    r.state.recorded = Object.fromEntries(full.map((home) => [home, VERSION]))
    const extra = codexHome()
    r.state.homes = [extra]
    r.options.set(extra, { bin: binary() })
    await r.setup.pass()
    // For Codex's version alone.
    expect(r.fake(extra).calls).toEqual(['--version'])
    expect(r.counted).toEqual([['failed', 'full']])
    expect(r.records).toEqual([])

    // Once a process.
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.fake(extra).calls).toEqual(['--version'])
    expect(r.counted).toEqual([['failed', 'full']])

    // A recorded home that is gone leaves the record first.
    rmSync(full[0], { recursive: true, force: true })
    r.state.now = 2 * HOUR
    await r.setup.pass()
    expect(r.records).toEqual([[full[0], null], [extra, VERSION]])
    expect(r.fake(extra).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])
    expect(r.counted).toEqual([['failed', 'full'], ['set up']])
  })

  it('a record that is not saved after an install is failed · record, and set up again after its hour', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.state.saves = false
    r.options.set(home, { bin: binary() })
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', 'record']])
    expect(r.state.recorded).toEqual({})

    r.state.now = HOUR - 1
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])

    // The copy that install left is the carried one: it is recorded with no codex.
    r.state.saves = true
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])
    expect(r.state.recorded).toEqual({ [home]: VERSION })
    expect(r.counted).toEqual([['failed', 'record'], ['set up']])
  })

  it('a re-check whose write fails says its kind and waits its hour', async () => {
    let changing = false
    let reads = 0
    // A config.toml another writer changes at each read, while [changing].
    const trust = vi.fn<DialCodexPluginSetupDeps['trust']>((home, root, expected) => writePluginTrust(home, root, expected,
      changing ? { read: (file) => `${readConfigText(file)}# ${reads++}\n`, replace: () => { throw new Error('not reached') } } : undefined))
    const r = rig({ trust })
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { bin: binary() })
    await r.setup.pass()
    trust.mockClear()
    changing = true
    withoutTrust(home)
    await r.setup.pass()
    expect(trust).toHaveBeenCalledTimes(1)
    expect(r.counted).toEqual([['set up'], ['failed', 'trust · changed']])
    expect(contentHashes(home)).toEqual([])
    // Fixed words alone: no path, no text of the file.
    for (const word of r.counted.flat()) expect(word).toMatch(/^[a-z0-9 ·]+$/)

    touch(home)
    r.state.now = HOUR - 1
    await r.setup.pass()
    expect(trust).toHaveBeenCalledTimes(1)

    changing = false
    r.state.now = HOUR
    await r.setup.pass()
    expect(trust).toHaveBeenCalledTimes(2)
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
    expect(r.counted).toEqual([['set up'], ['failed', 'trust · changed']])
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])
  })

  it('a home the person removed the plugin from stays removed', async () => {
    const r = rig()
    // Removed from config.toml, its cached copy left behind.
    const home = codexHome('model = "gpt-5"\n')
    installCarried(home)
    r.state.homes = [home]
    r.state.recorded = { [home]: '0.6.58' }
    r.options.set(home, { bin: binary() })
    await r.setup.pass()
    // Codex's version alone.
    expect(r.fake(home).calls).toEqual(['--version'])
    expect(r.counted).toEqual([])
    expect(r.state.recorded).toEqual({ [home]: '0.6.58' })

    const config = configOf(home)
    rmSync(installedRoot(home), { recursive: true, force: true })
    await r.setup.pass()
    expect(r.trust).not.toHaveBeenCalled()
    expect(configOf(home)).toBe(config)
    expect(r.fake(home).calls).toEqual(['--version'])
    expect(r.counted).toEqual([])
  })

  it('a recorded home the person removed the plugin from runs no codex at a CLI update', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { bin: binary() })
    await r.setup.pass()
    await r.fake(home).run(REMOVE.split(' '), 0)
    const calls = [...r.fake(home).calls]

    await r.make({ version: '0.6.60' }).pass()
    expect(r.fake(home).calls).toEqual(calls)
    expect(r.counted).toEqual([['set up']])
    expect(r.state.recorded).toEqual({ [home]: VERSION })
  })

  it('a recorded home whose installed folder is gone while the plugin is on is installed again', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    rmSync(installedRoot(home), { recursive: true, force: true })
    withoutTrust(home)

    await r.setup.pass()
    expect(r.fake(home).calls.slice(-3)).toEqual(['--version', ADD, '--version'])
    expect(existsSync(installedRoot(home))).toBe(true)
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
    expect(r.counted).toEqual([['set up'], ['updated']])
  })

  it('the re-check leaves a plugin the person turned off alone: no trust written, no differs said', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    // Turned off in Codex, and its trust records dropped by another writer.
    writeFileSync(configFile(home), configOf(home).replace(`[plugins."${PLUGIN}"]\nenabled = true\n`, `[plugins."${PLUGIN}"]\nenabled = false\n`))
    withoutTrust(home)
    const config = configOf(home)
    r.trust.mockClear()
    await r.setup.pass()
    writeFileSync(join(installedRoot(home), 'README.md'), 'fixture, edited\n')
    touch(home)
    await r.setup.pass()
    expect(configOf(home)).toBe(config)
    expect(r.trust).not.toHaveBeenCalled()
    expect(r.counted).toEqual([['set up']])
  })

  it('a config.toml removed with the installed folder left is no failure: nothing to trust there', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    rmSync(configFile(home))
    r.trust.mockClear()
    for (let at = 1; at <= 2; at++) {
      r.state.now = at * HOUR
      await r.setup.pass()
    }
    expect(r.trust).not.toHaveBeenCalled()
    expect(r.counted).toEqual([['set up']])
    expect(existsSync(configFile(home))).toBe(false)
  })

  it('a disable that lands during the install takes it out again and records nothing', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { on: (call) => { if (call === ADD) r.state.wanted = false } })
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD, '--version', REMOVE])
    expect(r.state.recorded).toEqual({})
    expect(r.counted).toEqual([])
    expect(existsSync(installedRoot(home))).toBe(false)
  })

  it('a disable that lands during an install whose check then fails takes it out again and records nothing', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { printed: 'installed\n', on: (call) => { if (call === ADD) r.state.wanted = false } })
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD, '--version', REMOVE])
    expect(r.state.recorded).toEqual({})
    expect(r.counted).toEqual([])
    expect(existsSync(installedRoot(home))).toBe(false)
  })

  it('a disable that lands during one home\'s install ends the pass: no other home is run', async () => {
    const r = rig()
    const a = codexHome(), b = codexHome()
    r.state.homes = [a, b]
    r.options.set(a, { on: (call) => { if (call === ADD) r.state.wanted = false } })
    await r.setup.pass()
    expect(r.looked).toEqual([a])
    expect(r.fake(a).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD, '--version', REMOVE])
    expect(r.state.recorded).toEqual({})
  })

  it('a dial-skill.json that cannot be read after an install ends the pass: no other home is run or re-checked', async () => {
    const r = rig()
    const current = codexHome()
    r.state.homes = [current]
    await r.setup.pass()
    withoutTrust(current)
    r.trust.mockClear()
    const a = codexHome(), b = codexHome()
    r.state.homes = [a, current, b]
    r.options.set(a, { on: (call) => { if (call === ADD) r.state.wanted = undefined } })
    await r.setup.pass()
    expect(r.looked).toEqual([current, a])
    expect(r.trust).not.toHaveBeenCalled()
    expect(contentHashes(current)).toEqual([])
  })

  /** A home whose `disable` landed during its install, and whose removal failed: owed, its hour started at 0. */
  async function owing() {
    const r = rig()
    const home = codexHome()
    const fail = [REMOVE]
    let adds = 0
    r.state.homes = [home]
    r.options.set(home, { fail, bin: binary(), on: (call) => { if (call === ADD && adds++ === 0) r.state.wanted = false } })
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', 'remove · exit 1']])
    return { ...r, home, fail }
  }

  it('a removal after a disable that fails is owed, and tried again after its hour while Codex is not wanted', async () => {
    const r = await owing()
    const tried = ['--version', `plugin marketplace add ${r.marketplace}`, ADD, REMOVE]
    expect(r.fake(r.home).calls).toEqual(tried)

    r.state.now = HOUR - 1
    await r.setup.pass()
    expect(r.fake(r.home).calls).toEqual(tried)

    r.fail.pop()
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.fake(r.home).calls).toEqual([...tried, REMOVE])
    expect(existsSync(installedRoot(r.home))).toBe(false)
    expect(r.state.recorded).toEqual({})
    expect(r.counted).toEqual([['failed', 'remove · exit 1']])

    // Nothing owed any more.
    r.state.now = 3 * HOUR
    await r.setup.pass()
    expect(r.fake(r.home).calls).toEqual([...tried, REMOVE])
  })

  // What is owed goes with this process: from there the record alone says where the plugin is.
  it('a removal after a disable that fails records its home as not set up, until the plugin is out of it', async () => {
    const r = await owing()
    expect(r.state.recorded).toEqual({ [r.home]: NOT_SET_UP })

    // Wanted again in another devices process: a first setup, as the home had none.
    r.state.wanted = true
    await r.make().pass()
    expect(r.state.recorded).toEqual({ [r.home]: VERSION })
    expect(r.counted).toEqual([['failed', 'remove · exit 1'], ['set up']])
  })

  it('a removal after a disable that fails, not recorded either, is failed · record too, and owed all the same', async () => {
    const r = rig()
    const home = codexHome()
    const fail = [REMOVE]
    r.state.homes = [home]
    r.state.saves = false
    r.options.set(home, { fail, on: (call) => { if (call === ADD) r.state.wanted = false } })
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', 'record'], ['failed', 'remove · exit 1']])
    expect(r.state.recorded).toEqual({})

    fail.pop()
    r.state.now = HOUR
    await r.setup.pass()
    expect(existsSync(installedRoot(home))).toBe(false)
  })

  it('an owed removal in a home whose marketplace became the person\'s own removes nothing there, and is owed no more', async () => {
    const r = await owing()
    const calls = [...r.fake(r.home).calls]
    // The person removed Harness's marketplace and added GitHub's; the plugin there is theirs now.
    writeFileSync(configFile(r.home), configOf(r.home).replace(/\[marketplaces\.openharness\][^[]*/, OWN_GIT))
    const config = configOf(r.home)
    r.fail.pop()
    r.state.now = HOUR
    await r.setup.pass()
    r.state.now = 3 * HOUR
    await r.setup.pass()
    expect(r.fake(r.home).calls).toEqual(calls)
    expect(configOf(r.home)).toBe(config)
    expect(r.counted).toEqual([['failed', 'remove · exit 1'], ['skipped', 'own marketplace']])
  })

  it('an owed removal is owed no more once Codex is wanted again', async () => {
    const r = await owing()
    // `enable` ran: the home is set up as any other.
    r.state.wanted = true
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.state.recorded).toEqual({ [r.home]: VERSION })
    expect(r.counted).toEqual([['failed', 'remove · exit 1'], ['set up']])

    // A later `disable` takes the plugin out of each recorded home itself.
    r.state.wanted = false
    const calls = [...r.fake(r.home).calls]
    r.state.now = 3 * HOUR
    await r.setup.pass()
    expect(r.fake(r.home).calls).toEqual(calls)
  })

  it('an owed removal waits while dial-skill.json cannot be read', async () => {
    const r = await owing()
    const calls = [...r.fake(r.home).calls]
    r.state.wanted = undefined
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.fake(r.home).calls).toEqual(calls)
  })

  it('no codex for an owed removal: nothing counted, and tried at the next pass', async () => {
    const r = await owing()
    const calls = [...r.fake(r.home).calls]
    r.fail.pop()
    r.state.found = false
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', 'remove · exit 1']])

    r.state.found = true
    r.state.now = HOUR + 1
    await r.setup.pass()
    expect(r.fake(r.home).calls).toEqual([...calls, REMOVE])
    expect(r.counted).toEqual([['failed', 'remove · exit 1']])
  })

  /** A home whose `plugin add` was left at 0. [adds]: what the left command writes; [ends]: it did, and ended by itself,
   *  so Codex answers again. */
  async function leftAdd() {
    const r = rig()
    const home = codexHome()
    const instead: Record<string, ClaudeAnswer> = { [ADD]: LEFT }
    r.state.homes = [home]
    r.options.set(home, { instead })
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', 'still running']])
    const adds = () => fakeCodex(home, r.marketplace).run(ADD.split(' '), 0)
    return {
      ...r, home, instead, adds,
      ends: async () => {
        await adds()
        for (const call of Object.keys(instead)) delete instead[call]
        r.state.held = false
      },
      removals: () => r.fake(home).calls.filter((call) => call === REMOVE).length,
    }
  }

  // The add goes on by itself after its time, so a `disable` in the meantime cannot take out what it puts in.
  it('a plugin add left, then disable: owed while it runs, and removed once it ended', async () => {
    const r = await leftAdd()
    r.state.wanted = false
    r.instead['--version'] = BUSY
    // Its files are there, and it still runs: the removal has no turn, and waits no hour for one.
    await r.adds()
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', 'still running'], ['failed', 'busy']])
    expect(r.removals()).toBe(0)

    await r.ends()
    await r.setup.pass()
    expect(r.removals()).toBe(1)
    expect(existsSync(installedRoot(r.home))).toBe(false)
    expect(r.state.recorded).toEqual({})

    r.state.now = 4 * HOUR
    await r.setup.pass()
    expect(r.removals()).toBe(1)
    expect(r.counted).toEqual([['failed', 'still running'], ['failed', 'busy']])
  })

  it('a plugin add left, wanted again after its hour and Codex still held: still owed, and a later disable takes it out once it ended', async () => {
    const r = await leftAdd()
    r.state.held = true
    r.instead['--version'] = BUSY
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', 'still running'], ['failed', 'busy']])

    r.state.wanted = false
    await r.ends()
    r.state.now = 2 * HOUR
    await r.setup.pass()
    expect(r.removals()).toBe(1)
    expect(existsSync(installedRoot(r.home))).toBe(false)
  })

  // Until a setup of it is done, nobody else takes out what the add put in.
  it.each<[string, (r: Awaited<ReturnType<typeof leftAdd>>) => void]>([
    // What it put in is the carried copy, so its setup is the trust write alone.
    ['its setup then failing', (r) => { r.trust.mockReturnValueOnce({ ok: false, kind: 'write' }) }],
    ['its home not served any more', (r) => { r.state.homes = [] }],
  ])('a plugin add left, wanted again after it ended, %s: still owed, and a later disable takes it out', async (_name, then) => {
    const r = await leftAdd()
    await r.ends()
    then(r)
    r.state.now = HOUR
    await r.setup.pass()
    expect(existsSync(installedRoot(r.home))).toBe(true)

    r.state.wanted = false
    r.state.now = 2 * HOUR
    await r.setup.pass()
    expect(r.removals()).toBe(1)
    expect(existsSync(installedRoot(r.home))).toBe(false)
  })

  it('a plugin add left records its home as not set up: nothing is re-checked there, and its next setup is a first one', async () => {
    const r = await leftAdd()
    expect(r.state.recorded).toEqual({ [r.home]: NOT_SET_UP })
    // While it runs, the next pass sets the home up again, as a first setup, and its own turn is what holds it.
    await r.setup.pass()
    expect(r.held).not.toHaveBeenCalled()
    expect(r.fake(r.home).calls.slice(-3)).toEqual(['--version', ADD, '--version'])

    // It ended with nothing added, which an update takes for the person's removal.
    delete r.instead[ADD]
    await r.setup.pass()
    expect(existsSync(installedRoot(r.home))).toBe(true)
    expect(r.state.recorded).toEqual({ [r.home]: VERSION })
    expect(r.counted).toEqual([['failed', 'still running'], ['failed', 'still running'], ['set up']])
  })

  it('a plugin add left at an update keeps the version that set its home up, its undo too', async () => {
    const r = rig()
    const home = codexHome()
    const instead: Record<string, ClaudeAnswer> = {}
    r.state.homes = [home]
    r.options.set(home, { instead })
    await r.setup.pass()
    instead[ADD] = LEFT
    // A CLI update carrying a changed file, so the home is brought current.
    const changed = carried({ ...DEVICE, 'README.md': 'fixture, updated\n' })
    const later = r.make({ version: '0.6.60', plugin: { folder: r.marketplace, files: () => changed } })
    await later.pass()
    expect(r.counted).toEqual([['set up'], ['failed', 'still running']])
    expect(r.state.recorded).toEqual({ [home]: VERSION })

    r.state.wanted = false
    r.state.now = HOUR
    await later.pass()
    expect(r.fake(home).calls.slice(-2)).toEqual([REMOVE, '--version'])
    expect(r.state.recorded).toEqual({ [home]: VERSION })
  })

  it('a home whose left plugin add could not be recorded is failed · record too, and owed all the same', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.state.saves = false
    r.options.set(home, { instead: { [ADD]: LEFT } })
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', 'record'], ['failed', 'still running']])

    await fakeCodex(home, r.marketplace).run(ADD.split(' '), 0)
    r.state.wanted = false
    r.state.now = HOUR
    await r.setup.pass()
    expect(existsSync(installedRoot(home))).toBe(false)
  })

  it('an undo whose entry could not be dropped is failed · record', async () => {
    const r = await leftAdd()
    await r.ends()
    r.state.wanted = false
    r.state.saves = false
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.removals()).toBe(1)
    expect(r.counted).toEqual([['failed', 'still running'], ['failed', 'record']])
  })

  // Not saved, its record leaves the later passes to look again.
  it.each([['recorded', true], ['not saved', false]])('a plugin add left that ended and is set up since, %s, owes nothing', async (_name, saves) => {
    const r = await leftAdd()
    await r.ends()
    r.state.saves = saves
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.state.recorded).toEqual({ [r.home]: saves ? VERSION : NOT_SET_UP })

    // `disable` took it out, then the person installed it by hand.
    r.state.wanted = false
    r.state.now = 2 * HOUR
    await r.setup.pass()
    expect(r.removals()).toBe(0)
    expect(existsSync(installedRoot(r.home))).toBe(true)
  })

  it('a home found the person\'s own, or with the plugin off, since its plugin add was left owes nothing', async () => {
    for (const since of [OWN_GIT, `[plugins."${PLUGIN}"]\nenabled = false\n`]) {
      const r = await leftAdd()
      r.state.held = true
      delete r.instead[ADD]
      writeFileSync(configFile(r.home), since)
      r.state.now = HOUR
      await r.setup.pass()

      r.state.wanted = false
      writeFileSync(configFile(r.home), `[plugins."${PLUGIN}"]\nenabled = true\n`)
      r.state.now = 3 * HOUR
      await r.setup.pass()
      expect(r.removals()).toBe(0)
    }
  })

  it('a call left before the plugin add put nothing in, and owes nothing', async () => {
    for (const before of [() => '--version', (folder: string) => `plugin marketplace add ${folder}`]) {
      const r = rig()
      const home = codexHome()
      const instead: Record<string, ClaudeAnswer> = { [before(r.marketplace)]: LEFT }
      r.state.homes = [home]
      r.options.set(home, { instead })
      await r.setup.pass()
      expect(r.counted).toEqual([['failed', 'still running']])

      // The person's own, installed by hand after the `disable`.
      r.state.wanted = false
      delete instead[before(r.marketplace)]
      writeFileSync(configFile(home), `[plugins."${PLUGIN}"]\nenabled = true\n`)
      r.state.now = HOUR
      await r.setup.pass()
      expect(r.fake(home).calls).not.toContain(REMOVE)
      // Its setup's, then Codex's version alone.
      expect(r.looked).toEqual([home, home])
    }
  })

  // When each runs again: the two tests below.
  it.each(NOT_OVER)('a home that is %s is counted so, alone, and the next one is asked', async (reason, answer) => {
    const r = rig()
    const a = codexHome(), b = codexHome()
    r.state.homes = [a, b]
    r.options.set(a, { instead: { [ADD]: answer } })
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', reason], ['set up']])
    expect(r.state.recorded).toEqual({ ...(answer === LEFT && { [a]: NOT_SET_UP }), [b]: VERSION })
  })

  it.each(NOT_OVER.slice(0, 2))('an add met by a command that is %s waits no hour: it runs once that command ends', async (reason, answer) => {
    const r = rig()
    const home = codexHome()
    const instead: Record<string, ClaudeAnswer> = { [ADD]: answer }
    r.state.homes = [home]
    r.options.set(home, { instead })
    const adds = (): number => r.fake(home).calls.filter((call) => call === ADD).length
    await r.setup.pass()
    expect(r.free).toHaveBeenCalledTimes(1)

    delete instead[ADD]
    r.answerFree(true)
    await vi.waitFor(() => expect(r.state.recorded).toEqual({ [home]: VERSION }))
    expect(adds()).toBe(2)
    expect(r.counted).toEqual([['failed', reason], ['set up']])
  })

  // A command past its time is not waited for, so with a dial attached a pass retries about once a minute.
  it.each([[10, '10 min'], [1, '45 s']])('Codex busy over %i passes is said once as it starts and once as it ends, with how long', async (passes, took) => {
    const lines: string[] = []
    let clock = 0
    const tally = createEngineTally('[device] codex plugin', ['codex'], CODEX_SETUP_COUNTS, (line) => { lines.push(line) }, () => clock)
    const r = rig({ log: (line) => { lines.push(line) }, count: (kind, reason) => tally('codex', kind, reason) })
    const home = codexHome()
    const instead: Record<string, ClaudeAnswer> = { [ADD]: BUSY }
    r.state.homes = [home]
    r.options.set(home, { instead })
    r.answerFree(false)
    for (let pass = 0; pass < passes; pass++) {
      r.state.now = clock = pass * 60_000
      await r.setup.pass()
      await settled()
    }
    expect(r.fake(home).calls.filter((call) => call === ADD)).toHaveLength(passes)
    expect(lines).toEqual(['[device] codex plugin · codex · failed · busy', expect.stringMatching(/^\[device\] codex plugin · day .* failed 1 /)])

    delete instead[ADD]
    r.state.now = clock = passes === 1 ? 45_999 : passes * 60_000
    await r.setup.pass()
    expect(r.state.recorded).toEqual({ [home]: VERSION })
    expect(lines.slice(2)).toEqual(['[device] codex plugin · codex · set up', expect.stringMatching(/^\[device\] codex plugin · day .* · codex set up 1 /), `[device] codex plugin · busy ended · ${took}`])
  })

  it('an add whose command could not be recorded waits its hour, and nothing waits for a turn', async () => {
    const r = rig()
    const home = codexHome()
    const instead: Record<string, ClaudeAnswer> = { [ADD]: UNRECORDED }
    r.state.homes = [home]
    r.options.set(home, { instead })
    const adds = (): number => r.fake(home).calls.filter((call) => call === ADD).length
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', 'record ENOSPC']])
    expect(r.free).not.toHaveBeenCalled()

    delete instead[ADD]
    r.state.now = HOUR - 1
    await r.setup.pass()
    expect(adds()).toBe(1)
    r.state.now = HOUR
    await r.setup.pass()
    expect(adds()).toBe(2)
    expect(r.state.recorded).toEqual({ [home]: VERSION })
  })

  it('a trust write skipped while Harness\'s own codex command held Codex is written once that command ends, before the next pass', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    r.trust.mockClear()
    withoutTrust(home)
    r.state.held = true
    await r.setup.pass()
    expect(r.trust).not.toHaveBeenCalled()
    expect(r.free).toHaveBeenCalledTimes(1)

    r.state.held = false
    r.answerFree(true)
    await vi.waitFor(() => expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED]))
  })

  it('a command left past its time is not waited for: the next pass tries again', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    withoutTrust(home)
    r.state.held = true
    await r.setup.pass()
    expect(r.free).toHaveBeenCalledTimes(1)

    // It ends just after free() answered: no pass follows that answer.
    r.state.held = false
    r.answerFree(false)
    await settled()
    expect(contentHashes(home)).toEqual([])

    await r.setup.pass()
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
  })

  it('one wait at a time: a held pass while one waits starts no other, and one after it answered does', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    withoutTrust(home)
    r.state.held = true
    await r.setup.pass()
    await r.setup.pass()
    expect(r.free).toHaveBeenCalledTimes(1)

    r.answerFree(false)
    await settled()
    await r.setup.pass()
    expect(r.free).toHaveBeenCalledTimes(2)
  })

  it('with Codex held a home whose stat changed is not trusted, nor anything said of it, in any home; the next pass after it ends does', async () => {
    const r = rig()
    const plain = codexHome(), differing = codexHome(), gone = codexHome(), own = codexHome()
    r.state.homes = [plain, differing, gone, own]
    await r.setup.pass()
    await r.setup.pass()
    r.trust.mockClear()
    r.held.mockClear()
    withoutTrust(plain)
    writeFileSync(join(installedRoot(differing), 'README.md'), 'fixture, edited\n')
    touch(differing)
    rmSync(gone, { recursive: true, force: true })
    writeFileSync(configFile(own), configOf(own).replace(/\[marketplaces\.openharness\][^[]*/, OWN_GIT))
    const setUp = r.counted.length

    r.state.held = true
    await r.setup.pass()
    expect(r.held).toHaveBeenCalledTimes(1)
    expect(r.trust).not.toHaveBeenCalled()
    expect(contentHashes(plain)).toEqual([])
    expect(r.counted).toHaveLength(setUp)
    expect(Object.keys(r.state.recorded).sort()).toEqual([plain, differing, gone, own].sort())

    r.state.held = false
    await r.setup.pass()
    expect(contentHashes(plain)).toEqual([EXPECTED, EXPECTED])
    expect(r.counted.slice(setUp)).toEqual([['updated'], ['skipped', 'own marketplace']])
    expect(Object.keys(r.state.recorded).sort()).toEqual([plain, differing].sort())
  })

  it('a pass where no stat changed does not ask whether Codex is held', async () => {
    const r = rig()
    r.state.homes = [codexHome(), codexHome()]
    await r.setup.pass()
    await r.setup.pass()
    r.held.mockClear()
    await r.setup.pass()
    expect(r.held).not.toHaveBeenCalled()
  })

  // A setup before it can take minutes: that Codex was free at the pass's start says nothing of now.
  it('a command that another process starts during a pass: no re-check after it writes trust', async () => {
    const r = await leftAdd()
    const other = codexHome()
    r.state.homes = [r.home, other]
    await r.setup.pass()
    await r.setup.pass()
    // It ended with nothing added, so the home's setup runs codex.
    delete r.instead[ADD]
    r.trust.mockClear()
    withoutTrust(other)
    let asked = 0
    // From the setup of the left home on.
    r.wanted.mockImplementation(() => {
      if (++asked === 2) r.state.held = true
      return true
    })
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.state.recorded).toEqual({ [r.home]: VERSION, [other]: VERSION })
    expect(r.trust).not.toHaveBeenCalled()

    r.state.held = false
    await r.setup.pass()
    expect(contentHashes(other)).toEqual([EXPECTED, EXPECTED])
  })

  it('a command that another process starts as a home is trusted: the next home is not', async () => {
    const r = rig()
    const [a, b] = [codexHome(), codexHome()]
    r.state.homes = [a, b]
    await r.setup.pass()
    await r.setup.pass()
    withoutTrust(a)
    withoutTrust(b)
    r.held.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await r.setup.pass()
    expect([a, b].map(contentHashes)).toEqual([[EXPECTED, EXPECTED], []])

    await r.setup.pass()
    expect(contentHashes(b)).toEqual([EXPECTED, EXPECTED])
  })

  it.each(NOT_OVER)('a home that is %s: no re-check of that pass writes trust, and the record is not asked', async (_reason, answer) => {
    const r = await leftAdd()
    const other = codexHome()
    r.state.homes = [r.home, other]
    await r.setup.pass()
    await r.setup.pass()
    expect(r.state.recorded).toEqual({ [r.home]: NOT_SET_UP, [other]: VERSION })
    r.held.mockClear()
    r.trust.mockClear()
    withoutTrust(other)
    r.instead[ADD] = answer
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.held).not.toHaveBeenCalled()
    expect(r.trust).not.toHaveBeenCalled()
    expect(contentHashes(other)).toEqual([])

    // A command that is not over waits no hour: the next pass, once it ended, runs the add again first.
    delete r.instead[ADD]
    await r.setup.pass()
    expect(contentHashes(other)).toEqual([EXPECTED, EXPECTED])
  })

  it('not wanted: nothing installed or removed', async () => {
    const r = rig()
    const fresh = codexHome(), old = codexHome(`[plugins."${PLUGIN}"]\nenabled = true\n`)
    r.state.homes = [fresh, old]
    r.state.recorded = { [old]: '0.6.58' }
    r.state.wanted = false
    await r.setup.pass()
    // Codex's version alone.
    expect(r.fake(fresh).calls).toEqual(['--version'])
    expect(r.fake(old).calls).toEqual([])
    expect(r.counted).toEqual([])
    expect(r.state.recorded).toEqual({ [old]: '0.6.58' })
  })

  it('wanted unknown: nothing but Codex\'s version', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.state.wanted = undefined
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(['--version'])
    expect(r.counted).toEqual([])
    expect(r.records).toEqual([])
  })

  it('a dial-skill.json that cannot be read after the install: nothing undone or recorded', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { on: (call) => { if (call === ADD) r.state.wanted = undefined } })
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])
    expect(r.records).toEqual([])
    expect(r.counted).toEqual([])
  })

  it('Codex removed (homes() empty): no re-check', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    r.trust.mockClear()
    r.state.homes = []
    withoutTrust(home)
    await r.setup.pass()
    expect(r.trust).not.toHaveBeenCalled()
    expect(contentHashes(home)).toEqual([])
  })

  it('below 0.172.0: no plugin, no trust, no record, nothing counted; asked again after its hour', async () => {
    const r = rig()
    const at = clocks(r)
    const home = codexHome('model = "gpt-5"\n')
    r.state.homes = [home]
    r.options.set(home, { version: '0.171.9', bin: binary() })
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(['--version'])
    expect(r.counted).toEqual([])
    expect(r.records).toEqual([])
    expect(configOf(home)).toBe('model = "gpt-5"\n')
    expect(existsSync(join(home, 'plugins'))).toBe(false)

    at(HOUR - 1)
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(['--version'])
    at(HOUR)
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(['--version', '--version'])
    expect(r.counted).toEqual([])
  })

  it('below 0.172.0, one codex serves every home: asked once an hour, not once a home', async () => {
    const r = rig()
    const at = clocks(r)
    const a = codexHome(), b = codexHome()
    r.state.homes = [a, b]
    for (const home of [a, b]) r.options.set(home, { version: '0.171.9', bin: binary() })
    await r.setup.pass()
    at(HOUR - 1)
    await r.setup.pass()
    expect(r.fake(a).calls).toEqual(['--version'])
    expect(r.fake(b).calls).toEqual([])

    at(HOUR)
    await r.setup.pass()
    expect(r.fake(a).calls).toEqual(['--version', '--version'])
    expect(r.fake(b).calls).toEqual([])
    expect(r.counted).toEqual([])
    expect(r.records).toEqual([])
  })

  it('below 0.172.0, owed removals stop at the first home: one codex serves every home', async () => {
    const r = rig()
    const a = codexHome(), b = codexHome()
    const codex: FakeOptions = { fail: [REMOVE], on: (call) => { if (call === ADD) r.state.wanted = false } }
    for (const home of [a, b]) r.options.set(home, codex)
    r.state.homes = [a]
    await r.setup.pass()
    // Within a's hour, b is set up, and its removal fails as well: both owed.
    r.state.wanted = true
    r.state.homes = [a, b]
    r.state.now = 1
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', 'remove · exit 1'], ['failed', 'remove · exit 1']])

    codex.version = '0.171.9'
    const asked = r.fake(b).calls.length
    r.state.now = HOUR + 1
    await r.setup.pass()
    expect(r.fake(b).calls).toHaveLength(asked)
    expect(r.fake(a).calls.at(-1)).toBe('--version')
  })

  // vitest and `npm run dev` run the sources, whose cli.js carries no plugin: nothing to install or trust from.
  it('a run from the sources (files() null): no codex run, no re-check, nothing counted', async () => {
    const r = rig()
    const fresh = codexHome(), recorded = codexHome()
    r.state.homes = [fresh, recorded]
    r.state.recorded = { [recorded]: VERSION }
    r.state.files = null
    await r.setup.pass()
    expect(r.looked).toEqual([])
    expect(r.trust).not.toHaveBeenCalled()
    expect(r.counted).toEqual([])
    expect(existsSync(r.marketplace)).toBe(false)
  })

  it('a failed step waits its own hour, and another home goes on', async () => {
    const r = rig()
    const a = codexHome(), b = codexHome()
    r.state.homes = [a, b]
    r.options.set(a, { fail: [`plugin marketplace add ${r.marketplace}`], bin: binary() })
    await r.setup.pass()
    expect(r.counted).toEqual([['failed', 'marketplace · exit 1'], ['set up']])
    expect(r.state.recorded).toEqual({ [b]: VERSION })

    r.state.now = HOUR - 1
    await r.setup.pass()
    expect(r.fake(a).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`])

    r.state.now = HOUR
    await r.setup.pass()
    expect(r.fake(a).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, `plugin marketplace add ${r.marketplace}`])
    expect(r.counted).toEqual([['failed', 'marketplace · exit 1'], ['set up'], ['failed', 'marketplace · exit 1']])
  })

  it('a swap whose trust write failed is tried again at the next pass, not after its hour, and never added again', async () => {
    const r = rig()
    const home = codexHome()
    // From the update's add on, the hooks.state table as an inline table: no edit of it is safe.
    let inline = false
    r.options.set(home, { bin: binary(), installed: () => {
      if (!inline) return
      withoutTrust(home)
      writeFileSync(configFile(home), `${configOf(home)}[hooks]\nstate = {}\n`)
    } })
    const { later, changed } = await changedLater(r, home)
    inline = true
    await later.pass()
    expect(r.counted).toEqual([['set up'], ['failed', 'trust · unsafe']])
    expect(r.state.recorded).toEqual({ [home]: '0.6.60' })
    const calls = [...r.fake(home).calls]
    r.trust.mockClear()

    // At the same time: the trust write alone, which fails again, and then waits its hour.
    await later.pass()
    await later.pass()
    expect(r.trust).toHaveBeenCalledTimes(1)
    expect(r.counted).toEqual([['set up'], ['failed', 'trust · unsafe'], ['failed', 'trust · unsafe']])

    writeFileSync(configFile(home), configOf(home).replace('[hooks]\nstate = {}\n', ''))
    r.state.now = HOUR - 1
    await later.pass()
    expect(r.trust).toHaveBeenCalledTimes(1)
    r.state.now = HOUR
    await later.pass()
    const updated = carriedCodexHash(changed, process.platform)
    expect(contentHashes(home)).toEqual([updated, updated])
    expect(r.fake(home).calls).toEqual(calls)
  })

  it('a plugin add whose answer is not JSON is failed · install · not json and recorded, never added again: the re-check trusts it after its hour', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { printed: 'installed\n', bin: binary() })
    await r.setup.pass()
    const calls = ['--version', `plugin marketplace add ${r.marketplace}`, ADD]
    expect(r.fake(home).calls).toEqual(calls)
    expect(r.state.recorded).toEqual({ [home]: VERSION })
    expect(r.counted).toEqual([['failed', 'install · not json']])
    expect(contentHashes(home)).toEqual([])

    r.state.now = HOUR - 1
    await r.setup.pass()
    expect(r.trust).not.toHaveBeenCalled()

    r.state.now = HOUR
    await r.setup.pass()
    expect(r.fake(home).calls).toEqual(calls)
    expect(contentHashes(home)).toEqual([EXPECTED, EXPECTED])
    expect(r.counted).toEqual([['failed', 'install · not json']])
  })

  it('no codex: nothing run, nothing counted, and set up once it is there', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.state.found = false
    await r.setup.pass()
    expect(r.counted).toEqual([])
    expect(r.records).toEqual([])

    r.state.found = true
    await r.setup.pass()
    expect(r.counted).toEqual([['set up']])
  })

  it('a recorded home that is gone leaves the record', async () => {
    const r = rig()
    const current = codexHome(), older = codexHome()
    r.state.homes = [current, older]
    await r.setup.pass()
    r.trust.mockClear()
    r.state.recorded = { ...r.state.recorded, [older]: '0.6.58' }
    rmSync(current, { recursive: true, force: true })
    rmSync(older, { recursive: true, force: true })

    await r.setup.pass()
    expect(r.state.recorded).toEqual({})
    // A pass that looked Codex up for no step asks its version through the first home.
    expect(r.looked).toEqual([current, older, current])
    expect(r.trust).not.toHaveBeenCalled()
    expect(r.counted).toEqual([['set up'], ['set up']])
  })

  it('a gone home whose entry cannot be dropped is failed · record, and dropped after its hour', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    rmSync(home, { recursive: true, force: true })
    r.state.saves = false
    await r.setup.pass()
    expect(r.counted).toEqual([['set up'], ['failed', 'record']])
    expect(r.state.recorded).toEqual({ [home]: VERSION })

    r.state.saves = true
    r.state.now = HOUR - 1
    await r.setup.pass()
    expect(r.state.recorded).toEqual({ [home]: VERSION })
    r.state.now = HOUR
    await r.setup.pass()
    expect(r.state.recorded).toEqual({})
    expect(r.counted).toEqual([['set up'], ['failed', 'record']])
  })

  it('a home that is not there, or whose real path no record could hold, is not run', async () => {
    const r = rig()
    const homes = [join(temp(), '.codex')]
    if (process.platform !== 'win32') {
      const odd = join(temp(), 'co\ndex')
      mkdirSync(odd)
      homes.push(odd)
    }
    r.state.homes = homes
    await r.setup.pass()
    expect(r.looked).toEqual([])
    expect(r.wanted).not.toHaveBeenCalled()
    expect(r.counted).toEqual([])
  })

  // A start pass lists the default and adopted homes alone, and a scan lists its homes again a minute later.
  it('a home that leaves the list and comes back keeps its hour, and is said once', async () => {
    const r = rig()
    const own = codexHome(OWN_GIT), failing = codexHome()
    r.options.set(failing, { fail: [ADD] })
    r.state.homes = [own, failing]
    await r.setup.pass()
    expect(r.counted).toEqual([['skipped', 'own marketplace'], ['failed', 'install · exit 1']])

    r.state.homes = []
    r.state.now = 60_000
    await r.setup.pass()
    r.state.homes = [own, failing]
    r.state.now = 120_000
    await r.setup.pass()
    // Within its hour, for Codex's version alone.
    expect(r.looked).toEqual([failing, failing])

    r.state.now = HOUR
    await r.setup.pass()
    expect(r.looked).toEqual([failing, failing, failing])
    expect(r.counted).toEqual([['skipped', 'own marketplace'], ['failed', 'install · exit 1'], ['failed', 'install · exit 1']])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('an installed folder that cannot be looked at is no error', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    r.trust.mockClear()
    chmodSync(join(home, 'plugins'), 0o000)
    locked.push(join(home, 'plugins'))
    await r.setup.pass()
    await r.setup.pass()
    expect(r.trust).not.toHaveBeenCalled()
    expect(r.counted).toEqual([['set up']])
  })

  // A computer with a dial and no Codex looks at every scan: a login shell that fails is started, and logged, once in ten
  // minutes at most, and at once when a dial attaches.
  it('the login shell\'s PATH is read at an attach, else at most every 10 minutes', async () => {
    const r = rig()
    r.state.homes = [codexHome()]
    r.state.found = false
    const at = async (ms: number, attached?: boolean): Promise<void> => {
      r.state.now = ms
      await r.setup.pass(attached)
    }
    const TEN_MINUTES = 600_000
    await at(0)
    await at(60_000)
    await at(TEN_MINUTES - 2)
    await at(TEN_MINUTES - 1, true)
    await at(TEN_MINUTES)
    await at(2 * TEN_MINUTES - 2)
    await at(2 * TEN_MINUTES - 1)
    expect(r.shells).toEqual([true, false, false, true, false, false, true])
  })

  it('a pass asks the login shell once for all its homes', async () => {
    const r = rig()
    r.state.homes = [codexHome(), codexHome()]
    await r.setup.pass(true)
    expect(r.shells).toEqual([true, true])
  })

  it('two passes at once run one install', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { bin: binary() })
    await Promise.all([r.setup.pass(), r.setup.pass()])
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])
  })

  /** A `codex` binary whose --version never answers: each ask ends at its bound, on fake timers. */
  function hangingCodex() {
    vi.useFakeTimers()
    const bin = binary()
    const calls: string[] = []
    const run: CodexRun = Object.assign((args: string[], timeoutMs: number) => {
      calls.push(args.join(' '))
      return new Promise<ClaudeAnswer>((resolve) => setTimeout(() => resolve({ code: null, stdout: '', stderr: '', timedOut: true }), timeoutMs))
    }, { bin })
    return { run, calls }
  }

  // One pass asked each due home's --version with its 15 s bound: up to 16 minutes with 64 homes on a hanging Codex.
  it('64 homes with a --version that never answers end the pass after one bound', async () => {
    const { run: hanging, calls } = hangingCodex()
    const r = rig({ codex: async () => hanging })
    r.state.homes = Array.from({ length: MAX_HOMES }, () => codexHome())
    let settled = false
    void r.setup.pass().then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(settled).toBe(true)
    expect(calls).toEqual(['--version'])
    expect(r.counted).toEqual(Array.from({ length: MAX_HOMES }, () => ['failed', 'launcher · timeout']))
  })

  // A first launch on macOS or a loaded machine can hang once: the home is not failed for as long as the process lives.
  it('a --version that hung is asked again at the next pass after its hour', async () => {
    const { run: hanging, calls } = hangingCodex()
    const r = rig({ codex: async () => hanging })
    const home = codexHome()
    r.state.homes = [home]
    const first = r.setup.pass()
    await vi.advanceTimersByTimeAsync(15_000)
    await first

    r.state.now = HOUR
    vi.setSystemTime(Date.now() + HOUR)
    const second = r.setup.pass()
    await vi.advanceTimersByTimeAsync(15_000)
    await second
    expect(calls).toEqual(['--version', '--version'])
    expect(r.counted).toEqual([['failed', 'launcher · timeout'], ['failed', 'launcher · timeout']])
  })

  it('a lookup that throws is failed · error for that home alone, which waits its hour', async () => {
    const r = rig()
    const a = codexHome(), b = codexHome()
    const looked: string[] = []
    const setup = r.make({ codex: async (home) => {
      looked.push(home)
      if (home === a) throw new Error(home)
      return r.fake(home).run
    } })
    r.state.homes = [a, b]
    await expect(setup.pass()).resolves.toBeUndefined()
    expect(r.counted).toEqual([['failed', 'error'], ['set up']])
    r.state.now = HOUR - 1
    await setup.pass()
    // Codex's version is asked through the first home, whose lookup throws again: it tells nothing.
    expect(looked).toEqual([a, b, a])
  })

  it('a pass whose homes cannot be listed is failed · error, and does not reject', async () => {
    const r = rig({ homes: () => { throw new Error('homes') } })
    await expect(r.setup.pass()).resolves.toBeUndefined()
    expect(r.counted).toEqual([['failed', 'error']])
  })

  // The state each pass leaves a served home's plugin in, for its day flag (docs/plans/2026-12-07-codex-plugin-daemon-design.md,
  // "Measure (ii)").
  it.each<[string, (r: ReturnType<typeof rig>, home: string) => Promise<DialCodexPluginState[]>, DialCodexPluginState[]]>([
    ['set up and trusted', (r) => r.told(), ['on_trusted']],
    ['trusted, at a pass with nothing changed', async (r) => {
      await r.setup.pass()
      return r.told()
    }, ['on_trusted']],
    ['a codex too old', (r, home) => {
      r.options.set(home, { version: '0.171.9' })
      return r.told()
    }, ['too_old']],
    ['the person\'s own marketplace', (r, home) => {
      writeFileSync(configFile(home), OWN_GIT)
      return r.told()
    }, ['own_marketplace']],
    ['a changed copy while a Codex runs', async (r, home) => {
      const { later } = await changedLater(r, home)
      r.state.running = 'live'
      return r.told(later)
    }, ['update_waiting']],
    ['a changed copy while a Codex turn runs under the managed daemon alone', async (r, home) => {
      const { later } = await changedLater(r, home)
      r.state.now += TURN_GRACE_MS
      r.state.running = 'daemon'
      r.state.turns = [60_000]
      return r.told(later)
    }, ['update_waiting']],
    ['an add that leaves the folder differing', (r, home) => {
      r.options.set(home, { installed: (root) => { writeFileSync(join(root, 'README.md'), 'fixture, theirs\n') } })
      return r.told()
    }, ['not_trusted']],
    ['the plugin turned off', (r, home) => {
      writeFileSync(configFile(home), `[plugins."${PLUGIN}"]\nenabled = false\n`)
      return r.told()
    }, ['absent']],
    ['the plugin removed', async (r, home) => {
      await r.setup.pass()
      await r.fake(home).run(REMOVE.split(' '), 0)
      return r.told()
    }, ['absent']],
    ['an add that fails', (r, home) => {
      r.options.set(home, { fail: [ADD] })
      return r.told()
    }, ['failed']],
    ['no codex', (r) => {
      r.state.found = false
      return r.told()
    }, ['no_codex']],
    ['a full record', (r) => {
      r.state.recorded = Object.fromEntries(Array.from({ length: MAX_HOMES }, () => [codexHome(), VERSION]))
      return r.told()
    }, ['failed']],
    ['a trust write that fails', (r) => {
      r.trust.mockReturnValue({ ok: false, kind: 'write' })
      return r.told()
    }, ['failed']],
  ])('each state is told for the pass that leaves a home in it: %s', async (_name, pass, states) => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    expect(await pass(r, home)).toEqual(states)
  })

  it.each<[string, (r: ReturnType<typeof rig>, home: string, instead: Record<string, ClaudeAnswer>) => { pass: DialCodexPluginSetup, finish: () => void }]>([
    ['held by a command of Codex\'s', (r) => {
      r.state.held = true
      return { pass: r.make(), finish: () => { r.state.held = false } }
    }],
    ['its add met by Harness\'s own codex command', (r, home, instead) => {
      instead[ADD] = BUSY
      // Codex's copy gone while the plugin stays on: the next pass adds it again.
      rmSync(installedRoot(home), { recursive: true, force: true })
      return { pass: r.setup, finish: () => { delete instead[ADD] } }
    }],
  ])('a home the pass did not finish tells nothing, and the pass that finishes it tells its state: %s', async (_name, stop) => {
    const r = rig()
    const home = codexHome()
    const instead: Record<string, ClaudeAnswer> = {}
    r.options.set(home, { instead })
    r.state.homes = [home]
    expect(await r.told()).toEqual(['on_trusted'])
    const { pass, finish } = stop(r, home, instead)
    expect(await r.told(pass)).toEqual([])
    finish()
    expect(await r.told(pass)).toEqual(['on_trusted'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a home whose config.toml cannot be read tells nothing', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    expect(await r.told()).toEqual(['on_trusted'])
    chmodSync(configFile(home), 0o000)
    locked.push(configFile(home))
    // Another process, which looks at each home at its first pass.
    expect(await r.told(r.make())).toEqual([])
  })

  it.each([false, undefined])('a home with the plugin on and no record, while Codex is not wanted or that is not known (%s), tells nothing', async (wanted) => {
    const r = rig()
    const home = codexHome(`[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(r.marketplace)}\n[plugins."${PLUGIN}"]\nenabled = true\n`)
    installCarried(home)
    r.state.homes = [home]
    r.state.wanted = wanted
    expect(await r.told()).toEqual([])
    r.state.wanted = true
    expect(await r.told()).toEqual(['on_trusted'])
  })

  it('a served home whose folder is gone tells nothing', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    expect(await r.told()).toEqual(['on_trusted'])
    rmSync(home, { recursive: true, force: true })
    expect(await r.told()).toEqual([])
    r.state.now = HOUR
    expect(await r.told()).toEqual([])
  })

  it('homes in two states tell both, each once', async () => {
    const r = rig()
    r.state.homes = [codexHome(), codexHome(`[plugins."${PLUGIN}"]\nenabled = false\n`), codexHome()]
    expect((await r.told()).sort()).toEqual(['absent', 'on_trusted'])
  })

  it.each<[string, (r: ReturnType<typeof rig>) => void, DialCodexPluginState]>([
    ['no codex', (r) => { r.state.found = false }, 'no_codex'],
    ['a codex too old', (r) => { for (const home of r.state.homes) r.options.set(home, { version: '0.171.9' }) }, 'too_old'],
  ])('homes skipped after a stop tell that stop\'s state: %s', async (_name, stop, state) => {
    const r = rig()
    const [a, b] = [codexHome(), codexHome()]
    r.state.homes = [a, b]
    stop(r)
    expect(await r.told()).toEqual([state])
    // b is not looked up, nor a again for Codex's version.
    expect(r.looked).toEqual([a])
  })

  it('a home within its hour tells the state it failed in', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { fail: [ADD] })
    expect(await r.told()).toEqual(['failed'])
    r.state.now += 1
    expect(await r.told()).toEqual(['failed'])
    expect(r.fake(home).calls.filter((call) => call === ADD)).toHaveLength(1)
  })

  // Codex's version, for its day flag (docs/plans/2026-12-07-codex-0174-hook-trust-design.md, Design 4): from the
  // `--version` a step read, one binary serving every home: each home's fake answers alike.
  it.each<[string, (r: ReturnType<typeof rig>, home: string) => void, DialCodexVersion]>([
    ['under MIN_CODEX', (r, home) => { r.options.set(home, { version: '0.171.9' }) }, 'below_min'],
    ['MIN_CODEX', () => {}, 'known'],
    ['a patch of the newest verified minor', (r, home) => { r.options.set(home, { version: '0.178.2' }) }, 'known'],
    ['above it', (r, home) => { r.options.set(home, { version: '0.179.0' }) }, 'newer'],
    ['no codex', (r) => { r.state.found = false }, 'unknown'],
    ['a --version that fails', (r, home) => { r.options.set(home, { fail: ['--version'] }) }, 'unknown'],
    ['a --version that hangs', (r, home) => { r.options.set(home, { instead: { '--version': LEFT } }) }, 'unknown'],
  ])('a pass tells the version its step read: %s', async (_name, given, version) => {
    const r = rig()
    const [a, b] = [codexHome(), codexHome()]
    r.state.homes = [a, b]
    for (const home of [a, b]) given(r, home)
    expect(await r.toldVersions()).toEqual([version])
  })

  it('a current, trusted home tells its bucket each pass, and unknown once no codex is found', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    await r.setup.pass()
    const fresh = r.make()
    expect(await r.toldVersions(fresh)).toEqual(['known'])
    expect(await r.toldVersions(fresh)).toEqual(['known'])
    r.state.found = false
    expect(await r.toldVersions(fresh)).toEqual(['unknown'])
  })

  it('a second pass with the binary unchanged runs no second --version', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.options.set(home, { bin: binary() })
    expect(await r.toldVersions()).toEqual(['known'])
    const calls = [...r.fake(home).calls]
    expect(await r.toldVersions()).toEqual(['known'])
    expect(await r.toldVersions(r.make())).toEqual(['known'])
    expect(r.fake(home).calls).toEqual(calls)
  })

  it('a binary whose time changed is asked its version again, and the bucket moves', async () => {
    const r = rig()
    const home = codexHome()
    const bin = binary()
    const options: FakeOptions = { bin }
    r.state.homes = [home]
    r.options.set(home, options)
    expect(await r.toldVersions()).toEqual(['known'])
    options.version = '0.179.0'
    const at = new Date(Date.UTC(2021, 0, 1))
    utimesSync(bin, at, at)
    expect(await r.toldVersions()).toEqual(['newer'])
    expect(r.fake(home).calls.filter((call) => call === '--version')).toHaveLength(2)
  })

  // A computer with a dial and no codex looks for it at each pass, which reads the login shell's PATH every 10 minutes:
  // once a pass, not again for the version.
  it('a pass whose step looked Codex up reads its version through that lookup', async () => {
    const r = rig()
    const home = codexHome()
    r.state.homes = [home]
    r.state.found = false
    expect(await r.toldVersions()).toEqual(['unknown'])
    expect(r.looked).toEqual([home])

    r.state.found = true
    expect(await r.toldVersions()).toEqual(['known'])
    expect(r.looked).toEqual([home, home])
    expect(r.fake(home).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD, '--version'])
  })

  // One binary serves every home, and a step whose --version failed or hung waits its hour: so does the version read, or
  // a broken Codex would run at every pass while its homes, current, run nothing.
  it.each<[string, FakeOptions]>([
    ['failed', { fail: ['--version'] }],
    ['hung', { instead: { '--version': LEFT } }],
  ])('a --version that %s is asked again after its hour, not at each pass, and unknown is told meanwhile', async (_name, given) => {
    const r = rig()
    const at = clocks(r)
    const home = codexHome(`[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(r.marketplace)}\n[plugins."${PLUGIN}"]\nenabled = true\n`)
    installCarried(home)
    r.state.homes = [home]
    r.options.set(home, { ...given, bin: binary() })
    expect(await r.toldVersions()).toEqual(['unknown'])
    for (const ms of [60_000, HOUR - 1]) {
      at(ms)
      expect(await r.toldVersions()).toEqual(['unknown'])
    }
    expect(r.fake(home).calls).toEqual(['--version'])

    at(HOUR)
    expect(await r.toldVersions()).toEqual(['unknown'])
    expect(r.fake(home).calls).toEqual(['--version', '--version'])
  })

  // The hour is the failed binary's, as it is now: an upgrade or a reinstall within it is read at the next pass.
  it('a --version that failed is asked again within its hour once the binary changed', async () => {
    const r = rig()
    const at = clocks(r)
    const home = codexHome(`[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(r.marketplace)}\n[plugins."${PLUGIN}"]\nenabled = true\n`)
    installCarried(home)
    r.state.homes = [home]
    const bin = binary()
    const fail = ['--version']
    r.options.set(home, { fail, bin })
    expect(await r.toldVersions()).toEqual(['unknown'])

    at(60_000)
    fail.length = 0
    const upgraded = new Date(Date.UTC(2021, 0, 1))
    utimesSync(bin, upgraded, upgraded)
    expect(await r.toldVersions()).toEqual(['known'])
    expect(r.fake(home).calls).toEqual(['--version', '--version'])
  })

  // A step's own --version is not held by the version read's hour, and what it answers is the binary's version.
  it('a step whose --version answers within the hour moves the bucket at once', async () => {
    const r = rig()
    const at = clocks(r)
    const current = codexHome(`[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(r.marketplace)}\n[plugins."${PLUGIN}"]\nenabled = true\n`)
    installCarried(current)
    const bin = binary()
    r.state.homes = [current]
    r.options.set(current, { instead: { '--version': LEFT }, bin })
    expect(await r.toldVersions()).toEqual(['unknown'])

    at(60_000)
    const added = codexHome()
    r.state.homes = [current, added]
    r.options.set(added, { bin })
    expect(await r.toldVersions()).toEqual(['known'])
    expect(r.fake(current).calls).toEqual(['--version'])
    expect(r.fake(added).calls).toEqual(['--version', `plugin marketplace add ${r.marketplace}`, ADD])
  })

  it('a --version Harness\'s own command held tells nothing new: the last bucket stands', async () => {
    const r = rig()
    const home = codexHome()
    const instead: Record<string, ClaudeAnswer> = { '--version': BUSY }
    r.state.homes = [home]
    r.options.set(home, { instead })
    expect(await r.toldVersions()).toEqual([])
    delete instead['--version']
    expect(await r.toldVersions()).toEqual(['known'])
    instead['--version'] = BUSY
    const calls = r.fake(home).calls.length
    expect(await r.toldVersions()).toEqual(['known'])
    // The pass asked, and was not answered.
    expect(r.fake(home).calls).toHaveLength(calls + 1)
  })
})
