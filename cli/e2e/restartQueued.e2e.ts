/**
 * Harness's own restart of a file engine in the middle of a turn: the turn ends once, as abandoned, when the new process
 * announces itself, and a message waiting behind it is typed into that new process within 2 s. Before, grok and Command
 * Code refolded the old turn as open at the new attach, Cursor's and Copilot's input kept it, and the message waited
 * until the turn's Stop (60 s in the probe of 2026-12-02, `[inject] queued · depth=1`). A SessionStart again, the other
 * engines' worker restarting, a core restart and a new engine that writes on in the old turn close nothing; Claude Code
 * and Codex are as before.
 *
 * An isolated daemon with stand-in grok, Command Code, Copilot and Cursor that note each key and each submitted line,
 * with their pid and the time, in typed.log (a C-u clears the line, as Cursor's composer before each paste,
 * sessionInput.ts), and hooks the test posts as the engine would; Claude Code and Codex are the fake engines.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, onTestFailed } from 'vitest'
import { commandcodeProjectSlug } from '../src/engines/commandcode/contract.js'
import { sid } from '../src/lib/log.js'
import { LocalClient, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { harnessdProcesses } from './harness/endurance.js'

type Row = Record<string, any>
type StandIn = 'grok' | 'commandcode' | 'copilot' | 'cursor'
const SESSION = 'aaaaaaaa-1111-4222-8333-444444444444'
const MESSAGE = 'hello there'
const WITHIN = 2_000

/** What each stand-in writes: where, its first record, a prompt, and what ends its turn (records, then the Stop hook's own
 *  fields). A typed message starts Command Code's turn at its paste: it writes its turn only at the end
 *  (commandcode/contract.ts). Copilot's conversation names its folder in its first record (copilot/contract.ts). */
