/**
 * The Codex plugin set up, brought current and removed through `codex plugin`, from Harness's marketplace folder,
 * against a fake `codex`: a recording run that answers as codex-cli 0.172.0 does and writes what it writes into a
 * throwaway Codex home. One real script on a throwaway PATH and HOME stands in for the binary `codexFound` and
 * `codexRunIn` find, and on Windows a fake behind npm's own shim. The real `codex` and ~/.codex are never touched.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { delimiter, dirname, join, relative, sep } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { hooks } from '../engines/codex/hookContract.js'
import { reviewHash } from '../engines/kit/hookReview.js'
import type { EngineHold, RunningCommand } from '../lib/engineRuns.js'
import * as secureState from '../lib/secureState.js'
import { claudeRun, type ClaudeAnswer, type ClaudePluginFiles, type ClaudeRun } from './claudePlugin.js'
import { filesContentHash, pluginContentHash, pluginTrustRecords } from './codexPluginTrust.js'
import * as pluginFolder from './pluginFolder.js'
import { writeExecutable } from '../testing/executableFixture.js'
import { fakeEngineProgram, type FakeEngineProgram } from '../testing/fakeEngineProgram.js'
import { removeRoot } from '../testing/removeRoot.js'
import { alive } from '../testing/spawnedRuns.js'
import {
  carriedCodexHash, codexFailureWords, codexFound, codexHomeState, codexInstalled, codexMarketplace, codexMarketplaceRemove, codexPluginState,
  codexPointed, codexRemove, codexRunIn, codexSetUp, codexUpdate, codexVersionBucket, installedRoot, MIN_CODEX, NEWEST_VERIFIED_CODEX, type CodexFailure, type CodexInstallDeps, type CodexRun,
} from './codexPlugin.js'

// A copy of the module, so a test can watch whether the marketplace folder was written.
vi.mock('./pluginFolder.js', async (original) => ({ ...await original<object>() }))
// And of this one, so a test can answer the engine-runs record's write late.
vi.mock('../lib/secureState.js', async (original) => ({ ...await original<object>() }))

// @ts-expect-error — plain ESM with no declaration file
const { readClaudePluginBundle } = await import('../../scripts/lib/claudePluginBundle.mjs') as {
  readClaudePluginBundle: () => string
}

const onWindows = process.platform === 'win32'
const PLUGIN = 'harness-device@openharness'
const ADD = `plugin add ${PLUGIN} --json`
const REMOVE = `plugin remove ${PLUGIN}`
const MARKETPLACE_REMOVE = 'plugin marketplace remove openharness'
const OWN_GIT = '[marketplaces.openharness]\nsource_type = "git"\nsource = "https://github.com/autonomous-ai/openharness.git"\n'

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

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const step of cleanup.splice(0).reverse()) await step()
  // Time for a failed case's fake to be waited for, and then ended.
}, 30_000)
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-codex-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A Codex home with [config] as its config.toml, or none. */
function codexHome(config?: string): string {
  const home = join(temp(), '.codex')
  mkdirSync(home)
  if (config !== undefined) writeFileSync(join(home, 'config.toml'), config)
  return home
}
/** The plugin on, and [folder], made if it is not there, as Codex records them in a config.toml. */
const ON = `[plugins."${PLUGIN}"]\nenabled = true\n`
function recorded(folder: string): string {
  mkdirSync(folder, { recursive: true })
  return `[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(realpathSync(folder))}\n`
}
const configOf = (home: string): string => readFileSync(join(home, 'config.toml'), 'utf8')

type Answer = Partial<ClaudeAnswer> | (() => Partial<ClaudeAnswer>)

/** A command of Codex that has run for three minutes. */
const working = (words: string, left = true): RunningCommand => ({ engine: 'codex', words, pid: 4242, began: Date.now() - 185_000, left })
const BUSY = {
  ok: false, error: 'Codex has been working (plugin list) for 3 minutes. Try again in a minute.', reason: 'busy', whole: true,
}
const UNRECORDED = {
  ok: false, error: 'Harness could not write its data folder (ENOSPC), so it did not run Codex.', reason: 'record ENOSPC', whole: true,
}
/** A call that is not over, or was not recorded and so not started, each with the failure made of it, its step apart. */
const NOT_OVER: Array<{ answer(): Partial<ClaudeAnswer>; failed: object }> = [
  {
    answer: () => ({ code: null, stdout: '', stderr: '', timedOut: true, running: working('plugin add') }),
    failed: {
      ok: false, error: 'Codex has been working (plugin add) for 3 minutes. Try again in a minute.',
      reason: 'still running', whole: true, left: true,
    },
  },
  { answer: () => ({ code: null, stdout: '', stderr: '', busy: true, running: working('plugin list', false) }), failed: BUSY },
  { answer: () => ({ code: null, stdout: '', stderr: '', unrecorded: 'ENOSPC' }), failed: UNRECORDED },
]

/**
 * A `codex` for [home] that answers as codex-cli 0.172.0: `marketplace add` records the folder by its canonical path,
 * `plugin add` copies the marketplace's plugin into the cache, turns it on and prints its JSON; [answers] replace a call's
 * answer by its arguments.
 */
function fakeCodex(home: string, folder: string, answers: Record<string, Answer> = {}, version = MIN_CODEX) {
  const calls: string[] = []
  const timeouts: number[] = []
  const config = join(home, 'config.toml')
  const append = (text: string): void => writeFileSync(config, `${existsSync(config) ? readFileSync(config, 'utf8') : ''}${text}`)
  const table: Record<string, Answer> = {
    '--version': { stdout: `codex-cli ${version}\n` },
    [`plugin marketplace add ${folder}`]: () => {
      append(`[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(realpathSync(folder))}\n`)
      return {}
    },
    [ADD]: () => {
      rmSync(installedRoot(home), { recursive: true, force: true })
      cpSync(join(folder, 'plugins', 'harness-device'), installedRoot(home), { recursive: true })
      if (!configOf(home).includes(`[plugins."${PLUGIN}"]`)) append(`[plugins."${PLUGIN}"]\nenabled = true\n`)
      return { stdout: JSON.stringify({ pluginId: PLUGIN, version: 'local', installedPath: installedRoot(home) }) }
    },
    ...answers,
  }
  const run: ClaudeRun = async (args, timeoutMs) => {
    calls.push(args.join(' '))
    timeouts.push(timeoutMs)
    const entry = table[args.join(' ')] ?? {}
    const answer = typeof entry === 'function' ? entry() : entry
    return { code: 0, stdout: '', stderr: '', ...answer }
  }
  return { run, calls, timeouts }
}

/** `<throwaway>/claude-marketplace`, not there yet. */
const marketplaceFolder = (): string => join(temp(), 'claude-marketplace')

const deps = (run: ClaudeRun | null, home: string, folder: string, files = FILES): CodexInstallDeps =>
  ({ run, home, folder, files, platform: process.platform })

const trusted = (home: string): Record<string, { trusted_hash?: string; trusted_content_hash?: string }> =>
  ((parseToml(configOf(home)) as { hooks?: { state?: object } }).hooks?.state ?? {}) as never

