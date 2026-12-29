/**
 * A share window for one of the account's own remote apps (#5592): the phone binds one of its connections to this
 * computer's Share relay, as the Desktop's native window binds its local socket (localWsServer.ts `shareId`). Each case
 * fails if a connection could open or reach another account's terminal it should not, if what it sends could reach
 * anything but its window, or if a share, machine, connection or another program's words could leave in a line.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WindowRelay, WindowRelaySink } from '../core/api.js'
import { encryptDownFrameFor, encryptRpcResult } from '../lib/e2ee/applicationFrames.js'
import { wrapPayload } from '../lib/e2ee/core.js'
import { sealTerminalBinary } from '../lib/e2ee/terminalSeal.js'
import { RelayConnectError } from '../lib/relayFrames.js'
import { encodeTerminalLocal, TerminalBinaryKind, type TerminalBinaryClear } from '../lib/terminalBinary.js'
import { INPUT_PIECE_BYTES } from './input.js'
import { CHAT_EVENTS, CHAT_PAGE, CHAT_READ, CHAT_SEND_RESULT } from './protocol.js'
import { RELAY_MESSAGES_PER_SECOND } from './relay.js'
import { RemoteShareWindows, SHARED_WINDOW_OPEN, type RemoteAsker } from './remoteWindows.js'

type Acquire = NonNullable<WindowRelay['acquireShare']>
type Told = [connId: string, type: string, payload: Record<string, unknown>]

const STREAM = '00000000-0000-4000-8000-000000000001'
/** The account's own app, over the relay. */
const owner: RemoteAsker = { accountOwner: true, transport: 'relay' }
const open = (requestId: unknown, machineId: unknown = 'om', shareId: unknown = 'g1') =>
  ({ type: 'shared_window_open', payload: { requestId, machineId, shareId } })
/** The relay's own first frame, as relay.ts says a window opened, whether it types and whether its owner serves Chat. */
const connected = (readOnly: boolean, chat = false) => ({ type: 'connected', payload: { machineId: 'om', e2ee: false, readOnly, chat } })
const spiedSession = () => ({ send: vi.fn(async () => {}), sendBinary: vi.fn(async (_frame: TerminalBinaryClear) => {}), detach: vi.fn() })
const clear = (kind: TerminalBinaryKind, text: string): TerminalBinaryClear =>
  ({ kind, streamId: STREAM, seq: 1, bytes: Buffer.from(text), compressed: false })
const terminalOpen = { type: 'terminal_open', payload: { requestId: 't', agentId: 'x', takeover: true, cols: 80, rows: 24, protocolVersion: 3 } }
/** Another program's words: what a refusal must never carry on. */
const PRIVATE = 'private words of the owner\'s server <b>at handler.js:42</b>'

/** An open still under way: the relay's sink and close as the window gave them, and how its acquire ends. */
interface Opening {
  machineId: string; shareId: string; sink: WindowRelaySink; onClosed: (code: number, reason: string) => void
  resolve(session: ReturnType<typeof spiedSession>): void; reject(error: unknown): void
}

let told: Told[], shown: Array<[string, TerminalBinaryClear]>, measured: string[], openings: Opening[]
let acquire: ReturnType<typeof vi.fn<Acquire>>, windows: RemoteShareWindows

beforeEach(() => {
  told = []; shown = []; measured = []; openings = []
  acquire = vi.fn<Acquire>((machineId, shareId, sink, onClosed) => new Promise((resolve, reject) => {
    openings.push({ machineId, shareId, sink, onClosed, resolve, reject })
  }))
  windows = new RemoteShareWindows({
    acquire,
    toClient: (connId, type, payload) => { told.push([connId, type, payload]) },
    binaryToClient: (connId, frame) => { shown.push([connId, frame]) },
    measure: (word) => { measured.push(word) },
  })
})

/** `connId`'s window, opened on a share the relay says it may type into, or not, and whose owner serves Chat, or not. */
async function opened(connId: string, readOnly = false, chat = false) {
  const session = spiedSession()
  let relay!: Pick<Opening, 'sink' | 'onClosed'>
  acquire.mockImplementationOnce(async (_machineId, _shareId, sink, onClosed) => {
    relay = { sink, onClosed }
    sink.sendFrame(connected(readOnly, chat))
    return session
  })
  await windows.open(connId, open(`r-${connId}`), owner)
  return { session, ...relay }
}

