/**
 * A shared harness on the phone, end to end on the real backend (#5592): the member's phone, which has no daemon, opens
 * a harness the owner's account shared with the member through one of the member's own computers, which carries it on
 * its Share relay (sharing/remoteWindows.ts). Two accounts, the owner's daemon and the member's, and the phone
 * (harness/windowPhone.ts), its key paired on the member's daemon. Steps 8-13 are the shared agent's Chat on that
 * window (#5676): only the turns since the grant began, live, a send by Can control alone, and later sessions. Each step
 * prints its `PASS n` line with codes and counts alone: no account, share, harness or typed word.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { promisify } from 'node:util'
import { b64d, b64e, newIdentity } from '../src/lib/e2ee/core.js'
import { TerminalBinaryKind } from '../src/lib/terminalBinary.js'
import { CHAT_EVENTS, CHAT_PAGE, CHAT_READ, CHAT_SEND } from '../src/sharing/protocol.js'
import { until, type IsolatedDaemon } from './harness/daemon.js'
import { LocalClient } from './harness/client.js'
import { writeE2ee } from './harness/fleet.js'
import { account, signIn, startRealBackend, type RealBackend } from './harness/realBackend.js'
import { SelectRefused, WindowPhone, type WindowFrame } from './harness/windowPhone.js'

const exec = promisify(execFile)
const owner = account('owner'), member = account('member')
const phoneKey = newIdentity()
/** What each side types: distinct words, so a capture or a log line holding one is that keystroke's. */
const word = (name: string) => `${name}-${randomBytes(3).toString('hex')}`
const typed = { owner1: word('owner-1'), owner2: word('owner-2'), owner3: word('owner-3'), phoneRo: word('phone-ro'),
  phoneRw: word('phone-rw'), chatPre: word('chat-pre'), chatPost: word('chat-post'), chatLive: word('chat-live'),
  chatRo: word('chat-ro'), chatRw: word('chat-rw'), chatNew: word('chat-new'), chatResumed: word('chat-resumed'),
  chatReopened: word('chat-reopened') }
/** The words typed in the Chat steps, none of which a log may hold. */
const chatWords = Object.entries(typed).filter(([key]) => key.startsWith('chat')).map(([, value]) => value)
/** Step 6: the windows held on the share, half the 16 one computer carries (remoteWindows.ts `REMOTE_WINDOWS_MAX`). */
const WINDOWS = 8
const SWITCHES = 5

type Side = { daemon: IsolatedDaemon; machineId: string; client: LocalClient }
let backend: RealBackend
let O: Side
let M: Side
let memberPub: Uint8Array
let agentId: string, agentName: string, pane: string, shareId: string, memberAgentId: string
let listening18473: string
const phones: WindowPhone[] = []
/** The windows step 6 holds open, which step 7 asks on. */
let held: WindowPhone[] = []
/** The Can view window steps 8-10 read the Chat on. */
let chatWindow: WindowPhone

const pass = (line: string) => console.log(`PASS ${line}`)
const since = (t: number) => `${((Date.now() - t) / 1000).toFixed(1)} s`

/** The process listening on the everyday daemon's port, as the run found it: never one of ours. */
const listeningOn18473 = async (): Promise<string> =>
  (await exec('lsof', ['-nP', '-iTCP:18473', '-sTCP:LISTEN', '-t']).catch(() => ({ stdout: '' }))).stdout.trim()

const status = async (d: IsolatedDaemon): Promise<Record<string, any>> =>
  (await fetch(`http://127.0.0.1:${d.port}/api/status`, { headers: d.localHeaders() })).json() as Promise<Record<string, any>>

/** Started again, signed in and linked to the backend, as `signIn` leaves it. */
async function startSignedIn(d: IsolatedDaemon): Promise<void> {
  await d.start()
  await until('the daemon linked to the backend', async () => (await status(d)).connected === true, 60_000, 200)
}

/** `body` while `side`'s daemon is stopped; it is started, linked and its client connected again whatever `body` did, so
 *  a step that fails leaves the next one both daemons. */
async function whileStopped(side: Side, body: () => Promise<void>): Promise<void> {
  side.client.close()
  await side.daemon.stop()
  try {
    await body()
  } finally {
    await startSignedIn(side.daemon)
    side.client = await LocalClient.connect(side.daemon, { machineId: side.machineId })
  }
}

