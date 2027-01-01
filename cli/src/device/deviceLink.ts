// The daemon as a DEVICE on the backend's device plane, held on the dial's behalf.
//
// This is the only thing in the CLI that reaches a machine that is not this computer. It exists because
// the dial has no network of its own: everything it can ask for about another machine is asked here and
// answered back over the cable.
//
// ── WHAT THIS IS NOT ────────────────────────────────────────────────────────────────────────────────
// It is NOT the daemon's own backend socket. `BackendSocket` (/api/adapter-ws) holds the NODE role for
// this computer's machine and is the sole writer of its down-channel; this holds the COMMANDER role on
// somebody else's. Different endpoint, different role, different lifetime — and no conflict, because the
// backend keys hub clients by (machineId, kind).
//
// Three rules, each paid for:
//
//   1. THE LOCAL MACHINE NEVER COMES THROUGH HERE. Its agents are in this process. Routing them to a dial
//      plugged into this very computer via the cloud would add a round trip, a failure mode and an
//      audience, for nothing. `attach()` refuses it outright rather than trusting callers.
//
//   2. NEVER CLEAR THE AUTH SESSION. `BackendSocket.onRevoked` owns that decision. Two sockets racing to
//      wipe a session on the same 401 is a bug waiting for a bad afternoon; a dead DeviceLink must
//      degrade to "other machines unavailable" and leave the cabled machine working. It holds no session
//      either: its tokens come from the core's (`core.account.accessToken`), and its E2EE sessions are the
//      gateway's, which holds this machine's identity (`core.account.lane`, gateway/lane.ts).
//
//   3. LOG EVERY ERROR AND EVERY DROPPED FRAME. This feature's characteristic bug is SILENT EMPTINESS —
//      an RPC answered with an error nobody printed, a card arriving in a shape nobody recognised. All of
//      them render as "the carousel is empty", and none of them says so anywhere by default.
import { randomUUID } from 'node:crypto'

import WebSocket from 'ws'

import { backendName } from '../config/env.js'
import type { LaneSeal } from '../core/api.js'
import type { MachinePeer } from '../lib/e2ee/machinePeers.js'
import { isWrapped } from '../lib/relayFrames.js'
import { computerName } from '../lib/computerName.js'
import { DialTime, watchAnswers, type AnswerWatch } from '../lib/linkWatch.js'
import { codeOrLength, errorKind } from '../lib/log.js'
import { VERSION } from '../version.js'
import { LANE_SESSION_OVER, LANE_TOKEN_UNAVAILABLE } from '../cable/machineFleet.js'

/** One frame on the wire. The backend's own vocabulary, unchanged. */
export interface DeviceFrame {
  type?: string
  machineId?: string
  agentId?: string
  payload?: Record<string, unknown>
  [key: string]: unknown
}

const RPC_TIMEOUT_MS = 15_000
/**
 * What a select replaced by a select of another machine fails with, at once. Not "the machine did not answer": the
 * backend answers only the newest select on a socket, so the older one would otherwise wait out its 15 s and read as
 * a machine nobody could reach. Callers say nothing of it as a failure (deviceFleet.ts, cableHost.ts).
 */
export const SELECT_SUPERSEDED = 'SELECT_SUPERSEDED'
/** What a dial fails with when the lane was let go while its token was read (an unplug, the daemon stopping). */
const LET_GO = 'the lane was let go while it dialled'
/**
 * The token read's codes for a session that is over (authSession.ts AuthSessionError): signed out, a refresh the backend
 * refused, SSO asking for a new sign-in. Trying again cannot fix them; only UNAVAILABLE (a refresh lost to a blip) can.
 */
const SESSION_OVER = new Set(['MISSING', 'INVALID_REFRESH', 'SIGN_IN_AGAIN'])
/**
 * How long an agent list may take: a background read nobody is watching a spinner for, refreshed every few seconds
 * (fleetRouter.ts). Diego, 10-30: a slow but working Mac answered its lists 5 to 25 s after the 15 s every request had,
 * so each answer arrived with nobody waiting and the machine was counted dead (20 such answers in a day). A dead machine
 * is still found: two lists it never answers throw its session away (deviceFleet.ts).
 */
const LIST_TIMEOUT_MS = 45_000
/**
 * But not for a machine that has gone quiet: an agent list fails once nothing has been heard from its machine for this
 * long (and never before RPC_TIMEOUT_MS), unless the machine answers something while it waits. #2387's review: B's
 * daemon killed, and nothing tells this lane (the relay's list still says running), so a list to it was the only way to
 * learn it was gone, and at 45 s a turn sent meanwhile was lost instead of refused. A dead machine's last answer was the
 * list before, a few seconds before it died. Diego's slow Mac answered 5 to 25 s after the 15 s its requests then waited,
 * so 20 to 40 s after each was sent (#2381's log gives no spread beyond that): one answering past 30 s has a turn refused
 * for the few seconds until its answer lands, never lost, and keeps its tiles (#2395's security review 2 measured 31 to
 * 40 s answers: refused for 2 to 11 s per list).
 *
 * Only a machine under a sealed session can be heard from (onAlive). Any other (a cloud machine, whose requests the
 * backend answers) proves nothing either way, and its list keeps the full LIST_TIMEOUT_MS.
 */
const QUIET_MS = 30_000
const PING_EVERY_MS = 15_000
/** The backend pings this socket every 15 s (backend hub.ts): its ping this late is asked after. */
const QUIET_LANE_MS = 20_000
/** The ping of the watch is the one question here whose answer is sure to come, and somebody waits for what was asked. */
const PING_OVERDUE_MS = 6_000
const BASE_DELAY_MS = 1_000
const MAX_DELAY_MS = 30_000
/**
 * How long a socket stays up before its backoff starts again. One closed sooner (a refusal right after open, a subscribe
 * that failed) is no working lane: reset on open, its backoff stayed at a second and it dialled once a second for as
 * long as the backend kept closing it (#5597).
 */
const STEADY_MS = 10_000

/**
 * A machine's session is thrown away on the far side's word ("session unknown", a new epoch) at most this
 * often, and a session is started for frames nobody asked for at most this often. Both words come through
 * the relay, which end-to-end encryption does not trust: without a limit, repeating them would make every
 * frame cost a handshake. A far daemon restarting twice inside it is still caught by the next one.
 */
const RENEW_EVERY_MS = 30_000
/** After the far end refused this daemon's key, frames from it start no session for this long. */
const DENIED_QUIET_MS = 10 * 60_000
/** Frames held per machine while its session renews. The restart replay is a few dozen. */
const HELD_MAX = 64
/**
 * How long past the longest wait a held frame can meet: a renewal the per-machine limit holds back runs up to
 * RENEW_EVERY_MS later, and its hello may then take its whole timeout. A hold time of 30 s flat could expire
 * a frame held just after one renewal before the delayed one read it (security review 2 on #2356).
 */
const HELD_SLACK_MS = 10_000
/** And by size, in bytes as they came: the socket takes frames of any size, so a count alone would let a
 *  relay park megabytes. */
const HELD_MAX_BYTES = 2 * 1024 * 1024
/** How long a machine's linked-or-not answer is kept for frames arriving with no session (see `linked`). */
const PEER_CACHE_MS = 5_000
/** And for how many machines: the relay names the machine on every frame, so made-up ids must not grow it. */
const PEER_CACHE_MAX = 256
/** What the person sent each machine, kept under its session so a refusal can name what was not delivered. */
const SENT_KEPT = 32
/** A refusal with no counter names what was sealed this recently. */
const SENT_RECENT_MS = 60_000
/** The frames that carry what the person said or chose: a turn, a stop, an answer. */
const DELIVERABLE = new Set(['message', 'cancel', 'question_response'])
/** The error a request gets when its machine's session goes before the answer came: never asked again. */
export const SESSION_GONE = 'E2EE_SESSION_GONE'
/** What a sealed-only request to a machine with no pinned key fails with, before anything is sent (see `rpc`). */
export const NOT_LINKED = 'NOT_LINKED'
/** What a request fails with when the lane's socket is not open, nor opened within its time. */
export const NOT_CONNECTED = 'NOT_CONNECTED'
/** A failure that says itself in words, with the code that a log line may name (lib/log.ts errorKind). */
const coded = (message: string, code: 'REQUEST_TIMEOUT' | 'HELLO_TIMEOUT' | 'LANE_CLOSED'): Error => Object.assign(new Error(message), { code })

/** A turn, stop or answer that did not reach its machine, for the dial to say so (deviceFleet.ts). */
export interface Undelivered { machineId: string; type: string; agentId?: string; requestId?: string }

export type DeviceLinkStatus = 'idle' | 'connecting' | 'ready' | 'error'

