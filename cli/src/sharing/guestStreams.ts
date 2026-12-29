/**
 * Write guests' terminal streams (#5035): each write guest drives the owner's pane as one more of the owner's apps does,
 * over Share's one tool connection to this daemon (toolLink.ts), so the core's lease, `heldBy`, `takenBy` and
 * `terminal_free` apply to a guest unchanged and the core grows nothing for Share.
 *
 * Every guest rides the same connection, and the core tells streams apart by connection alone. So this is where guests
 * are kept apart: an open is rebuilt from what a guest may say, under its own view (`viewId`, the observer's connId) and
 * a request id tagged per guest; a frame or keystroke reaches the core only for a stream that guest opened here; and
 * each answer goes back by the stream it names, or, for an open's or a capability's answer, by its tagged request id.
 */
import { deflateSync } from 'node:zlib'
import { AgentClientError } from '../agentClient/daemon.js'
import type { ControlEnd } from './controlHistory.js'
import { INPUT_FRAME_MAX_BYTES, inputKind, inputPiece } from './input.js'
import type { ShareToolLink, ToolLinkHandlers } from './toolLink.js'
import { decodeTerminalLocal, encodeTerminalLocal, TERMINAL_LOCAL_HEADER_BYTES, TERMINAL_LOCAL_PASTE_FILE_MAX_PAYLOAD_BYTES,
  TerminalBinaryKind, type TerminalBinaryClear } from '../lib/terminalBinary.js'
import { clientDescriptorFrom, UPLOAD_CHUNK_BYTES } from '../lib/terminalStreamManager.js'

type Payload = Record<string, unknown>
type Link = Pick<ShareToolLink, 'send' | 'sendBinary' | 'close'>

/** Fixed words, each a log line of Share's own process: the tool connection's failure by its code, never its words. */
export type ShareMeasure = 'write_stream_opened' | 'guest_takeover' | 'input_refused_read'
  | 'input_refused_outer' | 'input_refused_agent' | 'input_refused_piece' | 'input_refused_busy' | 'input_refused_late'
  | 'input_refused_frame' | 'revoke_closed_control'
  | 'write_granted_told' | `tool_link_failed ${string}` | 'tool_link_lost'
  // A page of a shared agent's Chat served, a guest's message in it sent, or a Chat request refused (owner.ts `chatRead`,
  // `chatSend`); a chat line's watch the daemon refused, by its code alone (chatLinks.ts `refused`).
  | 'share_chat_read' | 'share_chat_send' | 'share_chat_refused' | `chat_watch_refused ${string}`
export type GuestControl = { connId: string; held: true } | { connId: string; held: false; end: ControlEnd; by?: string }
export interface GuestStreamsDeps {
  connect(handlers: ToolLinkHandlers): Promise<Link>
  toGuest(connId: string, type: string, payload: Payload): void
  control(event: GuestControl): void
  measure(name: ShareMeasure): void
}

/** A size, a protocol version, a count of lines or attempts: a terminal's size is 16 bits (`struct winsize`). */
const SMALL_MAX = 0xffff
/** A guest's request id goes back to it as it sent it, and tags its request on the connection. */
const REQUEST_ID_MAX = 128
/** The encodings the core knows (terminalStreamManager.ts `capabilities`). */
const ENCODINGS = ['zlib', 'none']
/** The output the core deflates for a client that asked: larger than this (terminalStreamManager.ts `encoded`). */
const DEFLATE_ABOVE = 1024
/** The client name the core takes (terminalStreamManager.ts `CLIENT_NAME_MAX`). */
const NAME_MAX = 64
/** A guest whose name is nothing once cleaned, as the owner names an observer with none (owner.ts `receive`). */
const UNNAMED = { kind: 'guest', name: 'Harness user' }
/** What guests' half-joined frames may hold together, at most (`piece`): one frame a guest, each at most 512 KiB, and up
 *  to 100 observers would be 50 MiB. Counted as pieces come, never at a frame's most: reserved at its most, the first
 *  byte of a stalled frame on 32 connections held all of it (#5035 review). A piece past it refuses its frame. */
