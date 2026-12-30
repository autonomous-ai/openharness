/**
 * A restart into another home. Before anything is held: who it refuses, what it writes in the new home, and the two
 * launches it hands on. The launches are the product's own (inspection, overrides, hooks), over throwaway homes; only
 * the engine's executable and its login shell's environment are given here. Then the hold, its two tries and what each end
 * leaves, over the product's own registry, gate, pane swap and archive: only the pane, its processes and the idle reading
 * are given.
 */
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountOf } from '../../accounts/choices.js'
import type { Account } from '../../accounts/types.js'
import { ResumePreparationError } from '../../engines/facets/resumeRepair.js'
import { inspectNativeLaunch } from '../../engines/nativeLaunch.js'
import { startHookServer } from '../../hookServer.js'
import { harnessPath } from '../../config/harnessHome.js'
import { LINKED_FILE, listedHomeOr } from '../../lib/claudeHomes.js'
import { linkClaudeProfile } from '../../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../../lib/codexHomes.js'
import { linkCodexProfile } from '../../lib/codexProfiles.js'
import { confirmHomes } from '../../lib/engineHomes.js'
import { checkFolderAgain, createFolderCheck, FOLDER_BOUND_MS } from '../../lib/folderCheck.js'
import { readHookCredential } from '../../lib/hookAuth.js'
import { HOLD_WAIT_MS, MoveGate, type HoldRefusal } from '../../lib/hostMove/gate.js'
import { setAgentSignaller } from '../../lib/processSignals.js'
import { paneServers } from '../../lib/paneServers.js'
import { registry, type ProcessIdentity, type RegisteredSession } from '../../lib/registry.js'
import type { RestartAgentDeps, RestartAgentReply } from '../../lib/restartAgent.js'
import { createRetainExitedSession } from '../../lib/retainExitedSession.js'
import { stoppedAgents } from '../../lib/stoppedAgents.js'
import { SessionInputController } from '../../lib/sessionInput.js'
import type { RestartTarget } from '../../lib/terminalBackend.js'
import type { TerminalPaneRead } from '../../lib/terminalTypes.js'
import { readInlineScreen } from '../../testing/inlineScreen.js'
import { inlineSubmission } from '../../testing/inlineSubmission.js'
import { SPELLINGS, spelled } from '../../testing/otherSpelling.js'
import { createConnectorsLink, SYNC_WAIT_MS } from '../connectorsLink.js'
import { createEngineHooks } from '../engines/hooks.js'
import { createServiceLinks } from '../serviceLinks.js'
import type { CloseActivity } from '../../lib/closeAgentService.js'
import { EngineReadError } from '../../engines/worker/protocol.js'
import { RESTART_WAIT_MS } from '../../engines/worker/restartProtocol.js'
import { createLaunchHelpers, type LaunchHelperDeps } from './launch.js'
import { createHomeRestart, HOME_RESTART_MS, homeRefusal, defaultHome as standardHome, inItsHome, parseHomeAsk, prepareHomeRestart, type HomeAsk, type HomeLaunchDeps, type HomeRestartDeps } from './restartHome.js'
import { createPaneSwap } from './swap.js'

type Engine = 'claude' | 'codex'

/** [unread]: the login shell's environment can't be read now. */
const fixture = vi.hoisted(() => ({ environment: {} as Record<string, string>, unread: false, help: '', identity: 0, touched: [] as string[] }))
/** The pane's engine and the computer's processes, as every probe reads them. [unreadable]: none can be read. */
const computer = vi.hoisted(() => ({ engine: null as import('../../lib/registry.js').ProcessIdentity | null,
  processes: [] as import('../../lib/registry.js').ProcessIdentity[], unreadable: false }))
/** [wait]: waited for by each registry write before its file is opened. [flushing]: another program's write, as a
 *  preparation waits on the disk. */
const disk = vi.hoisted(() => ({ wait: undefined as undefined | (() => Promise<void>), flushing: undefined as undefined | (() => void) }))
vi.mock('../../lib/paneEngineProcess.js', async (original) => ({
  ...await original<object>(),
  resolvePaneEngineProcess: async () => computer.unreadable ? null : computer.engine,
  lookupPaneEngineProcess: async () => !computer.unreadable && computer.engine ? { ok: true, identity: computer.engine }
    : { ok: false, unknown: computer.unreadable, reason: 'fixture' },
}))
vi.mock('../../lib/processTable.js', async (original) => ({
  ...await original<object>(),
  processRows: async () => computer.unreadable ? null : computer.processes.map((process) => ({ ...process, parentPid: 1, args: '' })),
}))
// A disk flush is a full drive flush on macOS: a loaded machine takes the registry's write past the product's 5 s.
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    if (/registry\.json\..*\.tmp$/.test(String(args[0]))) await disk.wait?.()
    return Object.assign(await actual.open(...args), { sync: async () => {} })
  } }
})
vi.mock('../../engines/kit/launchExecutable.js', async (original) => ({
  ...await original<object>(),
  launchEnvironment: async () => fixture.unread ? null : { ...fixture.environment },
  captureLaunchExecutable: async () => ({ state: 'ready', executable: { command: '/fixture/bin/engine', identity: `engine-${fixture.identity}`, current: () => true },
    environment: { ...fixture.environment } }),
}))
vi.mock('node:child_process', async (original) => ({
  ...await original<object>(),
  execFile: (_file: string, args: string[], _options: object, done: (error: unknown, stdout: string, stderr: string) => void) => {
    setImmediate(() => done(null, args[0] === '--version' ? '2.1.351 (Claude Code)\n' : fixture.help, ''))
    return { exitCode: 0, signalCode: null, stdin: { end() {}, destroy() {} }, stdout: { destroy() {} }, stderr: { destroy() {} }, kill() {} }
  },
}))
// Every synchronous call these two make on a path, for the home that must not be touched.
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  const seen = <T extends (...args: never[]) => unknown>(call: T): T =>
    Object.assign((...args: Parameters<T>) => { fixture.touched.push(String(args[0])); return call(...args) }, call) as unknown as T
  return { ...actual, fsyncSync: () => {}, statSync: seen(actual.statSync), realpathSync: Object.assign(seen(actual.realpathSync), { native: seen(actual.realpathSync.native) }) }
})
vi.mock('../../lib/folderCheck.js', async (original) => {
  const actual = await original<typeof import('../../lib/folderCheck.js')>()
  return { ...actual, checkFolderAgain: vi.fn(actual.checkFolderAgain) }
})
// A disk flush is a full drive flush on macOS: a loaded machine takes a preparation past the product's 5 s.
vi.mock('../../engines/kit/nativeHookFiles.js', async (original) => {
  const actual = await original<typeof import('../../engines/kit/nativeHookFiles.js')>()
  return { ...actual, runHookPreparation: (...[files, work, options]: Parameters<typeof actual.runHookPreparation>) =>
    actual.runHookPreparation(files, (attempt) => work({ ...attempt, flush: (fd) => { disk.flushing?.(); return attempt.flush(fd) } }), { ...options, timeoutMs: 30_000 }) }
})

const ID = '0199a213-81c0-7800-8aa1-bbab2a035a53'
const PLACE = { claude: join('projects', '-work', `${ID}.jsonl`), codex: join('sessions', '2026', '12', '18', `rollout-2026-12-18T10-00-00-${ID}.jsonl`) }
const HOOKS = { claude: 'settings.json', codex: 'hooks.json' }
const VARIABLE = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' }
const TEXT = '{"type":"user"}\n'
const BYTES = Buffer.byteLength(TEXT)

let root: string
/** The order of what was asked of the steps around it. */
let calls: string[]
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'restart-home-')))
  calls = []
  mkdirSync(join(root, 'home')); mkdirSync(join(root, 'work'))
  fixture.environment = { HOME: join(root, 'home'), PATH: '/fixture/bin' }
  fixture.help = '--permission-mode --dangerously-skip-permissions --approve-for-me --no-daemon'
  fixture.identity++; fixture.touched = []; fixture.unread = false
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // kill(pid, 0), which checkPidRuntime asks before the table: a process the fixture computer runs exists, even while
  // its table cannot be read; any other pid is this machine's.
  const kill = process.kill.bind(process)
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) =>
    signal === 0 && computer.processes.some((process) => process.pid === pid) || kill(pid, signal))
})
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks(); vi.mocked(checkFolderAgain).mockReset()
  rmSync(root, { recursive: true, force: true })
  rmSync(LINKED_FILE, { force: true })
  rmSync(CODEX_LINKED, { force: true })
})

/** A home of [engine] that has the conversation, [text] long. */
function home(engine: Engine, name: string, text: string | null = TEXT): string {
  const folder = join(root, name)
  mkdirSync(folder, { recursive: true })
  if (text !== null) { mkdirSync(dirname(join(folder, PLACE[engine])), { recursive: true }); writeFileSync(join(folder, PLACE[engine]), text) }
  return folder
}
const link = (to: string, name: string): string => { const path = join(root, name); symlinkSync(to, path, 'junction'); return path }
/** Every file and link under [folder] with its bytes. */
function contents(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' }).sort().map((name) => {
    const path = join(folder, name), info = lstatSync(path)
    return `${name} ${info.isSymbolicLink() ? readlinkSync(path) : info.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : ''}`
  })
}
const hooked = (engine: Engine, folder: string): boolean =>
  existsSync(join(folder, HOOKS[engine])) && readFileSync(join(folder, HOOKS[engine]), 'utf8').includes('notify.mjs')

/** A row of [engine] in [folder], or in the default home. */
function row(engine: Engine, folder: string | null, over: Partial<RegisteredSession> = {}): RegisteredSession {
  const at = folder ?? join(root, 'home', `.${engine}`)
  return { agentId: 'agent-1', sessionId: ID, engine, cwd: join(root, 'work'), permissionMode: 'auto', launch: { state: 'ready' },
    ...(engine === 'codex' ? { codexHome: folder } : { claudeHome: folder }), transcriptPath: join(at, PLACE[engine]), ...over } as RegisteredSession
}
const ask = (to: string | null, over: Partial<HomeAsk> = {}): HomeAsk => ({ home: to, sessionId: ID, transcriptBytes: BYTES, ...over })

/** [folder] as one of the homes the person added. */
const listed = async (folder: string): Promise<string> => { await linkClaudeProfile(folder); return folder }
/** A Claude Code the person started by hand, its home [typed] before its name: its row names none, and its conversation does. */
const byHand = (typed: string): RegisteredSession => row('claude', null, { transcriptPath: join(typed, PLACE.claude) })
/** The ways to write [folder]: the first is another path to it, which every disk has. */
const WAYS = ['a link', ...SPELLINGS] as const
const written = (folder: string, way: typeof WAYS[number]): string | null => way === 'a link' ? link(folder, 'another-path') : spelled(folder, way)
/** The folder of the account whose limit a stop of [session]'s agent is, of System default and [homes]: the choice and the
 *  switch start from it. Undefined: none, and nothing is offered. */
async function offeredFrom(session: RegisteredSession, homes: string[]): Promise<string | null | undefined> {
  const { engine } = session, accounts = [null, ...homes].map((folder) => ({ id: `${folder}`, engine, home: folder }) as Account)
  return (await accountOf(session, accounts, { home: join(root, 'home'), env: async () => ({}) }))?.home
}

/** The steps it asks, as core/main.ts gives them. [store]: the environment a harness from the Store launches with. */
function world({ port = 19_473, store, sync = async () => [], read }: { port?: number; store?: () => Record<string, string>
  sync?: HomeLaunchDeps['syncProfileHome']; /** The engine worker's restart read; with none, the engine has no worker of its own. */ read?: LaunchHelperDeps['readRunning'] } = {}) {
  const helpers = createLaunchHelpers({
    authority: () => () => true, prepareApiTools: () => {}, setGridLaunch: () => true, prepareResume: async () => ({ repairedItems: 0 }),
    readRunning: read ?? (async () => null), runningHosted: () => !!read,
    launchOverridesDeps: {
      machine: () => ({ hermesSystemManaged: false, opencodeMajor: null }), capabilities: async () => ({ sessionEnv: true }) as never,
      gridLaunch: async () => { throw Error('unexpected grid') }, writeGridConfigDir: async () => { throw Error('unexpected grid') },
      installCodexHooks: () => { throw Error('unexpected legacy hooks') }, native: async () => { throw Error('inspected twice') },
      prepareNative: (native, current, environment, clear) => native.prepareHooks(port, current, environment, clear),
      dshLaunch: async () => ({ ok: true, launch: { env: { HARNESS_DSH: 'autonomous/copper', ...store?.() }, args: [] } }) as never,
    },
  })
  return {
    native: vi.fn((engine, source) => inspectNativeLaunch(engine, source)) as unknown as HomeLaunchDeps['native'],
    relaunchOverrides: vi.fn(helpers.relaunchOverrides),
    downgradedPermission: vi.fn(helpers.downgradedPermission),
    askRunning: helpers.askRunning,
    liveBypassPermission: vi.fn(async () => false),
    syncProfileHome: vi.fn<HomeLaunchDeps['syncProfileHome']>(async (engine, folder) => { calls.push(`${engine} ${folder} ${hooked(engine, folder)}`); return sync(engine, folder) }),
  }
}
const always = () => true
async function prepared(...args: Parameters<typeof prepareHomeRestart>) {
  const result = await prepareHomeRestart(...args)
  if (!result.ok) throw Error(`${result.error} ${result.detail}`)
  return result
}

describe('the request', () => {
  const full = { agentId: 'agent-1', home: '/homes/b', sessionId: ID, transcriptBytes: 0 }
  // homeIsAbsolute takes a Windows drive on Windows.
  const absolute = process.platform === 'win32' ? 'C:\\homes\\b' : '/homes/b'

  it('is today\'s restart with no home, whatever else it names', () => {
    expect(parseHomeAsk({ agentId: 'agent-1' })).toEqual({ state: 'absent' })
    expect(parseHomeAsk({ agentId: 'agent-1', sessionId: 7, transcriptBytes: 'x' })).toEqual({ state: 'absent' })
  })

  it('takes a home or the default, with the conversation that was copied', () => {
    expect(parseHomeAsk({ ...full, home: absolute })).toEqual({ state: 'ok', ask: { home: absolute, sessionId: ID, transcriptBytes: 0 } })
    expect(parseHomeAsk({ ...full, home: null, transcriptBytes: 12, endBackground: 2 }))
      .toEqual({ state: 'ok', ask: { home: null, sessionId: ID, transcriptBytes: 12, endBackground: 2 } })
  })

  it.each([
    ['a relative home', { home: 'homes/b' }], ['an empty home', { home: '' }], ['a home that is no text', { home: 7 }],
    ['a home with a control character', { home: `${absolute}\n` }], ['a home too long for a path', { home: absolute + 'b'.repeat(4096) }],
    ['no session', { sessionId: undefined }], ['an empty session', { sessionId: '' }], ['a session too long for one', { sessionId: 's'.repeat(257) }],
    ['no size', { transcriptBytes: undefined }], ['a size below zero', { transcriptBytes: -1 }], ['half a byte', { transcriptBytes: 1.5 }],
    ['a size past a safe integer', { transcriptBytes: 2 ** 53 }], ['a yes with no count', { endBackground: true }],
    ['a count of none', { endBackground: 0 }], ['half a command', { endBackground: 1.5 }],
  ])('refuses %s', (_what, over) => {
    expect(parseHomeAsk({ ...full, home: absolute, ...over })).toEqual({ state: 'invalid', detail: expect.any(String) })
  })
})