describe('codexSetUp', () => {
  it('writes the folder, adds it by its absolute path, installs the plugin and trusts the copy this CLI carries', async () => {
    const home = codexHome('model = "gpt-5"\n')
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder)

    expect(await codexSetUp(deps(codex.run, home, folder))).toEqual({ ok: true, outcome: 'installed', trusted: true })

    expect(codex.calls).toEqual(['--version', `plugin marketplace add ${folder}`, ADD])
    for (const [path, text] of Object.entries(FILES.files)) expect(readFileSync(join(folder, path), 'utf8')).toBe(text)
    if (!onWindows) expect(statSync(join(folder, 'plugins/harness-device/hooks/codex-asked')).mode & 0o100).toBe(0o100)
    const expected = carriedCodexHash(FILES, process.platform)
    const state = trusted(home)
    expect(Object.keys(state).sort()).toEqual([`${PLUGIN}:hooks/codex.json:permission_request:0:0`, `${PLUGIN}:hooks/codex.json:pre_tool_use:0:0`])
    for (const record of Object.values(state)) expect(record.trusted_content_hash).toBe(expected)
    // The marketplace add and the plugin add 60 s, the version 15 s.
    expect(codex.timeouts).toEqual([15_000, 60_000, 60_000])
  })

  it('carriedCodexHash is the fingerprint of the copy Codex installs', async () => {
    const home = codexHome()
    const folder = marketplaceFolder()
    await codexSetUp(deps(fakeCodex(home, folder).run, home, folder))
    expect(carriedCodexHash(FILES, process.platform)).toBe(pluginContentHash(installedRoot(home)))
  })

  it('a plugin already on, installed before any record, is added again and trusted', async () => {
    const home = codexHome(`[plugins."${PLUGIN}"]\nenabled = true\n`)
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder)
    expect(await codexSetUp(deps(codex.run, home, folder))).toEqual({ ok: true, outcome: 'installed', trusted: true })
    expect(codex.calls).toEqual(['--version', `plugin marketplace add ${folder}`, ADD])
  })

  it('one the person turned off is absent, and nothing is added', async () => {
    const home = codexHome(`[plugins."${PLUGIN}"]\nenabled = false\n`)
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder)
    expect(await codexSetUp(deps(codex.run, home, folder))).toEqual({ ok: true, outcome: 'absent', trusted: false })
    expect(codex.calls).toEqual(['--version'])
  })

  it('below 0.172.0 nothing is set up, and a launcher Harness does not run is refused', async () => {
    const home = codexHome('model = "gpt-5"\n')
    const folder = marketplaceFolder()
    const old = fakeCodex(home, folder, {}, '0.171.9')
    expect(await codexSetUp(deps(old.run, home, folder))).toMatchObject({ ok: false, step: 'unsupported' })
    expect(old.calls).toEqual(['--version'])
    expect(existsSync(folder)).toBe(false)
    expect(configOf(home)).toBe('model = "gpt-5"\n')

    const refused = fakeCodex(home, folder, { '--version': { code: null, refused: true } })
    expect(await codexSetUp(deps(refused.run, home, folder))).toMatchObject({ ok: false, step: 'launcher' })
    expect(refused.calls).toEqual(['--version'])
    expect(await codexSetUp(deps(null, home, folder))).toMatchObject({ ok: false, step: 'unsupported' })
  })

  it.each([
    ['hangs', { code: null, timedOut: true }, 'timeout'],
    ['fails', { code: 1, stderr: 'Error: broken install\n' }, 'exit 1'],
  ] as const)('a codex whose --version %s is step launcher with its reason, never one too old', async (_, answer, reason) => {
    const home = codexHome('model = "gpt-5"\n')
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder, { '--version': answer })
    expect(await codexSetUp(deps(codex.run, home, folder))).toMatchObject({ ok: false, step: 'launcher', reason })
    expect(codex.calls).toEqual(['--version'])
    expect(existsSync(folder)).toBe(false)
  })

  it('below 0.172.0 a home with its own marketplace is unsupported too', async () => {
    const home = codexHome(OWN_GIT)
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder, {}, '0.171.9')
    expect(await codexSetUp(deps(codex.run, home, folder))).toMatchObject({ ok: false, step: 'unsupported' })
    expect(codex.calls).toEqual(['--version'])
  })

  it('a config.toml that cannot be parsed fails step config, with nothing run after --version', async () => {
    const home = codexHome('not = = toml\n')
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder)
    expect(await codexSetUp(deps(codex.run, home, folder))).toMatchObject({ ok: false, step: 'config' })
    expect(codex.calls).toEqual(['--version'])
    expect(existsSync(folder)).toBe(false)
  })

  it('a folder that cannot be written fails with its code, nothing run after --version', async () => {
    const home = codexHome()
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder)
    vi.spyOn(pluginFolder, 'ensurePluginFolder').mockReturnValue({ failed: 'EACCES' })
    expect(await codexSetUp(deps(codex.run, home, folder))).toMatchObject({ ok: false, step: 'folder', reason: 'EACCES' })
    expect(codex.calls).toEqual(['--version'])
  })

  it('a failed marketplace add is step marketplace', async () => {
    const home = codexHome()
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder, { [`plugin marketplace add ${folder}`]: { code: 1, stderr: 'Error: refused\n' } })
    expect(await codexSetUp(deps(codex.run, home, folder))).toEqual({ ok: false, step: 'marketplace', error: 'Error: refused', reason: 'exit 1' })
    expect(codex.calls).toEqual(['--version', `plugin marketplace add ${folder}`])
  })

  it('a failed plugin add is step install, its reason a fixed word, and no trust is written', async () => {
    const home = codexHome()
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder, { [ADD]: { code: 1, stderr: 'Error: no such plugin\n' } })
    expect(await codexSetUp(deps(codex.run, home, folder))).toEqual({ ok: false, step: 'install', error: 'Error: no such plugin', reason: 'exit 1' })
    expect(trusted(home)).toEqual({})
  })

  it.each([
    ['its JSON malformed', { stdout: 'installed\n' }],
    ['installed elsewhere', { stdout: JSON.stringify({ pluginId: PLUGIN, installedPath: join(tmpdir(), 'elsewhere') }) }],
  ])('a plugin add with %s is step install, said to have added it, and no trust is written', async (_, answer) => {
    const home = codexHome()
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder, { [ADD]: answer })
    expect(await codexSetUp(deps(codex.run, home, folder))).toMatchObject({ ok: false, step: 'install', added: true })
    expect(trusted(home)).toEqual({})
  })

  it('a config.toml that does not parse after the add fails step trust, with the kind as its reason, said to have added it', async () => {
    const home = codexHome()
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder, {
      [ADD]: () => {
        cpSync(join(folder, 'plugins', 'harness-device'), installedRoot(home), { recursive: true })
        writeFileSync(join(home, 'config.toml'), 'broken = = \n')
        return { stdout: JSON.stringify({ installedPath: installedRoot(home) }) }
      },
    })
    expect(await codexSetUp(deps(codex.run, home, folder))).toMatchObject({ ok: false, step: 'trust', reason: 'unparsed', added: true })
  })

  it('an installed copy that differs from the carried one is installed, and not trusted', async () => {
    const home = codexHome()
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder, {
      [ADD]: () => {
        cpSync(join(folder, 'plugins', 'harness-device'), installedRoot(home), { recursive: true })
        writeFileSync(join(installedRoot(home), 'README.md'), 'edited\n')
        writeFileSync(join(home, 'config.toml'), `${configOf(home)}[plugins."${PLUGIN}"]\nenabled = true\n`)
        return { stdout: JSON.stringify({ installedPath: installedRoot(home) }) }
      },
    })
    expect(await codexSetUp(deps(codex.run, home, folder))).toEqual({ ok: true, outcome: 'installed', trusted: false })
    expect(trusted(home)).toEqual({})
  })
})

