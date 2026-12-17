/**
 * A share window for one of the account's own remote apps (#5592): the phone binds one of its connections to this
 * computer's Share relay, as the Desktop's native window binds its local socket (localWsServer.ts `shareId`). Each case
 * fails if a connection could open or reach another account's terminal it should not, if what it sends could reach
 * anything but its window, or if a share, machine, connection or another program's words could leave in a line.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WindowRelay, WindowRelaySink } from '../core/api.js'
import { encryptDownFrameFor, encryptRpcResult } from '../lib/e2ee/applicationFrames.js'
import { RelayConnectError } from '../lib/relayFrames.js'
import { encodeTerminalLocal, TerminalBinaryKind, type TerminalBinaryClear } from '../lib/terminalBinary.js'
import { RemoteShareWindows, SHARED_WINDOW_OPEN, type RemoteAsker } from './remoteWindows.js'

type Acquire = NonNullable<WindowRelay['acquireShare']>
type Told = [connId: string, type: string, payload: Record<string, unknown>]

const STREAM = '00000000-0000-4000-8000-000000000001'
/** The account's own app, over the relay. */
const owner: RemoteAsker = { accountOwner: true, transport: 'relay' }
const open = (requestId: unknown, machineId: unknown = 'om', shareId: unknown = 'g1') =>
  ({ type: 'shared_window_open', payload: { requestId, machineId, shareId } })
/** The relay's own first frame, as relay.ts says a window opened and whether it types. */
const connected = (readOnly: boolean) => ({ type: 'connected', payload: { machineId: 'om', e2ee: false, readOnly } })
const spiedSession = () => ({ send: vi.fn(async () => {}), sendBinary: vi.fn(async () => {}), detach: vi.fn() })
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

/** `connId`'s window, opened on a share the relay says it may type into, or not. */
async function opened(connId: string, readOnly = false) {
  const session = spiedSession()
  let relay!: Pick<Opening, 'sink' | 'onClosed'>
  acquire.mockImplementationOnce(async (_machineId, _shareId, sink, onClosed) => {
    relay = { sink, onClosed }
    sink.sendFrame(connected(readOnly))
    return session
  })
  await windows.frame(connId, open(`r-${connId}`), owner)
  return { session, ...relay }
}

