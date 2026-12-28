/**
 * A message that still waits when Harness restarts (#6058): whoever sent it hears what became of it, it is typed once at
 * most, and words Harness left in a box are never sent joined to the next message.
 *
 * Isolated daemons, each stopped as `harness stop` does, replaced by an update, or killed. Command Code, which takes
 * no typing mid-turn, is a stand-in that notes each line sent, its turns written and ended by the test; Claude Code and
 * Codex are the fake engines. The dial is a fake one, spoken to: its tests run on Linux, and on a Mac whose screen belongs
 * to the account that runs them, as Harness gives a dial to no other there.
 *
 * Nothing is proved absent by a wait: the app's connection has closed, or a later message has been typed.
 */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { heardClip } from '../src/cable/__fixtures__/heardClip.js'
import { commandcodeProjectSlug } from '../src/engines/commandcode/contract.js'
import { b64d, b64e, newIdentity, type Identity } from '../src/lib/e2ee/core.js'
import { LocalClient, type Frame } from './harness/client.js'
import { CLI_ROOT, IsolatedDaemon, until, type DaemonOptions } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import { harnessdProcesses } from './harness/endurance.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import type { FakeDial } from './harness/fakeDial.js'
import { writeE2ee } from './harness/fleet.js'
import { RelayPhone, type PhoneFrame } from './harness/relayPhone.js'
import { atVersion, sha } from './harness/release.js'

type Row = Record<string, any>
type Fake = 'claude' | 'codex'
const FAKES = ['claude', 'codex'] as const
const MESSAGE = 'the waiting message'
const AFTER = 'a later message'
const REFUSED = { state: 'refused', message: 'Harness restarted before this message was sent. Send it again.' }
const ME: FakeMachine = { machineId: 'b5'.repeat(16), computerId: 'e2e-message-over-restart', name: 'studio', token: 'e2e-token-restart' }
/** Long enough for an answer that is on its way, short enough for a missing one to fail soon. */
const ANSWER_MS = 5_000

/** What a test opened, closed in the reverse order. */
const opened: Array<() => unknown> = []
afterEach(async () => { while (opened.length) await opened.pop()!() })

/** [signedIn]: to a fake backend, which hears MESSAGE in whatever the dial records and has Agent Messages on. */
async function boot(options: DaemonOptions = {}, signedIn = false, before?: (d: IsolatedDaemon) => Promise<void> | void) {
  let backend: FakeBackend | undefined
  if (signedIn) {
    const relay = backend = await FakeBackend.start()
    opened.push(() => relay.close())
    relay.addMachine(ME)
    relay.speech = MESSAGE
    relay.experiments.agent_messages = true
    options.env = { ...options.env, BACKEND_WS_URL: relay.wsUrl, WEB_URL: relay.httpUrl, ADAPTER_COMPUTER_ID: ME.computerId, CABLE_DISABLE: 'false' }
  }
  const d = await IsolatedDaemon.create(options)
  opened.push(() => d.close())
  onTestFailed(() => console.log(d.log().split('\n').slice(-60).join('\n')))
  if (signedIn) {
    d.env.HARNESSD_TEST_DIAL_PORT = join(d.root, 'dials.json')
    writeFileSync(d.env.HARNESSD_TEST_DIAL_PORT, '[]')
    writeFileSync(join(d.root, 'auth', 'session.json'), JSON.stringify({ version: 1, accessToken: ME.token, autonomousEnv: 'prod',
      computerId: ME.computerId, machineId: ME.machineId, expiresAt: Date.now() + 24 * 3600_000, updatedAt: Date.now(), signInEpoch: 'e2e' }), { mode: 0o600 })
  }
  await before?.(d)
  await d.start()
  const clients: LocalClient[] = []
  const connect = async () => {
    const c = await LocalClient.connect(d, signedIn ? { machineId: ME.machineId } : {})
    clients.push(c)
    opened.push(() => c.close())
    return c
  }
  return { d, backend, clients, connect }
}
type Boot = Awaited<ReturnType<typeof boot>>