describe.each(['claude', 'codex'] as const)('a %s restart into another home', (engine) => {
  const inHome = (folder: string | null) => engine === 'codex' ? { codexHome: folder } : { claudeHome: folder }

  it('hands on the launch in the new home and the one back in the old, with the hooks and connections of the new in place', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b'), session = row(engine, a), deps = world()
    const { into, back } = await prepared(deps, session, ask(b), always)

    expect(into.row).toEqual({ ...session, ...inHome(b), transcriptPath: join(b, PLACE[engine]) })
    expect(into.facts).toEqual({ home: b, transcriptPath: join(b, PLACE[engine]) })
    expect(into.overrides.env[VARIABLE[engine]]).toBe(b)
    expect(into.overrides.clearPaneEnv).toEqual([])
    expect(into.permission).toEqual({ permissionMode: 'auto', bypassPermission: true })
    expect(into.overrides.native!.ready!()).toBe(true)

    expect(back.row).toEqual(session)
    expect(back.facts).toEqual({ home: a, transcriptPath: join(a, PLACE[engine]) })
    expect(back.overrides.env[VARIABLE[engine]]).toBe(a)
    expect(back.overrides.clearPaneEnv).toEqual([])
    expect(back.overrides.native!.ready!()).toBe(true)
    expect(back.overrides.native!.token).not.toBe(into.overrides.native!.token)

    expect(hooked(engine, b)).toBe(true)
    expect(calls).toEqual([`${engine} ${b} true`])
  })

  it('goes to the machine\'s default home, whose connections every change keeps, and leaves a named one\'s variable out', async () => {
    const standard = home(engine, join('home', `.${engine}`)), a = home(engine, 'a'), deps = world()
    const { into } = await prepared(deps, row(engine, a), ask(null), always)
    // A Codex row names its home, the default's too, as a create's does.
    expect(into.facts).toEqual({ home: engine === 'codex' ? standard : null, transcriptPath: join(standard, PLACE[engine]) })
    expect(into.row).toMatchObject(inHome(engine === 'codex' ? standard : null))
    expect(into.overrides.env[VARIABLE[engine]]).toBe(engine === 'codex' ? standard : undefined)
    expect(into.overrides.clearPaneEnv).toEqual(engine === 'codex' ? [] : ['CLAUDE_CONFIG_DIR'])
    expect(hooked(engine, standard)).toBe(true)
    expect(deps.syncProfileHome).not.toHaveBeenCalled()
  })

  it('leaves the default home, and the row as it was for the way back', async () => {
    home(engine, join('home', `.${engine}`))
    const b = home(engine, 'b'), session = row(engine, null)
    const { into, back } = await prepared(world(), session, ask(b), always)
    expect(into.facts).toEqual({ home: b, transcriptPath: join(b, PLACE[engine]) })
    expect(back.row).toEqual(session)
    expect(back.facts).toEqual({ home: null, transcriptPath: session.transcriptPath })
  })

  it('goes into a home reached through a link, named as the list spells it', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b'), listed = link(b, 'listed')
    const { into } = await prepared(world(), row(engine, a), ask(listed), always)
    expect(into.facts.home).toBe(listed)
    expect(into.overrides.env[VARIABLE[engine]]).toBe(listed)
    // Codex names its rollouts by its home's real path, Claude Code its transcripts by the text it was given.
    expect(into.facts.transcriptPath).toBe(join(engine === 'codex' ? b : listed, PLACE[engine]))
    expect(hooked(engine, b)).toBe(true)
  })

  it.each(['the link', 'its real path'])('leaves a home reached through a link, its transcript named by %s', async (by) => {
    const a = home(engine, 'a'), b = home(engine, 'b'), listed = link(a, 'listed')
    const session = row(engine, listed, { transcriptPath: join(by === 'the link' ? listed : a, PLACE[engine]) })
    const { into, back } = await prepared(world(), session, ask(b), always)
    expect(into.facts.transcriptPath).toBe(join(b, PLACE[engine]))
    expect(back.facts).toEqual({ home: listed, transcriptPath: session.transcriptPath })
    expect(back.overrides.env[VARIABLE[engine]]).toBe(listed)
  })

  // Started by hand, the engine names its conversation by the home as the person typed it. Codex's own hook names the home.
  it.for(WAYS)('leaves a home its transcript names by %s', async (way, { skip }) => {
    const a = await listed(home(engine, 'a')), b = home(engine, 'b'), typed = written(a, way)
    if (typed === null) return skip('this disk has no such name')
    const session = engine === 'claude' ? byHand(typed) : row(engine, a, { transcriptPath: join(typed, PLACE[engine]) })
    const { into, back } = await prepared(world(), session, ask(b), always)
    expect(into.facts.transcriptPath).toBe(join(b, PLACE[engine]))
    expect(back.facts).toEqual({ home: a, transcriptPath: session.transcriptPath })
    expect(back.overrides.env[VARIABLE[engine]]).toBe(a)
    expect(await offeredFrom(session, [a, b])).toBe(a)
  })

  it.for(WAYS)('leaves a home its transcript names by %s, whose conversations are kept elsewhere by a link', async (way, { skip }) => {
    const a = await listed(home(engine, 'a', null)), b = home(engine, 'b'), kept = home(engine, 'kept'), typed = written(a, way)
    if (typed === null) return skip('this disk has no such name')
    const [folder] = PLACE[engine].split(sep)
    symlinkSync(join(kept, folder!), join(a, folder!), 'junction')
    const session = engine === 'claude' ? byHand(typed) : row(engine, a, { transcriptPath: join(typed, PLACE[engine]) })
    const { into, back } = await prepared(world(), session, ask(b), always)
    expect(into.facts.transcriptPath).toBe(join(b, PLACE[engine]))
    expect(back.facts).toEqual({ home: a, transcriptPath: session.transcriptPath })
    expect(await offeredFrom(session, [a, b])).toBe(a)
  })

  describe('refuses, and writes nothing in the new home', () => {
    const refused = async (session: RegisteredSession, request: HomeAsk, error: string, deps = world()) => {
      const before = contents(root)
      expect(await prepareHomeRestart(deps, session, request, always)).toEqual({ ok: false, error, detail: expect.any(String) })
      expect(contents(root)).toEqual(before)
      expect(deps.relaunchOverrides).not.toHaveBeenCalled()
      expect(deps.syncProfileHome).not.toHaveBeenCalled()
    }

    it.each([
      ['a grid launch', { gridLaunch: { networkId: 'grid-1' } }], ['a grid it was found on', { grid: { baseUrl: 'https://grid.example' } }],
      ['no conversation', { sessionId: '' }], ['a conversation with no file', { transcriptPath: null }],
      ['a held launch', { launch: { state: 'held', service: 'native', detail: 'Waiting.' } }], ['another engine', { engine: 'pi' }],
    ])('%s', async (_what, over) => {
      const a = home(engine, 'a'), b = home(engine, 'b')
      await refused(row(engine, a, over as never), ask(b), 'HOME_UNSUPPORTED')
    })

    it('a transcript outside the sessions folder of its home', async () => {
      const a = home(engine, 'a'), b = home(engine, 'b')
      mkdirSync(join(root, 'elsewhere')); writeFileSync(join(root, 'elsewhere', `${ID}.jsonl`), TEXT)
      for (const own of [a, join(root, 'gone')]) {
        await refused(row(engine, own, { transcriptPath: join(root, 'elsewhere', `${ID}.jsonl`) }), ask(b), 'HOME_UNSUPPORTED')
      }
      await refused(row(engine, a, { transcriptPath: join(root, 'elsewhere', 'gone.jsonl') }), ask(b), 'HOME_UNSUPPORTED')
    })

    // What the service offers a switch for and what the core then does are one answer: no choice, and no tap that can't work.
    it.each<[string, (a: string, b: string) => RegisteredSession]>([
      ['in a home nobody added', () => row(engine, null, { transcriptPath: join(home(engine, 'stranger'), PLACE[engine]) })],
      ['in a home inside one that was added', (a) => row(engine, null, { transcriptPath: join(home(engine, join(relative(root, a), 'nested')), PLACE[engine]) })],
      ['in another home than its row names', (a, b) => row(engine, a, { transcriptPath: join(b, PLACE[engine]) })],
      ['beside the conversations of its home', (a) => row(engine, a, { transcriptPath: join(a, 'archived_sessions', `${ID}.jsonl`) })],
    ])('a conversation %s, and no switch is offered for it', async (_what, its) => {
      const a = await listed(home(engine, 'a')), b = home(engine, 'b'), c = home(engine, 'c'), session = its(a, b)
      expect(await offeredFrom(session, [a, b, c])).toBeUndefined()
      await refused(session, ask(c), 'HOME_UNSUPPORTED')
    })

    // Node gives a folder there the same number on its disk, and another real path.
    it.runIf(process.platform === 'darwin')('a conversation named through the Mac\'s data volume, and no switch is offered for it', async () => {
      const a = await listed(home(engine, 'a')), b = home(engine, 'b'), typed = join('/System/Volumes/Data', a)
      const session = engine === 'claude' ? byHand(typed) : row(engine, a, { transcriptPath: join(typed, PLACE[engine]) })
      expect(await offeredFrom(session, [a, b])).toBeUndefined()
      await refused(session, ask(b), 'HOME_UNSUPPORTED')
    })

    it('the home it already runs in, by its name, through a link, or as the default', async () => {
      const a = home(engine, 'a'), standard = home(engine, join('home', `.${engine}`))
      await refused(row(engine, a), ask(a), 'INVALID_HOME')
      await refused(row(engine, a), ask(link(a, 'listed')), 'INVALID_HOME')
      // Harness names the default on the Codex rows it makes: the same home all the same.
      await refused(row(engine, standard), ask(null), 'INVALID_HOME')
    })

    it('a conversation that is not there, of another size, or in no folder at all', async () => {
      const a = home(engine, 'a')
      await refused(row(engine, a), ask(home(engine, 'bare', null)), 'CONVERSATION_NOT_COPIED')
      await refused(row(engine, a), ask(home(engine, 'longer', `${TEXT}\n`)), 'CONVERSATION_NOT_COPIED')
      await refused(row(engine, a), ask(join(root, 'missing')), 'CONVERSATION_NOT_COPIED')
      expect(existsSync(join(root, 'missing'))).toBe(false)
    })

    it('another conversation, or one that went on since its copy', async () => {
      const a = home(engine, 'a'), b = home(engine, 'b'), session = row(engine, a)
      await refused(session, ask(b, { sessionId: 'another' }), 'AGENT_CHANGED')
      appendFileSync(session.transcriptPath!, TEXT)
      await refused(session, ask(b), 'AGENT_CHANGED')
    })

    it.each(['the one it leaves', 'the one it was going to', 'another'])('one on its way to a home already, whichever it is asked into: %s', async (to) => {
      const a = home(engine, 'a'), b = home(engine, 'b'), asked = { 'the one it leaves': a, 'the one it was going to': b }[to] ?? home(engine, 'c')
      const pending = { home: b, transcriptPath: join(b, PLACE[engine]) }
      for (const state of ['ready', 'starting'] as const) await refused(row(engine, a, { launch: { state, home: pending } }), ask(asked), 'AGENT_CHANGED')
    })

    it.each([0, 1])('an engine whose inspection %i is held', async (at) => {
      const a = home(engine, 'a'), b = home(engine, 'b'), deps = world(), held = { ok: false, error: 'NATIVE_LAUNCH_HELD', detail: 'Waiting.' } as const
      const inspect = vi.mocked(deps.native).getMockImplementation()!
      vi.mocked(deps.native).mockImplementation((...args) => vi.mocked(deps.native).mock.calls.length - 1 === at ? Promise.resolve(held as never) : inspect(...args))
      await refused(row(engine, a), ask(b), 'NATIVE_LAUNCH_HELD', deps)
    })

    it.each([0, 1])('an engine whose permission flags are not confirmed, launch %i', async (at) => {
      const a = home(engine, 'a'), b = home(engine, 'b'), deps = world()
      for (let launch = 0; launch < at; launch++) deps.downgradedPermission.mockResolvedValueOnce({})
      deps.downgradedPermission.mockResolvedValueOnce({ nativeHold: 'Waiting.' })
      await refused(row(engine, a), ask(b), 'NATIVE_LAUNCH_HELD', deps)
    })

    it.each(['the new home', 'the old home', 'the default home', 'its transcript'])('%s on a computer that does not answer, in 2 s and with no synchronous call on it', async (which) => {
      const a = home(engine, 'a'), b = home(engine, 'b'), standard = home(engine, join('home', `.${engine}`))
      const elsewhere = join(root, 'elsewhere')
      const gone = { 'the new home': b, 'the old home': a, 'the default home': standard }[which] ?? elsewhere
      const session = row(engine, a, gone === elsewhere ? { transcriptPath: join(elsewhere, `${ID}.jsonl`) } : {})
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
      let asked!: () => void
      const asking = new Promise<void>((resolve) => { asked = resolve })
      const check = createFolderCheck({ platform: 'win32', known: () => [], realpath: async (path) => path, now: () => performance.now(), log: () => {},
        stat: (path) => { if (path !== gone) return Promise.resolve({ isDirectory: () => true }); asked(); return new Promise(() => {}) },
        after: (ms) => { let timer: NodeJS.Timeout; return { promise: new Promise((resolve) => { timer = setTimeout(resolve, ms) }), cancel: () => clearTimeout(timer) } } })
      vi.mocked(checkFolderAgain).mockImplementation(check.again)
      const deps = world()
      fixture.touched = []
      let reply: unknown
      const waiting = prepareHomeRestart(deps, session, ask(which === 'the default home' ? null : b), always).then((result) => { reply = result })
      await asking
      await vi.advanceTimersByTimeAsync(FOLDER_BOUND_MS)
      await waiting
      expect(reply).toEqual({ ok: false, error: 'INVALID_HOME', detail: expect.stringContaining('home') })
      expect(fixture.touched.filter((path) => path.startsWith(gone))).toEqual([])
      if (which === 'the new home') expect(deps.native).not.toHaveBeenCalled()
      expect(deps.relaunchOverrides).not.toHaveBeenCalled()
    })
  })

  it('refuses a harness from the Store whose own launch names the home, before a byte of the new one changes', async () => {
    const own = home(engine, 'own'), b = home(engine, 'b'), before = contents(b)
    const deps = world({ store: () => ({ [VARIABLE[engine]]: own }) })
    expect(await prepareHomeRestart(deps, row(engine, own, { dsh: 'autonomous/copper' }), ask(b), always)).toEqual({ ok: false, error: 'HOME_UNSUPPORTED', detail: expect.any(String) })
    expect(contents(b)).toEqual(before)
    expect(deps.syncProfileHome).not.toHaveBeenCalled()
  })

  it('goes on for a harness from the Store that leaves the home alone', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b')
    const { into } = await prepared(world({ store: () => ({}) }), row(engine, a, { dsh: 'autonomous/copper' }), ask(b), always)
    expect(into.overrides.env).toMatchObject({ HARNESS_DSH: 'autonomous/copper', [VARIABLE[engine]]: b })
  })

  it('refuses a new home whose hooks are not confirmed', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b'), deps = world()
    writeFileSync(join(b, HOOKS[engine]), '{ not json')
    expect(await prepareHomeRestart(deps, row(engine, a), ask(b), always)).toMatchObject({ ok: false, error: 'NATIVE_LAUNCH_HELD' })
    expect(readFileSync(join(b, HOOKS[engine]), 'utf8')).toBe('{ not json')
    expect(deps.syncProfileHome).not.toHaveBeenCalled()
  })

  it('refuses, the new home untouched, when the way back cannot be built', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b'), before = contents(b)
    writeFileSync(join(a, HOOKS[engine]), '{ not json')
    expect(await prepareHomeRestart(world(), row(engine, a), ask(b), always)).toMatchObject({ ok: false, error: 'NATIVE_LAUNCH_HELD' })
    expect(contents(b)).toEqual(before)
  })

  it('refuses two homes that share one hooks file: the new home\'s hooks end what the way back was prepared on', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b')
    writeFileSync(join(a, HOOKS[engine]), '{}')
    symlinkSync(join(a, HOOKS[engine]), join(b, HOOKS[engine]))
    expect(await prepareHomeRestart(world(), row(engine, a), ask(b), always)).toEqual({ ok: false, error: 'NATIVE_LAUNCH_HELD', detail: expect.any(String) })
  })

  it('confirms the hooks again when the connections were written in a file they share', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b')
    const config = join(b, engine === 'codex' ? 'config.toml' : 'settings.json')
    const sync = async () => {
      const text = readFileSync(config, 'utf8')
      // As connected services write it: a whole new file in its place.
      writeFileSync(`${config}.new`, engine === 'codex' ? `${text}\n[mcp_servers.linear]\ncommand = "node"\n` : JSON.stringify({ ...JSON.parse(text), model: 'opus' }, null, 2))
      renameSync(`${config}.new`, config)
      return ['linear']
    }
    const { into } = await prepared(world({ sync }), row(engine, a), ask(b), always)
    expect(into.overrides.native!.ready!()).toBe(true)
    expect(readFileSync(config, 'utf8')).toContain(engine === 'codex' ? '[mcp_servers.linear]' : '"model": "opus"')
  })

  it('refuses when what the connections left cannot be confirmed', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b')
    const sync = async () => { writeFileSync(join(b, HOOKS[engine]), '{ not json'); return [] }
    expect(await prepareHomeRestart(world({ sync }), row(engine, a), ask(b), always)).toEqual({ ok: false, error: 'NATIVE_LAUNCH_HELD', detail: expect.any(String) })
  })

  it('waits 5 s at most for connected services that never answer', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let sent!: () => void
    const asked = new Promise<void>((resolve) => { sent = resolve })
    const links = createServiceLinks({ owned: { connectors: ['connectors'] }, token: 't', answer: () => ({}), timeoutMs: 30_000, log: () => {} })
    links.accept('connectors', 't', { sendFrame: () => { sent(); return true } }, () => {})
    const service = createConnectorsLink((type, payload, waitMs) => links.call('connectors', type, payload, waitMs), () => {})
    let done = false
    const waiting = prepared(world({ sync: service.syncProfileHome }), row(engine, a), ask(b), always).then((result) => { done = true; return result })
    await asked
    await vi.advanceTimersByTimeAsync(SYNC_WAIT_MS - 1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect((await waiting).into.facts.home).toBe(b)
  })

  it('stops at whichever step the harness changes, with the answer that says so', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b')
    let reply: Awaited<ReturnType<typeof prepareHomeRestart>>
    let last = 0
    do {
      let asked = 0
      const held = last++
      reply = await prepareHomeRestart(world({ port: 0 }), row(engine, a), ask(b), () => asked++ < held)
      if (!reply.ok) expect(reply.error).toBe('AGENT_CHANGED')
    } while (!reply.ok && last < 200)
    expect(reply.ok).toBe(true)
    expect(last).toBeGreaterThan(10)
  })

  it('reads the live engine\'s permission for a row that recorded none', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b'), deps = world({ port: 0 })
    deps.liveBypassPermission.mockResolvedValue(true)
    const { into, back } = await prepared(deps, row(engine, a, { permissionMode: undefined }), ask(b), always)
    expect(deps.liveBypassPermission).toHaveBeenCalledOnce()
    expect([into.permission.bypassPermission, back.permission.bypassPermission]).toEqual([true, true])
  })
})

