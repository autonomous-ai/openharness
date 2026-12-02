/**
 * A resume (`agent_resume`) and a restore that rebuilds a dead pane each start a new grok, Command Code or Pi on the
 * conversation, and the attach after it folds the transcript only up to where that engine began (core/transcripts/
 * relaunch.ts). What the person sees stays as it was: the history page holds every turn written before, the last turn
 * is over whether it ended or died with its engine, no turn of it is told again live, the turn that ended unseen while
 * the daemon was down is recapped as caught up, and the new engine's next turn is live, once.
 *
 * An isolated daemon with stand-in engines that only note their pid, and records and hooks the test writes and posts as
 * each engine would (restartQueued.e2e.ts makes the same stand-ins).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, onTestFailed } from 'vitest'
import { commandcodeProjectSlug } from '../src/engines/commandcode/contract.js'
import { LocalClient, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'

type Row = Record<string, any>
type StandIn = 'grok' | 'commandcode' | 'pi'
type Path = 'resume' | 'restore'
type Last = 'ended' | 'running'
const SESSION = 'aaaaaaaa-1111-4222-8333-444444444444'

/** What each stand-in writes: where, a prompt, the records that end its turn, and the Stop hook's own fields. */
const ENGINES: Record<StandIn, { path: (home: string, cwd: string) => string; header: object[]; user: (text: string) => object; end: (text: string) => object[]; stop?: object }> = {
  grok: {
    path: (home, cwd) => join(home, 'sessions', encodeURIComponent(cwd), SESSION, 'updates.jsonl'),
    header: [],
    user: (text) => ({ params: { update: { sessionUpdate: 'user_message_chunk', content: { text } } } }),
    end: (text) => [{ params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: `grok says ${text}` } } } },
      { params: { update: { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' } } }],
  },
  commandcode: {
    path: (home, cwd) => join(home, 'projects', commandcodeProjectSlug(cwd), `${SESSION}.jsonl`),
    header: [],
    user: (text) => ({ type: 'message', id: `u-${text}`, message: { role: 'user', content: [{ type: 'text', text }], meta: { source: 'user' } } }),
    end: (text) => [{ type: 'message', id: `a-${text}`, message: { role: 'assistant', content: [{ type: 'text', text: `commandcode says ${text}` }], meta: { source: 'model' } } }],
    stop: {},
  },
  pi: {
    path: (home, cwd) => join(home, 'agent', 'sessions', `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`, `2026-11-15_${SESSION}.jsonl`),
    header: [{ type: 'session', version: 3, id: SESSION, timestamp: '2026-11-15T00:00:00.000Z' }],
    user: (text) => ({ type: 'message', id: `u-${text}`, parentId: null, message: { role: 'user', content: [{ type: 'text', text }] } }),
    end: (text) => [{ type: 'message', id: `a-${text}`, parentId: `u-${text}`, message: { role: 'assistant', content: [{ type: 'text', text: `pi says ${text}` }], stopReason: 'stop', model: 'fake/pi' } }],
  },
}
const lines = (records: readonly object[]) => records.map((record) => JSON.stringify(record) + '\n').join('')

let daemon: IsolatedDaemon | undefined
const clients: LocalClient[] = []
afterEach(async () => {
  for (const c of clients) c.close()
  clients.length = 0
  await daemon?.close()
  daemon = undefined
})

const connect = async (d: IsolatedDaemon): Promise<LocalClient> => {
  const c = await LocalClient.connect(d)
  clients.push(c)
  return c
}
const rowOf = async (c: LocalClient, id: string): Promise<Row | undefined> =>
  (await c.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)).agents.find((agent) => agent.id === id)
const isTurn = (type: string, id: string) => (frame: Frame) => frame.type === type && frame.agentId === id && !frame.replay
const prompted = (id: string, text: string) => (frame: Frame) => isTurn('turn_started', id)(frame) && frame.payload?.userMessage === text

