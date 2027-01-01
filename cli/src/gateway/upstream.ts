/**
 * The upstream link: the daemon's dial-out connection to the backend's `/api/adapter-ws`, and nothing
 * else. Moved verbatim out of `BackendSocket` (the core boundary, step 10, R1: the relay leaves the core,
 * docs/design/2026-10-06-core-boundary-next.md): what crosses it and who may read it is the gateway's
 * (gateway/gateway.ts); this file only keeps a socket up and frames moving.
 *
 * The adapter occupies the NODE side of its agentId on the backend hub:
 *   - `up`   { t:'up', frame }            → normalized claude events + `<x>_result` RPC replies
 *   - `down` { t:'down', connId, frame }  → web chat/control + data-plane RPC requests
 *
 * Mirrors the hosted runtime’s managerSocket: idempotent connect, jittered exponential backoff (1s→30s),
 * WS liveness (`lib/wsLiveness.ts`: ping every 20s, 60s deadline on silence; `lib/linkWatch.ts`: a ping nobody answers
 * ends the link after 18 to 24s) + a 15s app-level
 * `{t:'ping'}` that refreshes the backend presence key, and a bounded FIFO queue for client-facing
 * outbound frames.
 *
 * Auth: the SSO access token rides as the first WS subprotocol.
 */
import { WebSocket } from 'ws'
import { hostname } from 'os'
import { backendName, env } from '../config/env.js'
import { tuiPresence, WINDOW_SURFACES, type LocalWindows, type WindowSurface } from '../lib/windowSurfaces.js'
import { AuthSessionError } from '../lib/authSession.js'
import { AuthSessionManager, renewalReason } from '../lib/authRefresh.js'
import { backendHttpBase } from '../lib/backendHttpBase.js'
import { DialTime, watchAnswers } from '../lib/linkWatch.js'
import { BACKEND_IDLE_DEADLINE_MS, watchSocketLiveness, WS_HEARTBEAT_MS, type LivenessWatch } from '../lib/wsLiveness.js'
import { decodeTerminalHop, TerminalHopDirection } from '../lib/terminalBinary.js'
import { errorKind } from '../lib/log.js'
import { VERSION } from '../version.js'

const APP_PING_MS = 15_000
// Floor between two `app_presence` up-frames while a window is attached. Rides the 15s app-ping
// tick; the backend only needs to hear about it about once a minute (it floors its own Mongo write
// at five). `open` is never held back — it is the one that counts as a session in
// `user_daily_presence`.
const APP_PRESENCE_UP_MS = 60_000
/** Every running daemon holds this link, so one that answers nothing is given this long: a server that stalls for a while is
 *  not dialled by all of them. */
const PING_OVERDUE_MS = 15_000
const BASE_DELAY_MS = 1_000
const MAX_DELAY_MS = 30_000
// How long a link must stay up before its backoff starts over. Resetting on 'open' alone let a pod that
// answers the upgrade and then drains cut every machine back to a 1 s redial, again and again; production
// showed 76% of relay sockets living under a second (#1795). A link that outlived the longest wait was
// a real connection.
const STABLE_MS = MAX_DELAY_MS
/** A reason for no renewal that comes back is said again only after this: one that changes with each try, for hours, would
 *  fill the log (38 lines in 9 minutes, measured). */
const REASON_AGAIN_MS = 10 * 60_000
const QUEUE_MAX = 2_000
/** How long a stop waits for what is queued to go out. Local writes take far less; a socket that takes nothing must not
 *  hold the process's own stop, which has a moment for everything. */
export const DRAIN_WITHIN_MS = 250

export type OutboundEnvelope = Record<string, unknown>

/**
 * The wait before redial `attempt` (0 for the first): at random between the 1 s floor and that attempt's
 * step (2, 4, 8, 16, then 30 s). Without the spread, every machine a draining pod dropped redialed at the
 * same moment and the next pod took them all at once. The floor keeps a redial no sooner than before.
 */
function reconnectDelay(attempt: number): number {
  const step = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(attempt + 1, 5))
  return Math.round(BASE_DELAY_MS + Math.random() * (step - BASE_DELAY_MS))
}

interface QueueItem {
  id: number
  data: string
  msg: OutboundEnvelope
  attempts: number
}

