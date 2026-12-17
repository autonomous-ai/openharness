/**
 * A share window for one of the account's own remote apps (#5592). The phone has no daemon, so it watches and types
 * into a harness another account shared with this one through one of the account's own computers, as the Desktop's
 * native app does through its local socket (localWsServer.ts `shareId`): the connection is bound to this computer's
 * Share relay (relay.ts `acquire`), which holds the observer socket to the owner and keeps the grant.
 *
 * It runs in the gateway's process, which reads a remote app's frames before the core does. From a connection's first
 * open, none of its frames or bytes reach anything but its window: the core never hears a connection that carries
 * another account's terminal, and grows nothing for it.
 */
import type { WindowRelay, WindowRelaySession, WindowRelaySink } from '../core/api.js'
import { E2E_VERSION } from '../lib/e2ee/core.js'
import { knownCode } from '../lib/knownLine.js'
import { RelayConnectError } from '../lib/relayFrames.js'
import { decodeTerminalLocal, TERMINAL_BINARY_HEADER_BYTES, TERMINAL_LOCAL_HEADER_BYTES,
  TERMINAL_LOCAL_PASTE_FILE_MAX_PAYLOAD_BYTES, TerminalBinaryKind, type TerminalBinaryClear } from '../lib/terminalBinary.js'
import { SHARE_CODES } from './relay.js'

/** The app asks for a window: `{requestId, machineId, shareId}`. Sealed by every client (`SHARE_REQUEST_TYPES`). */
export const SHARED_WINDOW_OPEN = 'shared_window_open'
/** The open's answer: `{requestId, readOnly}`, or `{requestId, error}` with a `RemoteWindowCode`. */
const SHARED_WINDOW_OPEN_RESULT = 'shared_window_open_result'
/** An open window ended: `{code}`. The connection may ask again. */
const SHARED_WINDOW_CLOSED = 'shared_window_closed'
/** The windows one computer carries for remote apps, opening or open. Each holds a socket to the backend and one of the
 *  owner's observer places (100 a harness, owner.ts); past it the phone tries its next computer. */
const REMOTE_WINDOWS_MAX = 16
/** The longest id the app may name: a request id as Share takes one (guestStreams.ts); a machine's and a share's are
 *  UUIDs. */
const ID_MAX = 128
/** What a window hears: its terminal's frames and Share's own, all a real owner (owner.ts, guestStreams.ts) and the
 *  relay (relay.ts) send. The owner's frames pass the relay as they are, and what goes on leaves by this computer's own
 *  backend link, whose socket acts on some types by name (adapterWs.ts: `turn_started`, `devlog_append`,
 *  `agent_browser_*`, `p2p_*`); the phone reads others as the relay's (`e2e_denied`, `node_status`) or this computer's
 *  (`shared_window_*`). So any other type goes nowhere. */
const heard = (type: unknown): type is string =>
  typeof type === 'string' && (type.startsWith('terminal_') || type.startsWith('observer_'))
/** The link's per-minute budgets a window's frames are counted in, as adapterWs.ts picks them: output and keyframes,
 *  each one budget for its JSON frames and its bytes alike; syncs, bytes only (the link relays no JSON one); an upload's
 *  progress; and every other JSON frame, each type a budget of its own there, counted here together. */
type Paced = 'json' | 'output' | 'keyframe' | 'sync' | 'progress'
/** The bytes a terminal sends down (terminalStreamManager.ts), each kind in its budget. The link reads each one's kind
 *  too: a browser's would close this computer's agent browser streams, and a kind no terminal sends down is no one's. */
const OUTPUT_KINDS: ReadonlyMap<TerminalBinaryKind, Paced> = new Map([[TerminalBinaryKind.output, 'output'],
  [TerminalBinaryKind.keyframe, 'keyframe'], [TerminalBinaryKind.sync, 'sync']])
/** The JSON frames the link counts in the budget of a terminal's bytes (adapterWs.ts: a `terminal_*` frame by its type,
 *  a binary one by its kind's name): counted apart, a window passed on twice its share of each (#5592 security
 *  recheck). */
const UPLOAD_PROGRESS = 'terminal_chunked_upload_progress'
const JSON_PACED: ReadonlyMap<string, Paced> = new Map([['terminal_output', 'output'], ['terminal_keyframe', 'keyframe'],
  [UPLOAD_PROGRESS, 'progress']])