const ENGINES: Record<StandIn, { path: (home: string, cwd: string) => string; first?: (cwd: string) => object; user: (text: string) => object; end: object[]; stop: object; pasteStarts: boolean }> = {
  grok: {
    path: (home, cwd) => join(home, 'sessions', encodeURIComponent(cwd), SESSION, 'updates.jsonl'),
    user: (text) => ({ params: { update: { sessionUpdate: 'user_message_chunk', content: { text } } } }),
    end: [],
    stop: { status: 'error' },
    pasteStarts: false,
  },
  commandcode: {
    path: (home, cwd) => join(home, 'projects', commandcodeProjectSlug(cwd), `${SESSION}.jsonl`),
    user: (text) => ({ type: 'message', id: `u-${text}`, message: { role: 'user', content: [{ type: 'text', text }], meta: { source: 'user' } } }),
    end: [{ type: 'message', id: 'a-ok', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], meta: { source: 'model' } } }],
    stop: {},
    pasteStarts: true,
  },
  copilot: {
    path: (home) => join(home, 'session-state', SESSION, 'events.jsonl'),
    first: (cwd) => ({ type: 'session.start', data: { context: { cwd } } }),
    user: (text) => ({ type: 'user.message', id: `u-${text}`, parentId: '', data: { content: text } }),
    end: [{ type: 'assistant.turn_end', id: 'e-ok', parentId: '', data: {} }],
    stop: {},
    pasteStarts: false,
  },
  cursor: {
    path: (home) => join(home, 'projects', 'p', 'agent-transcripts', SESSION, `${SESSION}.jsonl`),
    user: (text) => ({ role: 'user', message: { content: [{ type: 'text', text }] } }),
    end: [{ role: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } }],
    stop: {},
    pasteStarts: false,
  },
}
const GROK_MORE = { params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'still on it' } } } }
const GROK_DONE = { params: { update: { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' } } }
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

/** A stand-in engine on its own daemon, its first turn "first" live. */
async function standIn(engine: StandIn) {
  const d = daemon = await IsolatedDaemon.create()
  onTestFailed(() => console.log(d.log()))
  const cwd = join(d.projectsDir, engine), home = join(d.env.HOME!, `${engine}-home`)
  const kind = ENGINES[engine], path = kind.path(home, cwd)
  const typedLog = join(d.root, 'typed.log'), pidFile = join(d.root, 'engine.pid'), bin = join(d.root, 'bin', engine)
  d.env[`${engine.toUpperCase()}_HOME`] = home
  d.env[`${engine.toUpperCase()}_PATH`] = bin
  mkdirSync(dirname(path), { recursive: true })
  mkdirSync(cwd, { recursive: true })
  writeFileSync(path, kind.first ? lines([kind.first(cwd)]) : '')
  writeFileSync(bin, `#!${process.execPath}
if (process.argv.includes('--version') || process.argv.includes('--help')) { console.log('1.0.0 --force'); process.exit(0) }
if (!process.stdin.isTTY) process.exit(0);
const fs = require('node:fs');
process.stdin.setRawMode(true);
let line = '';
const note = (what) => fs.appendFileSync(${JSON.stringify(typedLog)}, process.pid + ' ' + Date.now() + ' ' + what + '\\n');
process.stdin.on('data', (keys) => {
  if (keys.includes(3)) { note('CTRL-C'); return }
  const text = keys.toString('utf8').replace(/\\x1b\\[20[01]~/g, '');
  note('KEYS ' + JSON.stringify(text));
  for (const ch of text) { if (ch === '\\r' || ch === '\\n') { if (line.trim()) note('SUBMIT ' + JSON.stringify(line)); line = '' } else if (ch === '\\x15') line = ''; else line += ch }
});
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
console.log('fixture-ready'); setInterval(() => {}, 1000);
`, { mode: 0o755 })
  await d.start()
  const rig = {
    d, engine, path, c: await connect(d), id: '', pane: '',
    pid: () => Number(readFileSync(pidFile, 'utf8')),
    /** Each time the stand-in was given [text] and its Enter: by which pid, when. */
    submits: (text: string) => (existsSync(typedLog) ? readFileSync(typedLog, 'utf8').split('\n') : [])
      .filter((l) => l.endsWith(` SUBMIT ${JSON.stringify(text)}`)).map((l) => { const [pid, at] = l.split(' '); return { pid: Number(pid), at: Number(at) } }),
    said: (words: string, from = 0) => d.log().slice(from).split('\n').filter((l) => l.includes(words)).length,
    write: (...records: object[]) => appendFileSync(path, lines(records)),
    hook: async (route: string, hookEvent: string, extra: object = {}) => (await fetch(`http://127.0.0.1:${d.port}/api/hook/${route}`, {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json', 'x-harness-hook-token': d.hookCredential() },
      body: JSON.stringify({ engine, sessionId: SESSION, cwd, tmuxPane: rig.pane, callerPid: rig.pid(), hookEvent, transcriptPath: path, ...extra }),
    })).status,
    /** The current process's SessionStart, answered 200, and the attach it starts logged: the moment that was so. */
    announce: async (): Promise<number> => {
      const attached = rig.said(`attached · engine=${engine}`)
      expect(await rig.hook('session-start', 'SessionStart')).toBe(200)
      await until('the attach of its SessionStart', () => rig.said(`attached · engine=${engine}`) > attached || null, 30_000, 25)
      return Date.now()
    },
    /** The stand-in's turn ended as the engine ends it: its records, then its Stop hook. */
    stop: async () => { if (kind.end.length) rig.write(...kind.end); expect(await rig.hook('turn-stop', 'Stop', kind.stop)).toBe(200) },
    send: (text = MESSAGE) => rig.c.send('message', { agentId: rig.id, content: text }),
    /** Harness's restart, until the new process is up (not yet announced): the old pid and where the restart began. */
    restart: async (): Promise<{ old: number; frames: number; log: number }> => {
      const old = rig.pid(), frames = rig.c.frames.length, log = d.log().length
      const answer = await rig.c.request('agent_restart', { agentId: rig.id }, 90_000)
      expect(answer.error, JSON.stringify(answer)).toBeUndefined()
      await until('the new process', async () => (rig.pid() !== old && (await d.capture(rig.pane)).includes('fixture-ready')) || null, 30_000, 50)
      return { old, frames, log }
    },
    /** The message typed once, by the current process, within 2 s of [since]. */
    typedSoon: async (since: number, text = MESSAGE) => {
      const [typed] = await until(`${text} typed`, () => rig.submits(text).length ? rig.submits(text) : null, 15_000, 25)
      expect(typed.pid).toBe(rig.pid())
      expect(typed.at - since).toBeLessThanOrEqual(WITHIN)
      expect(rig.submits(text)).toHaveLength(1)
    },
    /** Waits for the core to have queued the message, and checks the engine was given none of it. */
    queued: async (from: number, text = MESSAGE) => {
      await until('the message queued', () => rig.said('queued · engine=', from) || null, 10_000, 25)
      expect(rig.submits(text)).toEqual([])
    },
    /** The turn [text] opens, live: by the prompt the engine writes now, or by its paste once typed, from [typed]. */
    prompts: async (text = MESSAGE, typed?: number): Promise<Frame> => {
      if (kind.pasteStarts && typed !== undefined) return rig.c.waitFor(prompted(rig.id, text), 15_000, `the turn ${text}`, typed)
      const live = rig.c.next(prompted(rig.id, text), 15_000, `the turn ${text}`)
      rig.write(kind.user(text))
      return live
    },
    endsFrom: (from: number, to?: number): Frame[] => rig.c.frames.slice(from, to).filter(isTurn('turn_ended', rig.id)),
  }
  const made = await rig.c.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
  expect(made.error, JSON.stringify(made)).toBeUndefined()
  rig.id = String(made.agent.id)
  rig.pane = String(made.agent.terminal?.runtimes?.[0]?.paneId ?? made.agent.tmuxPane)
  await until('the stand-in', async () => (await d.capture(rig.pane)).includes('fixture-ready') || null, 20_000, 100)
  await rig.announce()
  // It is attached 2-3 times as it starts, ~50 ms apart once the other engines' worker is up: a prompt written before
  // the last is folded by it and told as a turn resumed at attach, a replay, never live (core/transcripts/attach.ts).
  await until('no attach of it left', async () => {
    const status = await (await fetch(`http://127.0.0.1:${d.port}/api/status`, { headers: d.localHeaders(), signal: AbortSignal.timeout(10_000) })).json() as { attaching: unknown[]; attachQueue: number }
    return (!status.attaching.length && !status.attachQueue) || null
  }, 30_000, 25)
  await rig.prompts('first')
  // Its first record sets off attaches again (lines=1) for a few hundred ms, each of which announces the turn anew: a
  // step taken before they are over races them.
  await d.twoMorePasses('after the first turn')
  return rig
}
type Rig = Awaited<ReturnType<typeof standIn>>

/** Harness's restart of the live turn, its new process announced, and the restart's one aborted end come. */
async function restartedMidTurn(rig: Rig, before: boolean) {
  const injected = rig.d.log().length
  if (before) { rig.send(); await rig.queued(injected) }
  const at = await rig.restart()
  const announcing = Date.now()
  const announced = await rig.announce()
  const sent = rig.c.frames.length
  if (!before) rig.send()
  await rig.typedSoon(announced)
  const state = (await rowOf(rig.c, rig.id))?.activity?.state
  expect(rig.submits(MESSAGE).every((s) => s.pid !== at.old && s.at >= announcing)).toBe(true)
  const next = await rig.prompts(MESSAGE, sent)
  const ends = rig.endsFrom(at.frames, rig.c.frames.indexOf(next))
  expect(ends.map((f) => f.payload?.aborted)).toEqual([true])
  return { ...at, end: ends[0], state }
}

/** The new process's own turn over, by its record, so that a message after it is typed at once. */
async function grokDone(rig: Rig) {
  const from = rig.c.frames.length
  rig.write(GROK_DONE)
  await rig.c.waitFor(isTurn('turn_ended', rig.id), 15_000, 'the new turn ending', from)
}

it.each(['grok', 'commandcode', 'copilot', 'cursor'] as const)('%s: restarted mid-turn, a message is typed within 2 s of the new process announcing itself, and the old turn ends once', async (engine) => {
  const rig = await standIn(engine)
  // Grok's message waits behind the turn before the restart; the others' come after their new process announces itself.
  // Cursor's and Copilot's SessionStart resets nothing (agents/bind.ts): its attach folds only up to the restart's mark.
  // Two messages are never typed at once: the second waits for the first's prompt (sessionInput.ts awaitingFingerprint).
  const { log, end, state } = await restartedMidTurn(rig, engine === 'grok')
  // The end leaves the agent out of the killed turn; once the message is typed its own turn may be working, never unknown.
  expect(['working', 'unknown']).not.toContain(end.payload?.activity?.state)
  expect(state).not.toBe('unknown')
  expect(rig.said('ended the turn its engine was replaced in', log)).toBe(1)
  expect(rig.said('caught up a turn that ended unseen')).toBe(0)
})

it('grok: after the restart closed the turn, a SessionStart again tells it not again', async () => {
  const rig = await standIn('grok')
  const { frames } = await restartedMidTurn(rig, false)
  await grokDone(rig)
  // From the restart's close on: the attaches the first SessionStart set off can still run while the old engine stops.
  const again = rig.c.frames.length, injected = rig.d.log().length
  await rig.announce()
  const sent = Date.now()
  rig.send('after again')
  await rig.typedSoon(sent, 'after again')
  expect(rig.said('resumed the turn already open at attach', injected)).toBe(0)
  expect(rig.endsFrom(frames).filter((f) => f.payload?.aborted)).toHaveLength(1)
  expect(rig.endsFrom(again)).toEqual([])
  expect(rig.said('queued · engine=', injected)).toBe(0)
})

it('grok: after the restart closed the turn, the other engines\' worker restarting tells it not again', async () => {
  const rig = await standIn('grok')
  await restartedMidTurn(rig, false)
  // The new process's turn is over first, so that what follows the worker's restart can only be the old turn's.
  await grokDone(rig)
  const worker = harnessdProcesses(rig.d).get('engine-others')!
  expect(worker).toBeGreaterThan(0)
  const linked = rig.said('[services] engine-others connected'), after = rig.c.frames.length, log = rig.d.log().length
  process.kill(worker, 'SIGKILL')
  await until('the worker connected again', () => rig.said('[services] engine-others connected') > linked || null, 30_000, 50)
  const sent = Date.now()
  rig.send('after the worker')
  await rig.typedSoon(sent, 'after the worker')
  const turns = rig.c.frames.slice(after).filter((f) => isTurn('turn_started', rig.id)(f) || isTurn('turn_ended', rig.id)(f))
  expect(turns).toEqual([])
  expect(rig.said('resumed the turn already open', log)).toBe(0)
})

it('grok: with no restart, a message waits for the turn\'s end, then is typed', async () => {
  const rig = await standIn('grok')
  const injected = rig.d.log().length, from = rig.c.frames.length
  rig.send()
  await rig.queued(injected)
  const stopped = Date.now()
  await rig.stop()
  await rig.typedSoon(stopped)
  await rig.prompts()
  expect(rig.endsFrom(from)).toHaveLength(1)
})

it('grok: the core restarted under its master leaves the turn running: the message waits for its end', async () => {
  const rig = await standIn('grok')
  const { d } = rig
  const killed = d.log().length, attached = rig.said('attached · engine=grok')
  process.kill(d.corePid()!, 'SIGKILL')
  for (const old of clients.splice(0)) old.close()
  await until('the core ready again', () => rig.said('[cli] ready', killed) || null, 30_000, 50)
  rig.c = await connect(d)
  await until('the agent attached again', () => rig.said('attached · engine=grok') > attached || null, 30_000, 50)
  await until('the running turn announced again', () => rig.said('resumed the turn already open at attach', killed) || null, 10_000, 25)
  const injected = d.log().length
  rig.send()
  await rig.queued(injected)
  expect(rig.endsFrom(0)).toEqual([])
  const stopped = Date.now()
  await rig.stop()
  await rig.typedSoon(stopped)
  expect(rig.said('ended the turn its engine was replaced in')).toBe(0)
})

it('grok: the new engine writes on in the old turn before it announces itself: the turn is not closed', async () => {
  const rig = await standIn('grok')
  const at = await rig.restart()
  rig.write(GROK_MORE)
  await rig.announce()
  const injected = rig.d.log().length
  rig.send()
  await rig.queued(injected)
  expect(rig.endsFrom(at.frames)).toEqual([])
  rig.write(GROK_DONE)
  const stopped = Date.now()
  expect(await rig.hook('turn-stop', 'Stop')).toBe(200)
  await rig.typedSoon(stopped)
  await rig.prompts()
  expect(rig.endsFrom(at.frames).map((f) => !!f.payload?.aborted)).toEqual([false])
})

it.each(['claude', 'codex'] as const)('%s (fake engine): restarted mid-turn, everything is as before', async (engine) => {
  const d = daemon = await IsolatedDaemon.create()
  onTestFailed(() => console.log(d.log()))
  await d.start()
  const c = await connect(d)
  const cwd = join(d.projectsDir, engine)
  mkdirSync(cwd, { recursive: true })
  const made = await c.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
  expect(made.error, JSON.stringify(made)).toBeUndefined()
  const id = String(made.agent.id)
  const bound = () => until('bound', async () => { const row = await rowOf(c, id); return (row?.sessionId && row.status === 'active' && row) || null }, 60_000, 100)
  const { sessionId } = await bound()
  const open = c.next(isTurn('turn_started', id), 45_000, 'the held turn')
  c.send('message', { agentId: id, content: '!hold' })
  await open
  // The log reaches the test after the frame: the held turn's own start is not the restart's.
  const turnLines = (from = 0) => d.log().slice(from).split('\n').filter((l) => l.includes(`[turn] ${sid(sessionId)} ended`) || l.includes(`[turn] ${sid(sessionId)} started`))
  await until('the held turn logged', () => turnLines().length || null, 10_000, 25)
  const from = c.frames.length, log = d.log().length
  expect((await c.request('agent_restart', { agentId: id }, 90_000)).error).toBeUndefined()
  await bound()
  expect(turnLines(log)).toEqual([])
  expect(d.log().slice(log)).not.toContain('ended the turn its engine was replaced in')
  const started = c.next(prompted(id, MESSAGE), 15_000, 'the message turn')
  const sent = Date.now()
  c.send('message', { agentId: id, content: MESSAGE })
  const next = await started
  expect(Date.now() - sent).toBeLessThanOrEqual(WITHIN)
  expect(c.frames.slice(from, c.frames.indexOf(next)).filter(isTurn('turn_ended', id)).map((f) => !!f.payload?.aborted)).toEqual([false])
  const [ended, begun] = await until('the two turns logged', () => turnLines(log).length >= 2 && turnLines(log), 10_000, 25)
  expect(ended).toContain(`[turn] ${sid(sessionId)} ended`)
  expect(ended).not.toContain('aborted')
  expect(begun).toContain(`[turn] ${sid(sessionId)} started`)
})