/** A down envelope as the backend sends it. */
export interface DownEnvelope {
  t: 'down'
  connId?: string
  frame?: Record<string, unknown>
}

/** What the link tells its owner. Every member is called from the socket's own handlers. */
export interface UpstreamEvents {
  /** A down-frame for this machine: the backend's own (connId '') or a client's, relayed. */
  down(frame: Record<string, unknown>, connId: string): void
  /** A client's sealed terminal bytes, relayed. */
  binary(connId: string, clientFrame: Uint8Array): void
  /** The link came up (each reconnect too), after the queue began to drain. */
  up(): void
  /** The link went down: everything tied to it is gone. Called before the reconnect is scheduled. */
  gone(): void
  /** Whether the link is up, as it changes. */
  status(connected: boolean): void
  /** The account's session is over (a refused or missing refresh, a 401/403 on the upgrade): stop for good. */
  revoked(): void
  /** Another computer already holds this machine (HTTP 409): keep the session, stop for good. */
  busy(): void
  /** The windows attached on this computer, per surface: each one's presence rides the app-ping while
   *  it has any. */
  localClients(): LocalWindows
}

export interface UpstreamOptions {
  machineId: string
  /** The daemon's session; without one (isolated unit tests only), `machineId` is the token. */
  auth?: Pick<AuthSessionManager, 'accessToken'>
  computerId?: string
  autonomousEnv?: string
  events: UpstreamEvents
}

export class UpstreamLink {
  private ws: WebSocket | null = null
  private connecting = false
  /** A 401 on the upgrade is being answered with a token refresh; that refresh owns the next connect. */
  private retryingAuth = false
  /** Why the sign-in is not renewed, as the log last said it: forgotten once a token is had. */
  private notRenewed: string | null = null
  /** When each reason was last said: a handful, each a kind of error or a status. */
  private readonly reasonSaidAt = new Map<string, number>()
  /** The token the backend last refused: read again from disk, it is not a token had. */
  private refusedToken: string | null = null
  /** When the link was lost or its first try failed; null while it is up. By `Date`, the one clock that counts a sleep
   *  on every platform. */
  private awaySince: number | null = null
  private readonly auth: Pick<AuthSessionManager, 'accessToken'>
  /** Constructor-without-auth is retained for isolated unit tests only. */
  private readonly testToken?: string
  private readonly url: string
  private attempts = 0
  private readonly dialTime = new DialTime()
  /** When the current socket opened (0 while none is open): how the backoff knows the link was stable. */
  private openedAt = 0
  /** The pending redial, kept so a stop cancels it rather than leaving the process waiting up to 30 s. */
  private redialTimer: NodeJS.Timeout | null = null
  private closed = false
  /** The stop under way or done: a second one waits for the same end. */
  private stopping: Promise<void> | null = null
  /** Set while a stop waits for the queue: told once nothing more will go out. */
  private drained: (() => void) | null = null
  private queue: QueueItem[] = []
  private draining = false
  private nextQueueId = 1
  private droppedSinceLog = 0
  private heartbeat: LivenessWatch | null = null
  private appPing: NodeJS.Timeout | null = null
  private lastAppPresenceUpAt: Record<WindowSurface, number> = { desktop: 0, tui: 0 }
  /** What a TUI window is counted as here: read once, it does not change while the daemon runs. */
  private readonly tuiPresence = tuiPresence()
  // A window attached while there was no link to tell (cold start: the app dials this daemon before
  // the daemon has dialed the backend; or a daemon restart under an open window). The session is
  // real and must be counted once, so it is owed to the next link — not turned into a `ping`.
  private appOpenOwed: Record<WindowSurface, boolean> = { desktop: false, tui: false }
  private thisComputerOnly = false
  private readonly events: UpstreamEvents

