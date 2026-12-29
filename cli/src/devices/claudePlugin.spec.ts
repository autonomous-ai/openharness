/**
 * Status, enable, disable and update against a fake `claude`: a recording ClaudeRun answers each call from a table, and
 * one real script on a throwaway PATH and HOME stands in for the binary `claudeRun`, `claudeRunIn` and `claudeFound` find. The real
 * `claude` and ~/.claude are never touched.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import * as engineBin from '../lib/engineBin.js'
import type { RunningCommand } from '../lib/engineRuns.js'
import * as secureState from '../lib/secureState.js'
import {
  carriedClaudePlugin, claudeDisable, claudeEnable, claudeFound, claudeHomeDisable, claudeHomeEnable, claudeMarketplace,
  claudeMarketplaceRemove, claudePointed, claudeRun, claudeRunIn, claudeSetUp, claudeStatus, claudeRunner, claudeUpdate, failureReason,
  failureWords, type ClaudeAnswer, type ClaudeInstallDeps, type ClaudePluginFiles, type ClaudeRun, type ClaudeSeen,
} from './claudePlugin.js'
import { codexRunIn } from './codexPlugin.js'
import { writeExecutable } from '../testing/executableFixture.js'
import { fakeEngineProgram, type FakeEngineProgram } from '../testing/fakeEngineProgram.js'
import { alive } from '../testing/spawnedRuns.js'

// A copy of the module, so a test can watch whether the lookup that starts the login shell ran.
vi.mock('../lib/engineBin.js', async (original) => ({ ...await original<object>() }))
// And of this one, so a test can answer the engine-runs record's write late.
vi.mock('../lib/secureState.js', async (original) => ({ ...await original<object>() }))

// @ts-expect-error — plain ESM with no declaration file
const { readClaudePluginBundle } = await import('../../scripts/lib/claudePluginBundle.mjs') as {
  readClaudePluginBundle: () => string
}

type Answer = Partial<ClaudeAnswer> & Pick<ClaudeAnswer, 'code'>

const USER_ON = { id: 'harness-device@openharness', scope: 'user', enabled: true, version: '0.1.0' }
const USER_OFF = { ...USER_ON, enabled: false }
const MARKETPLACE = [{ name: 'openharness', source: 'github', repo: 'autonomous-ai/openharness' }]
const UNLISTED = 'Claude Code did not list its plugins.'
/** The add of the marketplace folder, by its absolute path, as Claude Code takes a local one on every OS. */
const add = (folder: string): string => `plugin marketplace add ${folder}`
const INSTALL = 'plugin install harness-device@openharness --scope user'
/** What cli.js carries, cut to the marketplace's own file and the one executable. */
const FILES: ClaudePluginFiles = {
  files: { '.claude-plugin/marketplace.json': '{"name":"openharness"}\n', 'plugins/harness-device/hooks/asked': '#!/bin/sh\n' },
  executable: ['plugins/harness-device/hooks/asked'],
}

/** A `claude` that answers by its arguments and records each call with the times it was given. */
function fakeClaude(answers: Record<string, Answer>, version = '2.1.287 (Claude Code)') {
  const calls: Array<{ args: string; timeoutMs: number; waitMs?: number }> = []
  const table: Record<string, Answer> = {
    '--version': { code: 0, stdout: `${version}\n` },
    'plugin list --json': { code: 0, stdout: '[]' },
    'plugin marketplace list --json': { code: 0, stdout: '[]' },
    ...answers,
  }
  const run: ClaudeRun = async (args, timeoutMs, waitMs) => {
    calls.push({ args: args.join(' '), timeoutMs, waitMs })
    return { stdout: '', stderr: '', ...(table[args.join(' ')] ?? { code: 0 }) }
  }
  /** The calls that change something: the reads are not what a test of enable or disable is about. */
  const writes = () => calls.map((call) => call.args).filter((args) => !/^(--version|plugin (marketplace )?list --json)$/.test(args))
  return { run, calls, writes }
}

const list = (...entries: unknown[]): Answer => ({ code: 0, stdout: JSON.stringify(entries) })

/** A command of Claude Code that has run for three minutes. */
const working = (words: string, left = true): RunningCommand => ({ engine: 'claude', words, pid: 4242, began: Date.now() - 185_000, left })

/** A call that is not over, or was not recorded and so not started, each with the failure made of it, its step apart. */
const NOT_OVER: Array<{ answer(): Answer; failed: Record<string, unknown> }> = [
  {
    answer: () => ({ code: null, timedOut: true, running: working('plugin install') }),
    failed: {
      ok: false, error: 'Claude Code has been working (plugin install) for 3 minutes. Try again in a minute.',
      reason: 'still running', whole: true, left: true,
    },
  },
  {
    answer: () => ({ code: null, busy: true, running: working('plugin marketplace add', false) }),
    failed: {
      ok: false, error: 'Claude Code has been working (plugin marketplace add) for 3 minutes. Try again in a minute.',
      reason: 'busy', whole: true,
    },
  },
  {
    answer: () => ({ code: null, unrecorded: 'ENOSPC' }),
    failed: {
      ok: false, error: 'Harness could not write its data folder (ENOSPC), so it did not run Claude Code.',
      reason: 'record ENOSPC', whole: true,
    },
  },
]

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const step of cleanup.splice(0).reverse()) await step()
  // Time for a failed case's fake to be waited for, and then ended.
}, 30_000)

/** `<throwaway>/claude-marketplace`, not there yet. */
function marketplaceFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-data-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'claude-marketplace')
}

/** What an install or an update is handed: [run], and the marketplace to write into a throwaway folder. */
function installing(run: ClaudeRun | null, platform: NodeJS.Platform = 'darwin', folder = marketplaceFolder()): ClaudeInstallDeps {
  return { run, platform, folder, files: FILES }
}

/** [folder]'s parent made read-only until the test ends: the folder cannot be written there. */
function readOnlyParent(folder: string): void {
  chmodSync(dirname(folder), 0o500)
  cleanup.push(() => chmodSync(dirname(folder), 0o700))
}

/** Claude Code's settings in a throwaway folder: [text], or none. */
function settingsFile(text?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-claude-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'settings.json')
  if (text !== undefined) writeFileSync(file, text)
  return file
}
/** The plugin's entry [value] in them. */
const settingsWith = (value: unknown): string => settingsFile(JSON.stringify({ enabledPlugins: { 'harness-device@openharness': value } }))

/** What a status reads besides Claude Code: no command of it runs, and its settings have the plugin on. */
function seeing(of: Partial<ClaudeSeen> = {}): ClaudeSeen {
  return { running: [], settings: settingsWith(true), err: (line) => { throw new Error(`nothing is said: ${line}`) }, ...of }
}

describe('claudeStatus', () => {
  it('status with no claude', async () => {
    expect(await claudeStatus({ run: null, platform: 'darwin' }, seeing({ settings: settingsFile() })))
      .toEqual({ supported: false, installed: false, enabled: false, claudeVersion: null })
  })

  // Its version is all that is asked, and all there is to tell.
  it('with nothing seen it tells the version alone', async () => {
    const claude = fakeClaude({})
    expect(await claudeStatus({ run: claude.run, platform: 'darwin' }))
      .toStrictEqual({ supported: true, installed: null, enabled: null, claudeVersion: '2.1.287' })
    expect(claude.calls).toEqual([{ args: '--version', timeoutMs: 15_000, waitMs: 0 }])
  })

  it('2.1.286 is not supported, 2.1.287 and 2.10.0 are', async () => {
    const supported = async (version: string) =>
      (await claudeStatus({ run: fakeClaude({}, version).run, platform: 'darwin' })).supported
    expect(await supported('2.1.286 (Claude Code)')).toBe(false)
    expect(await supported('2.1.287 (Claude Code)')).toBe(true)
    expect(await supported('2.10.0 (Claude Code)')).toBe(true)
    expect(await claudeStatus({ run: fakeClaude({}, '2.10.0 (Claude Code)').run, platform: 'linux' }))
      .toMatchObject({ supported: true, claudeVersion: '2.10.0' })
  })

  it('an unreadable version is null and not supported', async () => {
    expect(await claudeStatus({ run: fakeClaude({}, 'Claude Code').run, platform: 'darwin' }))
      .toMatchObject({ supported: false, claudeVersion: null })
  })

  it('Windows takes the plugin from 2.1.287, as a Mac does', async () => {
    const supported = async (version: string) =>
      (await claudeStatus({ run: fakeClaude({}, version).run, platform: 'win32' })).supported
    expect(await supported('2.1.286 (Claude Code)')).toBe(false)
    expect(await supported('2.1.287 (Claude Code)')).toBe(true)
  })

  // Installed: the settings have the plugin's entry. What cannot be read says neither.
  const ENTRIES: Array<[settings: () => string, state: object]> = [
    [() => settingsWith(true), { installed: true, enabled: true }],
    [() => settingsWith(false), { installed: true, enabled: false }],
    [() => settingsFile('{"enabledPlugins":{"harness@openharness":true}}'), { installed: false, enabled: false }],
    [() => settingsFile(), { installed: false, enabled: false }],
    [() => settingsFile('{'), { installed: null, enabled: null }],
  ]

  // A list can renew the login, and the Harness Device app may end what `harness logs export` started.
  it('installed and on are the settings\' word: Claude Code is asked its version alone, its turn not waited for', async () => {
    for (const [settings, state] of ENTRIES) {
      const claude = fakeClaude({})
      expect(await claudeStatus({ run: claude.run, platform: 'darwin' }, seeing({ settings: settings() })))
        .toStrictEqual({ supported: true, ...state, claudeVersion: '2.1.287' })
      expect(claude.calls).toEqual([{ args: '--version', timeoutMs: 15_000, waitMs: 0 }])
    }
  })

  // The record says what runs (lib/engineRuns.ts).
  it('beside a command of it that runs Claude Code is not asked: its version, and whether it is supported, are not known', async () => {
    for (const [settings, state] of ENTRIES) {
      const claude = fakeClaude({})
      const running = [working('plugin install'), { ...working('plugin list'), pid: null }]
      expect(await claudeStatus({ run: claude.run, platform: 'darwin' }, seeing({ running, settings: settings() }))).toStrictEqual({
        supported: null, ...state, claudeVersion: null,
        running: [{ command: 'plugin install', pid: 4242, minutes: 3 }, { command: 'plugin list', pid: null, minutes: 3 }],
      })
      expect(claude.calls).toEqual([])
    }
  })

  it('with a record that cannot be read it is not asked either, and no command is listed', async () => {
    const claude = fakeClaude({})
    expect(await claudeStatus({ run: claude.run, platform: 'darwin' }, seeing({ running: null })))
      .toStrictEqual({ supported: null, installed: true, enabled: true, claudeVersion: null })
    expect(claude.calls).toEqual([])
  })

  it('a version left, busy or unrecorded is not known: the command left or busy is in running, and what was not recorded is said', async () => {
    for (const { answer, failed } of NOT_OVER) {
      const words = answer().running?.words
      for (const [settings, state] of ENTRIES) {
        const claude = fakeClaude({ '--version': answer() })
        const said: string[] = []
        const status = await claudeStatus({ run: claude.run, platform: 'darwin' }, seeing({ settings: settings(), err: (line) => { said.push(line) } }))
        expect(status).toStrictEqual({
          supported: null, ...state, claudeVersion: null, ...(words && { running: [{ command: words, pid: 4242, minutes: 3 }] }),
        })
        expect(said).toEqual(words ? [] : [failed.error])
        expect(claude.calls.map((call) => call.args)).toEqual(['--version'])
      }
    }
  })
})