const rowOf = async (c: LocalClient, id: string): Promise<Row | undefined> =>
  (await c.request<{ agents: Row[] }>('agents_list', {}, 30_000)).agents.find((agent) => agent.id === id)
const linesOf = (file: string): string[] =>
  existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string) : []
/** What the app that got [frames] was told became of its message. */
const outcomesIn = (frames: Array<Frame | PhoneFrame>, messageId: string) => frames
  .filter((f) => f.type === 'message_outcome' && f.payload?.messageId === messageId && f.payload.state !== 'waiting')
  .map((f) => ({ state: f.payload!.state, ...(f.payload!.message ? { message: f.payload!.message } : {}) }))
/** The agent's row as it is on disk now. */
const storedRow = (d: IsolatedDaemon, id: string): Row | undefined =>
  (JSON.parse(readFileSync(join(d.dataDir, 'registry.json'), 'utf8')) as Row[]).find((row) => row.agentId === id)
const isTurn = (type: string, id: string) => (frame: Frame) => frame.type === type && frame.agentId === id

/** What every rig does alike, whichever its engine. [submits]: each line sent to it, in order. */
function shared(b: Boot, id: string, pane: string, submits: () => string[]) {
  const { d, clients, connect } = b
  const rig = {
    ...b, id, pane, submits,
    /** [marksPuts]: as an app that marks its own puts does, as each does now (#6217). */
    send: (content: string, marksPuts = false): string => {
      const messageId = randomUUID()
      clients.at(-1)!.send('message', { agentId: id, content, messageId, ...marksPuts && { marksPuts } })
      return messageId
    },
    /** What the app was told became of that message, over every connection it had. */
    outcomes: (messageId: string) => outcomesIn(clients.flatMap((c) => c.frames), messageId),
    typed: (text: string) => until(`"${text}" sent to the engine`, () => submits().some((line) => line.includes(text)) || null, 45_000, 50),
    /** The app again, on the daemon that started, once the agent is back. */
    back: async () => {
      // Closed: what the old daemon had to say has all come.
      await until('the old connection to close', () => clients.at(-1)!.closed || null, 15_000, 25)
      const c = await connect()
      await until('the agent back', async () => { const row = await rowOf(c, id); return (row?.sessionId && row.status === 'active') || null }, 60_000, 100)
      await d.noAttachLeft('after the restart')
    },
    restart: async () => { await d.restart(); await rig.back() },
  }
  return rig
}

/** The stand-in Command Code, a turn of it open: working, or asking for a permission. Its prompt row is `›`:
 *  Harness reads no `>` of its as a prompt (kit/pane.ts `promptMarker`), and holds a teammate's message there.
 *  [phone]: the key of a phone paired with the computer. */