const dial = async (ms = 30_000): Promise<WindowPhone> => {
  const phone = await WindowPhone.dial({ wsUrl: backend.wsUrl, token: member.token, machineId: M.machineId,
    identity: phoneKey, machinePub: memberPub }, ms)
  phones.push(phone)
  return phone
}
/** The phone's open, its answer within the phone's own 30 s (mobile shared_window.dart `openTimeout`). */
const openWindow = (phone: WindowPhone, ms = 30_000) =>
  phone.request('shared_window_open', { machineId: O.machineId, shareId }, ms)
/** A request the owner answers, on the window's connection behind what was sent before it: `terminal_capabilities` with
 *  its protocol version, as the phone asks it (mobile app_state.dart). A Can control share's owner reads none without one
 *  (guestStreams.ts `ask`). */
const answered = (phone: WindowPhone, ms = 30_000) => phone.request('terminal_capabilities', { protocolVersion: 3 }, ms)
/** An answer of `type` on `phone` that is no refusal: what a Can view window must never be given. */
const granted = (phone: WindowPhone, type: string) => phone.frames.filter((f) => f.type === type && !f.payload?.error)
/** The owner types at their own pane. */
const ownerTypes = (keys: string) => O.daemon.tmux.run('send-keys', '-t', pane, '-l', keys)
/** The owner's pane's size, as its tmux has it. */
const paneSize = () => O.daemon.tmux.run('display-message', '-p', '-t', pane, '#{pane_width}x#{pane_height}')
const paneShows = (what: string, ms = 30_000) =>
  until(`the owner's pane to show a typed word`, async () => (await O.daemon.capture(pane)).includes(what) || null, ms, 200)
const phoneShows = (phone: WindowPhone, streamId: string, what: string, ms = 30_000) =>
  until('the phone\'s output to show a typed word', () => phone.screen(streamId).includes(what) || null, ms, 100)
const keyframe = (phone: WindowPhone, streamId: string) => until('the stream\'s keyframe', () =>
  phone.binaries.some((f) => f.streamId === streamId && f.kind === TerminalBinaryKind.keyframe) || null, 30_000, 100)
const sharingLines = (log: string, what: RegExp) => log.split('\n').filter((line) => what.test(line))

/** The owner's agent as its row is now. */
const ownerRow = async (): Promise<Record<string, any>> => {
  const found = (await O.client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }))
    .agents.find((a) => a.id === agentId)
  if (!found) throw new Error('the owner\'s harness is not listed')
  return found
}
/** Until the owner's own history holds [what]: a turn's end is told before its transcript is read back, and the grant's
 *  mark is the newest turn the history holds (sharing/chat.ts `markOf`). */
const inHistory = (what: string) => until('the owner\'s history to hold a typed word', async () => {
  const page = await O.client.request('session_get', { sessionId: (await ownerRow()).sessionId, limit: 5 }, 30_000)
  return JSON.stringify(page.events ?? []).includes(what) || null
}, 30_000, 250)
/** A Chat page as the phone asks it: the owner's `observer_chat_page`, or the relay's own refusal
 *  (`observer_chat_read_result`). */
const chatRead = (phone: WindowPhone, ms = 30_000) => phone.request(CHAT_READ, { agentId }, ms,
  (frame) => frame.type === CHAT_PAGE || frame.type === `${CHAT_READ}_result`)
/** The phone's send in a shared agent's Chat, answered `observer_chat_send_result`. */
const chatSend = (phone: WindowPhone, content: string) => phone.request(CHAT_SEND, { agentId, content })
/** Whether a page's or a push's events hold [what]. */
const holds = (events: unknown, what: string) => JSON.stringify(events ?? []).includes(what)
/** The turns a page holds: each begins with the person's message. */
const turnsIn = (events: unknown) => (Array.isArray(events) ? events : []).filter((event) => event?.type === 'user_message').length
/** The live pushes a window heard. */
const pushes = (phone: WindowPhone): WindowFrame[] => phone.frames.filter((f) => f.type === CHAT_EVENTS)
/** Until a page on [phone] holds [what]: the owner's reads are paced, so this asks once a second. */
const pageHolding = (phone: WindowPhone, what: string) => until('a Chat page to hold a typed word', async () => {
  const page = await chatRead(phone)
  return holds(page.events, what) ? page : null
}, 30_000, 1_000)
/** The owner's Chat lines (owner.ts `chatRead`, `refuseChat`; guestStreams.ts `ShareMeasure`). */
const chatLines = () => sharingLines(O.daemon.log(), /\[share\] (share_chat_|chat )/)
/** Until the owner's log holds a Chat line with [what]: Share logs it after the frame it counts has left. */
const chatLogged = (what: string) =>
  until(`the owner's log to hold ${what}`, () => chatLines().some((line) => line.includes(what)) || null, 10_000, 100)

