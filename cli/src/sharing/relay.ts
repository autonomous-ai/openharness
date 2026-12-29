import { WebSocket } from 'ws'
import { b64e, newEphemeral } from '../lib/e2ee/core.js'
import type { AuthSessionManager } from '../lib/authRefresh.js'
import type { Frame, LocalClientSink } from '../backendSocket.js'
import type { RelaySession } from '../lib/remoteRelay.js'
import { DAEMON_LOCAL_ONLY_TYPES } from '../lib/relayFrames.js'
import { recipientHandshake, type ObserverCipher } from './crypto.js'
import { BACKEND_IDLE_DEADLINE_MS, watchSocketLiveness } from '../lib/wsLiveness.js'
import { declaredClientQuery } from '../lib/declaredClient.js'
import { errorKind } from '../lib/log.js'
import { encodeTerminalLocal, type TerminalBinaryClear } from '../lib/terminalBinary.js'
import { chatContentError, INPUT_FRAME_MAX_BYTES, INPUT_PIECE_BYTES, inputFrame, inputKind } from './input.js'
import { CHAT_READ, CHAT_SEND, CHAT_SEND_RESULT } from './protocol.js'

export interface SharedHarnessReference {
  id: string; agentId: string; name: string; engine: string | null; ownerPublicKey: string; expiresAt: string
  /** Can control is `write`; absent, as from a backend before #5035, is Can view. */
  permission?: 'read' | 'write'
}
export interface SharedMachineReference {
  machineId: string; name: string | null; ownerName: string; status: string; shares: SharedHarnessReference[]
}

export class SharingEndedError extends Error {}

/** The codes a shared harness's window is closed or refused with. The reason a socket closed with, or an owner's
 *  `observer_closed` gave, is another program's words: it is read only to tell which code it is, never sent on. The
 *  Desktop's shared-harness panel shows its own line for each code (#5366). */
export const SHARE_CODES: ReadonlySet<string> = new Set(['SHARING_ENDED', 'ACCESS_REMOVED', 'OWNER_OFFLINE'])
/** The owner's own words when it removed this account's access (owner.ts `close(id, 'Access removed')`). */
const OWNER_ACCESS_REMOVED = 'Access removed'

/** How long the account's list of shares answers which windows may open before it is read again. Every window opened
 *  on a shared harness read the whole list first (WebSocket roadmap Phase 1 item 5). A share the list does not hold,
 *  or holds expired, is read again at once, and so is the list after any window failed to open: a new invitation
 *  opens at once, and the backend checks the share on every connect whatever the list said. */
const SHARES_LIST_MS = 60_000
/** How many times a window looks its share up again when the sign-in changed, or the list was put in doubt, while it
 *  looked. Past it the window does not open. */
const SHARE_LOOKUPS_MAX = 3

/** The frames a window may send on any share: they read, ack or end a stream, are its comments and viewers, or read
 *  the shared agent's Chat (#5676). The owner repeats this check after decrypting; restricting here too keeps a local
 *  client from sending terminal responses or anything else into an observer stream by accident. */
const READ_FRAMES = new Set(['terminal_capabilities', 'terminal_open', 'terminal_alive', 'terminal_ack', 'terminal_resync',
  'terminal_close', 'observer_viewer', 'observer_comments', 'observer_comment_post', 'observer_comment_remove',
  CHAT_READ])
/** What Can control adds: the input frames that come as JSON (`input.ts`), a message in the shared agent's Chat among
 *  them. Keystrokes, pastes and an upload's chunks come as binary. */
const WRITE_FRAMES = new Set([...READ_FRAMES, 'terminal_resize', 'terminal_scroll', 'terminal_chunked_upload_begin',
  'terminal_chunked_upload_cancel', CHAT_SEND])

/** What leaves one connection in a second, at most: the server closes one past 120, input and acks together. */
export const RELAY_MESSAGES_PER_SECOND = 60
/** How many messages, a binary frame's pieces each counted, may be waiting to leave when input comes; past it that
 *  input is refused whole and the window told it failed. 256 pieces are 8 MiB, four seconds at this pace. */
const QUEUED_INPUT_MAX = 256
/** The longest id a window names in a Chat request, and the longest request id this relay's own answer carries back: as
 *  Share takes one (guestStreams.ts). */