it('leaves the default home whose Claude Code conversations a setting keeps elsewhere', async () => {
  home('claude', join('home', 'kept')); const b = home('claude', 'b')
  fixture.environment.CLAUDE_PROJECTS_DIR = join(root, 'home', 'kept', 'projects')
  const session = row('claude', null, { transcriptPath: join(root, 'home', 'kept', PLACE.claude) })
  const { into } = await prepared(world({ port: 0 }), session, ask(b), always)
  expect(into.facts).toEqual({ home: b, transcriptPath: join(b, PLACE.claude) })
})

it('a Codex whose row names no home, its conversation in one that was added: refused, and no switch is offered', async () => {
  const a = home('codex', 'a'), b = home('codex', 'b'), session = row('codex', null, { transcriptPath: join(a, PLACE.codex) })
  expect(await offeredFrom(session, [a, b])).toBeUndefined()
  expect(await prepareHomeRestart(world(), session, ask(b), always)).toMatchObject({ ok: false, error: 'HOME_UNSUPPORTED' })
})

describe('a Claude Code started by hand in a home that was added', () => {
  it('goes into another, and the way back is to its own, with the variable as the list writes it', async () => {
    const a = await listed(home('claude', 'a')), b = await listed(home('claude', 'b')), session = byHand(a)
    const { into, back } = await prepared(world(), session, ask(b), always)
    expect(into.facts).toEqual({ home: b, transcriptPath: join(b, PLACE.claude) })
    expect(into.overrides.env.CLAUDE_CONFIG_DIR).toBe(b)
    expect(back.facts).toEqual({ home: a, transcriptPath: join(a, PLACE.claude) })
    expect(back.overrides.env.CLAUDE_CONFIG_DIR).toBe(a)
    expect(back.overrides.clearPaneEnv).toEqual([])
    expect(back.row).toEqual(session)
    expect([hooked('claude', a), hooked('claude', b)]).toEqual([true, true])
  })

  it('goes to the default home, and not to the one it is in', async () => {
    const standard = home('claude', join('home', '.claude')), a = await listed(home('claude', 'a'))
    const { into, back } = await prepared(world(), byHand(a), ask(null), always)
    expect(into.facts).toEqual({ home: null, transcriptPath: join(standard, PLACE.claude) })
    expect(into.overrides.clearPaneEnv).toEqual(['CLAUDE_CONFIG_DIR'])
    expect(back.facts.home).toBe(a)
    expect(await prepareHomeRestart(world(), byHand(a), ask(a), always)).toMatchObject({ ok: false, error: 'INVALID_HOME' })
  })

  it.for(['plainly', ...WAYS])('whose home nobody added, named %s: refused, and nothing is launched, inspected or written there', async (way, { skip }) => {
    const own = home('claude', 'stranger'), b = home('claude', 'b')
    await listed(home('claude', 'a'))
    const typed = way === 'plainly' ? own : written(own, way as typeof WAYS[number])
    if (typed === null) return skip('this disk has no such name')
    const before = contents(root), deps = world()
    expect(await prepareHomeRestart(deps, byHand(typed), ask(b), always)).toEqual({ ok: false, error: 'HOME_UNSUPPORTED',
      detail: 'This conversation is in a Claude Code folder that isn\'t one of your accounts, so Harness can\'t restart it. Open it there by hand.' })
    expect(contents(root)).toEqual(before)
    expect(deps.native).not.toHaveBeenCalled()
    expect(deps.relaunchOverrides).not.toHaveBeenCalled()
  })

  it('whose home is listed and no longer there is refused', async () => {
    const a = await listed(home('claude', 'a')), b = home('claude', 'b')
    renameSync(a, join(root, 'moved'))
    expect(await prepareHomeRestart(world(), byHand(a), ask(b), always)).toMatchObject({ ok: false, error: 'HOME_UNSUPPORTED' })
  })

  it('looks at no other home on a computer that does not answer', async () => {
    const gone = await listed(home('claude', 'gone')), a = await listed(home('claude', 'a')), b = home('claude', 'b'), typed = link(a, 'another-path')
    vi.mocked(checkFolderAgain).mockImplementation(async (path) => path === gone ? 'not-answering' : 'folder')
    fixture.touched = []
    const { back } = await prepared(world(), byHand(typed), ask(b), always)
    expect(back.facts.home).toBe(a)
    expect(fixture.touched.filter((path) => path.startsWith(gone))).toEqual([])
  })

  it('stays where it is when the launch in its own home is held', async () => {
    const a = await listed(home('claude', 'a')), b = home('claude', 'b'), deps = world(), inspect = vi.mocked(deps.native).getMockImplementation()!
    vi.mocked(deps.native).mockImplementation(async (...args) =>
      args[1]!.claudeHome === a ? { ok: false, error: 'NATIVE_LAUNCH_HELD', detail: 'Waiting.' } as never : inspect(...args))
    expect(await prepareHomeRestart(deps, byHand(a), ask(b), always)).toEqual({ ok: false, error: 'NATIVE_LAUNCH_HELD', detail: 'Waiting.' })
    expect(deps.relaunchOverrides).not.toHaveBeenCalled()
  })

  it('stops at whichever step it changes', async () => {
    const a = await listed(home('claude', 'a')), b = home('claude', 'b')
    let reply: Awaited<ReturnType<typeof prepareHomeRestart>>, last = 0
    do {
      let asked = 0
      const held = last++
      reply = await prepareHomeRestart(world({ port: 0 }), byHand(a), ask(b), () => asked++ < held)
      if (!reply.ok) expect(reply.error).toBe('AGENT_CHANGED')
    } while (!reply.ok && last < 200)
    expect(reply.ok).toBe(true)
  })
})

// Harness started with CLAUDE_CONFIG_DIR set, then without it: the agent still runs in a folder on no list (#6416).
describe('a Claude Code in a home nobody added whose conversation is System default\'s too', () => {
  const strayed = () => {
    const standard = home('claude', join('home', '.claude')), old = home('claude', 'old', null)
    symlinkSync(join(standard, 'projects'), join(old, 'projects'), 'junction')
    return { standard, session: byHand(old) }
  }

  it('goes into an account, and the way back is to System default: a folder on no list is never launched', async () => {
    const { standard, session } = strayed(), b = await listed(home('claude', 'b', null)), deps = world()
    symlinkSync(join(standard, 'projects'), join(b, 'projects'), 'junction')
    const { into, back } = await prepared(deps, session, ask(b), always)
    expect(into.facts).toEqual({ home: b, transcriptPath: join(b, PLACE.claude) })
    expect(back.facts).toEqual({ home: null, transcriptPath: join(standard, PLACE.claude) })
    expect(back.overrides.clearPaneEnv).toEqual(['CLAUDE_CONFIG_DIR'])
    expect(back.row).toEqual(session)
    expect(vi.mocked(deps.native).mock.calls.map(([, source]) => source.claudeHome)).toEqual([null, b])
  })

  it('goes to System default, which it does not run on yet', async () => {
    const { standard, session } = strayed()
    const { into } = await prepared(world(), session, ask(null), always)
    expect(into.facts).toEqual({ home: null, transcriptPath: join(standard, PLACE.claude) })
    expect(into.overrides.clearPaneEnv).toEqual(['CLAUDE_CONFIG_DIR'])
  })
})

// An account that is no longer listed is no home to launch: what was on it comes back on System default, in its own
// conversation (#5895). Its folder may be gone too.
describe('a harness on a home that is no longer listed', () => {
  const log = () => vi.mocked(console.log).mock.calls.map(([line]) => String(line)).filter((line) => line.includes('· home ·'))
  /** System default's home of [engine], with the conversation where an added account's links put it (#5838), or a copy. */
  const standard = (engine: Engine): string => home(engine, join('home', `.${engine}`))

  it.for(['resume', 'restart', 'restore'] as const)('Claude Code, at its %s: on System default, the same conversation by System default\'s path', async (what) => {
    const at = standard('claude'), a = home('claude', 'a', null)
    symlinkSync(join(at, 'projects'), join(a, 'projects'), 'junction')
    const session = row('claude', a)
    expect(await inItsHome(session, what)).toEqual({ ...session, claudeHome: null, transcriptPath: join(at, PLACE.claude) })
    expect(log()).toEqual([`[${what}] agent-1 · home · not listed · System default`])
  })

  it('Claude Code, its folder gone with its account: on System default all the same', async () => {
    const at = standard('claude'), gone = join(root, 'gone')
    const session = row('claude', gone)
    expect(await inItsHome(session, 'resume')).toEqual({ ...session, claudeHome: null, transcriptPath: join(at, PLACE.claude) })
  })

  it('Codex, whose conversation was copied to System default: on it, in that copy', async () => {
    const at = standard('codex'), a = home('codex', 'a')
    const session = row('codex', a)
    expect(await inItsHome(session, 'restore')).toEqual({ ...session, codexHome: null, transcriptPath: join(at, PLACE.codex) })
  })

  // The copy is from before its last turns, or went on by itself: opened, those turns would be missing with no word (#6416).
  it.each(['claude', 'codex'] as const)('%s, whose conversation went on after it was copied to System default: as it is, and the log says so', async (engine) => {
    const at = standard(engine), a = home(engine, 'a', `${TEXT}${TEXT}`), session = row(engine, a)
    expect(await inItsHome(session, 'restore')).toBe(session)
    writeFileSync(join(at, PLACE[engine]), `${TEXT}${TEXT}${TEXT}`)
    expect(await inItsHome(session, 'restore')).toBe(session)
    expect(new Set(log())).toEqual(new Set(['[restore] agent-1 · home · not listed · conversation not on System default']))
    // Its own is gone: that copy is all there is.
    rmSync(join(a, PLACE[engine]))
    expect(await inItsHome(session, 'restore')).toMatchObject({ transcriptPath: join(at, PLACE[engine]) })
  })

  // A link of System default's can lead to a computer that is away: no call that waits for it is made first.
  it.each(['its conversation says which', 'its row names it'])('in a home nobody added (%s), its conversation on System default by a link that does not answer: not answering, and nothing there is touched', async (by) => {
    const at = home('claude', join('home', '.claude'), null), old = home('claude', 'old'), folder = join(at, 'projects', '-work')
    mkdirSync(folder, { recursive: true })
    vi.mocked(checkFolderAgain).mockImplementation(async (path) => path === folder ? 'not-answering' : 'folder')
    fixture.touched = []
    expect(await inItsHome(by === 'its row names it' ? row('claude', old) : byHand(old), 'restore')).toBe('not-answering')
    expect(fixture.touched.filter((path) => path.startsWith(folder))).toEqual([])
  })

  // Codex keeps its conversations in its home, and Harness never starts a stopped one afresh (registry.ts `resumeOnly`).
  it('Codex, whose conversation System default has no copy of: as it is, and the log says so', async () => {
    home('codex', join('home', '.codex'), null)
    const session = row('codex', home('codex', 'a'))
    expect(await inItsHome(session, 'resume')).toBe(session)
    expect(log()).toEqual(['[resume] agent-1 · home · not listed · conversation not on System default'])
  })

  it('one with no conversation yet, of either engine: on System default', async () => {
    standard('claude'); standard('codex')
    const session = row('claude', home('claude', 'a', null), { transcriptPath: null })
    expect(await inItsHome(session, 'restart')).toEqual({ ...session, claudeHome: null })
    const codex = row('codex', home('codex', 'cx', null), { transcriptPath: null })
    expect(await inItsHome(codex, 'restart')).toEqual({ ...codex, codexHome: null })
  })

  // Only Claude Code and Codex are kept in an account's home.
  it('one of another engine is as it is', async () => {
    const session = { ...row('claude', home('claude', 'a')), engine: 'opencode' } as RegisteredSession
    expect(await inItsHome(session, 'resume')).toBe(session)
  })

  // The person's own home, moved by CODEX_HOME or CLAUDE_CONFIG_DIR in the login shell, is System default: no account's,
  // so never on the list, and never taken off it. Moved there all the same, a restart lost its home and was refused.
  it('one on System default\'s own home, moved by the login shell, of either engine: as it is, by the shell\'s own text, and nothing is logged', async () => {
    const cx = home('codex', 'codex-work'), cl = home('claude', 'claude-work')
    fixture.environment = { ...fixture.environment, CODEX_HOME: cx, CLAUDE_CONFIG_DIR: cl }
    const codex = row('codex', cx), claude = row('claude', cl)
    for (const what of ['resume', 'restart', 'restore'] as const) {
      expect(await inItsHome(codex, what)).toBe(codex)
      expect(await inItsHome(claude, what)).toBe(claude)
    }
    // Spelled through a link, it is the same folder, launched by the shell's text: Claude Code keys its sign-in to that text.
    const linked = row('codex', link(cx, 'codex-link')), claudeLinked = row('claude', link(cl, 'claude-link'))
    expect(await inItsHome(linked, 'restart')).toEqual({ ...linked, codexHome: cx, transcriptPath: join(cx, PLACE.codex) })
    expect(await inItsHome(claudeLinked, 'restart')).toEqual({ ...claudeLinked, claudeHome: cl, transcriptPath: join(cl, PLACE.claude) })
    expect(log()).toEqual([])
  })

  it('one on System default\'s own home through a link: with no conversation yet, or with one written by the folder\'s real path, by the shell\'s own text', async () => {
    const cx = home('codex', 'codex-work'), cl = home('claude', 'claude-work')
    fixture.environment = { ...fixture.environment, CODEX_HOME: cx, CLAUDE_CONFIG_DIR: cl }
    const codex = { ...row('codex', link(cx, 'codex-link')), transcriptPath: null }
    const claude = { ...row('claude', link(cl, 'claude-link')), transcriptPath: null }
    expect(await inItsHome(codex, 'restart')).toEqual({ ...codex, codexHome: cx })
    expect(await inItsHome(claude, 'restart')).toEqual({ ...claude, claudeHome: cl })
    // Codex writes its home's real path, whatever the link it was given: that path is right as it is.
    const written = { ...codex, transcriptPath: join(cx, PLACE.codex) }
    expect(await inItsHome(written, 'restart')).toEqual({ ...written, codexHome: cx })
    expect(log()).toEqual([])
  })

  it('one on a listed home, of either engine, is as it is, and nothing is logged', async () => {
    standard('claude'); standard('codex')
    const claude = row('claude', await listed(home('claude', 'a'))), cx = home('codex', 'cx')
    await linkCodexProfile(cx)
    const codex = row('codex', cx)
    expect(await inItsHome(claude, 'resume')).toBe(claude)
    expect(await inItsHome(codex, 'resume')).toBe(codex)
    expect(log()).toEqual([])
  })

  // System default's home is read from the login shell, as a launch reads it: with no absolute HOME there, there is none.
  it('while System default\'s home can\'t be told: as it is, for its launch waits for that too', async () => {
    standard('claude')
    const session = row('claude', home('claude', 'a'))
    fixture.environment = { ...fixture.environment, HOME: 'home' }
    expect([await standardHome('claude'), await standardHome('codex')]).toEqual([null, null])
    for (const what of ['resume', 'restart', 'restore'] as const) expect(await inItsHome(session, what)).toBe(session)
    expect(log()).toEqual([])
    fixture.unread = true
    expect(await standardHome('claude')).toBeNull()
    fixture.unread = false; fixture.environment = { ...fixture.environment, HOME: join(root, 'home') }
    expect(await standardHome('claude')).toBe(join(root, 'home', '.claude'))
    // Once it can be, the same row goes there.
    expect(await inItsHome(session, 'resume')).toMatchObject({ claudeHome: null })
  })

  it('while System default\'s folder does not answer: held, as for its own', async () => {
    const at = standard('claude'), session = row('claude', home('claude', 'a'))
    vi.mocked(checkFolderAgain).mockImplementation(async (path) => path === at ? 'not-answering' : 'folder')
    expect(await inItsHome(session, 'resume')).toBe('not-answering')
    expect(log()).toEqual([])
  })

  it('on a computer that does not answer: nothing is looked up there', async () => {
    standard('claude')
    const a = home('claude', 'a')
    vi.mocked(checkFolderAgain).mockImplementation(async (path) => path === a ? 'not-answering' : 'folder')
    expect(await inItsHome(row('claude', a), 'resume')).toBe('not-answering')
  })
})