async function commandCode(screen: 'busy' | 'permission', options: DaemonOptions = {}, signedIn = false, phone?: Identity) {
  const sessionId = randomUUID()
  let screenFile = '', submitsFile = '', pidFile = '', path = '', cwd = ''
  const says = (role: 'user' | 'assistant', text: string) => `${JSON.stringify({ type: 'message', id: randomUUID(), message: { role,
    content: [{ type: 'text', text }], meta: { source: role === 'user' ? 'user' : 'model' } } })}\n`
  const b = await boot(options, signedIn, async (d) => {
    if (phone) await writeE2ee(d, { 'paired.json': [{ identityPub: b64e(phone.pub), label: 'phone', pairedAt: Date.now(), role: 'web' }] })
    screenFile = join(d.root, 'engine.screen'); submitsFile = join(d.root, 'engine.submits'); pidFile = join(d.root, 'engine.pid')
    cwd = join(d.projectsDir, 'commandcode')
    d.env.COMMANDCODE_PATH = join(d.root, 'bin', 'commandcode')
    d.env.COMMANDCODE_HOME = join(d.env.HOME!, 'commandcode-home')
    path = join(d.env.COMMANDCODE_HOME, 'projects', commandcodeProjectSlug(cwd), `${sessionId}.jsonl`)
    for (const dir of [cwd, dirname(path)]) mkdirSync(dir, { recursive: true })
    writeFileSync(path, says('user', 'Old prompt') + says('assistant', 'Old answer'))
    writeFileSync(screenFile, 'idle')
    writeFileSync(d.env.COMMANDCODE_PATH, `#!${process.execPath}
if (process.argv.includes('--version') || process.argv.includes('--help')) { console.log('1.0.0 --force'); process.exit(0) }
if (!process.stdin.isTTY) process.exit(0)
const fs = require('node:fs')
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
process.stdin.setRawMode(true)
let line = '', was = ''
const draw = () => {
  const screen = fs.readFileSync(${JSON.stringify(screenFile)}, 'utf8')
  if (screen + line === was) return
  was = screen + line
  // Row by row, never a cleared screen: tmux keeps what a clear takes away in its history, an answered permission too.
  process.stdout.write('\\x1b[H' + (screen === 'permission'
    ? 'Requesting permission for: rm build\\r\\n\\r\\nDo you want to proceed?\\r\\n> 1. Yes\\r\\n  2. No\\r\\n\\r\\nesc to cancel'
    : 'Old answer\\r\\n› ' + line + '\\r\\n' + (screen === 'busy' ? 'esc to cancel' : '? for shortcuts')).replaceAll('\\r\\n', '\\x1b[K\\r\\n') + '\\x1b[K\\x1b[J')
}
process.stdin.on('data', (keys) => {
  for (const ch of keys.toString('utf8').replace(/\\x1b\\[20[01]~/g, '')) {
    if (ch !== '\\r' && ch !== '\\n') { line += ch; continue }
    if (line.trim()) fs.appendFileSync(${JSON.stringify(submitsFile)}, JSON.stringify(line) + '\\n')
    line = ''
  }
  draw()
})
setInterval(draw, 50)
`, { mode: 0o755 })
  })
  const { d } = b, c = await b.connect()
  const made = await c.request('agent_create', { engine: 'commandcode', cwd, bypassPermission: true }, 60_000)
  expect(made.error, JSON.stringify(made)).toBeUndefined()
  const id = String(made.agent.id), pane = String(made.agent.terminal?.runtimes?.[0]?.paneId ?? made.agent.tmuxPane)
  const drawn = (words: string) => until(`the stand-in to draw "${words}"`, async () => (await d.capture(pane)).includes(words) || null, 20_000, 25)
  await drawn('? for shortcuts')
  const hook = async (route: string, hookEvent: string) => expect((await fetch(`http://127.0.0.1:${d.port}/api/hook/${route}`, {
    method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json', 'x-harness-hook-token': d.hookCredential() },
    body: JSON.stringify({ engine: 'commandcode', sessionId, cwd, tmuxPane: pane, transcriptPath: path, callerPid: Number(readFileSync(pidFile, 'utf8')), hookEvent }),
  })).status).toBe(200)
  await hook('session-start', 'SessionStart')
  await until('its conversation attached', () => d.log().includes('attached · engine=commandcode') || null, 30_000, 50)
  await d.noAttachLeft('of its start')
  const open = c.next(isTurn('turn_started', id), 15_000, 'its turn')
  writeFileSync(screenFile, screen)
  appendFileSync(path, says('user', 'Work on it'))
  await open
  await drawn('esc to cancel')
  return {
    ...shared(b, id, pane, () => linesOf(submitsFile)),
    queued: () => until('the message queued', () => d.log().includes('queued · engine=commandcode') || null, 15_000, 25),
    endTurn: async () => {
      writeFileSync(screenFile, 'idle')
      await drawn('? for shortcuts')
      appendFileSync(path, says('assistant', 'Done'))
      await hook('turn-stop', 'Stop')
    },
  }
}