const JOINING_MAX_BYTES = 16 * 1024 * 1024
/** A frame still half-joined this long after its first piece has stalled, and is let go (`expire`). A guest's relay sends
 *  a frame's 16 pieces, at most, in a quarter of a second (60 a second, relay.ts), nothing between them; about 930 KB
 *  sealed, so this leaves the longest paste a guest's uplink of 0.75 Mbit/s, and stalled frames hold the budget against
 *  the others for no longer. */
const JOINING_DEADLINE_MS = 10_000
/** An upload's file name, at most: what a file system names a file with. */
const FILENAME_MAX = 255

/** A whole number from `min` to `max`, else undefined. */
const whole = (value: unknown, min: number, max: number): number | undefined =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max ? value as number : undefined
/** `fields` when each is there, else null. */
const needs = (fields: Payload): Payload | null => Object.values(fields).includes(undefined) ? null : fields
/** A field the guest may leave out: kept only when it is what the core takes. */
const optional = (key: string, value: unknown): Payload => value === undefined ? {} : { [key]: value }
const flag = (key: string, value: unknown): Payload => optional(key, typeof value === 'boolean' ? value : undefined)

/** What the core says, as a guest is shown it: who holds or took a pane by kind and name alone, never by the owner's
 *  machine id, which the core gives the owner's own apps (terminalStreamManager.ts `TerminalClientDescriptor`). */
function shownToGuest(payload: Payload): Payload {
  const shown = { ...payload }
  for (const key of ['heldBy', 'takenBy']) {
    const who = payload[key] as { kind?: unknown; name?: unknown } | undefined
    if (who) shown[key] = { kind: who.kind, name: who.name }
  }
  return shown
}

/**
 * A frame of output as the core encodes it for a client elsewhere that asked for zlib (terminalStreamManager.ts
 * `encoded`): output and keyframes over 1 KiB, deflated at level 1 when that makes them smaller. The core never deflates
 * on a connection of this computer's, Share's tool connection included, so a write guest's output crossed the relay
 * whole: a busy pane (`yes | head -c 5000000`) sent the guest 7.57 MB where the read path sent 63 KB, and source text
 * 2.12 MB where it sent 0.88 MB (#5035 review, measured through the real daemon, relay and backend).
 */
function deflated(frame: TerminalBinaryClear, bytes: Uint8Array): Uint8Array {
  if ((frame.kind !== TerminalBinaryKind.output && frame.kind !== TerminalBinaryKind.keyframe) || frame.compressed
    || frame.bytes.length <= DEFLATE_ABOVE) return bytes
  const smaller = deflateSync(frame.bytes, { level: 1 })
  return smaller.length < frame.bytes.length ? encodeTerminalLocal({ ...frame, compressed: true, bytes: smaller })! : bytes
}

/** What a guest may send about a stream it opened here, each rebuilt from the typed, bounded fields the core reads (the
 *  core logs some of them, a resync's `attempt`), or null when one it needs is missing or out of bounds. Anything else
 *  of a guest's never reaches the core. */
const ON_STREAM = new Map<string, (payload: Payload) => Payload | null>([
  ['terminal_alive', (p) => flag('reportMissing', p.reportMissing)],
  ['terminal_ack', (p) => needs({ lastSeq: whole(p.lastSeq, -1, Number.MAX_SAFE_INTEGER) })],
  ['terminal_resync', (p) => ({ ...optional('attempt', whole(p.attempt, 0, SMALL_MAX)), ...flag('reportMissing', p.reportMissing) })],
  ['terminal_close', () => ({})],
  ['terminal_resize', (p) => needs({ resizeSeq: whole(p.resizeSeq, 0, Number.MAX_SAFE_INTEGER),
    cols: whole(p.cols, 1, SMALL_MAX), rows: whole(p.rows, 1, SMALL_MAX) })],
  ['terminal_scroll', (p) => needs({ direction: p.direction === 'up' || p.direction === 'down' ? p.direction : undefined,
    lines: whole(p.lines, 1, SMALL_MAX) })],
  // An image paste, a file or image drop: the owner's own chunked upload (#5035), no larger than the core's largest, a
  // file's 20 MiB.
  ['terminal_chunked_upload_begin', (p) => needs({
    uploadKind: p.uploadKind === 'image' || p.uploadKind === 'file' ? p.uploadKind : undefined,
    totalBytes: whole(p.totalBytes, 1, TERMINAL_LOCAL_PASTE_FILE_MAX_PAYLOAD_BYTES),
    ...optional('filename', typeof p.filename === 'string' && p.filename.length >= 1 && p.filename.length <= FILENAME_MAX
      ? p.filename : undefined),
  })],
  ['terminal_chunked_upload_cancel', () => ({})],
])