/** The app's upload chunks, each of which the owner acknowledges with one `terminal_chunked_upload_progress`. */
const UPLOAD_KINDS: ReadonlySet<TerminalBinaryKind> = new Set([TerminalBinaryKind.imagePaste, TerminalBinaryKind.pasteFile])
/** An upload's chunk: the phone's (mobile terminal_binary.dart `terminalUploadChunkBytes`) and the core's
 *  (terminalStreamManager.ts `UPLOAD_CHUNK_BYTES`). */
const UPLOAD_CHUNK_BYTES = 256 * 1024
/**
 * The most progress frames a window passes on in a second: 80. The phone keeps 4 chunks out ahead of the owner's
 * progress and sends no more until one comes (`terminalUploadWindowBytes`), and gives the upload up after 30 s without
 * one, so a progress dropped can stop a real upload. The largest the owner's daemon takes, 20 MiB, is 80 chunks, each
 * answered once, and a pane uploads one file at a time, each begun with a round trip to the owner: every progress of
 * one upload fits in a second, however fast the link (4 chunks a round trip is 80 a second at 50 ms). An owner past it
 * is dropped until the second turns.
 */
const UPLOAD_PROGRESS_PER_SECOND = TERMINAL_LOCAL_PASTE_FILE_MAX_PAYLOAD_BYTES / UPLOAD_CHUNK_BYTES
const SECOND_MS = 1_000
/**
 * The most chunks a window holds owed: 80, the largest upload's. A pane uploads one file at a time (the phone refuses a
 * second, and so does the owner's daemon), so a window, one pane's, owes one upload's chunks, and the phone keeps 4 of
 * them out ahead. But a progress dropped here leaves its chunk owed while the phone goes on by the next one's bytes, so
 * a real upload can owe more than 4, never more than its chunks. Past it a chunk is not counted: a phone sending them
 * without end lets its owner pass one second's progress, no more (#5592 security recheck 2).
 */
const UPLOAD_OWED_MAX = UPLOAD_PROGRESS_PER_SECOND
/** The phone gives an upload up after 30 s with no progress, and cancels it (mobile terminal_session.dart
 *  `uploadStallTimeout`, `_abandonUpload`). Its chunks are owed nothing once 30 s passed here since its last chunk or
 *  progress, its cancel heard or not. The phone's wait starts after it sends a chunk or hears a progress, so here it
 *  never ends sooner than the phone's. */
const UPLOAD_GIVE_UP_MS = 30_000
/** The phone's cancel of its upload, its own or as it gives one up. */
const UPLOAD_CANCEL = 'terminal_chunked_upload_cancel'
/** The owner's word that an upload is over (terminalStreamManager.ts): its paste's result, or its stream's close. Its
 *  last progress, every byte written, ends it too. */
const UPLOAD_ENDS: ReadonlySet<string> = new Set(['terminal_paste_image_result', 'terminal_paste_file_result', 'terminal_closed'])
/** The owner's errors that end an upload: a malformed chunk drops it, and the paste of a whole one failed. Not another
 *  error on its stream, such as a keystroke's, which leaves the upload going. */
const UPLOAD_ERRORS: ReadonlySet<unknown> = new Set(['TERMINAL_CHUNKED_UPLOAD_INVALID', 'TERMINAL_PASTE_IMAGE_FAILED',
  'TERMINAL_PASTE_FILE_FAILED'])
/**
 * What the owner sends a window leaves by this computer's own backend link, which counts a terminal's frames in
 * per-minute budgets of the whole computer's, one a kind (backend terminalRelay.ts `limits`, adapterWs.ts): an owner
 * flooding `terminal_error` or keyframes spent them, and this computer's own remote terminals went dark (#5592 security
 * review). A window may spend 1/32 of each in any minute the link counts, so the 16 a computer carries
 * (`REMOTE_WINDOWS_MAX`) leave it at least half of every budget, however their owners flood. The link's minute starts
 * at the first frame it counts, not at a window's, so one of its minutes can hold the end of a window's minute and the
 * start of the next: a window passes on 1/64 of each a minute of its own, and drops the rest until that minute turns.
 */