/** Whether [folder] holds FILES, `hooks/asked` 0700 off Windows, where modes are Windows' own. */
function holdsFiles(folder: string): void {
  for (const [key, text] of Object.entries(FILES.files)) expect(readFileSync(join(folder, key), 'utf8')).toBe(text)
  if (process.platform !== 'win32') expect(statSync(join(folder, 'plugins/harness-device/hooks/asked')).mode & 0o777).toBe(0o700)
}

describe('claudeEnable', () => {
  // No git and no GitHub: Claude Code reads a local marketplace in place. A path relative to where the call runs could
  // be kept as it was given, so it is the folder's absolute path, on Windows too (`C:\...`).
  it('the first install writes the folder and adds it by its absolute path', async () => {
    for (const [act, done] of [[claudeEnable, { ok: true }], [claudeSetUp, { ok: true, outcome: 'installed' }]] as const) {
      const claude = fakeClaude({})
      const deps = installing(claude.run)
      expect(await act(deps)).toEqual(done)
      expect(claude.writes()).toEqual([add(deps.folder), INSTALL])
      expect(claude.calls.some((call) => /autonomous-ai\/openharness|--sparse/.test(call.args))).toBe(false)
      holdsFiles(deps.folder)
    }
  })

  // A marketplace from GitHub is the person's: removing it would uninstall every plugin from it, their own harness too.
  it('with openharness there, from GitHub or from the folder, nothing is added and nothing removed', async () => {
    for (const marketplace of [MARKETPLACE[0], { name: 'openharness', source: 'directory', path: '/data/claude-marketplace' }]) {
      const folder = marketplaceFolder()
      const claude = fakeClaude({ 'plugin marketplace list --json': list(marketplace) })
      let written = false
      const run: ClaudeRun = async (args, timeoutMs) => {
        if (args.join(' ') === INSTALL) written = existsSync(join(folder, '.claude-plugin/marketplace.json'))
        return claude.run(args, timeoutMs)
      }
      expect(await claudeEnable(installing(run, 'darwin', folder))).toEqual({ ok: true })
      expect(claude.writes()).toEqual([INSTALL])
      expect(claude.calls.some((call) => call.args.startsWith('plugin marketplace remove'))).toBe(false)
      expect(written).toBe(true)
    }
  })

  it('a folder that cannot be written stops the install, with its code', async () => {
    const claude = fakeClaude({})
    const deps = installing(claude.run)
    readOnlyParent(deps.folder)
    expect(await claudeEnable(deps))
      .toEqual({ ok: false, step: 'folder', reason: 'EACCES', error: "Harness could not write Claude Code's plugin folder." })
    expect(claude.writes()).toEqual([])
  })

  it('a failed add gives its first line and why, in a fixed word', async () => {
    const folder = marketplaceFolder()
    const claude = fakeClaude({ [add(folder)]: { code: 1, stderr: "\nMarketplace 'openharness' is already added from a different source\n  at add\n" } })
    expect(await claudeEnable(installing(claude.run, 'darwin', folder))).toEqual({
      ok: false, step: 'marketplace', reason: 'exists', error: "Marketplace 'openharness' is already added from a different source",
    })
  })

  it('enable with the marketplace there only installs', async () => {
    const claude = fakeClaude({ 'plugin marketplace list --json': list(...MARKETPLACE) })
    expect(await claudeEnable(installing(claude.run, 'linux'))).toEqual({ ok: true })
    expect(claude.writes()).toEqual(['plugin install harness-device@openharness --scope user'])
  })

  // A clone made before harness-device was in the marketplace does not list it, and the install says it is not found.
  it('enable with a stale marketplace clone updates it once and installs again', async () => {
    const install = 'plugin install harness-device@openharness --scope user'
    const notFound = { code: 1, stderr: 'Plugin "harness-device" not found in marketplace "openharness"\n' }
    const claude = fakeClaude({ 'plugin marketplace list --json': list(...MARKETPLACE), [install]: notFound })
    let updated = false
    const run: ClaudeRun = async (args, timeoutMs) => {
      const answer = await claude.run(args, timeoutMs)
      if (args.join(' ') === 'plugin marketplace update openharness') updated = true
      return args.join(' ') === install && updated ? { code: 0, stdout: '', stderr: '' } : answer
    }
    expect(await claudeEnable(installing(run, 'darwin'))).toEqual({ ok: true })
    expect(claude.writes()).toEqual([install, 'plugin marketplace update openharness', install])
    // It pulls from GitHub, as the add and the install fetch: the time a fetch gets.
    expect(claude.calls.find((call) => call.args === 'plugin marketplace update openharness')?.timeoutMs).toBe(60_000)
  })

  it('an install that fails after the update gives its line, and a failed update gives its own', async () => {
    const install = 'plugin install harness-device@openharness --scope user'
    const stale = fakeClaude({
      'plugin marketplace list --json': list(...MARKETPLACE),
      [install]: { code: 1, stderr: 'Error: not found\n' },
    })
    expect(await claudeEnable(installing(stale.run, 'darwin')))
      .toEqual({ ok: false, error: 'Error: not found', step: 'install', reason: 'exit 1' })
    expect(stale.writes()).toEqual([install, 'plugin marketplace update openharness', install])

    const offline = fakeClaude({
      'plugin marketplace list --json': list(...MARKETPLACE),
      [install]: { code: 1, stderr: 'Error: not found\n' },
      'plugin marketplace update openharness': { code: 1, stderr: 'Error: no network\n' },
    })
    expect(await claudeEnable(installing(offline.run, 'darwin')))
      .toEqual({ ok: false, error: 'Error: no network', step: 'marketplace', reason: 'exit 1' })
    expect(offline.writes()).toEqual([install, 'plugin marketplace update openharness'])
  })

  it('an install that fails just after the marketplace add is not tried again: the marketplace is new', async () => {
    const claude = fakeClaude({ [INSTALL]: { code: 1, stderr: 'Error: no network\n' } })
    const deps = installing(claude.run, 'darwin')
    expect(await claudeEnable(deps))
      .toEqual({ ok: false, error: 'Error: no network', step: 'install', reason: 'exit 1' })
    expect(claude.writes()).toEqual([add(deps.folder), INSTALL])
  })

  it('enable when installed but off runs plugin enable', async () => {
    const claude = fakeClaude({ 'plugin list --json': list(USER_OFF) })
    expect(await claudeEnable(installing(claude.run, 'darwin'))).toEqual({ ok: true })
    expect(claude.writes()).toEqual(['plugin enable harness-device@openharness --scope user'])
  })

  it('enable twice runs nothing the second time', async () => {
    let installed = false
    const claude = fakeClaude({})
    const run: ClaudeRun = async (args, timeoutMs) => {
      const answer = await claude.run(args, timeoutMs)
      if (args.join(' ') === 'plugin install harness-device@openharness --scope user') installed = true
      if (args.join(' ') === 'plugin list --json' && installed) return { ...answer, stdout: JSON.stringify([USER_ON]) }
      return answer
    }
    expect(await claudeEnable(installing(run, 'darwin'))).toEqual({ ok: true })
    const first = claude.writes().length
    expect(await claudeEnable(installing(run, 'darwin'))).toEqual({ ok: true })
    expect(claude.writes().length).toBe(first)
  })

  it('enable when unsupported runs nothing and gives the sentence', async () => {
    const sentence = { ok: false, error: 'Claude Code 2.1.287 or later is needed.', step: 'unsupported' }
    const old = fakeClaude({}, '2.1.286 (Claude Code)')
    expect(await claudeEnable(installing(old.run, 'darwin'))).toEqual(sentence)
    expect(old.writes()).toEqual([])
    expect(await claudeEnable(installing(null, 'darwin'))).toEqual(sentence)
  })

  // A Claude Code the devices find on their own, every hour at most: an old one is asked one thing, not three.
  it('enable with an old Claude Code asks its version and nothing else', async () => {
    const claude = fakeClaude({}, '2.1.286 (Claude Code)')
    expect(await claudeEnable(installing(claude.run, 'darwin')))
      .toEqual({ ok: false, error: 'Claude Code 2.1.287 or later is needed.', step: 'unsupported' })
    expect(claude.calls.map((call) => call.args)).toEqual(['--version'])
  })
})