// On Windows the folder is written without the Stop hook (claudePlugin.spec.ts): the copy Codex installs from it, its
// fingerprint and its trust records are that copy's.
describe("the device plugin's Stop hook in Codex", () => {
  const BUILT = JSON.parse(readClaudePluginBundle()) as ClaudePluginFiles
  const REVIEWED = { ...hooks.settings.reviewed!, matcherEvents: ['PreToolUse', 'PermissionRequest', 'PostToolUse', 'SessionStart'] }
  const key = (label: string): string => `${PLUGIN}:hooks/codex.json:${label}:0:0`
  type Declared = Record<string, Array<{ matcher?: string; hooks: Array<{ command: string; timeout?: number }> }>>

  /** Each file under [root], by its `/` path from it. */
  const filesUnder = (root: string): Record<string, string> => Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => [relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'), readFileSync(join(entry.parentPath, entry.name), 'utf8')]))

  // This host walks the copy with its own separator, Windows' Codex with `\`: the fingerprint is the one Windows computes.
  it("is left out of the copy installed on Windows, whose Windows fingerprint is the carried one, and no record names it", async () => {
    const home = codexHome()
    const folder = marketplaceFolder()
    expect(await codexSetUp({ ...deps(fakeCodex(home, folder).run, home, folder, BUILT), platform: 'win32' })).toMatchObject({ ok: true, outcome: 'installed' })
    const root = installedRoot(home)
    const declared = (JSON.parse(readFileSync(join(root, 'hooks', 'codex.json'), 'utf8')) as { hooks: Declared }).hooks
    expect(Object.keys(declared)).toEqual(['PermissionRequest', 'PostToolUse', 'PreToolUse', 'SessionStart'])
    expect(filesContentHash(filesUnder(root), 'win32')).toBe(carriedCodexHash(BUILT, 'win32'))
    // What Codex's `hooks/list` holds each record to: the hash of the hook it declares.
    const hash = (event: string): string => {
      const [group] = declared[event]
      return reviewHash(REVIEWED, event, group.matcher, { command: group.hooks[0].command, timeout: group.hooks[0].timeout })
    }
    expect(pluginTrustRecords(root).map((record) => [record.key, record.trustedHash])).toEqual([
      [key('session_start'), hash('SessionStart')],
      [key('permission_request'), hash('PermissionRequest')],
      [key('pre_tool_use'), hash('PreToolUse')],
      [key('post_tool_use'), hash('PostToolUse')],
    ])
  })

  it('is trusted with the other hooks off Windows, and left out of the trust on Windows', async () => {
    const home = codexHome()
    const folder = marketplaceFolder()
    expect(await codexSetUp(deps(fakeCodex(home, folder).run, home, folder, BUILT))).toEqual({ ok: true, outcome: 'installed', trusted: true })
    const labels = onWindows ? ['session_start', 'permission_request', 'pre_tool_use', 'post_tool_use']
      : ['session_start', 'stop', 'permission_request', 'pre_tool_use', 'post_tool_use']
    const records = pluginTrustRecords(installedRoot(home))
    expect(records.map((record) => record.key)).toEqual(labels.map(key))
    const content = carriedCodexHash(BUILT, process.platform)
    expect(trusted(home)).toEqual(Object.fromEntries(records.map((record) => [record.key, { trusted_hash: record.trustedHash, trusted_content_hash: content }])))
  })
})

describe('the --version, asked once per binary', () => {
  /** A file standing in for the `codex` binary: only its path and time are read. */
  const binary = (): string => {
    const bin = join(temp(), 'codex')
    writeFileSync(bin, '')
    return bin
  }
  /** [run] as codexFound hands it, carrying the binary it runs. */
  const carrying = (run: ClaudeRun, bin: string): CodexRun => Object.assign((args: string[], timeoutMs: number) => run(args, timeoutMs), { bin })
  /** A new home set up with a codex that runs [bin]: what the setup gave, and what it asked. */
  async function setUpWith(bin: string, answers: Record<string, Answer> = {}) {
    const home = codexHome()
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder, answers)
    return { result: await codexSetUp(deps(carrying(codex.run, bin), home, folder)), calls: codex.calls }
  }

  it('two homes whose codex is one binary ask it once, and once more after the binary changes', async () => {
    const bin = binary()
    expect((await setUpWith(bin)).calls[0]).toBe('--version')
    const second = await setUpWith(bin)
    expect(second.result).toEqual({ ok: true, outcome: 'installed', trusted: true })
    expect(second.calls).not.toContain('--version')

    const at = new Date(Date.UTC(2020, 0, 1))
    utimesSync(bin, at, at)
    expect((await setUpWith(bin)).calls[0]).toBe('--version')
  })

  it('a --version that hung is kept for its pass: the next home asks nothing and fails launcher with the same reason', async () => {
    const bin = binary()
    const hung = await setUpWith(bin, { '--version': { code: null, timedOut: true } })
    expect(hung.result).toMatchObject({ ok: false, step: 'launcher', reason: 'timeout' })
    const next = await setUpWith(bin)
    expect(next.result).toMatchObject({ ok: false, step: 'launcher', reason: 'timeout' })
    expect(next.calls).toEqual([])
  })

  // A version manager's shim (mise or volta link, asdf script) keeps its path and time across an upgrade.
  it('a --version too old is kept for its hour, then asked again with the same binary', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.now()
    const bin = binary()
    expect((await setUpWith(bin, { '--version': { stdout: 'codex-cli 0.171.9\n' } })).result).toMatchObject({ ok: false, step: 'unsupported' })
    vi.setSystemTime(start + 3_600_000 - 1)
    expect((await setUpWith(bin)).calls).toEqual([])

    vi.setSystemTime(start + 3_600_000)
    const upgraded = await setUpWith(bin)
    expect(upgraded.calls[0]).toBe('--version')
    expect(upgraded.result).toEqual({ ok: true, outcome: 'installed', trusted: true })
  })

  it.each([NOT_OVER[1], NOT_OVER[2]])('a --version that was not started is never kept for another home: $failed.reason', async ({ answer, failed }) => {
    const bin = binary()
    expect((await setUpWith(bin, { '--version': answer() })).result).toStrictEqual({ ...failed, step: 'launcher' })
    const next = await setUpWith(bin)
    expect(next.calls[0]).toBe('--version')
    expect(next.result).toEqual({ ok: true, outcome: 'installed', trusted: true })
  })

  it('a --version that was left is kept 15 s, as a hang is', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.now()
    const bin = binary()
    const failed = { ...NOT_OVER[0].failed, step: 'launcher' }
    expect((await setUpWith(bin, { '--version': NOT_OVER[0].answer() })).result).toStrictEqual(failed)
    vi.setSystemTime(start + 15_000 - 1)
    const next = await setUpWith(bin)
    expect(next.result).toStrictEqual(failed)
    expect(next.calls).toEqual([])

    vi.setSystemTime(start + 15_000)
    expect((await setUpWith(bin)).calls[0]).toBe('--version')
  })

  it('a binary that cannot be found is asked each time', async () => {
    const bin = join(temp(), 'gone')
    for (let at = 0; at < 2; at++) expect((await setUpWith(bin)).calls[0]).toBe('--version')
  })

  it('two setups started together ask once', async () => {
    const bin = binary()
    const both = await Promise.all([setUpWith(bin), setUpWith(bin)])
    expect(both.flatMap(({ calls }) => calls).filter((call) => call === '--version')).toEqual(['--version'])
  })
})