  constructor({ machineId, auth, computerId = '', autonomousEnv = 'prod', events }: UpstreamOptions) {
    this.auth = auth ?? new AuthSessionManager(backendHttpBase())
    this.testToken = auth ? undefined : machineId
    this.events = events
    // `?label=<hostname>` lets the backend record which machine connected (shown on the machine card);
    // `?computer=<stable id>` enforces one-computer-per-computer (a 2nd computer is rejected with HTTP 409);
    // `?v=<VERSION>` is our own version, which the backend stores on the machine at every connect.
    const base = `${env.BACKEND_WS_URL.replace(/\/$/, '')}/api/adapter-ws?label=${encodeURIComponent(hostname())}&v=${encodeURIComponent(VERSION)}&autonomousEnv=${encodeURIComponent(autonomousEnv)}`
    // `?machine=<id>` is the machine this daemon still believes it is. The backend uses it to tell a
    // REVOKED daemon — one whose machine was deleted while it was offline — apart from a first-time
    // pairing, and answers 403 instead of quietly minting a replacement machine. Guarded on shape
    // because in test mode the first constructor argument carries a token, not a machine id.
    const claim = /^[a-f0-9]{32}$/.test(machineId) ? `&machine=${encodeURIComponent(machineId)}` : ''
    this.url = (computerId ? `${base}&computer=${encodeURIComponent(computerId)}` : base) + claim
  }

  /** Live backend link state (`/api/status` + E2EE gating). */
  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  /** Signed out: the cloud link is never dialed in this process's life (a sign-in restarts it), so what
   *  was queued for it is dropped and nothing more is queued: every frame, a text_delta's among them,
   *  was sealed and queued for a link that never opens, two thousand deep. */
  serveThisComputerOnly(): void { this.thisComputerOnly = true; this.queue.length = 0 }
  /** True once the daemon serves this computer only: the gateway then seals nothing for the link. */
  servesThisComputerOnly(): boolean { return this.thisComputerOnly }

  connect(): void {
    if (this.closed || this.ws || this.connecting) return
    this.connecting = true
    void this.connectWithSession()
  }