describe('listedHomeOr', () => {
  it('is the home when it is listed for that engine, else null, and null stays null', async () => {
    const a = await listed(home('claude', 'a')), cx = home('codex', 'cx'), loose = home('claude', 'loose')
    await linkCodexProfile(cx)
    expect([listedHomeOr('claude', a), listedHomeOr('codex', cx)]).toEqual([a, cx])
    expect([listedHomeOr('claude', loose), listedHomeOr('codex', loose), listedHomeOr('claude', cx), listedHomeOr('codex', a)]).toEqual([null, null, null, null])
    expect([listedHomeOr('claude', null), listedHomeOr('codex', null)]).toEqual([null, null])
  })

  // A caller may launch what it answers: a link checked here could be pointed elsewhere before that launch. Codex's check
  // finds the real folder, and that is what it answers. A Claude home stays as it is named: Claude Code keys its sign-in
  // to the folder's text.
  it('is the real folder for a Codex home named through a link', async () => {
    const cx = home('codex', 'cx'), link = join(root, 'cx-link')
    await linkCodexProfile(cx)
    symlinkSync(cx, link)
    expect(listedHomeOr('codex', link)).toBe(realpathSync(cx))
    expect(listedHomeOr('codex', cx)).toBe(realpathSync(cx))
  })

  // A folder of Harness's own is a home by the list alone (#5896): Remove deletes one and takes it off, and one an old
  // Desktop made and never linked is there but not listed. Neither is a home until it is linked.
  it("is null for a folder of Harness's own that is gone, or there and not listed", async () => {
    const made = join(harnessPath('claude-profiles', join(root, 'home')), 'gone')
    expect(listedHomeOr('claude', made, { home: join(root, 'home') })).toBeNull()
    mkdirSync(made, { recursive: true })
    expect(listedHomeOr('claude', made, { home: join(root, 'home') })).toBeNull()
    await listed(made)
    expect(listedHomeOr('claude', made, { home: join(root, 'home') })).toBe(made)
  })
})

describe('a Claude Code started by hand, resumed, restarted or restored (#5751)', () => {
  const log = () => vi.mocked(console.log).mock.calls.map(([line]) => String(line)).filter((line) => line.includes('· home ·'))

  it.for(['plainly', ...WAYS])('in a home that was added, named %s: comes back in it, as the list writes it', async (way, { skip }) => {
    const a = await listed(home('claude', 'a'))
    const typed = way === 'plainly' ? a : written(a, way as typeof WAYS[number])
    if (typed === null) return skip('this disk has no such name')
    const session = byHand(typed)
    expect(await inItsHome(session, 'resume')).toEqual({ ...session, claudeHome: a })
    expect(log()).toEqual(['[resume] agent-1 · home · added'])
  })

  it('on an account whose projects are System default\'s by a link, as #5844 makes them: resumes and restarts on that account', async () => {
    const standard = home('claude', join('home', '.claude')), a = await listed(home('claude', 'a', null)), b = await listed(home('claude', 'b'))
    symlinkSync(join(standard, 'projects'), join(a, 'projects'), 'junction')
    const session = byHand(a)
    expect(await inItsHome(session, 'resume')).toEqual({ ...session, claudeHome: a })
    const { back } = await prepared(world(), session, ask(b), always)
    expect(back.facts).toEqual({ home: a, transcriptPath: session.transcriptPath })
    expect(back.overrides.env.CLAUDE_CONFIG_DIR).toBe(a)
  })

  // A removal points a stopped one's record at System default (#5895): its conversation by System default's path to the one
  // file. By the account's own path it would come back on the account that is gone.
  it('moved to System default as its account was removed: resumes there, in the same conversation', async () => {
    const standard = home('claude', join('home', '.claude')), a = await listed(home('claude', 'a', null))
    symlinkSync(join(standard, 'projects'), join(a, 'projects'), 'junction')
    const moved = { ...byHand(a), transcriptPath: join(standard, PLACE.claude) }
    expect(await inItsHome(moved, 'resume')).toBe(moved)
    expect(log()).toEqual([])
    expect(await inItsHome(byHand(a), 'resume')).toEqual({ ...byHand(a), claudeHome: a })
  })

  it('in a folder the person made, gone from their accounts and still linked: resumes and restarts there, not refused', async () => {
    // The core's linked list keeps every folder linked by hand; the accounts' own list is not the core's to read.
    const a = await listed(home('claude', 'a')), b = await listed(home('claude', 'b')), session = byHand(a)
    expect(await inItsHome(session, 'resume')).toEqual({ ...session, claudeHome: a })
    expect((await prepared(world(), session, ask(b), always)).back.facts.home).toBe(a)
  })

  it.for(['plainly', 'a link'])('in the default home, named %s: as it is, and nothing is logged', async (way) => {
    const standard = home('claude', join('home', '.claude')), session = byHand(way === 'plainly' ? standard : link(standard, 'another-path'))
    await listed(home('claude', 'a'))
    expect(await inItsHome(session, 'restart')).toBe(session)
    expect(log()).toEqual([])
  })

  it('in a home nobody added, gone, or in no projects folder: unknown, and the log says so without its path', async () => {
    home('claude', join('home', '.claude'))
    await listed(home('claude', 'a'))
    expect(await inItsHome(byHand(home('claude', 'stranger')), 'restore')).toBe('unknown')
    expect(await inItsHome(byHand(join(root, 'gone')), 'restore')).toBe('unknown')
    expect(await inItsHome({ ...byHand(root), transcriptPath: join(root, 'a', `${ID}.jsonl`) }, 'restore')).toBe('unknown')
    expect(log()).toEqual(Array(3).fill('[restore] agent-1 · home · unknown'))
    expect(homeRefusal('unknown', 'restart')).toEqual({ ok: false, error: 'HOME_UNSUPPORTED',
      detail: 'This conversation is in a Claude Code folder that isn\'t one of your accounts, so Harness can\'t restart it. Open it there by hand.' })
  })

  // Harness started with CLAUDE_CONFIG_DIR set, then without it: that folder is on no list (#6416).
  it.for(['resume', 'restart', 'restore'] as const)('in a home nobody added whose conversation is System default\'s too: a %s opens it there, the same file', async (what) => {
    const standard = home('claude', join('home', '.claude')), old = home('claude', 'old', null)
    symlinkSync(join(standard, 'projects'), join(old, 'projects'), 'junction')
    const session = byHand(old)
    expect(await inItsHome(session, what)).toEqual({ ...session, claudeHome: null, transcriptPath: join(standard, PLACE.claude) })
    expect(log()).toEqual([`[${what}] agent-1 · home · not listed · System default`])
  })

  it('in a home nobody added, with a conversation of the same name on System default: unknown, for it is another file', async () => {
    home('claude', join('home', '.claude'))
    expect(await inItsHome(byHand(home('claude', 'old')), 'restore')).toBe('unknown')
  })

  it('on a computer that does not answer: no home is looked up, and the relaunch is refused', async () => {
    const a = await listed(home('claude', 'a'))
    vi.mocked(checkFolderAgain).mockImplementation(async (path) => path === join(a, 'projects', '-work') ? 'not-answering' : 'folder')
    fixture.touched = []
    expect(await inItsHome(byHand(a), 'resume')).toBe('not-answering')
    expect(fixture.touched.filter((path) => path.startsWith(a))).toEqual([])
    expect(homeRefusal('not-answering', 'resume')).toMatchObject({ ok: false, error: 'INVALID_HOME' })
  })

  it('while the login shell can\'t be read: as it is, for its launch waits for that too', async () => {
    const session = byHand(await listed(home('claude', 'a')))
    fixture.unread = true
    expect(await inItsHome(session, 'resume')).toBe(session)
  })

  it.for([{ HOME: undefined }, { HOME: 'home' }])('with no home, or a relative one, in its login shell (HOME $HOME): as it is, for its launch waits for that too', async ({ HOME }) => {
    const session = byHand(await listed(home('claude', 'a')))
    const { HOME: _, ...rest } = fixture.environment
    fixture.environment = HOME === undefined ? rest : { ...rest, HOME }
    expect(await inItsHome(session, 'resume')).toBe(session)
  })

  it('names a home already, is Codex, or has no conversation: as it is', async () => {
    const a = await listed(home('claude', 'a'))
    for (const session of [row('claude', a), row('codex', null, { transcriptPath: join(a, PLACE.codex) }), { ...byHand(a), transcriptPath: null }]) {
      expect(await inItsHome(session, 'resume')).toBe(session)
    }
  })
})

const OLD: ProcessIdentity = { pid: 7001, startMarker: 'old', executable: '/fixture/engine' }
const PANE = { backend: 'tmux' as const, paneId: '%70' }
/** What a respawn brings up: an engine, the native guard's shell holding it back, nothing, or no answer at all. */
type Start = 'engine' | 'held' | 'nothing' | 'no answer'
/** Where a test acts, in a restart's own order. `again` is the second record, `back` the second respawn. */
type Moment = 'look' | 'record' | 'arm' | 'server' | 'stop' | 'prepare' | 'respawn' | 'publish' | 'refused' | 'release' | 'again' | 'back'
const ENDED: TerminalPaneRead = { dead: true, exitStatus: 1, command: '', engineExit: null }
const never = () => new Promise<never>(() => {})
const saved = (): RegisteredSession => JSON.parse(readFileSync(join(process.env.ADAPTER_DATA_DIR!, 'registry.json'), 'utf8'))[0]
/** Waits for [met] with no clock: a test that holds the clock still lets the disk answer. */
const until = async (met: () => boolean) => { while (!met()) await new Promise((resolve) => setImmediate(resolve)) }

