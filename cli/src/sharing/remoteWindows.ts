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
import { CHAT_EVENTS, CHAT_GAP, CHAT_PAGE, CHAT_READ, CHAT_SEND_RESULT } from './protocol.js'
import { SHARE_CODES } from './relay.js'

/** The app asks for a window: `{requestId, machineId, shareId}`. Sealed by every client (`SHARE_REQUEST_TYPES`). */
export const SHARED_WINDOW_OPEN = 'shared_window_open'
/** The open's answer: `{requestId, readOnly, chat}`, or `{requestId, error}` with a `RemoteWindowCode`. `chat` says the
 *  owner serves the shared agent's Chat (#5676): the phone asks it only then, and reads an older computer's answer,
 *  which has none, as no. */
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
 *  (`shared_window_*`, `CHAT_GAP`). So any other type goes nowhere. */
const heard = (type: unknown): type is string =>
  typeof type === 'string' && (type.startsWith('terminal_') || type.startsWith('observer_')) && type !== CHAT_GAP
/** The link's per-minute budgets a window's frames are counted in, as adapterWs.ts picks them: output and keyframes,
 *  each one budget for its JSON frames and its bytes alike; syncs, bytes only (the link relays no JSON one); an upload's
 *  progress; and every other JSON frame, each type a budget of its own there, counted here together. And a shared
 *  agent's Chat, its pages and pushes, and its answers, budgets of the window's own (`PER_MINUTE.chat`). */
type Paced = 'json' | 'output' | 'keyframe' | 'sync' | 'progress' | 'chat' | 'chat_answer'
/** The bytes a terminal sends down (terminalStreamManager.ts), each kind in its budget. The link reads each one's kind
 *  too: a browser's would close this computer's agent browser streams, and a kind no terminal sends down is no one's. */
const OUTPUT_KINDS: ReadonlyMap<TerminalBinaryKind, Paced> = new Map([[TerminalBinaryKind.output, 'output'],
  [TerminalBinaryKind.keyframe, 'keyframe'], [TerminalBinaryKind.sync, 'sync']])
/** The JSON frames counted in a budget other than `json`. Those the link counts in the budget of a terminal's bytes
 *  (adapterWs.ts: a `terminal_*` frame by its type, a binary one by its kind's name): counted apart, a window passed on
 *  twice its share of each (#5592 security recheck). And a shared agent's Chat (#5676): the owner's pages and pushes,
 *  and apart from them the answers to a send or a read, the owner's or the relay's own, apart from the terminal's
 *  frames, so none darkens another. */
const JSON_PACED: ReadonlyMap<string, Paced> = new Map([['terminal_output', 'output'], ['terminal_keyframe', 'keyframe'],
  [CHAT_PAGE, 'chat'], [CHAT_EVENTS, 'chat'], [CHAT_SEND_RESULT, 'chat_answer'], [`${CHAT_READ}_result`, 'chat_answer']])
/** The owner's answer to one of the app's upload chunks, paced apart (`PROGRESS_BURST`). */
const UPLOAD_PROGRESS = 'terminal_chunked_upload_progress'
/** The app's upload chunks, each of which the owner acknowledges with one `terminal_chunked_upload_progress`. */
const UPLOAD_KINDS: ReadonlySet<TerminalBinaryKind> = new Set([TerminalBinaryKind.imagePaste, TerminalBinaryKind.pasteFile])
/** An upload's chunk: the phone's (mobile terminal_binary.dart `terminalUploadChunkBytes`) and the core's
 *  (terminalStreamManager.ts `UPLOAD_CHUNK_BYTES`). */
const UPLOAD_CHUNK_BYTES = 256 * 1024
/**
 * The most chunks a window holds owed: 80, the largest upload's (20 MiB). A pane uploads one file at a time (the phone
 * refuses a second, and so does the owner's daemon), so a window, one pane's, owes one upload's chunks, of which the
 * phone keeps 24 out ahead. Past it a chunk is not counted: a phone sending them without end gives its owner no more to
 * answer (#5592 security recheck 2).
 */
const UPLOAD_OWED_MAX = TERMINAL_LOCAL_PASTE_FILE_MAX_PAYLOAD_BYTES / UPLOAD_CHUNK_BYTES
/** The phone gives an upload up after 30 s with no progress, and cancels it (mobile terminal_session.dart
 *  `uploadStallTimeout`, `_abandonUpload`). Its chunks are owed nothing once 30 s passed here since its last chunk or
 *  progress, its cancel heard or not. The phone's wait starts after it sends a chunk or hears a progress, so here it
 *  never ends sooner than the phone's. */