  private async connectWithSession(): Promise<void> {
    let token: string
    try {
      token = this.testToken ?? await this.auth.accessToken()
    } catch (err) {
      this.connecting = false
      this.awaySince ??= Date.now()
      this.events.status(false)
      // Anything but a rejected refresh token (the backend down, another process refreshing) re-enters
      // the backoff: a flat second had every signed-in machine asking /api/auth/refresh once a second
      // for as long as the backend was away.
      // Nor does one SSO has stopped confirming ("sign in again"): it waits the longest, until the person signs in.
      const delay = err instanceof AuthSessionError && (err.code === 'INVALID_REFRESH' || err.code === 'SIGN_IN_AGAIN') ? MAX_DELAY_MS : reconnectDelay(this.attempts++)
      this.sayNotRenewed(err, delay)
      if (!this.closed) this.redialIn(delay)
      return
    }
    if (token !== this.refusedToken) this.notRenewed = null
    if (this.closed) { this.connecting = false; return }
    // `ws` waits forever by default, and the heartbeat below only starts on 'open' — so a TCP connection that came
    // up while the network was flapping but never got its upgrade answered sat in CONNECTING for hours,
    // `this.ws` set, every later connect() returning early, and the daemon reporting "cloud
    // reconnecting…" until someone restarted it.
    // On timeout `ws` emits 'error' ("Opening handshake has timed out") then 'close', which lands in
    // onGone below and re-enters the ordinary backoff — the same path a refused connection takes.
    const ws = new WebSocket(this.url, [token], { handshakeTimeout: this.dialTime.next() })
    const answers = watchAnswers(ws, PING_OVERDUE_MS, (lastHeardAt) => {
      if (this.ws === ws) console.log(`[backend] no answer for ${Math.round((Date.now() - lastHeardAt) / 1000)}s — terminating the link`)
    })
    this.ws = ws
    this.connecting = false

    ws.on('open', () => {
      this.openedAt = Date.now()
      // `harness start` waits for the marker (lib/daemonLaunch.ts); the URL names this computer's hostname.
      const away = this.awaySince === null ? '' : ` · back after ${Math.round(Math.max(0, Date.now() - this.awaySince) / 1000)}s`
      this.awaySince = null
      console.log(`[backend] connected · ${backendName(this.url)}${away}`)
      this.events.status(true)
      this.drainQueue()
      this.events.up()

      this.heartbeat = watchSocketLiveness(ws, {
        onIdle: (idleMs) => console.log(`[backend] no traffic for ${Math.round(idleMs / 1000)}s — terminating the link`),
        // Two different rules end the socket on a wake, and the trace has to tell them apart: a sleep
        // the backend cannot have waited through (>= BACKEND_IDLE_DEADLINE_MS), or a second forgiven
        // wake with nothing heard back. GENUINE_SLEEP_MS (180s) is above this deadline, so the length
        // alone decides which fired.
        onWake: (sleptMs, givingUp) => console.log(`[backend] woke after ${Math.round(sleptMs / 1000)}s asleep — ${!givingUp ? 're-probing the link' : sleptMs >= BACKEND_IDLE_DEADLINE_MS ? 'the backend has hung up, redialing' : 'no answer since the last wake, redialing'}`),
        peerGivesUpAfterMs: BACKEND_IDLE_DEADLINE_MS,
        onTick: () => answers.ticked(WS_HEARTBEAT_MS),
      })

      // App-level ping refreshes the backend's presence key (TTL 30s). The window's presence rides
      // the same tick — a fresh socket knows nothing about the window, so its first tick goes through.
      const windows = this.events.localClients()
      for (const surface of WINDOW_SURFACES) {
        this.lastAppPresenceUpAt[surface] = 0
        if (this.appOpenOwed[surface] && windows[surface] > 0) this.sendAppPresence('open', surface)
      }
      this.appPing = setInterval(() => {
        this.sendBestEffort({ t: 'ping' })
        const open = this.events.localClients()
        for (const surface of WINDOW_SURFACES) if (open[surface] > 0) this.sendAppPresence('ping', surface)
      }, APP_PING_MS)
    })

    ws.on('message', (raw, isBinary) => {
      if (isBinary) {
        const hop = decodeTerminalHop(new Uint8Array(raw as Buffer))
        if (hop?.direction === TerminalHopDirection.down) this.events.binary(hop.connId, hop.clientFrame)
        return
      }
      let env_: DownEnvelope
      try { env_ = JSON.parse(raw.toString()) as DownEnvelope } catch { return }
      if (env_.t === 'down' && env_.frame) {
        // A malformed/hostile down-frame (bad __e2e envelope, bad ephemeral key) can throw in the
        // pre-`try` part of the dispatch; the gateway contains it per connection. Hand it on.
        this.events.down(env_.frame, env_.connId ?? '')
      }
    })

    const onGone = (why: string): void => {
      if (this.ws !== ws) return
      this.ws = null
      this.awaySince ??= Date.now()
      if (this.openedAt && Date.now() - this.openedAt >= STABLE_MS) { this.attempts = 0; this.dialTime.lost() }
      this.openedAt = 0
      if (this.heartbeat) { this.heartbeat.stop(); this.heartbeat = null }
      if (this.appPing) { clearInterval(this.appPing); this.appPing = null }
      this.draining = false
      // A stopped link says nothing more: the backend closes it when this machine's next link connects, and its
      // "disconnected" would come after that one's "connected".
      if (this.stopping) { this.drained?.(); return }
      this.events.gone()
      this.events.status(false)
      if (this.closed) return
      // A 401 refresh owns the next connect (see the error handler below): no competing backoff timer,
      // or two sockets would race for the one machine claim.
      if (this.retryingAuth) { console.log(`[backend] disconnected (${why}) — refreshing the token before reconnecting`); return }
      const delay = reconnectDelay(this.attempts++)
      console.log(`[backend] disconnected (${why}) — retrying in ${Math.round(delay / 1000)}s (attempt ${this.attempts})`)
      this.redialIn(delay)
    }
    ws.on('close', (code) => onGone(`close ${code}`))
    ws.on('error', (err) => {
      const msg = err.message
      // A refused upgrade's HTTP status is a number in fixed words, and `harness start` tells a revoked sign-in, a busy
      // machine and a wrong backend apart by it (lib/daemonLaunch.ts connectFailure). Any other message can name the
      // backend's host, so the line carries the kind and that number alone.
      const status = Number(/^Unexpected server response: (\d{3})$/.exec(msg)?.[1])
      console.error(`[backend] socket error: ${errorKind(err)}${status ? ` · Unexpected server response: ${status}` : ''}`)
      // 401 on the upgrade = the access token was refused. Refresh it and come back; the socket is
      // torn down the ordinary way below (`ws.close()` → onGone: timers, status, streams), which is
      // what the previous shape skipped — it nulled `this.ws` first, so onGone returned at its first
      // line, status kept saying connected, and a refresh that failed for ANY reason (a network blip
      // included) wiped the SSO session. Only a refresh token the backend itself rejects means the
      // session is over; everything else is a transient and re-enters the backoff.
      if (/Unexpected server response: 401\b/.test(msg) && !this.retryingAuth) {
        this.retryingAuth = true
        this.refusedToken = token
        void this.auth.accessToken({ force: true, failedToken: token })
          .then(() => {
            this.retryingAuth = false
            this.notRenewed = null
            if (this.closed) return
            // onGone has normally run by now (the close lands long before a network round trip
            // returns); if this socket is somehow still ours, let go of it before dialing again.
            if (this.ws === ws) { this.ws = null; try { ws.terminate() } catch { /* ignore */ } }
            // The fresh token goes through the backoff like any other drop: a backend that refuses every
            // token while the refresh keeps succeeding (an auth outage) was redialed as fast as the
            // round trips allowed.
            const delay = reconnectDelay(this.attempts++)
            console.log(`[backend] token refreshed — retrying in ${Math.round(delay / 1000)}s (attempt ${this.attempts})`)
            this.redialIn(delay)
          })
          .catch((error: unknown) => {
            this.retryingAuth = false
            // No session to refresh, or a refresh token the backend rejects: the session is over.
            if (error instanceof AuthSessionError && (error.code === 'INVALID_REFRESH' || error.code === 'MISSING')) {
              this.sayNotRenewed(error)
              this.closed = true
              this.events.revoked()
              return
            }
            if (this.closed) return
            if (this.ws === ws) { this.ws = null; try { ws.terminate() } catch { /* ignore */ } }
            const delay = reconnectDelay(this.attempts++)
            this.sayNotRenewed(error, delay)
            this.redialIn(delay)
          })
      } else if (/Unexpected server response: 40[13]\b/.test(msg)) {
        this.closed = true
        this.events.revoked()
      }
      // 409 = another computer already holds this machine. Keep the SSO session; stop
      // retrying (the 40[13] regex above deliberately excludes 409, so without this it would loop).
      else if (/Unexpected server response: 409\b/.test(msg)) {
        this.closed = true
        this.events.busy()
      }
      try { ws.close() } catch { /* ignore */ }
    })
  }