/** A guest with a frame on the connection. `reopening`: its controlling stream was closed by its own open, which is
 *  still on its way, so whether it still holds control waits for that open's answer. */
interface Guest { tag: string; held: boolean; reopening: boolean }
/** `zlib`: the guest asked for its output deflated (`output`). */
interface Request { connId: string; requestId: unknown; open: boolean; zlib: boolean }
interface Stream { connId: string; controls: boolean; zlib: boolean }
/** A guest's binary frame, joined from its pieces as they come: `next` is the piece it waits for, `holds` what its parts
 *  hold, `at` when its first piece came. `parts` is null for a frame refused or cut off, whose pieces are let go as they
 *  come, so its guest's next frame is read from its start. */
interface Joining { parts: Buffer[] | null; holds: number; next: number; pieces: number; at: number }

export class GuestStreams {
  private readonly guests = new Map<string, Guest>()
  /** By tagged request id, until the core answers. */
  private readonly requests = new Map<string, Request>()
  private readonly streams = new Map<string, Stream>()
  /** By guest: the frame being joined, in the order they began. */
  private readonly joining = new Map<string, Joining>()
  /** What `joining` holds. */
  private held = 0
  private live: Link | null = null
  private connecting: Promise<Link> | null = null
  private tags = 0

  constructor(private readonly deps: GuestStreamsDeps) {}

  owns(connId: string, streamId: unknown): boolean {
    return typeof streamId === 'string' && this.streams.get(streamId)?.connId === connId
  }

  /** Whether the guest holds control of its pane now: a stream it opened here controls. Its Chat message goes only
   *  then, as its keys reach the pane only then (owner.ts `chatSend`, #5676). */
  holds(connId: string): boolean {
    return [...this.streams.values()].some((stream) => stream.connId === connId && stream.controls)
  }

  async frame(connId: string, guest: { agentId: string; name: string }, type: string, payload: Payload,
    takeover: boolean): Promise<void> {
    if (type === 'terminal_open' || type === 'terminal_capabilities') return this.ask(connId, guest, type, payload, takeover)
    const rebuild = ON_STREAM.get(type)
    if (!rebuild) return
    if (!this.owns(connId, payload.streamId)) {
      this.deps.toGuest(connId, 'terminal_error', { streamId: payload.streamId, code: 'TERMINAL_STREAM_NOT_FOUND' })
      return
    }
    const streamId = payload.streamId as string, typed = rebuild(payload)
    // A broken or forged guest's frame reaches nothing, as a keystroke that does not decode (`binary`).
    if (!typed) return
    // The guest let control go: released, whatever the core answers about the stream after.
    if (type === 'terminal_close') {
      this.streams.get(streamId)!.controls = false
      this.settle(connId, 'released')
    }
    // A stream of its own is open, so the connection is.
    this.live!.send(type, { streamId, ...typed })
  }

  /**
   * A piece of a guest's binary frame (input.ts `inputPiece`). The guest's relay cuts every frame into pieces to cross
   * the guest path (relay.ts) and sends them in order, nothing between them; here one frame a guest is joined at a time
   * into the frame it cut, and goes on whole (`forward`). A piece out of turn, or not a piece, drops the guest's frame:
   * only a broken or forged guest sends one. A frame dropped or refused is told to its guest (`refuse`).
   */
  async piece(connId: string, payload: Payload): Promise<void> {
    this.expire()
    const piece = inputPiece(payload), frame = this.joining.get(connId)
    if (!piece || piece.piece !== (frame?.next ?? 0) || (frame && piece.pieces !== frame.pieces)) {
      // A frame refused or let go holds no parts: its guest was told, or its stream is gone.
      if (frame?.parts) this.refuse(connId, frame.parts[0])
      this.drop(connId)
      this.deps.measure('input_refused_piece')
      return
    }
    // A keystroke, as almost every frame is, holds nothing.
    if (piece.pieces === 1) { this.forward(connId, piece.bytes); return }
    let joining = frame
    if (!joining) this.joining.set(connId, joining = { parts: [], holds: 0, next: 0, pieces: piece.pieces, at: Date.now() })
    joining.next++
    if (joining.parts) {
      joining.parts.push(piece.bytes)
      joining.holds += piece.bytes.length
      this.held += piece.bytes.length
      if (this.held > JOINING_MAX_BYTES) {
        this.deps.measure('input_refused_busy')
        this.refuse(connId, joining.parts[0])
        this.letGo(joining)
      }
    }
    if (joining.next < joining.pieces) return
    const { parts } = joining
    this.drop(connId)
    if (parts) this.forward(connId, Buffer.concat(parts))
  }