describe("a home whose openharness marketplace is the person's own", () => {
  it.each([
    ['from GitHub', OWN_GIT],
    ['another folder', `[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(join(tmpdir(), 'openharness-clone'))}\n`],
    ['local with no source', '[marketplaces.openharness]\nsource_type = "local"\n'],
  ])('(%s) is skipped: nothing installed, nothing written', async (_, config) => {
    const home = codexHome(config)
    const folder = marketplaceFolder()
    const before = statSync(join(home, 'config.toml')).mtimeMs
    const written = vi.spyOn(pluginFolder, 'ensurePluginFolder')
    for (const step of [codexSetUp, codexUpdate]) {
      const codex = fakeCodex(home, folder)
      expect(await step(deps(codex.run, home, folder))).toEqual({ ok: true, outcome: 'own', trusted: false })
      expect(codex.calls).toEqual(['--version'])
    }
    expect(written).not.toHaveBeenCalled()
    expect(configOf(home)).toBe(config)
    expect(statSync(join(home, 'config.toml')).mtimeMs).toBe(before)
    expect(existsSync(join(home, 'plugins'))).toBe(false)
  })

  it.skipIf(onWindows)("Harness's own folder through a linked folder is Harness's", async () => {
    const real = temp()
    const linked = join(temp(), 'linked')
    symlinkSync(real, linked)
    const folder = join(linked, 'claude-marketplace')
    mkdirSync(folder)
    const home = codexHome(`[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(realpathSync(folder))}\n`)
    expect(codexMarketplace(home, folder)).toBe('harness')
    const codex = fakeCodex(home, folder)
    expect(await codexSetUp(deps(codex.run, home, folder))).toEqual({ ok: true, outcome: 'installed', trusted: true })
    expect(codex.calls).toEqual(['--version', ADD])
  })
})

describe('codexMarketplace', () => {
  it('none for a missing config.toml or one without openharness, unknown for one that is not TOML', () => {
    const folder = marketplaceFolder()
    expect(codexMarketplace(codexHome(), folder)).toBe('none')
    expect(codexMarketplace(codexHome('[marketplaces.other]\nsource_type = "git"\nsource = "x"\n'), folder)).toBe('none')
    expect(codexMarketplace(codexHome('not = = toml\n'), folder)).toBe('unknown')
    expect(codexMarketplace(codexHome(OWN_GIT), folder)).toBe('own')
  })

  it.skipIf(!onWindows)("Harness's folder as Codex records it on Windows, with the \\\\?\\ prefix, is Harness's", () => {
    const folder = marketplaceFolder()
    mkdirSync(folder)
    // codex-rs canonicalizes a local source with std's canonicalize (marketplace_add/source.rs), which on Windows
    // gives the verbatim form.
    const source = `\\\\?\\${realpathSync.native(folder)}`
    expect(codexMarketplace(codexHome(`[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(source)}\n`), folder)).toBe('harness')
  })
})

describe('codexPluginState', () => {
  it("reads the plugin's table: on, off, absent, or unknown when it cannot be parsed", () => {
    expect(codexPluginState(codexHome())).toBe('absent')
    expect(codexPluginState(codexHome('model = "gpt-5"\n'))).toBe('absent')
    expect(codexPluginState(codexHome(`[plugins."${PLUGIN}"]\nenabled = true\n`))).toBe('on')
    expect(codexPluginState(codexHome(`[plugins."${PLUGIN}"]\nenabled = false\n`))).toBe('off')
    expect(codexPluginState(codexHome('not = = toml\n'))).toBe('unknown')
  })
})

describe('codexVersionBucket', () => {
  const said = (stdout: string): ClaudeAnswer => ({ code: 0, stdout, stderr: '' })

  it('is below_min under MIN_CODEX', () => {
    expect(MIN_CODEX).toBe('0.172.0')
    expect(codexVersionBucket(said('codex-cli 0.171.9\n'))).toBe('below_min')
  })

  it('is known from MIN_CODEX through any patch of NEWEST_VERIFIED_CODEX\'s minor', () => {
    expect(NEWEST_VERIFIED_CODEX).toBe('0.178.0')
    for (const version of ['0.172.0', '0.174.0', '0.175.0', '0.177.4', '0.178.0', '0.178.3']) {
      expect(codexVersionBucket(said(`codex-cli ${version}\n`)), version).toBe('known')
    }
  })

  it('is newer above that minor, a pre-release of a newer one too', () => {
    for (const version of ['0.179.0', '0.180.0-alpha.33', '1.0.0']) {
      expect(codexVersionBucket(said(`codex-cli ${version}\n`)), version).toBe('newer')
    }
  })

  it('is unknown with no version read: no codex, a --version that failed, hung or said none', () => {
    expect(codexVersionBucket(null)).toBe('unknown')
    expect(codexVersionBucket({ code: 1, stdout: 'codex-cli 0.174.0\n', stderr: 'Error\n' })).toBe('unknown')
    expect(codexVersionBucket({ code: null, stdout: '', stderr: '', timedOut: true })).toBe('unknown')
    expect(codexVersionBucket(said('codex-cli\n'))).toBe('unknown')
  })
})

describe('codexUpdate', () => {
  it('writes the folder again, adds the plugin again with no marketplace call, and trusts the new copy', async () => {
    const home = codexHome()
    const folder = marketplaceFolder()
    await codexSetUp(deps(fakeCodex(home, folder).run, home, folder))
    const changed = carried({ ...DEVICE, 'README.md': 'a new build\n' })
    const codex = fakeCodex(home, folder)

    expect(await codexUpdate(deps(codex.run, home, folder, changed))).toEqual({ ok: true, outcome: 'updated', trusted: true })

    expect(codex.calls).toEqual(['--version', ADD])
    expect(readFileSync(join(folder, 'plugins/harness-device/README.md'), 'utf8')).toBe('a new build\n')
    const expected = carriedCodexHash(changed, process.platform)
    expect(expected).not.toBe(carriedCodexHash(FILES, process.platform))
    for (const record of Object.values(trusted(home))) expect(record.trusted_content_hash).toBe(expected)
  })

  it('a plugin absent from config.toml is absent, nothing run after --version and no folder written', async () => {
    const home = codexHome('model = "gpt-5"\n')
    const folder = marketplaceFolder()
    const codex = fakeCodex(home, folder)
    expect(await codexUpdate(deps(codex.run, home, folder))).toEqual({ ok: true, outcome: 'absent', trusted: false })
    expect(codex.calls).toEqual(['--version'])
    expect(existsSync(folder)).toBe(false)
  })
})