const ID_MAX = 128
const isId = (value: unknown): value is string => typeof value === 'string' && value.length <= ID_MAX
/** A JSON frame's JSON, at most. Sealed with its 16-byte tag, in base64 and in `observer_input` with the largest
 *  counter, 48,128 bytes are 64,282, 1,254 under the server's 64 KiB a message (backend observerWs.ts), past which it
 *  closes the whole window. A Chat message's own bound (input.ts `CHAT_SEND_MAX_BYTES`) leaves the frame's other fields
 *  free, and no other frame has one. */
const FRAME_MAX_BYTES = 47 * 1024
/** Anything waiting to leave, at most, in messages. Acks and sizes fold into one a stream, scrolls into the one before
 *  them, and the other frames come one a person's action, so only a broken window queues this many; it is closed, as
 *  the server would have closed it. */
const QUEUED_MAX = 512

type Outer = 'observer_frame' | 'observer_input'
/** A frame waiting to leave, `left` messages still to go: a binary one leaves as the owner's local API takes it
 *  (`framed`), in pieces, and the rest whole. */
interface Waiting { outer: Outer; frame: Frame; framed?: Buffer; left: number }
/** A frame's payload as the window gave it, empty when it gave none. */
const payloadOf = (frame: Frame): Record<string, unknown> => (frame.payload ?? {}) as Record<string, unknown>
/** The next piece of `framed` to leave, `left` of them still to go: `binary` inside `observer_input` (input.ts
 *  `inputPiece`). */
function pieceOf(framed: Buffer, left: number): Frame {
  const pieces = Math.ceil(framed.length / INPUT_PIECE_BYTES), piece = pieces - left
  const bytes = framed.subarray(piece * INPUT_PIECE_BYTES, (piece + 1) * INPUT_PIECE_BYTES).toString('base64')
  return { type: 'binary', payload: { bytes, piece, pieces } }
}