describe("a share window for one of the account's own remote apps", () => {
  it("opens the share the account's own app asks for, and says whether it may type", async () => {
    await opened('c1', false)
    expect(acquire).toHaveBeenCalledWith('om', 'g1', expect.anything(), expect.any(Function))
    await opened('c2', true)
    // The relay's own `connected` is read, never passed on: the app hears the open's answer alone.
    expect(told).toEqual([
      ['c1', 'shared_window_open_result', { requestId: 'r-c1', readOnly: false, chat: false }],
      ['c2', 'shared_window_open_result', { requestId: 'r-c2', readOnly: true, chat: false }],
    ])
    expect(measured).toEqual(['remote_window_opened', 'remote_window_opened'])
  })

  it('may type only when the relay said so first, whatever the owner says before the open is answered', async () => {
    const asked = windows.open('c1', open('r1'), owner)
    openings[0].sink.sendFrame(connected(true))
    // The relay hands on the owner's frames from its welcome on, and ws can hand over the welcome and the frames after
    // it at once, before this hears the acquire end: one the owner names as the relay's never makes a read share type.
    openings[0].sink.sendFrame(connected(false))
    openings[0].resolve(spiedSession())
    await asked
    // An acquire that never said: read only.
    acquire.mockImplementationOnce(async () => spiedSession())
    await windows.open('c2', open('r2'), owner)
    expect(told).toEqual([
      ['c1', 'shared_window_open_result', { requestId: 'r1', readOnly: true, chat: false }],
      ['c2', 'shared_window_open_result', { requestId: 'r2', readOnly: true, chat: false }],
    ])
  })

  // #5676: the phone asks a shared agent's Chat only of a window that says it may. An older computer of the account says
  // nothing, which the phone reads as no.
  it("says whether the owner serves Chat, as the relay said it first", async () => {
    await opened('c1', false, true)
    await opened('c2', true)
    const asked = windows.open('c3', open('r3'), owner)
    openings[0].sink.sendFrame(connected(false))
    // The owner's frame named as the relay's, handed over with its welcome before the acquire ends, says nothing.
    openings[0].sink.sendFrame(connected(false, true))
    openings[0].resolve(spiedSession())
    await asked
    // An acquire that never said: no Chat.
    acquire.mockImplementationOnce(async () => spiedSession())
    await windows.open('c4', open('r4'), owner)
    expect(told).toEqual([
      ['c1', 'shared_window_open_result', { requestId: 'r-c1', readOnly: false, chat: true }],
      ['c2', 'shared_window_open_result', { requestId: 'r-c2', readOnly: true, chat: false }],
      ['c3', 'shared_window_open_result', { requestId: 'r3', readOnly: false, chat: false }],
      ['c4', 'shared_window_open_result', { requestId: 'r4', readOnly: true, chat: false }],
    ])
  })

  it("refuses a guest, a device or a shared machine's app, and a P2P frame: NOT_ALLOWED, nothing dialled", async () => {
    // The gateway's `accountOwner` is false for a guest of this machine, a device and a machine shared with this account.
    const askers: RemoteAsker[] = [
      { accountOwner: false, transport: 'relay' },
      { accountOwner: true, transport: 'p2p' },
      { accountOwner: false, transport: 'p2p' },
    ]
    for (const [index, asker] of askers.entries()) await windows.open(`c${index}`, open(`r${index}`), asker)
    expect(acquire).not.toHaveBeenCalled()
    expect(told).toEqual([
      ['c0', 'shared_window_open_result', { requestId: 'r0', error: 'NOT_ALLOWED' }],
      ['c1', 'shared_window_open_result', { requestId: 'r1', error: 'NOT_ALLOWED' }],
      ['c2', 'shared_window_open_result', { requestId: 'r2', error: 'NOT_ALLOWED' }],
    ])
    expect(measured).toEqual(Array(3).fill('remote_window_refused NOT_ALLOWED'))
  })

  it('refuses an open it cannot read: NOT_ALLOWED, a request id said back only when it is one', async () => {
    const long = 'x'.repeat(129)
    const unread: Array<Record<string, unknown>> = [
      { type: 'shared_window_open' }, { type: 'shared_window_open', payload: null },
      { type: 'shared_window_open', payload: 'om/g1' },
      open('r', '', 'g1'), open('r', 'om', ''), open('r', 7, 'g1'), open('r', 'om', null), open('r', long, 'g1'), open('r', 'om', long),
      open(undefined), open(''), open(long), open({ id: 'r' }),
    ]
    for (const frame of unread) await windows.open('c1', frame, owner)
    expect(acquire).not.toHaveBeenCalled()
    const refused = (payload: Record<string, unknown>): Told => ['c1', 'shared_window_open_result', payload]
    expect(told).toEqual([
      ...Array(3).fill(refused({ error: 'NOT_ALLOWED' })),
      ...Array(6).fill(refused({ requestId: 'r', error: 'NOT_ALLOWED' })),
      ...Array(4).fill(refused({ error: 'NOT_ALLOWED' })),
    ])
    // 128 characters is an id: the open goes to the relay, and is answered under that request id.
    const asked = windows.open('c2', open('r'.repeat(128), 'm'.repeat(128), 's'.repeat(128)), owner)
    expect(acquire).toHaveBeenCalledWith('m'.repeat(128), 's'.repeat(128), expect.anything(), expect.any(Function))
    openings[0].reject(new RelayConnectError('SHARING_ENDED', 4403))
    await asked
    expect(told.at(-1)).toEqual(['c2', 'shared_window_open_result', { requestId: 'r'.repeat(128), error: 'SHARING_ENDED' }])
  })

  it('a connection that asked once reaches nothing but its window, even refused', async () => {
    expect(windows.holds('c1')).toBe(false)
    await windows.open('c1', open('r1'), { accountOwner: false, transport: 'relay' })
    expect(windows.holds('c1')).toBe(true)
    expect(windows.holds('c2')).toBe(false)
    await windows.frame('c1', terminalOpen)
    await windows.binary('c1', clear(TerminalBinaryKind.input, 'ok'))
    expect(acquire).not.toHaveBeenCalled()
    expect(told).toHaveLength(1)

    // While its window opens, what it sends reaches no window: none is open yet.
    const asked = windows.open('c2', open('r2'), owner)
    expect(windows.holds('c2')).toBe(true)
    await windows.frame('c2', terminalOpen)
    await windows.binary('c2', clear(TerminalBinaryKind.input, 'early'))
    const session = spiedSession()
    openings[0].sink.sendFrame(connected(false))
    openings[0].resolve(session)
    await asked
    expect(session.send).not.toHaveBeenCalled()
    expect(session.sendBinary).not.toHaveBeenCalled()

    // A connection that never asked is no window's: nothing here takes what it sends.
    await windows.frame('c3', terminalOpen)
    await windows.binary('c3', clear(TerminalBinaryKind.input, 'ok'))
    expect(windows.holds('c3')).toBe(false)
    expect(session.send).not.toHaveBeenCalled()
  })

  it('frames and keystrokes go to the window; its frames and output come back to that connection alone', async () => {
    const one = await opened('c1'), two = await opened('c2')
    told.length = 0
    await windows.frame('c1', terminalOpen)
    await windows.binary('c1', clear(TerminalBinaryKind.input, 'ok'))
    expect(one.session.send).toHaveBeenCalledWith(terminalOpen)
    expect(one.session.sendBinary).toHaveBeenCalledWith(clear(TerminalBinaryKind.input, 'ok'))
    expect(two.session.send).not.toHaveBeenCalled()
    expect(two.session.sendBinary).not.toHaveBeenCalled()

    expect(one.sink.sendFrame({ type: 'terminal_ready', payload: { requestId: 't', streamId: STREAM } })).toBe(true)
    expect(one.sink.sendFrame({ type: 'observer_share_changed' })).toBe(true)
    expect(one.sink.sendBinary(encodeTerminalLocal(clear(TerminalBinaryKind.output, 'hi'))!)).toBe(true)
    expect(told).toEqual([
      ['c1', 'terminal_ready', { requestId: 't', streamId: STREAM }],
      ['c1', 'observer_share_changed', {}],
    ])
    expect(shown).toHaveLength(1)
    expect(shown[0][0]).toBe('c1')
    expect(shown[0][1]).toMatchObject({ kind: TerminalBinaryKind.output, streamId: STREAM, seq: 1, compressed: false })
    expect(Buffer.from(shown[0][1].bytes).toString()).toBe('hi')

    // Bytes no local frame reads, and a frame with no type, go nowhere.
    expect(one.sink.sendBinary(Uint8Array.of(1, 2, 3))).toBe(false)
    expect(one.sink.sendFrame({ type: 7, payload: {} })).toBe(false)
    expect(told).toHaveLength(2)
    expect(shown).toHaveLength(1)
  })

  it("the owner cannot speak as this computer: a frame named as the window's answer or close goes nowhere", async () => {
    const window = await opened('c1', true)
    told.length = 0
    for (const type of ['shared_window_open_result', 'shared_window_closed', 'shared_window_open']) {
      expect(window.sink.sendFrame({ type, payload: { requestId: 'r-c1', readOnly: false, code: 'SHARING_ENDED' } })).toBe(false)
    }
    expect(told).toEqual([])
  })

  it("the owner reaches the app only with a terminal's and Share's frames and a terminal's output", async () => {
    // What this computer sends on goes up its own backend link, whose socket acts on some types by name and reads each
    // byte frame's kind: an owner that names one could pause this computer's turn starts, spend its budgets, close its
    // agent browsers' streams, or tell the phone its session or this computer went.
    const window = await opened('c1')
    told.length = 0
    for (const type of ['turn_started', 'devlog_append', 'agent_synced', 'machine_app_status', 'app_presence',
      'agent_browser_close', 'agent_browser_open_result', 'p2p_answer', 'e2e_denied', 'node_status', 'connected']) {
      expect(window.sink.sendFrame({ type, payload: { online: false } })).toBe(false)
    }
    for (const kind of [TerminalBinaryKind.input, TerminalBinaryKind.paste, TerminalBinaryKind.imagePaste,
      TerminalBinaryKind.pasteFile, TerminalBinaryKind.browser]) {
      expect(window.sink.sendBinary(encodeTerminalLocal(clear(kind, 'x'))!)).toBe(false)
    }
    expect(told).toEqual([])
    expect(shown).toEqual([])

    // What a real owner and the relay send: its terminal's frames, Share's own, and its output, keyframes and syncs.
    expect(window.sink.sendFrame({ type: 'terminal_closed', payload: { streamId: STREAM } })).toBe(true)
    expect(window.sink.sendFrame({ type: 'observer_comments', payload: { comments: [] } })).toBe(true)
    const output = [clear(TerminalBinaryKind.output, 'x'), { ...clear(TerminalBinaryKind.keyframe, 'x'), cols: 80, rows: 24 },
      clear(TerminalBinaryKind.sync, '')]
    for (const frame of output) expect(window.sink.sendBinary(encodeTerminalLocal(frame)!)).toBe(true)
    expect(told).toEqual([['c1', 'terminal_closed', { streamId: STREAM }], ['c1', 'observer_comments', { comments: [] }]])
    expect(shown.map(([connId, frame]) => [connId, frame.kind])).toEqual([
      ['c1', TerminalBinaryKind.output], ['c1', TerminalBinaryKind.keyframe], ['c1', TerminalBinaryKind.sync],
    ])
  })

  it('says why it could not open by a code alone, and the connection may ask again', async () => {
    const refusals: Array<[unknown, string]> = [
      [new RelayConnectError('SHARING_ENDED', 4403), 'SHARING_ENDED'],
      [new RelayConnectError('ACCESS_REMOVED', 1013), 'ACCESS_REMOVED'],
      [new RelayConnectError('OWNER_OFFLINE', 1013), 'OWNER_OFFLINE'],
      [new RelayConnectError('SHARE_UNAVAILABLE', 1013), 'SHARE_UNAVAILABLE'],
      [new RelayConnectError(PRIVATE, 1013), 'SHARE_UNAVAILABLE'],
      // Not the relay's refusal: whatever it says, it is another program's.
      [new Error('SHARING_ENDED'), 'SHARE_UNAVAILABLE'],
      [new Error(PRIVATE), 'SHARE_UNAVAILABLE'],
      ['down', 'SHARE_UNAVAILABLE'],
    ]
    for (const [error] of refusals) {
      acquire.mockImplementationOnce(async () => { throw error })
      await windows.open('c1', open('r1'), owner)
    }
    expect(acquire).toHaveBeenCalledTimes(8)
    expect(told).toEqual(refusals.map(([, code]) => ['c1', 'shared_window_open_result', { requestId: 'r1', error: code }]))
    expect(measured).toEqual(refusals.map(([, code]) => `remote_window_refused ${code}`))
    expect(JSON.stringify([told, measured])).not.toContain('private')
  })

  it('a close while it opens is told once, as the open refused', async () => {
    // Before the owner's welcome the relay closes and refuses together (relay.ts `acquire`).
    const first = windows.open('c1', open('r1'), owner)
    openings[0].onClosed(4403, 'SHARING_ENDED')
    openings[0].reject(new RelayConnectError('SHARING_ENDED', 4403))
    await first
    // After it, the owner's close can come with the welcome, before this hears the acquire end: it opened on nothing.
    const second = windows.open('c1', open('r2'), owner)
    const gone = spiedSession()
    openings[1].sink.sendFrame(connected(false))
    openings[1].sink.sendFrame({ type: 'observer_comments', payload: { comments: [] } })
    expect(openings[1].sink.sendBinary(encodeTerminalLocal(clear(TerminalBinaryKind.output, 'early'))!)).toBe(false)
    openings[1].onClosed(4403, 'ACCESS_REMOVED')
    openings[1].resolve(gone)
    await second
    expect(gone.detach).toHaveBeenCalledTimes(1)
    expect(told).toEqual([
      ['c1', 'shared_window_open_result', { requestId: 'r1', error: 'SHARING_ENDED' }],
      ['c1', 'shared_window_open_result', { requestId: 'r2', error: 'ACCESS_REMOVED' }],
    ])
    expect(shown).toEqual([])
    await windows.frame('c1', terminalOpen)
    expect(gone.send).not.toHaveBeenCalled()
    await opened('c1')
    expect(told.at(-1)).toEqual(['c1', 'shared_window_open_result', { requestId: 'r-c1', readOnly: false, chat: false }])
  })

  it('the owner going away closes it with OWNER_OFFLINE, and the connection may open it again', async () => {
    const first = await opened('c1')
    told.length = 0
    first.onClosed(1012, 'OWNER_OFFLINE')
    expect(told).toEqual([['c1', 'shared_window_closed', { code: 'OWNER_OFFLINE' }]])
    expect(first.session.detach).toHaveBeenCalledTimes(1)
    expect(windows.holds('c1')).toBe(true)
    // Gone: nothing reaches it, and what it still says is no one's.
    await windows.frame('c1', terminalOpen)
    await windows.binary('c1', clear(TerminalBinaryKind.input, 'ok'))
    expect(first.session.send).not.toHaveBeenCalled()
    expect(first.session.sendBinary).not.toHaveBeenCalled()
    expect(first.sink.sendFrame({ type: 'terminal_ready', payload: {} })).toBe(false)
    first.onClosed(4403, 'SHARING_ENDED')
    expect(told).toHaveLength(1)

    const second = await opened('c1')
    expect(acquire).toHaveBeenCalledTimes(2)
    told.length = 0
    // A close's reason is read for its code alone: any other words are SHARE_UNAVAILABLE.
    second.onClosed(1008, 'Too many messages for the shared harness.')
    const third = await opened('c1'), fourth = await opened('c2')
    third.onClosed(4403, 'ACCESS_REMOVED')
    fourth.onClosed(4403, 'SHARING_ENDED')
    expect(told).toEqual([
      ['c1', 'shared_window_closed', { code: 'SHARE_UNAVAILABLE' }],
      ['c1', 'shared_window_open_result', { requestId: 'r-c1', readOnly: false, chat: false }],
      ['c2', 'shared_window_open_result', { requestId: 'r-c2', readOnly: false, chat: false }],
      ['c1', 'shared_window_closed', { code: 'ACCESS_REMOVED' }],
      ['c2', 'shared_window_closed', { code: 'SHARING_ENDED' }],
    ])
  })

  it('one window a connection, 16 a daemon, opening or open: BUSY past them', async () => {
    const asked = windows.open('c0', open('r0'), owner)
    await windows.open('c0', open('again'), owner)
    openings[0].sink.sendFrame(connected(false))
    openings[0].resolve(spiedSession())
    await asked
    await windows.open('c0', open('again'), owner)
    for (let index = 1; index <= 14; index++) await opened(`c${index}`)
    // The 16th still opening.
    void windows.open('c15', open('r15'), owner)
    await windows.open('c16', open('r16'), owner)
    expect(acquire).toHaveBeenCalledTimes(16)
    expect(told.filter(([, , payload]) => payload.error === 'BUSY')).toEqual([
      ['c0', 'shared_window_open_result', { requestId: 'again', error: 'BUSY' }],
      ['c0', 'shared_window_open_result', { requestId: 'again', error: 'BUSY' }],
      ['c16', 'shared_window_open_result', { requestId: 'r16', error: 'BUSY' }],
    ])
    expect(measured.filter(word => word === 'remote_window_refused BUSY')).toHaveLength(3)
    // One leaving makes room.
    windows.drop('c3')
    await opened('c16')
    expect(acquire).toHaveBeenCalledTimes(17)
    expect(told.at(-1)).toEqual(['c16', 'shared_window_open_result', { requestId: 'r-c16', readOnly: false, chat: false }])
  })

  it('a window that opens after its connection left is let go at once', async () => {
    const asked = windows.open('c1', open('r1'), owner)
    windows.drop('c1')
    expect(windows.holds('c1')).toBe(false)
    const late = spiedSession()
    openings[0].sink.sendFrame(connected(false))
    openings[0].resolve(late)
    await asked
    expect(late.detach).toHaveBeenCalledTimes(1)

    // Its connection asked again meanwhile, under a new session: the first's late open is let go, the second carries on.
    const first = windows.open('c2', open('r2'), owner)
    windows.drop('c2')
    const second = windows.open('c2', open('r3'), owner)
    const stale = spiedSession(), current = spiedSession()
    openings[1].sink.sendFrame(connected(false))
    openings[1].resolve(stale)
    await first
    openings[2].sink.sendFrame(connected(true))
    openings[2].resolve(current)
    await second
    expect(stale.detach).toHaveBeenCalledTimes(1)
    expect(current.detach).not.toHaveBeenCalled()
    // What the first window still says, and its close, are no one's.
    expect(openings[1].sink.sendFrame({ type: 'terminal_ready', payload: {} })).toBe(false)
    expect(openings[1].sink.sendBinary(encodeTerminalLocal(clear(TerminalBinaryKind.output, 'hi'))!)).toBe(false)
    openings[1].onClosed(1012, 'OWNER_OFFLINE')

    // A refusal after its connection left is told to no one.
    const refused = windows.open('c3', open('r4'), owner)
    windows.drop('c3')
    openings[3].reject(new RelayConnectError('SHARING_ENDED', 4403))
    await refused

    expect(told).toEqual([['c2', 'shared_window_open_result', { requestId: 'r3', readOnly: true, chat: false }]])
    expect(shown).toEqual([])
    expect(measured).toEqual(['remote_window_opened'])
  })

  it('drop and close detach every window, and tell no one', async () => {
    const one = await opened('c1'), two = await opened('c2'), three = await opened('c3')
    const opening = windows.open('c4', open('r4'), owner)
    told.length = 0
    // A relay that says it closed as it is let go: the connection has left, and no one is told.
    for (const window of [one, two]) window.session.detach.mockImplementation(() => window.onClosed(1012, 'OWNER_OFFLINE'))
    windows.drop('c1')
    windows.drop('nobody')
    expect(one.session.detach).toHaveBeenCalledTimes(1)
    expect(two.session.detach).not.toHaveBeenCalled()
    expect(windows.holds('c1')).toBe(false)
    // Dropped, the connection reaches the core again: nothing here takes what it sends.
    await windows.frame('c1', terminalOpen)
    expect(one.session.send).not.toHaveBeenCalled()

    windows.close()
    expect(two.session.detach).toHaveBeenCalledTimes(1)
    expect(three.session.detach).toHaveBeenCalledTimes(1)
    // The link took their windows, never their connections: each is still held.
    for (const connId of ['c2', 'c3', 'c4']) expect(windows.holds(connId)).toBe(true)
    expect(two.sink.sendFrame({ type: 'terminal_ready', payload: {} })).toBe(false)
    const late = spiedSession()
    openings[0].resolve(late)
    await opening
    expect(late.detach).toHaveBeenCalledTimes(1)
    expect(told).toEqual([])

    // The link back, the account's app opens again.
    await opened('c2')
    expect(told).toEqual([['c2', 'shared_window_open_result', { requestId: 'r-c2', readOnly: false, chat: false }]])
  })

  it('the link going takes every window, never its connection: each stays held, and is told once the link is back', async () => {
    const live = await opened('c1')
    await opened('c2')
    const opening = windows.open('c3', open('r3'), owner)
    await windows.open('c4', open('r4'), { accountOwner: false, transport: 'relay' })
    told.length = 0
    measured.length = 0

    windows.close()
    // Nothing reaches the app while the link is down: it is told nothing yet.
    expect(told).toEqual([])
    // Its E2EE session and backend id outlive the link: what it sends after reaches no window, and never the core.
    for (const connId of ['c1', 'c2', 'c3', 'c4']) expect(windows.holds(connId)).toBe(true)
    await windows.frame('c1', terminalOpen)
    await windows.binary('c1', clear(TerminalBinaryKind.input, 'ok'))
    expect(live.session.send).not.toHaveBeenCalled()
    expect(live.session.sendBinary).not.toHaveBeenCalled()
    // The open under way comes back after it: let go, and its answer is the link's word below.
    const late = spiedSession()
    openings[0].sink.sendFrame(connected(false))
    openings[0].resolve(late)
    await opening
    expect(late.detach).toHaveBeenCalledTimes(1)
    // A connection whose session went meanwhile is forgotten, its word with it.
    windows.drop('c2')
    expect(windows.holds('c2')).toBe(false)

    windows.linkUp()
    // SHARE_UNAVAILABLE, never the share's end: the phone's window asks this computer again (shared_window.dart
    // `_ownerAway`), as it does for a close it cannot read.
    expect(told).toEqual([
      ['c1', 'shared_window_closed', { code: 'SHARE_UNAVAILABLE' }],
      ['c3', 'shared_window_open_result', { requestId: 'r3', error: 'SHARE_UNAVAILABLE' }],
    ])
    expect(measured).toEqual([
      'remote_window_closed SHARE_UNAVAILABLE', 'remote_window_closed SHARE_UNAVAILABLE', 'remote_window_refused SHARE_UNAVAILABLE',
    ])
    // Told once: the link going and coming again with no window says nothing more.
    windows.close()
    windows.linkUp()
    expect(told).toHaveLength(2)
    expect(windows.holds('c1')).toBe(true)
    // And it may open again.
    await opened('c1')
    expect(told.at(-1)).toEqual(['c1', 'shared_window_open_result', { requestId: 'r-c1', readOnly: false, chat: false }])
  })

  it('measures name no share, machine or connection', async () => {
    const secret = { accountOwner: true, transport: 'relay' } as const
    let close!: (code: number, reason: string) => void
    acquire.mockImplementationOnce(async (_machineId, _shareId, sink, onClosed) => {
      close = onClosed
      sink.sendFrame(connected(false))
      return spiedSession()
    })
    await windows.open('conn-secret-1', open('req-secret-2', 'machine-secret-3', 'share-secret-4'), secret)
    close(1012, 'OWNER_OFFLINE')
    await windows.open('conn-secret-1', open('req-secret-5', 'machine-secret-3', 'share-secret-4'), { ...secret, accountOwner: false })
    acquire.mockImplementationOnce(async () => { throw new RelayConnectError('SHARING_ENDED', 4403) })
    await windows.open('conn-secret-6', open('req-secret-7', 'machine-secret-3', 'share-secret-4'), secret)
    expect(measured).toEqual([
      'remote_window_opened', 'remote_window_closed OWNER_OFFLINE', 'remote_window_refused NOT_ALLOWED',
      'remote_window_refused SHARING_ENDED',
    ])
    expect(measured.join(' ')).not.toMatch(/secret/)
  })
})

