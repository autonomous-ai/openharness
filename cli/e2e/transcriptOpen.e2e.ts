/**
 * A transcript is read through the same checks each time it is opened: one that is not a regular file is not read, its
 * agent says so, and it goes on once it is one again. Real daemon, fake engines, signed out.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, constants, linkSync, mkdirSync, openSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { TRANSCRIPT_REPLACED } from '../src/engines/kit/identityScan.js'
import { notAFile } from '../src/testing/notAFile.js'
import { LocalClient, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'

type Row = Record<string, any>
const REFUSED = { error: 'ENGINE_TRANSCRIPT_REFUSED', retryable: false }

const row = async (c: LocalClient, id: string): Promise<Row | undefined> =>
  (await c.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)).agents.find((agent) => agent.id === id)
/** Both are asked for: a build without the words must not pass for one that says them. */
const inWords = (said: unknown): boolean => Boolean(said) && said === TRANSCRIPT_REPLACED
const saysSo = (c: LocalClient, id: string, what: string) =>
  until(`its words on ${what}`, async () => inWords((await row(c, id))?.namedState), 30_000, 250)
const bound = (c: LocalClient, id: string, what: string): Promise<Row> => until(`${what} bound`, async () => {
  const now = await row(c, id)
  return now?.status === 'active' && now.sessionId ? now : null
}, 60_000, 250)
const launch = async (c: LocalClient, cwd: string, name: string): Promise<Row> => {
  const made = await c.request('agent_create', { engine: 'claude', cwd, name, bypassPermission: true }, 60_000)
  expect(made.error, JSON.stringify(made)).toBeUndefined()
  return bound(c, made.agent.id, name)
}
const create = async (d: IsolatedDaemon, c: LocalClient, name: string): Promise<Row> => {
  const cwd = join(d.projectsDir, name)
  mkdirSync(cwd)
  return launch(c, cwd, name)
}

const saved = (d: IsolatedDaemon): Row[] => JSON.parse(readFileSync(join(d.dataDir, 'registry.json'), 'utf8'))
const pathOf = (d: IsolatedDaemon, id: string): string => saved(d).find((r) => r.agentId === id)!.transcriptPath
/** The transcript is kept beside, to be put back. Before a turn, whose records are then what the watch heard last: the
 *  link is an event of its own. */
const keep = (path: string): string => { linkSync(path, `${path}.kept`); return path }
const back = (path: string): void => { renameSync(`${path}.kept`, path) }
/** A kept one, while its engine writes on: put back with what it wrote meanwhile. */
const asideMidTurn = (path: string): (() => void) => {
  notAFile(path)
  const written = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  onTestFinished(() => closeSync(written))
  return () => { appendFileSync(`${path}.kept`, readFileSync(written)); back(path) }
}
/** Held no more, by its transcript or by a Stop or Cancel that came meanwhile. */
const goesOn = (c: LocalClient, was: Row) => until('the agent to go on', async () => {
  const now = await row(c, was.id)
  return now?.sessionId === was.sessionId && !now?.namedState && !now?.identityHold
}, 60_000, 250)
const started = (id: string, content: string) => (frame: Frame): boolean =>
  frame.type === 'turn_started' && frame.agentId === id && frame.payload?.userMessage === content
/** A turn that is left open. */
const opens = async (c: LocalClient, id: string, content: string): Promise<void> => {
  const open = c.next(started(id, content), 45_000, `turn_started (${content})`)
  c.send('message', { agentId: id, content })
  await open
}
const said = async (c: LocalClient, sessionId: string): Promise<string> =>
  JSON.stringify((await c.request('session_get', { sessionId, limit: 10 }, 15_000)).events)

/** The daemon's health, for this long. */
const staysUp = async (d: IsolatedDaemon, ms: number): Promise<void> => {
  const cores = d.coresStarted()
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((done) => setTimeout(done, 500))) {
    const health = await fetch(`http://127.0.0.1:${d.port}/api/health`, { signal: AbortSignal.timeout(5_000) })
    expect(health.status).toBe(200)
  }
  expect(d.coresStarted()).toBe(cores)
}
const draws = async (d: IsolatedDaemon, agent: Row): Promise<void> => {
  expect((await d.capture(String(agent.tmuxPane))).trim()).not.toBe('')
}

/** Copilot and Cursor, as far as a transcript goes: the test writes their records and sends their hooks, and a Cancel ends
 *  neither. Their Stop closes their turn; of these records, only Copilot's say that it is over. */