/** A fake Claude Code or Codex, its first turn over. */
async function fake(engine: Fake, signedIn = false) {
  // Its reader is stopped for a while (`enterHeld`): the master must not take that for a hang and start another.
  const b = await boot({ submissionGate: true, env: { HARNESSD_SERVICE_HEARTBEAT_TIMEOUT_MS: '60000' } }, signedIn)
  const { d } = b, c = await b.connect(), agent = await createFake(b, c, engine)
  await c.turn(agent.id, 'hello')
  return { ...shared(b, agent.id, agent.tmuxPane, () => linesOf(join(d.engineConfig.root, 'submitted-prompts'))), engine }
}
async function createFake({ d }: Boot, c: LocalClient, engine: Fake): Promise<Row> {
  const cwd = join(d.projectsDir, engine)
  mkdirSync(cwd, { recursive: true })
  const made = await c.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
  expect(made.error, JSON.stringify(made)).toBeUndefined()
  return until('the engine bound', async () => { const row = await rowOf(c, made.agent.id); return row?.sessionId && row.status === 'active' ? row : null }, 60_000, 100)
}

/** Command Code's message, still in the queue at the restart: refused once, and never typed. */
async function refusedOnce(rig: Awaited<ReturnType<typeof commandCode>>, restart: () => Promise<void>) {
  const messageId = rig.send(MESSAGE)
  await rig.queued()
  await restart()
  await rig.endTurn()
  // Typed after it, were it still to come.
  rig.send(AFTER)
  await rig.typed(AFTER)
  expect(rig.submits()).toEqual([AFTER])
  expect(rig.outcomes(messageId), 'what the app was told became of its message').toEqual([REFUSED])
}

/** The update offered and taken, and the app back on the new core. */
async function updated(rig: Awaited<ReturnType<typeof commandCode>>, offer: () => void) {
  const from = rig.d.log().length, said = () => rig.d.log().slice(from)
  offer()
  await until('the core to leave for the update', () => said().includes('core exited (code 75) for an update') || null, 90_000, 100)
  await until('the new core to finish starting', () => said().includes('[cli] ready') || null, 60_000, 100)
  await rig.back()
}

describe('a message waiting for Command Code when Harness restarts', () => {
  it.each([['a turn open', 'busy'], ['a permission open in its turn', 'permission']] as const)('commandcode, %s: is refused once, and never typed', async (_what, screen) => {
    const rig = await commandCode(screen)
    await refusedOnce(rig, rig.restart)
  })

  it('commandcode, an update instead of a stop: is refused once, and never typed', async () => {
    const release = await updates()
    const rig = await commandCode('busy', release.options)
    await refusedOnce(rig, () => updated(rig, release.offer))
  }, 300_000)

  it('a phone over the relay, an update: its waiting message is refused once', async () => {
    const release = await updates(), identity = newIdentity(), token = 'e2e-token-phone'
    const rig = await commandCode('busy', release.options, true, identity), backend = rig.backend!
    backend.addUser(token)
    const onRelay = () => until('the computer on the relay', () => backend.nodeUp(ME.machineId) || null, 30_000)
    await onRelay()
    const machinePub = b64d(JSON.parse(readFileSync(join(rig.d.dataDir, 'e2e', 'identity.json'), 'utf8')).pub)
    const phone = new RelayPhone({ backend, machineId: ME.machineId, identity, machinePub, token, keepSessionWhenOffline: true })
    opened.push(() => phone.close())
    await phone.open()
    const messageId = randomUUID()
    expect(phone.send('message', { agentId: rig.id, content: MESSAGE, messageId })).toBe(true)
    await rig.queued()
    await updated(rig, release.offer)
    await onRelay()
    await phone.open()
    await rig.endTurn()
    expect(phone.send('message', { agentId: rig.id, content: AFTER, messageId: randomUUID() })).toBe(true)
    await rig.typed(AFTER)
    expect(rig.submits()).toEqual([AFTER])
    expect(outcomesIn(phone.frames, messageId), 'what the phone was told became of its message').toEqual([REFUSED])
  }, 300_000)

  it('a stop with messages waiting logs no word and no id', async () => {
    const rig = await commandCode('busy')
    const messageId = rig.send(MESSAGE)
    await rig.queued()
    await rig.restart()
    const log = rig.d.log()
    expect(log).toContain('refused=1')
    // An id is cut to its first part where a log names one.
    for (const kept of [MESSAGE, messageId.slice(0, 8)]) expect(log).not.toContain(kept)
  })
})