/** An agent of [engine] running in home A, the conversation it was copied with in home B, and the core around its restart. */
async function running(engine: Engine, { starts = ['engine'] as Start[], resumeOnly = false, from = join(root, 'a'), unnamed = false, sync, read }: {
  starts?: Start[]; resumeOnly?: boolean; from?: string | null; /** Its row doesn't say so, as of one started by hand. */ unnamed?: boolean; sync?: HomeLaunchDeps['syncProfileHome']
  read?: LaunchHelperDeps['readRunning'] } = {}) {
  // Codex's is read as its own by its first line.
  const text = engine === 'codex' ? `${JSON.stringify({ type: 'session_meta', payload: { id: ID, cwd: join(root, 'work'), source: 'cli' } })}\n` : TEXT
  const bytes = Buffer.byteLength(text)
  const a = home(engine, relative(root, from ?? defaultHome(engine)), text), b = home(engine, 'b', text)
  const inA = join(a, PLACE[engine]), homeOf = engine === 'codex' ? 'codexHome' : 'claudeHome'
  if (engine === 'claude') for (const known of [a, b]) confirmHomes({ [VARIABLE.claude]: known })
  const { agentId } = (await registry.openPendingAgent({ engine, runtimes: [PANE], cwd: join(root, 'work'), permissionMode: 'auto', [homeOf]: unnamed ? null : from }))!
  registry.updateProcessIdentity(agentId, OLD)
  await registry.register({ engine, sessionId: ID, transcriptPath: inA, cwd: join(root, 'work'), runtimes: [PANE], processIdentity: OLD })
  await registry.confirmLaunch(agentId, { processIdentity: OLD, home: { home: unnamed ? null : from, transcriptPath: inA, resumeOnly } })
  await registry.flush()
  const before = structuredClone(registry.byAgent(agentId)!)

  Object.assign(computer, { engine: OLD, processes: [OLD], unreadable: false })
  const during: Partial<Record<Moment, () => unknown>> = {}
  const respawns: Array<{ env?: Record<string, string>; command: string }> = [], signals: number[] = [], delivered: unknown[] = [], refused: HoldRefusal[] = []
  const world_ = world({ sync, read }), gate = new MoveGate(), notes = vi.fn()
  let allowed = true, pane: TerminalPaneRead = ENDED
  /** The tmux server the pane's state was asked of, each time. */
  const servers: Array<string | undefined> = []
  setAgentSignaller((pid) => {
    if (!signals.length) calls.push('stop')
    signals.push(pid)
    during.stop?.()
    if (computer.engine?.pid === pid) computer.engine = null
    computer.processes = computer.processes.filter((process) => process.pid !== pid)
  })
  const done = { state: 'succeeded' as const }
  const backend = {
    // A turn's only trace is this one answer, which the pane does not act on: the restart has to remember it.
    holdOpen: async (_pane: unknown, current?: () => boolean) => { await during.arm?.(); current?.(); return done },
    respawn: async (_pane: unknown, { env, command }: { env?: Record<string, string>; command: string[] }) => {
      calls.push(`respawn ${env?.[VARIABLE[engine]]}`)
      respawns.push({ env, command: command.join(' ') })
      await during[respawns.length === 1 ? 'respawn' : 'back']?.()
      const start = starts[respawns.length - 1]
      if (start === 'no answer') return never()
      held = start === 'held'
      computer.engine = start === 'engine' ? { ...OLD, pid: OLD.pid + respawns.length, startMarker: `start ${respawns.length}` } : null
      if (computer.engine) computer.processes = [computer.engine]
      return done
    },
    isHeld: async () => held, releaseHold: async () => { await during.release?.() }, rootProcess: async () => 7000, paneState: async (_pane: unknown, server?: string) => { calls.push('pane'); servers.push(server); return pane },
  }
  let held = false
  const { paneSwapDeps } = createPaneSwap({ typedAgo: () => Infinity, door: () => {}, ending: () => {}, byAgent: (id) => registry.byAgent(id), askRunning: world_.askRunning,
    prepareSessionResume: async (_row, current) => during.prepare?.call(current), keepAbandonedConversation: () => { throw Error('a conversation was left') }, serverOf: async () => '41:9',
    stopNative: async () => { await during.server?.() }, relaunchMarks: { note: notes } })
  const swaps = { paneSwapDeps: (...args: Parameters<typeof paneSwapDeps>): RestartAgentDeps =>
    // The product looks for 8 s; what it would find is known here.
    ({ ...paneSwapDeps(...args), waitForProcess: async () => computer.engine }) }
  const idle = {
    activity: vi.fn(async (): Promise<{ activity: CloseActivity; dialog: null }> => { calls.push('look'); await during.look?.(); return { activity: 'idle', dialog: null } }),
    current: vi.fn<HomeRestartDeps['idle']['current']>(() => true), backgroundCommands: vi.fn(async (): Promise<number | null> => 0),
  }
  const record = async (moment: 'record' | 'again', write: () => Promise<RegisteredSession | null>) => {
    await during[moment]?.()
    const row = await write()
    calls.push(saved().launch?.state === 'starting' ? `${moment} on disk` : `${moment} not on disk`)
    return row
  }
  const deps = {
    ...world_, ...swaps, idle,
    registry: {
      byAgent: (id: string) => registry.byAgent(id), setLaunch: registry.setLaunch.bind(registry),
      beginHomeRestart: vi.fn<typeof registry.beginHomeRestart>((...args) =>
        record(respawns.length || signals.length ? 'again' : 'record', () => registry.beginHomeRestart(...args))),
      confirmLaunch: vi.fn<typeof registry.confirmLaunch>(async (...args) => {
        if (respawns.length) { calls.push('publish'); await during.publish?.() }
        try { return await registry.confirmLaunch(...args) } catch (error) { await during.refused?.(); throw error }
      }),
    },
    gate: {
      hold: (id: string) => { calls.push('hold'); gate.hold(id) }, touched: (id: string) => gate.touched(id),
      release: (id: string) => { calls.push('release'); return gate.release(id) },
      refuseQueued: (id: string) => { if (gate.holding(id)) calls.push('refuse'); return gate.refuseQueued(id) },
    },
    agentReconciler: { holdRoute: vi.fn(() => () => { calls.push('route') }) },
    inputUnderWay: vi.fn((_agentId: string) => false),
    checkpoints: { dropHome: vi.fn(async (_row: RegisteredSession) => {}) },
    attachSession: vi.fn(async (_row: RegisteredSession) => { calls.push('attach'); return true }),
    announceSession: vi.fn(), refreshGridAssignment: vi.fn(), startAgain: vi.fn(),
    retainExitedSession: vi.fn(createRetainExitedSession({
      stopping: () => false,
      stoppedAgents, registry, send: () => {}, publishStoppedAgent: async () => {}, turnOpen: () => false, turnHeld: () => false, endTurn: () => {},
      announceSession: () => {}, invalidateTerminalControl: () => {}, forgetInput: () => { calls.push('retain') }, ended: () => {}, syncRecapPool: () => {}, warn: () => {},
    })),
  } satisfies HomeRestartDeps
  const restart = createHomeRestart(deps)
  return {
    a, b, bytes, agentId, before, deps, during, gate, idle, respawns, signals, delivered, refused, restart, notes,
    inHome: (folder: string) => ({ [homeOf]: folder === a ? from : folder, transcriptPath: join(folder, PLACE[engine]) }),
    row: () => registry.byAgent(agentId),
    run: (over: Partial<HomeAsk> = {}): Promise<RestartAgentReply> =>
      restart.run(registry.byAgent(agentId)!, { backend: backend as unknown as RestartTarget['backend'], runtime: PANE }, ask(b, { transcriptBytes: bytes, ...over }), () => allowed),
    /** The person's Stop, as the restart's coordinator hears it. */
    cancel: () => { allowed = false },
    /** A message for the agent: which engine took it, or why none did. */
    send: () => { gate.enqueue(agentId, async () => { delivered.push(computer.engine?.startMarker) }, (why) => { refused.push(why) }) },
    servers, showPane: (state: TerminalPaneRead) => { pane = state },
  }
}

/** The machine's own home of [engine], in this suite's throwaway one. */
const defaultHome = (engine: Engine) => join(process.env.HOME!, `.${engine}`)

let server: Server | undefined
/** The core's hook server and its own match of a hook to the process on a row; the engine in the pane posts its hook to it.
 *  [pass]: discovery's look at the pane, which a hook waits for once its own processes are read. */
async function hookServer(engine: Engine, { agentId }: { agentId: string }, pass = async () => {}) {
  const { resolveHookAgent } = createEngineHooks({ tmuxBackend: {}, registry, syncSession: () => {},
    agentReconciler: { triggerHint: async () => { await pass(); return true }, nudge: () => {}, activity: () => {} } })
  const bound = vi.fn(), started = await startHookServer(0, { onRegistered: bound, onSessionEnd: () => {}, resolveHookAgent }, { peerAccount: async () => true })
  server = started.server
  let replied = () => {}
  return {
    bound,
    /** Discovery's record of the engine in the pane: its process alone, no home. */
    discovered: () => registry.confirmLaunch(agentId, { processIdentity: computer.engine! }),
    /** A loaded machine's disk, with no clock: the next registry write, the hook's, waits for the hook's first answer, which
     *  the core gives a write still under way after its own 250 ms. */
    slowDisk: () => {
      const heard = new Promise<void>((resolve) => { replied = resolve })
      disk.wait = async () => { disk.wait = undefined; await heard }
    },
    /** The engine's hook, as its client sends it, ended once the core has it. A write still under way is answered pending
     *  and lands later, so that answer is waited out until the core takes the hook. A hook whose engine has no process on
     *  record is answered 202 and waits in the core for one: that wait is the core's, and goes past this. */
    hook: async (transcriptPath: string): Promise<void> => {
      const taken = bound.mock.calls.length
      const answer = await fetch(`http://127.0.0.1:${started.port}/api/hook/session-start`, { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-harness-hook-token': readHookCredential(process.env.ADAPTER_DATA_DIR!)!, 'x-harness-hook-fired-at': String(Date.now()) },
        body: JSON.stringify({ engine, sessionId: ID, transcriptPath, tmuxPane: PANE.paneId, callerPid: computer.engine!.pid, cwd: join(root, 'work'), hookEvent: 'SessionStart' }) })
      replied()
      if ((await answer.json() as { pending?: boolean }).pending) {
        await vi.waitFor(() => expect(bound.mock.calls.length).toBeGreaterThan(taken), { timeout: 10_000 })
      }
    },
  }
}

/** The engine in the new home ends before it is published: discovery has recorded it, and its hook is on its way, [lands]
 *  when the core takes it (`hook`): its write has landed, or, with no process on record by then, it waits in the core for
 *  one. */
async function endsWithAHookLate(agent: Awaited<ReturnType<typeof running>>, engine: Engine, lands: Moment) {
  let go!: () => void, arrive!: () => void, hooked: Promise<void>
  const looked = new Promise<void>((resolve) => { go = resolve }), arrived = new Promise<void>((resolve) => { arrive = resolve })
  const { discovered, hook } = await hookServer(engine, agent, () => { arrive(); return looked })
  const land = async () => {
    if (lands !== 'again') { go(); await hooked; return }
    // The hook's own write is under way as the record's is asked for.
    const written = new Promise<void>((reached) => {
      disk.wait = async () => { disk.wait = undefined; reached(); await new Promise((resolve) => setImmediate(resolve)) }
    })
    go(); await written
  }
  agent.during.publish = async () => {
    agent.during.publish = undefined
    await discovered()
    hooked = hook(join(agent.b, PLACE[engine]))
    await arrived
    Object.assign(computer, { engine: null, processes: [] })
    if (lands === 'publish') await land()
  }
  if (lands !== 'publish') agent.during[lands] = async () => { agent.during[lands] = undefined; await land() }
}

/** Nothing was done to the agent: no signal, no new engine, its row as it was, and what waited in the old engine once. */
function expectUntouched(agent: Awaited<ReturnType<typeof running>>): void {
  expect(agent.signals).toEqual([])
  expect(agent.respawns).toEqual([])
  expect({ ...agent.row(), touchedAt: 0 }).toEqual({ ...agent.before, touchedAt: 0 })
  expect(agent.gate.holding(agent.agentId)).toBe(false)
  expect(agent.refused).toEqual([])
}