const OWN_ID = 'aaaaaaaa-1111-4222-8333-444444444444'
const own = {
  copilot: {
    path: (home: string) => join(home, 'session-state', OWN_ID, 'events.jsonl'),
    user: (text: string) => [{ type: 'user.message', data: { content: text }, id: text, parentId: '' }],
    answer: [{ type: 'assistant.message', data: { content: 'done' }, id: 'answer', parentId: '' }, { type: 'assistant.turn_end', data: {}, id: 'end', parentId: '' }],
    first: (cwd: string) => [{ type: 'session.start', data: { context: { cwd } } }],
    locks: true,
  },
  cursor: {
    path: (home: string) => join(home, 'projects', 'p', 'agent-transcripts', OWN_ID, `${OWN_ID}.jsonl`),
    user: (text: string) => [{ role: 'user', message: { content: [{ type: 'text', text }] } }],
    answer: [{ role: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } }],
    first: () => [],
    locks: false,
  },
}
type Own = keyof typeof own
const lines = (records: readonly object[]): string => records.map((record) => `${JSON.stringify(record)}\n`).join('')
const ownHome = (d: IsolatedDaemon, engine: Own): string => join(d.env.HOME!, `${engine}-home`)
/** Its stand-in, in the daemon's environment before it starts. */
const installOwn = (d: IsolatedDaemon, engine: Own): void => {
  const bin = join(d.root, 'bin', engine), kind = own[engine], path = kind.path(ownHome(d, engine))
  d.env[`${engine.toUpperCase()}_HOME`] = ownHome(d, engine)
  d.env[`${engine.toUpperCase()}_PATH`] = bin
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(bin, `#!${process.execPath}
if (process.argv.includes('--version') || process.argv.includes('--help')) { console.log('1.0.0 --force'); process.exit(0) }
const fs = require('node:fs');
process.title = ${JSON.stringify(engine)}.padEnd(120);
const interrupted = () => console.log('(interrupted)');
process.on('SIGINT', interrupted);
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (keys) => { if (keys.includes(3)) interrupted() });
if (${kind.locks}) fs.writeFileSync(${JSON.stringify(dirname(path))} + '/inuse.' + process.pid + '.lock', '');
fs.writeFileSync(${JSON.stringify(join(d.root, 'own.pid'))}, String(process.pid));
console.log('fixture-ready'); setInterval(() => {}, 1000);
`, { mode: 0o755 })
}
/** Its agent, bound and followed. */
const createOwn = async (d: IsolatedDaemon, c: LocalClient, engine: Own) => {
  const kind = own[engine], path = kind.path(ownHome(d, engine)), cwd = join(d.projectsDir, engine)
  mkdirSync(cwd)
  writeFileSync(path, lines(kind.first(cwd)))
  const made = await c.request('agent_create', { engine, cwd, bypassPermission: true }, 60_000)
  expect(made.error, JSON.stringify(made)).toBeUndefined()
  const id: string = made.agent.id, pane = String(made.agent.terminal?.runtimes?.[0]?.paneId ?? made.agent.tmuxPane)
  await until('the engine', async () => (await d.capture(pane)).includes('fixture-ready'), 20_000, 100)
  const callerPid = Number(readFileSync(join(d.root, 'own.pid'), 'utf8'))
  const hook = async (route: string, hookEvent: string): Promise<void> => {
    const reply = await fetch(`http://127.0.0.1:${d.port}/api/hook/${route}`, {
      method: 'POST', signal: AbortSignal.timeout(5_000),
      headers: { 'content-type': 'application/json', 'x-harness-hook-token': d.hookCredential() },
      body: JSON.stringify({ engine, sessionId: OWN_ID, cwd, tmuxPane: pane, callerPid, hookEvent, transcriptPath: path }),
    })
    expect(reply.status).toBe(200)
  }
  await hook('session-start', 'SessionStart')
  // It is attached twice as it starts, one after the other: a turn begun between them is shown as begun by both.
  await until('its transcript followed, and no attach of it left', async () => d.log().includes(`attached · engine=${engine}`)
    && !(await (await fetch(`http://127.0.0.1:${d.port}/api/status`, { headers: d.localHeaders() })).json() as { attaching: unknown[] }).attaching.length, 30_000, 100)
  const closed = () => d.log().split('\n').filter((line) => line.includes(`closed by its ${engine} Stop hook`)).length
  return { id, sessionId: OWN_ID, path,
    started: (text: string) => c.frames.filter(started(id, text)).length,
    /** A turn it begins, shown live. */
    begins: async (text: string): Promise<void> => {
      const live = c.next(started(id, text), 30_000, `turn_started (${text})`)
      appendFileSync(path, lines(kind.user(text)))
      await live
    },
    /** It answers, and its Stop closes the turn. */
    stops: async (): Promise<void> => {
      const before = closed(), ended = c.next((frame) => frame.type === 'turn_ended' && frame.agentId === id, 30_000, 'turn_ended')
      appendFileSync(path, lines(kind.answer))
      await hook('turn-stop', 'Stop')
      await until('its Stop to close the turn', () => closed() > before, 30_000, 100)
      await ended
    },
    /** With its turn over a Stop presses nothing (#6216): [interrupted] says so at the end. */
    cancelled: async (): Promise<void> => {
      c.send('cancel', { agentId: id })
      await row(c, id)
    },
    interrupted: async (): Promise<boolean> => (await d.capture(pane)).includes('(interrupted)') }
}