describe('codexHomeState', () => {
  it('whose the marketplace is, the plugin\'s state, and whether another plugin comes from it, on or off', () => {
    const folder = marketplaceFolder()
    const [own, other] = [`[plugins."${PLUGIN}"]\nenabled = true\n`, '[plugins."harness@openharness"]\nenabled = false\n']
    expect(codexHomeState(codexHome(OWN_GIT + own), folder)).toEqual({ marketplace: 'own', plugin: 'on', shared: false })
    expect(codexHomeState(codexHome(OWN_GIT + other), folder)).toEqual({ marketplace: 'own', plugin: 'absent', shared: true })
    expect(codexHomeState(codexHome('[plugins."harness@my-openharness"]\n'), folder)).toEqual({ marketplace: 'none', plugin: 'absent', shared: false })
    expect(codexHomeState(codexHome('not = = toml\n'), folder)).toBe('unknown')
  })
})

describe('codexRemove', () => {
  it('removes a plugin that is there, with 15 s', async () => {
    const home = codexHome(`[plugins."${PLUGIN}"]\nenabled = true\n`)
    const codex = fakeCodex(home, marketplaceFolder())
    expect(await codexRemove({ run: codex.run, home, platform: process.platform })).toEqual({ ok: true })
    expect(codex.calls).toEqual(['--version', REMOVE])
    expect(codex.timeouts).toEqual([15_000, 15_000])
  })

  it('runs nothing for a plugin that is not there, or with no codex', async () => {
    const home = codexHome('model = "gpt-5"\n')
    const codex = fakeCodex(home, marketplaceFolder())
    expect(await codexRemove({ run: codex.run, home, platform: process.platform })).toEqual({ ok: true })
    expect(codex.calls).toEqual([])
    expect(await codexRemove({ run: null, home, platform: process.platform })).toEqual({ ok: true })
  })

  it('a failed remove is step remove, and below 0.172.0 nothing runs but --version', async () => {
    const home = codexHome(`[plugins."${PLUGIN}"]\nenabled = false\n`)
    const failing = fakeCodex(home, marketplaceFolder(), { [REMOVE]: { code: 1, stderr: 'Error: busy\n' } })
    expect(await codexRemove({ run: failing.run, home, platform: process.platform }))
      .toEqual({ ok: false, step: 'remove', error: 'Error: busy', reason: 'exit 1' })
    const old = fakeCodex(home, marketplaceFolder(), {}, '0.171.9')
    expect(await codexRemove({ run: old.run, home, platform: process.platform })).toMatchObject({ ok: false, step: 'unsupported' })
    expect(old.calls).toEqual(['--version'])
  })
})

describe('codexMarketplaceRemove', () => {
  function harnessFolder(): string {
    const folder = marketplaceFolder()
    mkdirSync(folder)
    return folder
  }

  it.each([
    ['with no plugin left', ''],
    ["with another marketplace's plugin", '[plugins."harness@elsewhere"]\nenabled = true\n'],
    ['with a plugin of a marketplace whose name only ends alike', '[plugins."harness@my-openharness"]\nenabled = true\n'],
    ['with harness-device alone', `[plugins."${PLUGIN}"]\nenabled = true\n`],
  ])("removes Harness's own folder %s, with 15 s", async (_, plugins) => {
    const folder = harnessFolder()
    const home = codexHome(`${recorded(folder)}${plugins}`)
    const codex = fakeCodex(home, folder)
    expect(await codexMarketplaceRemove({ run: codex.run, home, platform: process.platform }, folder)).toEqual({ ok: true, removed: true })
    expect(codex.calls).toEqual(['--version', MARKETPLACE_REMOVE])
    expect(codex.timeouts).toEqual([15_000, 15_000])
  })

  it.each<[string, (folder: string) => string | undefined]>([
    ["from GitHub is the person's own", () => OWN_GIT],
    ["of another folder is the person's own", () => `[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(join(tmpdir(), 'openharness-clone'))}\n`],
    ['that is not in config.toml', () => '[marketplaces.other]\nsource_type = "git"\nsource = "x"\n'],
    ['of a home with no config.toml', () => undefined],
    ['another plugin comes from', (folder) => `${recorded(folder)}[plugins."harness@openharness"]\nenabled = true\n`],
    ['a plugin turned off comes from', (folder) => `${recorded(folder)}[plugins."harness@openharness"]\nenabled = false\n`],
  ])('a marketplace %s: kept, and nothing is run', async (_, config) => {
    const folder = harnessFolder()
    const home = codexHome(config(folder))
    const codex = fakeCodex(home, folder)
    expect(await codexMarketplaceRemove({ run: codex.run, home, platform: process.platform }, folder)).toEqual({ ok: true, removed: false })
    expect(codex.calls).toEqual([])
  })

  it('with no codex nothing is removed', async () => {
    const folder = harnessFolder()
    const home = codexHome(recorded(folder))
    expect(await codexMarketplaceRemove({ run: null, home, platform: process.platform }, folder)).toEqual({ ok: true, removed: false })
  })

  it('a config.toml that cannot be parsed fails step config, and nothing is run', async () => {
    const folder = harnessFolder()
    const home = codexHome('not = = toml\n')
    const codex = fakeCodex(home, folder)
    expect(await codexMarketplaceRemove({ run: codex.run, home, platform: process.platform }, folder)).toMatchObject({ ok: false, step: 'config' })
    expect(codex.calls).toEqual([])
  })

  it.each<[string, Record<string, Answer>, object]>([
    ['too old', { '--version': { stdout: 'codex-cli 0.171.9\n' } }, { step: 'unsupported' }],
    ['refused', { '--version': { code: null, refused: true } }, { step: 'launcher' }],
    ['that does not answer --version', { '--version': { code: null, timedOut: true } }, { step: 'launcher', reason: 'timeout' }],
  ])('a codex %s fails, with nothing run after --version', async (_, answers, expected) => {
    const folder = harnessFolder()
    const home = codexHome(recorded(folder))
    const codex = fakeCodex(home, folder, answers)
    expect(await codexMarketplaceRemove({ run: codex.run, home, platform: process.platform }, folder)).toMatchObject({ ok: false, ...expected })
    expect(codex.calls).toEqual(['--version'])
  })

  it.each<[string, Answer, object]>([
    ['refuses', { code: 1, stderr: 'Error: busy\n' }, { error: 'Error: busy', reason: 'exit 1' }],
    ['runs out its time', { code: null, timedOut: true }, { error: 'Codex did not answer.', reason: 'timeout' }],
  ])('a remove that %s is step marketplace', async (_, answer, expected) => {
    const folder = harnessFolder()
    const home = codexHome(recorded(folder))
    const codex = fakeCodex(home, folder, { [MARKETPLACE_REMOVE]: answer })
    expect(await codexMarketplaceRemove({ run: codex.run, home, platform: process.platform }, folder))
      .toEqual({ ok: false, step: 'marketplace', ...expected })
  })
})

