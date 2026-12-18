/**
 * What a restart into another home does before anything is held: who it refuses, what it writes in the new home, and the two
 * launches it hands on. The launches are the product's own (inspection, overrides, hooks), over throwaway homes; only
 * the engine's executable and its login shell's environment are given here.
 */
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inspectNativeLaunch } from '../../engines/nativeLaunch.js'
import { checkFolderAgain, createFolderCheck, FOLDER_BOUND_MS } from '../../lib/folderCheck.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { createConnectorsLink, SYNC_WAIT_MS } from '../connectorsLink.js'
import { createServiceLinks } from '../serviceLinks.js'
import { createLaunchHelpers } from './launch.js'
import { parseHomeAsk, prepareHomeRestart, type HomeAsk, type HomeLaunchDeps } from './restartHome.js'

type Engine = 'claude' | 'codex'

const fixture = vi.hoisted(() => ({ environment: {} as Record<string, string>, help: '', identity: 0, touched: [] as string[] }))
vi.mock('../../engines/kit/launchExecutable.js', async (original) => ({
  ...await original<object>(),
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
  return { ...actual, statSync: seen(actual.statSync), realpathSync: Object.assign(seen(actual.realpathSync), { native: seen(actual.realpathSync.native) }) }
})
vi.mock('../../lib/folderCheck.js', async (original) => {
  const actual = await original<typeof import('../../lib/folderCheck.js')>()
  return { ...actual, checkFolderAgain: vi.fn(actual.checkFolderAgain) }
})
// A disk flush is a full drive flush on macOS: a loaded machine takes a preparation past the product's 5 s.
vi.mock('../../engines/kit/nativeHookFiles.js', async (original) => {
  const actual = await original<typeof import('../../engines/kit/nativeHookFiles.js')>()
  return { ...actual, runHookPreparation: (...[files, work, options]: Parameters<typeof actual.runHookPreparation>) =>
    actual.runHookPreparation(files, work, { ...options, timeoutMs: 30_000 }) }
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
  fixture.identity++; fixture.touched = []
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks(); vi.mocked(checkFolderAgain).mockReset()
  rmSync(root, { recursive: true, force: true })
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

/** The steps it asks, as core/main.ts gives them. [store]: the environment a harness from the Store launches with. */
function world({ port = 19_473, store, sync = async () => [] }: { port?: number; store?: () => Record<string, string>
  sync?: HomeLaunchDeps['syncProfileHome'] } = {}) {
  const helpers = createLaunchHelpers({
    authority: () => () => true, prepareApiTools: () => {}, setGridLaunch: () => true, prepareResume: async () => ({ repairedItems: 0 }),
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
    expect(parseHomeAsk({ ...full, home: null, transcriptBytes: 12, endBackground: true }))
      .toEqual({ state: 'ok', ask: { home: null, sessionId: ID, transcriptBytes: 12, endBackground: true } })
  })

  it.each([
    ['a relative home', { home: 'homes/b' }], ['an empty home', { home: '' }], ['a home that is no text', { home: 7 }],
    ['a home with a control character', { home: `${absolute}\n` }], ['a home too long for a path', { home: absolute + 'b'.repeat(4096) }],
    ['no session', { sessionId: undefined }], ['an empty session', { sessionId: '' }], ['a session too long for one', { sessionId: 's'.repeat(257) }],
    ['no size', { transcriptBytes: undefined }], ['a size below zero', { transcriptBytes: -1 }], ['half a byte', { transcriptBytes: 1.5 }],
    ['a size past a safe integer', { transcriptBytes: 2 ** 53 }], ['a word for yes', { endBackground: 'yes' }],
  ])('refuses %s', (_what, over) => {
    expect(parseHomeAsk({ ...full, home: absolute, ...over })).toEqual({ state: 'invalid', detail: expect.any(String) })
  })
})

describe.each(['claude', 'codex'] as const)('a %s restart into another home', (engine) => {
  const inHome = (folder: string | null) => engine === 'codex' ? { codexHome: folder } : { claudeHome: folder }

  it('hands on the launch in the new home and the one back in the old, with the hooks and connections of the new in place', async () => {
    const a = home(engine, 'a'), b = home(engine, 'b'), session = row(engine, a), deps = world()
    const { into, back } = await prepared(deps, session, ask(b), always)

    const mark = engine === 'claude' ? { claudeConversationHome: a } : {}
    expect(into.row).toEqual({ ...session, ...inHome(b), ...mark, transcriptPath: join(b, PLACE[engine]) })
    expect(into.facts).toEqual({ home: b, transcriptPath: join(b, PLACE[engine]), ...(engine === 'claude' ? { conversationHome: a } : {}) })
    expect(into.overrides.env[VARIABLE[engine]]).toBe(b)
    expect(into.overrides.native!.movedConversation).toEqual(engine === 'claude' ? { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' } : undefined)
    expect(into.overrides.clearPaneEnv).toEqual([])
    expect(into.permission).toEqual({ permissionMode: 'auto', bypassPermission: true })
    expect(into.overrides.native!.ready!()).toBe(true)

    expect(back.row).toEqual(session)
    expect(back.facts).toEqual({ home: a, transcriptPath: join(a, PLACE[engine]) })
    expect(back.overrides.env[VARIABLE[engine]]).toBe(a)
    expect(back.overrides.native!.movedConversation).toBeUndefined()
    // A pane on a pty host keeps what it was created with: a launch without the mark takes the mark's variable out.
    expect(back.overrides.clearPaneEnv).toEqual(engine === 'claude' ? ['CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG'] : [])
    expect(back.overrides.native!.ready!()).toBe(true)
    expect(back.overrides.native!.token).not.toBe(into.overrides.native!.token)

    expect(hooked(engine, b)).toBe(true)
    expect(calls).toEqual([`${engine} ${b} true`])
  })

  it('goes to the machine\'s default home, whose connections every change keeps, and leaves a named one\'s variable out', async () => {
    const standard = home(engine, join('home', `.${engine}`)), a = home(engine, 'a'), deps = world()
    const { into } = await prepared(deps, row(engine, a), ask(null), always)
    // A Codex row names its home, the default's too, as a create's does.
    expect(into.facts).toEqual({ home: engine === 'codex' ? standard : null, transcriptPath: join(standard, PLACE[engine]), ...(engine === 'claude' ? { conversationHome: a } : {}) })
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
    expect(into.facts).toEqual({ home: b, transcriptPath: join(b, PLACE[engine]), ...(engine === 'claude' ? { conversationHome: null } : {}) })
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

    it.each(['the new home', 'the old home', 'the default home'])('%s on a computer that does not answer, in 2 s and with no synchronous call on it', async (which) => {
      const a = home(engine, 'a'), b = home(engine, 'b'), standard = home(engine, join('home', `.${engine}`))
      const gone = which === 'the new home' ? b : which === 'the old home' ? a : standard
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
      const waiting = prepareHomeRestart(deps, row(engine, a), ask(which === 'the default home' ? null : b), always).then((result) => { reply = result })
      await asking
      await vi.advanceTimersByTimeAsync(FOLDER_BOUND_MS)
      await waiting
      expect(reply).toEqual({ ok: false, error: 'CWD_NOT_FOUND', detail: expect.stringContaining('home') })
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

describe('the home a Claude Code conversation belongs to', () => {
  it('is kept from A to B to C', async () => {
    home('claude', 'a')
    const b = home('claude', 'b'), c = home('claude', 'c'), a = join(root, 'a')
    const { into, back } = await prepared(world({ port: 0 }), row('claude', b, { claudeConversationHome: a }), ask(c), always)
    expect(into.facts.conversationHome).toBe(a)
    expect(back.facts.conversationHome).toBe(a)
    expect(back.overrides.native!.movedConversation).toEqual({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' })
    expect(back.overrides.clearPaneEnv).toEqual([])
  })

  it.each(['its own name', 'a link to it'])('is dropped back in it, by %s', async (by) => {
    const a = home('claude', 'a'), b = home('claude', 'b'), to = by === 'its own name' ? a : link(a, 'listed')
    const { into } = await prepared(world({ port: 0 }), row('claude', b, { claudeConversationHome: a }), ask(to), always)
    expect(into.facts).toEqual({ home: to, transcriptPath: join(to, PLACE.claude) })
    expect(into.row).not.toHaveProperty('claudeConversationHome')
    expect(into.overrides.native!.movedConversation).toBeUndefined()
    expect(into.overrides.clearPaneEnv).toEqual(['CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG'])
  })

  it('is the default one where its conversations are kept there by setting', async () => {
    home('claude', join('home', 'kept')); const b = home('claude', 'b')
    fixture.environment.CLAUDE_PROJECTS_DIR = join(root, 'home', 'kept', 'projects')
    const session = row('claude', null, { transcriptPath: join(root, 'home', 'kept', PLACE.claude) })
    const { into } = await prepared(world({ port: 0 }), session, ask(b), always)
    expect(into.facts).toEqual({ home: b, transcriptPath: join(b, PLACE.claude), conversationHome: null })
  })

  it('is not looked for on a computer that does not answer', async () => {
    const away = join(root, 'away'), b = home('claude', 'b'), c = home('claude', 'c')
    vi.mocked(checkFolderAgain).mockImplementation(async (path) => path === away ? 'not-answering' : 'folder')
    const { into } = await prepared(world({ port: 0 }), row('claude', b, { claudeConversationHome: away }), ask(c), always)
    expect(into.facts.conversationHome).toBe(away)
    expect(fixture.touched).not.toContain(away)
  })
})
