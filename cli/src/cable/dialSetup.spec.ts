/**
 * The dial's setup in the devices' own process, its homes and its plugin together, over throwaway homes, a throwaway
 * data folder and a fake `claude` whose install, or enable in an Orca home, turns the plugin on in that home's settings,
 * as Claude Code's own does, a fake `codex` 0.172.0 that refuses every change, and a process table the test gives. The
 * real `claude` and `codex`, ~/.claude, ~/.codex and Orca's profiles are never touched.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ClaudePluginFiles, ClaudeRun } from '../devices/claudePlugin.js'
import { installedRoot } from '../devices/codexPlugin.js'
import { DIAL_PLUGIN_ID, DIAL_SKILLS, DIAL_SKILL_NAMES, removeSkill } from '../devices/dialSkill.js'
import { DIAL_SETUP_FILE, readRemoved, readSetup, writePluginHomes, writeRemoved, writeSetup, type DialEngine } from '../devices/dialSkillFiles.js'
import * as engineCommand from '../lib/engineCommand.js'
import { setProcessTableSource, type ProcessRow } from '../lib/processTable.js'
import { recordRunning } from '../testing/engineRunRecord.js'
import { SYSTEM_FOLDERS } from '../testing/testPath.js'
import type { RolloutOwner } from './codexRolloutHome.js'
import { TURN_GRACE_MS } from './dialCodexPluginSetup.js'
import { createDialSetup, type DialSetup, type DialSetupDeps } from './dialSetup.js'

// A copy of the module, so a test can watch the look the setup asks for.
vi.mock('../lib/engineCommand.js', async (original) => ({ ...await original<object>() }))

/** The marketplace is added by its absolute folder, the one the rig passes. */
const add = (dataDir: string) => `plugin marketplace add ${join(dataDir, 'claude-marketplace')}`
const INSTALL = 'plugin install harness-device@openharness --scope user'
const UNINSTALL = 'plugin uninstall harness-device@openharness --scope user'
const ENABLE = 'plugin enable harness-device@openharness --scope user'
const ADD = 'plugin add harness-device@openharness --json'
const HOUR = 3_600_000
/** What cli.js carries, cut to the marketplace's own file. */
const FILES: ClaudePluginFiles = { files: { '.claude-plugin/marketplace.json': '{"name":"openharness"}\n' }, executable: [] }

/** A process of the table, running [args]. */
const processRow = (pid: number, args: string): ProcessRow =>
  ({ pid, parentPid: 1, executable: args.split(' ')[0]!, args, startMarker: 'Thu Dec  3 09:00:00 2026' })
/** A table that lists no Codex: an empty one is one that could not be read. */
const NO_CODEX = [processRow(100, 'node server.js')]
/** The TUIs' managed daemon, as Codex 0.172+ leaves it once its last TUI quit: its app server and its supervisor. */
const DAEMON_ROWS = [
  processRow(201, 'codex app-server --listen unix:// --analytics-default-enabled --managed-daemon'),
  processRow(202, 'codex app-server daemon pid-update-loop'),
]
const WAITS = '[device] codex plugin · update waits · codex may run'
const TURN_WAITS = '[device] codex plugin · update waits · codex turn'