// A home's config.toml, read while a command of Codex runs, says nothing of what that command still writes.
describe('Codex held by another command', () => {
  const HOLDS: Array<[() => EngineHold, object]> = [
    [() => ({ busy: working('plugin list', false) }), BUSY],
    [() => ({ unrecorded: 'ENOSPC' }), UNRECORDED],
  ]
  const marketplaceRemove = (d: CodexInstallDeps) => codexMarketplaceRemove(d, d.folder)

  /** A home whose config.toml is [config]'s, and a run of it whose engine is held as [hold] answers. */
  function heldHome(config: (folder: string) => string, hold: (home: string, folder: string) => EngineHold | null) {
    const folder = marketplaceFolder()
    const home = codexHome(config(folder))
    const codex = fakeCodex(home, folder)
    const waits: Array<number | undefined> = []
    const run: CodexRun = Object.assign(codex.run, { hold: async (waitMs?: number) => {
      waits.push(waitMs)
      return hold(home, folder)
    } })
    return { home, folder, calls: codex.calls, waits, deps: deps(run, home, folder) }
  }

  it.each<[string, (d: CodexInstallDeps) => Promise<{ ok: boolean }>, (folder: string) => string]>([
    ['codexSetUp', codexSetUp, () => ''],
    ["codexSetUp, the marketplace the person's own", codexSetUp, () => OWN_GIT],
    ['codexSetUp, a config.toml that cannot be parsed', codexSetUp, () => 'not = = toml\n'],
    ['codexUpdate', codexUpdate, (folder) => recorded(folder) + ON],
    ['codexUpdate, the plugin absent', codexUpdate, () => ''],
    ['codexRemove', codexRemove, () => ON],
    ['codexRemove, the plugin absent', codexRemove, () => ''],
    ['codexMarketplaceRemove', marketplaceRemove, recorded],
    ['codexMarketplaceRemove, the marketplace absent', marketplaceRemove, () => ''],
  ])('%s fails with the line: no call, no folder and no trust record written', async (_, act, config) => {
    for (const [hold, failed] of HOLDS) {
      const held = heldHome(config, hold)
      const written = vi.spyOn(pluginFolder, 'ensurePluginFolder')
      expect(await act(held.deps)).toStrictEqual({ ...failed, step: 'launcher' })
      expect(held.calls).toEqual([])
      // It waits for its turn as long as the runner's own wait.
      expect(held.waits).toEqual([undefined])
      expect(written).not.toHaveBeenCalled()
      expect(configOf(held.home)).toBe(config(held.folder))
      expect(existsSync(join(held.home, 'plugins'))).toBe(false)
    }
  })

  it('is waited for before config.toml is read: what the command wrote as it ended is seen', async () => {
    const ending = (wrote: (folder: string) => string) => heldHome(() => '', (home, folder) => {
      writeFileSync(join(home, 'config.toml'), wrote(folder))
      return null
    })
    const own = ending(() => OWN_GIT)
    expect(await codexSetUp(own.deps)).toEqual({ ok: true, outcome: 'own', trusted: false })
    const update = ending((folder) => recorded(folder) + ON)
    expect(await codexUpdate(update.deps)).toEqual({ ok: true, outcome: 'updated', trusted: true })
    const remove = ending(() => ON)
    expect(await codexRemove(remove.deps)).toEqual({ ok: true })
    expect(remove.calls).toEqual(['--version', REMOVE])
    const marketplace = ending(recorded)
    expect(await marketplaceRemove(marketplace.deps)).toEqual({ ok: true, removed: true })
    expect(marketplace.calls).toEqual(['--version', MARKETPLACE_REMOVE])
  })

  // Another process's command can take the turn as the add ends: a trust write then would race what it writes.
  it.each<[string, (d: CodexInstallDeps) => Promise<{ ok: boolean }>, (folder: string) => string]>([
    ['codexSetUp', codexSetUp, () => ''],
    ['codexUpdate', codexUpdate, (folder) => recorded(folder) + ON],
  ])('%s asks once more before the trust, with no wait: held then, it fails step trust, said to have added it, and no record is written', async (_, act, config) => {
    for (const [hold, failed] of HOLDS) {
      const held = heldHome(config, (home) => existsSync(installedRoot(home)) ? hold() : null)
      expect(await act(held.deps)).toStrictEqual({ ...failed, step: 'trust', added: true })
      expect(held.waits).toEqual([undefined, 0])
      expect(held.calls.at(-1)).toBe(ADD)
      expect(trusted(held.home)).toEqual({})
    }
    const free = heldHome(config, () => null)
    expect(await act(free.deps)).toMatchObject({ ok: true, trusted: true })
    expect(free.waits).toEqual([undefined, 0])
  })
})

// What a command that was left, or that has the turn, does is not known, and it is not over: an engine's plugin command
// can be saving a login, so nothing more of Codex is asked. One that could not be recorded was not started.
describe('a call that is not over', () => {
  const MARKETPLACE_ADD = 'plugin marketplace add'
  type Call = readonly [args: string, step: string]
  const VERSION: Call = ['--version', 'launcher']
  const INSTALL: readonly Call[] = [VERSION, [MARKETPLACE_ADD, 'marketplace'], [ADD, 'install']]

  it.each<{ name: string; act(d: CodexInstallDeps): Promise<{ ok: boolean }>; config(folder: string): string; calls: readonly Call[] }>([
    { name: 'codexSetUp', act: codexSetUp, config: () => 'model = "gpt-5"\n', calls: INSTALL },
    { name: 'codexUpdate', act: codexUpdate, config: () => ON, calls: INSTALL },
    { name: 'codexRemove', act: codexRemove, config: () => ON, calls: [VERSION, [REMOVE, 'remove']] },
    {
      name: 'codexMarketplaceRemove', act: (d) => codexMarketplaceRemove(d, d.folder), config: recorded,
      calls: [VERSION, [MARKETPLACE_REMOVE, 'marketplace']],
    },
  ])("is the last one, its line and reason the failure's, and no trust record is written, at each of $name", async ({ act, config, calls }) => {
    for (const { answer, failed } of NOT_OVER) {
      for (const [at, [, step]] of calls.entries()) {
        const folder = marketplaceFolder()
        const home = codexHome(config(folder))
        const codex = fakeCodex(home, folder)
        const run: ClaudeRun = async (args, timeoutMs) => {
          const told = await codex.run(args, timeoutMs)
          return codex.calls.length === at + 1 ? { ...told, ...answer() } : told
        }
        // Strictly: a `plugin add` that was left is not said to have added it.
        expect(await act(deps(run, home, folder)), `call ${at + 1}`).toStrictEqual({ ...failed, step })
        expect(codex.calls).toEqual(calls.slice(0, at + 1).map(([args]) => args === MARKETPLACE_ADD ? `${MARKETPLACE_ADD} ${folder}` : args))
        expect(trusted(home)).toEqual({})
      }
    }
  })

  it('is counted by its reason alone, and a plain timeout by its step too', async () => {
    const words = async (answer: Answer): Promise<string> => {
      const home = codexHome(ON)
      const { run } = fakeCodex(home, marketplaceFolder(), { '--version': answer })
      return codexFailureWords(await codexRemove({ run, home, platform: process.platform }) as CodexFailure)
    }
    expect(await Promise.all(NOT_OVER.map(({ answer }) => words(answer())))).toEqual(['still running', 'busy', 'record ENOSPC'])
    expect(await words({ code: null, timedOut: true })).toBe('launcher · timeout')
    expect(codexFailureWords({ step: 'unsupported' })).toBe('unsupported')
  })
})