/** A stand-in engine on its own daemon, bound to its conversation and announced. */
async function standIn(engine: StandIn) {
  const d = daemon = await IsolatedDaemon.create()
  onTestFailed(() => console.log(d.log()))
  const cwd = join(d.projectsDir, engine), home = join(d.env.HOME!, `${engine}-home`)
  const kind = ENGINES[engine], path = kind.path(home, cwd)
  const pidFile = join(d.root, 'engine.pid'), bin = join(d.root, 'bin', engine)
  d.env[`${engine.toUpperCase()}_HOME`] = home
  d.env[`${engine.toUpperCase()}_PATH`] = bin
  mkdirSync(dirname(path), { recursive: true })
  mkdirSync(cwd, { recursive: true })
  writeFileSync(path, lines(engine === 'pi' ? kind.header.map((record) => ({ ...record, cwd })) : kind.header))
  // Pi names its preallocated conversation in its process title (engines/pi/contract.ts).
  writeFileSync(bin, `#!${process.execPath}
if (process.argv.includes('--version') || process.argv.includes('--help')) { console.log('1.0.0 --force'); process.exit(0) }
if (!process.stdin.isTTY) process.exit(0);
${engine === 'pi' ? `process.title = ${JSON.stringify(`pi --session-id ${SESSION}`)}.padEnd(160);` : ''}
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
console.log('fixture-ready'); setInterval(() => {}, 1000);
`, { mode: 0o755 })
  await d.start()
  const rig = {
    d, engine, path, c: await connect(d), id: '', pane: '',
    pid: () => Number(readFileSync(pidFile, 'utf8')),
    said: (words: string, from = 0) => d.log().slice(from).split('\n').filter((l) => l.includes(words)).length,
    write: (...records: object[]) => appendFileSync(path, lines(records)),
    /** A hook as the engine's hook client posts it: again while the core asks it to (202, `retry`), as the client does. */
    hook: async (route: string, hookEvent: string, extra: object = {}): Promise<number> => (await until(`the ${hookEvent} hook taken`, async () => {
      const reply = await fetch(`http://127.0.0.1:${d.port}/api/hook/${route}`, {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', 'x-harness-hook-token': d.hookCredential() },
        body: JSON.stringify({ engine, sessionId: SESSION, cwd, tmuxPane: rig.pane, callerPid: rig.pid(), hookEvent, transcriptPath: path,
          ...(engine === 'pi' ? { runtimeHints: [{ backend: 'tmux', paneId: rig.pane }] } : {}), ...extra }),
      })
      return reply.status === 202 && (await reply.json() as { retry?: boolean }).retry ? null : reply.status
    }, 30_000, 100)),
    /** The current process's SessionStart, answered 200, the attach it starts logged, and no later attach of it left. */
    announce: async () => {
      const attached = rig.said(`attached · engine=${engine}`)
      expect(await rig.hook('session-start', 'SessionStart')).toBe(200)
      await until('the attach of its SessionStart', () => rig.said(`attached · engine=${engine}`) > attached || null, 30_000, 25)
      await d.noAttachLeft('of its start')
    },
    /** The turn [text] opens, live, by the prompt the engine writes. */
    prompts: async (text: string): Promise<Frame> => {
      const live = rig.c.next(prompted(rig.id, text), 15_000, `the turn ${text}`)
      rig.write(kind.user(text))
      return live
    },
    /** The turn [text] ended as the engine ends it: its records, then its Stop hook where it has one. */
    ends: async (text: string): Promise<Frame> => {
      const ended = rig.c.next(isTurn('turn_ended', rig.id), 15_000, `the end of ${text}`)
      rig.write(...kind.end(text))
      if (kind.stop) expect(await rig.hook('turn-stop', 'Stop', kind.stop)).toBe(200)
      return ended
    },
    /** The process in the agent's pane now, up and showing itself: its pane is the row's. */
    upAgain: async (old: number) => {
      const row = await until('the new engine in its pane', async () => {
        const now = await rowOf(rig.c, rig.id)
        const pane = now?.status === 'active' ? String(now.terminal?.runtimes?.[0]?.paneId ?? now.tmuxPane ?? '') : ''
        return pane && existsSync(pidFile) && rig.pid() !== old && (await d.capture(pane).catch(() => '')).includes('fixture-ready') ? { pane } : null
      }, 60_000, 100)
      rig.pane = row.pane
    },
  }
  const made = await rig.c.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
  expect(made.error, JSON.stringify(made)).toBeUndefined()
  rig.id = String(made.agent.id)
  rig.pane = String(made.agent.terminal?.runtimes?.[0]?.paneId ?? made.agent.tmuxPane)
  await until('the stand-in', async () => (await d.capture(rig.pane)).includes('fixture-ready') || null, 20_000, 100)
  await rig.announce()
  await until('bound to its conversation', async () => { const row = await rowOf(rig.c, rig.id); return (row?.sessionId === SESSION && row.status === 'active') || null }, 30_000, 100)
  return rig
}
type Rig = Awaited<ReturnType<typeof standIn>>