describe.skipIf(process.platform === 'win32')('a transcript that is not a regular file', () => {
  let daemon: IsolatedDaemon | undefined
  let client: LocalClient | undefined
  afterEach(async () => {
    client?.close()
    await daemon?.close()
    client = undefined
    daemon = undefined
  })
  /** `ready` is called before the daemon starts. */
  const start = async (ready: (d: IsolatedDaemon) => void = () => {}): Promise<[IsolatedDaemon, LocalClient]> => {
    const d = daemon = await IsolatedDaemon.create()
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}`) })
    ready(d)
    await d.start()
    return [d, client = await LocalClient.connect(d)]
  }

  it('is not read: its agent says so, the other goes on, and it recovers once it is one', async () => {
    const [d, c] = await start()
    const one = await create(d, c, 'one'), two = await create(d, c, 'two')
    await c.turn(one.id, 'hello')
    await c.turn(two.id, 'hello')
    const path = keep(pathOf(d, one.id))
    await c.turn(one.id, 'again')
    notAFile(path)
    await saysSo(c, one.id, 'the agent')
    await staysUp(d, 15_000)
    expect(inWords((await row(c, one.id))?.namedState), 'it still says so').toBe(true)
    expect((await row(c, two.id))?.namedState).toBeUndefined()
    const refused = `[transcript] refused · not-a-file · claude · ${one.sessionId.slice(0, 8)}`
    expect(d.log().split('\n').filter((line) => line.includes(refused))).toHaveLength(1)
    expect(d.log()).not.toContain(path)
    expect(await c.request('session_get', { sessionId: one.sessionId, limit: 10 }, 15_000)).toMatchObject(REFUSED)
    await draws(d, one)
    await c.turn(two.id, 'still here')
    back(path)
    await goesOn(c, one)
    await c.turn(one.id, 'and on')
    // Nothing reads it but its watch once that turn's own reads are over: no hook and no message comes with this record.
    await staysUp(d, 5_000)
    const heard = c.next(started(one.id, 'by hand'), 15_000, 'a record heard by its watch')
    appendFileSync(path, `${JSON.stringify({ type: 'user', uuid: randomUUID(), parentUuid: null, isSidechain: false, userType: 'external', entrypoint: 'cli',
      sessionId: one.sessionId, timestamp: new Date().toISOString(), message: { role: 'user', content: 'by hand' } })}\n`)
    await heard
  }, 240_000)

  it('a turn that ends while its agent is held is in the history with its recap, and the next one is live', async () => {
    const [d, c] = await start()
    const one = await create(d, c, 'one')
    await c.turn(one.id, 'hello')
    const path = keep(pathOf(d, one.id))
    await opens(c, one.id, '!until held')
    const stops = () => d.hookLog().split('\n').filter((line) => /\bStop\b.* ran in /.test(line)).length
    const before = stops(), putBack = asideMidTurn(path)
    await saysSo(c, one.id, 'the agent')
    writeFileSync(join(d.root, 'held.release'), 'narwhal')
    await until('its Stop', () => stops() > before, 30_000, 100)
    await staysUp(d, 3_000)
    expect(inWords((await row(c, one.id))?.namedState), 'it still says so').toBe(true)
    const recap = c.next((frame) => frame.type === 'turn_summary' && frame.agentId === one.id
      && JSON.stringify(frame.payload).includes('narwhal'), 60_000, 'its recap')
    putBack()
    await goesOn(c, one)
    await recap
    expect(await said(c, one.sessionId)).toContain('narwhal')
    await c.turn(one.id, 'and on')
  }, 240_000)

  it('a turn cancelled while its agent is held leaves nothing held, and the next one is live', async () => {
    const [d, c] = await start()
    const one = await create(d, c, 'one')
    await c.turn(one.id, 'hello')
    const path = keep(pathOf(d, one.id))
    await opens(c, one.id, '!hold')
    const putBack = asideMidTurn(path)
    await saysSo(c, one.id, 'the agent')
    c.send('cancel', { agentId: one.id })
    await until('its engine to take it', async () => (await d.capture(String(one.tmuxPane))).includes('(interrupted)'), 30_000, 250)
    await staysUp(d, 3_000)
    expect(inWords((await row(c, one.id))?.namedState), 'it still says so').toBe(true)
    putBack()
    await goesOn(c, one)
    expect((await row(c, one.id))?.activity?.state).not.toBe('working')
    expect(await said(c, one.sessionId)).toContain('!hold')
    await c.turn(one.id, 'and on')
  }, 240_000)

  it.each([['copilot', false], ['cursor', false], ['copilot', true], ['cursor', true]] as const)('%s: a transcript that was replaced, then is back, holds its agent no more, and the next turn is live: its turn closed by its Stop, then a Cancel: %s', async (engine, cancelled) => {
    const [d, c] = await start((starting) => installOwn(starting, engine))
    const one = await createOwn(d, c, engine)
    await one.begins('first')
    const path = keep(one.path)
    await one.stops()
    if (cancelled) await one.cancelled()
    notAFile(path)
    await saysSo(c, one.id, 'the agent')
    back(path)
    await goesOn(c, one).catch(async (late) => { throw new Error(`${late.message}, held: ${(await row(c, one.id))?.identityHold}`) })
    expect((await row(c, one.id))?.activity?.state).not.toBe('working')
    await one.begins('second')
    await one.stops()
    expect([one.started('first'), one.started('second'), await one.interrupted()]).toEqual([1, 1, false])
  }, 240_000)

  // The words on the agent tell the person to do exactly this.
  it('its agent is exited in its terminal, and a new one starts', async () => {
    const [d, c] = await start()
    const one = await create(d, c, 'one')
    await c.turn(one.id, 'hello')
    const path = keep(pathOf(d, one.id))
    await c.turn(one.id, 'again')
    notAFile(path)
    await saysSo(c, one.id, 'the agent')
    const pane = String(one.tmuxPane)
    const gone = c.next((frame) => frame.type === 'agent_deleted' && frame.payload?.agentId === one.id, 60_000, 'agent_deleted')
    await d.tmux.run('send-keys', '-t', pane, '-l', '!exit')
    await d.tmux.run('send-keys', '-t', pane, 'Enter')
    expect((await gone).payload?.successor, 'the shell that keeps the pane').toBeTruthy()
    await until('the pane to be a shell', async () => (await d.capture(pane)).includes('This pane is a shell now'), 30_000, 250)
    await until('the agent kept as stopped', async () => (await row(c, one.id))?.status === 'stopped', 30_000, 250)
    const fresh = await launch(c, join(d.projectsDir, 'one'), 'new')
    expect(fresh.sessionId).not.toBe(one.sessionId)
    expect(fresh.namedState).toBeUndefined()
    await c.turn(fresh.id, 'a new conversation')
    await staysUp(d, 5_000)
  }, 240_000)

  it('keeps the agent of a saved row: the live one says so, the stopped one stays listed', async () => {
    const [d, c] = await start()
    const live = await create(d, c, 'live'), stopped = await create(d, c, 'stopped')
    await c.turn(live.id, 'hello')
    await c.turn(stopped.id, 'hello')
    const paths = [pathOf(d, live.id), pathOf(d, stopped.id)]
    expect(await c.request('agent_close', { agentId: stopped.id, sessionId: stopped.sessionId, createdAt: stopped.createdAt, mode: 'now' }, 60_000))
      .toMatchObject({ closed: true })
    c.close()
    client = undefined
    await d.stop()
    const record = join(d.dataDir, 'stopped-agents', `${stopped.id}.json`)
    writeFileSync(join(d.dataDir, 'registry.json'), JSON.stringify(saved(d).map((r) => r.agentId === live.id ? { ...r, cwd: d.projectsDir } : r)))
    const kept = JSON.parse(readFileSync(record, 'utf8'))
    writeFileSync(record, JSON.stringify({ ...kept, session: { ...kept.session, cwd: d.projectsDir } }))
    for (const path of paths) notAFile(path)
    const cores = d.coresStarted()
    await d.start()
    const again = client = await LocalClient.connect(d)
    expect(d.coresStarted()).toBe(cores + 1)
    await saysSo(again, live.id, 'the live agent')
    await staysUp(d, 15_000)
    const now = (await row(again, live.id))!
    expect(now.project.cwd).toBe(d.projectsDir)
    await draws(d, now)
    expect((await row(again, stopped.id))?.status).toBe('stopped')
    expect(await again.request('session_get', { sessionId: stopped.sessionId, limit: 10 }, 15_000)).toMatchObject(REFUSED)
    const resumed = await again.request('agent_resume', { agentId: stopped.id }, 60_000)
    expect(resumed.error, JSON.stringify(resumed)).toBe('IDENTITY_UNAVAILABLE')
    expect((await row(again, stopped.id))?.status).toBe('stopped')
    await staysUp(d, 3_000)
  }, 240_000)

  it('does not bind its conversation until it is one', async () => {
    const id = 'aaaaaaaa-1111-4222-8333-444444444444'
    const [d, c] = await start((starting) => {
      // A Codex that writes no rollout of its own.
      writeFileSync(join(starting.binDir, 'codex'), `#!${process.execPath}
const fs = require('node:fs');
if (process.argv.includes('--version') || process.argv.includes('--help')) { console.log(process.argv.includes('--version') ? 'codex-cli 0.171.0' : '  -c, --config <key=value>\\n  -m, --model\\n  -s, --sandbox\\n  -a, --ask-for-approval\\n --approve-for-me\\n --dangerously-bypass-approvals-and-sandbox\\n --no-daemon\\nCommands:\\n  resume'); process.exit(0) }
if (process.argv.includes('app-server')) process.exit(0);
process.title = 'codex'.padEnd(120);
fs.writeFileSync(${JSON.stringify(join(starting.root, 'codex.pid'))}, String(process.pid));
console.log('fixture-codex-ready'); setInterval(() => {}, 1000);
`, { mode: 0o755 })
    })
    const cwd = join(d.projectsDir, 'native')
    mkdirSync(cwd)
    const made = await c.request('agent_create', { engine: 'codex', cwd, bypassPermission: true }, 60_000)
    expect(made.error, JSON.stringify(made)).toBeUndefined()
    const pane = String(made.agent.tmuxPane)
    await until('the engine', async () => (await d.capture(pane)).includes('fixture-codex-ready'), 20_000, 100)
    const folder = join(d.env.CODEX_HOME!, 'sessions', '2026', '11', '30')
    mkdirSync(folder, { recursive: true })
    const path = join(folder, `rollout-x-${id}.jsonl`)
    notAFile(path)
    const reply = await fetch(`http://127.0.0.1:${d.port}/api/hook/session-start`, {
      method: 'POST', signal: AbortSignal.timeout(5_000),
      headers: { 'content-type': 'application/json', 'x-harness-hook-token': d.hookCredential() },
      body: JSON.stringify({
        engine: 'codex', sessionId: id, cwd, tmuxPane: pane, hookEvent: 'SessionStart', transcriptPath: path,
        callerPid: Number(readFileSync(join(d.root, 'codex.pid'), 'utf8')),
      }),
    })
    expect([reply.status, await reply.json()]).toEqual([200, { pending: true }])
    await until('the agent held in the words', async () => inWords((await row(c, made.agent.id))?.identityHold), 10_000, 250)
    await staysUp(d, 10_000)
    await saysSo(c, made.agent.id, 'its pane')
    unlinkSync(path)
    writeFileSync(path, JSON.stringify({ type: 'session_meta', payload: { id, cwd, source: 'cli' } }) + '\n')
    await until('the conversation bound', async () => {
      const now = await row(c, made.agent.id)
      return now?.sessionId === id && !now?.identityHold
    }, 30_000, 250)
  }, 180_000)

  it('is not a transcript behind a link of the person\'s own, which is read as today', async () => {
    const [d, c] = await start((starting) => {
      const projects = starting.env.CLAUDE_PROJECTS_DIR!
      renameSync(projects, `${projects}-real`)
      symlinkSync(`${projects}-real`, projects)
    })
    const one = await create(d, c, 'one')
    await c.turn(one.id, 'hello')
    await c.turn(one.id, 'again')
    expect((await c.request('session_get', { sessionId: one.sessionId, limit: 10 }, 15_000)).events.length).toBeGreaterThan(0)
  }, 120_000)
})