const folders: string[] = []
// This computer's own table may list a Codex: each test reads the one it gives.
beforeEach(() => {
  setProcessTableSource(async () => NO_CODEX)
  // The engine lookup reads PATH: never the worker's, whose folders decide what engineBin.ts covers (#4983).
  // It runs the real ps by name: the system's folders, which hold it and no engine.
  vi.stubEnv('PATH', SYSTEM_FOLDERS.join(delimiter))
})
afterEach(() => {
  vi.unstubAllEnvs()
  setProcessTableSource(null)
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dial-setup-'))
  folders.push(dir)
  return dir
}

/** The skill's file in [home], under [engine]'s name: most homes here are Codex's. */
const skillFile = (home: string, engine: DialEngine = 'codex'): string => join(home, 'skills', DIAL_SKILL_NAMES[engine], 'SKILL.md')
/** [home] holds [engine]'s text of the skill, under its name. */
const hasSkill = (home: string, engine: DialEngine = 'codex'): boolean =>
  existsSync(skillFile(home, engine)) && readFileSync(skillFile(home, engine), 'utf8') === DIAL_SKILLS[engine]
/** No skill of Harness's in [home] under either engine's name. */
const skillGone = (home: string): boolean => !existsSync(skillFile(home, 'claude')) && !existsSync(skillFile(home, 'codex'))

/** A Codex session's rollout in [home], held open in a terminal. */
const ownerIn = (home: string): RolloutOwner =>
  ({ engine: 'codex', record: join(home, 'sessions', '2026', '11', '17', 'rollout-a.jsonl'), tty: '/dev/ttys003' })

/**
 * A `claude` 2.1.287 whose plugin is on while [claudeHome]'s settings say so: its install, enable and uninstall write
 * them, as Claude Code's do, and a /plugin uninstall is the test writing them. A call in [fail] exits 1.
 */
function fakeClaude(claudeHome: string) {
  const calls: string[] = []
  const fail: string[] = []
  const settings = join(claudeHome, 'settings.json')
  const on = (): boolean => existsSync(settings) && JSON.parse(readFileSync(settings, 'utf8')).enabledPlugins?.[DIAL_PLUGIN_ID] === true
  const answer = (stdout = '') => ({ code: 0, stdout, stderr: '' })
  const run: ClaudeRun = async (args) => {
    const call = args.join(' ')
    calls.push(call)
    if (fail.includes(call)) return { code: 1, stdout: '', stderr: 'Error: no network\n' }
    if (call === '--version') return answer('2.1.287 (Claude Code)\n')
    if (call === 'plugin list --json') return answer(JSON.stringify(on() ? [{ id: DIAL_PLUGIN_ID, scope: 'user', enabled: true, version: '16a92abfab3f' }] : []))
    if (call === 'plugin marketplace list --json') return answer('[]')
    if (call === INSTALL || call === ENABLE) writeFileSync(settings, JSON.stringify({ enabledPlugins: { [DIAL_PLUGIN_ID]: true } }))
    if (call === UNINSTALL) writeFileSync(settings, JSON.stringify({ enabledPlugins: {} }))
    return answer()
  }
  /** The calls that change something. */
  const writes = () => calls.filter((call) => !/^(--version|plugin (marketplace )?list --json)$/.test(call))
  return { run, calls, fail, writes }
}

/** A `codex` 0.172.0 for one home that fails every change, so a pass's line is its failure; each call recorded. */
function fakeCodex() {
  const calls: string[] = []
  const run: ClaudeRun = async (args) => {
    calls.push(args.join(' '))
    return args[0] === '--version' ? { code: 0, stdout: 'codex-cli 0.172.0\n', stderr: '' } : { code: 1, stdout: '', stderr: 'Error: no network\n' }
  }
  return { run, calls }
}

/** A setup over throwaway homes on a computer that never had a dial; `found` says whether the lookup finds the fake, one
 *  for each Claude Code home it is asked for, `codex` the same for Codex's, and `orca` is Orca's last read. */
function rig(over: Partial<DialSetupDeps> = {}) {
  const [dataDir, claudeHome, codexHome] = [folder(), folder(), folder()]
  const fakes = new Map<string, ReturnType<typeof fakeClaude>>()
  const fakeIn = (home: string): ReturnType<typeof fakeClaude> => {
    if (!fakes.has(home)) fakes.set(home, fakeClaude(home))
    return fakes.get(home)!
  }
  const fake = fakeIn(claudeHome)
  const codexes = new Map<string, ReturnType<typeof fakeCodex>>()
  const codexIn = (home: string): ReturnType<typeof fakeCodex> => {
    if (!codexes.has(home)) codexes.set(home, fakeCodex())
    return codexes.get(home)!
  }
  const state = { found: true, codex: false, adopted: [] as string[], orca: { homes: [] as readonly string[], answered: true },
    /** How long ago each Codex agent the devices list as working was last active. */
    turns: [] as number[] }
  const looked: string[] = []
  /** Whether each lookup read the login shell's PATH. */
  const shells: boolean[] = []
  const counted: string[][] = []
  /** Each home Codex was looked up in, whether its skill was there then, and how many changes Claude Code's plugin had
   *  run by then. */
  const codexLooked: Array<[string, boolean, number]> = []
  const codexShells: boolean[] = []
  const logs: string[] = []
  const pluginStates: string[] = []
  const versions: string[] = []
  const clock = { at: 0 }
  const deps: DialSetupDeps = {
    dataDir,
    platform: 'darwin',
    uid: process.getuid!(),
    claudeHome,
    codexHome,
    adopted: () => ({ claude: [], codex: state.adopted }),
    // No Claude agent of Harness's: Claude Code's skill follows its plugin alone.
    claudeAgents: () => 'none',
    removed: () => readRemoved(dataDir),
    now: () => clock.at,
    count: (engine, kind, reason) => { counted.push(reason === undefined ? [engine, kind] : [engine, kind, reason]) },
    log: (line) => { logs.push(line) },
    claude: async (home, shell) => {
      looked.push(home)
      shells.push(shell)
      return state.found ? fakeIn(home).run : null
    },
    codex: async (home, shell) => {
      codexLooked.push([home, hasSkill(home), fake.writes().length])
      codexShells.push(shell)
      return state.codex ? codexIn(home).run : null
    },
    orcaClaude: () => state.orca,
    codexTurns: async () => state.turns,
    codexPluginState: (pluginState) => { pluginStates.push(pluginState) },
    codexVersion: (version) => { versions.push(version) },
    claudePlugin: { folder: join(dataDir, 'claude-marketplace'), files: () => FILES },
    version: '0.6.59',
    temporary: { roots: [], ignoreCase: false },
    accountDial: () => false,
    ...over,
  }
  return { dataDir, claudeHome, codexHome, fake, fakeIn, codexIn, state, looked, shells, counted, codexLooked, codexShells, logs, pluginStates, versions, clock, setup: createDialSetup(deps) }
}

/** Each command in [dataDir]'s record as one that ended by itself: its pid, a process of this spec's that is over, is the
 *  answer. */
function endRecorded(dataDir: string): number {
  const file = join(dataDir, 'engine-runs.json')
  const { pid } = spawnSync(process.execPath, ['-e', ''])
  writeFileSync(file, JSON.stringify((JSON.parse(readFileSync(file, 'utf8')) as object[]).map((entry) => ({ ...entry, pid, start: '' }))))
  return pid
}

describe('createDialSetup', () => {
  it('the first attach sets Codex\'s homes up and installs the plugin, and Claude Code\'s skill follows in the same moment', async () => {
    const r = rig()

    await r.setup.attached()

    expect(hasSkill(r.codexHome)).toBe(true)
    expect(r.fake.writes()).toEqual([add(r.dataDir), INSTALL])
    expect(readFileSync(join(r.dataDir, 'claude-marketplace', '.claude-plugin', 'marketplace.json'), 'utf8')).toBe(FILES.files['.claude-plugin/marketplace.json'])
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir)).toMatchObject({ dial: true, plugin: '0.6.59' })
    // The plugin goes into the Claude Code home whose settings the homes read.
    expect(r.looked).toEqual([r.claudeHome])
    // One Claude Code setup: the plugin's, which its skill follows.
    expect(r.counted).toEqual([['codex', 'set up'], ['claude', 'set up']])
  })

  it('sets Claude Code and Codex up on a computer whose account has a dial', async () => {
    const r = rig()
    await r.setup.started()
    expect(r.looked).toEqual([])

    await r.setup.accountDialSeen()

    expect(hasSkill(r.codexHome)).toBe(true)
    expect(r.fake.writes()).toEqual([add(r.dataDir), INSTALL])
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    // As an attach's: the login shell's PATH at once.
    expect(r.shells).toEqual([true])
    expect(readSetup(r.dataDir)).toMatchObject({ dial: false, accountDial: true, plugin: '0.6.59' })
    // The editor extensions and the app plugins stay with a dial attached here.
    expect(r.setup.vscode()).toEqual({ dial: false })
    expect(r.setup.orca()).toEqual({ dial: false })

    // A start that finds the account's dial now sets up too.
    const start = rig({ accountDial: () => true })
    await start.setup.started()
    expect(hasSkill(start.codexHome)).toBe(true)
    expect(start.fake.writes()).toEqual([add(start.dataDir), INSTALL])
    expect(readSetup(start.dataDir)).toMatchObject({ dial: false, accountDial: true })
  })

  // The list's dials change as computers plug theirs in and out: once marked, that is no first moment (final review).
  it('reads no login shell again when the account\'s dial is seen once more', async () => {
    const r = rig()
    await r.setup.accountDialSeen()
    expect(r.shells).toEqual([true])
    expect(r.codexShells).toEqual([true])

    await r.setup.accountDialSeen()

    expect(r.shells).toEqual([true])
    expect(r.codexShells).toEqual([true])
  })

  it('a computer that never had a dial gets nothing, and claude is not looked for', async () => {
    const r = rig()

    await r.setup.started()
    await r.setup.scanned([ownerIn(folder())])

    for (const home of [r.claudeHome, r.codexHome]) expect(existsSync(join(home, 'skills'))).toBe(false)
    expect(existsSync(join(r.dataDir, DIAL_SETUP_FILE))).toBe(false)
    expect(r.looked).toEqual([])
  })

  it('claude appearing later is set up at the next scan', async () => {
    const r = rig()
    r.state.found = false
    await r.setup.attached()
    expect(r.looked).toHaveLength(1)
    expect(readSetup(r.dataDir).plugin).toBeUndefined()

    // Claude Code installed since: no hour waited, as nothing failed.
    r.state.found = true
    await r.setup.scanned([])

    expect(r.fake.writes()).toEqual([add(r.dataDir), INSTALL])
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).plugin).toBe('0.6.59')
  })

  it('a plugin uninstalled through /plugin is not installed again, and its skill goes', async () => {
    const r = rig()
    await r.setup.attached()
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)

    writeFileSync(join(r.claudeHome, 'settings.json'), JSON.stringify({ enabledPlugins: {} }))
    // A minute on, once the core's none has held: before, Claude Code's answer is not known yet.
    r.clock.at = 60_000
    await r.setup.scanned([])
    await r.setup.attached()
    await r.setup.started()

    expect(skillGone(r.claudeHome)).toBe(true)
    expect(r.fake.writes()).toEqual([add(r.dataDir), INSTALL])
    expect(hasSkill(r.codexHome)).toBe(true)
  })

  it('disable, then a scan: nothing is written and nothing is run', async () => {
    const r = rig()
    const other = folder()
    await r.setup.attached()
    await r.setup.scanned([ownerIn(other)])
    // `harness device claude disable` and `harness device codex disable`, as the command leaves things: each removal
    // marked, the plugin uninstalled and every copy of the skill taken out.
    writeRemoved(r.dataDir, 'claude', true)
    writeRemoved(r.dataDir, 'codex', true)
    await r.fake.run(UNINSTALL.split(' '), 15_000)
    for (const home of [r.claudeHome, r.codexHome, other]) removeSkill(join(home, 'skills'))
    const [calls, looked] = [r.fake.calls.length, r.looked.length]

    await r.setup.scanned([ownerIn(other)])
    await r.setup.attached()
    await r.setup.scanned([ownerIn(other), ownerIn(folder())])

    for (const home of [r.claudeHome, r.codexHome, other]) expect(skillGone(home)).toBe(true)
    expect(r.fake.calls).toHaveLength(calls)
    expect(r.looked).toHaveLength(looked)
  })

  it('enable after a removal: the next scan writes Codex\'s other homes again', async () => {
    const r = rig()
    const other = folder()
    await r.setup.attached()
    await r.setup.scanned([ownerIn(other)])
    writeRemoved(r.dataDir, 'codex', true)
    await r.setup.scanned([ownerIn(other)])
    expect(hasSkill(other)).toBe(false)
    expect(readSetup(r.dataDir).homes.codex).toEqual([])

    // `harness device codex enable`: the removal cleared.
    writeRemoved(r.dataDir, 'codex', false)
    await r.setup.scanned([ownerIn(other)])

    expect(hasSkill(r.codexHome)).toBe(true)
    expect(hasSkill(other)).toBe(true)
  })

  it('a failed install is tried again no sooner than an hour later', async () => {
    const r = rig()
    r.fake.fail.push(INSTALL)
    await r.setup.attached()
    expect(r.counted).toContainEqual(['claude', 'failed', 'install · exit 1'])
    const calls = r.fake.calls.length

    // Neither an attach nor a scan within the hour runs `claude`.
    r.clock.at = HOUR / 2
    await r.setup.attached()
    r.clock.at = HOUR - 1
    await r.setup.scanned([])
    expect(r.fake.calls).toHaveLength(calls)

    r.fake.fail.length = 0
    r.clock.at = HOUR
    await r.setup.scanned([])

    expect(r.fake.writes().filter((call) => call === INSTALL)).toHaveLength(2)
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).plugin).toBe('0.6.59')
  })

  it('the Orca step uses the home setup\'s record and the command\'s', async () => {
    const r = rig()
    const [a, b, c] = [folder(), folder(), folder()].map((home) => realpathSync(home))
    // c turned on by an earlier run of the devices, b by `harness device claude enable`.
    writeSetup(r.dataDir, { dial: false, homes: { claude: [], codex: [] }, pluginHomes: [c] })
    writePluginHomes(r.dataDir, [b])
    r.state.orca = { homes: [a, b, c], answered: true }

    await r.setup.attached()

    // After the default home's install, which turned its plugin on: Orca homes follow it.
    expect(r.looked).toEqual([r.claudeHome, a])
    expect(r.fakeIn(a).writes()).toEqual([ENABLE])
    expect(readSetup(r.dataDir).pluginHomes).toEqual([c, a])
  })

  it('the VS Code extension\'s version is kept in the same record, beside the dial, the plugin and the homes', async () => {
    const r = rig()
    // Not read yet: nothing is known, so nothing is written over the record.
    expect(r.setup.vscode()).toBeUndefined()
    await r.setup.started()
    expect(r.setup.vscode()).toEqual({ dial: false })
    await r.setup.attached()

    expect(r.setup.recordVscode('0.6.60')).toBe(true)

    expect(r.setup.vscode()).toEqual({ dial: true, version: '0.6.60' })
    expect(readSetup(r.dataDir)).toMatchObject({ dial: true, plugin: '0.6.59', vscode: '0.6.60', homes: { codex: [expect.any(String)] } })
    // A version a read would drop is not saved, and the one before stays.
    expect(r.setup.recordVscode('0.6.61 beta')).toBe(false)
    expect(r.setup.vscode()).toEqual({ dial: true, version: '0.6.60' })
    expect(readSetup(r.dataDir).vscode).toBe('0.6.60')
  })

  it('Cursor\'s version is recorded beside VS Code\'s, and each save keeps the other', async () => {
    const r = rig()
    await r.setup.attached()
    expect(r.setup.cursor()).toEqual({ dial: true })
    expect(r.setup.recordVscode('0.6.60')).toBe(true)
    expect(r.setup.recordCursor('0.6.61')).toBe(true)
    expect(r.setup.cursor()).toEqual({ dial: true, version: '0.6.61' })
    expect(r.setup.vscode()).toEqual({ dial: true, version: '0.6.60' })
    expect(readSetup(r.dataDir)).toMatchObject({ vscode: '0.6.60', cursor: '0.6.61' })
    // A version a read would drop is not saved, and the one before stays.
    expect(r.setup.recordCursor('0.6.62 beta')).toBe(false)
    expect(r.setup.cursor()).toEqual({ dial: true, version: '0.6.61' })
    expect(readSetup(r.dataDir)).toMatchObject({ vscode: '0.6.60', cursor: '0.6.61' })
  })

  it('Orca\'s versions pass through the dial setup\'s record', async () => {
    const r = rig()
    expect(r.setup.orca()).toBeUndefined()
    await r.setup.attached()
    expect(r.setup.orca()).toEqual({ dial: true })
    expect(r.setup.recordCursor('0.6.61')).toBe(true)

    expect(r.setup.recordOrca('0.6.70')).toBe(true)
    expect(r.setup.recordOrcaHeld('0.6.71')).toBe(true)

    expect(r.setup.orca()).toEqual({ dial: true, version: '0.6.70', held: '0.6.71' })
    expect(r.setup.cursor()).toEqual({ dial: true, version: '0.6.61' })
    expect(readSetup(r.dataDir)).toMatchObject({ dial: true, plugin: '0.6.59', cursor: '0.6.61', orca: '0.6.70', orcaHeld: '0.6.71' })
    // A version a read would drop is not saved, and the ones before stay.
    expect(r.setup.recordOrca('0.6.72 beta')).toBe(false)
    expect(r.setup.recordOrcaHeld('0.6.72 beta')).toBe(false)
    expect(r.setup.orca()).toEqual({ dial: true, version: '0.6.70', held: '0.6.71' })
    expect(readSetup(r.dataDir)).toMatchObject({ orca: '0.6.70', orcaHeld: '0.6.71' })
  })

  it('a record that could not be read leaves the VS Code extension\'s part not known', async () => {
    const r = rig()
    const file = join(r.dataDir, DIAL_SETUP_FILE)
    writeFileSync(file, JSON.stringify({ dial: true, vscode: '0.6.60' }))
    // Stands for any read error: EACCES, EIO, EMFILE.
    chmodSync(file, 0o000)
    await r.setup.started()
    await r.setup.attached()
    expect(r.setup.vscode()).toBeUndefined()
  })

  it('an attach reads the login shell\'s PATH at once, and the scans between read it at most every ten minutes', async () => {
    const r = rig()
    r.state.found = false
    await r.setup.attached()
    r.clock.at = 60_000
    await r.setup.scanned([])
    r.clock.at = 120_000
    await r.setup.attached()
    r.clock.at = 120_000 + 600_000
    await r.setup.scanned([])

    expect(r.shells).toEqual([true, false, true, true])
  })

  it('a moment runs the Codex plugin\'s pass after the homes and Claude Code\'s plugin, over the Codex homes the skill setup served, from the same marketplace folder', async () => {
    const r = rig()
    const [adopted, scanned] = [folder(), folder()]
    r.state.adopted = [adopted]
    r.state.codex = true

    await r.setup.attached()
    await r.setup.scanned([ownerIn(scanned)])

    const served = [r.codexHome, adopted, scanned].map((home) => realpathSync(home))
    // Each looked up by its real path once its skill is written and Claude Code's plugin is installed.
    expect(r.codexLooked).toEqual(served.map((home) => [home, true, 2]))
    // Each pass reads Codex's version through its last lookup, and this fake names no binary whose answer is kept.
    for (const [at, home] of served.entries()) {
      expect(r.codexIn(home).calls).toEqual(['--version', add(r.dataDir), ...at === 0 ? [] : ['--version']])
    }
    expect(r.logs.filter((line) => line.startsWith('[device] codex plugin · codex'))).toEqual(served.map(() => '[device] codex plugin · codex · failed · marketplace · exit 1'))
    expect(r.logs.at(-1)).toMatch(/^\[device\] codex plugin · day \d{4}-\d\d-\d\d · codex set up 0 updated 0 failed 3 left removed 0 untrusted 0 skipped 0$/)
    // The homes' own tally holds no line of the plugin's: the default and adopted homes, Claude Code's, then the scan's.
    expect(r.counted).toEqual([['codex', 'set up'], ['codex', 'set up'], ['claude', 'set up'], ['codex', 'set up']])
  })

  it('a temporary home recorded at an older version, then scanned, runs no codex', async () => {
    const root = realpathSync(folder())
    const home = join(root, 'codex')
    const skills = join(home, 'skills')
    mkdirSync(skills, { recursive: true })
    const r = rig({ temporary: { roots: [root], ignoreCase: false } })
    writeSetup(r.dataDir, { dial: true, homes: { claude: [], codex: [skills] }, pluginHomes: [], codexPlugin: { [home]: '0.6.58' } })
    r.state.codex = true

    await r.setup.started()
    await r.setup.scanned([ownerIn(home)])

    const looked = r.codexLooked.map(([at]) => at)
    expect(looked).not.toContain(home)
    expect(looked).toContain(realpathSync(r.codexHome))
    expect(r.codexIn(home).calls).toEqual([])
    expect(readSetup(r.dataDir).codexPlugin?.[home]).toBe('0.6.58')
  })

  it('an attach looks Codex up with the login shell\'s PATH, and the scans between at most every ten minutes', async () => {
    const r = rig()
    await r.setup.attached()
    r.clock.at = 60_000
    await r.setup.scanned([])
    r.clock.at = 120_000
    await r.setup.attached()
    r.clock.at = 120_000 + 600_000
    await r.setup.scanned([])

    expect(r.codexShells).toEqual([true, false, true, true])
  })

  /** A rig whose Codex home was set up at this version from Harness's marketplace, its installed folder another than the
   *  carried copy: a re-check looks Codex up there to bring it current, so the lookups count the re-checks that ran. */
  function rechecking() {
    const r = rig()
    const root = installedRoot(r.codexHome)
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'README.md'), 'fixture\n')
    const marketplace = `[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(join(r.dataDir, 'claude-marketplace'))}\n`
    writeFileSync(join(r.codexHome, 'config.toml'), `${marketplace}[plugins."${DIAL_PLUGIN_ID}"]\nenabled = true\n`)
    writeSetup(r.dataDir, {
      dial: true, plugin: '0.6.59', homes: { claude: [], codex: [] }, pluginHomes: [], codexPlugin: { [realpathSync(r.codexHome)]: '0.6.59' },
    })
    const home = realpathSync(r.codexHome)
    return { ...r, rechecked: () => r.codexLooked.filter(([at]) => at === home).length }
  }

  it('Codex\'s re-check waits while a command of Codex runs in the data folder\'s record, not while one of Claude Code does', async () => {
    const codex = rechecking()
    const ended = recordRunning(codex.dataDir, { engine: 'codex', words: 'plugin list', inTime: true })
    await codex.setup.started()
    expect(codex.rechecked()).toBe(0)
    // It runs again once that command ends, with no moment of its own.
    ended()
    await vi.waitFor(() => { expect(codex.rechecked()).toBe(1) }, { timeout: 5_000 })

    const claude = rechecking()
    recordRunning(claude.dataDir, { engine: 'claude', words: 'plugin list', inTime: true })
    await claude.setup.started()
    expect(claude.rechecked()).toBe(1)
  })

  it.skipIf(process.getuid?.() === 0)('Codex\'s re-check waits while the record cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = rechecking()
    const file = join(r.dataDir, 'engine-runs.json')
    writeFileSync(file, '[]')
    chmodSync(file, 0)
    await r.setup.attached()
    expect(r.rechecked()).toBe(0)
    chmodSync(file, 0o600)
    await r.setup.scanned([])
    expect(r.rechecked()).toBe(1)
    warn.mockRestore()
  })

  it('a home whose plugin differs waits while the table lists a Codex, and is brought current once none is listed', async () => {
    const r = rechecking()
    r.state.codex = true
    const codex = r.codexIn(realpathSync(r.codexHome))
    setProcessTableSource(async () => [...NO_CODEX, processRow(200, 'codex')])
    await r.setup.attached()
    expect(codex.calls).not.toContain(ADD)
    expect(r.logs).toContain(WAITS)

    setProcessTableSource(async () => NO_CODEX)
    await r.setup.scanned([])
    // The fake refuses it, which is counted as any failed add.
    expect(codex.calls).toContain(ADD)
    expect(r.logs).toContain('[device] codex plugin · codex · failed · install · exit 1')
  })

  it('a home whose plugin differs waits out the start\'s grace with only the managed daemon, then is brought current', async () => {
    const r = rechecking()
    r.state.codex = true
    const codex = r.codexIn(realpathSync(r.codexHome))
    setProcessTableSource(async () => [...NO_CODEX, ...DAEMON_ROWS])
    await r.setup.attached()
    expect(codex.calls).not.toContain(ADD)
    expect(r.logs).toContain(TURN_WAITS)

    r.clock.at = TURN_GRACE_MS
    await r.setup.scanned([])
    // The fake refuses it, which is counted as any failed add.
    expect(codex.calls).toContain(ADD)
    expect(r.logs).toContain('[device] codex plugin · codex · failed · install · exit 1')
  })

  it('with only the managed daemon and a Codex turn the devices know, the swap waits as a codex turn', async () => {
    const r = rechecking()
    r.state.codex = true
    r.state.turns = [60_000]
    r.clock.at = TURN_GRACE_MS
    setProcessTableSource(async () => [...NO_CODEX, ...DAEMON_ROWS])
    await r.setup.attached()
    await r.setup.scanned([])
    expect(r.codexIn(realpathSync(r.codexHome)).calls).not.toContain(ADD)
    expect(r.logs.filter((line) => line.startsWith('[device] codex plugin · update'))).toEqual([TURN_WAITS])
  })

  it('a pass tells the Codex home\'s plugin state', async () => {
    const r = rig()
    r.state.codex = true
    await r.setup.attached()
    // The fake refuses every change: its home's setup failed.
    expect(r.logs).toContain('[device] codex plugin · codex · failed · marketplace · exit 1')
    expect(r.pluginStates).toEqual(['failed'])
  })

  it('a pass tells the Codex version its step read', async () => {
    const r = rig()
    r.state.codex = true
    await r.setup.attached()
    // The fake answers codex-cli 0.172.0, MIN_CODEX.
    expect(r.versions).toEqual(['known'])
  })

  it('a process table that cannot be read waits', async () => {
    const r = rechecking()
    r.state.codex = true
    setProcessTableSource(async () => null)
    await r.setup.attached()
    await r.setup.scanned([])
    expect(r.codexIn(realpathSync(r.codexHome)).calls).not.toContain(ADD)
    expect(r.logs).toContain(WAITS)
  })

  it('a left command that Codex\'s re-check finds ended is said in the log', async () => {
    const r = rechecking()
    recordRunning(r.dataDir, { engine: 'codex', words: 'plugin add', minutes: 12 })
    const pid = endRecorded(r.dataDir)
    const look = vi.spyOn(engineCommand, 'watchLeftCommands')
    onTestFinished(() => { look.mockRestore() })
    await r.setup.attached()
    // The setup's own look, which it does not wait for, may be the one that takes the entry out: it says "ended after"
    // only once the record is written empty, and a re-check that reads it empty then ends the pass before it (#4871).
    await Promise.all(look.mock.results.map(({ value }) => value as Promise<void>))
    expect(r.logs).toContain(`[engine] codex plugin add ended after 12 minutes · pid ${pid}`)
    expect(JSON.parse(readFileSync(join(r.dataDir, 'engine-runs.json'), 'utf8'))).toEqual([])
  })

  describe('the devices\' look at the commands that were left', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      vi.spyOn(engineCommand, 'watchLeftCommands')
    })
    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
    })
    /** Each look [setup] asked for, done. */
    const looks = () => Promise.all(vi.mocked(engineCommand.watchLeftCommands).mock.results.map(({ value }) => value as Promise<void>))
    const looked = () => vi.mocked(engineCommand.watchLeftCommands).mock.calls.length
    /** No vi.waitFor: it turns the fake clock by itself. */
    async function timers(count: number): Promise<void> {
      for (const giveUp = Date.now() + 20_000; vi.getTimerCount() !== count;) {
        if (Date.now() > giveUp) throw new Error(`not in time: ${count} timers`)
        await sleep(5)
      }
    }

    it('with one left: at the start, and then each minute until it is gone', async () => {
      const r = rig()
      const ended = recordRunning(r.dataDir, { engine: 'codex', words: 'plugin add' })
      await r.setup.started()
      expect(looked()).toBe(1)
      await looks()
      expect(vi.getTimerCount()).toBe(1)
      for (let minute = 0; minute < 2; minute++) {
        vi.advanceTimersByTime(59_999)
        expect(vi.getTimerCount()).toBe(1)
        vi.advanceTimersByTime(1)
        expect(vi.getTimerCount()).toBe(0)
        await timers(1)
      }
      ended()
      vi.advanceTimersByTime(60_000)
      // That look has nothing to ask of a process.
      await new Promise((done) => { setImmediate(() => setImmediate(done)) })
      expect(vi.getTimerCount()).toBe(0)
    })

    it('with none: once a moment, and no timer', async () => {
      const r = rig()
      await r.setup.started()
      await r.setup.attached()
      await r.setup.scanned([])
      await looks()
      expect(looked()).toBe(3)
      expect(vi.getTimerCount()).toBe(0)
    })

    // `harness device ...`'s and the connectors', which nothing tells the devices of.
    it.each<[string, (setup: DialSetup) => Promise<void>]>([
      ['an attach', (setup) => setup.attached()],
      ['a scan', (setup) => setup.scanned([])],
    ])('with one that another process left since: from %s on, with one timer, and said once it is found ended', async (_moment, moment) => {
      const r = rig()
      await r.setup.started()
      await looks()
      recordRunning(r.dataDir, { engine: 'codex', words: 'plugin add', minutes: 12 })
      for (let each = 0; each < 2; each++) {
        await moment(r.setup)
        await looks()
        expect(vi.getTimerCount()).toBe(1)
      }
      const pid = endRecorded(r.dataDir)
      await moment(r.setup)
      await looks()
      expect(r.logs).toContain(`[engine] codex plugin add ended after 12 minutes · pid ${pid}`)
    })

    it('is not waited for', async () => {
      vi.mocked(engineCommand.watchLeftCommands).mockReturnValueOnce(new Promise(() => {}))
      const r = rig()
      await r.setup.started()
      expect(looked()).toBe(1)
    })
  })
})
