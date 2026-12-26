/**
 * A restart into another home of the agent's engine whose core, or whole daemon, stops in between (#5661): the record a
 * restart writes before it stops the old engine is all that is left of it, and the engine's own first hook says which
 * home it runs in. Claude Code and Codex, with the fake engines, the conversation's files copied as the asker copies them.
 *
 * Each stop is at a step, never at a time: a tmux call of the swap held at a gate (harness/tmuxGate.ts), or the engine
 * held before it starts or before its first hook (fakeEngine.mjs `startupGate`, `firstHookGate`). Every one ends the same
 * way (`goesOn`): one engine, one row with the same agent id in the home that engine runs in, a turn answered there, no
 * second conversation on disk, and a receipt that starts nothing: unconfirmed, or what the restart had answered by then.
 */
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { paneStartFormat } from '../src/lib/nativePaneHold.js'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, fakeEngineShim, IsolatedDaemon, until, type DaemonOptions } from './harness/daemon.js'
import { linkHome } from './harness/movedHomes.js'
import { atVersion, withFault } from './harness/release.js'
import { TmuxGate } from './harness/tmuxGate.js'

type Engine = 'claude' | 'codex'
type Row = Record<string, any>
const engines: Engine[] = ['claude', 'codex']

/** A harness with one turn behind it in its first home, `a`, and its conversation copied into another, `b`. */
interface Moving {
  d: IsolatedDaemon
  engine: Engine
  gate: TmuxGate
  agentId: string
  sessionId: string
  pane: string
  /** The folder each home keeps its conversations in, and this one's file there. */
  a: { sessions: string; file: string }
  b: { home: string; sessions: string; file: string }
  /** What the asker sends, again for a retry. */
  ask: { agentId: string; home: string; sessionId: string; transcriptBytes: number; creationId: string }
}

const read = (file: string): string => { try { return readFileSync(file, 'utf8') } catch { return '' } }
/** The registry as it is on disk: what a core that stops now leaves. */
const saved = (d: IsolatedDaemon): Row[] => JSON.parse(readFileSync(join(d.dataDir, 'registry.json'), 'utf8')) as Row[]
/** The harness's own row, the only one but for [shells] terminals. */
const savedRow = (m: Moving, shells = 0): Row => {
  const all = saved(m.d), others = all.filter((row) => row.agentId !== m.agentId)
  expect(all).toHaveLength(1 + shells)
  expect(others.map((row) => [row.engine, row.sessionId])).toEqual(others.map(() => ['terminal', '']))
  return all.find((row) => row.agentId === m.agentId)!
}
const listed = async (client: LocalClient): Promise<Row[]> =>
  (await client.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)).agents
/** Every launch the fake engines were given, in order. */
const launches = (d: IsolatedDaemon): string[][] => read(join(d.root, 'launch-argv')).split('\n').filter(Boolean).map((line) => JSON.parse(line).args)
const conversations = (folder: string): string[] => {
  try { return (readdirSync(folder, { recursive: true }) as string[]).filter((name) => name.endsWith('.jsonl')) } catch { return [] }
}

/** The engine as every later start finds it, renamed over the old one as an upgrade lands. [probeGate] holds what the
 *  daemon asks a new executable before it starts it, `--help` and `--version`, as the fake engine's own gates hold a start. */
function install(m: Pick<Moving, 'd' | 'engine'>, extra: { startupGate?: string; firstHookGate?: string } = {}, probeGate?: string): void {
  const file = join(m.d.binDir, m.engine), shim = fakeEngineShim(m.engine, { ...m.d.engineConfig, ...extra })
  const held = probeGate && `if (/^--(help|version)$/.test(process.argv[2])) {
  const fs = process.getBuiltinModule('node:fs'), until = Date.now() + 60_000
  fs.writeFileSync(${JSON.stringify(`${probeGate}.waiting`)}, String(process.pid))
  while (!fs.existsSync(${JSON.stringify(`${probeGate}.release`)}) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
}\n`
  writeFileSync(`${file}.new`, held ? shim.replace('\n', `\n${held}`) : shim, { mode: 0o755 })
  renameSync(`${file}.new`, file)
}
/** A gate of the fake engine's own: there once it waits, with its pid, and let go by the test. */
const engineGate = (m: Moving, name: string) => {
  const path = join(m.d.root, name)
  return { path, waiting: () => until(`the engine to wait at its ${name}`, () => read(`${path}.waiting`) || null, 60_000, 5), release: () => writeFileSync(`${path}.release`, '') }
}