describe.each(FAKES)('%s, when Harness restarts', (engine) => {
  it(`${engine}, a turn open: the message is typed once`, async () => {
    const rig = await fake(engine)
    const open = rig.clients[0].next(isTurn('turn_started', rig.id), 30_000, 'the held turn')
    rig.send('!until gate')
    await open
    rig.send(MESSAGE)
    await rig.typed(MESSAGE)
    await rig.restart()
    writeFileSync(join(rig.d.engineConfig.root, 'gate.release'), '')
    rig.send(AFTER)
    await rig.typed(AFTER)
    expect(rig.submits()).toEqual(['hello', '!until gate', MESSAGE, AFTER])
  })

  it(`${engine}, its Enter held back: the app is told once that the words are in the prompt`, async () => {
    const rig = await fake(engine), held = await enterHeld(rig)
    await held.stop()
    expect(rig.outcomes(held.messageId).map(({ state }) => state), 'what the app was told became of its message').toEqual(['in_prompt'])
  })

  it(`${engine}, its Enter held back: the next message is never joined to it`, async () => {
    const rig = await fake(engine), held = await enterHeld(rig)
    await held.stop()
    await neverJoined(rig)
  })

  it(`${engine}, its Enter held back: the row says so without a word of it`, async () => {
    const rig = await fake(engine), held = await enterHeld(rig)
    await held.stop()
    expect(Object.keys(storedRow(rig.d, rig.id)?.wordsInBox ?? {}).sort()).toEqual(['at', 'process'])
    const file = readFileSync(join(rig.d.dataDir, 'registry.json'), 'utf8')
    for (const words of ['the first ask', 'with many words', held.messageId]) expect(file).not.toContain(words)
  })

  it(`${engine}, its Enter held back, then Harness killed: the next message is never joined to it`, async () => {
    const rig = await fake(engine), held = await enterHeld(rig)
    await held.kill()
    await neverJoined(rig)
  })
})

const FIRST = `the first ask\n${'with many words '.repeat(40)}`.trim()
/** FIRST typed and its Enter held back, as the engine's reader stopped in between (#5716), and its sender told it waits. */
async function enterHeld({ d, clients: [c], engine, id, pane, send }: Awaited<ReturnType<typeof fake>>) {
  const worker = harnessdProcesses(d).get(`engine-${engine}`)!, core = d.corePid()!
  const messageId = send(FIRST)
  await until('the words in the box', async () => (await d.capture(pane)).includes('the first ask') || null, 15_000, 1)
  process.kill(worker, 'SIGSTOP')
  const resume = () => { try { process.kill(worker, 'SIGCONT') } catch { /* gone with its daemon */ } }
  opened.push(resume)
  await c.waitFor((f) => /waits in its prompt/.test(String(f.payload?.message)), 60_000, 'the app told that it waits')
  const gone = () => until('the core gone', () => !IsolatedDaemon.alive(core) || null, 20_000, 25)
  return {
    messageId,
    /** The reader goes on only once the core has left: before, the core would read the box and press Enter. */
    stop: async () => {
      const stopped = d.stop()
      try { await gone() } finally { resume() }
      await stopped
      await until('the app\'s connection to close', () => c.closed || null, 15_000, 25)
    },
    /** Every process at once: a master killed alone has its core stop in order. */
    kill: async () => {
      // The app hears that it waits a moment before the mark is on disk: killed in between, the words are there unmarked.
      // That is a known limit (the spec's table), not what these tests are for.
      await until('the mark on disk', () => storedRow(d, id)?.wordsInBox, 15_000, 10)
      const master = d.child!, exited = new Promise<void>((done) => master.once('exit', () => done()))
      IsolatedDaemon.killGroup(master)
      await exited
      await gone()
    },
  }
}
/** Harness started again on a box that holds FIRST: the next message goes alone, or waits until the person sent FIRST. */
async function neverJoined(rig: Awaited<ReturnType<typeof fake>>) {
  await rig.d.start()
  await rig.back()
  const c = rig.clients.at(-1)!, since = c.frames.length
  rig.send(AFTER)
  const told = () => c.frames.slice(since).some((f) => /^Waiting: words are still in /.test(String(f.payload?.message)))
  await until('the next message sent, or told to wait', () => rig.submits().some((line) => line.includes(AFTER)) || told() || null, 45_000, 50)
  if (!rig.submits().some((line) => line.includes(AFTER))) await rig.d.tmux.run('send-keys', '-t', rig.pane, 'Enter')
  await rig.typed(AFTER)
  const got = rig.submits().filter((line) => line.includes(AFTER)).map((line) => line.replace(/(with many words ?)+/, '… '))
  expect(got, 'the next message, as the engine got it').toEqual([AFTER])
}