  /** Say why the sign-in was not renewed, once for each change of reason, and one that comes back once in 10 minutes: the
   *  tries go on for as long as it lasts. With no [delay] the link stops here. A link stopped already says nothing. */
  private sayNotRenewed(error: unknown, delay?: number): void {
    const reason = renewalReason(error)
    if (this.closed || reason === this.notRenewed) return
    const now = Date.now()
    if (delay !== undefined && Math.abs(now - (this.reasonSaidAt.get(reason) ?? -Infinity)) < REASON_AGAIN_MS) return
    this.notRenewed = reason
    this.reasonSaidAt.set(reason, now)
    console.log(`[backend] sign-in not renewed (${reason})${delay === undefined ? '' : ` — next try in ${Math.round(delay / 1000)}s`}`)
  }

  private redialIn(delay: number): void {
    this.cancelRedial()
    this.redialTimer = setTimeout(() => { this.redialTimer = null; this.connect() }, delay)
  }

  /** Stop for good: no reconnect, whatever the socket does next (a `machine_revoked`). */
  close(): void { this.closed = true; this.cancelRedial() }

  private cancelRedial(): void {
    if (this.redialTimer) { clearTimeout(this.redialTimer); this.redialTimer = null }
  }

  /** Stop, once what is queued has gone out: the last answers before an update are behind other frames. With nothing
   *  queued, or no open socket to send it on, the link closes before this returns. */
  stop(): Promise<void> {
    return this.stopping ??= this.drainAndClose()
  }

  private async drainAndClose(): Promise<void> {
    this.close()
    if (this.heartbeat) this.heartbeat.stop()
    if (this.appPing) clearInterval(this.appPing)
    if (this.isConnected() && this.queue.length) {
      await new Promise<void>((resolve) => {
        const giveUp = setTimeout(resolve, DRAIN_WITHIN_MS)
        this.drained = () => { clearTimeout(giveUp); resolve() }
      })
    }
    if (this.queue.length) console.warn(`[backend] link stopped; dropped ${this.queue.length} queued frame(s)`)
    try { this.ws?.close() } catch { /* ignore */ }
    this.ws = null
  }