/** One invitation per connection. Never promoted into a full machine link or a shared connection pool. */
export class HarnessShareRelay {
  private sessions = new Set<() => void>()
  private listed: { at: number; account: string; machines: SharedMachineReference[] } | null = null
  private reading: { account: string; machines: Promise<SharedMachineReference[]> } | null = null
  /** The last read an owner's word began (`recheck`): while it is `reading`, a window told joins it. */
  private rechecking: Promise<SharedMachineReference[]> | null = null
  /** Bumped whenever the list is put in doubt (a window failed to open or was no longer shared, or a refresh failed):
   *  a read begun before is neither kept nor joined, and a window that looked its share up across it looks again. */
  private generation = 0
  /** `account` names the sign-in the list is read for: a list read for another one answers nothing. */
  constructor(private readonly auth: Pick<AuthSessionManager, 'accessToken'>, private readonly backendWsBase: string,
    private readonly environment: string, private readonly discover: () => Promise<SharedMachineReference[]>,
    private readonly account: () => string) {}
  async acquire(machineId: string, shareId: string, sink: LocalClientSink,
    onClosed: (code: number, reason: string) => void): Promise<RelaySession> {
    const { share, token } = await this.lookUp(machineId, shareId)
    const url = `${this.backendWsBase.replace(/\/$/, '')}/api/observer-ws?share=${encodeURIComponent(shareId)}&autonomousEnv=${encodeURIComponent(this.environment)}`
      + `&${declaredClientQuery('relay')}`
    const ws = new WebSocket(url, [token], { handshakeTimeout: 10_000, maxPayload: 3 * 1024 * 1024 })
    const ephemeral = newEphemeral()
    let cipher: ObserverCipher | null = null, detached = false, settled = false
    let heartbeat: ReturnType<typeof watchSocketLiveness> | null = null
    // Can control on a write share whose owner's welcome says it reads input (one from before #5035 closes the guest at
    // its first), until the owner or the server says otherwise (`WRITE_REMOVED`, `observer_input_refused`); both check
    // it again anyway.
    let writable = false
    /** The owner's welcome says it reads input. */
    let inputs = false
    /** The owner's welcome says it serves a shared agent's Chat (#5676). One from before it closes the whole window at
     *  an unknown frame inside `observer_input`, so neither Chat request leaves without this. */
    let chats = false
    /** The owner said once that the share changed (`changed`). */
    let rechecked = false
    const queue: Waiting[] = []
    let spacing: ReturnType<typeof setTimeout> | undefined
    /** Take control opens queued or sent and not yet answered by the owner. Input the server or this relay drops never
     *  reaches the owner, so the relay answers those itself, or the window would wait on them forever (#5035). */
    const taking = new Set<unknown>()
    const viewOnly = (requestId: unknown) => {
      if (!taking.delete(requestId)) return
      sink.sendFrame({ type: 'terminal_error', payload: { requestId, code: 'VIEW_ONLY' } })
    }
    /** A window's request answered here, never sent on: its `<type>_result` with the code, and its request id when it is
     *  one this relay takes. */
    const answer = (type: string, requestId: unknown, error: string) =>
      sink.sendFrame({ type: `${type}_result`, payload: { ...(isId(requestId) ? { requestId } : {}), error } })
    /** Chat sends queued or sent and not yet answered by the owner, answered here when dropped, as Take control is. */
    const sending = new Set<unknown>()
    const unsent = (requestId: unknown) => { if (sending.delete(requestId)) answer(CHAT_SEND, requestId, 'VIEW_ONLY') }
    const detach = () => {
      detached = true; heartbeat?.stop(); clearTimeout(spacing); queue.length = 0; sending.clear()
      this.sessions.delete(detach); ws.terminate()
    }
    const failed = () => this.invalidate()
    /** The owner says it switched this invitation to Can control (owner.ts `tellWritable`, #5035). Its word is read as a
     *  reason to look, never as the answer: the list is read again at once, and only when it says write is the window
     *  told, so that it reopens as write. A switch to Can view reaches the window at once (`WRITE_REMOVED`); without
     *  this, a switch to Can control reached it only through the account's notice, which this daemon spreads over 10 s
     *  (backendSocket.ts). Once a window, and windows told at once share a read: an owner's word costs the list one. */
    const changed = () => {
      if (writable || !inputs || rechecked) return
      rechecked = true
      this.recheck().then((machines) => {
        if (!detached && this.find(machines, machineId, shareId)?.permission === 'write') {
          sink.sendFrame({ type: 'observer_share_changed', payload: {} })
        }
      }, (error: unknown) => console.log(`[sharing] a share its owner changed could not be read again (${errorKind(error)})`))
    }
    this.sessions.add(detach)
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => { reject(new Error('The owner’s machine is not responding.')); detach() }, 15_000)
        const ready = () => {
          settled = true; clearTimeout(timeout)
          sink.sendFrame({ type: 'connected', payload: { machineId, e2ee: false, readOnly: !writable, chat: chats } })
          resolve()
        }
        ws.on('error', () => { if (!settled) { clearTimeout(timeout); reject(new Error('Could not connect to the shared harness.')) } })
        ws.on('close', (code, reason) => {
          clearTimeout(timeout); heartbeat?.stop(); this.sessions.delete(detach)
          // Not opened, or no longer shared: whatever the list said of this share is in doubt.
          if (!settled || code === 4403) failed()
          const ended = code === 4403
          if (!settled) reject(new Error(ended ? 'SHARING_ENDED' : 'OWNER_OFFLINE'))
          if (!detached) onClosed(ended ? 4403 : 1012, ended ? 'SHARING_ENDED' : 'OWNER_OFFLINE')
        })
        // Without onIdle this closed the shared harness as a bare `1012 OWNER_OFFLINE` with
        // nothing in the log to say the watcher was the one that gave up. Fixed words: the owner's machine is another
        // account's, and no part of its id is logged here (#5592 security review).
        ws.on('open', () => { heartbeat = watchSocketLiveness(ws, {
          onIdle: (idleMs) => console.log(`[sharing] a shared harness's link: no traffic for ${Math.round(idleMs / 1000)}s — terminating`),
          onWake: (sleptMs, givingUp) => console.log(`[sharing] a shared harness's link woke after ${Math.round(sleptMs / 1000)}s asleep — ${givingUp ? 'giving up on the link' : 're-probing'}`),
          peerGivesUpAfterMs: BACKEND_IDLE_DEADLINE_MS,
        }) })
        ws.on('message', raw => {
          try {
            const frame = JSON.parse(raw.toString()) as { type: string; payload: Record<string, unknown> }
            if (frame.type === 'observer_connected') {
              ws.send(JSON.stringify({ type: 'observer_hello', payload: { ephemeral: b64e(ephemeral.pub) } }))
            } else if (frame.type === 'observer_welcome' && !cipher) {
              cipher = recipientHandshake(ephemeral, machineId, shareId, share.ownerPublicKey, frame.payload)
              inputs = frame.payload?.input === true
              chats = frame.payload?.chat === true
              writable = share.permission === 'write' && inputs
              ready()
            } else if (frame.type === 'observer_input_refused') {
              // The server no longer passes this share's input (it read a switch to Can view first) and dropped some:
              // the window reads from then on, and the list is in doubt. An older server never sends this.
              writable = false
              failed()
              for (const requestId of taking) viewOnly(requestId)
              for (const requestId of sending) unsent(requestId)
            } else if (frame.type === 'observer_closed') {
              failed()
              // A retry is the owner's machine away for now, before admission as after it; one code for the
              // rejection and the window (#5366).
              const retry = frame.payload?.retry === true
              const code = retry ? 'OWNER_OFFLINE' : frame.payload?.reason === OWNER_ACCESS_REMOVED ? 'ACCESS_REMOVED' : 'SHARING_ENDED'
              onClosed(retry ? 1012 : 4403, code)
              if (!settled) { clearTimeout(timeout); reject(new Error(code)) }
              detach()
            } else if (frame.type === 'observer_frame' && cipher) {
              const clear = cipher.open(frame.payload)
              if (!clear) { onClosed(1011, 'Shared harness verification failed'); detach(); return }
              if (clear.type === 'observer_binary') {
                const bytes = (clear.payload as { bytes?: unknown })?.bytes
                if (typeof bytes === 'string') sink.sendBinary(Buffer.from(bytes, 'base64'))
                return
              }
              // The window hears it from this relay alone, once the list says so.
              if (clear.type === 'observer_share_changed') { changed(); return }
              // An open is answered by its ready or its error.
              if (clear.type === 'terminal_ready' || clear.type === 'terminal_error') {
                taking.delete(payloadOf(clear).requestId)
              }
              if (clear.type === CHAT_SEND_RESULT) sending.delete(payloadOf(clear).requestId)
              // The owner took Can control back (or the invitation went): what the list said of the share is in doubt,
              // and the window, told by this very frame, reopens read only.
              if (clear.type === 'terminal_closed' && (clear.payload as { code?: unknown } | undefined)?.code === 'WRITE_REMOVED') {
                writable = false
                failed()
              }
              if (!(typeof clear.type === 'string' && DAEMON_LOCAL_ONLY_TYPES.has(clear.type))) sink.sendFrame(clear)
            }
          } catch {
            clearTimeout(timeout); failed()
            if (settled) onClosed(1011, 'The shared harness identity could not be verified.')
            reject(new Error('The shared harness identity could not be verified.')); detach()
          }
        })
      })
    } catch (error) { detach(); throw error }
    const gone = () => detached || ws.readyState !== WebSocket.OPEN
    // Pacing (#5035, Review Focus 1). The server closes a connection past 120 messages in a second, a second it counts
    // from the first message it takes after the last one ended (backend observerWs.ts). A hundred sent at once as each
    // second here turns can put two of these seconds into one of the server's whenever the network carries the second
    // hundred faster than the first: 200, in the spec's burst. One message at a time, 60 a second, also leaves room for
    // what the network holds back and then hands over at once: after a pause of 500 ms, a second of the server's that
    // begins with those 30 takes 90 (at 100 a second, 150). Each is sealed as it leaves, so the owner opens them in the
    // order they were sealed.
    // A binary frame leaves in pieces, one a message, each at this pace, and nothing goes between them.
    const pump = () => {
      spacing = undefined
      // Input still waiting when the owner took Can control back would only be refused there, and so would the rest of
      // a frame part of which has left: Share drops a frame it holds only part of.
      while (queue[0]?.outer === 'observer_input' && !writable) {
        const dropped = queue.shift()!, requestId = payloadOf(dropped.frame).requestId
        if (dropped.frame.type === 'terminal_open') viewOnly(requestId)
        if (dropped.frame.type === CHAT_SEND) unsent(requestId)
      }
      const next = queue[0]
      if (!next || ws.readyState !== WebSocket.OPEN) return
      ws.send(JSON.stringify({ type: next.outer, payload: cipher!.seal(next.framed ? pieceOf(next.framed, next.left) : next.frame) }))
      if (--next.left === 0) queue.shift()
      // Node runs a timer at whole milliseconds, cut down: 16.7 would be 16, 62 a second.
      spacing = setTimeout(pump, Math.ceil(1000 / RELAY_MESSAGES_PER_SECOND))
    }
    /** Whether `frame` took the place of one still waiting, which the owner reads alike: the stream manager reads only
     *  the latest ack and the latest size of a stream, and a scroll goes on the input just before it when that one
     *  scrolls the same stream the same way, so a turn of direction and every keystroke keep their place. At this pace a
     *  trackpad or a dragged window would otherwise fill the queue until input is refused. */
    const merged = (frame: Frame): boolean => {
      const payload = payloadOf(frame)
      if (frame.type === 'terminal_ack' || frame.type === 'terminal_resize') {
        const waiting = queue.find(queued => queued.frame.type === frame.type
          && payloadOf(queued.frame).streamId === payload.streamId)
        if (waiting) waiting.frame = frame
        return waiting !== undefined
      }
      const last = frame.type === 'terminal_scroll' ? queue.findLast(queued => queued.outer === 'observer_input') : undefined
      const before = last ? payloadOf(last.frame) : {}
      const goesOn = last?.frame.type === 'terminal_scroll' && before.streamId === payload.streamId
        && before.direction === payload.direction
      if (!goesOn) return false
      last.frame = { ...frame, payload: { ...payload, lines: Number(before.lines) + Number(payload.lines) } }
      return true
    }
    /** `frame` leaves sealed in `outer`, in its turn, or, given `framed`, those bytes in pieces. `refuse` tells the
     *  window, for input, that it was refused. */
    const post = (outer: Outer, frame: Frame, refuse?: () => void, framed?: Buffer) => {
      if (merged(frame)) return
      const left = framed ? Math.ceil(framed.length / INPUT_PIECE_BYTES) : 1
      const waiting = queue.reduce((messages, queued) => messages + queued.left, 0)
      if (refuse && waiting + left > QUEUED_INPUT_MAX) { refuse(); return }
      if (waiting + left > QUEUED_MAX) {
        console.log('[sharing] a window sent too many messages: closed')
        onClosed(1008, 'Too many messages for the shared harness.'); detach(); return
      }
      queue.push({ outer, frame, framed, left })
      if (outer === 'observer_input' && frame.type === 'terminal_open') taking.add(payloadOf(frame).requestId)
      if (frame.type === CHAT_SEND) sending.add(payloadOf(frame).requestId)
      if (!spacing) pump()
    }
    return {
      send: async (frame: Frame) => {
        if (gone()) return
        const type = String(frame.type), payload = (frame.payload ?? {}) as Record<string, unknown>
        if ((type === CHAT_READ || type === CHAT_SEND) && !chats) {
          answer(type, payload.requestId, 'UNSUPPORTED'); return
        }
        const input = inputFrame(type, payload)
        if (input && !writable && type === 'terminal_open') {
          sink.sendFrame({ type: 'terminal_error', payload: { requestId: payload.requestId, code: 'VIEW_ONLY' } }); return
        }
        if (!(writable ? WRITE_FRAMES : READ_FRAMES).has(type)) { answer(type, payload.requestId, 'VIEW_ONLY'); return }
        // A Chat request whose ids or content no window sends goes no further (the owner checks its content again), and
        // nor does any frame the server would close the whole window for.
        if (type === CHAT_READ || type === CHAT_SEND) {
          const error = !isId(payload.requestId) || !isId(payload.agentId) ? 'INVALID'
            : type === CHAT_SEND ? chatContentError(payload.content) : null
          if (error) { answer(type, payload.requestId, error); return }
        }
        if (Buffer.byteLength(JSON.stringify(frame)) > FRAME_MAX_BYTES) { answer(type, payload.requestId, 'TOO_LARGE'); return }
        // An open goes as the window sent it: one with no `takeover` key, as every older Desktop opens, is read on the
        // owner's read path, so an old Desktop behind this relay stays read only (#5035, answer 3).
        if (!input) { post('observer_frame', frame); return }
        // A full queue: a Chat send is answered as its own request, and terminal input is told it failed.
        const refuse = type === CHAT_SEND ? () => answer(type, payload.requestId, 'BUSY')
          : () => sink.sendFrame({ type: 'terminal_error',
            payload: { streamId: payload.streamId, requestId: payload.requestId, code: 'TERMINAL_INPUT_FAILED' } })
        post('observer_input', frame, refuse)
      },
      sendBinary: async (clear: TerminalBinaryClear) => {
        // A read share's window has no bytes to send, and no window sends output up: what it sends goes nowhere.
        if (gone() || !writable || !inputKind(clear.kind)) return
        // The bytes as the owner's local API takes them: Share joins the pieces back into this frame and hands it to the
        // core as it is. A write guest pastes and drops files as the owner does (#5035), so a frame past the backend's
        // 512 KiB, or one it could not read, is refused as the backend refuses the owner's own remote pane.
        const framed = encodeTerminalLocal(clear)
        if (!framed || framed.length > INPUT_FRAME_MAX_BYTES) {
          sink.sendFrame({ type: 'terminal_transport_error', payload: { code: 'TERMINAL_BINARY_REJECTED' } }); return
        }
        const refuse = () => sink.sendFrame({ type: 'terminal_error',
          payload: { streamId: clear.streamId, code: 'TERMINAL_INPUT_FAILED' } })
        post('observer_input', { type: 'binary' }, refuse,
          Buffer.from(framed.buffer, framed.byteOffset, framed.byteLength))
      },
      detach,
    }
  }
  close(): void { for (const stop of [...this.sessions]) stop() }

  /** The share and the token to open it with, both for the same sign-in and the same list: if either changed while
   *  this looked, it looks again, so a window never opens on one sign-in's list with another's token. */
  private async lookUp(machineId: string, shareId: string): Promise<{ share: SharedHarnessReference; token: string }> {
    for (let lookup = 1; ; lookup++) {
      const account = this.account(), generation = this.generation
      const unchanged = () => this.account() === account && this.generation === generation
      const listed = this.listed && this.listed.account === account && Date.now() - this.listed.at < SHARES_LIST_MS
        ? this.listed.machines : null
      const kept = this.find(listed, machineId, shareId)
      const share = kept && Date.parse(kept.expiresAt) > Date.now() ? kept : this.find(await this.read(), machineId, shareId)
      if (unchanged()) {
        if (!share) throw new SharingEndedError('Sharing ended or invitation expired')
        const token = await this.auth.accessToken()
        if (unchanged()) return { share, token }
      }
      if (lookup === SHARE_LOOKUPS_MAX) throw new Error('Shared harnesses are temporarily unavailable.')
    }
  }

  /** The list is in doubt: whatever was kept, or is being read, answers no window from now on. Public so that a share
   *  the backend says changed is read again at the next window, a switch to Can control or back included (#5035). */
  invalidate(): void {
    this.generation++
    this.listed = null
    this.reading = null
  }

  /** The list read again at once, an owner having said a share changed: what was kept, or is being read, is in doubt.
   *  Share tells every window on the invitation at once, and each read the whole list (#5035 review): a read another
   *  window's word began, still under way, began after the change, and is joined. */
  private recheck(): Promise<SharedMachineReference[]> {
    if (this.reading === null || this.reading.machines !== this.rechecking) this.invalidate()
    return this.rechecking = this.read()
  }

  /** The share in `machines`, if it holds it. A kept list's share past its expiry is read again; a list just read is
   *  the backend's word, whatever this computer's clock says. */
  private find(machines: SharedMachineReference[] | null, machineId: string, shareId: string): SharedHarnessReference | undefined {
    return machines?.find(m => m.machineId === machineId)?.shares.find(s => s.id === shareId)
  }

  /** The list read now, once for every window of the same sign-in asking at the same time. It is kept only while the
   *  sign-in and the list's generation are still those it was read under. A failed read leaves no list to use. */
  private read(): Promise<SharedMachineReference[]> {
    const account = this.account(), generation = this.generation
    if (this.reading?.account === account) return this.reading.machines
    const current = () => this.account() === account && this.generation === generation
    const machines = this.discover().then((list) => {
      if (current()) this.listed = { at: Date.now(), account, machines: list }
      return list
    }, (error: unknown) => {
      // The list it was replacing is in doubt too, for windows already looking at it.
      if (current()) this.invalidate()
      throw error
    }).finally(() => { if (this.reading?.machines === machines) this.reading = null })
    this.reading = { account, machines }
    return machines
  }
}
