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
import { knownCode } from '../lib/knownLine.js'
import { RelayConnectError } from '../lib/relayFrames.js'
import { decodeTerminalLocal, TerminalBinaryKind, type TerminalBinaryClear } from '../lib/terminalBinary.js'
import { SHARE_CODES } from './relay.js'

/** The app asks for a window: `{requestId, machineId, shareId}`. Sealed by every client (`SHARE_REQUEST_TYPES`). */
export const SHARED_WINDOW_OPEN = 'shared_window_open'
/** The open's answer: `{requestId, readOnly}`, or `{requestId, error}` with a `RemoteWindowCode`. */
const SHARED_WINDOW_OPEN_RESULT = 'shared_window_open_result'
/** An open window ended: `{code}`. The connection may ask again. */
export const SHARED_WINDOW_CLOSED = 'shared_window_closed'
/** The windows one computer carries for remote apps, opening or open. Each holds a socket to the backend and one of the
 *  owner's observer places (100 a harness, owner.ts); past it the phone tries its next computer. */
export const REMOTE_WINDOWS_MAX = 16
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
/** The bytes a terminal sends down (terminalStreamManager.ts). The link reads each one's kind too: a browser's would
 *  close this computer's agent browser streams, and a kind no terminal sends down is no one's. */
const OUTPUT_KINDS: ReadonlySet<TerminalBinaryKind> = new Set([TerminalBinaryKind.output, TerminalBinaryKind.keyframe,
  TerminalBinaryKind.sync])
/** Why a window the link took ended: not the share's end, so the phone's window asks this computer again
 *  (mobile shared_window.dart `_ownerAway`), as it does for any close it cannot read. */
const LINK_GONE: RemoteWindowCode = 'SHARE_UNAVAILABLE'

export type RemoteWindowCode = 'NOT_ALLOWED' | 'BUSY' | 'SHARING_ENDED' | 'ACCESS_REMOVED' | 'OWNER_OFFLINE' | 'SHARE_UNAVAILABLE'
/** Fixed words, each a line of the gateway's log: never a share, a machine or a connection. */
export type RemoteWindowMeasure = 'remote_window_opened' | `remote_window_refused ${RemoteWindowCode}`
  | `remote_window_closed ${RemoteWindowCode}`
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
}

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
    await this.windows.get(connId)?.session?.send(frame)
  }

  async binary(connId: string, clear: TerminalBinaryClear): Promise<void> {
    await this.windows.get(connId)?.session?.sendBinary(clear)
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
    const window: RemoteWindow = { requestId, session: null, readOnly: null, ended: null }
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
        if (!heard(sent.type)) return false
        this.deps.toClient(connId, sent.type, payloadOf(sent))
        return true
      },
      sendBinary: (bytes) => {
        const clear = current() && window.session ? decodeTerminalLocal(bytes) : null
        if (!clear || !OUTPUT_KINDS.has(clear.kind)) return false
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
}