describe('claudeSetUp', () => {
  // `harness device claude enable` turns an entry that is off back on; the devices' own setup leaves it the person's.
  it('a plugin already on is current, and one turned off is absent, and nothing is run for either', async () => {
    for (const [entry, outcome] of [[USER_ON, 'current'], [USER_OFF, 'absent']] as const) {
      const claude = fakeClaude({ 'plugin list --json': list(entry) })
      expect(await claudeSetUp(installing(claude.run, 'darwin'))).toEqual({ ok: true, outcome })
      expect(claude.writes()).toEqual([])
    }
  })

  it('with an old Claude Code it asks its version and nothing else', async () => {
    const claude = fakeClaude({}, '2.1.286 (Claude Code)')
    expect(await claudeSetUp(installing(claude.run, 'darwin')))
      .toEqual({ ok: false, error: 'Claude Code 2.1.287 or later is needed.', step: 'unsupported' })
    expect(claude.calls.map((call) => call.args)).toEqual(['--version'])
  })
})

// The engine waits for a Stop hook at every turn end, and on Windows its PowerShell and Node start added 0.7-1.5 s to
// each (the needs-you-right design, Part 5): there the folder's two hooks files, Claude Code's and Codex's, hold none.
describe("the device plugin's Stop hook in the folder", () => {
  const BUILT = JSON.parse(readClaudePluginBundle()) as ClaudePluginFiles
  const HOOKS_FILES = ['plugins/harness-device/hooks/hooks.json', 'plugins/harness-device/hooks/codex.json']
  const parsed = (text: string) => JSON.parse(text) as { hooks: Record<string, unknown> }

  it('is left out of both hooks files on Windows, and every other file is written as carried', async () => {
    const deps = { ...installing(fakeClaude({}).run, 'win32'), files: BUILT }
    expect(await claudeSetUp(deps)).toEqual({ ok: true, outcome: 'installed' })
    for (const [key, text] of Object.entries(BUILT.files)) {
      const written = readFileSync(join(deps.folder, key), 'utf8')
      if (!HOOKS_FILES.includes(key)) {
        expect(written, key).toBe(text)
        continue
      }
      const { Stop, ...rest } = parsed(text).hooks
      expect(Stop, key).toBeDefined()
      expect(parsed(written), key).toEqual({ ...parsed(text), hooks: rest })
      // A quota stop's report (#5343): StopFailure runs only on an API error, so Windows keeps it.
      if (key !== 'plugins/harness-device/hooks/hooks.json') continue
      expect(parsed(written).hooks.StopFailure, key).toBeDefined()
      expect(parsed(written).hooks.StopFailure, key).toEqual(parsed(text).hooks.StopFailure)
    }
  })

  it('is written as carried on macOS and Linux', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const deps = { ...installing(fakeClaude({}).run, platform), files: BUILT }
      expect(await claudeSetUp(deps)).toEqual({ ok: true, outcome: 'installed' })
      for (const [key, text] of Object.entries(BUILT.files)) expect(readFileSync(join(deps.folder, key), 'utf8'), `${platform} ${key}`).toBe(text)
    }
  })
})

// `harness uninstall` takes Harness's data, the folder with it, and leaves the plugin listed; a hand can remove it too.
// Claude Code reads the plugin from the folder in place, so a listed plugin with none does nothing.
describe('a plugin listed while its folder is gone', () => {
  const enable = 'plugin enable harness-device@openharness --scope user'

  it('setup and enable write the folder again', async () => {
    for (const [entry, act, done, writes] of [
      [USER_ON, claudeSetUp, { ok: true, outcome: 'current' }, []],
      [USER_ON, claudeEnable, { ok: true }, []],
      [USER_OFF, claudeEnable, { ok: true }, [enable]],
    ] as const) {
      const claude = fakeClaude({ 'plugin list --json': list(entry) })
      const deps = installing(claude.run)
      expect(await act(deps)).toEqual(done)
      expect(claude.writes()).toEqual(writes)
      holdsFiles(deps.folder)
    }
  })

  // The setup fails with the folder's code and runs nothing, as the update does: Claude Code would read nothing. The
  // enable turns the plugin on, then fails with the folder's.
  it('a folder that cannot be written fails the setup, and the enable once it ran', async () => {
    const unwritten = { ok: false, step: 'folder', reason: 'EACCES', error: "Harness could not write Claude Code's plugin folder." }
    for (const [entry, act, done, writes] of [
      [USER_ON, claudeSetUp, unwritten, []],
      [USER_OFF, claudeSetUp, unwritten, []],
      [USER_ON, claudeEnable, unwritten, []],
      [USER_OFF, claudeEnable, unwritten, [enable]],
    ] as const) {
      const claude = fakeClaude({ 'plugin list --json': list(entry) })
      const deps = installing(claude.run)
      readOnlyParent(deps.folder)
      expect(await act(deps)).toEqual(done)
      expect(claude.writes()).toEqual(writes)
    }
  })
})

describe('claudeDisable', () => {
  it('disable uninstalls and leaves the marketplace', async () => {
    const claude = fakeClaude({ 'plugin list --json': list(USER_OFF) })
    expect(await claudeDisable({ run: claude.run, platform: 'darwin' })).toEqual({ ok: true })
    expect(claude.writes()).toEqual(['plugin uninstall harness-device@openharness --scope user'])
  })

  it('disable when not installed runs nothing', async () => {
    const claude = fakeClaude({ 'plugin list --json': list({ ...USER_ON, scope: 'project' }) })
    expect(await claudeDisable({ run: claude.run, platform: 'darwin' })).toEqual({ ok: true })
    expect(claude.writes()).toEqual([])
    expect(await claudeDisable({ run: null, platform: 'darwin' })).toEqual({ ok: true })
  })
})