describe('the codex binary', () => {
  /** A `codex` in bin/, another folder before it on PATH, that prints the Codex home it was handed and its PATH's first
   *  folder; PATH and HOME are a throwaway folder, so no `codex` of the developer's is found. */
  function codexOnPath(): { dir: string; bin: string } {
    const dir = temp()
    vi.stubEnv('HOME', dir)
    vi.stubEnv('CODEX_PATH', '')
    const bin = join(dir, 'bin')
    mkdirSync(join(dir, 'other'))
    mkdirSync(bin)
    writeExecutable(join(bin, 'codex'), '#!/bin/sh\necho "home: ${CODEX_HOME-none}"\necho "first: ${PATH%%:*}"\n')
    vi.stubEnv('PATH', [join(dir, 'other'), bin].join(delimiter))
    return { dir, bin }
  }

  it.skipIf(onWindows)('codexFound runs the codex the lookup finds, its folder first on PATH, CODEX_HOME naming the home', async () => {
    const { dir, bin } = codexOnPath()
    vi.stubEnv('CODEX_HOME', join(dir, 'other-home'))
    const home = join(dir, 'profile-a')
    for (const shell of [true, false]) {
      const run = await codexFound(home, shell)
      expect(await run!(['--version'], 15_000)).toEqual({ code: 0, stdout: `home: ${home}\nfirst: ${bin}\n`, stderr: '' })
      expect(run!.bin && realpathSync(run!.bin)).toBe(realpathSync(join(bin, 'codex')))
    }
  })

  it.skipIf(onWindows)('codexRunIn hands the child CODEX_HOME, and the process keeps its own', async () => {
    const { dir } = codexOnPath()
    vi.stubEnv('CODEX_HOME', join(dir, 'other-home'))
    const home = join(dir, 'profile-a')
    const run = codexRunIn(home)
    expect(await run!(['--version'], 15_000)).toMatchObject({ code: 0, stdout: expect.stringContaining(`home: ${home}\n`) })
    expect(run!.bin && realpathSync(run!.bin)).toBe(realpathSync(join(dir, 'bin', 'codex')))
    expect(process.env.CODEX_HOME).toBe(join(dir, 'other-home'))
  })

  // One that is left keeps the folder it runs in open, which on Windows cannot be renamed or deleted then: never the
  // project its caller is in. From the home folder Codex can take ~/.codex/config.toml as a project's.
  it.skipIf(onWindows)('each runs in the home it is pointed at, unless it is given a folder', async () => {
    const { dir, bin } = codexOnPath()
    const script = join(bin, 'codex')
    writeExecutable(script, '#!/bin/sh\npwd -P\n')
    const home = join(dir, 'profile-a')
    mkdirSync(home)
    const at = async (run: CodexRun | null): Promise<string> => (await run!(['--version'], 15_000)).stdout.trim()
    for (const run of [codexRunIn(home), await codexFound(home, false), codexPointed(script, home)]) expect(await at(run)).toBe(realpathSync(home))
    expect(await at(codexPointed(script, home, dir))).toBe(realpathSync(dir))
  })

  // No file is spelled `codex` there: npm's shim is `codex.cmd`, an installer's program `codex.exe`.
  it.each(['codex.cmd', 'codex.exe'])('codexInstalled finds %s on Windows, and nothing when PATH has none', (name) => {
    const dir = temp()
    for (const key of ['PATH', 'HOME', 'USERPROFILE', 'LOCALAPPDATA']) vi.stubEnv(key, dir)
    vi.stubEnv('CODEX_PATH', '')
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    expect(codexInstalled()).toBeNull()
    writeFileSync(join(dir, name), '')
    expect(codexInstalled()).toBe(join(dir, name))
  })

  it('both are null when no codex is found', async () => {
    const dir = temp()
    vi.stubEnv('PATH', dir)
    vi.stubEnv('HOME', dir)
    vi.stubEnv('CODEX_PATH', '')
    expect(await codexFound(join(dir, '.codex'), false)).toBeNull()
    expect(codexRunIn(join(dir, '.codex'))).toBeNull()
  })
})

// On Windows its fake is behind npm's shim: lib/windows/engineCommand.windows.real.spec.ts has it there.
describe.skipIf(onWindows)('a codex past its time', () => {
  const NONE = { code: null, stdout: '', stderr: '' }
  /** A call that looks like one of Codex's, in which the fake waits. */
  const WAIT = ['plugin', 'add', 'wait']
  const LIMIT_MS = 300
  /** The record of what runs, in this file's own throwaway data folder. */
  const recorded = (): unknown[] => JSON.parse(readFileSync(join(env.ADAPTER_DATA_DIR, 'engine-runs.json'), 'utf8')) as unknown[]
  const noneRecorded = () => vi.waitFor(() => expect(recorded()).toEqual([]), { timeout: 10_000 })

  /** A throwaway folder as PATH and HOME, and a fake codex on it, gone by the test's end, one that has not got as far as
   *  noting its start too. */
  function codexWaits(): { dir: string; fake: FakeEngineProgram } {
    const dir = temp()
    vi.stubEnv('PATH', dir)
    vi.stubEnv('HOME', dir)
    vi.stubEnv('CODEX_PATH', '')
    const fake = fakeEngineProgram(join(dir, 'fake-codex'))
    cleanup.push(async () => {
      fake.go()
      await noneRecorded().finally(() => fake.cleanup())
    })
    symlinkSync(fake.bin, join(dir, 'codex'))
    return { dir, fake }
  }

  it('is left: named, no signal, its own end', async () => {
    const { dir, fake } = codexWaits()
    const answer = await codexRunIn(join(dir, 'profile-a'))!(WAIT, LIMIT_MS)
    expect(answer).toEqual({
      ...NONE, timedOut: true, running: { engine: 'codex', words: 'plugin add', pid: expect.any(Number), began: expect.any(Number), left: true },
    })
    const pid = await fake.pid()
    expect(answer.running!.pid).toBe(pid)
    expect(recorded()).toMatchObject([{ engine: 'codex', words: 'plugin add', pid }])
    fake.go()
    expect(await fake.ended()).toBe('wrote it all')
    await noneRecorded()
    expect(fake.signals()).toBeNull()
  })

  it('makes a second call, with another CODEX_HOME too, busy at once', async () => {
    const { dir, fake } = codexWaits()
    const { running, timedOut } = await codexRunIn(join(dir, 'profile-a'))!(WAIT, LIMIT_MS)
    expect(timedOut).toBe(true)
    const asked = Date.now()
    for (const run of [codexRunIn(join(dir, 'profile-a'))!, codexRunIn(join(dir, 'profile-b'))!, (await codexFound(join(dir, 'profile-c'), false))!]) {
      expect(await run(['plugin', 'list'], 15_000)).toEqual({ ...NONE, busy: true, running })
      expect(await run.hold!()).toEqual({ busy: running })
      expect(realpathSync(run.bin!)).toBe(realpathSync(fake.bin))
    }
    // Not after the 15 s a call waits for a command that is in time.
    expect(Date.now() - asked).toBeLessThan(10_000)
  })

  it("keeps none of Claude Code's from running", async () => {
    const { dir } = codexWaits()
    const other = fakeEngineProgram(join(dir, 'fake-claude'))
    cleanup.push(() => other.cleanup())
    symlinkSync(other.bin, join(dir, 'claude'))
    expect(await codexRunIn(join(dir, 'profile-a'))!(WAIT, LIMIT_MS)).toMatchObject({ timedOut: true, running: { engine: 'codex' } })
    const claude = claudeRun()!
    expect(await claude.hold!()).toBeNull()
    expect(await claude(['plugin', 'list'], 15_000)).toMatchObject({ code: 3 })
  })

  it('that ignores TERM is never sent one', async () => {
    const { dir, fake } = codexWaits()
    const run = codexRunIn(join(dir, 'profile-a'))!
    const { running, timedOut } = await run(WAIT, LIMIT_MS)
    expect(timedOut).toBe(true)
    expect(await run(['--version'], LIMIT_MS, 0)).toMatchObject({ busy: true })
    expect(alive(running!.pid!)).toBe(true)
    expect(await fake.pid()).toBe(running!.pid)
    fake.go()
    expect(await fake.ended()).toBe('wrote it all')
    expect(fake.signals()).toBeNull()
  })

  // `harness device codex` and the uninstall say their own line, where the devices have only their log.
  it('is logged by the devices\' own run alone', async () => {
    const { dir, fake } = codexWaits()
    const home = join(dir, 'profile-a')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    // The record's write is answered 200 ms after it is on disk, as on a loaded Mac: a look at it can come first. The
    // ended line is logged once the write that took the command out is answered, so a run is over with none unanswered.
    let unanswered = 0
    const write = secureState.atomicWriteFileAsync
    vi.spyOn(secureState, 'atomicWriteFileAsync').mockImplementation(async (file, ...rest) => {
      if (!file.endsWith('engine-runs.json')) return await write(file, ...rest)
      unanswered++
      try {
        const done = await write(file, ...rest)
        await sleep(200)
        return done
      } finally { unanswered-- }
    })
    const leaves = async (run: CodexRun | null): Promise<number> => {
      const { running, timedOut } = await run!(WAIT, LIMIT_MS)
      expect(timedOut).toBe(true)
      fake.go()
      await vi.waitFor(() => {
        expect(recorded()).toEqual([])
        expect(unanswered).toBe(0)
      }, { timeout: 10_000 })
      rmSync(join(dir, 'fake-codex', 'go'))
      return running!.pid!
    }
    for (const run of [codexRunIn(home), codexPointed(join(dir, 'codex'), home)]) await leaves(run)
    expect(log).not.toHaveBeenCalled()
    for (const shell of [false, true]) {
      log.mockClear()
      const pid = await leaves(await codexFound(home, shell))
      expect(log.mock.calls).toEqual([
        [`[engine] codex plugin add left running after 0 s · pid ${pid}`], [`[engine] codex plugin add ended after 1 minute · pid ${pid}`],
      ])
    }
  })
})