/** The rig's agent in a tab with a lead, a fake Claude Code, whose messages to it go through its mailbox. */
async function teammates(rig: Boot & { id: string }) {
  const lead = await createFake(rig, rig.clients[0], 'claude')
  rig.backend!.agentMessages = { revision: 1, machines: [{ machineId: ME.machineId, name: ME.name }],
    tabs: [{ id: 'app', name: 'app', panes: [lead.id, rig.id].map((agentId) => ({ machineId: ME.machineId, agentId })) }] }
  const ask = (payload: Row) => rig.clients.at(-1)!.request('agent_messages', payload, 40_000)
  const roster = await until('the teammates', async () => { const said = await ask({ action: 'send', pane: lead.tmuxPane }); return said.roster ? String(said.roster) : null }, 30_000, 250)
  const to = roster.split('\n')[1].trim().split(/\s{2,}/)[0]
  const status = async (id: string): Promise<Row | undefined> => ((await ask({ action: 'history' })).messages as Row[]).find((m) => m.id === id)?.statuses[0]
  return {
    send: async (text: string): Promise<string> => {
      const sent = await ask({ action: 'send', pane: lead.tmuxPane, to: [to], text })
      expect(sent.error, JSON.stringify(sent)).toBeUndefined()
      return String(sent.id)
    },
    status,
    /** What became of it, once it has an end. */
    ended: (id: string) => until('the message at its end', async () => { const now = await status(id); return now && now.state !== 'queued' ? now : null }, 60_000, 250),
  }
}

it('a teammate\'s message waiting for Command Code when Harness restarts: is typed once', async () => {
  const rig = await commandCode('busy', {}, true)
  const mates = await teammates(rig)
  const id = await mates.send(MESSAGE)
  expect((await mates.status(id))?.state).toBe('queued')
  await rig.restart()
  expect(rig.submits()).toEqual([])
  await rig.endTurn()
  // Delivered is its end: its mailbox types it no more.
  expect((await mates.ended(id)).state).toBe('delivered')
  expect(rig.submits().filter((line) => line.includes(MESSAGE))).toHaveLength(1)
})

/** MESSAGE, sent by [send], pasted into the box and short of its Enter as Harness goes, then Harness started again. */
async function cutShort<T>(rig: Awaited<ReturnType<typeof fake>>, how: 'stop' | 'kill', send: () => T | Promise<T>): Promise<T> {
  const { d, pane, engine } = rig
  const worker = harnessdProcesses(d).get(`engine-${engine}`)!, core = d.corePid()!
  const resume = () => { try { process.kill(worker, 'SIGCONT') } catch { /* gone with its daemon */ } }
  opened.push(resume)
  const sending = send()
  // Its engine's reader stands still from the paste on, so the read before its Enter has no answer. Looked for before its
  // sender is answered: a paste of two rows has 400 ms before its Enter.
  await until('the words in the box', async () => (await d.capture(pane)).includes(MESSAGE) || null, 15_000, 1)
  process.kill(worker, 'SIGSTOP')
  const id = await sending
  const gone = () => until('the core gone', () => !IsolatedDaemon.alive(core) || null, 20_000, 25)
  if (how === 'stop') {
    const stopped = d.stop()
    try { await gone() } finally { resume() }
    await stopped
  } else {
    const master = d.child!, exited = new Promise<void>((done) => master.once('exit', () => done()))
    IsolatedDaemon.killGroup(master)
    await exited
    await gone()
  }
  expect(rig.submits().filter((line) => line.includes(MESSAGE)), 'not entered before Harness went').toEqual([])
  await d.start()
  await rig.back()
  return id
}