export interface DeviceLinkOpts {
  /** The account's tokens, from the core (`core.account.accessToken`): one forced refresh after a 401. */
  auth: { accessToken(options?: { force?: boolean; failedToken?: string }): Promise<string> }
  backendWsBase: string
  computerId: string
  autonomousEnv: string
  /**
   * The E2EE session with each linked machine, held by the gateway under this daemon's own identity — the
   * same one `harness remote-password set`/`link connect` signs with (`core.account.lane`). The lane keeps
   * only whether each session is up.
   */
  seal: LaneSeal
  /** The pinned key for a machine, read FRESH: `harness link connect` runs as a separate process. */
  peer: (machineId: string) => MachinePeer | null
  /**
   * THIS computer's machineId, or '' before the daemon has resolved one.
   *
   * Needed because `multi_machine` attaches a commander to every machine INCLUDING this one, so this
   * socket is subscribed to its own node's cards. They are already delivered in-process; the copy that
   * comes back around through the cloud is dropped by machineId, and this is how it is recognised.
   */
  localMachineId: () => string

  log: (line: string) => void
  /** The clock, for the renewal limit. Tests only. */
  now?: () => number
  /** How long a hello waits for its welcome. Tests only; 15 s otherwise. */
  handshakeTimeoutMs?: number
  /** The per-machine limit on renewals and drops on another's word. Tests only; 30 s otherwise. */
  renewEveryMs?: number
  /**
   * How many dials are greeted on this computer, said in the hello so the account's other computers see a dial here
   * (#5597). None when absent.
   */
  dials?: () => number
}

/** The lane's side of a machine's E2EE session: whether it is up. Its keys are the gateway's. */
interface LaneSession { ready: boolean }

/** What the person sent one session of a machine: each frame with the counter it was sealed under. */
interface SentUnder { session: LaneSession; frames: Array<{ n: number | null; frame: DeviceFrame; at: number }> }