// Uninstall takes Harness's own marketplace entry out, and leaves the person's, and one another plugin still comes from.
describe("Claude Code's marketplace entry", () => {
  const REMOVE = 'plugin marketplace remove openharness'
  const MARKETPLACES = 'plugin marketplace list --json'
  const PLUGINS = 'plugin list --json'
  const OTHER = { name: 'claude-plugins-official', source: 'github', repo: 'anthropics/claude-plugins-official' }

  /** Harness's folder, there as Claude Code reads it, and the entry Claude Code lists for it. */
  function harness(): { folder: string; entry: Record<string, unknown> } {
    const folder = marketplaceFolder()
    mkdirSync(folder)
    return { folder, entry: { name: 'openharness', source: 'directory', path: folder } }
  }

  it("Harness's own with no other plugin of it is removed, each call bound to 15 s", async () => {
    const { folder, entry } = harness()
    for (const plugins of [list(), list(USER_ON), list({ ...USER_ON, id: 'harness@other' })]) {
      const claude = fakeClaude({ [MARKETPLACES]: list(OTHER, entry), [PLUGINS]: plugins })
      expect(await claudeMarketplace({ run: claude.run, platform: 'darwin' }, folder)).toEqual({ ok: true, owner: 'harness' })
      expect(claude.writes()).toEqual([])
      expect(await claudeMarketplaceRemove({ run: claude.run, platform: 'darwin' }, folder)).toEqual({ ok: true, removed: true })
      expect(claude.writes()).toEqual([REMOVE])
      expect(claude.calls.map((call) => call.timeoutMs)).toEqual([15_000, 15_000, 15_000, 15_000])
    }
  })

  it('the folder is compared by its real path, on both sides', async () => {
    const { folder, entry } = harness()
    const link = `${folder}-link`
    symlinkSync(folder, link, 'junction')
    for (const [given, listed] of [[link, folder], [folder, link]]) {
      const claude = fakeClaude({ [MARKETPLACES]: list({ ...entry, path: listed }) })
      expect(await claudeMarketplaceRemove({ run: claude.run, platform: 'darwin' }, given)).toEqual({ ok: true, removed: true })
      expect(claude.writes()).toEqual([REMOVE])
    }
  })

  it("Harness's own whose folder is gone is still Harness's", async () => {
    const { folder, entry } = harness()
    rmSync(folder, { recursive: true })
    const claude = fakeClaude({ [MARKETPLACES]: list(entry) })
    expect(await claudeMarketplaceRemove({ run: claude.run, platform: 'darwin' }, folder)).toEqual({ ok: true, removed: true })
  })

  it("the person's own is kept, whatever its source", async () => {
    const { folder, entry } = harness()
    const other = `${folder}-other`
    mkdirSync(other)
    for (const own of [MARKETPLACE[0], { ...entry, path: other }, { ...entry, path: undefined }, { ...entry, source: 'file' }]) {
      const claude = fakeClaude({ [MARKETPLACES]: list(own) })
      expect(await claudeMarketplace({ run: claude.run, platform: 'darwin' }, folder)).toEqual({ ok: true, owner: 'own' })
      expect(await claudeMarketplaceRemove({ run: claude.run, platform: 'darwin' }, folder)).toEqual({ ok: true, removed: false })
      expect(claude.writes()).toEqual([])
    }
  })

  it('no entry, or no claude, is none, and nothing is removed', async () => {
    const { folder } = harness()
    const claude = fakeClaude({ [MARKETPLACES]: list(OTHER) })
    for (const run of [claude.run, null]) {
      expect(await claudeMarketplace({ run, platform: 'darwin' }, folder)).toEqual({ ok: true, owner: 'none' })
      expect(await claudeMarketplaceRemove({ run, platform: 'darwin' }, folder)).toEqual({ ok: true, removed: false })
    }
    expect(claude.writes()).toEqual([])
  })

  // A remove uninstalls every plugin the marketplace gave: the harness plugin, and a project's own entry of this one.
  it('one that another plugin of it is listed from is kept, in any scope, on or off', async () => {
    const { folder, entry } = harness()
    for (const plugin of [
      { id: 'harness@openharness', scope: 'user', enabled: true }, { id: 'harness@openharness', scope: 'user', enabled: false },
      { id: 'harness@openharness', scope: 'project', enabled: true }, { id: 'harness@openharness', scope: 'local', enabled: true },
      { ...USER_ON, scope: 'project' },
    ]) {
      const claude = fakeClaude({ [MARKETPLACES]: list(entry), [PLUGINS]: list(plugin) })
      expect(await claudeMarketplaceRemove({ run: claude.run, platform: 'darwin' }, folder)).toEqual({ ok: true, removed: false, shared: true })
      expect(claude.writes()).toEqual([])
    }
  })

  it('a list that cannot be read is a failure, never none, and nothing is removed', async () => {
    const { folder, entry } = harness()
    const unreadable: Array<[Answer, string, string]> = [
      [{ code: 1, stderr: 'Error: settings locked\n' }, 'Error: settings locked', 'exit 1'],
      [{ code: null, timedOut: true }, UNLISTED, 'timeout'],
      [{ code: 0, stdout: 'Loading marketplaces…\n[' }, UNLISTED, 'not json'],
      [{ code: 0, stdout: '{}' }, UNLISTED, 'not json'],
    ]
    for (const [answer, error, reason] of unreadable) {
      const failed = { ok: false, error, step: 'list', reason }
      const marketplaces = fakeClaude({ [MARKETPLACES]: answer })
      expect(await claudeMarketplace({ run: marketplaces.run, platform: 'darwin' }, folder)).toEqual(failed)
      expect(await claudeMarketplaceRemove({ run: marketplaces.run, platform: 'darwin' }, folder)).toEqual(failed)
      expect(marketplaces.writes()).toEqual([])

      const plugins = fakeClaude({ [MARKETPLACES]: list(entry), [PLUGINS]: answer })
      expect(await claudeMarketplaceRemove({ run: plugins.run, platform: 'darwin' }, folder)).toEqual(failed)
      expect(plugins.writes()).toEqual([])
    }
  })

  it('a remove that fails is step marketplace, with its first line', async () => {
    const { folder, entry } = harness()
    const refused = fakeClaude({ [MARKETPLACES]: list(entry), [REMOVE]: { code: 1, stderr: '\nError: settings locked\n  at remove\n' } })
    expect(await claudeMarketplaceRemove({ run: refused.run, platform: 'darwin' }, folder))
      .toEqual({ ok: false, error: 'Error: settings locked', step: 'marketplace', reason: 'exit 1' })
    const hung = fakeClaude({ [MARKETPLACES]: list(entry), [REMOVE]: { code: null, timedOut: true } })
    expect(await claudeMarketplaceRemove({ run: hung.run, platform: 'darwin' }, folder))
      .toEqual({ ok: false, error: 'Claude Code did not answer.', step: 'marketplace', reason: 'timeout' })
  })

  it('on Windows the desktop app is asked its --version alone, and Claude Code as on a Mac', async () => {
    const { folder, entry } = harness()
    const app = fakeClaude({ [MARKETPLACES]: list(entry) }, 'Claude 1.4.0')
    expect(await claudeMarketplace({ run: app.run, platform: 'win32' }, folder)).toEqual({ ok: true, owner: 'none' })
    expect(await claudeMarketplaceRemove({ run: app.run, platform: 'win32' }, folder)).toEqual({ ok: true, removed: false })
    expect(app.calls.map((call) => call.args)).toEqual(['--version', '--version'])

    const silent = fakeClaude({ '--version': { code: null, timedOut: true }, [MARKETPLACES]: list(entry) })
    const unanswered = { ok: false, error: 'Claude Code did not answer.', step: 'list', reason: 'timeout' }
    expect(await claudeMarketplace({ run: silent.run, platform: 'win32' }, folder)).toEqual(unanswered)
    expect(await claudeMarketplaceRemove({ run: silent.run, platform: 'win32' }, folder)).toEqual(unanswered)
    expect(silent.calls.map((call) => call.args)).toEqual(['--version', '--version'])

    const claude = fakeClaude({ [MARKETPLACES]: list(entry) })
    expect(await claudeMarketplaceRemove({ run: claude.run, platform: 'win32' }, folder)).toEqual({ ok: true, removed: true })
    expect(claude.calls.map((call) => call.args)).toEqual(['--version', MARKETPLACES, PLUGINS, REMOVE])
  })
})

// An Orca account's home shares `plugins/` with the default home: only its own settings are ever changed there.
describe('claudeHomeEnable', () => {
  const enable = 'plugin enable harness-device@openharness --scope user'

  it('turns the plugin on in that home with enable alone', async () => {
    const claude = fakeClaude({ 'plugin list --json': list(USER_OFF) })
    expect(await claudeHomeEnable({ run: claude.run, platform: 'darwin' })).toEqual({ ok: true })
    expect(claude.calls.map((call) => call.args)).toEqual(['--version', 'plugin list --json', enable])
    expect(claude.calls.find((call) => call.args === enable)?.timeoutMs).toBe(15_000)
  })

  it('one already on runs nothing more', async () => {
    const claude = fakeClaude({ 'plugin list --json': list(USER_ON) })
    expect(await claudeHomeEnable({ run: claude.run, platform: 'linux' })).toEqual({ ok: true })
    expect(claude.calls.map((call) => call.args)).toEqual(['--version', 'plugin list --json'])
  })

  it('not listed there, it still runs enable, and a failure is the first line Claude Code wrote, step enable', async () => {
    const unlisted = fakeClaude({ 'plugin list --json': list({ ...USER_ON, scope: 'project' }) })
    expect(await claudeHomeEnable({ run: unlisted.run, platform: 'darwin' })).toEqual({ ok: true })
    expect(unlisted.writes()).toEqual([enable])

    const failing = fakeClaude({ [enable]: { code: 1, stderr: '\nError: plugin not found\n  at enable\n' } })
    expect(await claudeHomeEnable({ run: failing.run, platform: 'darwin' }))
      .toEqual({ ok: false, error: 'Error: plugin not found', step: 'enable', reason: 'exit 1' })
    expect(failing.writes()).toEqual([enable])
  })

  it('a list that cannot be read is step list', async () => {
    const claude = fakeClaude({ 'plugin list --json': { code: 1, stderr: 'Error: settings locked\n' } })
    expect(await claudeHomeEnable({ run: claude.run, platform: 'darwin' }))
      .toEqual({ ok: false, error: 'Error: settings locked', step: 'list', reason: 'exit 1' })
    expect(claude.writes()).toEqual([])
  })

  it('an old Claude Code is unsupported and asked nothing more', async () => {
    const unsupported = { ok: false, error: 'Claude Code 2.1.287 or later is needed.', step: 'unsupported' }
    const old = fakeClaude({}, '2.1.286 (Claude Code)')
    expect(await claudeHomeEnable({ run: old.run, platform: 'darwin' })).toEqual(unsupported)
    expect(old.calls.map((call) => call.args)).toEqual(['--version'])
    expect(await claudeHomeEnable({ run: null, platform: 'darwin' })).toEqual(unsupported)
  })
})

describe('claudeHomeDisable', () => {
  const disable = 'plugin disable harness-device@openharness --scope user'

  it('turns the plugin off and never uninstalls it', async () => {
    const claude = fakeClaude({ 'plugin list --json': list(USER_ON) })
    expect(await claudeHomeDisable({ run: claude.run, platform: 'darwin' })).toEqual({ ok: true })
    expect(claude.writes()).toEqual([disable])
    expect(claude.calls.find((call) => call.args === disable)?.timeoutMs).toBe(15_000)
  })

  it('an entry not listed or already off runs nothing', async () => {
    for (const plugins of [list(), list(USER_OFF), list({ ...USER_ON, scope: 'project' })]) {
      const claude = fakeClaude({ 'plugin list --json': plugins })
      expect(await claudeHomeDisable({ run: claude.run, platform: 'darwin' })).toEqual({ ok: true })
      expect(claude.writes()).toEqual([])
    }
  })

  it('a failure is the first line Claude Code wrote, step disable', async () => {
    const claude = fakeClaude({ 'plugin list --json': list(USER_ON), [disable]: { code: 1, stderr: 'Error: settings locked\n' } })
    expect(await claudeHomeDisable({ run: claude.run, platform: 'darwin' }))
      .toEqual({ ok: false, error: 'Error: settings locked', step: 'disable', reason: 'exit 1' })
  })

  it('a list that cannot be read is step list and runs nothing', async () => {
    const claude = fakeClaude({ 'plugin list --json': { code: null } })
    expect(await claudeHomeDisable({ run: claude.run, platform: 'darwin' })).toEqual({ ok: false, error: UNLISTED, step: 'list', reason: 'no answer' })
    expect(claude.writes()).toEqual([])
  })

  it('no claude is ok and runs nothing', async () => {
    expect(await claudeHomeDisable({ run: null, platform: 'darwin' })).toEqual({ ok: true })
  })
})