describe.each(FAKES)('%s, a person\'s message pasted and not entered as Harness goes (#6394)', (engine) => {
  it.each(['stop', 'kill'] as const)(`${engine}, a %s: sent again it goes once, and the next one goes`, async (how) => {
    const rig = await fake(engine)
    await cutShort(rig, how, () => rig.send(MESSAGE, true))
    const again = rig.send(MESSAGE, true)
    await until('the app told that it went', () => rig.outcomes(again).some(({ state }) => state === 'sent') || null, 45_000, 50)
    rig.send(AFTER, true)
    await rig.typed(AFTER)
    expect(rig.submits()).toEqual(['hello', MESSAGE, AFTER])
  })
})

/** A first message before it took the note of who is in the tab: MESSAGE is the same words when its mailbox gives it again. */
describe.each(FAKES)('%s, a teammate\'s message pasted and not entered as Harness goes (#6394)', (engine) => {
  it.each(['stop', 'kill'] as const)(`${engine}, a %s: it arrives once, and the next one goes`, async (how) => {
    const rig = await fake(engine, true)
    const mates = await teammates(rig)
    await mates.ended(await mates.send('the one before it'))
    await rig.typed('the one before it')
    const id = await cutShort(rig, how, () => mates.send(MESSAGE))
    expect((await mates.ended(id)).state).toBe('delivered')
    await rig.typed(MESSAGE)
    expect((await mates.ended(await mates.send(AFTER))).state).toBe('delivered')
    await rig.typed(AFTER)
    const got = (text: string) => rig.submits().filter((line) => line.includes(text))
    expect([got(MESSAGE).length, got(AFTER).length]).toEqual([1, 1])
    expect(got(MESSAGE)[0]).not.toContain(AFTER)
  })
})

describe('words spoken into the dial, waiting when Harness restarts', () => {
  /** A dial on the desk that shows the agent, MESSAGE spoken into it and taken by Harness. */
  const spoken = async ({ d, clients: [window], id }: Pick<Boot, 'd' | 'clients'> & { id: string }): Promise<FakeDial> => {
    window.send('app_swarms', { active: 't1', swarms: [{ id: 't1', name: 'Tab', agentIds: [id], panes: 1 }], tiles: [] })
    window.send('app_panes', { agentIds: [id], foreground: true })
    const desk = new Desk(d.env.HARNESSD_TEST_DIAL_PORT!)
    opened.push(() => desk.close())
    const dial = await desk.plug('E2E-A', 'e2:e0:00:00:00:0a')
    await dial.next((m) => m.t === 'agent' && m.id === id, 60_000, 'the agent listed')
    dial.send({ t: 'voice.begin', agentId: id, uploadId: 'spoken', sr: 16_000, lang: 'en' })
    for (const frame of heardClip()) dial.audio(frame)
    dial.send({ t: 'voice.end', uploadId: 'spoken' })
    expect(await dial.next((m) => (m.t === 'voice.transcript' || m.t === 'voice.error') && m.uploadId === 'spoken', 45_000, 'the answer to its words'))
      .toMatchObject({ t: 'voice.transcript', agentId: id })
    return dial
  }
  /** The dial back on the new daemon and a later message typed: its words were typed, or it was told they were not. */
  const neverSilent = async (rig: Pick<Awaited<ReturnType<typeof fake>>, 'submits' | 'typed' | 'send'>, dial: FakeDial, since: number) => {
    await dial.welcomeAfter(since)
    rig.send(AFTER)
    const ends = () => [...rig.submits().filter((line) => line.includes(MESSAGE)),
      ...dial.messages.filter((m) => m.t === 'toast' && /^Not sent/.test(String(m.text))).map((m) => String(m.text))]
    await until('a later message typed', () => rig.submits().includes(AFTER) || ends().length || null, 45_000, 50)
    await until('its words typed, or the dial told', () => ends().length || null, ANSWER_MS, 50).catch(() => {})
    expect(ends(), 'the words typed, or what the dial was told').toHaveLength(1)
  }

  it('commandcode, a turn open: the dial is told, or its words are typed', async () => {
    const rig = await commandCode('busy', {}, true)
    const dial = await spoken(rig)
    await rig.queued()
    const since = dial.messages.length
    await rig.restart()
    await rig.endTurn()
    await neverSilent(rig, dial, since)
  })

  // Typed into Claude Code's open turn at once, and refused at once at a permission: a draft in its box is what holds it.
  it('claude, a draft in its box: the dial is told, or its words are typed', async () => {
    const rig = await fake('claude', true), draft = 'my own draft'
    await rig.d.tmux.run('send-keys', '-t', rig.pane, '-l', draft)
    const drawn = (there: boolean) => until(`the draft ${there ? 'drawn' : 'cleared'}`, async () => (await rig.d.capture(rig.pane)).includes(draft) === there || null, 15_000, 50)
    await drawn(true)
    const dial = await spoken(rig)
    await rig.d.twoMorePasses('with the words at the core')
    expect(rig.submits()).toEqual(['hello'])
    const since = dial.messages.length
    await rig.restart()
    await rig.d.tmux.run('send-keys', '-t', rig.pane, '-N', String(draft.length), 'BSpace')
    await drawn(false)
    await neverSilent(rig, dial, since)
  })
})