describe("a share window for one of the account's own remote apps", () => {
  it("opens the share the account's own app asks for, and says whether it may type", async () => {
    await opened('c1', false)
    expect(acquire).toHaveBeenCalledWith('om', 'g1', expect.anything(), expect.any(Function))
    await opened('c2', true)
    // The relay's own `connected` is read, never passed on: the app hears the open's answer alone.
    expect(told).toEqual([
      ['c1', 'shared_window_open_result', { requestId: 'r-c1', readOnly: false }],
      ['c2', 'shared_window_open_result', { requestId: 'r-c2', readOnly: true }],
    ])
    expect(measured).toEqual(['remote_window_opened', 'remote_window_opened'])
  })

  it('may type only when the relay said so first, whatever the owner says before the open is answered', async () => {
    const asked = windows.frame('c1', open('r1'), owner)
    openings[0].sink.sendFrame(connected(true))
    // The relay hands on the owner's frames from its welcome on, and ws can hand over the welcome and the frames after
    // it at once, before this hears the acquire end: one the owner names as the relay's never makes a read share type.
    openings[0].sink.sendFrame(connected(false))
    openings[0].resolve(spiedSession())
    await asked
    // An acquire that never said: read only.
    acquire.mockImplementationOnce(async () => spiedSession())
    await windows.frame('c2', open('r2'), owner)
    expect(told).toEqual([
      ['c1', 'shared_window_open_result', { requestId: 'r1', readOnly: true }],
      ['c2', 'shared_window_open_result', { requestId: 'r2', readOnly: true }],
    ])
  })

  it("refuses a guest, a device or a shared machine's app, and a P2P frame: NOT_ALLOWED, nothing dialled", async () => {
    // The gateway's `accountOwner` is false for a guest of this machine, a device and a machine shared with this account.
    const askers: RemoteAsker[] = [
      { accountOwner: false, transport: 'relay' },
      { accountOwner: true, transport: 'p2p' },
      { accountOwner: false, transport: 'p2p' },
    ]
    for (const [index, asker] of askers.entries()) await windows.frame(`c${index}`, open(`r${index}`), asker)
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
    for (const frame of unread) await windows.frame('c1', frame, owner)
    expect(acquire).not.toHaveBeenCalled()
    const refused = (payload: Record<string, unknown>): Told => ['c1', 'shared_window_open_result', payload]
    expect(told).toEqual([
      ...Array(3).fill(refused({ error: 'NOT_ALLOWED' })),
      ...Array(6).fill(refused({ requestId: 'r', error: 'NOT_ALLOWED' })),
      ...Array(4).fill(refused({ error: 'NOT_ALLOWED' })),
    ])
    // 128 characters is an id: the open goes to the relay, and is answered under that request id.
    const asked = windows.frame('c2', open('r'.repeat(128), 'm'.repeat(128), 's'.repeat(128)), owner)
    expect(acquire).toHaveBeenCalledWith('m'.repeat(128), 's'.repeat(128), expect.anything(), expect.any(Function))
    openings[0].reject(new RelayConnectError('SHARING_ENDED', 4403))
    await asked
    expect(told.at(-1)).toEqual(['c2', 'shared_window_open_result', { requestId: 'r'.repeat(128), error: 'SHARING_ENDED' }])
  })

  it('a connection that asked once reaches nothing but its window, even refused', async () => {
    expect(windows.holds('c1')).toBe(false)
    await windows.frame('c1', open('r1'), { accountOwner: false, transport: 'relay' })
    expect(windows.holds('c1')).toBe(true)
    expect(windows.holds('c2')).toBe(false)
    await windows.frame('c1', terminalOpen, owner)
    await windows.binary('c1', clear(TerminalBinaryKind.input, 'ok'))
    expect(acquire).not.toHaveBeenCalled()
    expect(told).toHaveLength(1)

    // While its window opens, what it sends reaches no window: none is open yet.
    const asked = windows.frame('c2', open('r2'), owner)
    expect(windows.holds('c2')).toBe(true)
    await windows.frame('c2', terminalOpen, owner)
    await windows.binary('c2', clear(TerminalBinaryKind.input, 'early'))
    const session = spiedSession()
    openings[0].sink.sendFrame(connected(false))
    openings[0].resolve(session)
    await asked
    expect(session.send).not.toHaveBeenCalled()
    expect(session.sendBinary).not.toHaveBeenCalled()

    // A connection that never asked is no window's: nothing here takes what it sends.
    await windows.frame('c3', terminalOpen, owner)
    await windows.binary('c3', clear(TerminalBinaryKind.input, 'ok'))
    expect(windows.holds('c3')).toBe(false)
    expect(session.send).not.toHaveBeenCalled()
  })

  it('frames and keystrokes go to the window; its frames and output come back to that connection alone', async () => {
    const one = await opened('c1'), two = await opened('c2')
    told.length = 0
    await windows.frame('c1', terminalOpen, owner)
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
      await windows.frame('c1', open('r1'), owner)
    }
    expect(acquire).toHaveBeenCalledTimes(8)
    expect(told).toEqual(refusals.map(([, code]) => ['c1', 'shared_window_open_result', { requestId: 'r1', error: code }]))
    expect(measured).toEqual(refusals.map(([, code]) => `remote_window_refused ${code}`))
    expect(JSON.stringify([told, measured])).not.toContain('private')
  })

  it('a close while it opens is told once, as the open refused', async () => {
    // Before the owner's welcome the relay closes and refuses together (relay.ts `acquire`).
    const first = windows.frame('c1', open('r1'), owner)
    openings[0].onClosed(4403, 'SHARING_ENDED')
    openings[0].reject(new RelayConnectError('SHARING_ENDED', 4403))
    await first
    // After it, the owner's close can come with the welcome, before this hears the acquire end: it opened on nothing.
    const second = windows.frame('c1', open('r2'), owner)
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
    await windows.frame('c1', terminalOpen, owner)
    expect(gone.send).not.toHaveBeenCalled()
    await opened('c1')
    expect(told.at(-1)).toEqual(['c1', 'shared_window_open_result', { requestId: 'r-c1', readOnly: false }])
  })

  it('the owner going away closes it with OWNER_OFFLINE, and the connection may open it again', async () => {
    const first = await opened('c1')
    told.length = 0
    first.onClosed(1012, 'OWNER_OFFLINE')
    expect(told).toEqual([['c1', 'shared_window_closed', { code: 'OWNER_OFFLINE' }]])
    expect(first.session.detach).toHaveBeenCalledTimes(1)
    expect(windows.holds('c1')).toBe(true)
    // Gone: nothing reaches it, and what it still says is no one's.
    await windows.frame('c1', terminalOpen, owner)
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
      ['c1', 'shared_window_open_result', { requestId: 'r-c1', readOnly: false }],
      ['c2', 'shared_window_open_result', { requestId: 'r-c2', readOnly: false }],
      ['c1', 'shared_window_closed', { code: 'ACCESS_REMOVED' }],
      ['c2', 'shared_window_closed', { code: 'SHARING_ENDED' }],
    ])
  })

  it('one window a connection, 16 a daemon, opening or open: BUSY past them', async () => {
    const asked = windows.frame('c0', open('r0'), owner)
    await windows.frame('c0', open('again'), owner)
    openings[0].sink.sendFrame(connected(false))
    openings[0].resolve(spiedSession())
    await asked
    await windows.frame('c0', open('again'), owner)
    for (let index = 1; index <= 14; index++) await opened(`c${index}`)
    // The 16th still opening.
    void windows.frame('c15', open('r15'), owner)
    await windows.frame('c16', open('r16'), owner)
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
    expect(told.at(-1)).toEqual(['c16', 'shared_window_open_result', { requestId: 'r-c16', readOnly: false }])
  })

  it('a window that opens after its connection left is let go at once', async () => {
    const asked = windows.frame('c1', open('r1'), owner)
    windows.drop('c1')
    expect(windows.holds('c1')).toBe(false)
    const late = spiedSession()
    openings[0].sink.sendFrame(connected(false))
    openings[0].resolve(late)
    await asked
    expect(late.detach).toHaveBeenCalledTimes(1)

    // Its connection asked again meanwhile, under a new session: the first's late open is let go, the second carries on.
    const first = windows.frame('c2', open('r2'), owner)
    windows.drop('c2')
    const second = windows.frame('c2', open('r3'), owner)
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
    const refused = windows.frame('c3', open('r4'), owner)
    windows.drop('c3')
    openings[3].reject(new RelayConnectError('SHARING_ENDED', 4403))
    await refused

    expect(told).toEqual([['c2', 'shared_window_open_result', { requestId: 'r3', readOnly: true }]])
    expect(shown).toEqual([])
    expect(measured).toEqual(['remote_window_opened'])
  })

  it('drop and close detach every window, and tell no one', async () => {
    const one = await opened('c1'), two = await opened('c2'), three = await opened('c3')
    const opening = windows.frame('c4', open('r4'), owner)
    told.length = 0
    // A relay that says it closed as it is let go: the connection has left, and no one is told.
    for (const window of [one, two]) window.session.detach.mockImplementation(() => window.onClosed(1012, 'OWNER_OFFLINE'))
    windows.drop('c1')
    windows.drop('nobody')
    expect(one.session.detach).toHaveBeenCalledTimes(1)
    expect(two.session.detach).not.toHaveBeenCalled()
    expect(windows.holds('c1')).toBe(false)
    // Dropped, the connection reaches the core again: nothing here takes what it sends.
    await windows.frame('c1', terminalOpen, owner)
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
    expect(told).toEqual([['c2', 'shared_window_open_result', { requestId: 'r-c2', readOnly: false }]])
  })

  it('the link going takes every window, never its connection: each stays held, and is told once the link is back', async () => {
    const live = await opened('c1')
    await opened('c2')
    const opening = windows.frame('c3', open('r3'), owner)
    await windows.frame('c4', open('r4'), { accountOwner: false, transport: 'relay' })
    told.length = 0
    measured.length = 0

    windows.close()
    // Nothing reaches the app while the link is down: it is told nothing yet.
    expect(told).toEqual([])
    // Its E2EE session and backend id outlive the link: what it sends after reaches no window, and never the core.
    for (const connId of ['c1', 'c2', 'c3', 'c4']) expect(windows.holds(connId)).toBe(true)
    await windows.frame('c1', terminalOpen, owner)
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
    expect(told.at(-1)).toEqual(['c1', 'shared_window_open_result', { requestId: 'r-c1', readOnly: false }])
  })

  it('measures name no share, machine or connection', async () => {
    const secret = { accountOwner: true, transport: 'relay' } as const
    let close!: (code: number, reason: string) => void
    acquire.mockImplementationOnce(async (_machineId, _shareId, sink, onClosed) => {
      close = onClosed
      sink.sendFrame(connected(false))
      return spiedSession()
    })
    await windows.frame('conn-secret-1', open('req-secret-2', 'machine-secret-3', 'share-secret-4'), secret)
    close(1012, 'OWNER_OFFLINE')
    await windows.frame('conn-secret-1', open('req-secret-5', 'machine-secret-3', 'share-secret-4'), { ...secret, accountOwner: false })
    acquire.mockImplementationOnce(async () => { throw new RelayConnectError('SHARING_ENDED', 4403) })
    await windows.frame('conn-secret-6', open('req-secret-7', 'machine-secret-3', 'share-secret-4'), secret)
    expect(measured).toEqual([
      'remote_window_opened', 'remote_window_closed OWNER_OFFLINE', 'remote_window_refused NOT_ALLOWED',
      'remote_window_refused SHARING_ENDED',
    ])
    expect(measured.join(' ')).not.toMatch(/secret/)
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