const LINK_SHARE = 64
/** The link's budgets are a minute's, and so are a window's. */
const MINUTE_MS = 60_000
const MiB = 1024 * 1024
/** The AEAD tag sealing adds to every frame (e2ee core.ts `aeadSeal`, ChaCha20-Poly1305). */
const SEAL_TAG_BYTES = 16
/** What sealing adds to a terminal's bytes on the link (e2ee terminalSeal.ts): the sealed frame's header and its tag in
 *  place of the local frame's header. The link counts the sealed frame (adapterWs.ts `hop.clientFrame.length`). */
const SEALED_BINARY_GROWTH = TERMINAL_BINARY_HEADER_BYTES + SEAL_TAG_BYTES - TERMINAL_LOCAL_HEADER_BYTES
/** A JSON frame the gateway sealed (e2ee manager.ts `wrapTarget`), with no type and nothing sealed in it, at the
 *  highest counter a session reaches. */
const SEALED_FRAME_BYTES = Buffer.byteLength(JSON.stringify({ type: '', payload: { __e2e: { v: E2E_VERSION, k: 'p',
  n: Number.MAX_SAFE_INTEGER, ct: '' } } }))
/** A JSON frame's bytes on the link as adapterWs.ts counts them (terminalRelay.ts `terminalFrameBytes`), once sealed:
 *  its payload's JSON in UTF-8 and a tag, in base64 (core.ts `wrapPayload`), and its type. Exact but for the counter's
 *  digits, taken at their largest, so never fewer. */
const sealedJsonBytes = (type: string, payload: Record<string, unknown>): number =>
  SEALED_FRAME_BYTES - 2 + Buffer.byteLength(JSON.stringify(type))
    + 4 * Math.ceil((Buffer.byteLength(JSON.stringify(payload)) + SEAL_TAG_BYTES) / 3)
/** A window's part of one of the link's budgets, in frames and bytes. */
const share = (frames: number, bytes: number) => ({ frames: Math.floor(frames / LINK_SHARE), bytes: Math.floor(bytes / LINK_SHARE) })
const PER_MINUTE: Readonly<Record<Paced, { frames: number; bytes: number }>> = {
  // Every other JSON frame together, against the link's 600 frames and 64 MiB of each terminal type: 9 and 1 MiB a
  // minute. A window's terminal says a few: an open's ready, a close, an error, a paste's answer. An upload's progress
  // passes on its own.
  json: share(600, 64 * MiB),
  // The link's 64 busy streams of 7,500 flushes and 8 MiB a minute (one each 8 ms, ~1 KiB): one of them.
  output: share(480_000, 512 * MiB),
  // The link's 600 and 64 MiB: 9 and 1 MiB. A window draws one on an open, a resize, a resync and the print after a
  // resize, each at most 480 KiB plain (terminalTypes.ts `KEYFRAME_MAX_BYTES`) and deflated (guestStreams.ts).
  keyframe: share(600, 64 * MiB),
  // The link's 1,200 and 8 MiB: 18 a minute, where a stream marks one each 5 s (terminalStreamManager.ts).
  sync: share(1_200, 8 * MiB),
  // The link's 600 and 64 MiB of an upload's progress: 1 MiB, where a real one is ~250 bytes. Its frames are the app's
  // chunks, paced by the second (`UPLOAD_PROGRESS_PER_SECOND`), not the minute's 9, which would stop a 20 MiB upload.
  progress: { frames: Number.POSITIVE_INFINITY, bytes: share(600, 64 * MiB).bytes },
}
/** Why a window the link took ended: not the share's end, so the phone's window asks this computer again
 *  (mobile shared_window.dart `_ownerAway`), as it does for any close it cannot read. */
const LINK_GONE: RemoteWindowCode = 'SHARE_UNAVAILABLE'

export type RemoteWindowCode = 'NOT_ALLOWED' | 'BUSY' | 'SHARING_ENDED' | 'ACCESS_REMOVED' | 'OWNER_OFFLINE' | 'SHARE_UNAVAILABLE'
/** Fixed words, each a line of the gateway's log: never a share, a machine or a connection. */
export type RemoteWindowMeasure = 'remote_window_opened' | `remote_window_refused ${RemoteWindowCode}`
  | `remote_window_closed ${RemoteWindowCode}` | `remote_window_capped ${Paced}` | 'remote_window_owed_capped'