  /** The guest's streams are closed on the connection before it is told, so no keystroke of its lands after; a frame it
   *  had half sent goes with them. */
  async closeGuest(connId: string, end: ControlEnd): Promise<void> {
    this.drop(connId)
    const guest = this.guests.get(connId)
    if (!guest) return
    this.guests.delete(connId)
    const opening: unknown[] = []
    for (const [tagged, request] of this.requests) {
      if (request.connId !== connId) continue
      this.requests.delete(tagged)
      if (request.open) opening.push(request.requestId)
    }
    const own = [...this.streams].filter(([, stream]) => stream.connId === connId).map(([streamId]) => streamId)
    for (const streamId of own) {
      this.streams.delete(streamId)
      this.live!.send('terminal_close', { streamId })
    }
    const revoked = end === 'removed' || end === 'expired'
    if (revoked) {
      for (const streamId of own) this.deps.toGuest(connId, 'terminal_closed', { streamId, code: 'WRITE_REMOVED' })
      // An open on its way gets no answer from the core now (`answered`): the guest is told, so it waits for nothing.
      for (const requestId of opening) this.deps.toGuest(connId, 'terminal_error', { requestId, code: 'WRITE_REMOVED' })
    }
    if (guest.held) {
      this.deps.control({ connId, held: false, end })
      if (revoked) this.deps.measure('revoke_closed_control')
    }
    this.idle()
  }

  async stop(): Promise<void> {
    this.guests.clear()
    this.requests.clear()
    this.streams.clear()
    // A connection still opening is closed once open (`idle`), by whichever of this and its waiting frames comes first.
    await Promise.allSettled([this.connecting])
    this.idle()
  }

  private async ask(connId: string, guest: { agentId: string; name: string }, type: string, payload: Payload,
    takeover: boolean): Promise<void> {
    const { requestId } = payload, open = type === 'terminal_open'
    const asked = needs({ protocolVersion: whole(payload.protocolVersion, 0, SMALL_MAX),
      ...(open ? { cols: whole(payload.cols, 1, SMALL_MAX), rows: whole(payload.rows, 1, SMALL_MAX) } : {}) })
    // A request the core could not take reaches nothing, as a frame on a stream (`frame`).
    if (!asked || !((typeof requestId === 'string' && requestId.length <= REQUEST_ID_MAX) || Number.isFinite(requestId))) return
    const listed = Array.isArray(payload.compression) ? payload.compression as unknown[] : []
    const compression = ENCODINGS.filter((encoding) => listed.includes(encoding))
    const tagged = `${this.guestOf(connId).tag}:${String(requestId)}`
    const request: Request = { connId, requestId, open, zlib: compression.includes('zlib') }
    this.requests.set(tagged, request)
    const link = await this.link().catch(() => null)
    // Cut off while the connection opened (closeGuest, stop), or asked again under the same id: nothing goes.
    if (this.requests.get(tagged) !== request) { this.idle(); return }
    if (!link) { this.fail(tagged, request); return }
    if (!open) { link.send(type, { ...asked, requestId: tagged }); return }
    // Nothing else of the guest's open goes: not its agent, nor `watch`, nor a view or a client of its choosing.
    link.send(type, {
      ...asked, compression,
      requestId: tagged, agentId: guest.agentId, takeover, viewId: connId,
      // Cleaned as the core cleans it: a name the core refuses would have it name the owner's own computer as the taker.
      client: clientDescriptorFrom({ kind: 'guest', name: guest.name.slice(0, NAME_MAX) }) ?? UNNAMED,
    })
    if (takeover) this.deps.measure('guest_takeover')
  }

