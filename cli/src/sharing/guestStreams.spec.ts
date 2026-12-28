import { createHash, randomBytes } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { AgentClientError } from '../agentClient/daemon.js'
import { decodeTerminalLocal, encodeTerminalLocal, TerminalBinaryKind, type TerminalBinaryClear } from '../lib/terminalBinary.js'
import { GuestStreams, type GuestStreamsDeps } from './guestStreams.js'
import type { ToolLinkHandlers } from './toolLink.js'

type Payload = Record<string, unknown>

/** The tool connection as the test sees it: what Share sent on it, and the daemon's side through its handlers. */
class FakeLink {
  sent: Array<[string, Payload]> = []
  bytes: Uint8Array[] = []
  closed = 0
  send = vi.fn((type: string, payload: Payload): boolean => { this.sent.push([type, payload]); return true })
  sendBinary = vi.fn((bytes: Uint8Array): boolean => { this.bytes.push(bytes); return true })
  close = vi.fn((): void => { this.closed++ })
  constructor(readonly daemon: ToolLinkHandlers) {}
}

const A = 'observer:a', B = 'observer:b', C = 'observer:c', D = 'observer:d', E = 'observer:e'
const dana = { agentId: 'agent-1', name: 'Dana' }, eli = { agentId: 'agent-1', name: 'Eli' }
const S1 = '11111111-1111-4111-8111-111111111111', S2 = '22222222-2222-4222-8222-222222222222'
const S3 = '33333333-3333-4333-8333-333333333333', S4 = '44444444-4444-4444-8444-444444444444'
const S5 = '55555555-5555-4555-8555-555555555555'
const CLOSED = 'The connection to Harness closed.'

const openFrame = (requestId: unknown, extra: Payload = {}): Payload =>
  ({ protocolVersion: 3, requestId, agentId: 'agent-1', cols: 80, rows: 24, compression: ['zlib'], ...extra })
const bytesOf = (kind: TerminalBinaryKind, streamId: string): Uint8Array =>
  encodeTerminalLocal({ kind, streamId, seq: 0, bytes: Buffer.from('ls\r'), compressed: false })!
/** A frame of `length` bytes as the owner's local API takes it. */
const frameOf = (kind: TerminalBinaryKind, streamId: string, length: number): Buffer =>
  Buffer.from(encodeTerminalLocal({ kind, streamId, seq: 0, bytes: Buffer.alloc(length, kind), compressed: false })!)
/** What the guest's relay cuts a frame into (relay.ts): an upload's 256 KiB chunk and its header in eight. */
const PIECE = 32 * 1024 + 64
/** `bytes` as the guest's relay cuts a frame, or in pieces of `size`: in order. */
const piecesOf = (bytes: Uint8Array, size = PIECE): Payload[] => {
  const pieces = Math.ceil(bytes.length / size)
  return [...Array(pieces).keys()].map(piece => ({ piece, pieces,
    bytes: Buffer.from(bytes.subarray(piece * size, (piece + 1) * size)).toString('base64') }))
}
/** Pieces of 32 KiB: 512 of them are the 16 MiB Share holds of half-joined frames, at most. */
const SLICE = 32 * 1024
/** A frame of 512 KiB a guest, each in 16 pieces of 32 KiB. */
const longest = (guests: Array<{ streamId: string }>) => guests.map(({ streamId }) => {
  const frame = frameOf(TerminalBinaryKind.paste, streamId, 512 * 1024 - 36)
  return { frame, pieces: piecesOf(frame, SLICE) }
})
/** What a guest is told of a frame Share dropped or refused, on the frame's stream. */
const inputFailed = ({ connId, streamId }: { connId: string; streamId: string }) =>
  [connId, 'terminal_error', { streamId, code: 'TERMINAL_INPUT_FAILED' }]
/** Guests enough to fill what Share holds of half-joined frames, each with its stream. */
const many = (count: number) => [...Array(count).keys()]
  .map(n => ({ connId: `observer:${n}`, streamId: `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111` }))

function setup() {
  const links: FakeLink[] = []
  const deps = {
    connect: vi.fn(async (handlers: ToolLinkHandlers) => { const link = new FakeLink(handlers); links.push(link); return link }),
    toGuest: vi.fn<GuestStreamsDeps['toGuest']>(),
    control: vi.fn<GuestStreamsDeps['control']>(),
    measure: vi.fn<GuestStreamsDeps['measure']>(),
  }
  return { guests: new GuestStreams(deps), links, link: () => links.at(-1)!, ...deps }
}
type Setup = ReturnType<typeof setup>

/** The next connect waits until the test lets it open. */
function holdConnect(t: Setup): () => void {
  let open!: () => void
  t.connect.mockImplementationOnce((handlers) => new Promise((resolve) => {
    open = () => { const link = new FakeLink(handlers); t.links.push(link); resolve(link) }
  }))
  return () => open()
}

/** The tagged id Share gave the guest's last open on the connection. */
const lastOpenId = (t: Setup): string => t.link().sent.findLast(([type]) => type === 'terminal_open')![1].requestId as string

/** A guest's whole frame, piece by piece. */
async function give(t: Setup, connId: string, bytes: Uint8Array): Promise<void> {
  for (const piece of piecesOf(bytes)) await t.guests.piece(connId, piece)
}
/** A frame by its digest: a frame of 512 KiB compared byte by byte took seconds. */
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
/** What went on the connection's binary side, in order, by digest. */
const forwarded = (t: Setup) => t.link().bytes.map(digest)

/** A guest's open, answered by the daemon with [streamId]: controlling unless [readOnly]. */
async function ready(t: Setup, connId: string, guest: { agentId: string; name: string }, requestId: string, streamId: string,
  { takeover = false, readOnly = false } = {}): Promise<void> {
  await t.guests.frame(connId, guest, 'terminal_open', openFrame(requestId), takeover)
  t.link().daemon.frame('terminal_ready', { requestId: lastOpenId(t), protocolVersion: 3, streamId, agentId: 'agent-1', readOnly })
}