/** Who sent a frame, as the gateway's session says: `accountOwner` is this account's own app (a `web` session whose
 *  pairing is no shared machine's), never a guest of this computer, a device or a machine shared with this account. */
export interface RemoteAsker { accountOwner: boolean; transport: 'relay' | 'p2p' }
export interface RemoteWindowsDeps {
  acquire: NonNullable<WindowRelay['acquireShare']>
  toClient(connId: string, type: string, payload: Record<string, unknown>): void
  binaryToClient(connId: string, clear: TerminalBinaryClear): void
  measure(word: RemoteWindowMeasure): void
}

/** A connection's window: the open's `requestId`, `session` once that is answered, `readOnly` as the relay said it
 *  first, and `ended` the code of a close heard before its acquire came back. */
interface RemoteWindow {
  requestId: string; session: WindowRelaySession | null; readOnly: boolean | null; ended: RemoteWindowCode | null
  /** What it passed on since `minuteAt`, each budget's frames and bytes, and whether a drop was said this minute. */
  minuteAt: number; used: Record<Paced, { frames: number; bytes: number }>; capped: boolean
  /** The app's upload the owner may still acknowledge, and of its progress `UPLOAD_PROGRESS_PER_SECOND` at most pass
   *  since `secondAt`. Whether the owed bound was said, once a window. */
  upload: OwedUpload | null; secondAt: number; progressInSecond: number; owedCapped: boolean
}

/** An upload on `streamId`: `owed` its chunks the owner has not yet acknowledged, as many progress frames as pass; `at`
 *  its last chunk or progress. */
interface OwedUpload { streamId: string; owed: number; at: number }

const unused = (): Record<Paced, { frames: number; bytes: number }> => ({ json: { frames: 0, bytes: 0 },
  output: { frames: 0, bytes: 0 }, keyframe: { frames: 0, bytes: 0 }, sync: { frames: 0, bytes: 0 }, progress: { frames: 0, bytes: 0 } })

/** The window's upload, unless the phone has given it up. */
const liveUpload = (window: RemoteWindow, now: number): OwedUpload | null => {
  if (window.upload && now - window.upload.at > UPLOAD_GIVE_UP_MS) window.upload = null
  return window.upload
}

/** Whether the owner may answer one more of the app's chunks on `streamId` with a progress this second. */
const progressOwed = (window: RemoteWindow, streamId: unknown, now: number): boolean => {
  if (now - window.secondAt >= SECOND_MS) { window.secondAt = now; window.progressInSecond = 0 }
  const upload = liveUpload(window, now)
  return upload !== null && upload.streamId === streamId && upload.owed > 0
    && window.progressInSecond < UPLOAD_PROGRESS_PER_SECOND
}

/** Whether the owner's frame ends the upload on its stream. */
const endsUpload = (type: string, payload: Record<string, unknown>): boolean =>
  type === UPLOAD_PROGRESS ? Number(payload.bytesWritten) >= Number(payload.totalBytes)
    : type === 'terminal_error' ? UPLOAD_ERRORS.has(payload.code) : UPLOAD_ENDS.has(type)

const payloadOf = (frame: Record<string, unknown>): Record<string, unknown> =>
  typeof frame.payload === 'object' && frame.payload !== null ? frame.payload as Record<string, unknown> : {}
const idOf = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= ID_MAX ? value : null
/** One of Share's codes, never the words of whatever said it: anything else is SHARE_UNAVAILABLE. */
const shareCode = (value: unknown): RemoteWindowCode => knownCode(SHARE_CODES, value, 'SHARE_UNAVAILABLE') as RemoteWindowCode

export class RemoteShareWindows {
  /** Every connection that asked for a window, until its session goes (`drop`): what it sends reaches its window or
   *  nothing. The gateway asks only under a session and drops each one's at its end, so these are at most its E2EE
   *  sessions (64, manager.ts `MAX_SESSIONS`). */
  private readonly held = new Set<string>()
  /** Each connection's window, opening or open: one a connection, `REMOTE_WINDOWS_MAX` in all. */
  private readonly windows = new Map<string, RemoteWindow>()
  /** The connections whose window the link took, to be told once it is back: the request id of an open it never
   *  answered, or null for a window that was open. Held ones alone. */
  private readonly linkTook = new Map<string, string | null>()