  /** A whole frame of a guest's: keystrokes, a paste or an upload's chunk, on a stream the guest opened here. Anything
   *  else, a read-path stream's or another guest's included, reaches nothing, measured, and its guest is told when the
   *  stream is its own (`refuse`), as for a frame dropped while it was joined. */
  private forward(connId: string, bytes: Buffer): void {
    // No frame is over the backend's 512 KiB, which a guest's relay refuses (relay.ts): its sixteen pieces could carry
    // 1 KiB more.
    const frame = bytes.length > INPUT_FRAME_MAX_BYTES ? null : decodeTerminalLocal(bytes)
    // A chunk larger than the core's own (UPLOAD_CHUNK_BYTES) would only fail the upload there.
    const chunk = frame?.kind === TerminalBinaryKind.imagePaste || frame?.kind === TerminalBinaryKind.pasteFile
    if (!frame || !inputKind(frame.kind) || !this.owns(connId, frame.streamId)
      || (chunk && frame.bytes.length > UPLOAD_CHUNK_BYTES)) {
      this.deps.measure('input_refused_frame')
      this.refuse(connId, bytes)
      return
    }
    // decodeTerminalLocal checked the whole frame, to its exact length: the bytes go on as they came.
    this.live!.sendBinary(bytes)
  }

  /** The guest is told that its frame went nowhere, on the frame's stream, as its relay tells of a frame it cannot queue
   *  (relay.ts `post`): its window fails an upload at once rather than at its stall. A frame's stream is in its first
   *  piece, or the whole frame, after its header (terminalBinary.ts), formatted as the core formats it; one too short
   *  names no stream, and a stream not the guest's own is told of to nobody. */
  private refuse(connId: string, first: Buffer): void {
    const hex = first.toString('hex', TERMINAL_LOCAL_HEADER_BYTES, TERMINAL_LOCAL_HEADER_BYTES + 16)
    const streamId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    if (this.owns(connId, streamId)) this.deps.toGuest(connId, 'terminal_error', { streamId, code: 'TERMINAL_INPUT_FAILED' })
  }

  /** The guest's half-joined frame goes, and what it held with it. */
  private drop(connId: string): void {
    const frame = this.joining.get(connId)
    if (!frame) return
    this.joining.delete(connId)
    this.letGo(frame)
  }

  /** What `frame` holds goes; the rest of its pieces are let go as they come. */
  private letGo(frame: Joining): void {
    this.held -= frame.holds
    frame.parts = null
    frame.holds = 0
  }

  /** Frames half-joined past the deadline go, each guest told, the oldest first: the first still in time ends the look.
   *  Looked at as each piece comes, so no timer runs. A piece of such a frame that still comes is out of turn. */
  private expire(): void {
    const now = Date.now()
    for (const [connId, frame] of this.joining) {
      if (now - frame.at < JOINING_DEADLINE_MS) return
      // A frame refused or cut off holds nothing, and its guest was told, or its stream is gone.
      if (frame.parts) {
        this.deps.measure('input_refused_late')
        this.refuse(connId, frame.parts[0])
      }
      this.drop(connId)
    }
  }

  private guestOf(connId: string): Guest {
    let guest = this.guests.get(connId)
    if (!guest) this.guests.set(connId, guest = { tag: `g${++this.tags}`, held: false, reopening: false })
    return guest
  }

  /** One connection for every guest, opened by the first frame that needs it; frames that come meanwhile wait for it. */
  private link(): Promise<Link> {
    if (this.live) return Promise.resolve(this.live)
    this.connecting ??= this.deps.connect({
      frame: (type, payload) => this.heard(type, payload),
      binary: (bytes) => this.output(bytes),
      closed: (reason) => this.lost(reason),
    }).then((link) => { this.live = link; return link }, (error: unknown) => {
      // Its words name the data folder: only the code is said, once for every frame that waited on it.
      this.deps.measure(`tool_link_failed ${error instanceof AgentClientError ? error.code : 'UNKNOWN'}`)
      throw error
    }).finally(() => { this.connecting = null })
    return this.connecting
  }

  /** Nothing open and nothing asked: the connection goes, and the next frame opens another. */
  private idle(): void {
    if (this.streams.size > 0 || this.requests.size > 0 || !this.live) return
    this.live.close()
    this.live = null
  }