describe("a window's share of this computer's backend link", () => {
  // What the owner sends a window leaves by this computer's own backend link, whose per-minute budgets of each kind of
  // terminal frame are the whole computer's (backend terminalRelay.ts `limits`): an owner flooding `terminal_error` or
  // keyframes once spent them, and this computer's own remote terminals went dark (#5592 security review).
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(0) })
  afterEach(() => { vi.useRealTimers() })

  const MiB = 1024 * 1024
  /** How many of `count` sends went on. */
  const passed = (count: number, send: () => boolean) => {
    let went = 0
    for (let index = 0; index < count; index++) if (send()) went++
    return went
  }
  const error = () => ({ type: 'terminal_error', payload: { streamId: STREAM, code: 'TERMINAL_STREAM_NOT_FOUND' } })
  const bytes = (kind: TerminalBinaryKind, size = 0) => encodeTerminalLocal({ ...clear(kind, ''), bytes: Buffer.alloc(size, 120),
    ...(kind === TerminalBinaryKind.keyframe ? { cols: 80, rows: 24 } : {}) })!
  const keyframe = bytes(TerminalBinaryKind.keyframe), sync = bytes(TerminalBinaryKind.sync), output = bytes(TerminalBinaryKind.output, 1)

  it("passes on at most 1/64 of each of the link's budgets a minute of its own, and says so once a window a minute", async () => {
    const { sink } = await opened('c1')
    measured.length = 0
    // The link's 600 frames a minute of each terminal type, 600 keyframes, 1,200 syncs, 480,000 output frames.
    expect(passed(600, () => sink.sendFrame(error()))).toBe(9)
    expect(passed(600, () => sink.sendBinary(keyframe))).toBe(9)
    expect(passed(1_200, () => sink.sendBinary(sync))).toBe(18)
    expect(passed(7_501, () => sink.sendBinary(output))).toBe(7_500)
    expect(measured).toEqual(['remote_window_capped json'])

    // A minute on, each is whole again, and its bytes bind as the link counts them, sealed: 64 MiB a minute of each
    // frame type and of keyframes, 512 MiB of output. 128 KiB of text is 174,808 bytes on the link.
    vi.setSystemTime(60_000)
    const large = { type: 'terminal_closed', payload: { streamId: STREAM, text: 'x'.repeat(128 * 1024) } }
    expect(passed(16, () => sink.sendFrame(large))).toBe(5)
    expect(passed(16, () => sink.sendBinary(bytes(TerminalBinaryKind.keyframe, 256 * 1024)))).toBe(3)
    expect(passed(128, () => sink.sendBinary(bytes(TerminalBinaryKind.output, 256 * 1024)))).toBe(31)
    expect(measured).toEqual(['remote_window_capped json', 'remote_window_capped json'])
    vi.setSystemTime(120_000)
    expect(sink.sendBinary(keyframe)).toBe(true)
    expect(passed(9, () => sink.sendBinary(keyframe))).toBe(8)
    expect(measured.at(-1)).toBe('remote_window_capped keyframe')
  })

  it('counts JSON and binary keyframes in one budget, and JSON and binary output in one, as the link does', async () => {
    // adapterWs.ts counts a `terminal_keyframe` frame and a keyframe's bytes in the one `terminal_keyframe` budget, and
    // the same of output: a window that counted them apart passed on twice its share (#5592 security recheck).
    const { sink } = await opened('c1')
    const keyframeFrame = { type: 'terminal_keyframe', payload: { streamId: STREAM, data: 'k' } }
    const outputFrame = { type: 'terminal_output', payload: { streamId: STREAM, data: 'o' } }
    expect(passed(5, () => sink.sendBinary(keyframe)) + passed(5, () => sink.sendFrame(keyframeFrame))).toBe(9)
    expect(passed(7_000, () => sink.sendBinary(output)) + passed(501, () => sink.sendFrame(outputFrame))).toBe(7_500)
    // Neither spent the budget of the other JSON frames.
    expect(passed(9, () => sink.sendFrame(error()))).toBe(9)
  })

  const progress = { type: 'terminal_chunked_upload_progress', payload: { streamId: STREAM, bytesWritten: 1, totalBytes: 2 } }
  const CHUNK = 256 * 1024
  /** The owner's answer to a chunk of an upload of `total` bytes, once it holds `written` of them. */
  const progressOf = (written: number, total: number, streamId = STREAM) =>
    ({ type: 'terminal_chunked_upload_progress', payload: { streamId, bytesWritten: written, totalBytes: total } })
  /** One of the app's upload chunks, an image's or a file's. */
  const chunk = (index = 0, streamId = STREAM) => windows.binary('c1',
    { ...clear(index % 2 ? TerminalBinaryKind.pasteFile : TerminalBinaryKind.imagePaste, 'chunk'), streamId, seq: index })

  /** The owner's progress the app heard, each one's bytes written. */
  const heard = () => told.filter(([, type]) => type === 'terminal_chunked_upload_progress').map(([, , payload]) => payload.bytesWritten)
  /** A window passes on a progress at most each 3 s, but an upload's last; 5 at once, and one more each 15 s: never more
   *  than 9 in any 60 s, 1/64 of the link's 600. */
  const GAP = 3_000, REFILL = 15_000

  /** The chunks the phone keeps out ahead of the bytes the owner said it holds, on a shared window (mobile
   *  terminal_binary.dart `terminalGuestUploadWindowBytes`). */
  const PHONE_AHEAD = 24
  /** The pieces this computer's Share relay lets wait before it refuses a window's input (relay.ts
   *  `QUEUED_INPUT_MAX`): a chunk past them never reaches the owner. */
  const RELAY_INPUT_WAITING_MAX = 256

  /**
   * A 20 MiB upload, the most the owner's daemon takes, as it really goes: the phone's chunks (mobile
   * terminal_session.dart `_uploadBytes`), at most `PHONE_AHEAD` past the bytes it heard the owner holds; this computer's
   * Share relay sending each in pieces of `INPUT_PIECE_BYTES`, one a message, 60 messages a second (relay.ts `pump`);
   * and the owner answering each chunk a round trip after its last piece left, with every byte it holds. Its progress
   * goes through the window, or, with no cap, straight to the phone.
   */
  async function upload20MiB(throughWindow: boolean) {
    const window = throughWindow ? await opened('c1') : null
    told.length = 0
    const total = 20 * MiB, chunks = total / CHUNK, ROUND_TRIP = 100, PIECE_MS = Math.ceil(1000 / RELAY_MESSAGES_PER_SECOND)
    const block = Buffer.alloc(CHUNK, 120), start = Date.now()
    let sent = 0, acked = 0, answered = 0, lastHeard = start, longest = 0, relayFree = start, mostWaiting = 0
    const relayed = (frame: TerminalBinaryClear) => {
      const now = Date.now(), pieces = Math.ceil(encodeTerminalLocal(frame)!.length / INPUT_PIECE_BYTES)
      const leaves = Math.max(now, relayFree) + (pieces - 1) * PIECE_MS
      relayFree = leaves + PIECE_MS
      mostWaiting = Math.max(mostWaiting, (relayFree - now) / PIECE_MS)
      setTimeout(() => {
        const answer = progressOf(++answered * CHUNK, total)
        if (window) window.sink.sendFrame(answer)
        else told.push(['c1', answer.type, answer.payload])
      }, leaves - now + ROUND_TRIP)
    }
    window?.session.sendBinary.mockImplementation(async (frame: TerminalBinaryClear) => { relayed(frame) })
    const send = async () => {
      while (sent < chunks && sent - acked < PHONE_AHEAD) {
        const frame = { kind: TerminalBinaryKind.pasteFile, streamId: STREAM, seq: sent++, bytes: block, compressed: false }
        if (window) await windows.binary('c1', frame)
        else relayed(frame)
      }
    }
    await send()
    while (acked < chunks && vi.getTimerCount() > 0) {
      await vi.advanceTimersToNextTimerAsync()
      const written = Number(heard().at(-1) ?? 0)
      if (written / CHUNK <= acked) continue
      longest = Math.max(longest, Date.now() - lastHeard)
      lastHeard = Date.now()
      acked = written / CHUNK
      await send()
    }
    expect(acked).toBe(chunks)
    return { took: Date.now() - start, longest, progress: heard().length, mostWaiting }
  }

  it('a real 20 MiB upload through a window takes as long as with no cap, its phone never waiting long for a progress', async () => {
    // Paced one each 6,667 ms, a window's progress carried the phone's upload at 4 chunks a progress: 133 s for 20 MiB,
    // where the relay's own pace takes 11 (#5592, the leader's ruling). The phone's window now moves on what one
    // progress acknowledges, every byte so far, so a few a minute carry it at the relay's pace.
    const uncapped = await upload20MiB(false)
    const capped = await upload20MiB(true)
    expect(uncapped).toEqual({ took: 10_963, longest: 219, progress: 80, mostWaiting: 192 })
    expect(capped).toEqual({ took: 10_963, longest: 3_000, progress: 5, mostWaiting: 192 })
    // The phone's chunks never fill the relay's queue: 64 pieces are left for what the person types meanwhile.
    expect(capped.mostWaiting).toBeLessThanOrEqual(RELAY_INPUT_WAITING_MAX - 64)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("the owner's progress held meanwhile is the newest alone, and goes as the next is due", async () => {
    const { sink } = await opened('c1')
    told.length = 0
    const total = 20 * MiB
    for (let index = 0; index < 8; index++) await chunk(index)
    expect(sink.sendFrame(progressOf(CHUNK, total))).toBe(true)
    // Each answers one of the app's chunks, held in place of the one before it.
    for (let index = 2; index <= 4; index++) expect(sink.sendFrame(progressOf(index * CHUNK, total))).toBe(false)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(GAP - 1)
    expect(heard()).toEqual([CHUNK])
    vi.advanceTimersByTime(1)
    expect(heard()).toEqual([CHUNK, 4 * CHUNK])
    expect(vi.getTimerCount()).toBe(0)
    // Four more chunks owed, four answers held, and a fifth answers none: it is not held.
    for (let index = 5; index <= 8; index++) sink.sendFrame(progressOf(index * CHUNK, total))
    sink.sendFrame(progressOf(9 * CHUNK, total))
    vi.advanceTimersByTime(60_000)
    expect(heard()).toEqual([CHUNK, 4 * CHUNK, 8 * CHUNK])
  })

  it("an upload's last progress goes at once while the window has one to pass, and is never lost", async () => {
    // The phone ends an upload on its last progress or its paste's result (mobile terminal_session.dart `_uploadBytes`):
    // held 6.7 s, the last made every upload that long again.
    const { sink } = await opened('c1')
    told.length = 0
    const total = 80 * CHUNK
    for (let index = 0; index < 80; index++) await chunk(index)
    expect(sink.sendFrame(progressOf(CHUNK, total))).toBe(true)
    vi.advanceTimersByTime(1)
    expect(sink.sendFrame(progressOf(2 * CHUNK, total))).toBe(false)
    expect(sink.sendFrame(progressOf(total, total))).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(heard()).toEqual([CHUNK, total])

    // With none left to pass, it is held until there is: 6 pass in the first 15 s, the next at 30 s.
    vi.setSystemTime(120_000)
    told.length = 0
    for (let index = 0; index < 80; index++) await chunk(index)
    for (let pass = 1; pass <= 6; pass++) {
      expect(sink.sendFrame(progressOf(pass * CHUNK, total)), `pass ${pass}`).toBe(true)
      vi.advanceTimersByTime(GAP)
    }
    expect(sink.sendFrame(progressOf(total, total))).toBe(false)
    // The paste's result goes on meanwhile, and the last progress still follows it.
    expect(sink.sendFrame({ type: 'terminal_paste_file_result', payload: { streamId: STREAM, path: '/p' } })).toBe(true)
    vi.advanceTimersByTime(120_000 + 2 * REFILL - Date.now() - 1)
    expect(heard()).toEqual([CHUNK, 2 * CHUNK, 3 * CHUNK, 4 * CHUNK, 5 * CHUNK, 6 * CHUNK])
    vi.advanceTimersByTime(1)
    expect(heard().at(-1)).toBe(total)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("an upload's owed progress ends with it, whichever side ends it, and a late progress for it is dropped", async () => {
    // Chunks the owner never answered once piled up for the window's life, from uploads given up one after another, and
    // the owner could spend them at once (#5592 security recheck 2).
    const { sink } = await opened('c1')
    const total = 8 * CHUNK
    const ends: Array<[end: () => unknown, after: number[], held: boolean]> = [
      // Its last progress, every byte written, which goes at once in place of the one held, and the owner's paste of it,
      // the image's or the file's: the progress held still goes, as it may be the last, which the phone waits for.
      [() => sink.sendFrame(progressOf(total, total)), [CHUNK, total], false],
      [() => sink.sendFrame({ type: 'terminal_paste_image_result', payload: { streamId: STREAM, outcome: 'clipboard' } }), [CHUNK, 2 * CHUNK], true],
      [() => sink.sendFrame({ type: 'terminal_paste_file_result', payload: { streamId: STREAM, path: '/p' } }), [CHUNK, 2 * CHUNK], true],
      // An error that ends it (terminalStreamManager.ts), or its stream's close: the held progress goes nowhere.
      [() => sink.sendFrame({ type: 'terminal_error', payload: { streamId: STREAM, code: 'TERMINAL_CHUNKED_UPLOAD_INVALID' } }), [CHUNK], false],
      [() => sink.sendFrame({ type: 'terminal_error', payload: { streamId: STREAM, code: 'TERMINAL_PASTE_IMAGE_FAILED' } }), [CHUNK], false],
      [() => sink.sendFrame({ type: 'terminal_error', payload: { streamId: STREAM, code: 'TERMINAL_PASTE_FILE_FAILED' } }), [CHUNK], false],
      [() => sink.sendFrame({ type: 'terminal_closed', payload: { streamId: STREAM } }), [CHUNK], false],
      // The phone's cancel, its own or as it gives the upload up (mobile terminal_session.dart `_abandonUpload`), and its
      // next upload's begin, on the same stream, which a progress of this one would count bytes for.
      [() => windows.frame('c1', { type: 'terminal_chunked_upload_cancel', payload: { streamId: STREAM } }), [CHUNK], false],
      [() => windows.frame('c1', { type: 'terminal_chunked_upload_begin', payload: { streamId: STREAM, totalBytes: total } }), [CHUNK], false],
    ]
    for (const [index, [end, after, held]] of ends.entries()) {
      vi.advanceTimersByTime(60_000)
      told.length = 0
      for (let chunkIndex = 0; chunkIndex < 4; chunkIndex++) await chunk(chunkIndex)
      expect(sink.sendFrame(progressOf(CHUNK, total))).toBe(true)
      sink.sendFrame(progressOf(2 * CHUNK, total))
      await end()
      expect(vi.getTimerCount(), `end ${index}`).toBe(held ? 1 : 0)
      sink.sendFrame(progressOf(3 * CHUNK, total))
      vi.advanceTimersByTime(60_000)
      expect(heard(), `end ${index}`).toEqual(after)
    }

    // What ends another stream's upload, or says nothing of an upload, leaves this one owed.
    told.length = 0
    for (let index = 0; index < 4; index++) await chunk(index)
    const other = '00000000-0000-4000-8000-000000000002'
    sink.sendFrame({ type: 'terminal_error', payload: { streamId: STREAM, code: 'TERMINAL_INPUT_INVALID' } })
    sink.sendFrame({ type: 'terminal_error', payload: { streamId: other, code: 'TERMINAL_CHUNKED_UPLOAD_INVALID' } })
    sink.sendFrame({ type: 'terminal_closed', payload: { streamId: other } })
    sink.sendFrame(progressOf(total, total, other))
    await windows.frame('c1', { type: 'terminal_chunked_upload_cancel', payload: { streamId: other } })
    await windows.frame('c1', terminalOpen)
    expect(sink.sendFrame(progressOf(CHUNK, total))).toBe(true)
    vi.advanceTimersByTime(GAP)
    // A chunk of another stream is the phone's next upload: it uploads one at a time a pane, so this one is over.
    await chunk(0, other)
    expect(sink.sendFrame(progressOf(2 * CHUNK, total))).toBe(false)
    expect(sink.sendFrame(progressOf(CHUNK, total, other))).toBe(true)
    vi.advanceTimersByTime(GAP)
    expect(sink.sendFrame(progressOf(2 * CHUNK, total, other))).toBe(false)
    vi.advanceTimersByTime(60_000)
    expect(heard()).toEqual([CHUNK, CHUNK])
  })

  it("a window's end lets its held progress go, and its timer", async () => {
    const holding = async (connId: string) => {
      const relay = await opened(connId)
      for (let index = 0; index < 2; index++) await windows.binary(connId, { ...clear(TerminalBinaryKind.pasteFile, 'chunk'), seq: index })
      expect(relay.sink.sendFrame(progressOf(CHUNK, 4 * CHUNK))).toBe(true)
      expect(relay.sink.sendFrame(progressOf(2 * CHUNK, 4 * CHUNK))).toBe(false)
      return relay
    }
    // The connection's leaving, the link's going and the owner's close.
    await holding('c1')
    expect(vi.getTimerCount()).toBe(1)
    windows.drop('c1')
    expect(vi.getTimerCount()).toBe(0)
    await holding('c2'); await holding('c3')
    expect(vi.getTimerCount()).toBe(2)
    windows.close()
    expect(vi.getTimerCount()).toBe(0)
    const { onClosed } = await holding('c4')
    onClosed(4000, 'OWNER_OFFLINE')
    expect(vi.getTimerCount()).toBe(0)
    told.length = 0
    vi.advanceTimersByTime(60_000)
    expect(heard()).toEqual([])
  })

  it('an upload the phone gave up, 30 s with neither a chunk nor a progress, owes nothing more', async () => {
    const { sink } = await opened('c1')
    const total = 8 * CHUNK
    for (let index = 0; index < 4; index++) await chunk(index)
    // The phone waits 30 s for each progress (mobile terminal_session.dart `uploadStallTimeout`): a slow one passes.
    vi.setSystemTime(30_000)
    expect(sink.sendFrame(progressOf(CHUNK, total))).toBe(true)
    vi.setSystemTime(60_000)
    expect(sink.sendFrame(progressOf(2 * CHUNK, total))).toBe(true)
    // 30 s more and the phone has given it up: its last two chunks are no one's.
    vi.setSystemTime(90_001)
    expect(sink.sendFrame(progressOf(3 * CHUNK, total))).toBe(false)
    // Nor are they the next upload's, on the same stream: it owes only its own chunk.
    await chunk(0)
    expect(sink.sendFrame(progressOf(CHUNK, total))).toBe(true)
    expect(sink.sendFrame(progressOf(2 * CHUNK, total))).toBe(false)
    // Given up while nothing passed: a chunk 30 s old is owed nothing either.
    await chunk(1)
    vi.setSystemTime(120_002)
    expect(sink.sendFrame(progressOf(2 * CHUNK, total))).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a window holds at most 80 chunks owed, under a phone that sends them without end, and says so once', async () => {
    const { sink } = await opened('c1')
    measured.length = 0
    for (let index = 0; index < 1_000; index++) await chunk(index)
    const answered = (count: number) => passed(count, () => { vi.advanceTimersByTime(REFILL); return sink.sendFrame(progress) })
    expect(answered(100)).toBe(80)
    // Its owner's answers spent them: the phone's next chunks are owed again, and the bound said once a window.
    for (let index = 0; index < 1_000; index++) await chunk(index)
    expect(answered(100)).toBe(80)
    expect(measured).toEqual(['remote_window_owed_capped'])
  })

  it("an owner's flood of upload progress passes 9 in a minute, its bytes counted in the link's progress budget", async () => {
    const { sink } = await opened('c1')
    told.length = 0
    measured.length = 0
    // A chunk of the phone's every 100 ms for a minute, each answered at once: 9 pass, the first at once, 5 in all each
    // 3 s, then one each 15 s, the last as the minute ends.
    for (let at = 0; at < 60_000; at += 100) {
      await chunk(at)
      sink.sendFrame(progress)
      vi.advanceTimersByTime(100)
    }
    expect(heard()).toHaveLength(9)
    // The link counts progress in a budget of its own, 64 MiB a minute: 1 MiB a window's minute. Padded, two pass. (The
    // one held at the minute's end went at 60,000 ms, and began the window's next minute.)
    vi.advanceTimersByTime(120_000)
    told.length = 0
    for (let index = 0; index < 80; index++) await chunk(index)
    const large = { ...progress, payload: { ...progress.payload, text: 'x'.repeat(256 * 1024) } }
    for (let round = 0; round < 10; round++) {
      sink.sendFrame(large)
      vi.advanceTimersByTime(GAP)
    }
    expect(heard()).toHaveLength(2)
    expect(measured).toEqual(['remote_window_capped progress'])
  })
})

describe("a window's chat budget", () => {
  // A shared agent's Chat (#5676): its pages and live pushes pass in a budget of their own, and its answers in another,
  // so a Chat open never darkens the window's terminal, nor its terminal the Chat, nor its pages an answer.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(0) })
  afterEach(() => { vi.useRealTimers() })

  const passed = (count: number, send: () => boolean) => {
    let went = 0
    for (let index = 0; index < count; index++) if (send()) went++
    return went
  }
  const error = () => ({ type: 'terminal_error', payload: { streamId: STREAM, code: 'TERMINAL_STREAM_NOT_FOUND' } })
  /** The owner's pages and pushes, by turns. */
  const CHAT_TYPES = [CHAT_PAGE, CHAT_EVENTS]
  const chatFrame = (index: number) => ({ type: CHAT_TYPES[index % CHAT_TYPES.length], payload: { requestId: `q${index}`, agentId: 'a1' } })
  /** The answers to a send or a read, the owner's or the relay's own, by turns. */
  const ANSWER_TYPES = [CHAT_SEND_RESULT, `${CHAT_READ}_result`]
  const answer = (index: number, error = 'BUSY') => ({ type: ANSWER_TYPES[index % ANSWER_TYPES.length], payload: { requestId: `s${index}`, error } })
  const push = { type: CHAT_EVENTS, payload: { agentId: 'a1', events: [{ type: 'text_delta', content: 'new' }] } }
  /** The phone reads the newest page of its shared agent's Chat. */
  const read = { type: CHAT_READ, payload: { requestId: 'read', agentId: 'a1' } }
  const gaps = (connId: string) => told.filter(([to, type]) => to === connId && type === 'observer_chat_gap')
  /** A page as large as the owner sends one: 256 KiB of event JSON. */
  const page = { type: CHAT_PAGE, payload: { requestId: 'q', events: [{ type: 'text_delta', content: 'x'.repeat(256 * 1024) }], more: true } }

  it("passes chat frames when the window's other JSON frames spent theirs, and those when chat spent its own", async () => {
    const { sink } = await opened('c1')
    let index = 0
    expect(passed(10, () => sink.sendFrame(error()))).toBe(9)
    expect(passed(4, () => sink.sendFrame(chatFrame(index++)))).toBe(4)
    const { sink: other } = await opened('c2')
    expect(passed(121, () => other.sendFrame(chatFrame(index++)))).toBe(120)
    expect(passed(9, () => other.sendFrame(error()))).toBe(9)
  })

  it('passes 120 chat frames a minute, each type counted, and says the 121st once', async () => {
    const { sink } = await opened('c1')
    told.length = 0
    measured.length = 0
    let index = 0
    expect(passed(120, () => sink.sendFrame(chatFrame(index++)))).toBe(120)
    expect(new Set(told.map(([, type]) => type))).toEqual(new Set(CHAT_TYPES))
    expect(passed(10, () => sink.sendFrame(chatFrame(index++)))).toBe(0)
    expect(measured).toEqual(['remote_window_capped chat'])
  })

  it('stops the page past 4 MiB a minute, and passes it in the next', async () => {
    const { sink } = await opened('c1')
    measured.length = 0
    // A 256 KiB page is ~342 KiB on the link once sealed: 11 fit in 4 MiB.
    expect(passed(16, () => sink.sendFrame(page))).toBe(11)
    expect(measured).toEqual(['remote_window_capped chat'])
    vi.setSystemTime(60_000)
    expect(sink.sendFrame(page)).toBe(true)
  })

  // A send's `ok` is ~150 bytes the phone waits on; a few large pages once spent the one budget, and it was lost.
  it('passes answers after pages spent the chat budget: 60 a minute and 64 KiB, of their own', async () => {
    const { sink } = await opened('c1', false, true)
    expect(passed(16, () => sink.sendFrame(page))).toBe(11)
    told.length = 0
    let index = 0
    expect(passed(61, () => sink.sendFrame(answer(index++)))).toBe(60)
    expect(new Set(told.map(([, type]) => type))).toEqual(new Set(ANSWER_TYPES))
    // Their bytes bind too: an owner's answer of 4 KiB is ~5.5 KiB on the link once sealed, and 11 fit in 64 KiB.
    vi.setSystemTime(60_000)
    expect(passed(20, () => sink.sendFrame(answer(index++, 'x'.repeat(4 * 1024))))).toBe(11)
    // Pages and pushes have theirs whole meanwhile.
    expect(passed(11, () => sink.sendFrame(page))).toBe(11)
  })

  it('a page or push dropped for the budget tells the phone once, as the budget is whole again', async () => {
    const { session, sink } = await opened('c1', false, true)
    await windows.frame('c1', read)
    expect(session.send).toHaveBeenCalledWith(read)
    expect(passed(16, () => sink.sendFrame(page))).toBe(11)
    vi.advanceTimersByTime(30_000)
    expect(sink.sendFrame(push)).toBe(false)
    // Said at once, the phone's read of the newest page would be dropped in the budget still spent.
    vi.advanceTimersByTime(29_999)
    expect(gaps('c1')).toEqual([])
    vi.advanceTimersByTime(1)
    // To that connection alone, by the gateway's `toClient`, which seals each frame for its session: a type and the
    // agent the phone read, never a word of the Chat.
    expect(gaps('c1')).toEqual([['c1', 'observer_chat_gap', { agentId: 'a1' }]])
    // The phone reads the newest page again, and it passes.
    expect(sink.sendFrame(page)).toBe(true)
    // Drops in one minute are told once.
    expect(passed(16, () => sink.sendFrame(page))).toBe(10)
    expect(sink.sendFrame(push)).toBe(false)
    vi.advanceTimersByTime(60_000)
    expect(gaps('c1')).toHaveLength(2)
    vi.advanceTimersByTime(600_000)
    expect(gaps('c1')).toHaveLength(2)
  })

  it('tells no gap for an answer dropped, a window that read nothing, or one gone; the owner cannot say one', async () => {
    const { sink } = await opened('c1', false, true)
    await windows.frame('c1', read)
    expect(passed(61, () => sink.sendFrame(answer(0)))).toBe(60)
    // A window whose phone never read has nothing to read again.
    const { sink: unread } = await opened('c2', false, true)
    expect(passed(16, () => unread.sendFrame(page))).toBe(11)
    const { sink: gone } = await opened('c3', false, true)
    await windows.frame('c3', read)
    expect(passed(16, () => gone.sendFrame(page))).toBe(11)
    windows.drop('c3')
    // The gap is this computer's word: one the owner names goes nowhere.
    told.length = 0
    expect(sink.sendFrame({ type: 'observer_chat_gap', payload: { agentId: 'a1', text: PRIVATE } })).toBe(false)
    vi.advanceTimersByTime(600_000)
    expect(told).toEqual([])
  })

  // A failed upload lets its held progress go: the Chat gap the window owes its phone is no part of it.
  it("tells a gap still owed when a failed upload lets the window's held progress go", async () => {
    const { sink } = await opened('c1', false, true)
    await windows.frame('c1', read)
    for (let index = 0; index < 2; index++) await windows.binary('c1', { ...clear(TerminalBinaryKind.pasteFile, 'chunk'), seq: index })
    const progressOf = (written: number) =>
      ({ type: 'terminal_chunked_upload_progress', payload: { streamId: STREAM, bytesWritten: written, totalBytes: 4 } })
    expect(sink.sendFrame(progressOf(1))).toBe(true)
    expect(sink.sendFrame(progressOf(2))).toBe(false)
    expect(passed(16, () => sink.sendFrame(page))).toBe(11)
    sink.sendFrame({ type: 'terminal_error', payload: { streamId: STREAM, code: 'TERMINAL_CHUNKED_UPLOAD_INVALID' } })
    vi.advanceTimersByTime(60_000)
    expect(gaps('c1')).toEqual([['c1', 'observer_chat_gap', { agentId: 'a1' }]])
  })

  it('keeps the agent read before when a read names no valid agent', async () => {
    const { sink } = await opened('c1', false, true)
    await windows.frame('c1', read)
    await windows.frame('c1', { type: CHAT_READ, payload: { requestId: 'read2', agentId: 42 } })
    expect(passed(16, () => sink.sendFrame(page))).toBe(11)
    vi.advanceTimersByTime(60_000)
    expect(gaps('c1')).toEqual([['c1', 'observer_chat_gap', { agentId: 'a1' }]])
  })

  it("passes no chat frame before the window's open is answered", async () => {
    const asked = windows.open('c1', open('r1'), owner)
    openings[0].sink.sendFrame(connected(false))
    for (const [index, type] of [...CHAT_TYPES, ...ANSWER_TYPES].entries()) {
      expect(openings[0].sink.sendFrame({ type, payload: { requestId: `q${index}`, agentId: 'a1' } })).toBe(false)
    }
    openings[0].resolve(spiedSession())
    await asked
    expect(told).toEqual([['c1', 'shared_window_open_result', { requestId: 'r1', readOnly: false, chat: false }]])
  })
})

describe("sixteen hostile windows against the link's own budgets", () => {
  // The backend's own guard and lists (terminalRelay.ts), and each frame put in its budget and measured as adapterWs.ts
  // does: a JSON frame by its type, if a terminal one it relays, as its sealed JSON's bytes; a binary frame by its kind,
  // as its sealed frame's bytes. The windows' frames are sealed here as the gateway seals them (e2ee manager.ts
  // `wrapTarget`, `wrapTerminalBinary`). Whatever the owners send, the link keeps half of every budget for this
  // computer's own terminals, in frames and in bytes, in any minute the link counts.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(0) })
  afterEach(() => { vi.useRealTimers() })

  interface Guard { allow(type: string, bytes: number): boolean }
  interface BackendRelay {
    TerminalRateGuard: new (now?: () => number) => Guard
    TERMINAL_UP_TYPES: ReadonlySet<string>
    TERMINAL_ENVELOPE_MAX_BYTES: number
  }
  const backendRelay = async () =>
    await import(new URL('../../../backend/src/lib/terminalRelay.ts', import.meta.url).href) as BackendRelay
  /** A budget of the link, as its guard keeps it: how many empty frames a fresh minute takes, and its largest frame. */
  const budgetOf = (relay: BackendRelay, type: string) => {
    const fresh = new relay.TerminalRateGuard(() => 0)
    let frames = 0
    while (fresh.allow(type, 0)) frames++
    let low = 0, high = 2 ** 32
    while (low < high) {
      const size = Math.ceil((low + high) / 2)
      if (new relay.TerminalRateGuard(() => 0).allow(type, size)) low = size
      else high = size - 1
    }
    return { frames, bytes: low }
  }
  /** adapterWs.ts: a binary frame's budget by its kind; any other kind goes nowhere. */
  const BINARY_BUDGETS = new Map<TerminalBinaryKind, string>([[TerminalBinaryKind.output, 'terminal_output'],
    [TerminalBinaryKind.keyframe, 'terminal_keyframe'], [TerminalBinaryKind.sync, 'terminal_sync']])

  /** A payload whose JSON is `size` bytes, as an owner pads one. */
  const padded = (size: number) => {
    const base = Buffer.byteLength(JSON.stringify({ streamId: STREAM, text: '' }))
    return { streamId: STREAM, text: 'x'.repeat(Math.max(0, size - base)) }
  }
  /** A terminal's bytes of `kind` whose local frame is `size` bytes, or the smallest. */
  const local = (kind: TerminalBinaryKind, size: number) => {
    const meta = kind === TerminalBinaryKind.keyframe ? 28 : 24
    return encodeTerminalLocal({ ...clear(kind, ''), bytes: Buffer.alloc(kind === TerminalBinaryKind.sync ? 0 : Math.max(0, size - 12 - meta), 120),
      ...(kind === TerminalBinaryKind.keyframe ? { cols: 80, rows: 24 } : {}) })!
  }

  it.each([
    // Many small frames, which the frame counts bind; and frames padded to a quarter MiB, which the byte counts bind.
    ['frames', 0],
    ['bytes', 256 * 1024],
  ])('by %s', async (_spend, size) => {
    const relay = await backendRelay()
    const key = new Uint8Array(32).fill(7)
    let jsonCounter = 0, binaryCounter = 0
    const spent = new Map<string, { frames: number; bytes: number }>()
    const onLink = (budget: string, bytes: number) => {
      const used = spent.get(budget) ?? { frames: 0, bytes: 0 }
      used.frames++; used.bytes += bytes
      spent.set(budget, used)
    }
    const sinks: WindowRelaySink[] = []
    const hostile = new RemoteShareWindows({
      acquire: async (_machineId, _shareId, sink) => { sinks.push(sink); sink.sendFrame(connected(false)); return spiedSession() },
      toClient: (_connId, type, payload) => {
        const frame = { type, payload: wrapPayload(key, 'p', jsonCounter++, type, undefined, payload) }
        const bytes = Buffer.byteLength(JSON.stringify(frame), 'utf8')
        if (relay.TERMINAL_UP_TYPES.has(type) && bytes <= relay.TERMINAL_ENVELOPE_MAX_BYTES) onLink(type, bytes)
      },
      binaryToClient: (_connId, frame) => {
        const sealed = sealTerminalBinary(key, binaryCounter++, frame)
        const budget = BINARY_BUDGETS.get(frame.kind)
        if (sealed && budget) onLink(budget, sealed.length)
      },
      measure: () => {},
    })
    for (let index = 0; index < 16; index++) await hostile.open(`c${index}`, open(`r${index}`), owner)

    // The owner's progress answers the upload's stream, which the other frames' closes and errors do not end, and each
    // says every byte is written: an upload's last, which waits for no gap.
    const UPLOAD = '00000000-0000-4000-8000-000000000003'
    const json = [...relay.TERMINAL_UP_TYPES].map((type) => ({ type, payload: type === 'terminal_chunked_upload_progress'
      ? { ...padded(size), streamId: UPLOAD, bytesWritten: 1, totalBytes: 1 } : padded(size) }))
    json.push({ type: 'terminal_sync', payload: padded(size) }, { type: 'terminal_made_up', payload: padded(size) },
      { type: 'observer_share_changed', payload: padded(size) })
    const keyframeBytes = local(TerminalBinaryKind.keyframe, size), keyframeFrame = { type: 'terminal_keyframe', payload: padded(size) }
    const outputBytes = local(TerminalBinaryKind.output, size), outputFrame = { type: 'terminal_output', payload: padded(size) }
    const syncBytes = local(TerminalBinaryKind.sync, 0)
    const others = [local(TerminalBinaryKind.input, size), local(TerminalBinaryKind.paste, size)]
    const flood = (sink: WindowRelaySink) => {
      for (let round = 0; round < 40; round++) {
        for (const frame of json) sink.sendFrame(frame)
        sink.sendBinary(keyframeBytes); sink.sendFrame(keyframeFrame)
        for (const other of others) sink.sendBinary(other)
      }
      for (let round = 0; round < 1_300; round++) sink.sendBinary(syncBytes)
      for (let round = 0; round < (size ? 160 : 16_000); round++) {
        sink.sendBinary(outputBytes)
        if (round % 50 === 0) sink.sendFrame(outputFrame)
      }
    }
    // The windows' minutes began at their open; the link's begins at the first frame it counts, the last instant of
    // theirs: one minute of the link's holds two of each window's.
    vi.setSystemTime(59_999)
    // Chunks the app sent, each of which the owner may answer with a progress, as large as it likes.
    for (let index = 0; index < 16; index++) {
      for (let chunk = 0; chunk < 8; chunk++) await hostile.binary(`c${index}`, { ...clear(TerminalBinaryKind.pasteFile, 'chunk'), streamId: UPLOAD })
    }
    for (const sink of sinks) flood(sink)
    vi.setSystemTime(60_000)
    for (const sink of sinks) flood(sink)
    // The rest of the link's minute, each window's phone keeping as many chunks owed as a window holds, and each owner
    // answering them as fast as it likes: 16 windows of 80 owed once passed 1,280 progress frames in a minute of the
    // link's 600, and 8 honest 20 MiB uploads 640 (#5592 security review, point d).
    const progress = json.find(({ type }) => type === 'terminal_chunked_upload_progress')!
    while (Date.now() < 119_000) {
      for (let index = 0; index < 16; index++) {
        for (let chunk = 0; chunk < 80; chunk++) await hostile.binary(`c${index}`, { ...clear(TerminalBinaryKind.pasteFile, 'chunk'), streamId: UPLOAD })
      }
      for (const sink of sinks) for (let round = 0; round < 100; round++) sink.sendFrame(progress)
      await vi.advanceTimersByTimeAsync(1_000)
    }

    // The owners reached each kind of budget: output, keyframes, syncs, an upload's progress and the other JSON frames'.
    for (const budget of ['terminal_output', 'terminal_keyframe', 'terminal_sync', 'terminal_capabilities_result',
      'terminal_chunked_upload_progress']) {
      expect(spent.has(budget), budget).toBe(true)
    }
    for (const [budget, used] of spent) {
      const whole = budgetOf(relay, budget)
      expect(used.frames, `${budget} frames`).toBeLessThanOrEqual(whole.frames / 2)
      expect(used.bytes, `${budget} bytes`).toBeLessThanOrEqual(whole.bytes / 2)
    }
  })
})

describe('the open and its answer travel sealed', () => {
  it("the account's apps seal the open, and its answer goes sealed to the asker alone", () => {
    // What every CLI client seals (relayClient.ts), and what the phone's and the Desktop's tests read as what a
    // daemon opens (encrypted_down_types_test.dart): one left out, the phone's sealed open fails its own test, and a
    // CLI client sends it in the clear, which the gateway refuses (E2EE_REQUIRED).
    expect(encryptDownFrameFor(SHARED_WINDOW_OPEN, { strictDown: false })).toBe(true)
    // An answer this class does not give, the core's UNSUPPORTED where no Share windows are served, goes back by the
    // gateway's `reply`: sealed, to that connection alone, as this class's own answer goes (`toClient`).
    expect(encryptRpcResult(`${SHARED_WINDOW_OPEN}_result`)).toBe(true)
  })
})