  constructor(private readonly deps: RemoteWindowsDeps) {}

  holds(connId: string): boolean { return this.held.has(connId) }

  /** Any other frame of a connection that asked for a window: to that window, once it is open. */
  async frame(connId: string, frame: Record<string, unknown>): Promise<void> {
    const window = this.windows.get(connId)
    if (window?.upload && frame.type === UPLOAD_CANCEL && payloadOf(frame).streamId === window.upload.streamId) window.upload = null
    await window?.session?.send(frame)
  }

  async binary(connId: string, clear: TerminalBinaryClear): Promise<void> {
    const window = this.windows.get(connId)
    if (window?.session && UPLOAD_KINDS.has(clear.kind)) this.owe(window, clear.streamId)
    await window?.session?.sendBinary(clear)
  }

  /** One more of the app's chunks the owner may answer, up to `UPLOAD_OWED_MAX`. A chunk of another stream is the
   *  phone's next upload, as it uploads one at a time a pane: the one before it is over. */
  private owe(window: RemoteWindow, streamId: string): void {
    const now = Date.now()
    let upload = liveUpload(window, now)
    if (upload?.streamId !== streamId) upload = window.upload = { streamId, owed: 0, at: now }
    upload.at = now
    if (upload.owed < UPLOAD_OWED_MAX) { upload.owed++; return }
    if (!window.owedCapped) { window.owedCapped = true; this.deps.measure('remote_window_owed_capped') }
  }

  /** The connection left, or its session went: its window with it, and it reaches the core again. */
  drop(connId: string): void {
    const window = this.windows.get(connId)
    // Forgotten before it is let go, so nothing its relay says on the way out reaches anyone.
    this.held.delete(connId)
    this.windows.delete(connId)
    this.linkTook.delete(connId)
    window?.session?.detach()
  }

  /** The link went: every window with it, as the app missed what the owner said meanwhile. Not their connections: a
   *  phone's E2EE session and backend id outlive the link, so each stays held, and hears why once the link is back. */
  close(): void {
    const windows = [...this.windows]
    this.windows.clear()
    for (const [connId, window] of windows) {
      this.linkTook.set(connId, window.session ? null : window.requestId)
      this.deps.measure(window.session ? `remote_window_closed ${LINK_GONE}` : `remote_window_refused ${LINK_GONE}`)
      window.session?.detach()
    }
  }

  /** The link is back: each connection whose window it took is told, sealed, that it ended, or its open's refusal. */
  linkUp(): void {
    const took = [...this.linkTook]
    this.linkTook.clear()
    for (const [connId, requestId] of took) {
      if (requestId) this.deps.toClient(connId, SHARED_WINDOW_OPEN_RESULT, { requestId, error: LINK_GONE })
      else this.deps.toClient(connId, SHARED_WINDOW_CLOSED, { code: LINK_GONE })
    }
  }