describe("write guests' streams on the tool connection", () => {
  it('opens one connection for the first frames and closes it with the last stream', async () => {
    const t = setup()
    const open = holdConnect(t)
    const first = t.guests.frame(A, dana, 'terminal_open', openFrame('r1'), false)
    const second = t.guests.frame(B, eli, 'terminal_capabilities', { protocolVersion: 3, requestId: 'c1' }, false)
    open()
    await Promise.all([first, second])
    expect(t.connect).toHaveBeenCalledTimes(1)
    expect(t.link().sent.map(([type, payload]) => [type, payload.requestId])).toEqual([['terminal_open', 'g1:r1'], ['terminal_capabilities', 'g2:c1']])

    t.link().daemon.frame('terminal_capabilities_result', { requestId: 'g2:c1', available: true })
    t.link().daemon.frame('terminal_ready', { requestId: 'g1:r1', streamId: S1, readOnly: false })
    expect(t.link().closed).toBe(0)
    t.link().daemon.frame('terminal_closed', { streamId: S1, reason: 'client closed' })
    expect(t.link().closed).toBe(1)

    // The next frame opens a new one.
    await t.guests.frame(A, dana, 'terminal_open', openFrame('r2'), false)
    expect(t.connect).toHaveBeenCalledTimes(2)
    expect(t.links[1].sent.map(([type, payload]) => [type, payload.requestId])).toEqual([['terminal_open', 'g1:r2']])
  })

  it('answers TERMINAL_OPEN_FAILED when the daemon cannot be reached, and logs why by its code alone', async () => {
    const t = setup()
    t.connect.mockRejectedValueOnce(new AgentClientError('DAEMON_UNREACHABLE', 'Harness is not running in /Users/dana/.harness.'))
    await Promise.all([
      t.guests.frame(A, dana, 'terminal_open', openFrame('r1'), true),
      t.guests.frame(A, dana, 'terminal_capabilities', { protocolVersion: 3, requestId: 'c1' }, false),
    ])
    expect(t.connect).toHaveBeenCalledTimes(1)
    expect(t.toGuest.mock.calls).toEqual([
      [A, 'terminal_error', { requestId: 'r1', code: 'TERMINAL_OPEN_FAILED' }],
      [A, 'terminal_error', { requestId: 'c1', code: 'TERMINAL_OPEN_FAILED' }],
    ])
    // Once for the connection, however many waited on it: its words name a folder, so only its code is said.
    expect(t.measure.mock.calls).toEqual([['tool_link_failed DAEMON_UNREACHABLE']])
    // A guest that never got a connection leaves nothing to close.
    await t.guests.closeGuest(A, 'disconnected')

    t.connect.mockRejectedValueOnce(new Error('/Users/dana/.harness'))
    await t.guests.frame(B, eli, 'terminal_open', openFrame('r2'), false)
    expect(t.measure.mock.calls.at(-1)).toEqual(['tool_link_failed UNKNOWN'])

    await t.guests.frame(B, eli, 'terminal_open', openFrame('r3'), false)
    expect(t.connect).toHaveBeenCalledTimes(3)
    expect(t.link().sent).toHaveLength(1)
  })

  it("rebuilds a guest's open from what it may say", async () => {
    const t = setup()
    await t.guests.frame(A, { agentId: 'agent-1', name: 'D'.repeat(80) }, 'terminal_open', openFrame(7, {
      agentId: 'agent-2', watch: true, watchOnly: true, takeover: true, viewId: 'owner-view',
      client: { kind: 'desktop', name: 'MacBook Pro' }, machineId: 'm2',
    }), false)
    expect(t.link().sent).toEqual([['terminal_open', {
      protocolVersion: 3, cols: 80, rows: 24, compression: ['zlib'], requestId: 'g1:7', agentId: 'agent-1',
      takeover: false, viewId: A, client: { kind: 'guest', name: 'D'.repeat(64) },
    }]])
    t.link().daemon.frame('terminal_ready', { requestId: 'g1:7', streamId: S1, readOnly: false })
    expect(t.toGuest).toHaveBeenCalledWith(A, 'terminal_ready', { requestId: 7, streamId: S1, readOnly: false })
  })

  // A name the core cannot take is no name, and the core then names the owner's own computer as the taker.
  it("names the guest to the core as the core cleans a name, and as 'Harness user' when nothing is left", async () => {
    const t = setup()
    const names = ['  \u0001\u001f\u007f\t', '\n', ' \u0007 Dana\u001b[31m ', 'D'.repeat(80)]
    for (const [n, name] of names.entries()) await t.guests.frame(`observer:${n}`, { agentId: 'agent-1', name }, 'terminal_open', openFrame('r1'), false)
    expect(t.link().sent.map(([, payload]) => payload.client)).toEqual([
      { kind: 'guest', name: 'Harness user' }, { kind: 'guest', name: 'Harness user' },
      { kind: 'guest', name: 'Dana [31m' }, { kind: 'guest', name: 'D'.repeat(64) },
    ])
  })

  it("sends only frames for the guest's own streams", async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    t.link().sent.length = 0
    t.toGuest.mockClear()
    const onStream: Array<[string, Payload]> = [['terminal_alive', {}], ['terminal_ack', { lastSeq: 4 }], ['terminal_resync', {}],
      ['terminal_resize', { resizeSeq: 0, cols: 100, rows: 30 }], ['terminal_scroll', { direction: 'up', lines: 3 }], ['terminal_close', {}]]
    for (const [type, payload] of onStream) await t.guests.frame(A, dana, type, { streamId: S1, ...payload }, false)
    await t.guests.frame(A, dana, 'terminal_capabilities', { protocolVersion: 3, requestId: 'c1', features: 'all' }, false)
    expect(t.link().sent).toEqual([
      ...onStream.map(([type, payload]) => [type, { streamId: S1, ...payload }]),
      ['terminal_capabilities', { protocolVersion: 3, requestId: 'g1:c1' }],
    ])

    t.link().sent.length = 0
    await t.guests.frame(A, dana, 'terminal_ack', { streamId: S2, lastSeq: 1 }, false)
    await t.guests.frame(A, dana, 'terminal_resize', { cols: 100, rows: 30 }, false)
    for (const type of ['terminal_input', 'terminal_paste', 'terminal_paste_file', 'agent_send', 'agent_settings']) {
      await t.guests.frame(A, dana, type, { streamId: S1, content: 'rm -rf ~' }, false)
    }
    expect(t.link().sent).toEqual([])
    expect(t.toGuest.mock.calls).toEqual([
      [A, 'terminal_error', { streamId: S2, code: 'TERMINAL_STREAM_NOT_FOUND' }],
      [A, 'terminal_error', { streamId: undefined, code: 'TERMINAL_STREAM_NOT_FOUND' }],
    ])
  })

  // The core logs some of what reaches it (a resync's `attempt`), so nothing a guest shaped goes on as it came.
  it('rebuilds each frame on its stream from typed, bounded fields alone', async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    t.link().sent.length = 0
    t.toGuest.mockClear()
    const extra = { requestId: 'g9:1', agentId: 'agent-2', machineId: 'm2', reason: 'TERMINAL_STREAM_TIMEOUT' }
    // As the Desktop sends each (terminal_session.dart), with what a forged guest adds.
    await t.guests.frame(A, dana, 'terminal_alive', { streamId: S1, reportMissing: true, ...extra }, false)
    await t.guests.frame(A, dana, 'terminal_ack', { streamId: S1, lastSeq: -1, ...extra }, false)
    await t.guests.frame(A, dana, 'terminal_resync', { streamId: S1, attempt: 2, reportMissing: true, ...extra }, false)
    await t.guests.frame(A, dana, 'terminal_resize', { streamId: S1, resizeSeq: 0, cols: 100, rows: 30, ...extra }, false)
    await t.guests.frame(A, dana, 'terminal_scroll', { streamId: S1, direction: 'down', lines: 12, ...extra }, false)
    // A field it may leave out goes without it when it is not what the core takes.
    await t.guests.frame(A, dana, 'terminal_resync', { streamId: S1, attempt: '\u001b[2J rm -rf ~', reportMissing: 'yes', ...extra }, false)
    await t.guests.frame(A, dana, 'terminal_resync', { streamId: S1, attempt: 70_000 }, false)
    await t.guests.frame(A, dana, 'terminal_alive', { streamId: S1, reportMissing: 1 }, false)
    // One missing a field it needs, or out of its bounds, reaches nothing.
    const broken: Array<[string, Payload]> = [
      ['terminal_ack', {}], ['terminal_ack', { lastSeq: '4' }], ['terminal_ack', { lastSeq: -2 }], ['terminal_ack', { lastSeq: 1.5 }],
      ['terminal_ack', { lastSeq: 2 ** 53 }],
      ['terminal_resize', { resizeSeq: 1, cols: 100 }], ['terminal_resize', { resizeSeq: -1, cols: 100, rows: 30 }],
      ['terminal_resize', { resizeSeq: 1, cols: 0, rows: 30 }], ['terminal_resize', { resizeSeq: 1, cols: 100, rows: 70_000 }],
      ['terminal_scroll', { direction: 'left', lines: 3 }], ['terminal_scroll', { lines: 3 }], ['terminal_scroll', { direction: 'up', lines: 0 }],
      ['terminal_scroll', { direction: 'up', lines: 70_000 }],
    ]
    for (const [type, payload] of broken) await t.guests.frame(A, dana, type, { streamId: S1, ...payload }, false)
    await t.guests.frame(A, dana, 'terminal_close', { streamId: S1, ...extra }, false)
    expect(t.link().sent).toEqual([
      ['terminal_alive', { streamId: S1, reportMissing: true }],
      ['terminal_ack', { streamId: S1, lastSeq: -1 }],
      ['terminal_resync', { streamId: S1, attempt: 2, reportMissing: true }],
      ['terminal_resize', { streamId: S1, resizeSeq: 0, cols: 100, rows: 30 }],
      ['terminal_scroll', { streamId: S1, direction: 'down', lines: 12 }],
      ['terminal_resync', { streamId: S1 }],
      ['terminal_resync', { streamId: S1 }],
      ['terminal_alive', { streamId: S1 }],
      ['terminal_close', { streamId: S1 }],
    ])
    expect(t.toGuest).not.toHaveBeenCalled()
  })

  it('refuses a request it cannot type, and keeps only the encodings the core knows', async () => {
    const t = setup()
    const refused: Payload[] = [openFrame('x'.repeat(129)), openFrame({ id: 1 }), openFrame(undefined), openFrame(null),
      openFrame('r1', { protocolVersion: '3' }), openFrame('r1', { protocolVersion: undefined }), openFrame('r1', { cols: '80' }),
      openFrame('r1', { rows: 0 }), openFrame('r1', { cols: 70_000 })]
    for (const payload of refused) await t.guests.frame(A, dana, 'terminal_open', payload, true)
    await t.guests.frame(A, dana, 'terminal_capabilities', { protocolVersion: 3, requestId: ['c1'] }, false)
    await t.guests.frame(A, dana, 'terminal_capabilities', { requestId: 'c1' }, false)
    expect(t.connect).not.toHaveBeenCalled()
    expect(t.toGuest).not.toHaveBeenCalled()
    expect(t.measure).not.toHaveBeenCalled()

    const longest = 'x'.repeat(128)
    await t.guests.frame(A, dana, 'terminal_open', openFrame(longest, { compression: ['zstd', 'none', { zlib: true }, 'zlib'] }), false)
    await t.guests.frame(A, dana, 'terminal_open', openFrame(7.5, { compression: 'zlib' }), false)
    await t.guests.frame(A, dana, 'terminal_open', openFrame('r2', { compression: undefined }), false)
    expect(t.link().sent.map(([, payload]) => [payload.requestId, payload.compression]))
      .toEqual([[`g1:${longest}`, ['zlib', 'none']], ['g1:7.5', []], ['g1:r2', []]])
  })

  it("forwards only keystrokes, pastes and upload chunks on the guest's own stream", async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    await ready(t, B, eli, 'r1', S2)
    const sent = [TerminalBinaryKind.input, TerminalBinaryKind.paste, TerminalBinaryKind.imagePaste, TerminalBinaryKind.pasteFile]
      .map(kind => Buffer.from(bytesOf(kind, S1)))
    for (const bytes of sent) await give(t, A, bytes)
    await give(t, A, bytesOf(TerminalBinaryKind.output, S1))
    await give(t, A, bytesOf(TerminalBinaryKind.browser, S1))
    // Another guest's stream, and a stream nobody opened here.
    await give(t, A, bytesOf(TerminalBinaryKind.input, S2))
    await give(t, B, bytesOf(TerminalBinaryKind.paste, S1))
    await give(t, A, bytesOf(TerminalBinaryKind.input, S3))
    await give(t, A, new Uint8Array([1, 2, 3]))
    expect(forwarded(t)).toEqual(sent.map(digest))
  })

  // A write guest pastes and drops files as the owner does (#5035). Its relay cuts each frame into pieces of at most
  // 32 KiB and 64 bytes to cross the guest path, and Share joins them back, one frame a guest at a time.
  it("joins a guest's pieces into one paste frame, and an upload's chunks", async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    await ready(t, B, eli, 'r1', S2)
    t.measure.mockClear()
    const paste = frameOf(TerminalBinaryKind.paste, S1, 200 * 1024)
    const image = frameOf(TerminalBinaryKind.imagePaste, S2, 256 * 1024)
    const file = frameOf(TerminalBinaryKind.pasteFile, S1, 256 * 1024)
    const [pasted, imaged] = [piecesOf(paste), piecesOf(image)]
    expect([pasted.length, imaged.length]).toEqual([7, 8])
    // Two guests' frames at once, their pieces between each other's: nothing goes before a frame's last piece.
    for (let piece = 0; piece < 6; piece++) { await t.guests.piece(A, pasted[piece]); await t.guests.piece(B, imaged[piece]) }
    expect(forwarded(t)).toEqual([])
    await t.guests.piece(A, pasted[6])
    for (const piece of imaged.slice(6)) await t.guests.piece(B, piece)
    await give(t, A, file)
    expect(forwarded(t)).toEqual([paste, image, file].map(digest))
    expect(t.measure).not.toHaveBeenCalled()
  })

  it('drops a frame whose piece comes out of order, too large or past the kind\'s limit', async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    await ready(t, B, eli, 'r1', S2)
    t.measure.mockClear()
    t.toGuest.mockClear()
    const paste = frameOf(TerminalBinaryKind.paste, S1, 100 * 1024), [first, second, third, last] = piecesOf(paste)
    const broken: Payload[][] = [
      [first, third, last], [first, second, second, third, last], [second, third, last], [first, first, second, third, last],
      [first, { ...second, pieces: 5 }, third, last], [first, { ...second, bytes: Buffer.alloc(PIECE + 1).toString('base64') }, third, last],
      [first, { ...second, piece: '1' }, third, last],
    ]
    for (const pieces of broken) {
      for (const piece of pieces) await t.guests.piece(A, piece)
      // What is left of a broken frame goes nowhere, and the guest's next frame starts afresh.
      await give(t, A, paste)
    }
    expect(forwarded(t)).toEqual(broken.map(() => digest(paste)))
    // A piece out of turn drops the frame, and so does each of the frame's pieces after it.
    expect(t.measure.mock.calls.slice(0, 2)).toEqual([['input_refused_piece'], ['input_refused_piece']])
    expect(new Set(t.measure.mock.calls.map(([name]) => name))).toEqual(new Set(['input_refused_piece']))
    // Its guest is told once a frame, on the frame's stream, as its relay tells of a frame it cannot queue; a piece with
    // no frame before it names no stream.
    const failed = [A, 'terminal_error', { streamId: S1, code: 'TERMINAL_INPUT_FAILED' }]
    expect(t.toGuest.mock.calls).toEqual(broken.filter(pieces => pieces[0] === first).map(() => failed))
    t.toGuest.mockClear()
    // A frame naming another guest's stream, one nobody opened here, or a first piece too short to name its stream is
    // told of to nobody.
    const heads = [S2, S3].map(streamId => piecesOf(frameOf(TerminalBinaryKind.paste, streamId, 100 * 1024))[0])
    heads.push({ piece: 0, pieces: 2, bytes: Buffer.from(bytesOf(TerminalBinaryKind.paste, S1).subarray(0, 27)).toString('base64') })
    for (const head of heads) { await t.guests.piece(A, head); await t.guests.piece(A, head) }
    expect(t.toGuest).not.toHaveBeenCalled()
    t.measure.mockClear()
    // An upload's chunk is at most the core's 256 KiB: one larger is dropped whole; a paste of that size goes.
    for (const kind of [TerminalBinaryKind.imagePaste, TerminalBinaryKind.pasteFile]) await give(t, A, frameOf(kind, S1, 256 * 1024 + 1))
    const longer = frameOf(TerminalBinaryKind.paste, S1, 256 * 1024 + 1)
    await give(t, A, longer)
    // No frame is over the backend's 512 KiB, which sixteen whole pieces pass by 1024 bytes.
    const largest = frameOf(TerminalBinaryKind.paste, S1, 512 * 1024 - 36)
    for (const length of [16 * PIECE - 36, 512 * 1024 - 35]) await give(t, A, frameOf(TerminalBinaryKind.paste, S1, length))
    await give(t, A, largest)
    expect(forwarded(t).slice(broken.length)).toEqual([longer, largest].map(digest))
  })

  // A whole frame Share cannot hand on went nowhere unseen (#5035 review): its guest waited on it, and nothing said why.
  it('measures each whole frame it cannot hand on, and tells its guest of one on its own stream', async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    await ready(t, B, eli, 'r1', S2)
    t.measure.mockClear()
    t.toGuest.mockClear()
    // On its own stream: a frame one byte past the length it gives, a kind no window sends up, an upload's chunk past the
    // core's 256 KiB, and a frame past the backend's 512 KiB.
    const own = [Buffer.concat([frameOf(TerminalBinaryKind.paste, S1, 100 * 1024), Buffer.from('x')]),
      Buffer.from(bytesOf(TerminalBinaryKind.output, S1)), frameOf(TerminalBinaryKind.pasteFile, S1, 256 * 1024 + 1),
      frameOf(TerminalBinaryKind.paste, S1, 16 * PIECE - 36)]
    // Another guest's stream, one nobody opened here, and bytes that name none.
    const others = [frameOf(TerminalBinaryKind.paste, S2, 100 * 1024), Buffer.from(bytesOf(TerminalBinaryKind.input, S3)),
      Buffer.from([1, 2, 3])]
    for (const bytes of [...own, ...others]) await give(t, A, bytes)
    expect(forwarded(t)).toEqual([])
    expect(t.measure.mock.calls).toEqual([...own, ...others].map(() => ['input_refused_frame']))
    expect(t.toGuest.mock.calls).toEqual(own.map(() => inputFailed({ connId: A, streamId: S1 })))
  })

  // What half-joined frames hold is counted as their pieces come (#5035 review): counted at their most, 512 KiB each, the
  // first byte of a stalled frame on 32 connections held all of it, and every other guest's paste was refused.
  it('holds one frame a guest and at most 16 MiB across guests, counted as their pieces come', async () => {
    const t = setup()
    const guests = many(36)
    for (const { connId, streamId } of guests) await ready(t, connId, dana, 'r1', streamId)
    t.measure.mockClear()
    t.toGuest.mockClear()
    const frames = longest(guests)
    // 34 guests' frames one piece short: 510 of the 512 pieces of 32 KiB that make 16 MiB.
    for (let n = 0; n < 34; n++) for (const piece of frames[n].pieces.slice(0, 15)) await t.guests.piece(guests[n].connId, piece)
    expect(t.measure).not.toHaveBeenCalled()
    // The next frame's third piece would pass 16 MiB: the frame is refused, its guest told at once, on the frame's
    // stream, as its relay tells of a frame it cannot queue (its window fails an upload then, not at its stall), and the
    // rest of its pieces go nowhere as they come.
    const [late, other] = [guests[34], guests[35]]
    for (const piece of frames[34].pieces) await t.guests.piece(late.connId, piece)
    expect(t.measure.mock.calls).toEqual([['input_refused_busy']])
    expect(t.toGuest.mock.calls).toEqual([inputFailed(late)])
    // What its first two pieces held went with it: a frame of two pieces goes.
    const short = frameOf(TerminalBinaryKind.paste, other.streamId, 2 * SLICE - 36)
    await give(t, other.connId, short)
    expect(forwarded(t)).toEqual([digest(short)])
    // A piece out of turn ends a refused frame, its guest told no second time.
    for (const piece of frames[34].pieces.slice(0, 3)) await t.guests.piece(late.connId, piece)
    await t.guests.piece(late.connId, frames[34].pieces[0])
    expect(t.measure.mock.calls).toEqual([['input_refused_busy'], ['input_refused_busy'], ['input_refused_piece']])
    expect(t.toGuest.mock.calls).toEqual([inputFailed(late), inputFailed(late)])
    // One completes, and the next frame is held.
    await t.guests.piece(guests[0].connId, frames[0].pieces[15])
    await give(t, late.connId, frames[34].frame)
    for (let n = 1; n < 34; n++) await t.guests.piece(guests[n].connId, frames[n].pieces[15])
    expect(forwarded(t)).toEqual([short, frames[0].frame, frames[34].frame, ...frames.slice(1, 34).map(({ frame }) => frame)].map(digest))
    expect(t.measure).toHaveBeenCalledTimes(3)
  })

  it('counts a stalled frame as the bytes it holds, not as its most', async () => {
    const t = setup()
    const guests = many(33)
    for (const { connId, streamId } of guests) await ready(t, connId, dana, 'r1', streamId)
    t.measure.mockClear()
    // 32 guests each send the first byte of a frame of 16 pieces, and stop: they hold 32 bytes.
    for (const { connId } of guests.slice(0, 32)) await t.guests.piece(connId, { piece: 0, pieces: 16, bytes: Buffer.from('x').toString('base64') })
    const paste = frameOf(TerminalBinaryKind.paste, guests[32].streamId, 512 * 1024 - 36)
    await give(t, guests[32].connId, paste)
    expect(forwarded(t)).toEqual([digest(paste)])
    expect(t.measure).not.toHaveBeenCalled()
  })

  // A frame crosses in a quarter of a second at its relay's pace: one still half-joined 10 s after its first piece has
  // stalled. It goes, and what it held, so stalled frames never keep the others' pastes out.
  it('lets go of a frame half-joined for 10 s, and tells its guest', async () => {
    vi.useFakeTimers({ now: 0 })
    try {
      const t = setup()
      const guests = many(36)
      for (const { connId, streamId } of guests) await ready(t, connId, dana, 'r1', streamId)
      t.measure.mockClear()
      t.toGuest.mockClear()
      const frames = longest(guests)
      for (let n = 0; n < 34; n++) for (const piece of frames[n].pieces.slice(0, 15)) await t.guests.piece(guests[n].connId, piece)
      // A frame refused past 16 MiB stalls too: it holds nothing, and its guest was told.
      for (const piece of frames[34].pieces.slice(0, 3)) await t.guests.piece(guests[34].connId, piece)
      expect(t.toGuest).toHaveBeenLastCalledWith(...inputFailed(guests[34]))
      // Within the 10 s, the stalled frames hold their 510 pieces: the next frame is refused.
      vi.setSystemTime(9_999)
      await give(t, guests[35].connId, frames[35].frame)
      expect(t.toGuest).toHaveBeenLastCalledWith(...inputFailed(guests[35]))
      t.measure.mockClear()
      t.toGuest.mockClear()
      vi.setSystemTime(10_000)
      await give(t, guests[35].connId, frames[35].frame)
      expect(forwarded(t)).toEqual([digest(frames[35].frame)])
      expect(t.measure.mock.calls).toEqual(Array(34).fill(['input_refused_late']))
      expect(t.toGuest.mock.calls).toEqual(guests.slice(0, 34).map(inputFailed))
      // Their last pieces, late, go nowhere, and their guests are told no second time.
      t.toGuest.mockClear()
      for (let n = 0; n < 34; n++) await t.guests.piece(guests[n].connId, frames[n].pieces[15])
      await t.guests.piece(guests[34].connId, frames[34].pieces[3])
      expect(forwarded(t)).toEqual([digest(frames[35].frame)])
      expect(t.toGuest).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('lets go what half-joined frames held when the tool connection is lost', async () => {
    const t = setup()
    const guests = many(35)
    for (const { connId, streamId } of guests.slice(0, 34)) await ready(t, connId, dana, 'r1', streamId)
    const frames = longest(guests)
    for (let n = 0; n < 34; n++) for (const piece of frames[n].pieces.slice(0, 15)) await t.guests.piece(guests[n].connId, piece)
    t.link().daemon.closed(CLOSED)
    t.measure.mockClear()
    // Their streams are gone: what is left of their frames goes nowhere as it comes, and holds nothing.
    await ready(t, guests[34].connId, eli, 'r1', guests[34].streamId)
    await give(t, guests[34].connId, frames[34].frame)
    for (let n = 0; n < 34; n++) await t.guests.piece(guests[n].connId, frames[n].pieces[15])
    expect(forwarded(t)).toEqual([digest(frames[34].frame)])
    expect(t.measure.mock.calls).toEqual([['write_stream_opened']])
  })

  // A revoke closes the guest's streams first (`closeGuest`): what it had half sent goes with them.
  it('a revoke between pieces drops the frame and sends only terminal_close', async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    const [first, second] = piecesOf(frameOf(TerminalBinaryKind.paste, S1, 100 * 1024))
    await t.guests.piece(A, first)
    await t.guests.piece(A, second)
    t.link().sent.length = 0
    await t.guests.closeGuest(A, 'removed')
    expect(t.link().sent).toEqual([['terminal_close', { streamId: S1 }]])
    expect(forwarded(t)).toEqual([])
    // Given write again, its next frame starts afresh.
    await ready(t, A, dana, 'r2', S2)
    const next = frameOf(TerminalBinaryKind.paste, S2, 100 * 1024)
    await give(t, A, next)
    expect(forwarded(t)).toEqual([digest(next)])
  })

  it('rebuilds an upload\'s start and cancel from typed fields alone', async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    t.link().sent.length = 0
    const extra = { requestId: 'g9:1', agentId: 'agent-2', path: '/etc/passwd' }
    const begin = (payload: Payload) => t.guests.frame(A, dana, 'terminal_chunked_upload_begin', { streamId: S1, ...payload, ...extra }, false)
    await begin({ uploadKind: 'file', totalBytes: 20 * 1024 * 1024, filename: 'n'.repeat(255) })
    await begin({ uploadKind: 'image', totalBytes: 1 })
    // A name the guest may leave out goes without it when it is not 1 to 255 characters: the core refuses a file with
    // no name, and says so.
    for (const filename of ['', 'n'.repeat(256), 5]) await begin({ uploadKind: 'file', totalBytes: 10, filename })
    // One missing what it needs, or out of its bounds, reaches nothing.
    const broken: Payload[] = [{ uploadKind: 'video', totalBytes: 10 }, { totalBytes: 10 }, { uploadKind: 'image', totalBytes: 0 },
      { uploadKind: 'file', totalBytes: 20 * 1024 * 1024 + 1, filename: 'a' }, { uploadKind: 'image', totalBytes: '10' },
      { uploadKind: 'image', totalBytes: 1.5 }, { uploadKind: 'image' }]
    for (const payload of broken) await begin(payload)
    await t.guests.frame(A, dana, 'terminal_chunked_upload_cancel', { streamId: S1, ...extra }, false)
    expect(t.link().sent).toEqual([
      ['terminal_chunked_upload_begin', { streamId: S1, uploadKind: 'file', totalBytes: 20 * 1024 * 1024, filename: 'n'.repeat(255) }],
      ['terminal_chunked_upload_begin', { streamId: S1, uploadKind: 'image', totalBytes: 1 }],
      ...[0, 1, 2].map(() => ['terminal_chunked_upload_begin', { streamId: S1, uploadKind: 'file', totalBytes: 10 }]),
      ['terminal_chunked_upload_cancel', { streamId: S1 }],
    ])
  })

  // #6217: `put: "app"` is the owner's own app's mark on its picture. A guest's upload goes up without it, whatever it says, so
  // the core counts it as a person's in the box (lib/terminalStreamManager.ts `onUnmarkedPut`), never as the owner's app's.
  it('a guest\'s upload is never the owner\'s app\'s put', async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    t.link().sent.length = 0
    await t.guests.frame(A, dana, 'terminal_chunked_upload_begin', { streamId: S1, uploadKind: 'image', totalBytes: 1, put: 'app' }, false)
    expect(t.link().sent).toEqual([['terminal_chunked_upload_begin', { streamId: S1, uploadKind: 'image', totalBytes: 1 }]])
  })

  it("hands an upload's answers to the guest whose stream it is", async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    await ready(t, B, eli, 'r1', S2)
    t.toGuest.mockClear()
    const answers: Array<[string, Payload]> = [
      ['terminal_chunked_upload_begin_result', { streamId: S1, accepted: true }],
      ['terminal_chunked_upload_progress', { streamId: S1, bytesWritten: 262144, totalBytes: 524288 }],
      ['terminal_paste_file_result', { streamId: S1, path: '/data/paste-drops/a1b2c3d4-notes.txt' }],
      ['terminal_paste_image_result', { streamId: S2 }],
    ]
    for (const [type, payload] of answers) t.link().daemon.frame(type, payload)
    expect(t.toGuest.mock.calls).toEqual(answers.map(([type, payload]) => [payload.streamId === S1 ? A : B, type, payload]))
  })

  it('hands each answer to the guest that asked, under its own request id', async () => {
    const t = setup()
    await t.guests.frame(A, dana, 'terminal_capabilities', { protocolVersion: 3, requestId: 7 }, false)
    await ready(t, A, dana, 'r1', S1)
    const daemon = t.link().daemon
    daemon.frame('terminal_capabilities_result', { requestId: 'g1:7', available: true })
    daemon.frame('terminal_free', { protocolVersion: 3, streamId: S1 })
    daemon.frame('terminal_error', { streamId: S1, code: 'TERMINAL_INPUT_INVALID', expectedSeq: 3 })
    const output = bytesOf(TerminalBinaryKind.output, S1)
    daemon.binary(output)
    // Nothing for a stream, a request or a frame nobody here has.
    daemon.frame('terminal_free', { streamId: S2 })
    daemon.frame('terminal_error', { requestId: 'g9:1', code: 'TERMINAL_OPEN_FAILED' })
    daemon.frame('agents_changed', {})
    daemon.binary(bytesOf(TerminalBinaryKind.output, S2))
    daemon.binary(new Uint8Array([9]))
    expect(t.toGuest.mock.calls).toEqual([
      [A, 'terminal_ready', { requestId: 'r1', protocolVersion: 3, streamId: S1, agentId: 'agent-1', readOnly: false }],
      [A, 'terminal_capabilities_result', { requestId: 7, available: true }],
      [A, 'terminal_free', { protocolVersion: 3, streamId: S1 }],
      [A, 'terminal_error', { streamId: S1, code: 'TERMINAL_INPUT_INVALID', expectedSeq: 3 }],
      [A, 'observer_binary', { bytes: Buffer.from(output).toString('base64') }],
    ])
    expect(t.link().sent.map(([type]) => type)).toEqual(['terminal_capabilities', 'terminal_open'])
  })

  it("never shows a guest the owner's machine id", async () => {
    const t = setup()
    const mac = { kind: 'desktop', name: 'MacBook Pro', machineId: 'a1b2c3d4e5f60718' }
    await t.guests.frame(A, dana, 'terminal_open', openFrame('w1'), false)
    t.link().daemon.frame('terminal_ready', { requestId: lastOpenId(t), streamId: S1, readOnly: true, heldBy: mac })
    await ready(t, A, dana, 'r1', S2, { takeover: true })
    t.link().daemon.frame('terminal_closed', { streamId: S2, code: 'TERMINAL_TAKEN_OVER', takenBy: mac })
    expect(t.toGuest.mock.calls).toEqual([
      [A, 'terminal_ready', { requestId: 'w1', streamId: S1, readOnly: true, heldBy: { kind: 'desktop', name: 'MacBook Pro' } }],
      [A, 'terminal_ready', expect.objectContaining({ requestId: 'r1', streamId: S2 })],
      [A, 'terminal_closed', { streamId: S2, code: 'TERMINAL_TAKEN_OVER', takenBy: { kind: 'desktop', name: 'MacBook Pro' } }],
    ])
    expect(t.control).toHaveBeenLastCalledWith({ connId: A, held: false, end: 'taken', by: 'MacBook Pro' })
  })

  it('keeps two guests apart on one connection', async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    await ready(t, B, eli, 'r1', S2)
    // B opens again (its tagged id g2:r2), and A names B's stream and replays that id.
    await t.guests.frame(B, eli, 'terminal_open', openFrame('r2'), false)
    t.link().sent.length = 0
    t.toGuest.mockClear()
    await t.guests.frame(A, dana, 'terminal_ack', { streamId: S2, lastSeq: 9 }, false)
    await t.guests.frame(A, dana, 'terminal_resize', { streamId: S2, cols: 1, rows: 1, requestId: 'g2:r2' }, false)
    await give(t, A, bytesOf(TerminalBinaryKind.input, S2))
    await give(t, A, bytesOf(TerminalBinaryKind.paste, S2))
    await t.guests.frame(A, dana, 'terminal_open', openFrame('g2:r2'), true)
    expect(t.link().sent).toEqual([['terminal_open', expect.objectContaining({ requestId: 'g1:g2:r2', viewId: A, client: { kind: 'guest', name: 'Dana' } })]])
    expect(t.link().bytes).toEqual([])

    // An answer about A's own stream goes to A by its stream, whatever request id A put on the frame.
    t.link().daemon.frame('terminal_error', { streamId: S1, requestId: 'g2:r2', code: 'VIEW_ONLY' })
    t.link().daemon.frame('terminal_ready', { requestId: 'g2:r2', streamId: S3, readOnly: true })
    t.link().daemon.frame('terminal_ready', { requestId: 'g1:g2:r2', streamId: S4, readOnly: false })
    expect(t.toGuest.mock.calls).toEqual([
      [A, 'terminal_error', { streamId: S2, code: 'TERMINAL_STREAM_NOT_FOUND' }],
      [A, 'terminal_error', { streamId: S2, code: 'TERMINAL_STREAM_NOT_FOUND' }],
      [A, 'terminal_error', { streamId: S1, requestId: 'g2:r2', code: 'VIEW_ONLY' }],
      [B, 'terminal_ready', { requestId: 'r2', streamId: S3, readOnly: true }],
      [A, 'terminal_ready', { requestId: 'g2:r2', streamId: S4, readOnly: false }],
    ])
    expect(t.guests.owns(A, S3)).toBe(false)
    expect(t.guests.owns(B, S3)).toBe(true)
    expect(t.guests.owns(A, S4)).toBe(true)
    expect(t.guests.owns(A, 7)).toBe(false)
  })

  it('tells when a guest takes control and how it lost it', async () => {
    const t = setup()
    const daemon = () => t.link().daemon
    // A watcher holds nothing, before or after it is taken over.
    await ready(t, E, eli, 'w1', S5, { readOnly: true })
    daemon().frame('terminal_closed', { streamId: S5, code: 'TERMINAL_TAKEN_OVER', takenBy: { kind: 'desktop', name: 'MacBook Pro' } })
    expect(t.control).not.toHaveBeenCalled()

    await ready(t, A, dana, 'r1', S1)
    await ready(t, B, eli, 'r1', S2)
    await ready(t, C, dana, 'r1', S3)
    await ready(t, D, eli, 'r1', S4)
    expect(t.control.mock.calls).toEqual([A, B, C, D].map(connId => [{ connId, held: true }]))
    t.control.mockClear()

    daemon().frame('terminal_closed', { streamId: S1, code: 'TERMINAL_TAKEN_OVER', takenBy: { kind: 'desktop', name: 'MacBook Pro' } })
    daemon().frame('terminal_closed', { streamId: S2, code: 'TERMINAL_TAKEN_OVER', reason: 'another client connected' })
    await t.guests.frame(C, dana, 'terminal_close', { streamId: S3 }, false)
    daemon().frame('terminal_closed', { streamId: S3, reason: 'client closed' })
    daemon().frame('terminal_closed', { streamId: S4, reason: 'terminal output exceeded safe buffer limit' })
    expect(t.control.mock.calls).toEqual([
      [{ connId: A, held: false, end: 'taken', by: 'MacBook Pro' }],
      [{ connId: B, held: false, end: 'taken' }],
      [{ connId: C, held: false, end: 'released' }],
      [{ connId: D, held: false, end: 'disconnected' }],
    ])
    expect(t.control.mock.calls[1][0]).not.toHaveProperty('by')
  })

  // A guest's Chat message goes only while it holds control (owner.ts `chatSend`, #5676).
  it('says whether a guest holds control now', async () => {
    const t = setup()
    expect(t.guests.holds(A)).toBe(false)
    await ready(t, A, dana, 'w1', S1, { readOnly: true })
    expect(t.guests.holds(A)).toBe(false)
    await ready(t, A, dana, 'r1', S2)
    expect(t.guests.holds(A)).toBe(true)
    expect(t.guests.holds(B)).toBe(false)
    // Released.
    await t.guests.frame(A, dana, 'terminal_close', { streamId: S2 }, false)
    expect(t.guests.holds(A)).toBe(false)
    // Taken by the owner.
    await ready(t, A, dana, 'r2', S3, { takeover: true })
    expect(t.guests.holds(A)).toBe(true)
    t.link().daemon.frame('terminal_closed', { streamId: S3, code: 'TERMINAL_TAKEN_OVER', takenBy: { kind: 'desktop', name: 'MacBook Pro' } })
    expect(t.guests.holds(A)).toBe(false)
  })

  it("keeps a guest's span through its own reopen", async () => {
    const t = setup()
    const daemon = () => t.link().daemon
    // B's open on its way is B's, not A's: A's stream taken with no taker named is taken.
    await ready(t, B, eli, 'w1', S5, { readOnly: true })
    await t.guests.frame(B, eli, 'terminal_open', openFrame('w2'), false)
    await t.guests.frame(A, dana, 'terminal_capabilities', { protocolVersion: 3, requestId: 'c1' }, false)
    await ready(t, A, dana, 'r1', S1)
    daemon().frame('terminal_closed', { streamId: S1, code: 'TERMINAL_TAKEN_OVER', reason: 'another client connected' })
    expect(t.control.mock.calls).toEqual([[{ connId: A, held: true }], [{ connId: A, held: false, end: 'taken' }]])
    t.control.mockClear()

    // A reopens (a resync): the daemon closes its old stream as its own view's, naming no taker, then answers.
    await ready(t, A, dana, 'r2', S1)
    await t.guests.frame(A, dana, 'terminal_open', openFrame('r3'), false)
    daemon().frame('terminal_closed', { streamId: S1, code: 'TERMINAL_TAKEN_OVER', reason: 'terminal reopened in another view' })
    daemon().frame('terminal_ready', { requestId: lastOpenId(t), streamId: S2, readOnly: false })
    expect(t.control.mock.calls).toEqual([[{ connId: A, held: true }]])

    // Reopened as a watcher, it let control go.
    await t.guests.frame(A, dana, 'terminal_open', openFrame('r4'), false)
    daemon().frame('terminal_closed', { streamId: S2, code: 'TERMINAL_TAKEN_OVER', reason: 'terminal reopened in another view' })
    daemon().frame('terminal_ready', { requestId: lastOpenId(t), streamId: S3, readOnly: true, heldBy: { kind: 'desktop', name: 'MacBook Pro' } })
    expect(t.control.mock.calls.slice(1)).toEqual([[{ connId: A, held: false, end: 'released' }]])

    // A reopen the daemon refuses lets it go too.
    await ready(t, A, dana, 'r5', S4, { takeover: true })
    daemon().frame('terminal_closed', { streamId: S3, code: 'TERMINAL_TAKEN_OVER', reason: 'terminal reopened in another view' })
    await t.guests.frame(A, dana, 'terminal_open', openFrame('r6'), false)
    daemon().frame('terminal_closed', { streamId: S4, code: 'TERMINAL_TAKEN_OVER', reason: 'terminal reopened in another view' })
    expect(t.control.mock.calls.slice(2)).toEqual([[{ connId: A, held: true }]])
    daemon().frame('terminal_error', { requestId: lastOpenId(t), code: 'CONTROL_LEASE_HELD' })
    expect(t.control.mock.calls.slice(3)).toEqual([[{ connId: A, held: false, end: 'released' }]])
    expect(t.toGuest).toHaveBeenLastCalledWith(A, 'terminal_error', { requestId: 'r6', code: 'CONTROL_LEASE_HELD' })
  })

  it("closes a guest's streams on the connection before telling it", async () => {
    const t = setup()
    await ready(t, A, dana, 'w1', S1, { readOnly: true })
    await ready(t, A, dana, 'r1', S2)
    await t.guests.frame(A, dana, 'terminal_open', openFrame('r2'), true)
    await ready(t, B, eli, 'w1', S3, { readOnly: true })
    await t.guests.frame(B, eli, 'terminal_capabilities', { protocolVersion: 3, requestId: 'c1' }, false)
    const link = t.link()
    link.sent.length = 0
    t.toGuest.mockClear()
    t.control.mockClear()
    t.measure.mockClear()

    await t.guests.closeGuest(A, 'removed')
    expect(link.sent).toEqual([['terminal_close', { streamId: S1 }], ['terminal_close', { streamId: S2 }]])
    // Its take on its way is answered too, once its streams are closed: it waits for nothing.
    expect(t.toGuest.mock.calls).toEqual([
      [A, 'terminal_closed', { streamId: S1, code: 'WRITE_REMOVED' }],
      [A, 'terminal_closed', { streamId: S2, code: 'WRITE_REMOVED' }],
      [A, 'terminal_error', { requestId: 'r2', code: 'WRITE_REMOVED' }],
    ])
    expect(Math.max(...link.send.mock.invocationCallOrder)).toBeLessThan(Math.min(...t.toGuest.mock.invocationCallOrder))
    expect(t.control.mock.calls).toEqual([[{ connId: A, held: false, end: 'removed' }]])
    expect(t.measure.mock.calls).toEqual([['revoke_closed_control']])
    expect(t.guests.owns(A, S2)).toBe(false)

    // The stream its take got is closed at once, and nobody is told of it.
    link.daemon.frame('terminal_ready', { requestId: 'g1:r2', streamId: S4, readOnly: false })
    expect(link.sent.at(-1)).toEqual(['terminal_close', { streamId: S4 }])
    link.daemon.frame('terminal_closed', { streamId: S2, code: 'WRITE_REMOVED' })
    expect(t.toGuest).toHaveBeenCalledTimes(3)
    expect(link.closed).toBe(0)

    // A guest that leaves is told nothing, and what it asked goes with it: the last one's leaving closes the connection.
    await t.guests.closeGuest(B, 'disconnected')
    expect(link.sent.at(-1)).toEqual(['terminal_close', { streamId: S3 }])
    expect(t.toGuest).toHaveBeenCalledTimes(3)
    expect(t.control).toHaveBeenCalledTimes(1)
    expect(link.closed).toBe(1)
    await t.guests.closeGuest(B, 'removed')
    expect(link.sent.at(-1)).toEqual(['terminal_close', { streamId: S3 }])

    // Expired ends as removed does; the owner going offline tells the guest nothing and is no revoke.
    await ready(t, C, dana, 'r1', S1)
    await ready(t, D, eli, 'r1', S2)
    await t.guests.frame(C, dana, 'terminal_open', openFrame('r2'), false)
    await t.guests.frame(D, eli, 'terminal_open', openFrame('r2'), false)
    t.control.mockClear()
    t.measure.mockClear()
    t.toGuest.mockClear()
    await t.guests.closeGuest(C, 'expired')
    await t.guests.closeGuest(D, 'owner offline')
    expect(t.toGuest.mock.calls).toEqual([
      [C, 'terminal_closed', { streamId: S1, code: 'WRITE_REMOVED' }],
      [C, 'terminal_error', { requestId: 'r2', code: 'WRITE_REMOVED' }],
    ])
    expect(t.control.mock.calls).toEqual([
      [{ connId: C, held: false, end: 'expired' }],
      [{ connId: D, held: false, end: 'owner offline' }],
    ])
    expect(t.measure.mock.calls).toEqual([['revoke_closed_control']])
  })

  it('tells every stream when the tool connection is lost', async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    await ready(t, B, eli, 'w1', S2, { readOnly: true })
    await t.guests.frame(B, eli, 'terminal_open', openFrame('r2'), true)
    // C's own reopen is on its way: its span waits for an answer that the lost connection never gives.
    await ready(t, C, dana, 'r1', S3)
    await t.guests.frame(C, dana, 'terminal_open', openFrame('r2'), false)
    t.link().daemon.frame('terminal_closed', { streamId: S3, code: 'TERMINAL_TAKEN_OVER', reason: 'terminal reopened in another view' })
    t.toGuest.mockClear()
    t.control.mockClear()
    t.measure.mockClear()

    t.link().daemon.closed(CLOSED)
    expect(t.measure.mock.calls).toEqual([['tool_link_lost']])
    expect(t.toGuest.mock.calls).toEqual([
      [A, 'terminal_closed', { streamId: S1, reason: CLOSED }],
      [B, 'terminal_closed', { streamId: S2, reason: CLOSED }],
      [B, 'terminal_error', { requestId: 'r2', code: 'TERMINAL_OPEN_FAILED' }],
      [C, 'terminal_error', { requestId: 'r2', code: 'TERMINAL_OPEN_FAILED' }],
    ])
    expect(t.control.mock.calls).toEqual([
      [{ connId: A, held: false, end: 'disconnected' }],
      [{ connId: C, held: false, end: 'disconnected' }],
    ])
    expect(t.guests.owns(A, S1)).toBe(false)
    expect(t.link().closed).toBe(0)

    // The next guest frame opens a new connection.
    await t.guests.frame(A, dana, 'terminal_open', openFrame('r3'), false)
    expect(t.connect).toHaveBeenCalledTimes(2)
    expect(t.links[1].sent).toEqual([['terminal_open', expect.objectContaining({ viewId: A })]])
  })

  // The core never compresses on a connection of this computer's, Share's own included: a write guest's output crossed
  // the relay whole, 7.57 MB for a pane's `yes | head -c 5000000` where the read path sent 63 KB.
  it('deflates output and keyframes over 1 KiB for a guest that asked for zlib, as the core does', async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    await t.guests.frame(B, eli, 'terminal_open', openFrame('r1', { compression: ['none'] }), false)
    t.link().daemon.frame('terminal_ready', { requestId: lastOpenId(t), streamId: S2, readOnly: true })
    t.toGuest.mockClear()
    const text = Buffer.from('y\r\n'.repeat(2_000)), noise = randomBytes(4_096)
    const frames: TerminalBinaryClear[] = [
      { kind: TerminalBinaryKind.output, streamId: S1, seq: 1, bytes: text, compressed: false },
      { kind: TerminalBinaryKind.keyframe, streamId: S1, seq: 2, bytes: text, compressed: false, cols: 80, rows: 24 },
      // At 1 KiB, larger deflated, deflated already, or no output: as it came.
      { kind: TerminalBinaryKind.output, streamId: S1, seq: 3, bytes: Buffer.alloc(1_024, 'y'), compressed: false },
      { kind: TerminalBinaryKind.output, streamId: S1, seq: 4, bytes: noise, compressed: false },
      { kind: TerminalBinaryKind.output, streamId: S1, seq: 5, bytes: deflateSync(text), compressed: true },
      { kind: TerminalBinaryKind.sync, streamId: S1, seq: 6, bytes: Buffer.alloc(0), compressed: false },
      // A guest that asked for none.
      { kind: TerminalBinaryKind.output, streamId: S2, seq: 1, bytes: text, compressed: false },
    ]
    for (const frame of frames) t.link().daemon.binary(encodeTerminalLocal(frame)!)
    const shown = t.toGuest.mock.calls.map(([connId, type, payload]) => {
      const frame = decodeTerminalLocal(Buffer.from(payload.bytes as string, 'base64'))!
      return [connId, type, { ...frame, bytes: Buffer.from(frame.bytes) }]
    })
    const deflated = { compressed: true, bytes: deflateSync(text, { level: 1 }) }
    expect(shown).toEqual([
      [A, 'observer_binary', { ...frames[0], ...deflated }],
      [A, 'observer_binary', { ...frames[1], ...deflated }],
      ...frames.slice(2, 6).map(frame => [A, 'observer_binary', frame]),
      [B, 'observer_binary', frames[6]],
    ])
  })

  it('measures write streams opened and takeovers by a guest', async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1, { takeover: true })
    await ready(t, B, eli, 'w1', S2, { readOnly: true })
    expect(t.measure.mock.calls).toEqual([['guest_takeover'], ['write_stream_opened'], ['write_stream_opened']])
  })

  it('closes its connection when Share stops', async () => {
    const t = setup()
    await ready(t, A, dana, 'r1', S1)
    await t.guests.stop()
    expect(t.link().closed).toBe(1)
    expect(t.guests.owns(A, S1)).toBe(false)

    // Stopped while the connection opens: it is closed once open, with nothing sent on it.
    const u = setup()
    const open = holdConnect(u)
    const asking = u.guests.frame(A, dana, 'terminal_open', openFrame('r1'), true)
    const stopping = u.guests.stop()
    open()
    await Promise.all([asking, stopping])
    expect(u.link().sent).toEqual([])
    expect(u.link().closed).toBe(1)
    expect(u.measure).not.toHaveBeenCalled()

    // Or a connection that never opens.
    const v = setup()
    v.connect.mockRejectedValueOnce(new Error('unreachable'))
    const failing = v.guests.frame(A, dana, 'terminal_open', openFrame('r1'), false)
    await v.guests.stop()
    await failing
    expect(v.toGuest).not.toHaveBeenCalled()

    await setup().guests.stop()
  })
})