const UPLOAD_GIVE_UP_MS = 30_000
/** The phone's cancel of its upload, its own or as it gives one up. */
const UPLOAD_CANCEL = 'terminal_chunked_upload_cancel'
/** The owner's word that an upload ended well (terminalStreamManager.ts): its paste's result. Its last progress, every
 *  byte written, ends it too. */
const UPLOAD_DONE: ReadonlySet<string> = new Set(['terminal_paste_image_result', 'terminal_paste_file_result'])
/** The owner's errors that end an upload: a malformed chunk drops it, and the paste of a whole one failed. Not another
 *  error on its stream, such as a keystroke's, which leaves the upload going. */
const UPLOAD_ERRORS: ReadonlySet<unknown> = new Set(['TERMINAL_CHUNKED_UPLOAD_INVALID', 'TERMINAL_PASTE_IMAGE_FAILED',
  'TERMINAL_PASTE_FILE_FAILED'])
/** The phone's begin of an upload: it uploads one at a time a pane, so the one before is over. */
const UPLOAD_BEGIN = 'terminal_chunked_upload_begin'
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
  // The link's 600 and 64 MiB of an upload's progress: 9 and 1 MiB, where a real one is ~250 bytes. Paced
  // (`PROGRESS_BURST`), and only for the app's chunks.
  progress: share(600, 64 * MiB),
  // A shared agent's Chat: one live push a second, and the pages a person scrolls, each up to 256 KiB of events. Not a
  // share of a link budget: the backend carries `observer_*` frames on its general path (adapterWs.ts), outside the
  // terminal budgets the shares above keep half of.
  chat: { frames: 120, bytes: 4 * MiB },
  // A Chat's answers, which the phone waits on: a few large pages spent the budget above and dropped a send's `ok` for
  // good. One guest sends a message at a time, by hand, and reads a page as it scrolls: 60 answers a minute, one a
  // second, are more than a person asks for. The largest a real owner or the relay says, a 128-character request id
  // and a code, is 345 bytes sealed: 64 KiB holds 60 of them three times over.
  chat_answer: { frames: 60, bytes: 64 * 1024 },
}
/**
 * A window passes on never more than 9 progress frames in any 60 s, the link's minute or its own: 16 windows once
 * passed 1,280 in one of the link's minutes, of its 600 (#5592 security review, point d). Each carries every byte
 * written so far, which the phone's window moves on (mobile terminal_session.dart `ack`): 24 chunks ahead on a shared
 * agent, so a few a minute carry an upload at the pace of this computer's Share relay (relay.ts, 60 pieces a second, a
 * chunk 8), 20 MiB in 11 s with a cap or without. Paced one each 6,667 ms instead, it took 133 s.
 *
 * So a window keeps a bucket of 5, filled one each 15 s, kept as a GCRA: each pass moves `progressDue` 15 s on, from
 * now at the least, and a pass at time t needs t >= due - 60 s. Of n passes in any 60 s, from t1 to tn, then
 * tn >= t1 + (n - 1) * 15 s - 60 s: n <= 9. Spent at once, the 5 would answer the first 5
 * chunks, so they go at most one each 3 s (`PROGRESS_GAP_MS`), less than the 3.3 s the relay takes for the phone's
 * 24 chunks, and an upload's last, every byte written, goes at once: the phone ends its upload on it. Once the bucket
 * is spent, one goes each 15 s, half the 30 s the phone gives an upload up after. What the owner answers meanwhile is
 * held, the newest alone, and goes as the next is due.
 */
const PROGRESS_BURST = 5
const PROGRESS_REFILL_MS = MINUTE_MS / (PER_MINUTE.progress.frames - PROGRESS_BURST)
const PROGRESS_BURST_MS = (PROGRESS_BURST - 1) * PROGRESS_REFILL_MS
const PROGRESS_GAP_MS = 3_000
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

/** A connection's window: the open's `requestId`, `session` once that is answered, `readOnly` and `chat` as the relay
 *  said them first, and `ended` the code of a close heard before its acquire came back. */
interface RemoteWindow {
  requestId: string; session: WindowRelaySession | null; readOnly: boolean | null; chat: boolean | null
  ended: RemoteWindowCode | null
  /** What it passed on since `minuteAt`, each budget's frames and bytes, and whether a drop was said this minute. */
  minuteAt: number; used: Record<Paced, { frames: number; bytes: number }>; capped: boolean
  /** The app's upload the owner may still acknowledge, and whether the owed bound was said, once a window. */
  upload: OwedUpload | null; owedCapped: boolean
  /** When it last passed on a progress, and its bucket's due time (`PROGRESS_BURST`); the owner's newest since,
   *  held, and the timer that passes it on when due, set only while one is held. */
  progressAt: number; progressDue: number; held: Record<string, unknown> | null
  timer: ReturnType<typeof setTimeout> | undefined
  /** The agent whose Chat the phone last read, and the timer that tells it a page or push was dropped (`gap`). */
  chatAgent: string | null; gapTimer: ReturnType<typeof setTimeout> | undefined
}