describe.runIf(onWindows)('an npm-installed Codex on Windows', { timeout: 60_000 }, () => {
  // Answers as fakeCodex does. Each call is noted with the Codex home it was handed.
  const FAKE = String.raw`
const { appendFileSync, cpSync, realpathSync } = require('node:fs')
const { join } = require('node:path')
const note = (name, line) => appendFileSync(join(DIR, name), line + '\n')
process.on('exit', () => note('exited', process.pid))
note('started', process.pid)
const args = process.argv.slice(2)
const home = process.env.CODEX_HOME
note('calls', JSON.stringify({ args, home }))
const config = (text) => appendFileSync(join(home, 'config.toml'), text)
if (args[0] === '--version') {
  console.log('codex-cli ' + VERSION)
} else if (args.slice(0, 3).join(' ') === 'plugin marketplace add') {
  config('[marketplaces.openharness]\nsource_type = "local"\nsource = ' + JSON.stringify(realpathSync(args[3])) + '\n')
} else if (args.join(' ') === ADD) {
  cpSync(join(DIR, 'claude-marketplace', 'plugins', 'harness-device'), ROOT, { recursive: true })
  config(ON)
  console.log(JSON.stringify({ pluginId: PLUGIN, version: 'local', installedPath: ROOT }))
} else {
  process.exitCode = 2
}
`

  /** Codex in a throwaway folder as npm installs it. That folder is first on PATH, and the home: Node's own comes after
   *  it, as a real Codex can be there. */
  function npmCodex() {
    const dir = temp()
    const lines = (name: string): string[] => existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').trim().split('\n') : []
    cleanup.push(async () => {
      // Never one that noted its end: its pid may be another process's by now.
      const left = (): string[] => lines('started').filter((pid) => !lines('exited').includes(pid) && alive(Number(pid)))
      await vi.waitFor(() => expect(left()).toEqual([]), { timeout: 20_000 })
      await removeRoot(dir)
    })
    for (const key of ['HOME', 'USERPROFILE', 'LOCALAPPDATA']) vi.stubEnv(key, dir)
    vi.stubEnv('CODEX_PATH', '')
    vi.stubEnv('PATH', [dir, dirname(process.execPath), join(process.env.SystemRoot ?? '', 'System32')].join(delimiter))
    const bin = join(dir, 'codex.cmd')
    const home = join(dir, '.codex')
    const script = join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    const values = { DIR: dir, VERSION: MIN_CODEX, ADD, PLUGIN, ON, ROOT: installedRoot(home) }
    mkdirSync(home)
    mkdirSync(dirname(script), { recursive: true })
    writeFileSync(script, `const { ${Object.keys(values).join(', ')} } = ${JSON.stringify(values)}\n${FAKE}`)
    copyFileSync(join(import.meta.dirname, '..', 'lib', 'windows', 'fixtures', 'npm-codex.cmd'), bin)
    const calls = () => lines('calls').map((line) => JSON.parse(line) as { args: string[]; home: string })
    return { bin, home, folder: join(dir, 'claude-marketplace'), calls }
  }

  it('is found, run through its shim in the home it is pointed at, and the plugin set up', async () => {
    const { bin, home, folder, calls } = npmCodex()
    expect(codexInstalled()).toBe(bin)
    expect(await codexSetUp(deps(codexRunIn(home), home, folder))).toEqual({ ok: true, outcome: 'installed', trusted: true })
    expect(calls()).toEqual([['--version'], ['plugin', 'marketplace', 'add', folder], ADD.split(' ')].map((args) => ({ args, home })))
    expect(codexHomeState(home, folder)).toEqual({ marketplace: 'harness', plugin: 'on', shared: false })
    expect(pluginContentHash(installedRoot(home))).toBe(carriedCodexHash(FILES, process.platform))
  })

  it('whose codex.cmd is not the shim is step launcher, and nothing is installed', async () => {
    const { bin, home, folder, calls } = npmCodex()
    writeFileSync(bin, '@echo off\r\necho codex-cli 999.0.0\r\n')
    expect(codexInstalled()).toBe(bin)
    expect(await codexSetUp(deps(codexRunIn(home), home, folder))).toMatchObject({ ok: false, step: 'launcher' })
    expect(calls()).toEqual([])
    expect(readdirSync(home)).toEqual([])
    expect(existsSync(folder)).toBe(false)
  })
})

it('installedRoot is where Codex installs a plugin with no version from the openharness marketplace', () => {
  expect(installedRoot(join('h', '.codex'))).toBe(join('h', '.codex', 'plugins', 'cache', 'openharness', 'harness-device', 'local'))
})