/** The read of the account's shares list a window costs (gateway/start.ts, the Share relay's list). */
const SHARES_READ = 'GET /api/harness-shares'

describe.skipIf(!process.env.HARNESS_E2E_SERVICES_DIR)('a shared harness on the phone, through the member\'s own computer', () => {
  beforeAll(async () => {
    listening18473 = await listeningOn18473()
    backend = await startRealBackend([owner, member], () => {})
    O = await signIn(backend, owner)
    M = await signIn(backend, member)
    // The phone's key paired on the member's computer as a phone of the account, as pairing leaves it (fleet.ts), and
    // that computer's key pinned by the phone.
    const e2e = join(M.daemon.dataDir, 'e2e')
    memberPub = b64d(JSON.parse(readFileSync(join(e2e, 'identity.json'), 'utf8')).pub)
    M.client.close()
    await M.daemon.stop()
    const paired = existsSync(join(e2e, 'paired.json')) ? JSON.parse(readFileSync(join(e2e, 'paired.json'), 'utf8')) : []
    await writeE2ee(M.daemon, { 'paired.json': [...paired,
      { identityPub: b64e(phoneKey.pub), label: 'phone', pairedAt: Date.now(), role: 'web' }] })
    await startSignedIn(M.daemon)
    M.client = await LocalClient.connect(M.daemon, { machineId: M.machineId })
    // The member's own harness: the control of step 7.
    const memberCwd = join(M.daemon.projectsDir, 'own'); mkdirSync(memberCwd, { recursive: true })
    memberAgentId = (await M.client.request('agent_create', { engine: 'claude', cwd: memberCwd, bypassPermission: true }, 90_000)).agent.id
    // The owner's harness, named by a folder no log line could hold by chance.
    const cwd = join(O.daemon.projectsDir, word('sw')); mkdirSync(cwd, { recursive: true })
    agentId = (await O.client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)).agent.id
    const row = await until('the owner\'s harness to bind its conversation', async () => {
      const found = (await O.client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }))
        .agents.find((a) => a.id === agentId)
      return found?.sessionId && found.status === 'active' ? found : null
    }, 60_000, 500)
    pane = row.tmuxPane
    agentName = String(row.name ?? '')
  }, 300_000)

  afterAll(async () => {
    for (const phone of phones) phone.close()
    await backend?.stop()
    if (listening18473 === undefined) return
    const after = await listeningOn18473()
    console.log(`PASS 0 · 18473 listener unchanged: ${after === listening18473}`)
    expect(after).toBe(listening18473)
  })

  it('0. isolated: both daemons on the test backend and under the run\'s folder', async () => {
    const root = realpathSync(tmpdir())
    for (const d of [O.daemon, M.daemon]) {
      const s = await status(d)
      expect(s.backendUrl).toBe(backend.wsUrl)
      expect(s.backendUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/)
      expect(realpathSync(s.dataDir).startsWith(root + sep)).toBe(true)
    }
    pass('0 · 2 daemons · backend ws://127.0.0.1:<port> · data under TMPDIR')
  })

  it('1. Can view: the phone watches and its keys reach nothing', async () => {
    const t = Date.now()
    const invited = await O.client.request('harness_share_invite', { agentId, emails: [member.email], days: 7 })
    shareId = invited.shares[0].id
    expect(invited.shares[0].pending).toBeFalsy()
    const phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: true })
    const watch = await phone.terminalOpen({ agentId })
    expect(watch).toMatchObject({ readOnly: true })
    const streamId = String(watch.streamId)
    await keyframe(phone, streamId)
    await ownerTypes(typed.owner1)
    await phoneShows(phone, streamId, typed.owner1)
    expect(await phone.terminalOpen({ agentId, takeover: true })).toMatchObject({ code: 'VIEW_ONLY' })
    // A Can view window's size and keys reach nothing of the owner's. Its refusal of a resize goes no further than the
    // backend, which carries no `terminal_resize_result` to a phone (terminalRelay.ts `TERMINAL_UP_TYPES`); the phone
    // sends none on Can view.
    const size = await paneSize()
    phone.send('terminal_resize', { streamId, cols: 90, rows: 25, requestId: randomUUID() })
    phone.type(streamId, 0, typed.phoneRo)
    // A request behind the resize and the keys on the same connection, which the owner answers: both reached the
    // computer before it.
    await answered(phone)
    expect(await paneSize()).toBe(size)
    expect(granted(phone, 'terminal_resize_result')).toEqual([])
    await ownerTypes(typed.owner2)
    await paneShows(typed.owner2)
    await phoneShows(phone, streamId, typed.owner2)
    expect(await O.daemon.capture(pane)).not.toContain(typed.phoneRo)
    expect(sharingLines(M.daemon.log(), /\[sharing\] remote_window_opened/).length).toBeGreaterThan(0)
    phone.close()
    pass(`1 · open readOnly=true · keyframe · owner's keys shown · takeover VIEW_ONLY · resize: pane size unchanged, 0 granted · phone keys 0 in pane · remote_window_opened logged · ${since(t)}`)
  }, 240_000)

  it('2. Can control: the open window is told, a fresh one types', async () => {
    const t = Date.now()
    const phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: true })
    const told = phone.next((f) => f.type === 'observer_share_changed', 30_000, 'observer_share_changed')
    await O.client.request('harness_share_invite', { agentId, emails: [member.email], permission: 'write' })
    await told
    const fresh = await dial()
    expect(await openWindow(fresh, 60_000)).toMatchObject({ readOnly: false })
    const taken = await fresh.terminalOpen({ agentId, takeover: true })
    expect(taken).toMatchObject({ readOnly: false })
    const streamId = String(taken.streamId)
    await keyframe(fresh, streamId)
    fresh.type(streamId, 0, `echo ${typed.phoneRw}\r`)
    await paneShows(typed.phoneRw)
    await phoneShows(fresh, streamId, typed.phoneRw, 10_000)
    phone.close(); fresh.close()
    pass(`2 · observer_share_changed heard · fresh open readOnly=false · takeover readOnly=false · phone keys in pane and output · ${since(t)}`)
  }, 240_000)

  it('3. owner away: the window closes, and opens again once the owner is back', async () => {
    const t = Date.now()
    let phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: false })
    const closed = phone.next((f) => f.type === 'shared_window_closed', 60_000, 'shared_window_closed')
    let away: Record<string, any> = {}
    await whileStopped(O, async () => {
      expect((await closed).payload).toMatchObject({ code: 'OWNER_OFFLINE' })
      away = await openWindow(phone, 60_000)
      expect(['OWNER_OFFLINE', 'SHARE_UNAVAILABLE']).toContain(away.error)
    })
    // The phone's own pace: asked again after 1 s, doubling to 30 s (shared_window.dart `_awayFirst`, `_awayCeiling`);
    // an open left unanswered is asked again on a fresh connection.
    const back = Date.now()
    let wait = 1_000, answer: Record<string, any> = {}, asked = 0
    const codes: string[] = []
    for (;;) {
      // The phone's backoff itself, which the pass line names, not a wait for something to happen.
      await new Promise((done) => setTimeout(done, wait))
      asked++
      answer = await openWindow(phone).catch(async () => {
        phone.close()
        phone = await dial()
        return { error: 'no answer' }
      })
      if (answer.readOnly === false) break
      codes.push(String(answer.error))
      expect(Date.now() - back).toBeLessThan(120_000)
      wait = Math.min(wait * 2, 30_000)
    }
    expect(Date.now() - back).toBeLessThan(120_000)
    const watch = await phone.terminalOpen({ agentId })
    const streamId = String(watch.streamId)
    await keyframe(phone, streamId)
    await ownerTypes(typed.owner3)
    await phoneShows(phone, streamId, typed.owner3)
    phone.close()
    pass(`3 · closed OWNER_OFFLINE · open while away ${away.error} · back readOnly=false after ${asked} asks (${codes.join(',') || '-'}) in ${since(back)} · owner's keys shown · ${since(t)}`)
  }, 300_000)

  it('4. no own computer: the phone is refused, then served again', async () => {
    const t = Date.now()
    const phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: false })
    // A window's terminal, beating as the phone's does (mobile terminal_session.dart, every 5 s). The connection is
    // isolated, so it hears none of the computer's broadcasts (backend hub.ts): the relay tells it its computer went in
    // answer to a frame it sends (hub.ts `sendDown`, `node_status {online: false}`).
    const watch = await phone.terminalOpen({ agentId })
    const streamId = String(watch.streamId)
    let heard = '', refused: SelectRefused | null = null
    await whileStopped(M, async () => {
      await until('the open connection to hear its computer went', () => {
        if (phone.closed || phone.frames.some((f) => f.type === 'node_status' && f.payload?.online === false)) return true
        phone.send('terminal_alive', { streamId, reportMissing: true })
        return null
      }, 60_000, 5_000)
      heard = phone.closed ? 'closed' : 'node_status offline'
      await until('a new connection refused MACHINE_OFFLINE', async () => {
        try { (await dial(10_000)).close() } catch (error) { if (error instanceof SelectRefused) refused = error }
        return refused?.code === 'MACHINE_OFFLINE' || null
      }, 60_000, 500)
    })
    const back = Date.now()
    const answer = await until('an open answered through the member\'s computer', async () => {
      const again = await dial(10_000)
      return openWindow(again).catch(() => { again.close(); return null })
    }, 60_000, 500)
    expect(answer.readOnly === false || typeof answer.error === 'string').toBe(true)
    pass(`4 · open connection ${heard} · new select ${refused!.code} · open answered ${answer.error ?? `readOnly=${answer.readOnly}`} ${since(back)} after start · ${since(t)}`)
  }, 300_000)

  it('5. revoked: the window ends and stays ended', async () => {
    const t = Date.now()
    const phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: false })
    const closed = phone.next((f) => f.type === 'shared_window_closed', 60_000, 'shared_window_closed')
    await O.client.request('harness_share_remove', { agentId, id: shareId })
    const code = String((await closed).payload?.code)
    expect(['ACCESS_REMOVED', 'SHARING_ENDED']).toContain(code)
    const fresh = await dial()
    expect(await openWindow(fresh, 60_000)).toMatchObject({ error: 'SHARING_ENDED' })
    const ended = sharingLines(M.daemon.log(), /\[sharing\] remote_window_closed (ACCESS_REMOVED|SHARING_ENDED)/)
    expect(ended.length).toBeGreaterThan(0)
    phone.close(); fresh.close()
    pass(`5 · closed ${code} · new open SHARING_ENDED · remote_window_closed logged ${ended.length} · ${since(t)}`)
  }, 240_000)

  it('6. switches: the member\'s computer reads the shares once a window at most, whatever the switches', async () => {
    const t = Date.now()
    await O.client.request('harness_share_invite', { agentId, emails: [member.email], days: 7, permission: 'read' })
    held = []
    for (let i = 0; i < WINDOWS; i++) {
      const phone = await dial()
      expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: true })
      held.push(phone)
    }
    // Each window answered on a list read before it: every read counted from here is the switches'.
    const before = await backend.requests(SHARES_READ)
    for (let i = 0; i < SWITCHES; i++) {
      const told = i === 0 ? held.map((phone) => phone.next((f) => f.type === 'observer_share_changed', 30_000, 'observer_share_changed')) : []
      await O.client.request('harness_share_invite', { agentId, emails: [member.email], permission: i % 2 === 0 ? 'write' : 'read' })
      // The first switch's word reached every window, so the read it costs is in the count: told only once the list
      // says Can control (relay.ts `changed`).
      await Promise.all(told)
    }
    // A switch's read is at the owner's word on each window (relay.ts `changed`), which the owner sends before its invite
    // returns (owner.ts `tellWritable`) and before anything it answers later on that window's connection: an answer on
    // every window is the barrier, with no clock to wait for. The account's notice only puts the list in doubt
    // (gateway.ts `sharesChanged`); it reads nothing.
    await Promise.all(held.map((phone) => answered(phone)))
    const reads = await backend.requests(SHARES_READ) - before
    expect(reads).toBeLessThanOrEqual(WINDOWS)
    expect(held.every((phone) => !phone.closed)).toBe(true)
    pass(`6 · ${WINDOWS} windows · ${SWITCHES} switches · ${SHARES_READ} ${reads} · ${since(t)}`)
  }, 360_000)

  it('7. a window\'s connection reaches the window alone; the log names no one', async () => {
    const t = Date.now()
    const windowed = held[0] ?? await (async () => {
      const phone = await dial()
      await O.client.request('harness_share_invite', { agentId, emails: [member.email], days: 7, permission: 'read' })
      expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: true })
      return phone
    })()
    // Asked on the window's connection, it reaches nothing but the window, which lists no one's agents: a later frame
    // the owner answers on that connection, within 10 s, is the barrier.
    windowed.send('agents_list', { includeStopped: true, requestId: randomUUID() })
    await answered(windowed, 10_000)
    const listed = windowed.frames.filter((f) => f.type === 'agents_list_result' && f.payload?.agents !== undefined)
    expect(listed).toEqual([])
    const plain = await dial()
    const own = await plain.request('agents_list', { includeStopped: true })
    expect(own.error).toBeUndefined()
    const ids = (own.agents as Array<{ id: string }>).map((a) => a.id)
    expect(ids).toContain(memberAgentId)
    expect(ids).not.toContain(agentId)
    const log = M.daemon.log()
    const lines = sharingLines(log, /\[sharing\] remote_window_/)
    const fixed = /\[sharing\] remote_window_(opened|refused [A-Z_]+|closed [A-Z_]+)$/
    expect(lines.filter((line) => !fixed.test(line.trimEnd()))).toEqual([])
    const names = [owner.email, owner.id, agentName, shareId, ...Object.values(typed)].filter((name) => name.length >= 4)
    const matches = names.reduce((total, name) => total + log.split(name).length - 1, 0)
    expect(matches).toBe(0)
    // Whether a window's terminal reached its per-minute budgets anywhere in the run (remoteWindows.ts `PER_MINUTE`).
    const capped = sharingLines(log, /\[sharing\] remote_window_capped/).length
    pass(`7 · windowed agents_list 0 listed · plain agents_list ${ids.length} own · ${lines.length} remote_window lines fixed · ${matches} name matches over ${names.length} names · ${capped} capped lines · ${since(t)}`)
  }, 240_000)

  it('8. Chat: a window reads only the turns after its grant\'s mark', async () => {
    const t = Date.now()
    await O.client.request('harness_share_remove', { agentId, id: shareId })
    // Step 3 left the owner's last keys in the composer, unsent: emptied, as a person does, so each message below is a
    // turn of its own.
    await O.daemon.tmux.run('send-keys', '-t', pane, 'C-c')
    await O.client.turn(agentId, typed.chatPre)
    await inHistory(typed.chatPre)
    // A grant given after a removal is fresh: its mark is the newest turn now, the one just written (grants.ts).
    const invited = await O.client.request('harness_share_invite', { agentId, emails: [member.email], days: 7, permission: 'read' })
    shareId = invited.shares[0].id
    await O.client.turn(agentId, typed.chatPost)
    await inHistory(typed.chatPost)
    chatWindow = await dial()
    expect(await openWindow(chatWindow, 60_000)).toMatchObject({ readOnly: true })
    const asked = Date.now()
    const page = await chatRead(chatWindow)
    const took = Date.now() - asked
    expect(page.error).toBeUndefined()
    expect(holds(page.events, typed.chatPost)).toBe(true)
    expect(holds(page.events, typed.chatPre)).toBe(false)
    // Nor any word typed before the grant, in steps 1-3.
    const typedBefore = [typed.owner1, typed.owner2, typed.owner3, typed.phoneRo, typed.phoneRw]
    expect(typedBefore.filter((w) => holds(page.events, w))).toEqual([])
    await chatLogged('[share] share_chat_read')
    pass(`8 · page ${took} ms · ${turnsIn(page.events)} turns · more=${page.more} · after the mark only · 0 of ${typedBefore.length} words of steps 1-3 · share_chat_read logged · ${since(t)}`)
  }, 240_000)

  it('9. Chat live: a turn reaches the open window, nothing it read before', async () => {
    const t = Date.now()
    const heard = chatWindow.next((f) => f.type === CHAT_EVENTS && holds(f.payload?.events, typed.chatLive), 30_000,
      'observer_chat_events holding the live turn')
    const sent = Date.now()
    await O.client.turn(agentId, typed.chatLive)
    await heard
    const took = Date.now() - sent
    // A push repeats nothing the window read: step 8's turn, after the mark and before its join, is in none. What came
    // before the mark is behind the join too, so only chatLive.spec.ts can show the mark's own filter.
    expect(pushes(chatWindow).filter((f) => holds(f.payload?.events, typed.chatPost))).toEqual([])
    pass(`9 · live turn heard ${took} ms after its send · ${pushes(chatWindow).length} pushes · 0 holding the turn it read · ${since(t)}`)
  }, 120_000)

  it('10. Chat on Can view: a send is refused and reaches nothing', async () => {
    const t = Date.now()
    expect(await chatSend(chatWindow, typed.chatRo)).toMatchObject({ error: 'VIEW_ONLY' })
    // A request behind the send on the same connection, which the owner answers: had the send gone on, it reached the
    // owner before this.
    await answered(chatWindow)
    expect(await O.daemon.capture(pane)).not.toContain(typed.chatRo)
    // A Can view window's send never leaves the member's computer: its VIEW_ONLY is the relay's (relay.ts), and the
    // owner, which logs each one it refuses, logged none. The owner's own refusal is owner.spec.ts's.
    expect(chatLines().filter((line) => line.includes('chat VIEW_ONLY'))).toEqual([])
    pass(`10 · send VIEW_ONLY from the member's relay, none logged by the owner · 0 in pane · ${since(t)}`)
  }, 120_000)

  it('11. Chat on Can control: a send needs control, then lands in the pane and the Chat', async () => {
    const t = Date.now()
    // The switch's word reached the open window, so the member's computer lists it Can control for the next (step 2).
    const told = chatWindow.next((f) => f.type === 'observer_share_changed', 30_000, 'observer_share_changed')
    await O.client.request('harness_share_invite', { agentId, emails: [member.email], permission: 'write' })
    await told
    chatWindow.close()
    const phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: false })
    expect(await chatSend(phone, typed.chatRw)).toMatchObject({ error: 'NOT_HELD' })
    const taken = await phone.terminalOpen({ agentId, takeover: true })
    expect(taken).toMatchObject({ readOnly: false })
    expect(await chatSend(phone, typed.chatRw)).toMatchObject({ ok: true })
    await paneShows(typed.chatRw)
    const page = await pageHolding(phone, typed.chatRw)
    await chatLogged('[share] share_chat_send')
    await chatLogged('[share] chat NOT_HELD')
    // Control goes back with the window, so the owner's own messages below are the owner's.
    phone.close()
    pass(`11 · open readOnly=false · send NOT_HELD · takeover · send ok · in pane · page ${turnsIn(page.events)} turns · share_chat_send and chat NOT_HELD logged · ${since(t)}`)
  }, 240_000)

  it('12. Chat on later sessions: each is live only, a cleared one too', async () => {
    const t = Date.now()
    // The turns of the session the grant was marked in: a later session's window neither reads nor is pushed any.
    const earlier = [typed.chatPre, typed.chatPost, typed.chatLive, typed.chatRw]
    const pushed = (phone: WindowPhone, words: string[]) =>
      words.filter((w) => pushes(phone).some((f) => holds(f.payload?.events, w)))
    // `/clear` starts an empty session, and it too is live only (leader, 2026-12-18): its window reads none of its turns,
    // before or after one, and hears that turn only live.
    const before = (await ownerRow()).sessionId
    await O.daemon.tmux.run('send-keys', '-t', pane, '!clear', 'Enter')
    const cleared = await until('the owner\'s harness to bind its new conversation', async () => {
      const row = await ownerRow()
      return row.sessionId && row.sessionId !== before && row.status === 'active' ? row : null
    }, 30_000, 250)
    const fresh = await dial()
    expect(await openWindow(fresh, 60_000)).toMatchObject({ readOnly: false })
    const page = await chatRead(fresh)
    expect(page.error).toBeUndefined()
    expect(turnsIn(page.events)).toBe(0)
    const heardNew = fresh.next((f) => f.type === CHAT_EVENTS && holds(f.payload?.events, typed.chatNew), 30_000,
      'observer_chat_events holding the turn after the clear')
    await O.client.turn(agentId, typed.chatNew)
    await heardNew
    await inHistory(typed.chatNew)
    const after = await chatRead(fresh)
    expect(after.error).toBeUndefined()
    expect(turnsIn(after.events)).toBe(0)
    expect(holds(after.events, typed.chatNew)).toBe(false)
    expect(earlier.filter((w) => holds(page.events, w) || holds(after.events, w))).toEqual([])
    expect(pushed(fresh, earlier)).toEqual([])
    fresh.close()
    // Each path that reopens the session with turns written before: live only from then on (laterSessions.ts), none of
    // its own turns read or pushed. A restore after a reboot is one too, which this run cannot drive: its daemon stops
    // with the engine's pane alive.
    const ownTurns: string[] = [typed.chatNew]
    const reopened: string[] = []
    for (const [path, said] of [['restart', typed.chatResumed], ['stop and resume', typed.chatReopened]] as const) {
      if (path === 'restart') {
        expect((await O.client.request('agent_restart', { agentId }, 90_000)).error).toBeUndefined()
      } else {
        expect((await O.client.request('agent_delete', { agentId }, 60_000)).error).toBeUndefined()
        await until('the owner\'s harness to stop', async () => (await ownerRow()).status === 'stopped' || null, 45_000, 500)
        expect((await O.client.request('agent_resume', { agentId }, 90_000)).error).toBeUndefined()
      }
      const back = await until(`the owner's harness back on its conversation (${path})`, async () => {
        const row = await ownerRow()
        return row.status === 'active' && row.sessionId === cleared.sessionId && row.tmuxPane ? row : null
      }, 60_000, 500)
      pane = back.tmuxPane
      const past = [...earlier, ...ownTurns]
      const phone = await dial()
      expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: false })
      const read = await chatRead(phone)
      expect(read.error).toBeUndefined()
      expect(turnsIn(read.events)).toBe(0)
      expect(past.filter((w) => holds(read.events, w))).toEqual([])
      const heard = phone.next((f) => f.type === CHAT_EVENTS && holds(f.payload?.events, said), 30_000,
        `observer_chat_events holding the turn after ${path}`)
      await O.client.turn(agentId, said)
      await heard
      expect(pushed(phone, past)).toEqual([])
      phone.close()
      ownTurns.push(said)
      reopened.push(`${path}: page ${turnsIn(read.events)} turns, live heard`)
    }
    pass(`12 · cleared: pages ${turnsIn(page.events)} and ${turnsIn(after.events)} turns, its turn heard live only · ${reopened.join(' · ')} · 0 earlier turns read or pushed · ${since(t)}`)
  }, 420_000)

  it('13. Chat after a revoke: the window ends, and no log holds a word of it', async () => {
    const t = Date.now()
    const phone = await dial()
    expect(await openWindow(phone, 60_000)).toMatchObject({ readOnly: false })
    expect((await chatRead(phone)).error).toBeUndefined()
    const closed = phone.next((f) => f.type === 'shared_window_closed', 60_000, 'shared_window_closed')
    await O.client.request('harness_share_remove', { agentId, id: shareId })
    const code = String((await closed).payload?.code)
    expect(['ACCESS_REMOVED', 'SHARING_ENDED']).toContain(code)
    const fresh = await dial()
    expect(await openWindow(fresh, 60_000)).toMatchObject({ error: 'SHARING_ENDED' })
    phone.close(); fresh.close()
    const ownerLog = O.daemon.log(), memberLog = M.daemon.log()
    const said = chatWords.reduce((total, w) => total + ownerLog.split(w).length - 1 + memberLog.split(w).length - 1, 0)
    expect(said).toBe(0)
    // The owner's Chat lines are fixed words, and step 7's count of names on the member's computer still holds.
    const lines = chatLines()
    expect(lines.filter((line) => !/\[share\] (share_chat_(read|send|refused)|chat [A-Z_]+)$/.test(line.trimEnd()))).toEqual([])
    const windowLines = sharingLines(memberLog, /\[sharing\] remote_window_/)
    const fixed = /\[sharing\] remote_window_(opened|owed_capped|refused [A-Z_]+|closed [A-Z_]+|capped [a-z]+)$/
    expect(windowLines.filter((line) => !fixed.test(line.trimEnd()))).toEqual([])
    const names = [owner.email, owner.id, agentName, shareId, ...Object.values(typed)].filter((name) => name.length >= 4)
    const matches = names.reduce((total, name) => total + memberLog.split(name).length - 1, 0)
    expect(matches).toBe(0)
    // A window's Chat stays inside its budget (remoteWindows.ts `PER_MINUTE.chat`) through every step.
    const capped = sharingLines(memberLog, /\[sharing\] remote_window_capped chat/).length
    expect(capped).toBe(0)
    pass(`13 · closed ${code} · new open SHARING_ENDED · ${said} chat words in 2 logs · ${lines.length} chat lines fixed · ${matches} name matches over ${names.length} names · ${capped} chat capped · ${since(t)}`)
  }, 240_000)
})