/** An upload on `streamId`: `owed` its chunks the owner has not yet acknowledged, each with one progress, passed on or
 *  held; `at` its last chunk or progress passed on. */
interface OwedUpload { streamId: string; owed: number; at: number }

const unused = (): Record<Paced, { frames: number; bytes: number }> => ({ json: { frames: 0, bytes: 0 },
  output: { frames: 0, bytes: 0 }, keyframe: { frames: 0, bytes: 0 }, sync: { frames: 0, bytes: 0 }, progress: { frames: 0, bytes: 0 },
  chat: { frames: 0, bytes: 0 }, chat_answer: { frames: 0, bytes: 0 } })

/** The window's upload, unless the phone has given it up. */
const liveUpload = (window: RemoteWindow, now: number): OwedUpload | null => {
  if (window.upload && now - window.upload.at > UPLOAD_GIVE_UP_MS) window.upload = null
  return window.upload
}

/** Whether a progress says every byte of its upload is written: its last. */
const allWritten = (payload: Record<string, unknown>): boolean => Number(payload.bytesWritten) >= Number(payload.totalBytes)

/** Whether the owner's frame says the upload on its stream failed: an error that ends it, or its stream's close. */
const failsUpload = (type: string, payload: Record<string, unknown>): boolean =>
  type === 'terminal_error' ? UPLOAD_ERRORS.has(payload.code) : type === 'terminal_closed'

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
    // The phone's cancel ends its upload, and so does its next begin: a progress held for the one before would reach
    // the next one's on the same stream, which would count those bytes written.
    if (window && (frame.type === UPLOAD_CANCEL || frame.type === UPLOAD_BEGIN)) this.uploadOver(window, payloadOf(frame).streamId, true)
    if (window && frame.type === CHAT_READ) window.chatAgent = idOf(payloadOf(frame).agentId) ?? window.chatAgent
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

  /** The upload on `streamId` is over: nothing more of it is owed, and, when `failed`, its held progress goes nowhere.
   *  One that ended well keeps it: it may be its last, every byte written, which the phone waits for. */
  private uploadOver(window: RemoteWindow, streamId: unknown, failed: boolean): void {
    if (window.upload?.streamId === streamId) window.upload = null
    if (failed && window.held?.streamId === streamId) letGo(window)
  }

  /** The connection left, or its session went: its window with it, and it reaches the core again. */
  drop(connId: string): void {
    const window = this.windows.get(connId)
    // Forgotten before it is let go, so nothing its relay says on the way out reaches anyone.
    this.held.delete(connId)
    this.windows.delete(connId)
    this.linkTook.delete(connId)
    if (window) ended(window)
    window?.session?.detach()
  }

  /** The link went: every window with it, as the app missed what the owner said meanwhile. Not their connections: a
   *  phone's E2EE session and backend id outlive the link, so each stays held, and hears why once the link is back. */
  close(): void {
    const windows = [...this.windows]
    this.windows.clear()
    for (const [connId, window] of windows) {
      ended(window)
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
    const window: RemoteWindow = { requestId, session: null, readOnly: null, chat: null, ended: null, minuteAt: Date.now(),
      used: unused(), capped: false, upload: null, owedCapped: false, progressAt: Number.NEGATIVE_INFINITY,
      progressDue: Number.NEGATIVE_INFINITY, held: null, timer: undefined, chatAgent: null, gapTimer: undefined }
    this.windows.set(connId, window)
    const current = () => this.windows.get(connId) === window
    const sink: WindowRelaySink = {
      sendFrame: (sent) => {
        if (!current()) return false
        // Before its open is answered, the relay's own word is its first `connected`: whether the share types. ws can
        // hand over the owner's welcome and the frames after it at once, before this hears the acquire end, so what
        // follows is the owner's; the app has not heard its window open, and none of it goes on.
        if (!window.session) {
          if (sent.type === 'connected') {
            window.readOnly ??= payloadOf(sent).readOnly !== false
            window.chat ??= payloadOf(sent).chat === true
          }
          return false
        }
        const type = sent.type
        if (!heard(type)) return false
        const payload = payloadOf(sent)
        if (type === UPLOAD_PROGRESS) return this.progress(connId, window, payload)
        const paced = JSON_PACED.get(type) ?? 'json'
        const passed = this.passes(window, paced, () => sealedJsonBytes(type, payload))
        // Whether or not the word passes: the owner said the upload is over.
        const failed = failsUpload(type, payload)
        if (failed || UPLOAD_DONE.has(type)) this.uploadOver(window, payload.streamId, failed)
        if (!passed) { if (paced === 'chat') this.gap(connId, window); return false }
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
      ended(window)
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
    this.deps.toClient(connId, SHARED_WINDOW_OPEN_RESULT, { requestId, readOnly: window.readOnly ?? true, chat: window.chat ?? false })
  }

  /** The owner's progress of the app's upload: one that answers none of its chunks goes nowhere and spends nothing;
   *  one that does is held, in place of any held before it, and passed on when the window's next one is due. */
  private progress(connId: string, window: RemoteWindow, payload: Record<string, unknown>): boolean {
    const upload = liveUpload(window, Date.now())
    if (!upload || upload.streamId !== payload.streamId || upload.owed === 0) return false
    upload.owed--
    // Its last, every byte written, ends the upload; held, it still goes.
    if (allWritten(payload)) window.upload = null
    window.held = payload
    return this.release(connId, window)
  }

  /** Passes on the held progress if one is due, else has the timer do it then: the held one changed, and an upload's
   *  last may be due sooner. */
  private release(connId: string, window: RemoteWindow): boolean {
    const payload = window.held!
    const now = Date.now(), due = Math.max(window.progressDue - PROGRESS_BURST_MS,
      allWritten(payload) ? now : window.progressAt + PROGRESS_GAP_MS)
    clearTimeout(window.timer)
    window.timer = undefined
    if (now < due) {
      window.timer = setTimeout(() => this.release(connId, window), due - now)
      return false
    }
    window.held = null
    if (!this.passes(window, 'progress', () => sealedJsonBytes(UPLOAD_PROGRESS, payload))) return false
    window.progressAt = now
    window.progressDue = Math.max(window.progressDue, now) + PROGRESS_REFILL_MS
    // The phone's 30 s wait starts as it hears this, not as the owner said it.
    if (window.upload) window.upload.at = now
    this.deps.toClient(connId, UPLOAD_PROGRESS, payload)
    return true
  }

  /**
   * A page or push of the Chat was dropped for the window's budget: a push carries only what is new, so the phone's Chat
   * missed it for good. The phone is told, sealed, once its window's minute turns, so the newest page it reads again
   * passes in a budget whole again, and so once a minute at most. Only a window whose phone read a Chat, of the agent it
   * read: never a word of the owner's.
   */
  private gap(connId: string, window: RemoteWindow): void {
    if (!window.chatAgent || window.gapTimer) return
    window.gapTimer = setTimeout(() => {
      window.gapTimer = undefined
      this.deps.toClient(connId, CHAT_GAP, { agentId: window.chatAgent })
    }, window.minuteAt + MINUTE_MS - Date.now())
  }

  /** Whether `window` may pass on one more frame of `paced` this minute, counted if so. A JSON frame's size is measured
   *  only while the budget has room, and one frame refused spends it until the minute turns, so a flood past it, in
   *  frames or in bytes, costs a comparison a frame. The first drop of a minute is said. */
  private passes(window: RemoteWindow, paced: Paced, size: number | (() => number)): boolean {
    const now = Date.now()
    if (now - window.minuteAt >= MINUTE_MS) { window.minuteAt = now; window.used = unused(); window.capped = false }
    const used = window.used[paced], limit = PER_MINUTE[paced]
    const bytes = used.frames >= limit.frames ? Infinity : typeof size === 'number' ? size : size()
    if (used.bytes + bytes <= limit.bytes) { used.frames++; used.bytes += bytes; return true }
    used.frames = limit.frames
    if (!window.capped) { window.capped = true; this.deps.measure(`remote_window_capped ${paced}`) }
    return false
  }
}

/** A window's held progress goes nowhere, and its timer with it. */
const letGo = (window: RemoteWindow): void => {
  clearTimeout(window.timer)
  window.timer = undefined
  window.held = null
}

/** A window that ended lets go of its held progress, and of a gap it would tell. Only then: an upload that failed lets
 *  its progress go, but its phone must still hear that its Chat missed a page or push. */
const ended = (window: RemoteWindow): void => {
  letGo(window)
  clearTimeout(window.gapTimer)
  window.gapTimer = undefined
}