  /**
   * The desktop window is open on this computer: tell the backend, which turns it into the person's
   * `user_daily_presence` row. The window itself says nothing — its loopback socket IS the fact, so
   * this daemon reports it: `open` the moment a window registers, `ping` on the app-ping tick while any
   * window is attached, at most once per APP_PRESENCE_UP_MS. Best-effort and plaintext on purpose: it
   * is bookkeeping about the person, not data, and a daemon that is signed out (no backend dial) or
   * between reconnects simply drops it rather than queueing a stale "was open" behind real frames.
   * Returns whether a frame went up. Each surface is its own presence (the TUI is not the desktop app);
   * the desktop's frame carries no `surface`, exactly as before it existed.
   */
  sendAppPresence(kind: 'open' | 'ping', surface: WindowSurface = 'desktop'): boolean {
    const now = Date.now()
    if (kind === 'ping' && now - this.lastAppPresenceUpAt[surface] < APP_PRESENCE_UP_MS) return false
    const sent = this.sendBestEffort({
      t: 'up',
      webEligible: false,
      commanderEligible: false,
      // A TUI on Harness OS says so, and on which board. A backend from before these names counted any
      // name but `tui` as the desktop app: it is deployed first (adapterWs.ts TUI_SURFACES).
      frame: { type: 'app_presence', payload: surface === 'desktop' ? { kind } : { kind, surface: this.tuiPresence } },
    })
    if (sent) this.lastAppPresenceUpAt[surface] = now
    if (kind === 'open') this.appOpenOwed[surface] = !sent
    return sent
  }

  /** The last window of `surface` left before any link could hear it attach: nothing happened, as far
   *  as the backend is concerned, and a later link must not be told otherwise. */
  noLocalClients(surface: WindowSurface): void { this.appOpenOwed[surface] = false }

  enqueue(msg: OutboundEnvelope): void {
    if (this.thisComputerOnly) return
    const item: QueueItem = { id: this.nextQueueId++, data: JSON.stringify(msg), msg, attempts: 0 }
    if (this.queue.length >= QUEUE_MAX) this.dropOneQueued()
    if (this.queue.length >= QUEUE_MAX) {
      this.droppedSinceLog++
      this.logQueueDrops()
      return
    }
    this.queue.push(item)
    this.drainQueue()
  }

  sendBestEffort(msg: OutboundEnvelope): boolean {
    const data = JSON.stringify(msg)
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(data); return true } catch { /* ignore */ }
    }
    return false
  }

  /** A binary packet (a sealed terminal hop) on the open link; false when there is none. */
  sendBinary(packet: Uint8Array): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
    try { this.ws.send(packet); return true } catch { return false }
  }

  private drainQueue(): void {
    if (this.draining || !this.queue.length) return
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    const item = this.queue[0]
    this.draining = true
    try {
      ws.send(item.data, (err?: Error) => {
        if (this.ws !== ws) return
        if (err) {
          item.attempts++
          this.draining = false
          console.error(`[backend] queued send failed (id=${item.id}, attempts=${item.attempts}):`, errorKind(err))
          try { ws.close() } catch { /* ignore */ }
          this.drained?.()
          return
        }
        if (this.queue[0] === item) this.queue.shift()
        this.draining = false
        this.drainQueue()
        // Nothing went out after it: the queue is empty, or the socket takes no more.
        if (!this.draining) this.drained?.()
      })
    } catch (err) {
      item.attempts++
      this.draining = false
      console.error(`[backend] queued send threw (id=${item.id}, attempts=${item.attempts}):`, errorKind(err))
      try { ws.close() } catch { /* ignore */ }
    }
  }

  private dropOneQueued(): void {
    const idx = this.queue.findIndex((item) => !('targetConnId' in item.msg))
    const dropAt = idx >= 0 ? idx : 0
    if (this.queue.splice(dropAt, 1).length) {
      this.droppedSinceLog++
      this.logQueueDrops()
    }
  }

  private logQueueDrops(): void {
    if (this.droppedSinceLog === 1 || this.droppedSinceLog % 100 === 0) {
      console.warn(`[backend] outbound queue full; dropped ${this.droppedSinceLog} frame(s) so far`)
    }
  }
}