describe('claudeUpdate', () => {
  const update = 'plugin update harness-device@openharness --scope user'

  /** `plugin list --json` gives the plugin at [before] until `plugin update` has run, and at [after] from then on. */
  function updating(before: string, after: string, answers: Record<string, Answer> = {}) {
    const claude = fakeClaude({ 'plugin list --json': list({ ...USER_ON, version: before }), ...answers })
    let updated = false
    const run: ClaudeRun = async (args, timeoutMs) => {
      const answer = await claude.run(args, timeoutMs)
      if (args.join(' ') === update && answer.code === 0) updated = true
      if (args.join(' ') !== 'plugin list --json' || !updated) return answer
      return { code: 0, stdout: JSON.stringify([{ ...USER_ON, version: after }]), stderr: '' }
    }
    return { ...claude, run }
  }

  it('update pulls the marketplace, then the plugin, and is updated when its version changed', async () => {
    const claude = updating('16a92abfab3f', '9f2c1d0e7a4b')
    const result = await claudeUpdate(installing(claude.run, 'darwin'))
    expect(claude.writes()).toEqual(['plugin marketplace update openharness', update])
    expect(result).toEqual({ ok: true, outcome: 'updated' })
    // Both pull from GitHub: the time a fetch gets.
    expect(claude.calls.filter((call) => claude.writes().includes(call.args)).map((call) => call.timeoutMs)).toEqual([60_000, 60_000])
  })

  it('update with the same version after is current', async () => {
    const claude = updating('16a92abfab3f', '16a92abfab3f')
    expect(await claudeUpdate(installing(claude.run, 'linux'))).toEqual({ ok: true, outcome: 'current' })
    expect(claude.writes()).toEqual(['plugin marketplace update openharness', update])
  })

  it('update of a plugin the person uninstalled or disabled runs nothing: absent', async () => {
    for (const plugins of [list(), list(USER_OFF), list({ ...USER_ON, scope: 'project' })]) {
      const claude = fakeClaude({ 'plugin list --json': plugins })
      expect(await claudeUpdate(installing(claude.run, 'darwin'))).toEqual({ ok: true, outcome: 'absent' })
      expect(claude.writes()).toEqual([])
    }
  })

  it('an update whose list after it cannot be read is a failure, not updated', async () => {
    const claude = fakeClaude({ 'plugin list --json': list(USER_ON) })
    let updated = false
    const run: ClaudeRun = async (args, timeoutMs) => {
      if (args.join(' ') === update) updated = true
      if (args.join(' ') === 'plugin list --json' && updated) return { code: null, stdout: '', stderr: '' }
      return claude.run(args, timeoutMs)
    }
    expect(await claudeUpdate(installing(run, 'darwin'))).toEqual({ ok: false, error: UNLISTED, step: 'list', reason: 'no answer' })
  })

  // A marketplace from the folder is read again by `marketplace update`: the folder must hold this build's plugin then.
  it('the update writes the folder before marketplace update', async () => {
    const folder = marketplaceFolder()
    const claude = updating('16a92abfab3f', '9f2c1d0e7a4b')
    let written = false
    const run: ClaudeRun = async (args, timeoutMs) => {
      if (args.join(' ') === 'plugin marketplace update openharness') written = existsSync(join(folder, '.claude-plugin/marketplace.json'))
      return claude.run(args, timeoutMs)
    }
    expect(await claudeUpdate(installing(run, 'darwin', folder))).toEqual({ ok: true, outcome: 'updated' })
    expect(written).toBe(true)
    holdsFiles(folder)
  })

  // Claude Code reads the plugin from the folder in place: an update over the old files would be recorded as done.
  it('an update whose folder cannot be written fails with its code, and runs no update', async () => {
    const claude = updating('16a92abfab3f', '9f2c1d0e7a4b')
    const deps = installing(claude.run)
    readOnlyParent(deps.folder)
    expect(await claudeUpdate(deps))
      .toEqual({ ok: false, step: 'folder', reason: 'EACCES', error: "Harness could not write Claude Code's plugin folder." })
    expect(claude.writes()).toEqual([])
  })

  // Read in place, the plugin lists the new version once the folder holds it: the version before is read first.
  it('a plugin read in place from the folder is updated', async () => {
    const folder = marketplaceFolder()
    const claude = fakeClaude({})
    const run: ClaudeRun = async (args, timeoutMs) => {
      if (args.join(' ') !== 'plugin list --json') return claude.run(args, timeoutMs)
      const version = existsSync(join(folder, '.claude-plugin/marketplace.json')) ? '9f2c1d0e7a4b' : '16a92abfab3f'
      return { code: 0, stdout: JSON.stringify([{ ...USER_ON, version }]), stderr: '' }
    }
    expect(await claudeUpdate(installing(run, 'darwin', folder))).toEqual({ ok: true, outcome: 'updated' })
  })

  // Counted updated only for a version seen to change: a plugin gone from the list after it changed nothing seen.
  it('an update after which the plugin is not listed is current, not updated', async () => {
    const claude = fakeClaude({ 'plugin list --json': list(USER_ON) })
    let updated = false
    const run: ClaudeRun = async (args, timeoutMs) => {
      if (args.join(' ') === update) updated = true
      if (args.join(' ') === 'plugin list --json' && updated) return { code: 0, stdout: '[]', stderr: '' }
      return claude.run(args, timeoutMs)
    }
    expect(await claudeUpdate(installing(run, 'darwin'))).toEqual({ ok: true, outcome: 'current' })
  })

  it('update with an old Claude Code, or none, asks its version and nothing else', async () => {
    const claude = fakeClaude({ 'plugin list --json': list(USER_ON) }, '2.1.286 (Claude Code)')
    const unsupported = { ok: false, error: 'Claude Code 2.1.287 or later is needed.', step: 'unsupported' }
    expect(await claudeUpdate(installing(claude.run, 'darwin'))).toEqual(unsupported)
    expect(claude.calls.map((call) => call.args)).toEqual(['--version'])
    expect(await claudeUpdate(installing(null, 'darwin'))).toEqual(unsupported)
  })
})

describe('a list that cannot be read', () => {
  // One that failed, ran out of time or is not JSON says nothing of the plugin: it is never read as none.
  const unreadable: Array<[Answer, string, string]> = [
    [{ code: 1, stderr: 'Error: settings locked\n' }, 'Error: settings locked', 'exit 1'],
    [{ code: null }, UNLISTED, 'no answer'],
    [{ code: 0, stdout: 'Loading plugins…\n[' }, UNLISTED, 'not json'],
  ]

  it('setup, update, disable and enable fail with step list, and change nothing', async () => {
    for (const [answer, error, reason] of unreadable) {
      for (const act of [claudeSetUp, claudeUpdate, claudeDisable, claudeEnable]) {
        const claude = fakeClaude({ 'plugin list --json': answer })
        expect(await act(installing(claude.run, 'darwin'))).toEqual({ ok: false, error, step: 'list', reason })
        expect(claude.writes()).toEqual([])
      }
    }
  })
})

// On Windows `claude` on PATH can be the Claude desktop app's Claude.exe: its `--version` names no Claude Code, and any
// other call opens its window (Review Focus 4).
describe('the Claude desktop app on Windows', () => {
  const app = () => fakeClaude({ 'plugin list --json': list(USER_ON) }, 'Claude 1.4.0')

  it('is not supported, and enable answers unsupported after its one --version', async () => {
    const status = app()
    expect(await claudeStatus({ run: status.run, platform: 'win32' }, seeing()))
      .toEqual({ supported: false, installed: true, enabled: true, claudeVersion: null })
    expect(status.calls.map((call) => call.args)).toEqual(['--version'])
    for (const step of [claudeEnable, claudeSetUp, claudeUpdate, claudeHomeEnable]) {
      const claude = app()
      expect(await step(installing(claude.run, 'win32')))
        .toEqual({ ok: false, error: 'Claude Code 2.1.287 or later is needed.', step: 'unsupported' })
      expect(claude.calls.map((call) => call.args)).toEqual(['--version'])
    }
  })

  it('a disable asks its --version and nothing more: there is no plugin of Claude Code\'s to take out', async () => {
    for (const step of [claudeDisable, claudeHomeDisable]) {
      const claude = app()
      expect(await step({ run: claude.run, platform: 'win32' })).toEqual({ ok: true })
      expect(claude.calls.map((call) => call.args)).toEqual(['--version'])
    }
  })

  // A kill, a failed start or an exit not 0 is no answer, which says nothing of what runs: a disable is a failure, so
  // an undo the devices owe stays owed. It is asked nothing more, whoever asks: it may be the app.
  it('a --version with no answer is no answer, not the app, and the last call', async () => {
    const unanswered: Array<[Answer, string, string]> = [
      [{ code: null }, 'Claude Code did not answer.', 'no answer'], [{ code: 1, stderr: 'Error: busy\n' }, 'Error: busy', 'exit 1'],
    ]
    for (const [answer, error, reason] of unanswered) {
      for (const step of [claudeDisable, claudeHomeDisable]) {
        const claude = fakeClaude({ '--version': answer, 'plugin list --json': list(USER_ON) })
        expect(await step({ run: claude.run, platform: 'win32' })).toEqual({ ok: false, error, step: 'list', reason })
        expect(claude.calls.map((call) => call.args)).toEqual(['--version'])
      }
      for (const step of [claudeEnable, claudeSetUp, claudeUpdate, claudeHomeEnable]) {
        const claude = fakeClaude({ '--version': answer, 'plugin list --json': list(USER_ON) })
        expect(await step(installing(claude.run, 'win32'))).toMatchObject({ ok: false, step: 'unsupported' })
        expect(claude.calls.map((call) => call.args)).toEqual(['--version'])
      }
      const status = fakeClaude({ '--version': answer, 'plugin list --json': list(USER_ON) })
      expect(await claudeStatus({ run: status.run, platform: 'win32' }, seeing()))
        .toEqual({ supported: false, installed: true, enabled: true, claudeVersion: null })
      expect(status.calls.map((call) => call.args)).toEqual(['--version'])
    }
  })

  it('Claude Code itself is asked as on a Mac', async () => {
    const claude = fakeClaude({ 'plugin list --json': list(USER_ON) }, '2.1.300 (Claude Code)')
    expect(await claudeDisable({ run: claude.run, platform: 'win32' })).toEqual({ ok: true })
    expect(claude.writes()).toEqual(['plugin uninstall harness-device@openharness --scope user'])
  })
})