/** Engines on the daemon's tmux server, whichever pane: npm's Codex is a wrapper and its child, one engine in two. */
async function enginesRunning(d: IsolatedDaemon): Promise<number> {
  const roots = (await d.tmux.run('list-panes', '-a', '-F', '#{pane_pid}').catch(() => '')).split('\n').filter(Boolean).map(Number)
  const table = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n')
    .flatMap((line) => { const found = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line); return found ? [{ pid: Number(found[1]), ppid: Number(found[2]), command: found[3] }] : [] })
  const tree = new Set(roots)
  for (const pid of tree) for (const row of table) if (row.ppid === pid) tree.add(row.pid)
  const found = table.filter((row) => tree.has(row.pid) && /^(claude|codex)(\s|$)/.test(row.command))
  const pids = new Set(found.map((row) => row.pid))
  return found.filter((row) => !pids.has(row.ppid)).length
}

describe('a restart into another home whose core stops in between', () => {
  let daemon: IsolatedDaemon | undefined
  const clients: LocalClient[] = []
  afterEach(async () => {
    for (const client of clients.splice(0)) client.close()
    await daemon?.close()
    daemon = undefined
  })
  const connect = async (d: IsolatedDaemon, options: { tool?: boolean } = {}) => {
    const client = await LocalClient.connect(d, options)
    clients.push(client)
    return client
  }

  const moving = async (engine: Engine, options: DaemonOptions = {}): Promise<Moving> => {
    const d = await IsolatedDaemon.create({ ...options, env: { HARNESSD_INITIAL_BACKOFF_MS: '100', ...options.env } })
    daemon = d
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}\n---- hooks\n${d.hookLog()}`) })
    const gate = TmuxGate.install(d)
    const home = join(d.env.HOME!, `${engine}-b`), folder = engine === 'claude' ? 'projects' : 'sessions'
    mkdirSync(home, { mode: 0o700 })
    const cwd = join(d.projectsDir, `moving-${engine}`)
    mkdirSync(cwd)
    await d.start()
    const client = await connect(d)
    // Linked once the daemon is up, as a person does it: a start takes a folder of theirs with no agent on it off the list (#5896).
    await linkHome(client, engine, home)
    const created = await client.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = created.agent.id as string
    const now = () => listed(client).then((rows) => rows.find((row) => row.id === agentId))
    await until('the harness on its conversation', async () => (await now())?.sessionId || null, 60_000, 100)
    await client.turn(agentId, 'before the restart')
    const row = await until('the harness to be idle', async () => {
      const found = await now()
      return found?.activity?.state === 'idle' ? found : null
    }, 30_000, 50)
    const sessions = engine === 'claude' ? d.engineConfig.claudeProjectsDir : join(d.env.CODEX_HOME!, 'sessions')
    const file = saved(d)[0].transcriptPath as string
    const copy = join(home, folder, relative(realpathSync(sessions), realpathSync(file)))
    mkdirSync(dirname(copy), { recursive: true })
    copyFileSync(file, copy)
    return { d, engine, gate, agentId, sessionId: row.sessionId, pane: row.tmuxPane, a: { sessions, file }, b: { home, sessions: join(home, folder), file: copy },
      ask: { agentId, home, sessionId: row.sessionId, transcriptBytes: statSync(copy).size, creationId: randomUUID() } }
  }

  /** The restart, asked for as the accounts service asks: a tool. Its answer is not waited for. */
  const ask = async (m: Moving): Promise<LocalClient> => {
    const tool = await connect(m.d, { tool: true })
    tool.send('agent_restart', { requestId: m.ask.creationId, ...m.ask })
    return tool
  }
  const answer = (tool: LocalClient) => tool.waitFor((frame) => frame.type === 'agent_restart_result', 90_000, 'the restart\'s answer').then((frame) => frame.payload!)

  /** The core alone, as a crash ends it, and its master's next one once it is ready. The pid is the one this daemon's own
   *  master said, while it is that master's child. */
  const killCore = (m: Moving): (() => Promise<unknown>) => {
    const pid = m.d.corePid()!, from = m.d.log().length
    expect(Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }))).toBe(m.d.pid)
    process.kill(pid, 'SIGKILL')
    return () => until('the next core to be ready', () => /\[cli\] ready/.test(m.d.log().slice(from)), 60_000, 50)
  }
  /** The daemon whole: its master, its core and its services, one process group. */
  const killDaemon = async (m: Moving): Promise<void> => {
    const master = m.d.child!
    await m.d.kill()
    IsolatedDaemon.killGroup(master)
  }

  /** Home `b` on the list, once the start since [from] is done with it: it took the folder off, or left it there for the
   *  harness whose record still named it (#5896). A restart into a home off the list is refused before its receipt is read. */
  const linkedAgain = async (m: Moving, from: number): Promise<void> => {
    await until('the start to be done with the folder', () => /folder of the person's · (off|still on) the list/.test(m.d.log().slice(from)), 30_000, 50)
    await linkHome(await connect(m.d), m.engine, m.b.home)
  }

  /** As the record left it: nothing of the new engine, or of which home it is in, has been written since. */
  const pendingOnDisk = (m: Moving, to: 'a' | 'b' = 'b'): void => {
    const row = savedRow(m)
    expect(row).toMatchObject({ sessionId: m.sessionId, resumeOnly: true, launch: { state: 'starting' } })
    expect(row.processIdentity ?? null).toBeNull()
    expect(realpathSync(row.launch.home.transcriptPath)).toBe(realpathSync(m[to].file))
    expect(realpathSync(row.transcriptPath)).toBe(realpathSync(m.a.file))
  }

  /** What every stop ends in: the harness goes on in home [at], and only there. */
  const goesOn = async (m: Moving, at: 'a' | 'b', expected: { launches: number; pane?: string; receipt?: Row; shells?: number }): Promise<void> => {
    const { d, agentId, sessionId } = m, other = at === 'a' ? 'b' : 'a'
    const client = await connect(d), tool = await connect(d, { tool: true })
    await until('the harness to be active', async () => {
      const row = (await listed(client)).find((one) => one.id === agentId)
      return row?.status === 'active' && row.launch?.state !== 'starting' ? row : null
    }, 60_000, 100)
    // The receipt, asked for and then the restart sent again: neither starts anything (below).
    for (const said of [await tool.request('agent_create_status', { creationId: m.ask.creationId }), await tool.request('agent_restart', m.ask, 90_000)]) {
      expect(said, JSON.stringify(said)).toMatchObject(expected.receipt ?? { state: 'unconfirmed' })
    }

    const before = read(m[other].file)
    await client.turn(agentId, 'after the stop')
    expect(read(m[at].file).split('after the stop').length).toBeGreaterThan(1)
    expect(read(m[other].file)).toBe(before)

    const row = savedRow(m, expected.shells), field = m.engine === 'codex' ? 'codexHome' : 'claudeHome'
    expect(row).toMatchObject({ engine: m.engine, sessionId, processIdentity: expect.anything() })
    expect(row.launch?.home).toBeUndefined()
    expect(row.launch?.state ?? 'ready').toBe('ready')
    expect(realpathSync(row.transcriptPath)).toBe(realpathSync(m[at].file))
    const home = row[field] ?? null
    if (at === 'b') expect(home).toBe(m.b.home)
    else if (home !== null) expect(realpathSync(home)).toBe(realpathSync(dirname(m.a.sessions)))
    const rows = (await listed(client)).filter((one) => one.engine !== 'terminal')
    expect(rows.map((one) => [one.id, one.status, one.sessionId])).toEqual([[agentId, 'active', sessionId]])
    expect(rows[0][field] ?? null).toBe(home)
    if (expected.pane) expect(rows[0].tmuxPane).toBe(expected.pane)

    expect(await enginesRunning(d)).toBe(1)
    const made = launches(d)
    expect(made, JSON.stringify(made)).toHaveLength(expected.launches)
    // Never a fresh conversation, and no file of another in either home.
    for (const args of made.slice(1)) expect(args).toContain(sessionId)
    expect([...conversations(m.a.sessions), ...conversations(m.b.sessions)].map((name) => basename(name)))
      .toEqual([basename(m.a.file), basename(m.a.file)])
  }

  it.each(engines)('%s: killed before the restart is recorded: nothing was stopped, and nothing is left of it', async (engine) => {
    const m = await moving(engine)
    const before = savedRow(m), probe = engineGate(m, 'probe')
    // The restart looks at the executable it will start before it writes or stops anything.
    install(m, {}, probe.path)
    const tool = await ask(m)
    await probe.waiting()
    // Asked on the same connection, so the restart was taken first: it is under way, and not past that look.
    const status = await tool.request('agent_create_status', { creationId: m.ask.creationId })
    expect(status, JSON.stringify(status)).toMatchObject({ state: 'pending' })
    expect(savedRow(m)).toEqual(before)
    const ready = killCore(m)
    probe.release()
    await ready()
    await goesOn(m, 'a', { launches: 1, pane: m.pane })
  })

  it.each(engines)('%s: killed once the restart is recorded, before the old engine stops: it goes on in the home it was in', async (engine) => {
    const m = await moving(engine)
    m.gate.arm('before', 'keepPane')
    await ask(m)
    await m.gate.held()
    pendingOnDisk(m)
    await killCore(m)()
    await goesOn(m, 'a', { launches: 1, pane: m.pane })
  })

  /** A harness left with no engine is stopped, never started by itself, its conversation where it was; opened, it resumes
   *  there. A pane that outlived its engine is a terminal of its own from then on. */
  const opensWhereItWas = async (m: Moving, launchesSoFar: number, shells = 0): Promise<void> => {
    const client = await connect(m.d)
    const stopped = await until('the harness to be stopped', async () =>
      (await listed(client)).find((row) => row.id === m.agentId && row.status === 'stopped') ?? null, 60_000, 100)
    expect(stopped.sessionId).toBe(m.sessionId)
    expect(await enginesRunning(m.d)).toBe(0)
    expect(launches(m.d)).toHaveLength(launchesSoFar)
    const opened = await client.request('agent_resume', { agentId: m.agentId }, 90_000)
    expect(opened.error, JSON.stringify(opened)).toBeUndefined()
    await goesOn(m, 'a', { launches: launchesSoFar + 1, shells })
  }

  it.each(engines)('%s: killed once the old engine is stopped, before the new one is started: stopped, and opened again in the home it was in', async (engine) => {
    const m = await moving(engine)
    m.gate.arm('before', 'respawn')
    await ask(m)
    await m.gate.held()
    pendingOnDisk(m)
    expect(await enginesRunning(m.d)).toBe(0)
    await killCore(m)()
    await opensWhereItWas(m, 1, 1)
  })

  it.each(engines)('%s: killed while the new engine is starting: its first hook settles it in the new home', async (engine) => {
    const m = await moving(engine)
    const starting = engineGate(m, 'startup')
    install(m, { startupGate: starting.path })
    m.gate.arm('after', 'respawn')
    await ask(m)
    await m.gate.held()
    await starting.waiting()
    pendingOnDisk(m)
    const ready = killCore(m)
    await ready()
    starting.release()
    // A message typed while it draws its first screen can stay in its prompt, its sender told: not what this is about.
    await until('the hook to settle the home', () => !savedRow(m).launch?.home, 30_000, 20)
    await goesOn(m, 'b', { launches: 2, pane: m.pane })
  })

  it.each(engines)('%s: killed once the new engine is up, before its first hook: the hook settles it in the new home', async (engine) => {
    const m = await moving(engine)
    const hook = engineGate(m, 'first-hook')
    install(m, { firstHookGate: hook.path })
    m.gate.arm('after', 'respawn')
    await ask(m)
    await hook.waiting()
    await m.gate.held()
    pendingOnDisk(m)
    await killCore(m)()
    // The engine found by its pane is on the row again, and where it runs is still for its hook to say.
    const found = await until('the next core to find the engine in its pane', () => { const row = savedRow(m); return row.processIdentity ? row : null }, 30_000, 20)
    expect(found.launch.home.home).toBe(m.b.home)
    expect(realpathSync(found.transcriptPath)).toBe(realpathSync(m.a.file))
    hook.release()
    await until('the hook to settle the home', () => !savedRow(m).launch?.home, 30_000, 20)
    await goesOn(m, 'b', { launches: 2, pane: m.pane })
  })

  it.each(engines)('%s: killed once the new engine is published, before its first hook: it stays in the new home', async (engine) => {
    const m = await moving(engine)
    const hook = engineGate(m, 'first-hook')
    install(m, { firstHookGate: hook.path })
    const moved = await answer(await ask(m))
    expect(moved, JSON.stringify(moved)).toMatchObject({ state: 'created', resumed: true })
    await hook.waiting()
    expect(savedRow(m).launch?.home).toBeUndefined()
    await killCore(m)()
    hook.release()
    await goesOn(m, 'b', { launches: 2, pane: m.pane, receipt: { state: 'created', resumed: true } })
  })

  it.each(engines)('%s: the whole daemon killed before the new engine\'s first hook, which finds none: the hook settles the row itself', async (engine) => {
    const m = await moving(engine)
    const hook = engineGate(m, 'first-hook')
    install(m, { firstHookGate: hook.path })
    m.gate.arm('after', 'respawn')
    await ask(m)
    await hook.waiting()
    await m.gate.held()
    pendingOnDisk(m)
    await killDaemon(m)
    hook.release()
    const row = await until('the hook to settle the row', () => { const now = savedRow(m); return now.launch?.home ? null : now }, 30_000, 20)
    expect(row).toMatchObject({ sessionId: m.sessionId, [engine === 'codex' ? 'codexHome' : 'claudeHome']: m.b.home, processIdentity: expect.anything() })
    expect(realpathSync(row.transcriptPath)).toBe(realpathSync(m.b.file))
    await m.d.start()
    await goesOn(m, 'b', { launches: 2, pane: m.pane })
  })

  it.each(engines)('%s: the whole daemon killed before the old engine stops, and a prompt typed to it: its hook drops the new home', async (engine) => {
    const m = await moving(engine)
    m.gate.arm('before', 'keepPane')
    await ask(m)
    await m.gate.held()
    pendingOnDisk(m)
    await killDaemon(m)
    await m.d.tmux.run('send-keys', '-t', m.pane, '-l', 'typed with no daemon')
    await m.d.tmux.run('send-keys', '-t', m.pane, 'Enter')
    const row = await until('the hook to settle the row', () => { const now = savedRow(m); return now.launch?.home ? null : now }, 30_000, 20)
    expect(realpathSync(row.transcriptPath)).toBe(realpathSync(m.a.file))
    const from = m.d.log().length
    await m.d.start()
    await linkedAgain(m, from)
    await goesOn(m, 'a', { launches: 1, pane: m.pane })
  })

  it.each(engines)('%s: the computer restarted once the new engine is up, before its first hook: stopped, and opened again in the home it was in', async (engine) => {
    const m = await moving(engine)
    const hook = engineGate(m, 'first-hook')
    install(m, { firstHookGate: hook.path })
    m.gate.arm('after', 'respawn')
    await ask(m)
    await hook.waiting()
    await m.gate.held()
    pendingOnDisk(m)
    await killDaemon(m)
    await m.d.tmux.run('kill-server')
    install(m)
    const from = m.d.log().length
    await m.d.start()
    await linkedAgain(m, from)
    await opensWhereItWas(m, 2)
  })

  it.each(engines)('%s: killed while the guard holds the new engine: started again, in the home it was in', async (engine) => {
    const m = await moving(engine)
    m.gate.arm('before', 'respawn')
    await ask(m)
    await m.gate.held()
    pendingOnDisk(m)
    // Another engine where the one that was looked at stood: the guard in the new shell does not start it.
    install(m)
    m.gate.release()
    const token = savedRow(m).launch.nativeToken as string
    await until('the guard to hold the launch', async () => (await m.d.tmux.run('display-message', '-p', '-t', m.pane, paneStartFormat({ is: 'waiting', token })!)) === '1', 30_000, 20)
    pendingOnDisk(m)
    await killCore(m)()
    await goesOn(m, 'a', { launches: 2, pane: m.pane })
  })

  it.each(engines)('%s: killed on its way back, once the new home had refused it: it goes on in the home it was in', async (engine) => {
    const m = await moving(engine)
    const hook = engineGate(m, 'first-hook')
    install(m, { firstHookGate: hook.path })
    writeFileSync(join(m.b.home, 'refuse-resume'), '')
    m.gate.arm('after', 'respawn', 1)
    await ask(m)
    await hook.waiting()
    await m.gate.held()
    pendingOnDisk(m, 'a')
    await killCore(m)()
    hook.release()
    await goesOn(m, 'a', { launches: 3, pane: m.pane })
  })

  describe('for an update', () => {
    const FIRST = '43.0.1', NEXT = '43.0.2'
    let scratch = '', server: Server | undefined, manifest = ''
    /** Whether the manifest names the next build yet. */
    let offered = false
    const canary = (name: 'waiting' | 'release') => join(scratch, `canary.${name}`)

    beforeAll(async () => {
      scratch = mkdtempSync(join(tmpdir(), 'restart-home-update-'))
      const built = join(scratch, 'build')
      execFileSync(process.execPath, ['build-bundle.mjs'], { cwd: CLI_ROOT, env: { ...process.env, ADAPTER_VERSION: FIRST, BUNDLE_OUT_DIR: built }, stdio: 'pipe' })
      // The updater runs a build once before it stages it: the next one waits there for the test, so that the core is
      // asked to hand over at the step the restart is at, and at once.
      const next = Buffer.from(withFault(atVersion(readFileSync(join(built, 'cli.js'), 'utf8'), FIRST, NEXT), `if(process.argv[2]==="version"){const fs=process.getBuiltinModule("node:fs");`
        + `fs.writeFileSync(${JSON.stringify(canary('waiting'))},"");while(!fs.existsSync(${JSON.stringify(canary('release'))}))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10)}`))
      const notify = readFileSync(join(built, 'notify.mjs'))
      const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
      server = createServer((request, response) => {
        if (request.url === '/cli.js') { response.end(next); return }
        if (request.url === '/notify.mjs') { response.end(notify); return }
        if (request.url !== '/metadata.json' || !offered) { response.statusCode = 404; response.end(); return }
        response.end(JSON.stringify({ cli: { version: NEXT, cli: { url: `${manifest}/cli.js`, sha256: sha(next), size: next.length },
          notify: { url: `${manifest}/notify.mjs`, sha256: sha(notify), size: notify.length } } }))
      })
      await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done))
      manifest = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    })
    afterAll(async () => {
      await new Promise<void>((done) => server ? server.close(() => done()) : done())
      if (scratch) rmSync(scratch, { recursive: true, force: true })
    })

    /** A harness on an installed build of its own, the next one about to be staged. */
    const installed = async (engine: Engine): Promise<Moving> => {
      const dir = mkdtempSync(join(scratch, 'cli-'))
      for (const name of ['cli.js', 'notify.mjs']) copyFileSync(join(scratch, 'build', name), join(dir, name))
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n')
      for (const name of ['waiting', 'release'] as const) rmSync(canary(name), { force: true })
      offered = false
      const m = await moving(engine, { scriptPath: join(dir, 'cli.js'), env: {
        ADAPTER_CLI_DIR: dir, ADAPTER_UPDATE_DISABLE: 'false', ADAPTER_UPDATE_URL: `${manifest}/metadata.json`, ADAPTER_UPDATE_CHECK_MS: '500',
        ADAPTER_UPDATE_SLOT_SEC: '-1', HARNESS_TUI_MANIFEST_URL: `${manifest}/tui.json`, ADAPTER_RUNTIME_METADATA_URL: `${manifest}/runtime.json`,
        ADAPTER_GRID_RUNTIME_METADATA_URL: `${manifest}/grid.json`,
      } })
      offered = true
      await until('the updater to look at the next build', () => existsSync(canary('waiting')), 60_000, 20)
      return m
    }

    /** With the restart held at the gate: a message typed to the harness, then the core asked to hand over, then the
     *  restart let go, until the next build's core is ready. What became of the restart is in its receipt: the hand-over
     *  closes the connection it was asked on. */
    const handOver = async (m: Moving): Promise<void> => {
      const client = await connect(m.d), from = m.d.log().length
      client.send('message', { agentId: m.agentId, content: 'typed meanwhile' })
      // Frames of one connection are handled in their order: answered, the message before it was taken.
      await listed(client)
      writeFileSync(canary('release'), '')
      await until('the core to hand over', () => m.d.log().slice(from).includes(`[update] applying ${FIRST} → ${NEXT}`), 30_000, 5)
      m.gate.release()
      await until('the next build\'s core to be ready', () => /\[cli\] ready/.test(m.d.log().slice(from)), 90_000, 50)
    }
    /** What was typed meanwhile went to the engine in home [at], once, and was answered. */
    const typedOnce = async (m: Moving, at: 'a' | 'b'): Promise<void> => {
      // The prompt's own record, as each engine writes one: Claude Code's message, Codex's item.
      const said = (file: string) => read(file).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Row).filter((line) =>
        line.type === 'user' ? line.message.content === 'typed meanwhile'
          : line.payload?.item?.type === 'UserMessage' && line.payload.item.content[0].text === 'typed meanwhile').length
      await until('the message typed meanwhile to be in the conversation', () => said(m[at].file), 30_000, 50)
      expect([said(m.a.file), said(m.b.file)]).toEqual(at === 'a' ? [1, 0] : [0, 1])
    }

    it.each(engines)('%s: a hand-over before the old engine stops cancels the restart, and what was typed meanwhile goes to it', async (engine) => {
      const m = await installed(engine)
      m.gate.arm('before', 'keepPane')
      await ask(m)
      await m.gate.held()
      pendingOnDisk(m)
      const from = m.d.log().length
      await handOver(m)
      await linkedAgain(m, from)
      await typedOnce(m, 'a')
      await goesOn(m, 'a', { launches: 1, pane: m.pane, receipt: { state: 'failed', failure: { code: 'AGENT_CHANGED' } } })
    })

    it.each(engines)('%s: a hand-over once the old engine is stopped waits for the new one, and what was typed meanwhile goes to it', async (engine) => {
      const m = await installed(engine)
      m.gate.arm('before', 'respawn')
      await ask(m)
      await m.gate.held()
      pendingOnDisk(m)
      await handOver(m)
      await typedOnce(m, 'b')
      await goesOn(m, 'b', { launches: 2, pane: m.pane, receipt: { state: 'created', resumed: true } })
    })
  })
})