describe('the hold', () => {
  beforeEach(() => {
    // One place for every test's homes: a known home is kept for good, and the catalog holds 63.
    rmSync(root, { recursive: true, force: true })
    root = join(realpathSync(tmpdir()), 'restart-home-held')
    rmSync(root, { recursive: true, force: true })
    mkdirSync(join(root, 'home'), { recursive: true }); mkdirSync(join(root, 'work'))
    fixture.environment = { HOME: join(root, 'home'), PATH: '/fixture/bin' }
  })
  afterEach(async () => {
    setAgentSignaller(null)
    disk.wait = undefined
    for (const engine of ['claude', 'codex'] as const) rmSync(defaultHome(engine), { recursive: true, force: true })
    // No path, home or session in the log.
    const said = [console.log, console.warn, console.error].flatMap((to) => vi.mocked(to).mock.calls).flat().join('\n')
    await new Promise<void>((done) => { if (server) server.close(() => done()); else done() })
    server = undefined
    for (const row of registry.list()) await registry.confirmEngineExit(row.agentId, 'remove')
    expect(said).not.toContain(root)
    expect(said).not.toContain(ID)
  })

  describe.each(['claude', 'codex'] as const)('of a %s restart', (engine) => {
    it('looks, records on disk, stops, starts and publishes in the new home, in that order, and lets go last', async () => {
      const agent = await running(engine), { agentId, a, b } = agent
      let recorded: RegisteredSession | undefined
      agent.during.stop = () => { recorded ??= saved() }
      agent.during.respawn = () => agent.send()
      expect(await agent.run()).toEqual({ ok: true, session: agent.row(), resumed: true })

      expect(calls.filter((call) => !call.startsWith(engine))).toEqual(
        ['hold', 'look', 'record on disk', 'stop', `respawn ${b}`, 'publish', 'attach', 'release', 'route'])
      expect(recorded).toMatchObject({ ...agent.inHome(a), processIdentity: null, resumeOnly: true, launch: { state: 'starting', home: { home: b } } })
      expect(agent.signals).toEqual([OLD.pid])
      expect(agent.respawns).toHaveLength(1)
      expect(agent.respawns[0]!.command).toContain(ID)
      expect(agent.deps.attachSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId, ...agent.inHome(b) }))
      // Where the new engine's writing begins, in the copy.
      expect(agent.notes).toHaveBeenCalledExactlyOnceWith(ID, agent.bytes, true)
      expect([agent.delivered, agent.refused]).toEqual([['start 1'], []])
    })

    it.each([false, true])('leaves the same agent in the new home, resumeOnly %s as it was', async (resumeOnly) => {
      const agent = await running(engine, { resumeOnly })
      await agent.run()
      for (const row of [agent.row()!, saved()]) {
        expect(row).toMatchObject({ agentId: agent.agentId, sessionId: ID, ...agent.inHome(agent.b), launch: { state: 'ready' }, processIdentity: { startMarker: 'start 1' }, active: true })
        expect(row.launch).not.toHaveProperty('home')
        expect(row.resumeOnly === true).toBe(resumeOnly)
      }
    })

    it.each<[string, Start]>([['no engine comes up', 'nothing'], ['the native guard holds it', 'held']])(
      'goes back to the old home when %s in the new one', async (_what, first) => {
        const agent = await running(engine, { starts: [first, 'engine'] }), { a, b } = agent, released = vi.fn()
        agent.during.respawn = () => agent.send()
        agent.during.server = released
        expect(await agent.run()).toMatchObject({ ok: false, error: 'RESTART_FAILED', reason: 'old_home' })
        expect(calls.filter((call) => !call.startsWith(engine))).toEqual(['hold', 'look', 'record on disk', 'stop', `respawn ${b}`, 'again on disk',
          `respawn ${a}`, 'publish', 'attach', 'release', 'route'])
        for (const { command } of agent.respawns) expect(command).toContain(ID)
        for (const row of [agent.row()!, saved()]) {
          expect(row).toMatchObject({ agentId: agent.agentId, sessionId: ID, ...agent.inHome(a), launch: { state: 'ready' }, processIdentity: { startMarker: 'start 2' } })
          expect(row.launch).not.toHaveProperty('home')
          expect(row).not.toHaveProperty('resumeOnly')
        }
        expect([agent.delivered, agent.refused]).toEqual([['start 2'], []])
        expect(agent.deps.startAgain).not.toHaveBeenCalled()
        // The old engine is stopped once, and its server asked for the conversation once.
        expect(released).toHaveBeenCalledOnce()
      })

    it('ends as a stopped harness, to be resumed in its old home, when neither home brings an engine', async () => {
      const agent = await running(engine, { starts: ['nothing', 'nothing'] })
      agent.during.respawn = () => agent.send()
      expect(await agent.run()).toMatchObject({ ok: false, error: 'RESTART_FAILED', reason: 'none' })
      // Refused before the row goes, which forgets what the agent was sent.
      expect(calls.slice(calls.lastIndexOf(`respawn ${agent.a}`))).toEqual([`respawn ${agent.a}`, 'refuse', 'pane', 'pane', 'retain', 'route'])
      expect([agent.delivered, agent.refused]).toEqual([[], ['stopped']])
      expect(agent.row()).toBeUndefined()
      expect(stoppedAgents.get(agent.agentId)).toMatchObject({ sessionId: ID, ...agent.inHome(agent.a), launch: { state: 'ready' } })
      for (const { command } of agent.respawns) expect(command).toContain(ID)
    })
  })

  describe('of a Claude Code started by hand in a home that was added', () => {
    const started = async (starts: Start[]) => {
      const agent = await running('claude', { starts, unnamed: true })
      await listed(agent.a)
      expect(agent.before).toMatchObject({ claudeHome: null, transcriptPath: join(agent.a, PLACE.claude) })
      return agent
    }

    it('it runs in the new home, and its row says so', async () => {
      const agent = await started(['engine'])
      expect(await agent.run()).toMatchObject({ ok: true })
      expect(agent.respawns.map(({ env }) => env?.CLAUDE_CONFIG_DIR)).toEqual([agent.b])
      for (const row of [agent.row(), saved()]) expect(row).toMatchObject({ ...agent.inHome(agent.b), launch: { state: 'ready' } })
    })

    it('it goes back to its own home when none comes up in the new one, and its row names that one from then on', async () => {
      const agent = await started(['nothing', 'engine'])
      expect(await agent.run()).toMatchObject({ ok: false, error: 'RESTART_FAILED', reason: 'old_home' })
      expect(agent.respawns.map(({ env }) => env?.CLAUDE_CONFIG_DIR)).toEqual([agent.b, agent.a])
      for (const row of [agent.row(), saved()]) expect(row).toMatchObject({ ...agent.inHome(agent.a), claudeHome: agent.a, launch: { state: 'ready' } })
    })

    it('it is stopped, to be resumed in its own home, when neither brings one', async () => {
      const agent = await started(['nothing', 'nothing'])
      expect(await agent.run()).toMatchObject({ ok: false, reason: 'none' })
      expect(stoppedAgents.get(agent.agentId)).toMatchObject({ claudeHome: agent.a, transcriptPath: join(agent.a, PLACE.claude) })
    })

    it('a person who writes meanwhile keeps it: nothing was stopped, and its row is as it was', async () => {
      const agent = await started(['engine'])
      agent.during.look = () => agent.send()
      expect(await agent.run()).toMatchObject({ ok: false, error: 'SESSION_NOT_IDLE' })
      expectUntouched(agent)
    })
  })

  // Its way back is to System default, but nothing was stopped: it runs in its own folder still (#6416).
  it.each(['claude', 'codex'] as const)('a %s in a folder on no list, written to once its restart is on disk: its row names what it did', async (engine) => {
    const agent = await running(engine, { unnamed: engine === 'claude' }), kept = engine === 'claude' ? 'projects' : 'sessions'
    const standard = join(root, 'home', `.${engine}`)
    mkdirSync(standard, { recursive: true })
    symlinkSync(join(agent.a, kept), join(standard, kept), 'junction')
    const write = agent.deps.registry.beginHomeRestart.getMockImplementation()!
    agent.deps.registry.beginHomeRestart.mockImplementation(async (...args) => { const row = await write(...args); agent.send(); return row })
    expect(await agent.run()).toMatchObject({ ok: false, error: 'SESSION_NOT_IDLE' })
    expect(calls).toContain('record on disk')
    expectUntouched(agent)
  })

  describe('at the bound of every step', () => {
    const { look, record, stop, start } = HOME_RESTART_MS
    const after = <T>(ms: number, value: T) => new Promise<T>((resolve) => { setTimeout(() => resolve(value), ms) })

    /** A restart whose every step before the stop takes its bound and whose two tries never end, with [terminate] for its
     *  stop: its answer, and how long after the hold began what came as the old engine was being stopped was refused. */
    async function atItsBounds(terminate: (into: NonNullable<Parameters<HomeRestartDeps['paneSwapDeps']>[5]>) => ReturnType<RestartAgentDeps['terminate']>) {
      const agent = await running('claude')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
      let row = structuredClone(agent.before), began = NaN, ended = NaN
      const respawn = vi.fn(never)
      const restart = createHomeRestart({
        ...agent.deps,
        gate: { ...agent.deps.gate, hold: (id) => { agent.gate.hold(id); began = performance.now() } },
        idle: { ...agent.idle, activity: () => after(look - 1, { activity: 'idle', dialog: null }) },
        registry: {
          ...agent.deps.registry, byAgent: () => row,
          beginHomeRestart: async (_id, nativeToken, to) => {
            if (row.launch?.state === 'starting') return never()
            await after(record - 1, 0)
            return row = { ...row, processIdentity: null, launch: { state: 'starting', nativeToken, home: to } }
          },
        },
        paneSwapDeps: (_row, _place, _launch, _mode, _current, into) => ({
          holdOpen: async () => ({ ok: true }), terminate: () => terminate(into!),
          respawn, waitForProcess: never, engineEnded: never, buildArgv: () => [], log: () => {},
        }),
        retainExitedSession: async () => {},
      })
      const answer = restart.run(row, { backend: { paneState: async () => ENDED } as unknown as RestartTarget['backend'], runtime: PANE }, ask(agent.b), () => true)
      await until(() => agent.gate.holding(agent.agentId))
      agent.gate.enqueue('another agent', async () => {})
      // Queued once the old engine is being stopped: nothing is refused for it.
      await vi.advanceTimersByTimeAsync(look + record + 1_000)
      agent.gate.enqueue(agent.agentId, async () => {}, () => { ended = performance.now() })
      await vi.advanceTimersByTimeAsync(80_000)
      return { answer: await answer, held: ended - began, respawns: respawn.mock.calls.length }
    }

    it('is over within 88 s, under what a waiting sender is given', async () => {
      expect([look, record, stop, start]).toEqual([5_000, 5_000, 13_000, 30_000])
      expect(look + record + stop + start + record + start).toBe(88_000)
      expect(88_000).toBeLessThan(HOLD_WAIT_MS)
      const { answer, held, respawns } = await atItsBounds(async (into) => { into.stopping(); return after(stop - 1, 'killed') })
      expect(answer).toMatchObject({ error: 'RESTART_FAILED', reason: 'none' })
      expect([held, respawns]).toEqual([88_000 - 3, 2])
    })

    // Signalled, and gone only once its stop was given up: by the time a stop may take both tries fit, and a moment later none does.
    it.each<[string, number, number, number]>([['while both tries fit', stop - 500, 2, 88_000], ['too late for them', stop + 500, 0, 29_000]])(
      'is over within 88 s with an old engine that leaves %s', async (_when, leaves, tries, bound) => {
        const { answer, held, respawns } = await atItsBounds(async (into) => {
          into.stopping()
          into.signalled()
          setTimeout(() => { computer.processes = [] }, leaves)
          return after(stop - 1_000, 'failed')
        })
        expect(answer).toMatchObject({ error: 'RESTART_FAILED', reason: 'none' })
        expect(respawns).toBe(tries)
        expect(held).toBeLessThanOrEqual(bound)
      })
  })

  describe('refuses, with nothing stopped and what waited given to the old engine once,', () => {
    it.each<CloseActivity>(['working', 'needs_input', 'draft', 'unknown'])('a harness that is %s', async (activity) => {
      const agent = await running('claude')
      agent.idle.activity.mockImplementation(async () => { agent.send(); return { activity, dialog: null } })
      expect(await agent.run()).toEqual({ ok: false, error: 'SESSION_NOT_IDLE', reason: activity, detail: expect.any(String) })
      expect(agent.delivered).toEqual(['old'])
      expectUntouched(agent)
    })

    it('one at a dialog that waits on the person and is no refusal of its conversation, its kind named or not', async () => {
      const agent = await running('codex')
      agent.idle.activity.mockImplementation(async () => ({ activity: 'needs_input', dialog: 'resume' }) as never)
      expect(await agent.run()).toMatchObject({ ok: false, error: 'SESSION_NOT_IDLE', reason: 'needs_input' })
      expectUntouched(agent)
    })

    it('one whose activity cannot be read', async () => {
      const agent = await running('claude')
      agent.idle.activity.mockRejectedValue(Error('fixture'))
      expect(await agent.run()).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'unknown' })
      expectUntouched(agent)
    })

    it.each<Moment>(['look', 'record', 'arm'])('one used by now, at the %s', async (moment) => {
      const agent = await running('claude')
      agent.during[moment] = () => agent.send()
      expect(await agent.run()).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'used' })
      expect(agent.delivered).toEqual(['old'])
      expectUntouched(agent)
    })

    it('one used as its background commands are counted', async () => {
      const agent = await running('claude')
      agent.idle.backgroundCommands.mockImplementation(async () => { agent.send(); return 0 })
      expect(await agent.run()).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'used' })
      expect(agent.delivered).toEqual(['old'])
      expect(calls).not.toContain('record on disk')
      expectUntouched(agent)
    })

    // Past the gate before it closed: the gate counts only what comes in the hold, so where it waits is asked.
    describe('with input already on its way,', () => {
      /** The messages' own controller over this agent's gate. A message typed into its pane waits there for [lands]. */
      const inputOf = (agent: Awaited<ReturnType<typeof running>>) => {
        let lands!: () => void
        const landed = new Promise<void>((resolve) => { lands = resolve })
        const input = new SessionInputController({ readScreen: readInlineScreen, submission: inlineSubmission, moveGate: agent.gate,
          getSession: () => agent.row(), validateRuntime: async () => true, sendKey: async () => true, onError: vi.fn(),
          inject: async () => { await landed; agent.delivered.push(computer.engine?.startMarker); return true } })
        agent.deps.inputUnderWay.mockImplementation((id) => input.underWay(id))
        return { input, lands }
      }

      it.each<[string, Moment | null]>([['after the restart\'s answer', null], ['as the harness is looked at', 'look']])(
        'a message typed %s', async (_when, moment) => {
          const agent = await running('claude'), { input, lands } = inputOf(agent)
          input.submit(agent.agentId, 'sent before the restart')
          if (moment) agent.during[moment] = async () => { lands(); await until(() => agent.delivered.length > 0) }
          expect(await agent.run()).toEqual({ ok: false, error: 'SESSION_NOT_IDLE', reason: 'used', detail: expect.any(String) })
          lands()
          await until(() => agent.delivered.length > 0)
          input.forget(agent.agentId)
          expect(agent.delivered).toEqual(['old'])
          expect(calls).not.toContain('record on disk')
          expectUntouched(agent)
        })

      it('a caller that holds its pane: its question being answered, the model picker', async () => {
        const agent = await running('claude'), { input } = inputOf(agent)
        const letGo = input.acquireControl(agent.agentId)!
        expect(await agent.run()).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'used' })
        expectUntouched(agent)
        letGo()
        expect(await agent.run()).toMatchObject({ ok: true })
      })

      it('a write that begins once it was looked at, and ended by the stop', async () => {
        const agent = await running('claude')
        agent.during.record = () => { agent.deps.inputUnderWay.mockReturnValueOnce(true) }
        expect(await agent.run()).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'used' })
        expectUntouched(agent)
      })
    })

    it.each<Moment>(['record', 'arm'])('a turn that begins and ends between the look and the stop, at the %s', async (moment) => {
      const agent = await running('claude')
      agent.during[moment] = () => { agent.idle.current.mockReturnValueOnce(false) }
      expect(await agent.run()).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'unknown' })
      expectUntouched(agent)
    })

    it.each<Moment>(['look', 'record', 'arm'])('a conversation a byte longer than its copy, at the %s', async (moment) => {
      const agent = await running('claude')
      agent.during[moment] = () => appendFileSync(join(agent.a, PLACE.claude), '\n')
      expect(await agent.run()).toMatchObject({ error: 'AGENT_CHANGED' })
      expectUntouched(agent)
    })

    it('another conversation than the one that was copied', async () => {
      const agent = await running('claude'), other = '0199a213-81c0-7800-8aa1-bbab2a035a54', path = join(agent.a, 'projects', '-work', `${other}.jsonl`)
      writeFileSync(path, TEXT)
      agent.during.look = async () => {
        await registry.register({ engine: 'claude', sessionId: other, transcriptPath: path, cwd: join(root, 'work'), runtimes: [PANE], processIdentity: OLD, source: 'clear' })
        agent.before = structuredClone(agent.row()!)
      }
      expect(await agent.run()).toMatchObject({ error: 'AGENT_CHANGED' })
      expect(agent.row()!.sessionId).toBe(other)
      expectUntouched(agent)
    })

    it('one that is gone', async () => {
      const agent = await running('claude')
      agent.during.look = () => registry.confirmEngineExit(agent.agentId, 'remove')
      expect(await agent.run()).toMatchObject({ error: 'AGENT_CHANGED' })
      expect([agent.signals, agent.respawns]).toEqual([[], []])
    })

    it('running background commands, unless they may end; a count nobody knows is no reason', async () => {
      const agent = await running('claude')
      agent.idle.backgroundCommands.mockResolvedValue(2)
      expect(await agent.run()).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'background' })
      expectUntouched(agent)
      agent.idle.backgroundCommands.mockResolvedValue(null)
      expect(await agent.run()).toMatchObject({ ok: true })
    })

    // Left under the home's key, nothing would find it to delete once the row names another.
    it('what was saved of it that cannot be taken along, before anything is held', async () => {
      const agent = await running('codex')
      agent.deps.checkpoints.dropHome.mockRejectedValue(Error('ENOSPC'))
      expect(await agent.run()).toEqual({ ok: false, error: 'RESTART_FAILED', reason: 'old_home', detail: expect.any(String) })
      expect(agent.deps.checkpoints.dropHome).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: agent.agentId, codexHome: agent.a }))
      expect(calls).not.toContain('hold')
      expectUntouched(agent)
    })

    it('a Stop that comes while that is taken along', async () => {
      const agent = await running('codex')
      agent.deps.checkpoints.dropHome.mockImplementation(async () => { agent.cancel() })
      expect(await agent.run()).toMatchObject({ error: 'AGENT_CHANGED' })
      expect(calls).not.toContain('hold')
      expectUntouched(agent)
    })

    // An agent already inactive keeps the same receipt when discovery keeps it for a second look: only the mark says its
    // pane ended with its server meanwhile, and a pane of its id is a new server's (#5708).
    it('one whose pane ends with its server while that is taken along, touching no pane of its id', async () => {
      const agent = await running('codex')
      registry.setActive(agent.agentId, false)
      agent.before = structuredClone(agent.row()!)
      let ended = false
      Object.assign(agent.deps.agentReconciler, { endedWithServer: vi.fn(() => ended) })
      agent.deps.checkpoints.dropHome.mockImplementation(async () => { ended = true })
      expect(await agent.run()).toMatchObject({ error: 'AGENT_CHANGED' })
      expect(agent.deps.agentReconciler.holdRoute).not.toHaveBeenCalled()
      expect(calls).not.toContain('hold')
      expectUntouched(agent)
    })

    it('a record that cannot be written', async () => {
      const agent = await running('claude')
      agent.deps.registry.beginHomeRestart.mockRejectedValue(Error('ENOSPC'))
      expect(await agent.run()).toEqual({ ok: false, error: 'RESTART_FAILED', reason: 'old_home', detail: expect.any(String) })
      expectUntouched(agent)
    })

    it('a record whose write is not confirmed, and takes it back', async () => {
      const agent = await running('claude')
      agent.deps.registry.beginHomeRestart.mockImplementation(async (...args) => { await registry.beginHomeRestart(...args); throw Error('EIO') })
      expect(await agent.run()).toEqual({ ok: false, error: 'RESTART_FAILED', reason: 'old_home', detail: expect.any(String) })
      expectUntouched(agent)
      expect(saved().processIdentity).toEqual(OLD)
    })

    it.each<[string, Partial<RestartAgentDeps>, object]>([
      ['a launch this computer cannot start', { launchRefusal: () => 'It cannot start here.' }, { error: 'ENGINE_LAUNCH_REFUSED' }],
      ['a pane that cannot be started again', { respawnRefusal: async () => 'tmux is too old.' }, { error: 'RESTART_FAILED', reason: 'old_home' }],
      ['a pane that cannot be kept open', { holdOpen: async () => ({ ok: false }) }, { error: 'RESTART_FAILED', reason: 'old_home' }],
      ['a pane that does not say', { holdOpen: async () => { throw Error('fixture') } }, { error: 'RESTART_FAILED', reason: 'old_home' }],
    ])('%s', async (_what, over, answer) => {
      const agent = await running('claude'), { paneSwapDeps } = agent.deps
      agent.deps.paneSwapDeps = (...args) => ({ ...paneSwapDeps(...args), ...over })
      expect(await createHomeRestart(agent.deps).run(agent.row()!, { backend: {} as never, runtime: PANE }, ask(agent.b), () => true))
        .toEqual({ ok: false, ...answer, detail: expect.any(String) })
      expectUntouched(agent)
    })

    it('hooks that changed since they were confirmed', async () => {
      const agent = await running('claude')
      agent.during.look = () => appendFileSync(join(agent.b, HOOKS.claude), ' ')
      expect(await agent.run()).toMatchObject({ error: 'NATIVE_LAUNCH_HELD' })
      expectUntouched(agent)
    })
  })

  it.each([['claude', 'settings.json'], ['codex', 'config.toml']] as const)('goes on when another %s writes %s of the new home as it is prepared (#6146)', async (engine, name) => {
    const agent = await running(engine), file = join(agent.b, name)
    let written = false
    disk.flushing = () => {
      if (written || !hooked(engine, agent.b)) return
      written = true
      writeFileSync(`${file}.other`, `${existsSync(file) ? readFileSync(file, 'utf8') : ''}\n`); renameSync(`${file}.other`, file)
    }
    try { expect(await agent.run()).toMatchObject({ ok: true }) } finally { disk.flushing = undefined }
    expect(written).toBe(true)
    expect(calls.filter((call) => call.startsWith('respawn'))).toEqual([`respawn ${agent.b}`])
    expect(agent.row()).toMatchObject({ agentId: agent.agentId, ...agent.inHome(agent.b) })
    expect(vi.mocked(console.warn).mock.calls.flat().filter((line) => String(line).includes('prepared again'))).toEqual([expect.stringContaining(`${name} changed · try 2`)])
  })

  it.each(['claude', 'codex'] as const)('goes on when a new %s writes to its settings as it starts (#6146)', async (engine) => {
    const agent = await running(engine)
    agent.during.publish = () => appendFileSync(join(agent.b, HOOKS[engine]), ' ')
    expect(await agent.run()).toMatchObject({ ok: true })
    expect(agent.row()).toMatchObject({ agentId: agent.agentId, sessionId: ID, processIdentity: computer.engine, ...agent.inHome(agent.b) })
  })

  it('refuses with one more background command than may end, and ends none', async () => {
    const agent = await running('claude')
    agent.idle.backgroundCommands.mockResolvedValue(3)
    expect(await agent.run({ endBackground: 2 })).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'background' })
    expectUntouched(agent)
  })

  it.each([2, 1])('lets the 2 background commands end that it was told of, with %i of them left', async (left) => {
    const agent = await running('claude')
    agent.idle.backgroundCommands.mockResolvedValue(left)
    const { paneSwapDeps } = agent.deps, ends: unknown[] = []
    agent.deps.paneSwapDeps = (...args) => { ends.push(args[5]?.endTree); return paneSwapDeps(...args) }
    expect(await agent.run({ endBackground: 2 })).toMatchObject({ ok: true })
    expect(ends).toEqual([true])
  })

  // Codex 0.175 at a conversation another app writes, or another account made: it waits on the person, with no work under
  // way, and another home is the way out of it. The reading's flag alone says so; nothing is typed at it (#5900).
  it('goes on for an engine that refused to open its conversation, as its screen waits on the person', async () => {
    const agent = await running('codex')
    agent.idle.activity.mockImplementation(async () => ({ activity: 'needs_input', dialog: 'open_elsewhere', refusesConversation: true }) as never)
    // Its dialog is the question open: the look's refusal stands in for it, and for nothing else.
    agent.idle.current.mockImplementation((_, refusing) => refusing === true)
    expect(await agent.run()).toMatchObject({ ok: true })
    expect(agent.row()).toMatchObject({ codexHome: agent.b })
  })

  it('goes on when the old engine writes as it exits', async () => {
    const agent = await running('claude')
    agent.during.stop = () => appendFileSync(join(agent.a, PLACE.claude), '{"type":"summary"}\n')
    expect(await agent.run()).toMatchObject({ ok: true })
  })

  it('goes back to the old home when the conversation cannot be prepared in the new one', async () => {
    const agent = await running('codex', { starts: ['engine'] })
    agent.during.prepare = () => { if (!calls.includes('again on disk')) throw new ResumePreparationError('not_owned_file', 'fixture') }
    expect(await agent.run()).toMatchObject({ error: 'RESTART_FAILED', reason: 'old_home' })
    expect(calls.filter((call) => call.startsWith('respawn'))).toEqual([`respawn ${agent.a}`])
    // The reply says only which home it runs in, so the log has to say why.
    expect(vi.mocked(console.log).mock.calls.flat().filter((line) => String(line).includes('could not prepare')))
      .toEqual(['[restart] codex could not prepare its conversation: not_owned_file'])
  })

  it('asks for no mode the engine stopped taking', async () => {
    const agent = await running('claude')
    await agent.run()
    expect(agent.respawns[0]!.command).toContain('--permission-mode')
    await registry.confirmEngineExit(agent.agentId, 'remove')
    fixture.help = '--dangerously-skip-permissions'; fixture.identity++
    const older = await running('claude')
    await older.run()
    expect(older.respawns[0]!.command).not.toContain('--permission-mode')
  })

  it('gives a long conversation\'s repair 4 s of a try, which then starts the engine on it as it is', async () => {
    const agent = await running('codex')
    let repairing = false, cut = false
    agent.during.prepare = async function (this: () => boolean) { repairing = true; await until(() => !this()); cut = true } as () => unknown
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // Gone already, so that its stop waits for nothing but one turn of the clock.
    computer.processes = []
    agent.during.server = () => { setImmediate(() => void vi.advanceTimersByTimeAsync(0)) }
    const answer = agent.run()
    await until(() => repairing)
    await vi.advanceTimersByTimeAsync(3_999)
    expect(cut).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await answer).toMatchObject({ ok: true })
    expect(cut).toBe(true)
  })

  it('a home restart whose prepareResume takes REPAIR_MS and RESTART_WAIT_MS still starts', async () => {
    // A worker that answers at no time: the core's wait ends the read, as the restart-read transport does (#6038).
    const read = vi.fn((_engine: string, _ask: unknown) => new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new EngineReadError('ENGINE_UNAVAILABLE')), RESTART_WAIT_MS)
    }))
    const agent = await running('codex', { read })
    let repairing = false, repaired = false
    agent.during.prepare = async function (this: () => boolean) { repairing = true; await until(() => !this()); repaired = true } as () => unknown
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    computer.processes = []
    agent.during.server = () => { setImmediate(() => void vi.advanceTimersByTimeAsync(0)) }
    const answer = agent.run()
    await until(() => repairing)
    await vi.advanceTimersByTimeAsync(4_000)
    // The read comes after the repair, never beside it, and is of the copy the new home resumes.
    await until(() => repaired)
    await new Promise((resolve) => setImmediate(resolve))
    expect(read).toHaveBeenCalledExactlyOnceWith('codex', expect.objectContaining({ sessionId: ID, transcriptPath: join(agent.b, PLACE.codex) }))
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS - 1)
    expect(agent.respawns).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(await answer).toMatchObject({ ok: true })
    expect(agent.respawns).toHaveLength(1)
    expect(agent.row()).toMatchObject({ ...agent.inHome(agent.b), processIdentity: { startMarker: 'start 1' } })
  })

  it('still tries the old home when its record cannot be written', async () => {
    const agent = await running('claude', { starts: ['nothing', 'engine'] })
    agent.during.again = () => { throw Error('ENOSPC') }
    expect(await agent.run()).toMatchObject({ error: 'RESTART_FAILED', reason: 'old_home' })
    expect(agent.row()).toMatchObject({ ...agent.inHome(agent.a), launch: { state: 'ready' }, processIdentity: { startMarker: 'start 2' } })
  })

  it('starts nothing more for a row that went between the two tries', async () => {
    const agent = await running('claude', { starts: ['nothing', 'engine'] })
    agent.during.again = () => registry.confirmEngineExit(agent.agentId, 'remove')
    expect(await agent.run()).toMatchObject({ error: 'AGENT_CHANGED' })
    expect(agent.respawns).toHaveLength(1)
    expect(agent.deps.retainExitedSession).not.toHaveBeenCalled()
  })

  it('marks the row to start again by itself when the guard holds the old home\'s launch too', async () => {
    const agent = await running('claude', { starts: ['nothing', 'held'] })
    let token: string | undefined
    agent.during.back = () => { agent.send(); token = (saved().launch as { nativeToken?: string }).nativeToken }
    expect(await agent.run()).toMatchObject({ error: 'RESTART_FAILED', reason: 'none' })
    expect(token).toEqual(expect.any(String))
    expect(agent.row()).toMatchObject({ ...agent.inHome(agent.a), launch: { state: 'held', startsAgain: true, nativeToken: token } })
    expect(agent.deps.announceSession).toHaveBeenCalledExactlyOnceWith(agent.row())
    expect(agent.deps.startAgain).toHaveBeenCalledExactlyOnceWith(agent.agentId)
    expect([agent.delivered, agent.refused]).toEqual([[], ['stopped']])
    expect(agent.deps.retainExitedSession).not.toHaveBeenCalled()
  })

  it.each<[string, TerminalPaneRead, boolean]>([
    ['gone', 'gone', true], ['one whose engine said its end', { dead: false, exitStatus: null, command: 'zsh', engineExit: 1 }, true],
    ['one nobody could ask', 'unknown', false], ['one that shows no end', { dead: false, exitStatus: null, command: 'zsh', engineExit: null }, false],
  ])('with no engine in either home ends the row only when its pane proves it: %s', async (_what, state, proven) => {
    const agent = await running('claude', { starts: ['nothing', 'nothing'] })
    agent.showPane(state)
    vi.spyOn(paneServers, 'of').mockReturnValue('41:9')
    expect(await agent.run()).toMatchObject({ reason: 'none' })
    expect(new Set(agent.servers)).toEqual(new Set(['41:9']))
    // No second engine is started beside a late one: a `starting` record is not resumed.
    if (proven) expect([agent.row(), stoppedAgents.get(agent.agentId)?.sessionId]).toEqual([undefined, ID])
    else expect([agent.row()!.launch?.state, stoppedAgents.get(agent.agentId)]).toEqual(['starting', null])
  })

  it('keeps the row when an engine shows in the pane as its end is being written', async () => {
    const agent = await running('claude', { starts: ['nothing', 'nothing'] }), { retainExitedSession } = agent.deps
    const retain = retainExitedSession.getMockImplementation()!
    retainExitedSession.mockImplementation((...args) => { agent.showPane({ dead: false, exitStatus: null, command: 'claude', engineExit: null }); return retain(...args) })
    expect(await agent.run()).toMatchObject({ reason: 'none' })
    expect(agent.row()!.launch?.state).toBe('starting')
  })

  describe('of an engine that runs and cannot be published', () => {
    it('leaves it running, gives it what waited, and gives no reason', async () => {
      const agent = await running('claude')
      agent.during.publish = () => { agent.send(); throw Error('ENOSPC') }
      expect(await agent.run()).toEqual({ ok: false, error: 'RESTART_FAILED', detail: expect.any(String) })
      expect(agent.respawns).toHaveLength(1)
      expect(agent.row()!.launch).toMatchObject({ state: 'starting', home: { home: agent.b } })
      expect([agent.delivered, agent.refused]).toEqual([['start 1'], []])
      expect(agent.deps.attachSession).not.toHaveBeenCalled()
    })

    it('is the same when nothing can be asked of its pane any more', async () => {
      const agent = await running('claude')
      agent.during.publish = () => { computer.unreadable = true }
      expect(await agent.run()).toEqual({ ok: false, error: 'RESTART_FAILED', detail: expect.any(String) })
      expect(agent.respawns).toHaveLength(1)
    })

    it('is the same in the old home', async () => {
      const agent = await running('claude', { starts: ['nothing', 'engine'] })
      agent.during.publish = () => { agent.send(); throw Error('ENOSPC') }
      expect(await agent.run()).toEqual({ ok: false, error: 'RESTART_FAILED', detail: expect.any(String) })
      expect([agent.delivered, agent.refused]).toEqual([['start 2'], []])
    })

    it('is told after 30 s when the publication does not answer, and nothing of it lands later', async () => {
      const agent = await running('claude')
      let answered!: () => void
      agent.during.publish = () => new Promise<void>((resolve) => { answered = resolve })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      computer.processes = []
      agent.during.server = () => { setImmediate(() => void vi.advanceTimersByTimeAsync(0)) }
      const answer = agent.run()
      await until(() => !!answered)
      await vi.advanceTimersByTimeAsync(HOME_RESTART_MS.start)
      expect(await answer).toEqual({ ok: false, error: 'RESTART_FAILED', detail: expect.any(String) })
      answered()
      await until(() => agent.deps.registry.confirmLaunch.mock.settledResults[0]?.type === 'rejected')
      expect(agent.row()!.launch?.state).toBe('starting')
      expect(agent.respawns).toHaveLength(1)
    })

    it('goes back to the old home when that engine is gone meanwhile', async () => {
      const agent = await running('claude', { starts: ['engine', 'engine'] })
      agent.during.publish = () => { if (agent.respawns.length === 1) computer.engine = null }
      expect(await agent.run()).toMatchObject({ reason: 'old_home' })
      expect(agent.row()).toMatchObject({ ...agent.inHome(agent.a), processIdentity: { startMarker: 'start 2' } })
    })

    it('is done when discovery and the engine\'s hook settled the row first', async () => {
      const agent = await running('claude'), { confirmLaunch } = agent.deps.registry
      confirmLaunch.mockImplementation(async (...args) => { await registry.confirmLaunch(...args); throw Error('the registry owner changed') })
      expect(await agent.run()).toEqual({ ok: true, session: agent.row(), resumed: true })
      expect(agent.row()).toMatchObject({ ...agent.inHome(agent.b), processIdentity: { startMarker: 'start 1' } })
      expect(agent.deps.attachSession).toHaveBeenCalledOnce()
    })

    it('says only the kind of what kept it from being followed', async () => {
      const agent = await running('claude')
      agent.deps.attachSession.mockRejectedValue(Error(`no file ${root}`))
      expect(await agent.run()).toMatchObject({ ok: true })
    })
  })

  describe('of an old engine whose stop is not confirmed starts nothing', () => {
    it.each<[string, (agent: Awaited<ReturnType<typeof running>>) => void]>([
      ['it cannot be signalled', () => setAgentSignaller(() => { throw Object.assign(Error('fixture'), { code: 'EPERM' }) })],
      ['its server cannot be asked', (agent) => { agent.during.server = () => { throw Error('fixture') } }],
    ])('and has it back on the row when %s', async (_what, arrange) => {
      const agent = await running('claude')
      arrange(agent)
      agent.during.prepare = () => { throw Error('prepared') }
      expect(await agent.run()).toMatchObject({ error: 'RESTART_FAILED', reason: 'old_home' })
      expect(calls.at(-2)).toBe('release')
      expectUntouched(agent)
    })

    it('after 10 s, and signals nothing later', async () => {
      const agent = await running('claude')
      let answered!: () => void
      agent.during.server = () => new Promise<void>((resolve) => { answered = resolve })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const answer = agent.run()
      await until(() => !!answered)
      agent.send()
      await vi.advanceTimersByTimeAsync(HOME_RESTART_MS.stop)
      expect(await answer).toMatchObject({ error: 'RESTART_FAILED', reason: 'old_home' })
      answered()
      await vi.advanceTimersByTimeAsync(HOME_RESTART_MS.start)
      expect(agent.delivered).toEqual(['old'])
      expectUntouched(agent)
    })

    it('nor later, when nobody could say whether it runs and its server answers after all', async () => {
      const agent = await running('claude')
      let answered!: () => void
      agent.during.server = () => new Promise<void>((resolve) => { answered = resolve; computer.unreadable = true })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const answer = agent.run()
      await until(() => !!answered)
      await vi.advanceTimersByTimeAsync(HOME_RESTART_MS.stop)
      expect(await answer).toEqual({ ok: false, error: 'RESTART_FAILED', detail: expect.any(String) })
      computer.unreadable = false
      answered()
      for (let second = 0; second < 5; second++) { await vi.advanceTimersByTimeAsync(1_000); await new Promise((resolve) => setImmediate(resolve)) }
      expect([agent.signals, agent.respawns]).toEqual([[], []])
      expect(agent.row()!.launch?.state).toBe('starting')
    })

    it('until it is seen to be gone all the same, and goes on in the new home', async () => {
      const agent = await running('claude')
      agent.during.server = () => { Object.assign(computer, { engine: null, processes: [] }); throw Error('fixture') }
      expect(await agent.run()).toEqual({ ok: true, session: agent.row(), resumed: true })
      expect([agent.signals, agent.respawns.length]).toEqual([[], 1])
      expect(agent.row()).toMatchObject(agent.inHome(agent.b))
    })
  })

  describe('of an old engine that was told to stop and is still there when its stop is given up', () => {
    /** Its signals reach it and it runs on; [on] is told each of them. The clock is the test's, and stands while the disk
     *  is waited for. */
    const staying = async (on: (count: number) => void = () => {}) => {
      const agent = await running('claude'), sent: string[] = []
      setAgentSignaller((_pid, signal) => { sent.push(signal); if (sent.length === 1) agent.send(); on(sent.length) })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const answer = agent.run()
      await until(() => calls.includes('record on disk'))
      /** How long until [step] has ended for the [time]th time. */
      const ended = async (step: string, time: number) => {
        let waited = 0
        while (vi.mocked(console.log).mock.calls.filter(([line]) => String(line).includes(` home · ${step} · `)).length < time) {
          await vi.advanceTimersByTimeAsync(50); waited += 50
        }
        return waited
      }
      return { agent, sent, answer, ended }
    }

    it('goes on in the new home once it has left', async () => {
      const { agent, sent, answer, ended } = await staying((count) => {
        if (count === 2) setTimeout(() => { Object.assign(computer, { engine: null, processes: [] }) }, 2_000)
      })
      await ended('look', 2)
      expect(await answer).toEqual({ ok: true, session: agent.row(), resumed: true })
      expect(sent).toEqual(['SIGTERM', 'SIGKILL'])
      expect(agent.row()).toMatchObject({ ...agent.inHome(agent.b), processIdentity: { startMarker: 'start 1' } })
      expect(agent.respawns).toHaveLength(1)
      // Never to the engine on its way out.
      expect([agent.delivered, agent.refused]).toEqual([['start 1'], []])
    })

    it.each<[string, () => void]>([['it stays', () => {}], ['nobody can say any more', () => { computer.unreadable = true }]])(
      'says that it is not known which runs when %s, and starts none beside it', async (_what, then) => {
        const { agent, answer, ended } = await staying((count) => { if (count === 2) then() })
        await ended('look', 2)
        expect(await answer).toEqual({ ok: false, error: 'RESTART_FAILED', detail: expect.any(String) })
        expect([agent.delivered, agent.refused]).toEqual([[], ['stopped']])
        expect(agent.respawns).toEqual([])
        // Neither resumed nor started by a later pass: a Stop, then a resume.
        expect(agent.row()).toMatchObject({ processIdentity: null, launch: { state: 'starting', home: { home: agent.b } } })
      })

    it('hands it to a Stop that comes meanwhile, at once', async () => {
      const { agent, answer, ended } = await staying()
      await ended('stop', 1)
      agent.cancel()
      expect(await ended('look', 2)).toBeLessThan(1_000)
      expect(await answer).toMatchObject({ error: 'AGENT_CHANGED' })
      expect(agent.row()).toMatchObject({ ...agent.inHome(agent.a), processIdentity: OLD, launch: { state: 'ready' } })
      expect([agent.delivered, agent.refused]).toEqual([[], ['stopped']])
    })
  })

  describe.each(['claude', 'codex'] as const)('whose %s engine reports by its own hook', (engine) => {
    it.each(['before its publication', 'as that lets the pane go', 'after it'].flatMap((order) => ['as listed', 'by its real folder'].map((spelled) => [order, spelled])))(
      'is done in the new home when that comes %s, the home spelled %s', async (order, spelled) => {
        const agent = await running(engine), { discovered, hook, bound } = await hookServer(engine, agent)
        const to = link(agent.b, 'listed'), announced = join(spelled === 'as listed' ? to : agent.b, PLACE[engine])
        if (engine === 'claude') confirmHomes({ [VARIABLE.claude]: to })
        agent.during.publish = async () => {
          if (order === 'after it') void hook(announced)
          if (order === 'before its publication') { await discovered(); await hook(announced) }
        }
        if (order === 'as that lets the pane go') agent.during.release = () => hook(announced)
        expect(await agent.run({ home: to })).toMatchObject({ ok: true })
        await vi.waitFor(() => expect(bound).toHaveBeenCalledOnce(), { timeout: 10_000 })
        for (const row of [agent.row()!, saved()]) {
          expect(row).toMatchObject({ ...agent.inHome(to), transcriptPath: announced, processIdentity: { startMarker: 'start 1' } })
          expect(row.launch ?? { state: 'ready' }).toEqual({ state: 'ready' })
        }
        expect(agent.deps.attachSession).toHaveBeenCalledOnce()
        expect(agent.respawns).toHaveLength(1)
      })

    it.each(['before', 'after'])('is not called done while only discovery has recorded it, and its hook settles it later, written %s its answer', async (written) => {
      const agent = await running(engine), { discovered, hook, slowDisk } = await hookServer(engine, agent)
      agent.during.publish = async () => { await discovered(); throw Error('ENOSPC') }
      expect(await agent.run()).toEqual({ ok: false, error: 'RESTART_FAILED', detail: expect.any(String) })
      expect(agent.row()).toMatchObject({ ...agent.inHome(agent.a), launch: { state: 'ready', home: { home: agent.b } } })
      if (written === 'after') slowDisk()
      await hook(join(agent.b, PLACE[engine]))
      expect(agent.row()).toMatchObject({ ...agent.inHome(agent.b), processIdentity: { startMarker: 'start 1' } })
    })

    it.each(['before', 'after'])('goes back to the old home when the engine ended after its hook settled the new one, written %s its answer', async (written) => {
      const agent = await running(engine, { starts: ['engine', 'engine'] }), { discovered, hook, slowDisk } = await hookServer(engine, agent)
      let settled: RegisteredSession | undefined
      agent.during.publish = async () => {
        agent.during.publish = undefined
        await discovered()
        if (written === 'after') slowDisk()
        await hook(join(agent.b, PLACE[engine]))
        settled = structuredClone(agent.row())
        Object.assign(computer, { engine: null, processes: [] })
      }
      expect(await agent.run()).toMatchObject({ error: 'RESTART_FAILED', reason: 'old_home' })
      expect(settled).toMatchObject(agent.inHome(agent.b))
      for (const row of [agent.row()!, saved()]) expect(row).toMatchObject({ ...agent.inHome(agent.a), launch: { state: 'ready' }, processIdentity: { startMarker: 'start 2' } })
    })
  })

  describe.each(['claude', 'codex'] as const)('whose %s engine ended in the new home, its hook late,', (engine) => {
    it.each<[string, Moment]>([['as its publication is refused', 'publish'], ['once that was', 'refused'], ['as the second record is written', 'again'], ['after that record', 'back']])(
      'runs in the old home, as its record says, when the hook lands %s', async (_when, lands) => {
        const agent = await running(engine, { starts: ['engine', 'engine'] })
        await endsWithAHookLate(agent, engine, lands)
        let second: RegisteredSession | undefined
        const { back } = agent.during
        agent.during.back = async () => { second = saved(); await back?.() }
        expect(await agent.run()).toMatchObject({ error: 'RESTART_FAILED', reason: 'old_home' })
        // What a core that stops here leaves: nothing of the home that failed, and no process a late hook could be of.
        expect(second).toMatchObject({ ...agent.inHome(agent.a), processIdentity: null, resumeOnly: true, launch: { state: 'starting', home: { home: agent.a } } })
        for (const row of [agent.row()!, saved()]) {
          expect(row).toMatchObject({ ...agent.inHome(agent.a), launch: { state: 'ready' }, processIdentity: { startMarker: 'start 2' } })
          expect(row.launch).not.toHaveProperty('home')
          expect(row).not.toHaveProperty('resumeOnly')
        }
      })

    it('runs in the machine\'s default home again when it came from there', async () => {
      fixture.environment.HOME = process.env.HOME!
      const agent = await running(engine, { starts: ['engine', 'engine'], from: null })
      await endsWithAHookLate(agent, engine, 'refused')
      expect(await agent.run()).toMatchObject({ error: 'RESTART_FAILED', reason: 'old_home' })
      for (const row of [agent.row()!, saved()]) expect(row).toMatchObject({ ...agent.inHome(agent.a), launch: { state: 'ready' }, processIdentity: { startMarker: 'start 2' } })
    })

    it('is stopped in the old home when that brings no engine either', async () => {
      const agent = await running(engine, { starts: ['engine', 'nothing'] })
      await endsWithAHookLate(agent, engine, 'refused')
      expect(await agent.run()).toMatchObject({ error: 'RESTART_FAILED', reason: 'none' })
      expect(stoppedAgents.get(agent.agentId)).toMatchObject({ sessionId: ID, ...agent.inHome(agent.a) })
    })

    it('starts again by itself in the old home when the guard holds it there', async () => {
      const agent = await running(engine, { starts: ['engine', 'held'] })
      await endsWithAHookLate(agent, engine, 'refused')
      expect(await agent.run()).toMatchObject({ error: 'RESTART_FAILED', reason: 'none' })
      expect(agent.row()).toMatchObject({ ...agent.inHome(agent.a), launch: { state: 'held', startsAgain: true } })
    })

    // That hook put the row in the home that failed, and the disk took nothing that would have put it back.
    it.each<[string, Start]>([['stopped', 'nothing'], ['held to start again', 'held']])(
      'is %s in the old home when the second record could not be written', async (_what, second) => {
        const agent = await running(engine, { starts: ['engine', second] })
        await endsWithAHookLate(agent, engine, 'refused')
        const { refused } = agent.during
        let between: RegisteredSession | undefined
        agent.during.refused = async () => {
          await refused!()
          disk.wait = async () => { throw Error('ENOSPC') }
        }
        agent.during.back = () => { between = { ...agent.row()! }; disk.wait = undefined }
        expect(await agent.run()).toMatchObject({ error: 'RESTART_FAILED', reason: 'none' })
        expect(between).toMatchObject(agent.inHome(agent.b))
        await registry.flush()
        const kept = second === 'held' ? [agent.row()!, saved()] : [stoppedAgents.get(agent.agentId)!]
        for (const row of kept) expect(row).toMatchObject({ sessionId: ID, resumeOnly: true, ...agent.inHome(agent.a), launch: { state: second === 'held' ? 'held' : 'ready' } })
      })
  })

  // Every step a Stop can come in: the engines started by then, and none after it.
  it.each<[Moment, number, Start[]]>([
    ['look', 0, ['engine']], ['record', 0, ['engine']], ['arm', 0, ['engine']], ['server', 0, ['engine']], ['stop', 0, ['engine']],
    ['prepare', 0, ['engine']], ['respawn', 1, ['engine']], ['publish', 1, ['engine']], ['again', 1, ['nothing', 'engine']],
    ['back', 2, ['nothing', 'engine']],
  ])('starts no engine after a Stop in its %s, and gives back what waited', async (moment, engines, starts) => {
    const agent = await running('claude', { starts })
    agent.during[moment] = () => { agent.send(); agent.cancel() }
    expect(await agent.run()).toMatchObject({ ok: false, error: 'AGENT_CHANGED' })
    expect(agent.respawns).toHaveLength(engines)
    expect([agent.delivered, agent.refused]).toEqual([[], ['stopped']])
    expect(agent.deps.retainExitedSession).not.toHaveBeenCalled()
    // The Stop has the agent: its pane is not looked at for how the restart ended.
    expect(calls).not.toContain('pane')
    // Before anything of the old engine ended, the Stop finds its process on the row again.
    if (['look', 'record', 'arm'].includes(moment)) expect(agent.row()!.processIdentity).toEqual(OLD)
  })

  describe('and a core that hands over', () => {
    it.each<Moment>(['look', 'record', 'arm'])('cancels a restart before its stop, at the %s', async (moment) => {
      const agent = await running('claude')
      agent.during[moment] = () => agent.restart.stop()
      const answer = agent.run()
      expect(await answer).toMatchObject({ error: 'AGENT_CHANGED' })
      await agent.restart.settled()
      expectUntouched(agent)
    })

    it('waits for one past it', async () => {
      const agent = await running('claude')
      let settled = false, start!: () => void
      const reached = new Promise<void>((resolve) => {
        agent.during.respawn = () => { resolve(); return new Promise<void>((go) => { start = go }) }
      })
      const answer = agent.run()
      await reached
      agent.restart.stop()
      const waiting = agent.restart.settled().then(() => { settled = true })
      await new Promise((resolve) => setImmediate(resolve))
      expect(settled).toBe(false)
      start()
      expect(await answer).toMatchObject({ ok: true })
      await waiting
      expect(agent.row()).toMatchObject(agent.inHome(agent.b))
    })

    it('does not wait for one in its slow steps, which then holds nothing', async () => {
      let sync!: () => void
      const agent = await running('claude', { sync: () => new Promise((resolve) => { sync = () => resolve([]) }) })
      const answer = agent.run()
      await until(() => !!sync)
      agent.restart.stop()
      await agent.restart.settled()
      sync()
      expect(await answer).toMatchObject({ error: 'AGENT_CHANGED' })
      expect(calls).not.toContain('hold')
      expectUntouched(agent)
    })

    it('holds nothing when it comes as the slow steps end', async () => {
      const agent = await running('claude'), native = agent.deps.native
      let last = false
      agent.deps.native = async (...args) => {
        const inspected = await native(...args)
        // The old home's launch is asked for its evidence last of all, once the connections are in place.
        if (inspected.ok && !last) { last = true; const { launch } = inspected
          return { ...inspected, launch: Object.create(launch, { current: { value: () => { if (calls.length) agent.restart.stop(); return launch.current() } } }) } }
        return inspected
      }
      expect(await agent.run()).toMatchObject({ error: 'AGENT_CHANGED' })
      expect(calls).not.toContain('hold')
      expectUntouched(agent)
    })

    it('refuses the next one at once', async () => {
      const agent = await running('claude')
      agent.restart.stop()
      expect(await agent.run()).toMatchObject({ error: 'AGENT_CHANGED' })
      expect(agent.deps.native).not.toHaveBeenCalled()
    })
  })
})