/** This checkout's build installed as a release, and a newer one that is offered once the test says so (update.e2e.ts). */
async function updates(): Promise<{ options: DaemonOptions; offer: () => void }> {
  const versions = ['41.0.1', '41.0.2'] as const
  const dir = mkdtempSync(join(tmpdir(), 'message-update-'))
  opened.push(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync(process.execPath, ['build-bundle.mjs'], { cwd: CLI_ROOT, env: { ...process.env, ADAPTER_VERSION: versions[0], BUNDLE_OUT_DIR: dir }, stdio: 'pipe' })
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n')
  const first = readFileSync(join(dir, 'cli.js')), notify = readFileSync(join(dir, 'notify.mjs'))
  const builds = { [versions[0]]: first, [versions[1]]: Buffer.from(atVersion(first.toString('utf8'), ...versions)) }
  let offered: (typeof versions)[number] = versions[0]
  const server = createServer((request, response) => {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, cli = builds[offered]
    if (request.url === '/metadata.json') {
      response.end(JSON.stringify({ cli: { version: offered, cli: { url: `${origin}/cli.js`, sha256: sha(cli), size: cli.length },
        notify: { url: `${origin}/notify.mjs`, sha256: sha(notify), size: notify.length } } }))
    } else if (request.url === '/cli.js') response.end(cli)
    else if (request.url === '/notify.mjs') response.end(notify)
    else { response.statusCode = 404; response.end() }
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  opened.push(() => new Promise<void>((done) => server.close(() => done())))
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    offer: () => { offered = versions[1] },
    options: { scriptPath: join(dir, 'cli.js'), env: {
      ADAPTER_CLI_DIR: dir, ADAPTER_UPDATE_DISABLE: 'false', ADAPTER_UPDATE_URL: `${local}/metadata.json`,
      ADAPTER_UPDATE_CHECK_MS: '1000', ADAPTER_UPDATE_SLOT_SEC: '-1',
      // Every other download an installed daemon looks for stays on this machine too.
      HARNESS_TUI_MANIFEST_URL: `${local}/tui/metadata.json`, ADAPTER_RUNTIME_METADATA_URL: `${local}/runtime/metadata.json`,
      ADAPTER_GRID_RUNTIME_METADATA_URL: `${local}/grid/metadata.json`,
    } },
  }
}