// On Windows a batch file that is no npm shim is never run (claudeRunner): nothing ran, which the devices count by its
// own word rather than as a Claude Code that is too old or failed.
describe('a claude launcher Harness does not run', () => {
  const marketplace = (deps: ClaudeInstallDeps) => claudeMarketplace(deps, deps.folder)
  const marketplaceRemove = (deps: ClaudeInstallDeps) => claudeMarketplaceRemove(deps, deps.folder)

  it('fails at step launcher, asked nothing after its --version', async () => {
    for (const act of [claudeEnable, claudeSetUp, claudeUpdate, claudeHomeEnable, claudeDisable, claudeHomeDisable, marketplace, marketplaceRemove]) {
      const asked: string[] = []
      const run: ClaudeRun = async (args) => {
        asked.push(args.join(' '))
        return { code: null, stdout: '', stderr: '', refused: true }
      }
      expect(await act(installing(run, 'win32'))).toEqual({ ok: false, error: 'Harness cannot run this claude launcher.', step: 'launcher' })
      expect(asked).toEqual(['--version'])
    }
  })
})

// What a command that was left, or that has the turn, does is not known, and it is not over: an engine's plugin command
// can be saving a login, so nothing more of Claude Code is asked. One that could not be recorded was not started.
describe('a call that is not over', () => {
  const PLUGINS = 'plugin list --json'
  const MARKETPLACES = 'plugin marketplace list --json'
  const UPDATE = 'plugin marketplace update openharness'
  const ADD = 'plugin marketplace add'
  const onPlugin = (verb: string): string => `plugin ${verb} harness-device@openharness --scope user`

  /** A call, and the step its failure names. */
  type Call = readonly [args: string, step: string]
  interface Path {
    name: string
    act(deps: ClaudeInstallDeps): Promise<{ ok: boolean }>
    platform: NodeJS.Platform
    answers(folder: string): Record<string, Answer>
    calls: readonly Call[]
  }
  const VERSION: Call = ['--version', 'launcher']
  const LIST: Call = [PLUGINS, 'list']
  const MARKETPLACE_LIST: Call = [MARKETPLACES, 'list']
  const on = () => ({ [PLUGINS]: list(USER_ON) })
  const off = () => ({ [PLUGINS]: list(USER_OFF) })
  const harness = (folder: string) => ({ [MARKETPLACES]: list({ name: 'openharness', source: 'directory', path: folder }) })
  // Its install fails before and after the clone is pulled, so that every call of it is made.
  const staleClone = () => ({ [MARKETPLACES]: list(...MARKETPLACE), [INSTALL]: { code: 1, stderr: 'Error: not found\n' } })

  /** [calls] as [act] makes them; its `--version` is asked before them, [version] 'windows': there alone. */
  const paths = (name: string, act: Path['act'], version: 'always' | 'windows', answers: Path['answers'], calls: readonly Call[]): Path[] =>
    (['darwin', 'win32'] as const).map((platform) => ({
      name: `${name} on ${platform}`, act, platform, answers,
      calls: version === 'always' || platform === 'win32' ? [VERSION, ...calls] : calls,
    }))
  const PATHS: Path[] = [
    ...[claudeEnable, claudeSetUp].flatMap((act) => [
      ...paths(`${act.name}, the first install`, act, 'always', () => ({}), [LIST, MARKETPLACE_LIST, [ADD, 'marketplace'], [INSTALL, 'install']]),
      ...paths(`${act.name}, a stale clone`, act, 'always', staleClone,
        [LIST, MARKETPLACE_LIST, [INSTALL, 'install'], [UPDATE, 'marketplace'], [INSTALL, 'install']]),
    ]),
    ...paths('claudeEnable, turned off', claudeEnable, 'always', off, [LIST, [onPlugin('enable'), 'enable']]),
    ...paths('claudeUpdate', claudeUpdate, 'always', on, [LIST, [UPDATE, 'marketplace'], [onPlugin('update'), 'update'], LIST]),
    ...paths('claudeDisable', claudeDisable, 'windows', on, [LIST, [onPlugin('uninstall'), 'uninstall']]),
    ...paths('claudeHomeEnable', claudeHomeEnable, 'always', off, [LIST, [onPlugin('enable'), 'enable']]),
    ...paths('claudeHomeDisable', claudeHomeDisable, 'windows', on, [LIST, [onPlugin('disable'), 'disable']]),
    ...paths('claudeMarketplace', (deps) => claudeMarketplace(deps, deps.folder), 'windows', harness, [MARKETPLACE_LIST]),
    ...paths('claudeMarketplaceRemove', (deps) => claudeMarketplaceRemove(deps, deps.folder), 'windows', harness,
      [MARKETPLACE_LIST, LIST, ['plugin marketplace remove openharness', 'marketplace']]),
  ]

  it.each(PATHS)('is the last one, and its line and reason the failure\'s, at each of $name', async ({ act, platform, answers, calls }) => {
    for (const { answer, failed } of NOT_OVER) {
      for (const [at, [, step]] of calls.entries()) {
        const folder = marketplaceFolder()
        const claude = fakeClaude(answers(folder))
        const run: ClaudeRun = async (args, timeoutMs, waitMs) => {
          const told = await claude.run(args, timeoutMs, waitMs)
          return claude.calls.length === at + 1 ? { stdout: '', stderr: '', ...answer() } : told
        }
        expect(await act(installing(run, platform, folder)), `call ${at + 1}`).toStrictEqual({ ...failed, step })
        expect(claude.calls.map((call) => call.args)).toEqual(calls.slice(0, at + 1).map(([args]) => args === ADD ? add(folder) : args))
        // Each waits for its turn as long as the runner's own wait.
        expect(claude.calls.filter((call) => call.waitMs !== undefined)).toEqual([])
      }
    }
  })

  it('as a --version it is not a Claude Code that is too old', async () => {
    for (const { answer, failed } of NOT_OVER) {
      const claude = fakeClaude({ '--version': answer() })
      expect(await claudeEnable(installing(claude.run))).toStrictEqual({ ...failed, step: 'launcher' })
      expect(claude.calls.map((call) => call.args)).toEqual(['--version'])
    }
  })

  it('as a marketplace list it is not read as none: nothing is added', async () => {
    for (const { answer, failed } of NOT_OVER) {
      const claude = fakeClaude({ [MARKETPLACES]: answer() })
      expect(await claudeSetUp(installing(claude.run))).toStrictEqual({ ...failed, step: 'list' })
      expect(claude.writes()).toEqual([])
    }
  })

  it('as an install that was left it is followed by no marketplace update and no second install', async () => {
    const claude = fakeClaude({ [MARKETPLACES]: list(...MARKETPLACE), [INSTALL]: NOT_OVER[0].answer() })
    expect(await claudeEnable(installing(claude.run))).toStrictEqual({ ...NOT_OVER[0].failed, step: 'install' })
    expect(claude.writes()).toEqual([INSTALL])
  })

  it('is counted by its reason alone, and a plain timeout by its step too', async () => {
    const words = async (answer: Answer): Promise<string | null> => {
      const result = await claudeDisable({ run: fakeClaude({ [PLUGINS]: answer }).run, platform: 'darwin' })
      return result.ok ? null : failureWords(result)
    }
    const counted = ['still running', 'busy', 'record ENOSPC']
    expect(await Promise.all(NOT_OVER.map(({ answer }) => words(answer())))).toEqual(counted)
    expect(NOT_OVER.map(({ answer }) => failureReason({ stdout: '', stderr: '', ...answer() }))).toEqual(counted)
    expect(await words({ code: null, timedOut: true })).toBe('list · timeout')
  })
})