/** A new engine on the conversation: the agent closed and resumed, or the machine restarted under a stopped daemon. */
async function relaunch(rig: Rig, path: Path, last: Last, text: string) {
  const old = rig.pid()
  if (path === 'resume') {
    const row = await rowOf(rig.c, rig.id)
    const closed = await rig.c.request('agent_close', { agentId: rig.id, sessionId: SESSION, createdAt: row?.createdAt, mode: 'now' }, 45_000)
    expect(closed, JSON.stringify(closed)).toMatchObject({ closed: true })
    const resumed = await rig.c.request('agent_resume', { agentId: rig.id }, 60_000)
    expect(resumed.error, JSON.stringify(resumed)).toBeUndefined()
  } else {
    for (const c of clients.splice(0)) c.close()
    await rig.d.stop()
    // The engine finished the turn while the daemon was down, then the machine restarted, taking every pane with it.
    if (last === 'ended') rig.write(...ENGINES[rig.engine].end(text))
    await rig.d.tmux.run('kill-server')
    await rig.d.start()
    rig.c = await connect(rig.d)
  }
  await rig.upAgain(old)
  // As the engine does once it is up.
  await rig.announce()
  await rig.d.twoMorePasses(`after the ${path}`)
}

const cases = (['grok', 'commandcode', 'pi'] as const).flatMap((engine) =>
  (['resume', 'restore'] as const).flatMap((path) => (['ended', 'running'] as const).map((last) => [engine, path, last] as const)))

it.each(cases)('%s, %s with its last turn %s: the whole history, the last turn over, nothing told again, the next turn live', async (engine, path, last) => {
  const rig = await standIn(engine)
  // Its first record sets off attaches again for a few hundred ms, each folding what the file holds by then and announcing
  // its open turn anew: the first turn is waited for in the log, and a record written before they are over is not live.
  const begun = rig.d.log().length
  rig.write(ENGINES[engine].user('one'))
  await until('the first turn started', () => rig.said(`[turn] ${SESSION.slice(0, 8)} started`, begun) || null, 15_000, 50)
  await rig.d.twoMorePasses('after the first prompt')
  await rig.ends('one')
  await rig.d.twoMorePasses('after the first turn')
  await rig.prompts('two')
  // A resume's turn ends before its close; a restore's ends while the daemon is down (relaunch).
  if (last === 'ended' && path === 'resume') await rig.ends('two')
  const from = rig.c.frames.length, log = rig.d.log().length
  await relaunch(rig, path, last, 'two')
  const frames = path === 'restore' ? 0 : from

  // A turn that ended while nobody saw it is recapped as caught up, once the attach finds it over.
  const unseen = last === 'ended' && path === 'restore'
  if (unseen) await until('the caught-up recap', () => rig.said('caught up a turn that ended unseen', log) || null, 15_000, 50)
  // Every turn written before is in the history, once.
  const history = await rig.c.request('session_get', { sessionId: rig.id }, 30_000)
  expect(history.error, JSON.stringify(history).slice(0, 300)).toBeUndefined()
  expect((history.events as Frame[]).filter((event) => event.type === 'user_message').map((event) => event.payload?.content)).toEqual(['one', 'two'])
  // Nothing of it is told again live, and its last turn is over.
  expect(rig.c.frames.slice(frames).filter(isTurn('turn_started', rig.id))).toEqual([])
  expect((await rowOf(rig.c, rig.id))?.activity?.state).not.toBe('working')
  // One seen ending, or that died with its engine, is not recapped again.
  expect(rig.said('caught up a turn that ended unseen', log)).toBe(unseen ? 1 : 0)

  // The new engine's own turn is live, once, and ends once: the agent is idle after it. Before the fold stopped at the
  // mark, a later attach opened the dead turn again, and it ended at this prompt as well (aborted for grok).
  const next = rig.c.frames.length
  await rig.prompts('three')
  await rig.ends('three')
  await until('the agent idle', async () => (await rowOf(rig.c, rig.id))?.activity?.state === 'idle' || null, 15_000, 50)
  expect(rig.c.frames.slice(next).filter(isTurn('turn_started', rig.id)).map((f) => f.payload?.userMessage)).toEqual(['three'])
  expect(rig.c.frames.slice(next).filter(isTurn('turn_ended', rig.id)).map((f) => !!f.payload?.aborted)).toEqual([false])
  const after = await rig.c.request('session_get', { sessionId: rig.id }, 30_000)
  expect((after.events as Frame[]).filter((event) => event.type === 'user_message').map((event) => event.payload?.content)).toEqual(['one', 'two', 'three'])
})