  private heard(type: string, payload: Payload): void {
    // A ready names a stream nobody here knows yet, and an open's or a capability's answer names none: those go by the
    // request. The rest go by their stream alone, never by a request id on them, which a guest may have put there.
    if (type === 'terminal_ready' || typeof payload.streamId !== 'string') { this.answered(type, payload); return }
    const stream = this.streams.get(payload.streamId)
    if (!stream) return
    if (type === 'terminal_closed') this.streamClosed(payload.streamId, stream, payload)
    this.deps.toGuest(stream.connId, type, shownToGuest(payload))
    this.idle()
  }

  private answered(type: string, payload: Payload): void {
    const tagged = String(payload.requestId)
    const request = this.requests.get(tagged)
    if (!request) {
      // A stream opened for a guest cut off while its open was on its way: a revoked guest holds nothing, so it goes.
      if (type === 'terminal_ready') this.live!.send('terminal_close', { streamId: payload.streamId })
      return
    }
    this.requests.delete(tagged)
    if (type === 'terminal_ready') {
      this.streams.set(String(payload.streamId), { connId: request.connId, controls: payload.readOnly !== true, zlib: request.zlib })
      this.deps.measure('write_stream_opened')
    }
    this.deps.toGuest(request.connId, type, { ...shownToGuest(payload), requestId: request.requestId })
    if (request.open) {
      // Whatever came of the open, a span waiting on it is decided: held on if it controls, released if not.
      this.guests.get(request.connId)!.reopening = false
      this.settle(request.connId, 'released')
    }
    this.idle()
  }

  private streamClosed(streamId: string, stream: Stream, payload: Payload): void {
    this.streams.delete(streamId)
    if (!stream.controls) return
    const takenOver = payload.code === 'TERMINAL_TAKEN_OVER'
    const by = (payload.takenBy as { name?: string } | undefined)?.name
    // The core names no taker when the guest's own open replaced the stream (a resync, a reconnect): that open's answer
    // says whether it still holds control.
    if (takenOver && by === undefined && this.pendingOpen(stream.connId)) this.guests.get(stream.connId)!.reopening = true
    this.settle(stream.connId, takenOver ? 'taken' : 'disconnected', by)
  }

  /** The tool connection is gone (the core restarted): every stream is told, as the core would have, and the next
   *  frame opens a new connection. */
  private lost(reason: string): void {
    this.deps.measure('tool_link_lost')
    this.live = null
    for (const [streamId, stream] of this.streams) this.deps.toGuest(stream.connId, 'terminal_closed', { streamId, reason })
    for (const [tagged, request] of this.requests) this.fail(tagged, request)
    for (const [connId, guest] of this.guests) if (guest.held) this.deps.control({ connId, held: false, end: 'disconnected' })
    this.streams.clear()
    this.guests.clear()
    // A half-joined frame has no stream left to go to. What it held goes now, and the rest of its pieces, still on their
    // way, are let go as they come: they are no guest's fault.
    for (const frame of this.joining.values()) this.letGo(frame)
  }

  private output(bytes: Uint8Array): void {
    const frame = decodeTerminalLocal(bytes)
    const stream = this.streams.get(frame?.streamId ?? '')
    if (!stream) return
    const shown = stream.zlib ? deflated(frame!, bytes) : bytes
    this.deps.toGuest(stream.connId, 'observer_binary', {
      bytes: Buffer.from(shown.buffer, shown.byteOffset, shown.byteLength).toString('base64'),
    })
  }

  private fail(tagged: string, request: Request): void {
    this.requests.delete(tagged)
    this.deps.toGuest(request.connId, 'terminal_error', { requestId: request.requestId, code: 'TERMINAL_OPEN_FAILED' })
  }

  private pendingOpen(connId: string): boolean {
    return [...this.requests.values()].some((request) => request.connId === connId && request.open)
  }

  /** A span begins with a guest's first controlling stream and ends, with how, when it has none left, unless its own
   *  reopen is still on its way. */
  private settle(connId: string, end: ControlEnd, by?: string): void {
    const guest = this.guests.get(connId)!
    const controls = this.holds(connId)
    if (controls === guest.held || (!controls && guest.reopening)) return
    guest.held = controls
    this.deps.control(controls ? { connId, held: true } : { connId, held: false, end, ...(by === undefined ? {} : { by }) })
  }
}