describe('calls to claude', () => {
  it('the install waits 60 s and the list 15 s', async () => {
    const claude = fakeClaude({ 'plugin list --json': list() })
    const deps = installing(claude.run, 'darwin')
    await claudeEnable(deps)
    const timeouts = Object.fromEntries(claude.calls.map((call) => [call.args, call.timeoutMs]))
    expect(timeouts).toEqual({
      '--version': 15_000,
      'plugin list --json': 15_000,
      'plugin marketplace list --json': 15_000,
      [add(deps.folder)]: 60_000,
      [INSTALL]: 60_000,
    })
    const off = fakeClaude({ 'plugin list --json': list(USER_OFF) })
    await claudeEnable(installing(off.run, 'darwin'))
    await claudeDisable({ run: off.run, platform: 'darwin' })
    expect(off.calls.filter((call) => /^plugin (enable|uninstall) /.test(call.args)).map((call) => call.timeoutMs))
      .toEqual([15_000, 15_000])
  })

  it('a failed call gives one line', async () => {
    const failing = fakeClaude({
      'plugin install harness-device@openharness --scope user': { code: 1, stderr: '\nError: no network\n  at fetch\n' },
    })
    expect(await claudeEnable(installing(failing.run, 'darwin')))
      .toEqual({ ok: false, error: 'Error: no network', step: 'install', reason: 'exit 1' })

    const silent = fakeClaude({ 'plugin list --json': list(USER_ON), 'plugin uninstall harness-device@openharness --scope user': { code: 2 } })
    expect(await claudeDisable({ run: silent.run, platform: 'darwin' }))
      .toEqual({ ok: false, error: 'Claude Code did not answer.', step: 'uninstall', reason: 'exit 2' })

    const folder = marketplaceFolder()
    const unanswered = fakeClaude({ [add(folder)]: { code: null, stderr: '' } })
    expect(await claudeEnable(installing(unanswered.run, 'darwin', folder)))
      .toEqual({ ok: false, error: 'Claude Code did not answer.', step: 'marketplace', reason: 'no answer' })
    expect(unanswered.writes()).toEqual([add(folder)])
  })

  // The devices log why a step failed in a fixed word, never in Claude Code's own line, which can name a path.
  it('a failed call says why in a fixed word', () => {
    const reason = (stderr: string, code: number | null = 1) => failureReason({ code, stdout: '', stderr })
    expect(reason('xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools), missing xcrun at: /Library/Developer/CommandLineTools/usr/bin/xcrun\n'))
      .toBe('no xcode tools')
    // git only as the program that did not run: a spawn's, a shell's, cmd.exe's and Bun's on Windows.
    for (const line of [
      'Error: spawn git ENOENT\n', 'Error: spawn /usr/bin/git ENOENT\n', "'git' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n",
      'bash: git: command not found\n', 'zsh: command not found: git\n', "ENOENT: Command 'git' not found or is in an unsafe location\n",
    ]) expect(reason(line), line).toBe('no git')
    // `openharness.git` names the repository, not git itself, and a line that only says git and not found names no git
    // that failed to run.
    expect(reason("fatal: repository 'https://github.com/autonomous-ai/openharness.git/' not found\n", 128)).toBe('exit 128')
    expect(reason("Error: ENOENT: no such file or directory, open '/x/openharness/.git/HEAD'\n")).toBe('exit 1')
    expect(reason('Plugin "harness-device" not found in marketplace "openharness" (git source)\n')).toBe('exit 1')
    expect(reason("fatal: unable to access 'https://github.com/a/b/': Could not resolve host: github.com\n")).toBe('network')
    // SSL and TLS as words, not inside one.
    expect(reason('SSL certificate problem: unable to get local issuer certificate\n')).toBe('network')
    expect(reason('Error: TLS connection was closed\n')).toBe('network')
    expect(reason("Error: cannot read '/Users/x/classless/plugin.json'\n")).toBe('exit 1')
    expect(reason("Marketplace 'openharness' is already added from a different source\n")).toBe('exists')
    expect(reason("Marketplace 'openharness' already exists\n")).toBe('exists')
    // A file that already exists is no marketplace that does.
    expect(reason("Error: EEXIST: file already exists, mkdir '/Users/x/.claude/plugins/marketplaces/openharness'\n")).toBe('exit 1')
    expect(reason("Failed to add marketplace: EEXIST: file already exists, mkdir '/x'\n")).toBe('exit 1')
    expect(reason('Error: github.com not found\n')).toBe('exit 1')
    expect(failureReason({ code: null, stdout: '', stderr: '', timedOut: true })).toBe('timeout')
    expect(failureReason({ code: null, stdout: '', stderr: '' })).toBe('no answer')

    expect(failureWords({ ok: false, error: 'x', step: 'marketplace', reason: 'network' })).toBe('marketplace · network')
    expect(failureWords({ ok: false, error: 'x', step: 'unsupported' })).toBe('unsupported')
  })

  // The devices count a failure by its step, a fixed word, never by Claude Code's own line.
  it('a failure names its step', async () => {
    const failed = (stderr: string) => ({ code: 1, stderr })
    const step = async (answers: Record<string, Answer>, act: typeof claudeEnable | typeof claudeUpdate = claudeEnable, folder = marketplaceFolder()) => {
      const result = await act(installing(fakeClaude(answers).run, 'darwin', folder))
      return result.ok ? null : result.step
    }
    const folder = marketplaceFolder()
    expect(await step({ [add(folder)]: failed('Error: a\n') }, claudeEnable, folder)).toBe('marketplace')
    expect(await step({ 'plugin install harness-device@openharness --scope user': failed('Error: b\n') })).toBe('install')
    expect(await step({ 'plugin list --json': list(USER_OFF), 'plugin enable harness-device@openharness --scope user': failed('Error: c\n') }))
      .toBe('enable')
    expect(await step({ 'plugin list --json': list(USER_ON), 'plugin uninstall harness-device@openharness --scope user': failed('Error: d\n') }, claudeDisable))
      .toBe('uninstall')
    expect(await step({ 'plugin list --json': list(USER_ON), 'plugin marketplace update openharness': failed('Error: e\n') }, claudeUpdate))
      .toBe('marketplace')
    expect(await step({ 'plugin list --json': list(USER_ON), 'plugin update harness-device@openharness --scope user': failed('Error: f\n') }, claudeUpdate))
      .toBe('update')
  })
})

/** A throwaway folder as PATH and HOME: no `claude` of the developer's is ever found. */
function throwawayPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-claude-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  vi.stubEnv('PATH', dir)
  vi.stubEnv('HOME', dir)
  return dir
}

/** The record of what runs, in this file's own throwaway data folder. */
const recorded = (): unknown[] => JSON.parse(readFileSync(join(env.ADAPTER_DATA_DIR, 'engine-runs.json'), 'utf8')) as unknown[]
const noneRecorded = () => vi.waitFor(() => expect(recorded()).toEqual([]), { timeout: 10_000 })
/** A fake [engine] on the PATH of [dir], gone by the test's end, one that has not got as far as noting its start too. */
function fakeOnPath(dir: string, engine: 'claude' | 'codex'): FakeEngineProgram {
  const fake = fakeEngineProgram(join(dir, `fake-${engine}`))
  cleanup.push(async () => {
    fake.go()
    await vi.waitFor(() => expect(recorded()).not.toContainEqual(expect.objectContaining({ engine })), { timeout: 10_000 }).finally(() => fake.cleanup())
  })
  symlinkSync(fake.bin, join(dir, engine))
  return fake
}
const NONE = { code: null, stdout: '', stderr: '' }
/** A call that looks like one of Claude Code's, in which the fake waits. */
const WAIT = ['plugin', 'install', 'wait']
const LIMIT_MS = 300

describe('claudeRun', () => {
  it('runs the claude on PATH and gives its code and output', async () => {
    const dir = throwawayPath()
    const script = join(dir, 'claude')
    writeExecutable(script, '#!/bin/sh\necho "args: $*"\necho "warned" >&2\nexit 3\n')
    const run = claudeRun()
    expect(run).not.toBeNull()
    expect(await run!(['plugin', 'list', '--json'], 15_000))
      .toEqual({ code: 3, stdout: 'args: plugin list --json\n', stderr: 'warned\n' })
  })

  it('a call past its time is left: named, no signal, its own end', async () => {
    const fake = fakeOnPath(throwawayPath(), 'claude')
    const answer = await claudeRun()!(WAIT, LIMIT_MS)
    expect(answer).toEqual({
      ...NONE, timedOut: true, running: { engine: 'claude', words: 'plugin install', pid: expect.any(Number), began: expect.any(Number), left: true },
    })
    const pid = await fake.pid()
    expect(answer.running!.pid).toBe(pid)
    expect(recorded()).toMatchObject([{ engine: 'claude', words: 'plugin install', pid }])
    fake.go()
    expect(await fake.ended()).toBe('wrote it all')
    await noneRecorded()
    expect(fake.signals()).toBeNull()
  })

  it('a second call, in another home too, is busy at once', async () => {
    const dir = throwawayPath()
    fakeOnPath(dir, 'claude')
    const { running, timedOut } = await claudeRun()!(WAIT, LIMIT_MS)
    expect(timedOut).toBe(true)
    const asked = Date.now()
    for (const run of [claudeRun()!, claudeRunIn(join(dir, 'profile-a'))!, (await claudeFound(join(dir, 'profile-b'), false))!]) {
      expect(await run(['plugin', 'list', '--json'], 15_000)).toEqual({ ...NONE, busy: true, running })
      expect(await run.hold!()).toEqual({ busy: running })
    }
    // Not after the 15 s a call waits for a command that is in time.
    expect(Date.now() - asked).toBeLessThan(10_000)
  })

  it("the other engine's runs", async () => {
    const dir = throwawayPath()
    fakeOnPath(dir, 'claude')
    fakeOnPath(dir, 'codex')
    expect(await claudeRun()!(WAIT, LIMIT_MS)).toMatchObject({ timedOut: true, running: { engine: 'claude' } })
    const codex = codexRunIn(join(dir, '.codex'))!
    expect(await codex.hold!()).toBeNull()
    expect(await codex(['plugin', 'list'], 15_000)).toMatchObject({ code: 3 })
  })

  // A save can wait on a person: however long one runs, nothing so much as asks it to end.
  it('a claude that ignores TERM is never sent one', async () => {
    const dir = throwawayPath()
    const fake = fakeOnPath(dir, 'claude')
    const run = claudeRun()!
    const { running, timedOut } = await run(WAIT, LIMIT_MS)
    expect(timedOut).toBe(true)
    expect(await run(['--version'], LIMIT_MS, 0)).toMatchObject({ busy: true })
    expect(alive(running!.pid!)).toBe(true)
    expect(await fake.pid()).toBe(running!.pid)
    fake.go()
    expect(await fake.ended()).toBe('wrote it all')
    expect(fake.signals()).toBeNull()
  })

  it('is null when no claude is found', () => {
    throwawayPath()
    expect(claudeRun()).toBeNull()
  })
})