export class DeviceLink {
  private ws: WebSocket | null = null
  /** The socket's answers, watched: nothing else here notices a network that dropped. */
  private answers: AnswerWatch | null = null
  private readonly dialTime = new DialTime()
  private attached = ''
  private wanted = ''
  private attempts = 0
  /** When the lane's socket opened (`now`), or null with none open: whether it stayed up STEADY_MS. */
  private openedAt: number | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  /**
   * The dial in progress, from its token read to its socket opening. A caller meanwhile joins it: two dials at once
   * would read two tokens and open two sockets, and the one replaced would stay open with nobody to close it.
   */
  private dialing: Promise<void> | null = null
  private pingTimer: NodeJS.Timeout | null = null
  private state: DeviceLinkStatus = 'idle'
  /** The dial is plugged in, so this socket should exist even with no machine selected. */
  private heldOpen = false
  /** The account has a dial on another computer and this one posts its notices to it, so a socket should exist. */
  private sendHeld = false
  /** Whether the socket was opened send-only (`lane=send`): see `sendOnlyWanted`. */
  private sendOnly = false
  /** Each request in flight, with the machine it asked: a session that goes fails only that machine's. */
  private readonly pending = new Map<string, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; machineId: string; sealedOnly?: true }>()
  private readonly listeners = new Set<(frame: DeviceFrame) => void>()
  private readonly undeliveredListeners = new Set<(what: Undelivered) => void>()
  private readonly aliveListeners = new Set<(machineId: string) => void>()
  private readonly goneListeners = new Set<(machineId: string) => void>()
  private readonly openListeners = new Set<() => void>()
  /** Each request and session waiting for the lane's socket to open (`opened`): settled at once with an error by `stop`. */
  private readonly openWaits = new Set<(err?: Error) => void>()
  /**
   * The select in flight, for the machine it asked: settled when `machine_selected` or `machine_select_error` for that
   * machine lands, so callers can await the attach rather than poll for it. One at a time, because the backend answers
   * only the newest select on a socket (deviceWs.ts bindMachine): a second select of the same machine JOINS this one
   * (as `establish()` joins handshakes) and sends nothing, and a select of another machine replaces it, failing it with
   * SELECT_SUPERSEDED at once. Each timer clears only its own select.
   */
  private selecting: { machineId: string; done: Promise<void>; resolve: () => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | null = null
  /**
   * One session PER MACHINE, keyed by machineId.
   *
   * Only REMOTE machines (another computer running this same daemon) require one: a cloud machine's RPCs
   * are answered by the backend itself and its cards are plaintext, so there is nothing to establish and
   * nobody at the far end to establish it with.
   *
   * A MAP RATHER THAN A FIELD because the dial's carousel is no longer one machine's: it holds every
   * agent on every machine at once, so this daemon is talking to N far ends concurrently and each one
   * has its own key. Every frame in and out therefore has to say WHICH machine it belongs to before it
   * can be encrypted or read — which is exactly what the backend's outer `machineId` tag is for
   * (hub.ts deliverUpLocal tags every commander frame with it).
   */
  private readonly sessions = new Map<string, LaneSession>()
  private readonly cryptoWaiters = new Map<string, { resolve: () => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  /** In-flight handshakes, so N concurrent callers for one machine send exactly ONE hello. */
  private readonly handshakes = new Map<string, Promise<void>>()
  /**
   * What goes out and what comes in, each in the order it came. Sealing and opening are a round trip to the
   * gateway, and a frame that needs none must not overtake one that does: a turn's cards, or a reply and
   * the frame after it, would arrive out of order.
   */
  private outbound: Promise<void> = Promise.resolve()
  private inbound: Promise<void> = Promise.resolve()
  /**
   * Sealed frames from a machine that arrived while it had no session up, read once the next one is.
   *
   * THE RESTART REPLAY. A far daemon that comes back replays its agents and open questions at once, under
   * its new process's keys, before anything here knows it restarted. Dropped, those questions vanished
   * from the dial for good: the far side replays only when a commander joins, not when a session renews.
   */
  private readonly held = new Map<string, Array<{ frame: DeviceFrame; at: number; bytes: number }>>()
  /** When each machine's session was last thrown away on the far side's word, last started for a frame, and
   *  last dropped on an offline notice: each limited per machine (RENEW_EVERY_MS). */
  private readonly renewedAt = new Map<string, number>()
  private readonly startedAt = new Map<string, number>()
  private readonly offlineAt = new Map<string, number>()
  /** A renewal the limit deferred, per machine: run once the limit allows, if the same session is still in use. */
  private readonly renewLater = new Map<string, NodeJS.Timeout>()
  /** Whether each machine is linked, read for frames that arrive with no session; kept a few seconds. */
  private readonly linkedCache = new Map<string, { linked: boolean; at: number }>()
  /** When each machine was last heard from under its current session: a reply that proves it (`onAlive`), or its welcome
   *  to this daemon's hello. Gone with the session. One entry per machine this lane holds a session with. */
  private readonly heardAt = new Map<string, number>()
  /** What the person sent under each machine's current session, and under the one before it. */
  private readonly sent = new Map<string, SentUnder>()
  private readonly sentBefore = new Map<string, SentUnder>()
  private readonly now: () => number
  private readonly renewEvery: number
  /** How long a held frame is kept: longer than a delayed renewal and its hello together (HELD_SLACK_MS). */
  private readonly heldTtl: number

  constructor(private readonly opts: DeviceLinkOpts) {
    this.now = opts.now ?? Date.now
    this.renewEvery = opts.renewEveryMs ?? RENEW_EVERY_MS
    this.heldTtl = this.renewEvery + (opts.handshakeTimeoutMs ?? RPC_TIMEOUT_MS) + HELD_SLACK_MS
  }

  status(): DeviceLinkStatus { return this.state }
  get selectedMachine(): string { return this.attached }

  onFrame(cb: (frame: DeviceFrame) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  /**
   * Hear each machine that answered: a reply, waited for or not, that opened under that machine's current session with
   * the key it shares with this daemon alone. Proof the machine is up, however late it came (deviceFleet.ts). Never a
   * frame in the clear or under the machine's group key: the relay can write the one, and every commander of the
   * machine can seal the other. Returns how to stop hearing.
   */
  onAlive(cb: (machineId: string) => void): () => void {
    this.aliveListeners.add(cb)
    return () => this.aliveListeners.delete(cb)
  }

  /**
   * Hear each machine that went away: the backend said it went offline (within the per-machine limit on drops on its
   * word), or this lane's socket closed under its session. A turn to it now would be lost, not refused, until it answers
   * again (deviceFleet.ts). Returns how to stop hearing.
   */
  onGone(cb: (machineId: string) => void): () => void {
    this.goneListeners.add(cb)
    return () => this.goneListeners.delete(cb)
  }

  /** Hear each time the lane's socket opens, a reconnect's too: the machines its last socket's close said gone may be up
   *  (devices.ts). Returns how to stop hearing. */
  onOpen(cb: () => void): () => void {
    this.openListeners.add(cb)
    return () => this.openListeners.delete(cb)
  }

  /** Hear each turn, stop or answer that did not reach its machine. Returns how to stop hearing. */
  onUndelivered(cb: (what: Undelivered) => void): () => void {
    this.undeliveredListeners.add(cb)
    return () => this.undeliveredListeners.delete(cb)
  }

  /**
   * Open the socket WITHOUT attaching to any machine, and start watching the machine list.
   *
   * Connecting and attaching are different things, and the difference is the whole reason this can be
   * held for as long as the dial is plugged in. The backend's relay starts UNATTACHED: a commander client
   * is created by `machine_select`, or by `machines_watch` when a device advertises `multi_machine` —
   * which this one deliberately does not. So the socket costs presence and a live machine list, and
   * nothing else: no machine sees a commander, no daemon starts generating recap cards for a screen
   * nobody is looking at.
   */
  async online(): Promise<void> {
    this.heldOpen = true
    await this.connect()
    this.send({ type: 'machines_watch' })
  }

  /**
   * Hold a socket to post this computer's notices to the account's dials elsewhere, with no dial here (#5597).
   *
   * Send-only (`lane=send`): the backend makes it no device and no commander a node counts, so it costs no binding, no
   * presence and no recap stream from every machine, and its hello says no dial. A dial held here makes the lane full
   * (`online`), which carries the sends too; let go, the lane is send-only again while this hold remains (`release`).
   * It sends no `machines_watch`, so holding it again costs no frame: the backend sends a `multi_machine` socket its
   * machine list at its hello. Let go with no dial here, the socket goes.
   */
  async holdForSend(hold: boolean): Promise<void> {
    const was = this.sendHeld
    this.sendHeld = hold
    if (this.heldOpen || this.wanted) return
    if (hold) return this.connect()
    if (was) this.teardown('no longer held for sending')
  }

  /** The dials greeted here changed: a full socket says so in a fresh hello. A send-only one says none whatever. */
  dialsChanged(): void {
    if (this.ws?.readyState === WebSocket.OPEN && !this.sendOnly) this.deviceHello(false)
  }

  /** Dial if needed, then select `machineId`. Rejects with a plain Error the caller maps to a code. */
  async attach(machineId: string): Promise<void> {
    if (!machineId) throw new Error('no machine to attach to')
    this.wanted = machineId
    // Not while a select of another machine is in flight: the backend ends on that one unless this is sent after it.
    if (this.attached === machineId && !this.selecting && this.ws?.readyState === WebSocket.OPEN) return
    await this.connect()
    // Another attach came while this one waited for the socket: it is the newer choice, and this one sends nothing.
    if (this.wanted !== machineId) throw new Error(SELECT_SUPERSEDED)
    await this.select(machineId)
    await this.establish(machineId)
    // Again, because the handshake can take its whole 15 s with its select already settled, so a newer pick found nothing
    // to replace: this attach resolved, and the dial was told it had landed on a machine the person had left (Diego,
    // 11-02). The session it made is kept: the carousel holds this machine's agents whichever is selected.
    if (this.wanted !== machineId) throw new Error(SELECT_SUPERSEDED)
  }

  /**
   * Bring up the E2EE session for a machine that needs one, IF it does not already have a live one.
   *
   * The trust anchor is the PINNED key from `harness link connect`, never anything the backend hands over:
   * a key directory would make the relay the trust anchor, which is the exact property end-to-end
   * encryption exists to deny it.
   *
   * Idempotent and safe to call before every RPC: a machine whose session is already up returns without
   * a frame. That is what lets the caller stop tracking handshake state — the aggregated agent list talks
   * to whichever machines it needs, whenever it needs them, and each one is established on first use.
   */
  async establish(machineId: string): Promise<void> {
    if (!machineId) return
    if (this.sessions.get(machineId)?.ready) return
    // A second caller JOINS the first handshake rather than starting a rival one: two `e2e_hello`s for
    // the same machine race, and the welcome for the loser would resolve against a session that has
    // already been replaced in the map.
    const inflight = this.handshakes.get(machineId)
    if (inflight) return inflight
    const peer = this.opts.peer(machineId)
    if (!peer) return   // a cloud machine, or one whose RPCs the backend answers itself
    // A hello sent before the socket is open is lost, and the handshake waits out its time for nothing: asked as the lane
    // opens, it goes once it is, within the hello's own time, and every check is made again then.
    if (this.ws?.readyState !== WebSocket.OPEN) {
      await this.opened(this.opts.handshakeTimeoutMs ?? RPC_TIMEOUT_MS)
      return this.establish(machineId)
    }
    const session: LaneSession = { ready: false }
    this.sessions.set(machineId, session)
    const handshake = new Promise<void>((resolve, reject) => {
      // Unanswered (or answered only with welcomes that do not verify — see onWelcome): the session that
      // never came up is let go here and at the gateway, with whatever was held for it.
      const timer = setTimeout(() => {
        if (this.sessions.get(machineId) === session) { this.failCrypto(machineId, coded('the machine did not answer the E2EE hello', 'HELLO_TIMEOUT')); return }
        this.cryptoWaiters.delete(machineId)
        reject(coded('the machine did not answer the E2EE hello', 'HELLO_TIMEOUT'))
      }, this.opts.handshakeTimeoutMs ?? RPC_TIMEOUT_MS)
      this.cryptoWaiters.set(machineId, { resolve, reject, timer })
      // The gateway starts the session and words the hello. It goes in clear AND tagged: the backend routes
      // a device frame by its outer machineId, so without the tag the handshake for a background machine
      // would be delivered to the active one. A session given up meanwhile (the socket closed, a reset)
      // sends nothing, and a gateway that cannot start one fails only this one.
      this.opts.seal.hello(machineId, peer.pub).then(
        (hello) => { if (this.sessions.get(machineId) === session) this.send({ ...(hello as DeviceFrame), machineId }) },
        (err: unknown) => {
          if (this.sessions.get(machineId) === session) this.failCrypto(machineId, err instanceof Error ? err : new Error(String(err)))
        },
      )
    }).finally(() => { this.handshakes.delete(machineId) })
    this.handshakes.set(machineId, handshake)
    await handshake
    this.opts.log(`device: e2e session ready ${machineId}`)
  }



  /** Let go of whatever is attached. The socket is closed: nothing else on it is being watched. */
  /** Detach from the machine but KEEP the socket: the dial is still plugged in. */
  detach(): void {
    this.wanted = ''
    this.attached = ''
    if (this.ws?.readyState === WebSocket.OPEN) this.send({ type: 'machine_deselect' })
  }

  /**
   * Throw away a machine's E2EE session so the next call handshakes a new one.
   *
   * A SESSION OUTLIVES THE MACHINE THAT AGREED TO IT. `establish()` returns instantly for any session in
   * this map, and nothing in the map notices that the far end stopped answering — so once a machine goes
   * away mid-session, every request to it is encrypted, sent, and waits out its timeout, forever. Measured
   * on the desk: eight minutes of `agents_list timed out` every twenty seconds, with no attempt to rebuild
   * anything, until an unrelated daemon restart cleared the map and the very first call afterwards worked.
   *
   * Deliberately NOT `failCrypto`: that rejects an in-flight handshake, and a handshake in flight is the
   * repair already happening. Returns whether there was anything to drop, so the caller can say so.
   */
  resetSession(machineId: string): boolean {
    if (!machineId || this.handshakes.has(machineId)) return false
    if (!this.sessions.has(machineId)) return false
    this.retire(machineId)
    this.sessions.delete(machineId)
    this.heardAt.delete(machineId)
    this.opts.seal.drop(machineId)
    return true
  }

  /**
   * A machine's session is gone, on the far side's word or the backend's: drop it here and at the gateway,
   * and fail at once every request still waiting on that machine (and only that machine). Their answers
   * would come under a session nobody holds any more, so each would otherwise wait out its 15 seconds, and
   * the agents list would read as empty meanwhile. A handshake in flight is the repair already under way
   * and is left alone, with what is held for it — an offline notice too: the hello is answered when the
   * machine is back, or times out (security review 2 on #2356: the notice can be the relay's).
   */
  private sessionGone(machineId: string): void {
    if (this.handshakes.has(machineId)) {
      // The repair already under way.
    } else if (this.sessions.has(machineId)) {
      this.retire(machineId)
      this.sessions.delete(machineId)
      this.heardAt.delete(machineId)
      this.opts.seal.drop(machineId)
    }
    this.failWaiting(machineId)
  }

  /** Fail at once every request still waiting on [machineId], and only that machine's, as its session is gone. */
  private failWaiting(machineId: string): void {
    for (const [requestId, waiter] of [...this.pending]) {
      if (waiter.machineId !== machineId) continue
      this.pending.delete(requestId)
      clearTimeout(waiter.timer)
      waiter.reject(new Error(SESSION_GONE))
    }
  }

  /** The backend says a machine went offline: its session goes, at most once per machine per RENEW_EVERY_MS. */
  private wentOffline(machineId: string): void {
    if (!this.sessions.has(machineId) && !this.hasPending(machineId)) return
    if (!this.allow(this.offlineAt, machineId)) {
      this.opts.log(`device: ${machineId} reported offline again moments after the last — its session is kept`)
      return
    }
    this.sessionGone(machineId)
    for (const cb of this.goneListeners) cb(machineId)
  }

  private hasPending(machineId: string): boolean {
    for (const waiter of this.pending.values()) if (waiter.machineId === machineId) return true
    return false
  }

  /** What was sent under a machine's session, kept as "the one before" once that session goes. */
  private retire(machineId: string): void {
    const current = this.sent.get(machineId)
    if (current) this.sentBefore.set(machineId, current)
    this.sent.delete(machineId)
  }

  /** Whether the far side's word may throw away a machine's session now — see RENEW_EVERY_MS. */
  private mayRenew(machineId: string): boolean {
    return this.allow(this.renewedAt, machineId)
  }

  private allow(at: Map<string, number>, machineId: string): boolean {
    const now = this.now()
    const last = at.get(machineId)
    if (last !== undefined && now - last < this.renewEvery) return false
    at.set(machineId, now)
    return true
  }

  private undelivered(machineId: string, frame: DeviceFrame): void {
    const payload = (frame.payload ?? {}) as Record<string, unknown>
    const what: Undelivered = {
      machineId,
      type: String(frame.type ?? ''),
      ...(typeof payload.agentId === 'string' ? { agentId: payload.agentId } : {}),
      ...(typeof payload.requestId === 'string' ? { requestId: payload.requestId } : {}),
    }
    this.opts.log(`device: ${what.type} for ${machineId} was not delivered`)
    for (const cb of this.undeliveredListeners) cb(what)
  }

  release(): void {
    this.wanted = ''
    this.heldOpen = false
    this.attached = ''
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.send({ type: 'machine_deselect' })
    }
    this.teardown('released')
    // The account's dial elsewhere still gets this computer's notices: the lane comes back send-only, saying no dial.
    if (this.sendHeld) this.reconnect()
  }

  stop(): void {
    this.wanted = ''
    this.heldOpen = false
    this.sendHeld = false
    this.teardown('daemon stopping')
    // No socket opens after this: what waits for one fails now, not at the end of its time.
    for (const settle of [...this.openWaits]) settle(new Error(NOT_CONNECTED))
  }

  /** Fire-and-forget. Dropped with a line rather than thrown: a turn is not worth an unhandled rejection. */
  send(frame: DeviceFrame): void {
    this.enqueue(frame, false)
  }

  /** `deliverable`: the frame carries what the person said or chose, so a loss is reported, never silent. */
  private enqueue(frame: DeviceFrame, deliverable: boolean): void {
    const { ws, answers } = this
    if (ws?.readyState !== WebSocket.OPEN) {
      this.opts.log(`device: dropped ${frame.type ?? '?'} — no link`)
      if (deliverable) this.undelivered(frame.machineId || this.attached, frame)
      return
    }
    // Wrapped only once THAT MACHINE's session is up. `e2e_*` frames are the handshake itself and must go
    // in clear, or the far end would need the key to learn the key.
    //
    // The key is picked by the frame's own `machineId`, falling back to the attached machine for the
    // frames that predate multi-machine (machine_select, ping). Encrypting with the wrong machine's key
    // is the one failure here that looks like nothing at all: the far end drops it silently.
    //
    // Decided now, as the frame is handed over; sealed by the gateway in turn, and sent in the order handed.
    const machineId = frame.machineId || this.attached
    const session = this.sessions.get(machineId)
    const sealing = !!session?.ready && !String(frame.type ?? '').startsWith('e2e_')
    this.outbound = this.outbound.then(async () => {
      let out = frame
      if (sealing) {
        const sealed = await this.opts.seal.seal(machineId, frame as Record<string, unknown>).catch((): { lost: true } => ({ lost: true }))
        // Never the frame as it came: the gateway restarted under this session (or is not there), so the
        // frame goes nowhere and the next call to that machine starts a session again.
        if ('lost' in sealed) {
          this.forget(machineId, session)
          this.opts.log(`device: dropped ${frame.type ?? '?'} for ${machineId} — its E2EE session is gone`)
          if (deliverable) this.undelivered(machineId, frame)
          return
        }
        out = sealed.frame as DeviceFrame
      }
      // The socket it was handed for: one closed meanwhile takes it with it, never the next connection.
      if (ws.readyState !== WebSocket.OPEN) {
        this.opts.log(`device: dropped ${frame.type ?? '?'} — no link`)
        if (deliverable) this.undelivered(machineId, frame)
        return
      }
      if (sealing && deliverable && session) this.noteSent(machineId, session, frame, out)
      try { ws.send(JSON.stringify(out)) } catch (err) {
        this.opts.log(`device: send ${frame.type ?? '?'} failed (${errorKind(err)})`)
        return
      }
      // The lane's own ping has no answer.
      if (frame.type !== 'ping') answers?.asked()
    })
  }

  /** A session the gateway no longer holds (it restarted): forgotten here too, so the next call starts one. */
  private forget(machineId: string, session: LaneSession | undefined): void {
    if (session && this.sessions.get(machineId) === session && !this.handshakes.has(machineId)) {
      this.retire(machineId)
      this.sessions.delete(machineId)
    }
  }

  /** Keep a turn, stop or answer with the counter it went under, so a refusal of that counter can name it. */
  private noteSent(machineId: string, session: LaneSession, frame: DeviceFrame, sealed: DeviceFrame): void {
    let under = this.sent.get(machineId)
    if (under?.session !== session) {
      // Sealed under a session already replaced here: what it says belongs to that one, which is gone.
      if (this.sessions.get(machineId) !== session) return
      under = { session, frames: [] }
      this.sent.set(machineId, under)
    }
    const n = (sealed.payload as { __e2e?: { n?: unknown } } | undefined)?.__e2e?.n
    under.frames.push({ n: typeof n === 'number' ? n : null, frame, at: this.now() })
    if (under.frames.length > SENT_KEPT) under.frames.shift()
  }

  /**
   * The far end could not open what was sealed under `under`'s session from counter `n` on: it has no session
   * for this connection, so it opened NONE of them, and each turn, stop or answer among them is reported.
   * Reported, never sent again: the refusal is a clear frame that comes through the relay, and re-sending on
   * its word would let the relay replay a person's turn into a fresh session — a turn run twice.
   */
  private refused(machineId: string, under: SentUnder | undefined, n: number | null): void {
    if (!under) return
    const now = this.now()
    const lost = under.frames.filter((sent) => (n === null ? now - sent.at <= SENT_RECENT_MS : sent.n !== null && sent.n >= n))
    under.frames = under.frames.filter((sent) => !lost.includes(sent))
    for (const sent of lost) this.undelivered(machineId, sent.frame)
  }

  /** The lane is given up, having said nothing since [lastHeardAt]: what the person sent meanwhile may have gone with the
   *  network, and is said so, as `refused` says it. Never sent again: some of it may have arrived. */
  private onSilent(lastHeardAt: number): void {
    this.opts.log(`device: no answer for ${Math.round((this.now() - lastHeardAt) / 1000)}s — terminating the lane`)
    for (const sent of [this.sentBefore, this.sent]) {
      for (const [machineId, under] of sent) {
        for (const { at, frame } of under.frames) if (at >= lastHeardAt) this.undelivered(machineId, frame)
      }
    }
  }

  /**
   * Fire-and-forget for a frame carrying what the person said or chose — a turn, an answer, a stop.
   *
   * NEVER IN THE CLEAR TO A LINKED MACHINE. `send()` falls back to plaintext while a session is down, and
   * the far daemon refuses anything from the relay it cannot open. So this handshakes first and drops the
   * frame, with a line, if there is still no session. A machine with no pinned peer is one the backend
   * runs itself, where there is no daemon to seal for and plaintext is the only form it reads.
   */
  async sendSealed(frame: DeviceFrame & { machineId: string }): Promise<void> {
    const deliverable = DELIVERABLE.has(String(frame.type ?? ''))
    try { await this.establish(frame.machineId) } catch (err) {
      this.opts.log(`device: dropped ${frame.type ?? '?'} for ${frame.machineId} — ${errorKind(err)}`)
      if (deliverable) this.undelivered(frame.machineId, frame)
      return
    }
    if (this.opts.peer(frame.machineId) && !this.sessions.get(frame.machineId)?.ready) {
      this.opts.log(`device: dropped ${frame.type ?? '?'} for ${frame.machineId} — no E2EE session`)
      if (deliverable) this.undelivered(frame.machineId, frame)
      return
    }
    this.enqueue(frame, deliverable)
  }

  /**
   * One request/response, correlated by `requestId`. Rejects on timeout or an `error` in the reply. Asked before the
   * lane's socket is open, it waits for it within its own time (`opened`).
   *
   * `machineId` names the machine to ask; omitted means the attached one. Passing it is what makes an RPC
   * to a machine the dial is not currently rendering possible at all — the backend routes a device frame
   * by its outer tag and answers from that machine's node.
   *
   * `sealedOnly`, for what another computer of the account must be able to trust (a notice and its take, #5597): sent
   * to a linked machine or to nobody, as a machine with no pinned key would get it in the clear (`send`), and answered
   * only by a reply that machine sealed for this daemon alone. The relay can write a reply in the clear, and every
   * commander of the machine can seal one under its group key: either would say a dial took a card it never saw.
   * `timeoutMs` replaces the 15 s wait.
   */
  async rpc(type: string, payload: Record<string, unknown> = {}, machineId = '', options: { sealedOnly?: true; timeoutMs?: number } = {}): Promise<Record<string, unknown>> {
    if (options.sealedOnly && !this.opts.peer(machineId)) throw new Error(NOT_LINKED)
    const timeoutMs = options.timeoutMs ?? (type === 'agents_list' ? LIST_TIMEOUT_MS : RPC_TIMEOUT_MS)
    // What the socket's opening took is the request's own time too; the handshake below has a time of its own.
    const waitMs = timeoutMs - await this.opened(timeoutMs)
    if (waitMs <= 0) throw new Error(NOT_CONNECTED)
    if (machineId) await this.establish(machineId)
    // Never in the clear to a linked machine: `send()` seals only for a session that is up, and one can go
    // between the handshake and here (a refusal, an offline notice, a pin made meanwhile). Decided in the
    // same step as the send below, so nothing can change in between. A sealed-only request needs the session
    // whatever the pin says now: one unpaired during the handshake would otherwise go in the clear.
    if (machineId && (options.sealedOnly || this.opts.peer(machineId)) && !this.sessions.get(machineId)?.ready) throw new Error(SESSION_GONE)
    const requestId = randomUUID()

    const target = machineId || this.attached
    // A list to a machine already quiet fails as soon as it has been quiet QUIET_MS; one heard from meanwhile waits on.
    const heard = this.heardAt.get(target)
    const quietMs = type === 'agents_list' && this.sessions.get(target)?.ready ? Math.ceil(Math.max(RPC_TIMEOUT_MS, (heard ?? -Infinity) + QUIET_MS - this.now())) : waitMs
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timedOut = (afterMs: number): void => {
        this.pending.delete(requestId)
        this.opts.log(`device: ${type} timed out after ${afterMs} ms`)
        reject(coded(`${type} timed out`, 'REQUEST_TIMEOUT'))
      }
      const quiet = (): void => {
        const since = this.heardAt.get(target)
        if (since === undefined || since === heard) return timedOut(quietMs)
        const waiter = this.pending.get(requestId)
        if (waiter) waiter.timer = setTimeout(() => timedOut(waitMs), waitMs - quietMs)
      }
      const timer = quietMs < waitMs ? setTimeout(quiet, quietMs) : setTimeout(() => timedOut(waitMs), waitMs)
      this.pending.set(requestId, { resolve, reject, timer, machineId: target, ...(options.sealedOnly ? { sealedOnly: true as const } : {}) })
      this.send(machineId ? { type, machineId, payload: { ...payload, requestId } } : { type, payload: { ...payload, requestId } })

    })
  }

  // ── connection ──────────────────────────────────────────────────────────────────────────────────

  /**
   * The lane's socket open: at once when it is, else at its next opening, waited [ms] at most: heard, never polled. A
   * dial's attach syncs the account's other computers just before the cable host asks for the lane, and a send-only lane
   * is held as its sessions are started: failed then, a sync waited a minute for its next try. NOT_CONNECTED with no
   * socket open in time. Says how long [ms] it waited: 0 for a socket already open, with no clock read, as two reads
   * around no wait can straddle a millisecond and take it off a request's time (#5848).
   */
  private opened(ms: number): Promise<number> {
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve(0)
    const from = this.now()
    return new Promise<number>((resolve, reject) => {
      const settle = (err?: Error): void => {
        clearTimeout(timer)
        unheard()
        this.openWaits.delete(settle)
        if (err) reject(err); else resolve(this.now() - from)
      }
      const timer = setTimeout(() => settle(new Error(NOT_CONNECTED)), ms)
      const unheard = this.onOpen(() => settle())
      this.openWaits.add(settle)
    })
  }

  /**
   * A socket of the kind the lane is held for now. A dial under way is joined first: it opens the kind asked for when
   * its token came back (`open`), and a hold may have changed since. One of the other kind is replaced: a send-only
   * socket cannot carry a dial (no node counts it, its hello says none), and a full one left with only the send hold
   * would keep its dial's place and every machine's recap stream.
   */
  private async connect(): Promise<void> {
    while (this.dialing) {
      try { await this.dialing } catch (error) {
        // Let go before it opened, as the hold it was for ended: nothing tries that one again, so this one dials for itself.
        // One that failed otherwise has its next try set (onClose), or its code tells the caller to try.
        const isLetGo = !this.ws && !this.reconnectTimer && this.state !== 'error' && (error as { code?: unknown }).code === undefined
        if (!isLetGo || !this.wantsLane()) throw error
      }
    }
    if (this.ws?.readyState === WebSocket.OPEN) {
      if (this.sendOnly === this.sendOnlyWanted()) return
      this.opts.log(this.sendOnly ? 'device: the lane is wanted full — dialling again' : 'device: the lane is wanted for sending only — dialling again')
      this.teardown('the lane changed kind')
    }
    const dialing: Promise<void> = this.dial().finally(() => { if (this.dialing === dialing) this.dialing = null })
    this.dialing = dialing
    return dialing
  }

  /** Whether anything holds the lane: a machine selected, a dial plugged in, or this computer's notices to send. */
  private wantsLane(): boolean {
    return !!this.wanted || this.heldOpen || this.sendHeld
  }

  /** Send-only while the send hold is all that holds the lane: a dial plugged in or a machine selected needs it full. */
  private sendOnlyWanted(): boolean {
    return this.sendHeld && !this.heldOpen && !this.wanted
  }

  private async dial(): Promise<void> {
    // A socket still closing (its close event not yet fired) is torn down here, before the next one replaces it: its
    // close is ignored once it is not the lane's socket (open()), so nothing else would end its sessions, fail what
    // waits on it, or stop its ping, and the next socket would start with all of it (review 2 on #2402).
    if (this.ws) {
      this.opts.log(`device: the socket is still closing — tearing it down before the next one`)
      this.teardown('socket closed while closing')
    }
    this.state = 'connecting'
    const base = this.opts.backendWsBase.replace(/\/$/, '')
    const url = `${base}/api/device-ws?computer=${encodeURIComponent(this.opts.computerId)}`
      // The backend names a new device binding with it once, as resolve-computer names a new machine.
      + `&label=${encodeURIComponent(await computerName())}`
      + `&autonomousEnv=${encodeURIComponent(this.opts.autonomousEnv)}`

    let token = await this.readToken()
    this.opts.log(`device: connecting → ${backendName(base)}`)
    try {
      await this.open(url, token)
    } catch (err) {
      // Exactly ONE forced refresh, and only for a 401. Anything else is not a token problem, and a
      // refresh loop against a backend that is simply down burns the refresh token for nothing.
      if (!/401/.test(String((err as Error).message))) throw err
      token = await this.readToken({ force: true, failedToken: token })
      await this.open(url, token)
    }
  }

  /**
   * The token for the next socket, read before that socket exists. A read that throws (a refresh lost to the same
   * network blip, as UNAVAILABLE) leaves no socket, so no close event follows to reset the lane or schedule the next
   * try: the lane goes back to idle here, and the caller retries (reconnectLater, cableHost). A lane let go while the
   * read was out (the dial unplugged, the daemon stopping) opens nothing with the token it got.
   */
  private async readToken(options?: { force: true; failedToken: string }): Promise<string> {
    let token: string
    try {
      token = await (options ? this.opts.auth.accessToken(options) : this.opts.auth.accessToken())
    } catch (err) {
      this.noSocket()
      const message = err instanceof Error ? err.message : String(err)
      // As a 4401 after the one refresh (onClose): stop, and let the cabled machine carry on. Retrying a session that
      // is over would read for nothing every 30 s until someone signs in again.
      if (!this.ws && SESSION_OVER.has(String((err as { code?: unknown }).code))) {
        this.state = 'error'
        this.opts.log('device: not signed in — other machines are unavailable until the next sign-in')
        throw Object.assign(new Error(message), { code: LANE_SESSION_OVER })
      }
      // The caller retries this one (machineFleet.ts), unless the lane's own reconnect is already set: after a 401 the
      // socket that failed scheduled it (onClose), and a second loop would dial twice per backoff.
      throw Object.assign(new Error(message), this.reconnectTimer ? {} : { code: LANE_TOKEN_UNAVAILABLE })
    }
    if (!this.wantsLane()) {
      this.noSocket()
      throw new Error(LET_GO)
    }
    return token
  }

  /** No socket came of this dial: idle, not connecting forever. One that did exist reset it already (teardown). */
  private noSocket(): void {
    if (!this.ws && this.state === 'connecting') this.state = 'idle'
  }

  private open(url: string, token: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const sendOnly = this.sendOnlyWanted()
      const ws = new WebSocket(sendOnly ? `${url}&lane=send` : url, [token], { handshakeTimeout: this.dialTime.next() })
      this.ws = ws
      this.answers = watchAnswers(ws, PING_OVERDUE_MS, (lastHeardAt) => this.onSilent(lastHeardAt))
      this.sendOnly = sendOnly
      const onError = (err: Error): void => { cleanup(); reject(err) }
      const onOpen = (): void => {
        cleanup()
        this.openedAt = this.now()
        this.state = 'ready'
        // `e2ee_data` says this side can decrypt an encrypted `*_result` — which it can, through the
        // gateway's session (gateway/lane.ts). Advertising it before that was true would turn a clean
        // E2EE_REQUIRED error into a hang, which is why it went in only once the session did.
        //
        // `multi_machine` is what makes the dial's carousel span machines: the backend then holds a
        // commander client on EVERY machine at once, so each one's node runs its recap and every frame
        // it sends arrives tagged with its machineId. Without it only the selected machine is attached
        // and an RPC aimed at any other is answered by the wrong node.
        //
        // It also attaches a commander to THIS computer's own machine, which is the reason it was held
        // back before. Two guards make that harmless: the local machine's own cards are dropped on
        // arrival (see onMessage), and nothing local is ever ASKED for over this lane — cableHost reads
        // this computer's agents in-process, exactly as it did.
        this.deviceHello(sendOnly)
        this.armPing()
        for (const cb of this.openListeners) cb()
        resolve()
      }
      const cleanup = (): void => {
        ws.off('error', onError)
        ws.off('open', onOpen)
      }
      ws.once('error', onError)
      ws.once('open', onOpen)
      ws.on('message', (raw) => {
        this.inbound = this.inbound.then(() => this.onMessage(raw)).catch((err: unknown) => {
          this.opts.log(`device: a frame could not be read (${errorKind(err)})`)
        })
      })
      // Only while it is still the lane's socket. One closed on purpose (teardown: an unplug, a revoke) closes a moment
      // later, when a new socket may already be up; read then, it tore the new one down (a fast replug failed once).
      ws.on('close', (code) => {
        if (this.ws === ws) this.onClose(code)
        else this.opts.log(`device: an earlier socket closed (${code}) — not the lane's any more`)
      })
    })
  }

  /**
   * The CLI's version is not firmware; the backend stores it as `cliVersion`
   * (docs/plans/2026-11-27-cli-version-field-design.md). `dials` is how many dials are greeted here; a send-only socket
   * says none, as it holds no dial's place.
   */
  private deviceHello(sendOnly: boolean): void {
    this.send({
      type: 'device_hello',
      payload: { chip: 'harness-cli', cliVersion: VERSION, caps: ['e2ee_data', 'multi_machine'], dials: sendOnly ? 0 : this.opts.dials?.() ?? 0 },
    })
  }

  private select(machineId: string): Promise<void> {
    const current = this.selecting
    if (current?.machineId === machineId) return current.done
    if (current) {
      this.opts.log(`device: machine_select ${current.machineId} replaced by ${machineId}`)
      this.settleSelect(new Error(SELECT_SUPERSEDED))
    }
    let resolve!: () => void
    let reject!: (e: Error) => void
    const done = new Promise<void>((res, rej) => { resolve = res; reject = rej })
    const entry = {
      machineId, done, resolve, reject,
      timer: setTimeout(() => {
        if (this.selecting === entry) this.selecting = null
        reject(new Error('the machine did not answer'))
      }, RPC_TIMEOUT_MS),
    }
    this.selecting = entry
    this.send({ type: 'machine_select', payload: { machineId } })
    return done
  }

  /** Settle the select in flight, if any: resolved, or failed with [err]. */
  private settleSelect(err?: Error): void {
    const entry = this.selecting
    if (!entry) return
    this.selecting = null
    clearTimeout(entry.timer)
    if (err) entry.reject(err)
    else entry.resolve()
  }

  /**
   * Whether an answer to a select is the one in flight's. It names the machine it answers; one for another machine is
   * the answer to a select already replaced (sent before the backend read the newer one), and settles nothing. One
   * that names none, from a backend older than the name, is taken as the select in flight's, as before.
   */
  private answersSelect(type: string, machineId: string): boolean {
    if (!this.selecting) return false
    if (!machineId || machineId === this.selecting.machineId) return true
    this.opts.log(`device: ${type} ${machineId} for a select no longer waited on — the one in flight is ${this.selecting.machineId}`)
    return false
  }

  /**
   * A welcome is read only while this daemon's hello for that machine waits for one.
   *
   * The relay can send any frame, including a replayed old welcome or garbage. Read against a session that
   * is up, one that did not verify used to throw the session away — and with it, after this lane began
   * holding frames, the restart replay — with no limit and no line (security review 1 on #2356: three
   * forged welcomes in 30 s cost three drops and four hellos). So one with no hello waiting is ignored, and
   * one that does not verify is ignored too: the hello waits on for the real one, or times out.
   */
  private async onWelcome(machineId: string, payload: Record<string, unknown>): Promise<void> {
    const session = this.sessions.get(machineId)
    if (!session || session.ready || !this.cryptoWaiters.has(machineId)) {
      this.opts.log(`device: ignored an e2e_welcome from ${machineId || '?'} — no hello of this daemon is waiting for one`)
      return
    }
    const welcomed = await this.opts.seal.welcome(machineId, payload).catch(() => false)
    // Given up while the gateway read it (the socket closed, a reset): a newer session is not this one's.
    if (this.sessions.get(machineId) !== session) return
    if (!welcomed) {
      this.opts.log(`device: ignored an e2e_welcome from ${machineId} that does not verify — still waiting for the hello's own`)
      return
    }
    session.ready = true
    this.heardAt.set(machineId, this.now())
    const waiter = this.cryptoWaiters.get(machineId)
    if (waiter) { clearTimeout(waiter.timer); this.cryptoWaiters.delete(machineId); waiter.resolve() }
    // Inside the inbound queue, so what was held is read before anything that came after the welcome.
    await this.drain(machineId, session)
  }

  private failCrypto(machineId: string, err: Error): void {
    if (this.sessions.get(machineId)) this.retire(machineId)
    this.heardAt.delete(machineId)
    if (this.sessions.delete(machineId)) this.opts.seal.drop(machineId)
    this.drop(machineId, 'its session could not be made')
    const waiter = this.cryptoWaiters.get(machineId)
    if (waiter) { clearTimeout(waiter.timer); this.cryptoWaiters.delete(machineId); waiter.reject(err) }
  }

  /**
   * Keep a sealed frame from a machine with no session up, and start one for it unless one is on its way.
   * `renewing`: the caller just threw the old session away for it, which was already limited.
   */
  private hold(machineId: string, frame: DeviceFrame, bytes: number, start: 'now' | 'limited' | 'never'): void {
    // Past their time first: a machine that starts no hello (denied, or limited) would otherwise keep them,
    // and the count and size caps would stay full of frames nobody will read.
    const now = this.now()
    const held = this.held.get(machineId) ?? []
    const list = held.filter((h) => now - h.at <= this.heldTtl)
    if (list.length < held.length) this.opts.log(`device: ${held.length - list.length} held frame(s) from ${machineId} waited too long — dropped`)
    const total = list.reduce((sum, h) => sum + h.bytes, 0)
    if (list.length >= HELD_MAX) {
      this.opts.log(`device: held too many frames for ${machineId} while its session renews — dropped ${frame.type ?? '?'}`)
    } else if (total + bytes > HELD_MAX_BYTES) {
      this.opts.log(`device: held too much for ${machineId} while its session renews — dropped ${frame.type ?? '?'} (${bytes} bytes)`)
    } else {
      list.push({ frame, at: now, bytes })
    }
    if (list.length) this.held.set(machineId, list)
    else this.held.delete(machineId)
    if (start === 'never' || this.handshakes.has(machineId)) return
    if (start === 'limited' && !this.allow(this.startedAt, machineId)) return
    // Not awaited: its welcome comes through the very inbound queue this is running in.
    void this.establish(machineId).catch((err: unknown) => {
      this.opts.log(`device: could not renew the E2EE session with ${machineId} (${errorKind(err)})`)
    })
  }

  /** Read what was held for a machine under the session that just came up, in the order it arrived. */
  private async drain(machineId: string, session: LaneSession): Promise<void> {
    const list = this.held.get(machineId)
    if (!list) return
    this.held.delete(machineId)
    const now = this.now()
    for (const { frame, at } of list) {
      if (now - at > this.heldTtl) { this.opts.log(`device: a held ${frame.type ?? '?'} from ${machineId} waited too long — dropped`); continue }
      // Given up while the gateway read the last one (the socket closed, a reset): a newer session is not this one's.
      if (this.sessions.get(machineId) !== session) return
      const opened = await this.opts.seal.open(machineId, frame as Record<string, unknown>).catch((): { lost: true } => ({ lost: true }))
      if (!('frame' in opened)) {
        // Still not readable under the session it renewed: stale, or forged by the relay. Never held again.
        this.opts.log(`device: a held ${frame.type ?? '?'} from ${machineId} is not from the session it renewed — dropped`)
        continue
      }
      this.route(opened.frame as DeviceFrame, this.answered(machineId, session, frame), false, true)
    }
  }

  /** Let go of what was held for a machine (or for all of them), saying so. */
  private drop(machineId: string | null, why: string): void {
    for (const [id, list] of [...this.held]) {
      if (machineId !== null && id !== machineId) continue
      this.held.delete(id)
      if (list.length) this.opts.log(`device: dropped ${list.length} held frame(s) from ${id} — ${why}`)
    }
  }


  private armPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer)
    // App-level, not a WS ping: the backend refreshes device presence on any inbound frame, and a socket
    // that stops being present is dropped from every machine it is attached to.
    this.pingTimer = setInterval(() => {
      this.send({ type: 'ping' })
      this.answers?.ticked(PING_EVERY_MS, QUIET_LANE_MS)
    }, PING_EVERY_MS)
  }

  private teardown(why: string): void {
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null }
    for (const timer of this.renewLater.values()) clearTimeout(timer)
    this.renewLater.clear()
    // The machines this lane was told about go with it (a revoked dial, a sign-out).
    this.linkedCache.clear()
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null }
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(coded(why, 'LANE_CLOSED')) }
    this.pending.clear()
    this.settleSelect(coded(why, 'LANE_CLOSED'))
    // EVERY session, not just the attached machine's. The socket is what carried all of them; a session
    // left in the map after it dies would encrypt the first frame of the next connection with a key the
    // far end has already forgotten, and that frame is dropped in silence at the other end.
    const gone = [...this.sessions.keys()]
    for (const machineId of [...this.cryptoWaiters.keys(), ...this.sessions.keys()]) {
      this.failCrypto(machineId, coded(why, 'LANE_CLOSED'))
    }
    this.heardAt.clear()
    this.drop(null, why)
    // What was sent on this socket is unknowable now: none of it is named by a later refusal.
    this.sent.clear()
    this.sentBefore.clear()

    this.answers?.stop()
    this.answers = null
    const ws = this.ws
    this.ws = null
    this.openedAt = null
    this.attached = ''
    this.state = 'idle'
    try { ws?.close() } catch { /* already gone */ }
    // Nothing reaches them until a new socket and session do: a turn meanwhile is refused, not lost.
    for (const machineId of gone) for (const cb of this.goneListeners) cb(machineId)
  }

  private onClose(code: number): void {
    this.opts.log(`device: closed (${code})`)
    if (this.openedAt !== null && this.now() - this.openedAt >= STEADY_MS) { this.attempts = 0; this.dialTime.lost() }
    this.teardown(`socket closed (${code})`)
    if (!this.wantsLane()) return
    // 401/403 after the one refresh above is a decision, not a hiccup: stop, and let the cabled machine
    // carry on. Clearing the session here is NOT this class's call — see rule 2 in the header.
    if (code === 4401 || code === 4403) {
      this.state = 'error'
      this.opts.log('device: not authorized — other machines are unavailable until the next sign-in')
      return
    }
    this.reconnectLater()
  }

  private reconnectLater(): void {
    // 1 to 2 s, then twice that each time: at random, or all the lanes a server ended at once would dial it at once.
    const most = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(1 + this.attempts++, 5))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.reconnect()
    }, (most / 2) * (1 + Math.random()))
  }

  /**
   * Dial again as the lane is held now. Re-select only if a machine is wanted NOW: one chosen during the wait wins over
   * the one before the drop (a select of the old one would end the backend there while the dial shows the new one). A
   * socket held open purely for presence comes back the same way it went up — connected and attached to nothing — and
   * one held only for sending comes back send-only.
   */
  private reconnect(): void {
    const wanted = this.wanted
    if (!this.wantsLane()) return
    const retry = wanted ? this.attach(wanted) : this.heldOpen ? this.online() : this.connect()
    void retry.catch((err) => {
      // Replaced by a newer select meanwhile is not a failed reconnect: the newer one carries on.
      if ((err as Error).message === SELECT_SUPERSEDED) return
      this.opts.log(`device: reconnect failed (${errorKind(err)})`)
      // No socket came of this try (its token read threw), so no close will schedule the next one: it is scheduled
      // here, with the backoff, while the lane is still wanted. A socket that failed already scheduled its own
      // (onClose), another dial may be under way, and a lane the backend refused (4401/4403) stays refused.
      if (!this.wantsLane()) return
      if (this.ws || this.reconnectTimer || this.dialing || this.state === 'error') return
      this.reconnectLater()
    })
  }

  private async onMessage(raw: WebSocket.RawData): Promise<void> {
    let frame: DeviceFrame
    const text = raw.toString()
    try { frame = JSON.parse(text) as DeviceFrame } catch { return }
    const bytes = Buffer.byteLength(text)

    // WHICH MACHINE THIS CAME FROM. The backend tags every commander frame with it (hub.ts
    // deliverUpLocal), and with N machines attached at once it is the only thing that says which key
    // opens the payload. Empty means a backend-authored frame with no machine behind it.
    const from = typeof frame.machineId === 'string' ? frame.machineId : ''
    // THE ECHO GUARD. `multi_machine` subscribes this socket to this computer's own machine, so every
    // card its node publishes comes back down here. Every one of them was already delivered in-process
    // by the local path, and forwarding the cloud copy too would double every turn card on the dial.
    // RPC replies are exempt: nothing ever ASKS this lane about the local machine, so a `_result` tagged
    // with it can only be a reply this daemon is genuinely waiting for.
    if (from && from === this.opts.localMachineId() && !String(frame.type ?? '').endsWith('_result')) return


    if (frame.type === 'e2e_welcome') { await this.onWelcome(from, (frame.payload ?? {}) as Record<string, unknown>); return }
    if (frame.type === 'e2e_rekey') {
      if (this.sessions.has(from)) await this.opts.seal.rekey(from, (frame.payload ?? {}) as Record<string, unknown>).catch(() => undefined)
      return
    }
    if (frame.type === 'e2e_denied') {
      // Only for a machine this daemon has a session or hello with, or is linked to (read through the bounded
      // cache): the relay names the machine, and acting on any id it made up recorded a quiet time and a log
      // line for each, never removed (security review 1 on #2357).
      if (!from || (!this.sessions.has(from) && !this.cryptoWaiters.has(from) && !this.linked(from))) return
      // The far end knows this daemon's key and rejected it — the pin is stale, not merely missing.
      this.opts.log(`device: e2e denied ${from} — the remote password may have changed or this machine's link was revoked, re-run \`harness link connect ${from}\``)
      this.failCrypto(from, new Error('E2EE_DENIED'))
      // Its frames start no session for a while: each would only be denied again.
      this.startedAt.set(from, this.now() + DENIED_QUIET_MS - this.renewEvery)
      return
    }
    if (frame.type === 'e2e_session_unknown') { if (from) this.onSessionUnknown(from, (frame.payload ?? {}) as Record<string, unknown>); return }

    const session = this.sessions.get(from)
    const wrapped = isWrapped(frame.payload)
    // Sealed by a linked machine while no session with it is up — after a drop, or before the first call:
    // held, and read once one is (see `held`).
    if (wrapped && from && !session?.ready && this.linked(from)) { this.hold(from, frame, bytes, 'limited'); return }
    // A frame that was never sealed (a control frame) is read as it is, as the session itself would read it
    // (lib/e2ee/relayClient.ts `unwrapIncoming`): only a sealed one goes to the gateway to be opened.
    if (session?.ready && wrapped) {
      const opened = await this.opts.seal.open(from, frame as Record<string, unknown>).catch((): { lost: true } => ({ lost: true }))
      if ('lost' in opened) {
        // The gateway restarted under the lane and holds no session: kept, and read under the next one.
        this.forget(from, session)
        this.opts.log(`device: could not decrypt ${frame.type ?? '?'} — the E2EE session with ${from} is gone, holding it for a new one`)
        this.hold(from, frame, bytes, 'limited')
        return
      }
      if ('unknownEpoch' in opened) {
        // The far daemon restarted: this is its replay, under keys of a process the session here never met.
        // Held either way: within the limit the renewal waits for it rather than losing the replay.
        this.hold(from, frame, bytes, 'never')
        this.renew(from, session, `${frame.type ?? '?'} names a new epoch`)
        return
      }
      if ('unreadable' in opened) {
        // The single most misleading failure this lane has: an undecryptable card is indistinguishable
        // from no card at all, and the dial just sits through a whole turn showing nothing.
        this.opts.log(`device: could not decrypt ${frame.type ?? '?'} — dropped`)
        return
      }
      this.route(opened.frame as DeviceFrame, this.answered(from, session, frame), false, true)
      return
    }
    this.route(frame, '', !from && !wrapped)
  }

  /**
   * Whether a frame the gateway just opened proves its machine answered: sealed with the key this daemon shares with
   * that machine alone (not its group key), and opened under the session that is still the machine's (one thrown away
   * while the gateway read it proves nothing about the next). The relay cannot make such a frame, and the session's
   * counter refuses one it replays. Returns the machine, or '' for no proof.
   */
  private answered(machineId: string, session: LaneSession, sealed: DeviceFrame): string {
    const envelope = (sealed.payload as { __e2e?: { k?: unknown } } | undefined)?.__e2e
    return envelope?.k !== 'g' && this.sessions.get(machineId) === session && session.ready ? machineId : ''
  }

  /**
   * The far daemon says it holds no session for what this one sealed: it restarted, and opened none of it.
   *
   * Believed only for a session that is up and was not renewed moments ago. One that lands while a new hello
   * is out refused what the OLD session sealed — the far side answers in order, so its refusals of frames sent
   * before the hello come back before the welcome — and must not throw away the session being made; it still
   * names what the old session sent from the refused counter on.
   */
  private onSessionUnknown(from: string, payload: Record<string, unknown>): void {
    const refused = (payload.refused ?? {}) as { n?: unknown }
    const n = typeof refused.n === 'number' ? refused.n : null
    const session = this.sessions.get(from)
    if (!session?.ready || this.handshakes.has(from)) {
      this.refused(from, this.sentBefore.get(from), n)
      return
    }
    // What it names is reported whatever the limit says: the limit gates only the drop (review 2 on #2356). A request
    // waiting on it is never answered either, so it fails now rather than at its timeout (#5597): the drop did that
    // already when the limit allowed it.
    this.refused(from, this.sent.get(from), n)
    this.renew(from, session, 'it no longer knows this session')
    this.failWaiting(from)
  }

  /**
   * Throw a machine's session away on the far side's word and start a new one if anything is held for it:
   * now if the limit allows, else once it does — and then only if the same session is still the one in use,
   * so a renewal that happened meanwhile is not repeated.
   */
  private renew(machineId: string, session: LaneSession, why: string): void {
    if (this.mayRenew(machineId)) { this.renewNow(machineId, why); return }
    this.opts.log(`device: ${machineId}: ${why}, but it renewed its session moments ago — held until it may renew again`)
    if (this.renewLater.has(machineId)) return
    const wait = Math.max(0, this.renewEvery - (this.now() - (this.renewedAt.get(machineId) ?? 0)))
    const timer = setTimeout(() => {
      this.renewLater.delete(machineId)
      // In the inbound queue, so it lands between frames, never in the middle of one.
      this.inbound = this.inbound.then(() => {
        if (this.sessions.get(machineId) !== session || !session.ready) return
        if (this.mayRenew(machineId)) this.renewNow(machineId, why)
      })
    }, wait)
    timer.unref?.()
    this.renewLater.set(machineId, timer)
  }

  private renewNow(machineId: string, why: string): void {
    const later = this.renewLater.get(machineId)
    if (later) { clearTimeout(later); this.renewLater.delete(machineId) }
    this.opts.log(`device: ${machineId} restarted (${why}) — dropped its E2EE session, the next call says hello again`)
    this.sessionGone(machineId)
    if (this.held.get(machineId)?.length) {
      void this.establish(machineId).catch((err: unknown) => {
        this.opts.log(`device: could not renew the E2EE session with ${machineId} (${errorKind(err)})`)
      })
    }
  }

  /** Whether a machine is linked, for a sealed frame from one with no session: read fresh at most every few
   *  seconds, not per frame (`peer()` reads the pinned keys from disk; review 2 on #2356). */
  private linked(machineId: string): boolean {
    const now = this.now()
    const cached = this.linkedCache.get(machineId)
    if (cached && now - cached.at >= 0 && now - cached.at < PEER_CACHE_MS) return cached.linked
    const linked = !!this.opts.peer(machineId)
    // Bounded: entries past their time go first, then the oldest. Re-set so a fresh read moves to the end.
    this.linkedCache.delete(machineId)
    if (this.linkedCache.size >= PEER_CACHE_MAX) {
      for (const [id, entry] of this.linkedCache) if (now - entry.at < 0 || now - entry.at >= PEER_CACHE_MS) this.linkedCache.delete(id)
      while (this.linkedCache.size >= PEER_CACHE_MAX) this.linkedCache.delete(this.linkedCache.keys().next().value!)
    }
    this.linkedCache.set(machineId, { linked, at: now })
    return linked
  }

  /** A frame read (opened, or never sealed): to its waiter, or to the listeners. [answered] is the machine it proves
   *  up (`answered`), or ''. [sealed] says the gateway opened it: a machine's own words, not the hub's. */
  private route(frame: DeviceFrame, answered = '', backend = false, sealed = false): void {
    const from = typeof frame.machineId === 'string' ? frame.machineId : ''
    const type = frame.type ?? ''
    const payload = (frame.payload ?? {}) as Record<string, unknown>

    // A select is answered by the backend itself, in the clear and tagged with no machine (deviceWs.ts bindMachine). One
    // tagged with a machine was relayed from that machine's side, and one opened from a sealed frame was written by a
    // machine: neither says where the backend put this dial, and one naming no machine would settle the select in flight.
    if ((type === 'machine_selected' || type === 'machine_select_error') && !backend) {
      this.opts.log(`device: ignored a ${type} not from the backend${from ? ` (tagged ${from})` : ''}`)
      return
    }
    if (type === 'machine_selected') {
      const named = typeof payload.machineId === 'string' ? payload.machineId : ''
      this.opts.log(`device: machine_selected ${named || this.selecting?.machineId || '?'}`)
      if (!this.answersSelect(type, named)) return
      // Only the answer that settles the select in flight says what is attached: a late one for a machine already
      // replaced would make the next select of that machine look done and be skipped (attach).
      this.attached = this.selecting!.machineId
      this.settleSelect()
      return
    }
    if (type === 'machine_select_error') {
      const named = typeof payload.machineId === 'string' ? payload.machineId : ''
      const code = typeof payload.error === 'string' ? payload.error : 'SELECT_FAILED'
      // The backend's error may be an exception's text: the log keeps its code or length only (#5352).
      this.opts.log(`device: machine_select_error ${codeOrLength(code)}`)
      if (this.answersSelect(type, named)) this.settleSelect(new Error(code))
      return
    }
    if (type === 'device_revoked') {
      this.opts.log('device: revoked — this dial was removed from the account')
      this.wanted = ''
      this.teardown('revoked')
      // As before: a lane held open for a plugged-in dial, or for sending, comes back. This used to happen only through
      // the revoked socket's own close, which now no longer reaches the lane (see open()).
      if (this.wantsLane()) this.reconnectLater()
      return
    }
    // A machine the backend says went offline took its session with it: its daemon is gone or going, and the
    // one that comes back holds none. Dropped now, so the next call says hello instead of sealing for nobody.
    // Still passed on below: these are the wheel's dots. Limited per machine like every other drop on
    // another's word: the notice comes through the relay too, and repeated it would cost a hello each call.
    if (type === 'node_status' && from && payload.online === false) this.wentOffline(from)
    if (type === 'machines_status' && Array.isArray(payload.statuses)) {
      for (const row of payload.statuses as Array<{ machineId?: unknown; online?: unknown }>) {
        if (typeof row?.machineId === 'string' && row.machineId && row.online === false) this.wentOffline(row.machineId)
      }
    }

    if (type.endsWith('_result')) {
      // Said before its waiter hears the answer, so a request that ends now in an error, or ended already in a timeout,
      // is not counted against a machine that just answered. Only the machine that sealed it: the tag names whose keys
      // opened it.
      if (answered && answered === from) {
        this.heardAt.set(answered, this.now())
        for (const cb of this.aliveListeners) cb(answered)
        // A Stop goes out as a turn does (`sendSealed`), with no waiter here: who sent it hears how it ended.
        if (type === 'cancel_result') { for (const cb of this.listeners) cb(frame); return }
      }
      const requestId = typeof payload.requestId === 'string' ? payload.requestId : ''
      const waiter = requestId ? this.pending.get(requestId) : undefined
      if (!waiter) {
        // Not noise worth suppressing: a reply nobody is waiting for is either a timeout that already
        // fired or a frame the hub filtered and re-sent, and both are worth seeing while this is young.
        this.opts.log(`device: unmatched ${type}`)
        return
      }
      if (waiter.sealedOnly && answered !== waiter.machineId) {
        this.opts.log(`device: ignored a ${type} not sealed by the machine asked`)
        return
      }
      this.pending.delete(requestId)
      clearTimeout(waiter.timer)
      if (typeof payload.error === 'string') {
        this.opts.log(`device: ${type} error=${codeOrLength(payload.error)}`)
        // In the clear, the hub may have written an exception's text here (backend deviceWs.ts errMsg): only a code
        // reaches the caller, a code by the log's one rule (codeOrLength). Only a frame the gateway opened is a
        // machine's own reply, kept as it came (#5352).
        waiter.reject(new Error(sealed || codeOrLength(payload.error) === payload.error ? payload.error : 'REFUSED'))
        return
      }
      waiter.resolve(payload)
      return
    }

    for (const cb of this.listeners) cb(frame)
  }
}