  /** A connection asks for a window (`SHARED_WINDOW_OPEN`): from then on it reaches that window or nothing. */
  async open(connId: string, frame: Record<string, unknown>, asker: RemoteAsker): Promise<void> {
    this.held.add(connId)
    const payload = payloadOf(frame)
    const requestId = idOf(payload.requestId), machineId = idOf(payload.machineId), shareId = idOf(payload.shareId)
    const refuse = (code: RemoteWindowCode) => {
      this.deps.measure(`remote_window_refused ${code}`)
      this.deps.toClient(connId, SHARED_WINDOW_OPEN_RESULT, { ...(requestId ? { requestId } : {}), error: code })
    }
    // The relay watches as this account: only the account's own app may ask, never a guest of this computer, a device
    // or a machine shared with this account. And only over the relay, which the gateway's session reads its asker from.
    if (!asker.accountOwner || asker.transport !== 'relay' || !requestId || !machineId || !shareId) { refuse('NOT_ALLOWED'); return }
    if (this.windows.has(connId) || this.windows.size >= REMOTE_WINDOWS_MAX) { refuse('BUSY'); return }
    const window: RemoteWindow = { requestId, session: null, readOnly: null, ended: null, minuteAt: Date.now(),
      used: unused(), capped: false, upload: null, secondAt: Date.now(), progressInSecond: 0, owedCapped: false }
    this.windows.set(connId, window)
    const current = () => this.windows.get(connId) === window
    const sink: WindowRelaySink = {
      sendFrame: (sent) => {
        if (!current()) return false
        // Before its open is answered, the relay's own word is its first `connected`: whether the share types. ws can
        // hand over the owner's welcome and the frames after it at once, before this hears the acquire end, so what
        // follows is the owner's; the app has not heard its window open, and none of it goes on.
        if (!window.session) {
          if (sent.type === 'connected') window.readOnly ??= payloadOf(sent).readOnly !== false
          return false
        }
        const type = sent.type
        if (!heard(type)) return false
        const payload = payloadOf(sent)
        const passed = this.passes(window, JSON_PACED.get(type) ?? 'json', () => sealedJsonBytes(type, payload), payload.streamId)
        // After its own last progress passed, and whether or not the word passes: the owner said the upload is over.
        if (window.upload && window.upload.streamId === payload.streamId && endsUpload(type, payload)) window.upload = null
        if (!passed) return false
        this.deps.toClient(connId, type, payload)
        return true
      },
      sendBinary: (bytes) => {
        const clear = current() && window.session ? decodeTerminalLocal(bytes) : null
        const paced = clear ? OUTPUT_KINDS.get(clear.kind) : undefined
        if (!clear || !paced || !this.passes(window, paced, bytes.length + SEALED_BINARY_GROWTH)) return false
        this.deps.binaryToClient(connId, clear)
        return true
      },
    }
    const closed = (_code: number, reason: string) => {
      if (!current()) return
      const code = shareCode(reason)
      // Heard while it opens: its open's answer says it.
      if (!window.session) { window.ended = code; return }
      this.windows.delete(connId)
      window.session.detach()
      this.deps.measure(`remote_window_closed ${code}`)
      this.deps.toClient(connId, SHARED_WINDOW_CLOSED, { code })
    }
    let session: WindowRelaySession
    try {
      session = await this.deps.acquire(machineId, shareId, sink, closed)
    } catch (error) {
      if (current()) { this.windows.delete(connId); refuse(shareCode(error instanceof RelayConnectError ? error.message : undefined)) }
      return
    }
    // Its connection left while it opened, and may have asked again since: no one is there to watch it (as
    // localWsServer.ts lets go a window whose socket closed while it opened).
    if (!current()) { session.detach(); return }
    if (window.ended) { this.windows.delete(connId); session.detach(); refuse(window.ended); return }
    window.session = session
    this.deps.measure('remote_window_opened')
    this.deps.toClient(connId, SHARED_WINDOW_OPEN_RESULT, { requestId, readOnly: window.readOnly ?? true })
  }

  /** Whether `window` may pass on one more frame of `paced` this minute, counted if so. A JSON frame's size is measured
   *  only while the budget has room, and one frame refused spends it until the minute turns, so a flood past it, in
   *  frames or in bytes, costs a comparison a frame. The first drop of a minute is said. */
  private passes(window: RemoteWindow, paced: Paced, size: number | (() => number), streamId?: unknown): boolean {
    const now = Date.now()
    if (now - window.minuteAt >= MINUTE_MS) { window.minuteAt = now; window.used = unused(); window.capped = false }
    const used = window.used[paced], limit = PER_MINUTE[paced]
    // A progress answers one of the app's chunks on its stream; one that answers none, or comes past the second's,
    // spends nothing.
    const owed = paced !== 'progress' || progressOwed(window, streamId, now)
    const bytes = !owed || used.frames >= limit.frames ? Infinity : typeof size === 'number' ? size : size()
    if (used.bytes + bytes <= limit.bytes) {
      used.frames++; used.bytes += bytes
      if (paced === 'progress') { window.upload!.owed--; window.upload!.at = now; window.progressInSecond++ }
      return true
    }
    if (owed) used.frames = limit.frames
    if (!window.capped) { window.capped = true; this.deps.measure(`remote_window_capped ${paced}`) }
    return false
  }
}