// The build defines __CLAUDE_PLUGIN__ (scripts/lib/claudePluginBundle.mjs); vitest runs the sources, which have none.
it('from the sources no plugin is carried', () => {
  expect(carriedClaudePlugin()).toBeNull()
})

describe('claudeFound', () => {
  /**
   * A `claude` in bin/, with another folder before it on PATH, that prints its arguments, the Claude Code home it was
   * handed and the first folder of its PATH: an npm install's `#!/usr/bin/env node` finds the node beside it there.
   */
  function claudeOnPath(): { dir: string; bin: string } {
    const dir = throwawayPath()
    const bin = join(dir, 'bin')
    mkdirSync(join(dir, 'other'))
    mkdirSync(bin)
    const script = join(bin, 'claude')
    writeExecutable(script, '#!/bin/sh\necho "args: $*"\necho "home: ${CLAUDE_CONFIG_DIR-none}"\necho "first: ${PATH%%:*}"\n')
    vi.stubEnv('PATH', [join(dir, 'other'), bin].join(delimiter))
    return { dir, bin }
  }

  it('claudeFound runs the claude the lookup finds, its folder first on PATH, CLAUDE_CONFIG_DIR naming the home', async () => {
    const { dir, bin } = claudeOnPath()
    const home = join(dir, 'profile-a')
    for (const shell of [true, false]) {
      const run = await claudeFound(home, shell)
      expect(run).not.toBeNull()
      expect(await run!(['plugin', 'list', '--json'], 15_000))
        .toEqual({ code: 0, stdout: `args: plugin list --json\nhome: ${home}\nfirst: ${bin}\n`, stderr: '' })
    }
  })

  // The scans between two reads of the login shell's PATH: a `claude` installed since, where its installer puts it, is
  // found with no shell started.
  it('claudeFound without the shell finds a claude in the folder its installer uses, and starts no login shell', async () => {
    const dir = throwawayPath()
    const lookup = vi.spyOn(engineBin, 'agentCommandOwnershipSnapshotAsync')
    expect(await claudeFound(join(dir, '.claude'), false)).toBeNull()
    mkdirSync(join(dir, '.local', 'bin'), { recursive: true })
    const script = join(dir, '.local', 'bin', 'claude')
    writeExecutable(script, '#!/bin/sh\necho "args: $*"\n')

    const run = await claudeFound(join(dir, '.claude'), false)

    expect(await run!(['--version'], 15_000)).toMatchObject({ code: 0, stdout: 'args: --version\n' })
    expect(lookup).not.toHaveBeenCalled()
    await claudeFound(join(dir, '.claude'), true)
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  // The daemon started from a shell with an Orca profile's CLAUDE_CONFIG_DIR: the plugin goes into the home asked for.
  it('claudeFound with ~/.claude as the home passes no CLAUDE_CONFIG_DIR, though the process has one', async () => {
    const { dir, bin } = claudeOnPath()
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, 'profile-b'))
    const run = await claudeFound(join(dir, '.claude'), true)
    expect(await run!(['--version'], 15_000)).toEqual({ code: 0, stdout: `args: --version\nhome: none\nfirst: ${bin}\n`, stderr: '' })
  })

  // `harness device claude` and the uninstall say their own line, where the devices have only their log.
  it('a command left is logged by the devices\' own run alone', async () => {
    const dir = throwawayPath()
    const fake = fakeOnPath(dir, 'claude')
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
    const leaves = async (run: ClaudeRun | null): Promise<number> => {
      const { running, timedOut } = await run!(WAIT, LIMIT_MS)
      expect(timedOut).toBe(true)
      fake.go()
      await vi.waitFor(() => {
        expect(recorded()).toEqual([])
        expect(unanswered).toBe(0)
      }, { timeout: 10_000 })
      rmSync(join(dir, 'fake-claude', 'go'))
      return running!.pid!
    }
    for (const run of [claudeRun(), claudeRunIn(home), claudePointed(join(dir, 'claude'), home)]) await leaves(run)
    expect(log).not.toHaveBeenCalled()
    for (const shell of [false, true]) {
      log.mockClear()
      const pid = await leaves(await claudeFound(home, shell))
      expect(log.mock.calls).toEqual([
        [`[engine] claude plugin install left running after 0 s · pid ${pid}`], [`[engine] claude plugin install ended after 1 minute · pid ${pid}`],
      ])
    }
  })

  it('claudeFound is null when no claude is found', async () => {
    const dir = throwawayPath()
    expect(await claudeFound(join(dir, '.claude'), true)).toBeNull()
    expect(await claudeFound(join(dir, '.claude'), false)).toBeNull()
  })
})

describe('claudeRunIn', () => {
  // The command run inside an Orca terminal has that account's CLAUDE_CONFIG_DIR: the child names the home asked for,
  // and the process keeps its own for every other call it makes.
  it('the child gets CLAUDE_CONFIG_DIR and process.env does not', async () => {
    const dir = throwawayPath()
    const script = join(dir, 'claude')
    writeExecutable(script, '#!/bin/sh\necho "home: ${CLAUDE_CONFIG_DIR-none}"\n')
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, 'profile-b'))
    const home = join(dir, 'profile-a')

    const run = claudeRunIn(home)

    expect(await run!(['--version'], 15_000)).toEqual({ code: 0, stdout: `home: ${home}\n`, stderr: '' })
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(join(dir, 'profile-b'))
  })

  // The command run inside an Orca terminal turns the plugin on or off in ~/.claude too: Claude Code's own default, which
  // it reads with no CLAUDE_CONFIG_DIR.
  it('with ~/.claude as the home the child gets no CLAUDE_CONFIG_DIR, though the process has one', async () => {
    const dir = throwawayPath()
    const script = join(dir, 'claude')
    writeExecutable(script, '#!/bin/sh\necho "home: ${CLAUDE_CONFIG_DIR-none}"\n')
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, 'profile-b'))

    const run = claudeRunIn(join(dir, '.claude'))

    expect(await run!(['--version'], 15_000)).toEqual({ code: 0, stdout: 'home: none\n', stderr: '' })
  })

  it('is null when no claude is found', () => {
    const dir = throwawayPath()
    expect(claudeRunIn(join(dir, 'profile-a'))).toBeNull()
  })
})

// One that is left keeps the folder it runs in open, which on Windows cannot be renamed or deleted then: never the
// project its caller is in. From the home folder, which is the devices' own, one pointed at another home takes the settings
// of ~/.claude as a project's (lib/uninstall/dialPlugin.ts): that one runs in its own home.
describe('the folder claude runs in', () => {
  it('is the home folder when none is given, and its own home for one pointed at another', async () => {
    const dir = throwawayPath()
    const script = join(dir, 'claude')
    writeExecutable(script, '#!/bin/sh\npwd -P\n')
    const [own, other] = [join(dir, '.claude'), join(dir, 'profile a')]
    mkdirSync(other)
    const at = async (run: ClaudeRun | null): Promise<string> => (await run!(['--version'], 15_000)).stdout.trim()
    const here = realpathSync(process.cwd())

    for (const run of [claudeRun(), claudeRunIn(own), await claudeFound(own, false), claudePointed(script, own)]) {
      expect(await at(run)).toBe(realpathSync(dir))
    }
    for (const run of [claudeRunIn(other), await claudeFound(other, false), claudePointed(script, other)]) {
      expect(await at(run)).toBe(realpathSync(other))
    }
    expect(await at(claudePointed(script, own, other))).toBe(realpathSync(other))
    vi.stubEnv('CLAUDE_CONFIG_DIR', other)
    expect(await at(claudeRun())).toBe(realpathSync(other))
    expect(await at(claudeRunIn(own))).toBe(realpathSync(dir))
    // One Claude Code is still to make, or reads against its own folder: where its caller is.
    for (const home of [join(dir, 'none yet'), 'src']) {
      vi.stubEnv('CLAUDE_CONFIG_DIR', home)
      expect(await at(claudeRun())).toBe(here)
    }
  })
})

/** This process as Windows until the test ends: the lookup and the runner read process.platform. */
function asWindows(): void {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  cleanup.push(() => Object.defineProperty(process, 'platform', platform))
}

describe('claudeRunner on Windows', () => {
  it('a batch file it does not know is refused, and leaves no entry', async () => {
    const dir = throwawayPath()
    const batch = join(dir, 'claude.cmd')
    writeFileSync(batch, '@echo off\r\nstart calc %*\r\n')
    expect(await claudeRunner(batch, undefined, 'win32')(['--version'], 15_000)).toEqual({ ...NONE, refused: true })
    expect(recorded()).toEqual([])
  })
})

// The paths are this Mac's, so only the choice of lookup is shown here; claudePlugin.windows.real.spec.ts runs it on
// Windows itself.
describe('the lookup on Windows', () => {
  it('every lookup finds claude.exe in the profile\'s .local\\bin, off PATH, with no shell\'s PATH read', async () => {
    const dir = throwawayPath()
    mkdirSync(join(dir, '.local', 'bin'), { recursive: true })
    writeExecutable(join(dir, '.local', 'bin', 'claude.exe'), '#!/bin/sh\necho "args: $*"\n')
    const lookup = vi.spyOn(engineBin, 'agentCommandOwnershipSnapshotAsync')
    asWindows()

    const runs = [await claudeFound(join(dir, '.claude'), false), await claudeFound(join(dir, '.claude'), true), claudeRun(),
      claudeRunIn(join(dir, 'profile-a'))]

    expect(runs.map((run) => run !== null)).toEqual([true, true, true, true])
    for (const run of runs) expect(await run!(['--version'], 15_000)).toMatchObject({ code: 0, stdout: 'args: --version\n' })
    expect(lookup).not.toHaveBeenCalled()
  })
})
