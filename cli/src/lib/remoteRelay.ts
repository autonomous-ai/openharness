/**
 * Relay from the local WS API (`/api/local-ws`) to backend's `/api/web-ws` for a machine this daemon
 * does NOT itself own — e.g. a cloud machine, or a different paired computer, that the same signed-in
 * user also has. One pooled upstream connection per foreign machineId, reused across quick local
 * reconnects (a short linger window before actually tearing it down).
 *
 * This daemon now TERMINATES E2EE on the relay itself (see lib/e2ee/relayClient.ts), playing the
 * "client" role a browser (or the old Flutter app) used to play, toward whichever remote machine
 * `lib/e2ee/machinePeers.ts` has a pinned trust for (established out of band via `harness
 * remote-password set` on the target machine + `harness link connect` here). The local app therefore
 * only ever sees plaintext — the exact same shape it already gets for this daemon's own machine — for
 * every machine, relayed or not. A machine with no pinned peer fails the relay with `NO_PEER_LINK`
 * instead of ever reaching pipe mode.
 */
import { randomUUID } from 'node:crypto'
import { WebSocket, type RawData } from 'ws'
import { BACKEND_IDLE_DEADLINE_MS, watchSocketLiveness, type LivenessWatch } from './wsLiveness.js'
import type { Frame, LocalClientSink } from '../backendSocket.js'
import type { AuthSessionManager } from './authRefresh.js'
import { b64d, type Identity } from './e2ee/core.js'
import { codeOrLength, errorKind, sid } from './log.js'
import { DAEMON_LOCAL_ONLY_TYPES, logSafeType, RelayConnectError } from './relayFrames.js'
import { knownCode } from './knownLine.js'

export { DAEMON_LOCAL_ONLY_TYPES, RelayConnectError }

import type { MachinePeerStore } from './e2ee/machinePeers.js'
import { RelaySessionCrypto } from './e2ee/relayClient.js'
import { encodeTerminalLocal, TerminalBinaryKind, type TerminalBinaryClear } from './terminalBinary.js'
import {
  TerminalP2pInitiator,
  TERMINAL_P2P_PROTOCOL_VERSION,
  TERMINAL_P2P_SIGNAL_TYPES,
  TERMINAL_P2P_UP_TYPES,
  readTurn,
  type TerminalP2pData,
  type TerminalP2pInitiatorDeps,
  type TerminalP2pPolicy,
} from './terminalP2p.js'
import { RemoteViewerProxy } from './remoteViewerProxy.js'
import { VIEWER_UP_TYPES } from './viewerWire.js'
import { isWrapped } from './e2ee/core.js'
import { admitRelayedPairFrame, AGENT_BROWSER_DOWN_TYPES, AGENT_BROWSER_UP_TYPES, isPairFrameType } from './e2ee/applicationFrames.js'
import { declaredClientQuery } from './declaredClient.js'
import { HourlyCounts } from './hourlyCounts.js'
import { REPLY_COUNTS, ReplyRoutes, type ReplyCount } from './replyRoutes.js'

/** A window's select of a machine not linked here is closed with this, and why (localWsServer.ts says the same of
 *  NO_PEER_LINK). */
const UNLINKED_CLOSE = 4404

/** The backend's select refusals (backend/src/lib/webWs.ts `refuse`), the only ones that pass on as a code. A refusal or a
 *  close reaches the window's close reason (localWsServer.ts), which the Desktop reads by code: anything else is a token,
 *  never the backend's words (#5366). */
export const SELECT_REFUSALS: ReadonlySet<string> = new Set([
  'NOT_YOUR_MACHINE', 'MACHINE_ENV_MISMATCH', 'MACHINE_PAYMENT_PENDING', 'MACHINE_SUBSCRIPTION_REQUIRED', 'MACHINE_OFFLINE',
])

const CONNECT_TIMEOUT_MS = 15_000
const LINGER_MS = 30_000
// The background pools' linger. A pane that closes its bridge socket after every read polls on a
// fixed tick (a minute, in the shipped monitors); anything at or under that tick would re-dial the
// relay (and redo the E2EE handshake) on every poll, which is exactly the churn these pools exist to
// stop. An idle upstream costs a heartbeat, so the linger is generous.
const ISOLATED_LINGER_MS = 3 * 60_000
// After a FAILED background dial, how long the same machine is answered from that failure instead of
// dialled again. A poller that retries on every tick against an unlinked or unreachable machine would
// otherwise turn one bad machine into a relay dial per tick, forever. The window's pool has the shorter backoff
// below instead, which an explicit redial skips: a person clicking again deserves a fresh attempt.
const ISOLATED_DIAL_COOLDOWN_MS = 30_000
// After a machine was refused or could not be reached, every pool answers its next selects from that failure
// for 1 s, then 2, 4 … up to this, or for as long as the backend asked (its MACHINE_OFFLINE retry-after, 30 s),
// whichever is longer. Prod, 2026-10-28: 2,304 of 2,308 web-ws opens in 15 minutes were daemon relays living a
// median 0.4 s, open, sign in, select, refused, closed, because the window's pool dialled again on every
// select its local clients made: the app's retry, a TUI, a CLI command.
const REFUSED_BACKOFF_MAX_MS = 30_000
// A machine refused as offline, which no list says is offline (LISTED_RECHECK_MS), is asked again after 30 s, then 1, 2,
// 4 minutes, and at most every 5: a machine that is off is usually off for long, and every ask is a socket and a sign-in.
// A list that shows it online after one that had it offline lifts this at once.
const OFFLINE_BACKOFF_FIRST_MS = 30_000
const OFFLINE_BACKOFF_MAX_MS = 5 * 60_000
// A machine with a session in the last minute that is refused as offline was most likely away only a moment: a backend
// deploy, its own update, a blink of its network (#6196: back in 3 s, its terminals 27 s later). Its select waits while the
// backend is asked again after about 1 s and then every 2 s, the backend's 30 s not followed meanwhile, so a machine back
// is selected under 3 s from its return and the window never closes. Each step is spread by up to a fifth either way: the
// account's computers do not all ask at the same moment after a deploy. No ask starts past BLINK_HOLD_MAX_MS, before the
// Desktop's own 15 s wait for a select ends (ws_conn.dart firstConnectWindow); an ask the server does not answer runs its
// CONNECT_TIMEOUT_MS as any dial does, so a hold can end up to that much later. A machine really off costs the
// backend these six asks once; after them it is held as above, and the next hold needs a session first.
const RECENT_SESSION_MS = 60_000
const BLINK_STEPS_MS: readonly number[] = [1_000, 2_000, 2_000, 2_000, 2_000, 2_000]
const BLINK_SPREAD = 0.2
export const BLINK_HOLD_MAX_MS = 13_000

/** The backend itself going or not up yet, as in a deploy, rather than its word on the machine: its socket refused or
 *  reset, closed before the session with a transport code (a 4xxx is the backend's own refusal), a 5xx before the
 *  upgrade, or no answer in time. A held select asks again after it, as after MACHINE_OFFLINE. */
function serverGoing(error: unknown): boolean {
  // Any other Error is the socket's own (refused, reset): a new kind thrown on the dial path must be weighed here, or it
  // is asked again as the server going.
  if (!(error instanceof RelayConnectError)) return error instanceof Error
  if (error.message === 'relay closed before session ready') return error.closeCode === undefined || error.closeCode < 4000
  return error.message === 'relay connect timed out' || /^relay refused: HTTP 5\d\d$/.test(error.message)
}
// A retry-after longer than this is read as this: a wrong answer must not shut a machine out for long.
const RETRY_AFTER_MAX_MS = 5 * 60_000
// A machine the account's machine list shows offline is not dialled at all: its selects are answered MACHINE_OFFLINE
// from the list until a list shows it online. Prod, 2026-11-04: about 3,600 web-ws opens an hour from 76 users, mostly
// CLI 0.5.33, each signed in, refused MACHINE_OFFLINE and closed in ~120 ms. The backoff above is per machine and capped
// at 30 s, so a person with many offline machines kept the loop going, and every open cost the backend a session
// sign-in. While selects are held the list is asked again at most this often: one read for every machine, served from
// the cache when anything else read it since. The select that asks waits for it, and dials if it shows the machine back.
const LISTED_RECHECK_MS = 5 * 60_000
// The same for a machine held less than LISTED_RECHECK_MS, and for an explicit redial (a person pressing Retry), which
// asks at once. Two computers that update together each read the list while the other is away, and were kept apart for
// 5 minutes though both were back in 13 s (#6094). While the account has a dial, the devices' lane hears a machine come
// back and has the list read (services/fleet.ts); with none nothing says it, and this is what finds it.
const LISTED_RECHECK_FIRST_MS = 30_000
// A list read longer ago than this holds nothing: the backoff decides again, so a list nothing can re-read (the
// backend unreachable over REST) cannot shut a machine out.
const LISTED_TRUST_MS = 15 * 60_000
// Warm background sessions kept per machine. Each concurrent background client needs its own (they
// must not see each other's frames), so the cap is "how many pollers may overlap on one machine and
// still find a warm session"; beyond it the extra session is closed on detach, as `shelf full`, so the backend's
// disconnect lines count it. 4 until the WebSocket roadmap's Phase 1 (item 6): each idle session costs the backend one
// quiet socket, and with no count of the overflows the cap was doubled rather than tuned; those lines tune it next.
const ISOLATED_IDLE_MAX = 8
// Same convention/value as localWsServer.ts's app<->daemon heartbeat. Without this, a machine-node
// cycling (e.g. `harness start` on the OTHER end after a crash/restart) can leave this daemon holding
// an upstream socket the backend silently dropped with no close frame — every RPC sent through it then
// times out client-side forever, since nothing ever removes the dead entry to let the next select
// redial. `ws.terminate()` on a missed pong forces the existing `close` handler to run cleanup.

// A p2p attempt that never reaches 'direct', or one that did and then got demoted mid-session, both
// leave the stream(s) on the ws relay with nothing to bring them back — see scheduleP2pRetry(). One
// policy for both cases: retry after 5s, then 15s, 30s and every 60s (P2P_RETRY_DELAYS_MS, by how many
// attempts the trailing hour already holds), capped at P2P_RETRY_HOURLY_CAP attempts within any trailing
// hour (tracked in p2pRetryTimestamps, not a plain counter) — a ROLLING window rather than a lifetime
// total, deliberately: the underlying reason a connection can't reach p2p is often transient at the
// scale of hours (the machine's public IP changed, a router rebooted, a NAT binding thawed), so a
// connection that burned its whole budget hours ago should still get to try again now rather than
// staying stuck on relay for the rest of the daemon's uptime. Old attempts simply age out of the
// lookback on their own, which is also why there is no separate "reset on a success" step any more —
// a connection that's been healthy for a while naturally has an empty recent window already.
// The first retry is quick: a terminal left on the ws relay echoes every keystroke through the backend,
// which is what a person typing feels (2026-10-16: one failed negotiation left a shared machine's
// terminal on the relay for a full minute). Later ones back off to the old minute.
const P2P_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000]
const P2P_RETRY_WINDOW_MS = 60 * 60 * 1000
const P2P_RETRY_HOURLY_CAP = 10
// How long a stream may sit in p2pMigrating before the sweep (piggybacked on the liveness tick) gives up
// on it and lets the ordinary demote-on-mismatch rule apply again.
const P2P_MIGRATION_TTL_MS = 30_000
// How long after a move confirmed by a frame with no number (a JSON frame) a relay frame is still taken for a late one,
// until a numbered one sets the line (`lateOnRelay`): the relay's own lag behind the channel, with room to spare. The
// phone's (`_lateRelayGrace`).
const P2P_LATE_RELAY_GRACE_MS = 2_000
// A machine reached only through TURN last time is negotiated TURN-first next time (relay candidates
// only), so ICE does not spend ~8s timing out direct pairs before settling on the relay pair it always
// ends on (2026-10-16: every negotiation to a shared machine took 8–10s, one failed outright). The
// TURN-to-direct upgrade below still looks for a direct pair in the background, and finding one, or a
// TURN-first attempt failing, forgets it. Kept for a working day: networks change.
const P2P_TURN_FIRST_MEMORY_MS = 12 * 60 * 60 * 1000

// A connection that reached 'direct' only via a Cloudflare TURN relay pair still costs per GB — worth
// trying, periodically, for a truly direct pair instead. Unlike p2pRetry* above this NEVER touches the
// live connection until a replacement has already proven itself: see scheduleUpgradeAttempt() and
// promoteShadow(). Capped at 3 tries and never reset (no success to reset it FOR — reaching direct
// ends the attempts for good, and 3 relay results in a row is treated as "this path is what it is").
const P2P_UPGRADE_MAX_ATTEMPTS = 3
const P2P_UPGRADE_RETRY_DELAY_MS = 60_000
// Shorter than TERMINAL_P2P_NEGOTIATION_TIMEOUT_MS's 25s: the network has already proven itself capable
// of a full negotiation (that's how the current TURN connection exists at all), so this trial doesn't
// need the first-contact worst-case budget.
const P2P_UPGRADE_ATTEMPT_TIMEOUT_MS = 15_000
// Both phases of the cutover (drain confirmation, then promote ack) wait on one round trip over an
// already-live channel — 5s is generous for that, not for a cold negotiation.
const P2P_UPGRADE_DRAIN_TIMEOUT_MS = 5_000
const P2P_PROMOTE_ACK_TIMEOUT_MS = 5_000
// A TURN credential ends (#6191). The policy is asked for again on the socket before every retry, and once
// before the credential of a live link through TURN ends, to move that link onto the new one.
// How long a retry waits for the backend's answer before it goes on with the policy it has.
const P2P_POLICY_WAIT_MS = 3_000
// A renewal is due a margin before the end: a fifth of the life the credential was handed with, within these.
// The backend replaces its credential with a quarter of the life left, so by then its answer is a new one.
const P2P_RENEW_MARGIN_MIN_MS = 60_000
const P2P_RENEW_MARGIN_MAX_MS = 10 * 60_000
// Everyone's credential is the same one and ends at the same moment: each link's ask falls at random in the
// first half of its margin, so the backend and the TURN service are not asked by every computer at once.
const P2P_RENEW_SPREAD = 0.5
// The answer was the same credential still, or the move failed: again after this.
const P2P_RENEW_RETRY_MS = 60_000
// A renewal ends an agent browser's stream on that link (it cannot be drained; its view opens it again), so it
// waits while a hand is on one: input this recently, looked at again this often, and no later than this before
// the end, which is what a move takes at its slowest (negotiate 25 s, drain 5 s, ack 5 s) and some room.
const P2P_RENEW_HAND_MS = 30_000
const P2P_RENEW_HAND_RECHECK_MS = 5_000
const P2P_RENEW_LAST_MS = 45_000
// One credential asked for twice ends at the same moment but for how long each answer took: an answer is a newer
// credential when it ends later than the link's by more than this.
const P2P_RENEW_NEWER_MS = 5_000
// Agent browser opens in flight on one machine: four viewers a browser, with room. The machine answers every one.
const BROWSER_OPENS_MAX = 32


function binaryBytes(raw: RawData): Uint8Array {
  if (Buffer.isBuffer(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  if (Array.isArray(raw)) return new Uint8Array(Buffer.concat(raw))
  return new Uint8Array()
}


/** One local client attached to a pooled upstream: where its frames go, and what to tell it on close. */
interface AttachedClient {
  sink: LocalClientSink
  onClosed: (code: number, reason: string) => void
}

/**
 * `entry.sink` / `entry.onClosed` as the fan-out over what is attached: a reply reaches only the client
 * whose request carried its id (`entry.replies`), any other frame every client, a client whose socket
 * refuses a frame is dropped, and a close is told to each. Every frame from the machine comes through
 * here, relayed or over P2P, and the viewer proxy's delayed deliveries too. Null when nobody is
 * attached — which is what the linger and the viewer proxy already key on.
 */
function bindAttached(entry: Entry): void {
  const clients = entry.attached
  if (clients.size === 0) { entry.sink = null; entry.onClosed = null; return }
  // Gone from the entry, so a reply to it later is dropped, never handed to the clients still here.
  const refused = (client: AttachedClient): void => { clients.delete(client); entry.replies.left(client) }
  entry.sink = {
    sendFrame: (frame) => {
      const type = typeof frame.type === 'string' ? frame.type : ''
      // Not delivered, and not a refusal either: nobody is dropped for a frame that never goes out.
      if (DAEMON_LOCAL_ONLY_TYPES.has(type)) return true
      // A reply is its asker's alone: an idle Desktop read every answer the messages service was sent on the entry
      // its window shared, 5,755 a day (#5299).
      const route = entry.replies.route(type, framePayload(frame).requestId)
      // Its asker has gone, and no other client may read it: nobody is dropped for it either.
      if (route.kind === 'drop') return true
      let delivered = false
      for (const client of route.kind === 'to' ? route.clients.filter((c) => clients.has(c)) : [...clients]) {
        if (client.sink.sendFrame(frame)) delivered = true
        else refused(client)
      }
      return delivered
    },
    sendBinary: (frame) => {
      let delivered = false
      for (const client of [...clients]) {
        if (client.sink.sendBinary(frame)) delivered = true
        else refused(client)
      }
      return delivered
    },
  }
  entry.onClosed = (code, reason) => {
    for (const client of [...clients]) {
      try {
        client.onClosed(code, reason)
      } catch (err) {
        console.warn(`[relay] a window was not told its session with machine=${sid(entry.machineId)} ended: ${errorKind(err)}`)
      }
    }
  }
}

interface Entry {
  machineId: string
  viewers?: RemoteViewerProxy
  ws: WebSocket
  crypto: RelaySessionCrypto
  /**
   * Every local client selected onto this machine right now. ONE upstream session per machine — the
   * desktop's, usually — but a second local client (`harness remote` creating a terminal there, an
   * E2E script watching) must not take the desktop's place: `sink` fans out to all of them, but a
   * reply only to the one that asked, `onClosed` tells each, and the entry lingers only once the
   * last one has detached.
   */
  attached: Set<AttachedClient>
  /** Which attached client asked for each reply in flight. The entry's own: a reply to a session that was replaced
   *  cannot arrive on the next, whose clients must not read it. */
  replies: ReplyRoutes<AttachedClient>
  sink: LocalClientSink | null
  /** What the machine sent right behind its welcome, read before the clients that waited on the dial are attached
   *  (`acquire`): the rest of that one read of the socket. Null once every one is. */
  early: Frame[] | null
  onClosed: ((code: number, reason: string) => void) | null
  /** The machine's key this session was opened with. */
  pub: string
  lingerTimer: ReturnType<typeof setTimeout> | null
  heartbeat: LivenessWatch | null
  p2p: TerminalP2pInitiator | null
  p2pPolicy: TerminalP2pPolicy | null
  p2pPendingOpens: Set<string>
  p2pStreams: Set<string>
  /** Every streamId currently open on this entry, regardless of transport — the superset p2pStreams
   *  is drawn from, and what promoteOpenStreams() walks to find migration candidates. */
  streams: Set<string>
  /** streamId -> when its migration to p2p started, so a stuck one can be swept off the heartbeat. */
  p2pMigrating: Map<string, number>
  /** streamId -> the number of the first frame the channel brought for it: a relay frame numbered below it was already
   *  on its way when the machine moved the stream (`lateOnRelay`). */
  p2pFloor: Map<string, number>
  /** streamId -> the seal number of the first JSON frame the channel brought for it: the same line for the machine's JSON
   *  answers, which are sealed in their own sequence (`lateOnRelay`). */
  p2pJsonFloor: Map<string, number>
  /** streamId -> when the channel's first frame confirmed its move: the grace a frame with no line yet goes by. */
  p2pConfirmedAt: Map<string, number>
  /** Streams whose late relay frame has been said once since the line was set. */
  lateNoted: Set<string>
  /** Timestamps (ms epoch) of retry attempts within the trailing P2P_RETRY_WINDOW_MS — see
   *  scheduleP2pRetry(). A rolling window, not a lifetime counter: old attempts age out on their own. */
  p2pRetryTimestamps: number[]
  p2pRetryTimer: ReturnType<typeof setTimeout> | null
  /** The ask for the policy that is on its way (`askPolicy`): one at a time, settled by the answer, a refusal or
   *  P2P_POLICY_WAIT_MS. */
  policyAsk: { done: () => void; settled: Promise<void> } | null
  /** The backend does not know the ask (an older one): not asked again on this socket. */
  policyRefused: boolean
  /** The renewal due before the live link's TURN credential ends (`scheduleRenewal`). */
  renewTimer: ReturnType<typeof setTimeout> | null
  /** When the relay socket last brought anything, a pong included: a quiet link is moved onto the relay only if
   *  the relay was heard since the link was asked (`quietLink`). */
  relayHeardAt: number
  /** When an agent browser on the peer link last got a key or the mouse (`renew`). */
  browserInputAt: number
  /** TURN-to-direct upgrade trials — see scheduleUpgradeAttempt()/attemptUpgrade()/promoteShadow().
   *  Entirely separate bookkeeping from p2pMigrating/p2pRetry*: this never touches entry.p2p (the live,
   *  working connection) until a replacement has already proven itself direct AND drained. */
  upgradeAttempts: number
  upgradeTimer: ReturnType<typeof setTimeout> | null
  upgradeShadow: TerminalP2pInitiator | null
  /** streamId -> when its drain-barrier resync went out, RIGHT before a cutover — distinct from
   *  p2pMigrating (that one is for WS->p2p; this is for p2p(turn)->p2p(direct), and the confirmation for
   *  each arrives over a different transport, so sharing one map would let the two migrations cross-talk. */
  upgradeDraining: Map<string, number>
  /** Resolves whichever of the two sequential waits (drain-complete, then promote-ack) is currently
   *  outstanding — the two never overlap, so one field is enough. */
  upgradeWaitResolve: (() => void) | null
  /** Set only when a promote_ack never arrived: the old connection was intentionally left open rather
   *  than guessed closed (see promoteShadow()) — cleaned up wherever the entry itself is torn down. */
  upgradeOrphan: TerminalP2pInitiator | null
  /** True once this entry has either cut over to a true direct pair, or spent all 3 attempts without
   *  one — either way, stop trying. Never reset (unlike p2pRetryTimestamps' rolling window): there is
   *  no "next demote" to re-arm a budget for here, since staying on direct or giving up are both
   *  permanent for this entry. */
  upgradeDone: boolean
  /**
   * Agent browser streams open through this entry, each with the P2P channel it opened on (null: the relay). Never in
   * `streams`: a terminal survives a move between wires through its resync and keyframe, and VNC has neither, so
   * promoteOpenStreams(), demoteP2p() and promoteShadow() never resync or move these. A stream whose channel goes
   * ends with reason `route`, and its panel opens a new one on whatever route there is then.
   */
  browserStreams: Map<string, TerminalP2pInitiator | null>
  /** `agent_browser_open`s waiting for their result, by request id, with the channel each was sent on. */
  browserOpens: Map<string, TerminalP2pInitiator | null>
}

export interface RelaySession {
  send: (frame: Frame) => Promise<void>
  sendBinary: (clear: TerminalBinaryClear) => Promise<void>
  detach: () => void
}

function p2pPolicy(value: unknown): TerminalP2pPolicy | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (raw.enabled !== true || raw.protocolVersion !== TERMINAL_P2P_PROTOCOL_VERSION) return null
  // Regression: this used to cap at 4 while the responder's own parsing of the resulting offer
  // (buildResponderEntry in terminalP2p.ts) caps at 10 — since the offer only ever carries what THIS
  // cap let through, half of whatever the backend configured was silently dropped before an offer was
  // ever built, and the responder's higher ceiling was unreachable in practice. Kept in step with that
  // one and with the backend's own default list length (backend/src/config/env.ts).
  const stunUrls = Array.isArray(raw.stunUrls)
    ? raw.stunUrls.filter((url): url is string => typeof url === 'string' && /^stuns?:/i.test(url)).slice(0, 10)
    : []
  const openWaitMs = typeof raw.openWaitMs === 'number' && Number.isSafeInteger(raw.openWaitMs)
    ? Math.max(0, Math.min(5_000, raw.openWaitMs))
    : 1_500
  const turn = readTurn(raw.turn)
  // How long the credential has left, as the backend says it (a length: its clock is not ours). At most the
  // backend's own longest life; a backend that says nothing leaves the credential used as it always was.
  const left = (raw.turn as { expiresInMs?: unknown } | undefined)?.expiresInMs
  const handedAt = Date.now()
  return {
    enabled: true,
    protocolVersion: TERMINAL_P2P_PROTOCOL_VERSION,
    stunUrls,
    openWaitMs,
    ...(turn ? { turn } : {}),
    ...(turn && typeof left === 'number' && Number.isFinite(left) && left >= 0
      ? { turnLife: { handedAt, endsAt: handedAt + Math.min(left, 172_800_000) } } : {}),
  }
}

/** The policy to gather with now: a credential known to have ended is left out, so the negotiation gathers
 *  direct candidates only, which is quick, instead of waiting on an allocation the TURN service refuses. */
function usablePolicy(policy: TerminalP2pPolicy): TerminalP2pPolicy {
  if (!policy.turn || !policy.turnLife || Date.now() < policy.turnLife.endsAt) return policy
  const { turn: _ended, turnLife: _life, ...rest } = policy
  return rest
}

/** A frame's pairwise seal number: the machine seals every JSON frame to this session in one sequence, whichever wire
 *  carries it, and the number is authenticated with it (relayClient.ts unwrapIncoming). Null for any other frame. */
function sealNumber(frame: Frame): number | null {
  const payload = frame.payload
  if (!isWrapped(payload)) return null
  const env = payload.__e2e
  return env?.k === 'p' && typeof env.n === 'number' ? env.n : null
}

function framePayload(frame: Frame): Record<string, unknown> {
  return frame.payload && typeof frame.payload === 'object'
    ? frame.payload as Record<string, unknown>
    : {}
}

export interface RemoteRelayPoolOptions {
  /** Negotiate a WebRTC data channel for terminals once the E2EE session is up. Default on; the
   *  background pool turns it off — a session that will only ever carry `agents_list` has no terminal
   *  to move onto p2p, and the STUN/TURN round trips would be thrown away with it. */
  p2p?: boolean
  /** How long an entry nobody is attached to stays open for the next select. */
  lingerMs?: number
  /** After a failed dial, reject further dials for this machine for this long. 0 = never. */
  dialCooldownMs?: number
  /** Share one failure record between pools (the background pools all draw on the parent's). */
  dialFailures?: Map<string, { at: number; error: unknown }>
  /** A fresh E2EE session to `machineId` is up (the trust group compares rosters then). Not passed on
   *  to the background pools — the group's own exchange runs on one of those. */
  onSessionReady?: (machineId: string) => void
  /** Whether a machine that just answered `e2e_denied` is one the account's device key log names, under
   *  the key pinned for it: then it most likely has not read the log yet, and the pin is kept for a few
   *  tries (DENIED_TRIES within DENIED_WINDOW_MS) instead of being dropped at once. Shared with the
   *  background pools. */
  expectsTrust?: (machineId: string, pub: string) => boolean
  /** Why a machine with no pin is not linked, when the account's device log says it (deviceLogSyncer.ts). */
  unlinkedWhy?: (machineId: string) => string | null
  /** The window's pool, of a background one: it holds every session of a machine. */
  root?: RemoteRelayPool
  /** Shared record of recent denials per machine, for the above. */
  denials?: Map<string, number[]>
  /** Shared record of the machines being backed off after a failed dial (REFUSED_BACKOFF_MAX_MS). */
  refusals?: Map<string, Refusal>
  /** Shared record of the machines seen a moment ago (BLINK_STEPS_MS). The pool given one is a background pool, whose
   *  selects are not held: only the window's waits, so a machine really off is asked the hold's six times, not more. */
  blinks?: Blinks
  /** The hold's steps and its spread: a test's own. */
  blinkStepsMs?: readonly number[]
  random?: () => number
  /** The clock the backoff reads; a test's own. */
  now?: () => number
  /** Shared record of the machines the account's machine list last showed offline (LISTED_RECHECK_MS). */
  listedOffline?: ListedOffline
  /** Ask the machine list again unless it was read within `maxAgeMs`: a held select may be of a machine back since. It
   *  settles once the list read (and `listed()` was told), or failed. */
  recheckList?: (maxAgeMs: number) => Promise<void>
  /** The relay's hourly reply counts: the background pools count in their window pool's, so the gateway writes one
   *  line. Absent, the pool makes its own. */
  replyCounts?: HourlyCounts<ReplyCount>
}

/** The machines the account's machine list last showed offline, each with when a list first did, when it was read, and
 *  when a held select last asked for it again. `at` 0: no list the backend answered, which holds nothing. */
export interface ListedOffline { ids: Map<string, number>; at: number; asked: number }

/** A machine whose last dials failed `count` times in a row: selects of it before `until` get `error` back.
 *  `askedUntil`: the end of the backend's own retry-after, which even an explicit redial waits out. */
interface Refusal { until: number; error: unknown; count: number; askedUntil: number }

/** #6196: when each machine's session was last up, and the selects held for one away a moment (BLINK_STEPS_MS), each woken
 *  at once when the machine is known back. One record for the window's pool and its background pools. */
interface Blinks { seenAt: Map<string, number>; wakers: Map<string, Set<() => void>> }

/** The machine answered with another key than `dialled`, the one linked here. */
class OtherKey extends RelayConnectError {
  constructor(message: string, closeCode: number | undefined, readonly dialled: string) { super(message, closeCode) }
}

/** An explicit redial: the app saw its session die, or a person asked again. */
const isRedial = (selectFrame: Frame): boolean =>
  (selectFrame.payload as { forceReconnect?: unknown } | undefined)?.forceReconnect === true

const DENIED_TRIES = 3
const DENIED_WINDOW_MS = 60_000

export class RemoteRelayPool {
  private entries = new Map<string, Entry>()
  private pending = new Map<string, Promise<Entry>>()
  /** How many clients wait on each dial: what came behind its welcome goes on once the last of them is attached. */
  private readonly waiting = new WeakMap<Promise<Entry>, number>()
  /** Last failed dial per machine, for the cooldown. Cleared by the next successful dial. */
  private readonly lastDialFailure: Map<string, { at: number; error: unknown }>
  private readonly p2pEnabled: boolean
  /** machineId -> when a negotiation last reached it only through TURN (P2P_TURN_FIRST_MEMORY_MS). */
  private readonly turnOnly = new Map<string, number>()
  private readonly lingerMs: number
  private readonly dialCooldownMs: number
  private readonly onSessionReady: ((machineId: string) => void) | null
  private readonly expectsTrust: ((machineId: string, pub: string) => boolean) | null
  private readonly unlinkedWhy: RemoteRelayPoolOptions['unlinkedWhy']
  private readonly root: RemoteRelayPool
  /** The key linked here, of each machine that last answered with another one. */
  private readonly answeredOtherKey = new Map<string, string>()
  /** The machines that denied this machine's key since they last took it: said at each select, whether their pin is there. */
  private readonly deniedBy = new Set<string>()
  private readonly denials: Map<string, number[]>
  private readonly refusals: Map<string, Refusal>
  private readonly blinks: Blinks
  private readonly holds: boolean
  private readonly blinkStepsMs: readonly number[]
  private readonly random: () => number
  private closed = false
  private readonly now: () => number
  private readonly listedOffline: ListedOffline
  private readonly recheckList: ((maxAgeMs: number) => Promise<void>) | null
  private readonly replyCounts: HourlyCounts<ReplyCount>
  /** Warm background pools per machine, each holding one lingering session nobody is attached to —
   *  see acquireIsolated(). A pool is either here (idle) or in a client's hands (busy), never both. */
  private readonly idleIsolated = new Map<string, RemoteRelayPool[]>()
  private readonly busyIsolated = new Map<string, Set<RemoteRelayPool>>()
  /** Per machine, the group counters this pool's sessions opened, carried to its next session so a
   *  relay cannot replay an old broadcast into it (relayClient.ts `groupSeen`). This pool's alone: the
   *  background pools are clients of their own, sent every broadcast as this one is. */
  private readonly groupSeen = new Map<string, Map<string, number>>()

  constructor(
    private readonly auth: Pick<AuthSessionManager, 'accessToken'>,
    private readonly backendWsBase: string,
    private readonly selfIdentity: Identity,
    private readonly peers: MachinePeerStore,
    opts: RemoteRelayPoolOptions = {},
  ) {
    this.p2pEnabled = opts.p2p !== false
    this.lingerMs = opts.lingerMs ?? LINGER_MS
    this.dialCooldownMs = opts.dialCooldownMs ?? 0
    this.onSessionReady = opts.onSessionReady ?? null
    this.lastDialFailure = opts.dialFailures ?? new Map()
    this.expectsTrust = opts.expectsTrust ?? null
    this.unlinkedWhy = opts.unlinkedWhy
    this.root = opts.root ?? this
    this.denials = opts.denials ?? new Map()
    this.refusals = opts.refusals ?? new Map()
    this.blinks = opts.blinks ?? { seenAt: new Map(), wakers: new Map() }
    this.holds = !opts.blinks
    this.blinkStepsMs = opts.blinkStepsMs ?? BLINK_STEPS_MS
    this.random = opts.random ?? (() => Math.random())
    this.now = opts.now ?? Date.now
    this.listedOffline = opts.listedOffline ?? { ids: new Map(), at: 0, asked: 0 }
    this.recheckList = opts.recheckList ?? null
    this.replyCounts = opts.replyCounts ?? new HourlyCounts('[relay] replies hour', REPLY_COUNTS, this.now)
  }

  /** The account's machine list was read: these of its machines are offline. null: the list is not the backend's
   *  (a sign-out, or no read yet), which holds nothing. A machine it no longer shows offline is dialled at its next
   *  select, whatever backoff its last refusal left: the list is what says it came back. */
  listed(offline: string[] | null): void {
    const held = this.listedOffline.ids
    const next = new Map((offline ?? []).map(machineId => [machineId, held.get(machineId) ?? this.now()]))
    for (const machineId of held.keys()) {
      if (next.has(machineId)) continue
      this.refusals.delete(machineId)
      this.lastDialFailure.delete(machineId)
    }
    this.listedOffline.ids = next
    this.listedOffline.at = offline ? this.now() : 0
    if (offline) for (const machineId of [...this.blinks.wakers.keys()]) if (!next.has(machineId)) this.wakeHolds(machineId)
  }

  /** A session with `machineId` is up, or was until now: it counts as seen a moment ago (RECENT_SESSION_MS). */
  private seen(machineId: string): void {
    this.blinks.seenAt.set(machineId, this.now())
  }

  /** Whether `machineId` had a session up in the last minute: a refusal of it is held for (BLINK_STEPS_MS). */
  private recent(machineId: string): boolean {
    const at = this.blinks.seenAt.get(machineId)
    const now = this.now()
    return at !== undefined && at <= now && now - at < RECENT_SESSION_MS
  }

  /** The refusal `machineId` is held by; none once it is linked with another key than the one it was refused for. */
  private refused(machineId: string): Refusal | undefined {
    const refused = this.refusals.get(machineId)
    if (!refused || !this.linkedAnew(machineId, refused.error)) return refused
    this.refusals.delete(machineId)
    return undefined
  }

  private linkedAnew(machineId: string, error: unknown): boolean {
    return error instanceof OtherKey && this.peers.get(machineId)?.pub !== error.dialled
  }

  /** Whether `machineId` is refused, for another reason than offline, for a while yet: a held select then waits it out as
   *  `connect` does. Only the backend's offline word is asked past while the machine was seen a moment ago. */
  private refusedOtherwise(machineId: string, selectFrame: Frame): boolean {
    const refused = this.refused(machineId)
    if (!refused || (refused.error instanceof RelayConnectError && refused.error.message === 'MACHINE_OFFLINE')) return false
    return this.now() < (isRedial(selectFrame) ? refused.askedUntil : refused.until)
  }

  /** `machineId` is known back: every select held for it asks at once. */
  private wakeHolds(machineId: string): void {
    for (const wake of [...this.blinks.wakers.get(machineId) ?? []]) wake()
  }

  /** `ms`, or less if `machineId` is known back meanwhile. */
  private waitOrWoken(machineId: string, ms: number): Promise<void> {
    return new Promise((done) => {
      const wakers = this.blinks.wakers.get(machineId) ?? new Set<() => void>()
      this.blinks.wakers.set(machineId, wakers)
      const finish = (): void => {
        clearTimeout(timer)
        wakers.delete(finish)
        if (wakers.size === 0 && this.blinks.wakers.get(machineId) === wakers) this.blinks.wakers.delete(machineId)
        done()
      }
      const timer = setTimeout(finish, ms)
      wakers.add(finish)
    })
  }

  /** Whether the machine list says `machineId` is offline, recently enough to answer its select without a dial. */
  private heldByList(machineId: string): boolean {
    const listed = this.listedOffline
    return listed.at > 0 && listed.ids.has(machineId) && this.now() - listed.at < LISTED_TRUST_MS
  }

  /** A select of a machine held by the list: an explicit redial, or the first once the list is due again, asks for the
   *  list and goes on if it shows the machine back. Any other is refused at once, and so is one still held. */
  private async askList(machineId: string, redial: boolean): Promise<void> {
    const listed = this.listedOffline
    const now = this.now()
    // A time ahead of now is from before the clock was set back, and is not recent: the list is asked again.
    const recent = (at: number, ms: number): boolean => at <= now && now - at < ms
    const first = recent(listed.ids.get(machineId)!, LISTED_RECHECK_MS)
    const step = redial || first ? LISTED_RECHECK_FIRST_MS : LISTED_RECHECK_MS
    // The cache counts a list's age from its answer, later than `asked`: 30 s after `asked` alone, it would give the same
    // list again, and the first steps would be 60 s.
    if (redial || !(recent(listed.asked, step) || (first && recent(listed.at, step)))) {
      // The cache answers a redial of a list younger than 30 s, unless a read failed since: it puts off no other ask.
      if (!redial || !recent(listed.at, step)) listed.asked = now
      await this.recheckList?.(step).catch(() => { /* answered from the list it has */ })
      if (!this.heldByList(machineId)) return
    }
    throw new RelayConnectError('MACHINE_OFFLINE', 1013)
  }

  /** `machineId` denied this machine's key. Drop the pin — unless the device key log says it should
   *  trust us, and it has not denied us DENIED_TRIES times within DENIED_WINDOW_MS yet. */
  private denied(machineId: string): void {
    this.root.deniedBy.add(machineId)
    const pub = this.peers.get(machineId)?.pub
    if (pub && this.trustExpected(machineId, pub)) {
      const now = Date.now()
      const recent = (this.denials.get(machineId) ?? []).filter((at) => now - at < DENIED_WINDOW_MS)
      recent.push(now)
      this.denials.set(machineId, recent)
      if (recent.length < DENIED_TRIES) return
    }
    this.denials.delete(machineId)
    try {
      this.peers.unlink(machineId)
    } catch (err) {
      // A pin file that cannot be read or written. Nothing above catches: this runs in the socket's message handler.
      console.warn(`[relay] could not drop the pin of a machine that denied this one: ${errorKind(err)}`)
    }
    this.root.cut(machineId)
  }

  /** Whether the device key log says `machineId` should trust this machine. One that cannot be read says no, and the
   *  pin goes as for any denial: this runs in the socket's message handler, which nothing above catches. */
  private trustExpected(machineId: string, pub: string): boolean {
    try {
      return this.expectsTrust?.(machineId, pub) ?? false
    } catch (err) {
      console.warn(`[relay] could not tell whether a machine that denied this one will trust it: ${errorKind(err)}`)
      return false
    }
  }

  /** Background CLI jobs (a monitor pane polling `agents_list`, a script) must not replace the
   * desktop window's one pooled sink, and must not see each other's frames either — so each one
   * gets a pool of its OWN, separate from the window's, with its own encrypted session. What used to
   * happen next was the expensive part: the pool was thrown away on detach, so every poll was a fresh
   * relay socket, E2EE handshake AND WebRTC negotiation, terminated a second later (8.5k dials/72 min
   * fleet-wide, 2026-09-22). Now a detached pool goes back on a per-machine shelf with its session
   * lingering, and the next background client for that machine takes it — one dial per machine per
   * linger, however often a pane polls. Concurrent clients still get distinct pools. These pools never
   * negotiate p2p and share one dial-failure record, so a machine that refused is not re-dialled on
   * every tick. */
  async acquireIsolated(
    machineId: string, autonomousEnv: string, selectFrame: Frame,
    sink: LocalClientSink, onClosed: (code: number, reason: string) => void,
  ): Promise<RelaySession> {
    const shelf = this.idleIsolated.get(machineId) ?? []
    const pool = shelf.pop() ?? new RemoteRelayPool(this.auth, this.backendWsBase, this.selfIdentity, this.peers,
      { p2p: false, lingerMs: ISOLATED_LINGER_MS, dialCooldownMs: ISOLATED_DIAL_COOLDOWN_MS, dialFailures: this.lastDialFailure,
        ...(this.expectsTrust ? { expectsTrust: this.expectsTrust } : {}), unlinkedWhy: this.unlinkedWhy, root: this.root, denials: this.denials, refusals: this.refusals, blinks: this.blinks, now: this.now,
        listedOffline: this.listedOffline, ...(this.recheckList ? { recheckList: this.recheckList } : {}), replyCounts: this.replyCounts })
    const busy = this.busyIsolated.get(machineId) ?? new Set<RemoteRelayPool>()
    this.busyIsolated.set(machineId, busy.add(pool))
    const left = (): void => {
      busy.delete(pool)
      if (busy.size === 0 && this.busyIsolated.get(machineId) === busy) this.busyIsolated.delete(machineId)
    }
    const session = await pool.acquire(machineId, autonomousEnv, selectFrame, {
      ...sink,
      sendFrame: frame => sink.sendFrame(frame.type === 'connected'
        ? { ...frame, payload: { ...framePayload(frame), relayIsolation: true } } : frame),
    }, (code, reason) => { left(); onClosed(code, reason) }).catch((error: unknown) => { left(); throw error })
    let detached = false
    return {
      ...session,
      detach: () => {
        if (detached) return
        detached = true
        session.detach() // the pool's own linger starts here
        left()
        const idle = this.idleIsolated.get(machineId) ?? []
        if (idle.length >= ISOLATED_IDLE_MAX) { pool.invalidate(machineId, { code: 1000, reason: 'shelf full' }); return }
        idle.push(pool)
        this.idleIsolated.set(machineId, idle)
      },
    }
  }

  /** Test seam: how many warm background sessions are shelved for `machineId`. */
  idleIsolatedCount(machineId: string): number { return this.idleIsolated.get(machineId)?.length ?? 0 }

  /** `invalidate()` for the shelved background sessions — a background client's own `forceReconnect`
   *  says the machine behind them restarted, so none of them is worth handing to the next client. */
  invalidateIsolated(machineId: string): void {
    for (const pool of this.idleIsolated.get(machineId) ?? []) pool.invalidate(machineId)
    this.idleIsolated.delete(machineId)
  }

  /** `machineId` was unlinked, or linked with another key: every session opened with the key it had ends, in use or not,
   *  and the windows on them are told why. One opened with the key it has now stays. */
  cut(machineId: string): void {
    this.endEach((entry) => (entry.machineId === machineId ? this.staleness(machineId, entry.pub) : null))
  }

  /** `pub` was taken out here: every session opened with it ends, whether or not a pin still says whose it was. */
  cutKey(pub: string): void {
    this.endEach((entry) => (entry.pub === pub ? this.staleness(entry.machineId, pub) ?? this.unlinked(entry.machineId) : null))
  }

  private endEach(over: (entry: Entry) => RelayConnectError | null): void {
    const pools = [this as RemoteRelayPool, ...[...this.busyIsolated.values()].flatMap((busy) => [...busy]), ...[...this.idleIsolated.values()].flat()]
    for (const pool of pools) {
      for (const [machineId, entry] of [...pool.entries]) {
        const why = over(entry)
        if (!why) continue
        const told = entry.onClosed
        pool.invalidate(machineId)
        told?.(why.closeCode ?? UNLINKED_CLOSE, why.message)
      }
    }
  }

  /** Why a session with `machineId` opened with `pub` is over: null while that is its key, or while that cannot be read. */
  private staleness(machineId: string, pub: string): RelayConnectError | null {
    let now: string | undefined
    try {
      now = this.peers.gone().has(machineId) ? undefined : this.peers.pinnedKey(machineId)
    } catch (err) {
      console.warn(`[relay] could not tell the key of machine=${sid(machineId)}: ${errorKind(err)}`)
      return null
    }
    if (now === pub) return null
    return now ? new RelayConnectError('RELAY_CLOSED', 1012) : this.unlinked(machineId)
  }

  /** Force-drops a pooled entry so the next `acquire()` dials fresh instead of reusing it. For when
   *  the transport itself never closed but the app-level session behind it is known dead anyway — e.g.
   *  the relayed machine's own Harness process restarted, dropping its in-memory E2EE session state
   *  without ever touching this socket (nothing else — not even the heartbeat, since backend itself
   *  keeps answering pings fine — would ever notice on its own). Signalled by the local client sending
   *  `forceReconnect: true` on a fresh `machine_select` after observing a live RPC time out. */
  invalidate(machineId: string, close?: { code: number; reason: string }): void {
    const entry = this.entries.get(machineId)
    if (!entry) return
    this.entries.delete(machineId)
    this.end(entry, close)
  }

  private end(entry: Entry, close?: { code: number; reason: string }): void {
    entry.viewers?.close()
    entry.heartbeat?.stop()
    if (entry.lingerTimer) clearTimeout(entry.lingerTimer)
    if (entry.p2pRetryTimer) clearTimeout(entry.p2pRetryTimer)
    if (entry.upgradeTimer) clearTimeout(entry.upgradeTimer)
    if (entry.renewTimer) clearTimeout(entry.renewTimer)
    entry.policyAsk?.done()
    void entry.upgradeShadow?.stop('invalidated', false)
    void entry.upgradeOrphan?.stop('invalidated', false)
    // The caller is invalidating so it can immediately acquire() a fresh entry on the SAME local
    // connection (it just got a forceReconnect select) — null this out first so the generic
    // `ws.on('close', ...)` cleanup below doesn't turn around and close that same local socket via a
    // now-stale onClosed callback.
    entry.onClosed = null
    void entry.p2p?.stop('invalidated', false)
    entry.p2p = null
    // A healthy session put away is closed saying why; one known dead is cut.
    try { if (close) entry.ws.close(close.code, close.reason); else entry.ws.terminate() } catch { /* already gone */ }
  }

  /** Every session this pool holds, ended, for a gateway that is going (its core went away, or it is
   *  stopping): the windows on them are told by whoever holds their sockets, the core's local socket. */
  close(): void {
    this.closed = true
    if (this.holds) for (const machineId of [...this.blinks.wakers.keys()]) this.wakeHolds(machineId)
    for (const machineId of [...this.entries.keys()]) this.invalidate(machineId)
    for (const machineId of [...this.idleIsolated.keys()]) this.invalidateIsolated(machineId)
  }

  /** Attach `sink` to the (possibly newly-created, possibly reused) upstream connection for
   *  `machineId`. `selectFrame` is the local client's own `machine_select` frame, forwarded upstream
   *  verbatim on a fresh connect — backend only reads its `.machineId`, so the local protocol's extra
   *  `localProtocolVersion` field is harmless. */
  async acquire(
    machineId: string,
    autonomousEnv: string,
    selectFrame: Frame,
    sink: LocalClientSink,
    onClosed: (code: number, reason: string) => void,
  ): Promise<RelaySession> {
    try {
      return await this.attach(machineId, autonomousEnv, selectFrame, sink, onClosed)
    } catch (error) {
      const offline = error instanceof RelayConnectError && error.message === 'MACHINE_OFFLINE'
      throw (offline && this.askForLink(machineId)) || error
    }
  }

  private async attach(
    machineId: string,
    autonomousEnv: string,
    selectFrame: Frame,
    sink: LocalClientSink,
    onClosed: (code: number, reason: string) => void,
  ): Promise<RelaySession> {
    const client: AttachedClient = { sink, onClosed }
    // Before the lookups below, so a select that waited for the list joins a dial begun meanwhile. Not even a redial is
    // dialled while held: the backend, whose list this is, would refuse it.
    const holding = this.holds && this.recent(machineId) && !this.refusedOtherwise(machineId, selectFrame)
    if (!holding && !this.entries.has(machineId) && !this.pending.has(machineId) && this.heldByList(machineId)) await this.askList(machineId, isRedial(selectFrame))
    // Opened with a key the machine no longer has: whoever changed it could not say so here (`harness link`, a daemon's
    // file it could not read).
    if (this.entries.has(machineId)) this.root.cut(machineId)
    const existing = this.entries.get(machineId)
    if (existing) {
      if (existing.lingerTimer) { clearTimeout(existing.lingerTimer); existing.lingerTimer = null }
      existing.attached.add(client)
      bindAttached(existing)
      sink.sendFrame({ type: 'connected', payload: { machineId, e2ee: false } })
      return this.sessionFor(machineId, existing, client)
    }
    const dial = this.pending.get(machineId) ?? (holding ? this.hold(machineId, autonomousEnv, selectFrame) : this.connect(machineId, autonomousEnv, selectFrame))
    this.waiting.set(dial, (this.waiting.get(dial) ?? 0) + 1)
    const entry = await dial
    entry.attached.add(client)
    bindAttached(entry)
    // The real backend `connected{machineId}` ack that resolved the connect above was consumed
    // internally by dial()'s handshake logic, not forwarded — this local client (whether it triggered
    // the dial or joined one already in flight) still needs its own ack to know the select succeeded.
    sink.sendFrame({ type: 'connected', payload: { machineId, e2ee: false } })
    const waiting = this.waiting.get(dial)! - 1
    this.waiting.set(dial, waiting)
    if (waiting === 0) {
      const early = entry.early ?? []
      entry.early = null
      for (const frame of early) this.forward(entry, frame)
    }
    return this.sessionFor(machineId, entry, client)
  }

  private connect(machineId: string, autonomousEnv: string, selectFrame: Frame): Promise<Entry> {
    // An explicit redial is not made to wait out the backoff, only what the backend itself asked for.
    const redial = isRedial(selectFrame)
    const refused = this.refused(machineId)
    if (refused && this.now() < (redial ? refused.askedUntil : refused.until)) return Promise.reject(refused.error)
    const failed = this.lastDialFailure.get(machineId)
    if (failed && !this.linkedAnew(machineId, failed.error) && this.dialCooldownMs > 0 && Date.now() - failed.at < this.dialCooldownMs) {
      return Promise.reject(failed.error)
    }
    const promise = this.dialOnce(machineId, autonomousEnv, selectFrame)
    if (this.dialCooldownMs > 0) {
      promise.then(
        () => { this.lastDialFailure.delete(machineId) },
        (error) => { this.lastDialFailure.set(machineId, { at: Date.now(), error }) },
      )
    }
    promise.then(() => this.answered(machineId), (error) => { this.backOff(machineId, error) })
    this.pending.set(machineId, promise)
    // `.finally()` re-throws on rejection, producing a SECOND promise distinct from the one returned
    // below (which callers already await/catch) — left un-caught, every failed dial (e.g. NO_PEER_LINK
    // on an unlinked machine) becomes an unhandledRejection, one per attempt.
    void promise
      .finally(() => { if (this.pending.get(machineId) === promise) this.pending.delete(machineId) })
      .catch(() => {})
    return promise
  }

  /** One dial of `machineId`. A stale access token is the single most likely reason the very first select fails (4401 on
   *  the upgrade): one retry with a freshly-refreshed token is cheap next to surfacing that as a hard error to the user.
   *  Any other failure (env mismatch, not-your-machine, timeout) is not helped by a token refresh, so it is not retried. */
  private dialOnce(machineId: string, autonomousEnv: string, selectFrame: Frame): Promise<Entry> {
    const attempt = (forceRefresh: boolean): Promise<Entry> => this.dial(machineId, autonomousEnv, selectFrame, forceRefresh)
    return attempt(false).catch((err) => {
      if (err instanceof RelayConnectError && err.closeCode === 4401) return attempt(true)
      // Linked with another key meanwhile (staleness): that one is dialled.
      if (err instanceof RelayConnectError && err.message === 'RELAY_CLOSED') return attempt(false)
      throw err
    })
  }

  /** A session with `machineId` came up: its refusal goes, and a select held for it in any pool asks at once. */
  private answered(machineId: string): void {
    this.refusals.delete(machineId)
    this.seen(machineId)
    this.wakeHolds(machineId)
  }

  /** The select of a machine seen a moment ago (BLINK_STEPS_MS): refused as offline, it is asked again while the select
   *  waits; refused for any other reason, or still offline past the last step, it is answered as `connect` answers. */
  private hold(machineId: string, autonomousEnv: string, selectFrame: Frame): Promise<Entry> {
    const startedAt = Date.now()
    // Whether every ask so far was answered offline by the backend: only then is the machine taken for really off.
    let everyOffline = true
    const promise = (async (): Promise<Entry> => {
      for (let step = 0; ; step++) {
        try {
          const entry = await this.dialOnce(machineId, autonomousEnv, selectFrame)
          if (step > 0) console.log(`[relay] machine=${sid(machineId)} back after ${Date.now() - startedAt}ms, ${step + 1} asks`)
          this.answered(machineId)
          return entry
        } catch (error) {
          const offline = error instanceof RelayConnectError && error.message === 'MACHINE_OFFLINE'
          if (!offline) everyOffline = false
          const base = this.blinkStepsMs[step]
          const wait = base === undefined ? null : Math.round(base * (1 + BLINK_SPREAD * (2 * this.random() - 1)))
          if ((!offline && !serverGoing(error)) || wait === null || this.closed || Date.now() - startedAt + wait > BLINK_HOLD_MAX_MS) {
            // The next hold needs a session first: a machine the backend called offline at every ask is asked these few
            // times once. The server itself going (a deploy) or any other answer says nothing of the machine: it stays
            // seen, and that runs out by itself (RECENT_SESSION_MS).
            if (everyOffline) this.blinks.seenAt.delete(machineId)
            if (offline && step > 0) console.log(`[relay] machine=${sid(machineId)} still offline after ${step + 1} asks`)
            this.backOff(machineId, error)
            throw error
          }
          if (step === 0) console.log(`[relay] machine=${sid(machineId)} offline a moment after its session: asking again`)
          await this.waitOrWoken(machineId, wait)
          // A pool closed meanwhile (close() wakes its holds) dials no more: its select is refused as it last was.
          if (this.closed) throw error
        }
      }
    })()
    this.pending.set(machineId, promise)
    void promise
      .finally(() => { if (this.pending.get(machineId) === promise) this.pending.delete(machineId) })
      .catch(() => {})
    return promise
  }

  /** A dial of `machineId` failed: hold its next selects for the backoff's next step, or the backend's retry-after.
   *  An unlinked machine is not held: nothing was dialled, and a link made a moment later must work at once. */
  private backOff(machineId: string, error: unknown): void {
    if (error instanceof RelayConnectError && !(error instanceof OtherKey) && (error.message === 'NO_PEER_LINK' || error.closeCode === UNLINKED_CLOSE)) return
    // The person's own machine was deleted (roadmap Phase 1.1: one daemon dialled a machine deleted weeks before every few
    // seconds). Its pin goes, and stays gone until the machine list shows it again; every select is then NO_PEER_LINK,
    // answered here without a dial. Only this reason: a share check that failed for a moment says NOT_YOUR_MACHINE too.
    if (error instanceof RelayConnectError && error.message === 'NOT_YOUR_MACHINE' && error.reason === 'deleted') {
      try {
        this.peers.markGone(machineId)
        this.root.deniedBy.delete(machineId)
        this.root.cut(machineId)
        this.refusals.delete(machineId)
        return
      } catch (err) {
        // Held in memory (machinePeers.ts) and by the backoff below; never thrown out of here, where nothing would catch it.
        console.warn(`[relay] could not keep machine=${sid(machineId)} as deleted: ${errorKind(err)}`)
      }
    }
    const count = (this.refusals.get(machineId)?.count ?? 0) + 1
    const offline = error instanceof RelayConnectError && error.message === 'MACHINE_OFFLINE'
    const backoff = offline
      ? Math.min(OFFLINE_BACKOFF_MAX_MS, OFFLINE_BACKOFF_FIRST_MS * 2 ** (count - 1))
      : Math.min(REFUSED_BACKOFF_MAX_MS, 1_000 * 2 ** (count - 1))
    const asked = error instanceof RelayConnectError && typeof error.retryAfterMs === 'number' && Number.isFinite(error.retryAfterMs)
      ? Math.min(Math.max(error.retryAfterMs, 0), RETRY_AFTER_MAX_MS) : 0
    this.refusals.set(machineId, { until: this.now() + Math.max(backoff, asked), error, count, askedUntil: this.now() + asked })
  }

  /** What a machine that is off says first: why it needs its person's link. Null when it needs none, or nothing says why. */
  private askForLink(machineId: string): RelayConnectError | null {
    const pin = this.peers.gone().has(machineId) ? null : this.peers.get(machineId)
    // Linked, it needs none, whatever the list says of its key: only its own answer with another one does.
    if (pin && this.root.answeredOtherKey.get(machineId) !== pin.pub) return null
    const why = this.unlinked(machineId)
    return why.message === 'NO_PEER_LINK' || why.message === 'E2E_DENIED' || (pin && why.message !== 'MACHINE_SET_UP_AGAIN') ? null : why
  }

  private unlinked(machineId: string): RelayConnectError {
    let why: string | null = null
    try {
      why = this.unlinkedWhy?.(machineId) ?? null
    } catch (err) {
      console.warn(`[relay] could not tell why machine=${sid(machineId)} is not linked: ${errorKind(err)}`)
    }
    // `E2E_DENIED` is the apps' own word for it.
    why ??= this.root.deniedBy.has(machineId) ? 'E2E_DENIED' : null
    return why ? new RelayConnectError(why, UNLINKED_CLOSE) : new RelayConnectError('NO_PEER_LINK')
  }

  private async dial(machineId: string, autonomousEnv: string, selectFrame: Frame, forceRefresh: boolean): Promise<Entry> {
    const peer = this.peers.get(machineId)
    // A machine marked gone is not dialled even when its pin could not be removed (machinePeers.ts markGone).
    if (!peer || this.peers.gone().has(machineId)) throw this.unlinked(machineId)
    // A token error can carry the SSO service's own words (authRefresh.ts), which would become the window's close reason:
    // its kind goes to the log, a code to the window (#5366).
    const token = await this.auth.accessToken({ force: forceRefresh }).catch((error: unknown) => {
      console.log(`[relay] token failed: ${errorKind(error)}`)
      throw new RelayConnectError('SIGN_IN_UNAVAILABLE')
    })
    // `auth=http`: this relay reads a bad token refused with HTTP 401 before the upgrade (below), as a 4401.
    const url = `${this.backendWsBase}/api/web-ws?autonomousEnv=${encodeURIComponent(autonomousEnv)}&${declaredClientQuery('relay')}&auth=http`
    const ws = new WebSocket(url, [token])
    // An 'error' with no listener throws out of the emitter and takes the daemon down. The handshake's
    // once('error') below is consumed by its first emit, and nothing listens after the handshake at all;
    // this sink turns every later emit — including the one terminate() raises while CONNECTING — into a
    // plain 'close', which is what the owners actually clean up on.
    ws.on('error', () => { /* handled via 'close' */ })
    let groupSeen = this.groupSeen.get(machineId)
    if (!groupSeen) { groupSeen = new Map(); this.groupSeen.set(machineId, groupSeen) }
    const crypto = new RelaySessionCrypto({ machineId, selfIdentity: this.selfIdentity, peerPub: b64d(peer.pub), groupSeen })
    const entry: Entry = {
      machineId,
      ws,
      crypto,
      attached: new Set(),
      sink: null,
      early: [],
      onClosed: null,
      pub: peer.pub,
      lingerTimer: null,
      heartbeat: null,
      p2p: null,
      p2pPolicy: null,
      p2pPendingOpens: new Set(),
      p2pStreams: new Set(),
      streams: new Set(),
      p2pMigrating: new Map(),
      p2pFloor: new Map(),
      p2pJsonFloor: new Map(),
      p2pConfirmedAt: new Map(),
      lateNoted: new Set(),
      p2pRetryTimestamps: [],
      p2pRetryTimer: null,
      policyAsk: null,
      policyRefused: false,
      renewTimer: null,
      relayHeardAt: 0,
      browserInputAt: 0,
      upgradeAttempts: 0,
      upgradeTimer: null,
      upgradeShadow: null,
      upgradeDraining: new Map(),
      upgradeWaitResolve: null,
      upgradeOrphan: null,
      upgradeDone: false,
      browserStreams: new Map(),
      browserOpens: new Map(),
      replies: new ReplyRoutes(this.replyCounts, this.now),
    }
    entry.viewers = new RemoteViewerProxy({
      supported: () => crypto.viewerForwardingVersion === 1,
      deliver: (frame) => { entry.sink?.sendFrame(frame) },
      send: (type, payload) => {
        if (!crypto.ready || ws.readyState !== WebSocket.OPEN) return false
        try { ws.send(JSON.stringify(crypto.wrapOutgoing({ type, payload }))); return true } catch { return false }
      },
    })
    // Two phases before this connection is usable: (1) machine_select ack, (2) this daemon's own
    // e2e_hello/e2e_welcome as the "client" role — see lib/e2ee/relayClient.ts. Only once BOTH are done
    // does the app's onOutgoing/sink start receiving anything, so it never sees a half-encrypted stream.
    let selected = false
    const handshake = new Promise<void>((resolve, reject) => {
      let settled = false
      const timeout = setTimeout(() => {
        if (!settled) { settled = true; reject(new RelayConnectError('relay connect timed out')) }
      }, CONNECT_TIMEOUT_MS)
      ws.once('open', () => {
        try { ws.send(JSON.stringify(selectFrame)) } catch { /* the close handler below rejects */ }
      })
      ws.on('pong', () => { entry.relayHeardAt = Date.now() })
      ws.on('message', (raw, isBinary) => {
        entry.relayHeardAt = Date.now()
        if (!crypto.ready) {
          if (isBinary) return
          let frame: Frame
          try { frame = JSON.parse(raw.toString()) as Frame } catch { return }
          const payload = frame.payload as { machineId?: unknown; error?: unknown; p2p?: unknown; online?: unknown } | undefined
          if (frame.type === 'node_status' && payload?.online === false) {
            if (!settled) {
              settled = true; clearTimeout(timeout)
              reject(new RelayConnectError('MACHINE_OFFLINE', 1013))
            }
            return
          }
          if (!selected) {
            // The socket's very first frame, before any select, is {type:'connected',payload:{userId}} —
            // pure backend bookkeeping with no machineId. Swallow it; it answers nothing this relay asked.
            if (frame.type === 'connected' && payload?.machineId === undefined) return
            if (frame.type === 'connected' && payload?.machineId === machineId) {
              selected = true
              this.takePolicy(entry, payload.p2p)
              // Names only, never the credential: whether the backend handed us a TURN credential
              // is invisible everywhere else (not in LOG_FRAMES, which covers backendSocket, never
              // this relay client; not in the badge; not in p2p_result).
              //
              // The policy is logged, never pre-warmed here. A STUN race opens UDP sockets bound
              // to 0.0.0.0, and on Windows the firewall asks about that program the first time —
              // for a computer the person only selected, not one they are watching. begin() races
              // when a terminal actually negotiates, inside its 10s budget: the only cost is a
              // slightly later first terminal, never correctness.
              if (entry.p2pPolicy && this.p2pEnabled) {
                const p = entry.p2pPolicy
                console.log(`[p2p] policy · machine=${sid(machineId)} stun=${p.stunUrls.length}`
                  + ` turn=${p.turn ? `${p.turn.urls.length} urls` : 'NONE'} openWait=${p.openWaitMs}ms`)
              }
              try { ws.send(JSON.stringify(crypto.helloFrame())) } catch { /* the close handler below rejects */ }
              return
            }
            if (frame.type === 'machine_select_error' && payload?.machineId === machineId) {
              if (!settled) {
                settled = true; clearTimeout(timeout)
                // A listed code, else the token: the refusal becomes the window's close reason. The log keeps an
                // unlisted one (MACHINE_START_FAILED, MACHINE_START_TIMEOUT) by its code, never words (#5366).
                console.log(`[relay] select refused: ${codeOrLength(payload.error)}`)
                const code = knownCode(SELECT_REFUSALS, payload.error, 'machine_select_error')
                const { retryAfterMs, reason } = payload as { retryAfterMs?: unknown; reason?: unknown }
                // Offline closes the window's socket as the node_status answer below does (1013, try again later).
                reject(new RelayConnectError(code, code === 'MACHINE_OFFLINE' ? 1013 : undefined,
                  typeof retryAfterMs === 'number' ? retryAfterMs : undefined, reason === 'deleted' ? reason : undefined))
              }
              return
            }
            return // anything else before the select ack is unexpected — drop it
          }
          if (frame.type === 'e2e_welcome') {
            const ok = crypto.handleWelcome((frame.payload ?? {}) as Record<string, unknown>)
            if (!ok) {
              if (!settled) {
                settled = true; clearTimeout(timeout)
                // The signed list names another key for it than the one pinned here: only the person's link changes that.
                const why = this.unlinked(machineId)
                this.root.answeredOtherKey.set(machineId, peer.pub)
                reject(why.message === 'MACHINE_SET_UP_AGAIN' ? new OtherKey(why.message, why.closeCode, peer.pub) : new OtherKey('E2EE_WELCOME_INVALID', undefined, peer.pub))
              }
              return
            }
            this.root.answeredOtherKey.delete(machineId)
            this.root.deniedBy.delete(machineId)
            try { this.onSessionReady?.(machineId) } catch { /* an observer must not break the session */ }
            // Three ways p2p never even starts, and until now all three looked identical from outside —
            // the terminal just quietly stayed on the ws relay. The peer-version case is the important
            // one: a machine whose CLI predates p2p answers no offer, so NO amount of STUN or TURN can
            // help it. That is a very different problem from "ICE tried and failed".
            if (!this.p2pEnabled) {
              console.log(`[p2p] off · machine=${sid(machineId)} background session, no terminals — ws relay only`)
            } else if (!entry.p2pPolicy) {
              console.log(`[p2p] off · machine=${sid(machineId)} backend sent no policy (rollout or kill switch)`)
            } else if (crypto.terminalP2pVersion !== TERMINAL_P2P_PROTOCOL_VERSION) {
              console.log(`[p2p] off · machine=${sid(machineId)} peer speaks p2p v${crypto.terminalP2pVersion},`
                + ` we speak v${TERMINAL_P2P_PROTOCOL_VERSION} — no data channel is possible, ws relay only`)
            } else {
              this.startP2p(machineId, entry)
            }
            if (!settled) { settled = true; clearTimeout(timeout); resolve() }
            return
          }
          if (frame.type === 'e2e_denied') {
            if (!settled) {
              settled = true; clearTimeout(timeout)
              // The peer no longer trusts our identity — most commonly `harness unpair` run on ITS
              // side. Our own pinned trust is now stale too; drop it so the next attempt fails fast
              // with E2E_DENIED (same close-code-4404 mapping in localWsServer.ts) instead of
              // repeating a handshake that will only be denied again. The handshake never got as far
              // as being usable, so there is nothing more to read from this socket — close it rather
              // than leaving it dangling open.
              this.denied(machineId)
              try { ws.close(1000, 'peer denied') } catch { ws.terminate() }
              reject(this.unlinked(machineId))
            }
            return
          }
          return // anything else before the E2EE session is up is unexpected — drop it
        }
        // Session established — decrypt-then-forward / encrypt-then-send from here on.
        if (isBinary) {
          const clear = crypto.decryptTerminal(binaryBytes(raw))
          if (!clear) return // undecryptable/stale — drop, never forward ciphertext or garbage to the app
          if (clear.kind === TerminalBinaryKind.keyframe && entry.p2pMigrating.has(clear.streamId)
            && !entry.p2pStreams.has(clear.streamId)) {
            // Phase 1 of a live migration completing: the responder's reply to our WS-side terminal_resync
            // proves it has drained/snapshotted this stream as of now, so it is safe to trigger phase 2.
            this.commitMigration(machineId, entry, clear.streamId)
          } else if (entry.p2pStreams.has(clear.streamId) && !entry.p2pMigrating.has(clear.streamId)) {
            // Suppressed while p2pMigrating holds this streamId: during phase 2 the responder may still
            // legitimately emit relay-routed output for it until ITS OWN flip lands, and that must not be
            // read as p2p having broken. Nor after it, for what the relay was already carrying (lateOnRelay).
            if (this.lateOnRelay(entry, clear.streamId, clear)) return
            this.demoteP2p(machineId, entry, 'relay_binary_received')
          }
          const local = encodeTerminalLocal(clear)
          if (local) entry.sink?.sendBinary(local)
          return
        }
        let frame: Frame
        try { frame = JSON.parse(raw.toString()) as Frame } catch { return }
        if (frame.type === 'node_status' && framePayload(frame).online === false) {
          // The backend socket outlives the remote daemon. Its next incarnation has no knowledge of
          // this session's keys, even when it runs the identical CLI version. Retire the session as
          // soon as presence goes offline so the next select does a fresh authenticated handshake.
          // Keep the identity pin: going offline is not a revocation or a reason to pair again.
          entry.sink?.sendFrame(frame)
          if (this.entries.get(machineId) === entry) this.entries.delete(machineId)
          try { ws.close(1012, 'remote machine disconnected') } catch { ws.terminate() }
          return
        }
        if (frame.type === 'e2e_session_unknown') {
          // The machine's daemon has no session for this connection: it restarted while the relay kept
          // our socket, and nothing sent on these keys will open there. Retired as for node_status
          // offline, so the next select opens a new session. The pin stays: nothing was revoked.
          if (this.entries.get(machineId) === entry) this.entries.delete(machineId)
          try { ws.close(1012, 'remote session gone') } catch { ws.terminate() }
          return
        }
        if (frame.type === 'e2e_rekey') { crypto.handleRekey((frame.payload ?? {}) as Record<string, unknown>); return }
        if (frame.type === 'e2e_denied') {
          // Mid-session revoke (e.g. `harness unpair` run on the peer while this relay was already
          // live) — the peer proactively sends this instead of just going silent. Drop our now-stale
          // trust and close with the same 4404 the app already knows how to turn into "needs to be
          // linked": the `ws.on('close', ...)` handler below forwards this code verbatim to
          // `entry.onClosed`, which `localWsServer.ts` wires straight to the local client's own close.
          this.denied(machineId)
          try { ws.close(4404, 'E2E_DENIED') } catch { ws.terminate() }
          return
        }
        // The backend's own answer to this pool's ask for the policy: in the clear, as `connected` is.
        if (this.policyAnswered(machineId, entry, frame)) return
        // The relay cannot inject response bytes/headers into a local browser in plaintext, nor open or close an
        // agent browser's stream: those are sealed to this session alone.
        if (typeof frame.type === 'string' && (VIEWER_UP_TYPES.has(frame.type) || AGENT_BROWSER_UP_TYPES.has(frame.type) || AGENT_BROWSER_DOWN_TYPES.has(frame.type))
          && (!isWrapped(frame.payload) || frame.payload.__e2e?.k !== 'p')) return
        // Nor what became of a message: the app is handed relayed frames opened, and could not tell one made up here.
        if (frame.type === 'message_outcome' && !isWrapped(frame.payload)) return
        // Nor a question, a recap or an answer's result for the pair brain (applicationFrames.ts).
        if (typeof frame.type === 'string' && isPairFrameType(frame.type) && !admitRelayedPairFrame(frame)) return
        const plain = crypto.unwrapIncoming(frame)
        if (!plain) return
        const sealed = sealNumber(frame)
        const type = typeof plain.type === 'string' ? plain.type : ''
        if (TERMINAL_P2P_SIGNAL_TYPES.has(type)) {
          // p2p_promote/p2p_promote_ack belong to the upgrade orchestration below, not to
          // TerminalP2pInitiator's own protocol — it would just silently no-op on them.
          if (type === 'p2p_promote_ack') {
            const ackPayload = plain.payload as { sessionId?: unknown } | undefined
            if (typeof ackPayload?.sessionId === 'string' && ackPayload.sessionId === entry.p2p?.sessionId) {
              entry.upgradeWaitResolve?.()
            }
            return
          }
          // A shadow trial negotiates its OWN session alongside entry.p2p (the live primary) — route by
          // sessionId so its answer/candidates/abort reach it instead of being checked against (and
          // silently dropped by) the primary's handleSignal, which only matches its own sessionId.
          const signalSessionId = (plain.payload as { sessionId?: unknown } | undefined)?.sessionId
          if (entry.upgradeShadow && typeof signalSessionId === 'string' && signalSessionId === entry.upgradeShadow.sessionId) {
            void entry.upgradeShadow.handleSignal(type, plain.payload)
          } else {
            void entry.p2p?.handleSignal(type, plain.payload)
          }
          return
        }
        // Frames held for a window not yet attached come before any channel: no seal number is needed for them.
        if (entry.early) entry.early.push(plain)
        else this.forward(entry, plain, sealed)
      })
      ws.once('close', (code) => {
        if (!settled) {
          settled = true; clearTimeout(timeout)
          // The code alone: the backend's close words would become the window's close reason (#5366).
          reject(new RelayConnectError('relay closed before session ready', code))
        }
      })
      ws.once('error', (err) => {
        if (!settled) { settled = true; clearTimeout(timeout); reject(err instanceof Error ? err : new Error(String(err))) }
      })
      // The backend refused before the upgrade (HTTP 401 to a socket that sent auth=http): a 401 is the 4401 it used to close with, which
      // connect() answers with one refresh. With this listener `ws` leaves the request open, so it is ended here.
      ws.once('unexpected-response', (_req, res) => {
        if (!settled) {
          settled = true; clearTimeout(timeout)
          reject(new RelayConnectError(`relay refused: HTTP ${res.statusCode ?? 0}`, res.statusCode === 401 ? 4401 : undefined))
        }
        ws.terminate()
      })
    })
    try {
      await handshake
    } catch (err) {
      entry.viewers?.close()
      // A rejected handshake MUST take the socket down with it. Only `e2e_denied` used to; the timeout
      // (peer never answered e2e_hello) and `machine_select_error` just dropped their reference, leaving
      // an OPEN socket nothing could reach — not in `entries`, no heartbeat, but still auto-answering
      // backend's pings — and the app's select retries leaked one more each time (175 concurrent
      // sockets from one user on a single backend pod, 2026-09-15). A clean close(1000) so backend logs
      // an ordinary disconnect; `ws` bounds the wait for the peer's close frame at 30s (closeTimeout)
      // and terminates on its own after that, so a mute peer cannot turn this back into a leak.
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.close(1000, 'handshake failed') } catch { ws.terminate() }
      } else if (ws.readyState === WebSocket.CONNECTING) {
        ws.terminate()
      }
      throw err
    }
    // Unlinked, or linked with another key, while it was dialled: this session is not that machine's any more.
    const stale = this.staleness(machineId, peer.pub)
    if (stale) {
      this.end(entry)
      throw stale
    }
    // Handshake done — from here on, a close is the entry's real end-of-life, not a handshake failure.
    ws.on('close', (code, reasonBuf) => {
      if (crypto.ready) this.seen(machineId)
      entry.viewers?.close()
      entry.heartbeat?.stop()
      if (entry.lingerTimer) clearTimeout(entry.lingerTimer)
      entry.lingerTimer = null
      if (entry.p2pRetryTimer) clearTimeout(entry.p2pRetryTimer)
      if (entry.upgradeTimer) clearTimeout(entry.upgradeTimer)
      if (entry.renewTimer) clearTimeout(entry.renewTimer)
      entry.policyAsk?.done()
      void entry.upgradeShadow?.stop('relay_closed', false)
      void entry.upgradeOrphan?.stop('relay_closed', false)
      void entry.p2p?.stop('relay_closed', false)
      entry.p2p = null
      // An invalidated/retired socket can finish closing after its replacement has already dialed.
      if (this.entries.get(machineId) === entry) this.entries.delete(machineId)
      // The window closes with this reason (localWsServer.ts), read by code: a listed code passes, any words do not (#5366).
      entry.onClosed?.(code, knownCode(SELECT_REFUSALS, reasonBuf?.toString() ?? '', 'RELAY_CLOSED'))
    })
    entry.heartbeat = watchSocketLiveness(ws, {
      onIdle: (idleMs) => console.log(`[relay] ${machineId.slice(0, 8)} no traffic for ${Math.round(idleMs / 1000)}s — terminating`),
      // A wake can end the socket too, and never reaches onIdle (wsLiveness.ts, the wake branch).
      onWake: (sleptMs, givingUp) => console.log(`[relay] ${machineId.slice(0, 8)} woke after ${Math.round(sleptMs / 1000)}s asleep — ${givingUp ? 'giving up on the link' : 're-probing'}`),
      // The relay socket ends at the backend, which hung up on it while we slept.
      peerGivesUpAfterMs: BACKEND_IDLE_DEADLINE_MS,
      // Piggybacked sweep for a migration that never completed (pane closed mid-flight, responder never
      // answered, etc.) — no dedicated timer needed, this tick is frequent enough (20s) against the 30s TTL.
      onTick: () => {
        if (entry.p2pMigrating.size === 0) return
        const cutoff = Date.now() - P2P_MIGRATION_TTL_MS
        for (const [streamId, startedAt] of entry.p2pMigrating) {
          if (startedAt < cutoff) entry.p2pMigrating.delete(streamId)
        }
      },
    })
    this.entries.set(machineId, entry)
    return entry
  }

  /** One opened frame from the machine, over the relay, to the clients attached. */
  private forward(entry: Entry, plain: Frame, sealed: number | null = null): void {
    // Forward the real frame FIRST: for `terminal_ready`, the Desktop app's TerminalSession learns
    // its streamId from THIS frame — noteTerminalResponse's own terminal_link_mode frame (sent
    // synchronously inside it) must arrive after, or the app-side stream-id match silently drops it
    // (streamId is still null at that point, since terminal_ready — the thing that sets it — has
    // not been delivered yet).
    if (entry.sink && entry.viewers?.receive(plain)) return
    entry.sink?.sendFrame(plain)
    this.noteTerminalResponse(entry, plain, 'relay', sealed)
    this.noteBrowserResponse(entry, plain)
  }

  private sessionFor(machineId: string, entry: Entry, client: AttachedClient | null = null): RelaySession {
    // Several local views share this upstream connection. Keep each view's terminal lease
    // distinct, but stable across its opens (and across relay/P2P transport changes).
    const viewId = randomUUID()
    let detached = false
    return {
      send: async (frame) => {
        // Before a browser frame takes its own path: every request's reply is its sender's alone. The pool's own sends
        // (no client: a migration's terminal_resync) have nobody waiting.
        const requestId = framePayload(frame).requestId
        if (client && typeof frame.type === 'string' && typeof requestId === 'string') entry.replies.record(client, frame.type, requestId)
        if (typeof frame.type === 'string' && AGENT_BROWSER_DOWN_TYPES.has(frame.type)) return this.sendBrowserFrame(machineId, entry, frame)
        if (frame.type === 'terminal_open') {
          frame = { ...frame, payload: { ...framePayload(frame), viewId } }
        }
        const payload = framePayload(frame)
        let useP2p = typeof payload.streamId === 'string' && entry.p2pStreams.has(payload.streamId)
        if (frame.type === 'terminal_open' && typeof payload.requestId === 'string' && entry.p2p) {
          useP2p = entry.p2p.isReady || await entry.p2p.waitUntilReady(entry.p2pPolicy?.openWaitMs ?? 1_500)
          if (useP2p) entry.p2pPendingOpens.add(payload.requestId)
          else this.reportP2pResult(entry, 'relay', undefined, 'open_wait_elapsed')
        }
        const wrapped = entry.crypto.wrapOutgoing(frame)
        const closingStreamId = frame.type === 'terminal_close' && typeof payload.streamId === 'string'
          ? payload.streamId
          : null
        if (useP2p && entry.p2p?.send(JSON.stringify(wrapped))) {
          // The window's own heartbeat has no answer to wait for.
          if (frame.type !== 'terminal_alive' && frame.type !== 'terminal_ack') entry.p2p.asked()
          if (closingStreamId) {
            entry.p2pStreams.delete(closingStreamId)
            entry.streams.delete(closingStreamId)
            entry.p2pMigrating.delete(closingStreamId)
            this.forgetFloor(entry, closingStreamId)
            this.watchLink(entry)
          }
          return
        }
        try { entry.ws.send(JSON.stringify(wrapped)) } catch { /* closed — onClosed will fire */ }
        if (useP2p) this.demoteP2p(machineId, entry, 'send_failed')
        if (closingStreamId) {
          entry.streams.delete(closingStreamId)
          entry.p2pMigrating.delete(closingStreamId)
          this.forgetFloor(entry, closingStreamId)
        }
      },
      sendBinary: async (clear) => {
        const sealed = entry.crypto.encryptTerminal(clear)
        if (!sealed) return
        if (clear.kind === TerminalBinaryKind.browser) return this.sendBrowserBinary(machineId, entry, clear.streamId, sealed)
        const wantsP2p = entry.p2pStreams.has(clear.streamId)
        // A burst of large frames (a chunked upload's chunks, fired back-to-back) can push the data
        // channel's send buffer over TERMINAL_P2P_MAX_BUFFERED_BYTES well before the real network has
        // drained it — sendWithBackpressureRetry gives that ONE bounded chance to clear before this
        // falls through to relay-and-demote, instead of misreading a busy channel as a dead one. A
        // plain successful send resolves in microseconds, so timing the call is enough to tell "it had
        // to wait" apart from the ordinary case without threading a reporting hook through the p2p class.
        const startedAt = Date.now()
        const p2pSent = wantsP2p && await entry.p2p?.sendWithBackpressureRetry(Buffer.from(sealed))
        const waited = Date.now() - startedAt >= 50
        if (waited) {
          console.log(`[p2p] backpressure · machine=${sid(machineId)} drained=${p2pSent ? 'yes' : 'no'} after=${Date.now() - startedAt}ms`)
        }
        if (p2pSent) { entry.p2p?.asked(); return }
        const p2pFailed = wantsP2p
        try { entry.ws.send(sealed, { binary: true }) } catch { /* closed — onClosed will fire */ }
        if (p2pFailed) this.demoteP2p(machineId, entry, 'send_failed')
      },
      detach: () => {
        if (detached) return
        detached = true
        // This client only; the upstream stays for whoever else is on it, and lingers a while for
        // the next select once nobody is.
        if (client) { entry.attached.delete(client); entry.replies.left(client) }
        bindAttached(entry)
        if (entry.attached.size > 0) return
        if (this.entries.get(machineId) !== entry) return
        entry.viewers?.reset()
        entry.lingerTimer = setTimeout(() => {
          if (!entry.sink) {
            if (entry.p2pRetryTimer) clearTimeout(entry.p2pRetryTimer)
            if (entry.upgradeTimer) clearTimeout(entry.upgradeTimer)
            if (entry.renewTimer) clearTimeout(entry.renewTimer)
            entry.policyAsk?.done()
            void entry.upgradeShadow?.stop('idle', false)
            void entry.upgradeOrphan?.stop('idle', false)
            void entry.p2p?.stop('idle', false)
            entry.p2p = null
            try { entry.ws.close(1000, 'idle') } catch { /* ignore */ }
            if (this.entries.get(machineId) === entry) this.entries.delete(machineId)
          }
        }, this.lingerMs)
        entry.lingerTimer.unref?.()
      },
    }
  }

  private startP2p(machineId: string, entry: Entry): void {
    const policy = entry.p2pPolicy && usablePolicy(entry.p2pPolicy)
    // The p2p-off guard lives HERE, not only at the dial-time call: scheduleP2pRetry() re-enters
    // through this same method, and a background pool must stay relay-only through every retry too.
    if (!policy || entry.p2p || !this.p2pEnabled) return
    let wasDirect = false
    const turnFirst = !!policy.turn && Date.now() - (this.turnOnly.get(machineId) ?? -Infinity) < P2P_TURN_FIRST_MEMORY_MS
    if (turnFirst) console.log(`[p2p] turn first · machine=${sid(machineId)} — only TURN reached it last time`)
    const p2p: TerminalP2pInitiator = new TerminalP2pInitiator({
      policy,
      relayOnly: turnFirst,
      sendSignal: (type, payload) => {
        const wrapped = entry.crypto.wrapOutgoing({ type, payload })
        try { entry.ws.send(JSON.stringify(wrapped)) } catch { /* relay close handles cleanup */ }
      },
      onData: (data) => this.handleP2pData(entry, data),
      // Milestones, so a slow setup can be attributed instead of guessed at: our own gather runs from
      // start to `offer-sent` (setLocalDescription awaits gathering — nothing here trickles), the peer's
      // gather plus one relay round trip lands on `answer-in`, and everything after that is ICE
      // connectivity checks. A 10s failure looks completely different depending on which gap owns it.
      onStep: (step, elapsedMs) => {
        console.log(`[p2p] step · machine=${sid(machineId)} ${step} +${Math.round(elapsedMs)}ms`)
      },
      onState: (state, setupMs, reason) => {
        if (state === 'direct') {
          wasDirect = true
          // No explicit retry-budget reset here any more: p2pRetryTimestamps is a rolling window, so a
          // connection that's been healthy for a while already has an empty recent window on its own.
          // 'relayed' distinguishes a Cloudflare TURN path from a truly direct one. Both are "p2p" as far
          // as the terminal is concerned, but only one of them is billed per GB.
          const relayed = p2p.transport === 'relay'
          if (relayed) this.turnOnly.set(machineId, Date.now()); else this.turnOnly.delete(machineId)
          console.log(`[p2p] connected · machine=${sid(machineId)} via=${relayed ? 'turn' : 'direct'} setup=${Math.round(setupMs)}ms`)
          this.reportP2pResult(entry, 'direct', setupMs, relayed ? 'relayed' : undefined)
          this.promoteOpenStreams(machineId, entry)
          this.watchLink(entry)
          if (relayed && !entry.upgradeDone) this.scheduleUpgradeAttempt(machineId, entry)
          // A link through TURN lives only as long as its credential.
          this.scheduleRenewal(machineId, entry)
        } else if (state === 'failed' && !wasDirect) {
          console.log(`[p2p] gave up · machine=${sid(machineId)} reason=${reason ?? 'unknown'} after=${Math.round(setupMs)}ms`
            + ` · ${p2p.negotiationFacts} — terminals stay on the ws relay`)
          this.reportP2pResult(entry, reason === 'negotiation_timeout' ? 'timeout' : 'failed', setupMs, reason)
          // TURN-first failing says the path changed: the next attempt gathers everything again.
          if (turnFirst) this.turnOnly.delete(machineId)
          // Without this the entry is stuck: entry.p2p still points at this now-finished instance, and
          // startP2p()'s own guard (`if (!policy || entry.p2p) return`) would block every future attempt
          // forever — previously the only way out was a full entry teardown (network drop).
          entry.p2p = null
          this.scheduleP2pRetry(machineId, entry)
        }
      },
      // Only the live link's failure is a fall: one moved off and kept (upgradeOrphan) fails at its credential's end.
      onUnavailable: (reason) => { if (entry.p2p === p2p) this.demoteP2p(machineId, entry, reason) },
      ...this.probeDeps(machineId, entry, () => p2p),
    })
    entry.p2p = p2p
    p2p.start()
  }

  /** What a link asked whether it is there needs from the pool (linkProbe.ts): the relay is asked at the same
   *  moment, with a ping the backend answers, so a verdict can tell a quiet link from a network that is gone. */
  private probeDeps(machineId: string, entry: Entry, link: () => TerminalP2pInitiator): Pick<TerminalP2pInitiatorDeps, 'onProbe' | 'onQuiet'> {
    return {
      onProbe: () => { try { entry.ws.ping() } catch { /* relay close handles cleanup */ } },
      onQuiet: (probedAt) => this.quietLink(machineId, entry, link(), probedAt),
    }
  }

  /** The live link brought nothing back for its probe. Its terminals go back onto the relay at once, by the
   *  demotion every other failure takes, and the retry asks for a policy first. Only when the relay itself was
   *  heard since the probe went out: with both silent it is the network, the app says so as it always has, and
   *  moving terminals onto a relay that is not there mends nothing. */
  private quietLink(machineId: string, entry: Entry, p2p: TerminalP2pInitiator, probedAt: number): void {
    if (entry.p2p !== p2p) return
    if (entry.relayHeardAt < probedAt) {
      console.log(`[p2p] quiet link, quiet relay · machine=${sid(machineId)} — the network: nothing moved`)
      return
    }
    this.demoteP2p(machineId, entry, 'quiet_link')
  }

  /** The live link is asked when silent only while a terminal is open on it: a link with none costs no timer
   *  and no byte. Called wherever `p2pStreams` or the link itself changes. */
  private watchLink(entry: Entry): void {
    entry.p2p?.watch(entry.p2pStreams.size > 0)
  }

  /** The backend's policy, from `connected` or from the answer to `askPolicy`. One that is no policy turns the
   *  peer link off, as it does at the select. */
  private takePolicy(entry: Entry, raw: unknown): void {
    entry.p2pPolicy = p2pPolicy(raw)
  }

  /**
   * Asks the backend for the policy of this moment, on the socket this entry has: the TURN credential in
   * `connected` ends, and until #6191 a new one came only with a new socket. Settled by the answer, by a refusal
   * or after P2P_POLICY_WAIT_MS, never rejected: the caller goes on with the policy the entry then holds. An older
   * backend refuses the type at once (P2P_TYPE_REJECTED) and is not asked again on this socket.
   */
  private askPolicy(entry: Entry): Promise<void> {
    if (entry.policyRefused) return Promise.resolve()
    if (entry.policyAsk) return entry.policyAsk.settled
    let done!: () => void
    const settled = new Promise<void>((resolve) => {
      const timer = setTimeout(() => done(), P2P_POLICY_WAIT_MS)
      timer.unref?.()
      done = () => {
        clearTimeout(timer)
        if (entry.policyAsk?.done === done) entry.policyAsk = null
        resolve()
      }
    })
    entry.policyAsk = { done, settled }
    try { entry.ws.send(JSON.stringify({ type: 'p2p_policy' })) } catch { done() }
    return settled
  }

  /** The backend's answer to `askPolicy`, or its refusal. True when the frame was this pool's to take. */
  private policyAnswered(machineId: string, entry: Entry, frame: Frame): boolean {
    if (frame.type === 'p2p_policy') {
      const payload = framePayload(frame)
      if (payload.machineId !== machineId) return true
      this.takePolicy(entry, payload.p2p)
      entry.policyAsk?.done()
      return true
    }
    // It names no frame, so one meant for another settles the ask too: accepted, the policy in hand is kept either way.
    if (frame.type !== 'p2p_transport_error' || !entry.policyAsk) return false
    if (framePayload(frame).code === 'P2P_TYPE_REJECTED') {
      entry.policyRefused = true
      console.log(`[p2p] policy ask refused · machine=${sid(machineId)} — an older backend: the policy of the select is kept`)
    }
    entry.policyAsk.done()
    return true
  }

  /**
   * Arms the renewal of the live link's TURN credential: a margin before its end (see the constants), and each
   * link at its own random moment in the first half of that margin. Nothing for a direct link, which uses no
   * credential, nor for one whose backend did not say how long it has. `retry`: the last try got nowhere.
   */
  private scheduleRenewal(machineId: string, entry: Entry, retry = false): void {
    if (entry.renewTimer) { clearTimeout(entry.renewTimer); entry.renewTimer = null }
    const link = entry.p2p
    const life = link?.turnLife
    if (!link || !life || link.transport !== 'relay') return
    const now = Date.now()
    if (now >= life.endsAt) return
    const margin = Math.min(P2P_RENEW_MARGIN_MAX_MS, Math.max(P2P_RENEW_MARGIN_MIN_MS, (life.endsAt - life.handedAt) / 5))
    const delay = retry
      ? P2P_RENEW_RETRY_MS
      : Math.max(0, life.endsAt - margin + this.random() * P2P_RENEW_SPREAD * margin - now)
    this.armRenewal(machineId, entry, delay)
  }

  private armRenewal(machineId: string, entry: Entry, delay: number): void {
    entry.renewTimer = setTimeout(() => {
      entry.renewTimer = null
      if (this.entries.get(machineId) === entry) void this.renew(machineId, entry)
    }, delay)
    entry.renewTimer.unref?.()
  }

  /**
   * Moves the live link onto a credential that has not ended, before its own does: asks for the policy (once),
   * and if the answer is a newer credential negotiates a second link with it beside the live one and cuts over
   * by the TURN-to-direct upgrade's own steps (`attemptUpgrade`, `promoteShadow`), so nothing is lost and a
   * failure anywhere leaves the live link as it was. Past the end nothing is tried: the link is then quiet,
   * `quietLink` puts its terminals on the relay and the retry asks first.
   */
  private async renew(machineId: string, entry: Entry): Promise<void> {
    const link = entry.p2p
    const life = link?.turnLife
    if (!link || !life || !link.isReady || link.transport !== 'relay') return
    const now = Date.now()
    if (now >= life.endsAt) return
    // One move at a time: a TURN-to-direct trial in flight ends within seconds, and a direct link needs no renewal.
    const handOnBrowser = now - entry.browserInputAt < P2P_RENEW_HAND_MS && [...entry.browserStreams.values()].includes(link)
    if (entry.upgradeShadow || (handOnBrowser && now < life.endsAt - P2P_RENEW_LAST_MS)) {
      this.armRenewal(machineId, entry, P2P_RENEW_HAND_RECHECK_MS)
      return
    }
    const newer = (): boolean => (entry.p2pPolicy?.turnLife?.endsAt ?? 0) > life.endsAt + P2P_RENEW_NEWER_MS
    if (!newer()) {
      await this.askPolicy(entry)
      if (this.entries.get(machineId) !== entry || entry.p2p !== link) return
    }
    const left = Math.round((life.endsAt - Date.now()) / 1000)
    if (!newer()) {
      console.log(`[p2p-renew] no newer credential yet · machine=${sid(machineId)} — this one ends in ${left}s, asking again in ${P2P_RENEW_RETRY_MS / 1000}s`)
      this.scheduleRenewal(machineId, entry, true)
      return
    }
    console.log(`[p2p-renew] moving the link · machine=${sid(machineId)} — its credential ends in ${left}s`)
    this.attemptUpgrade(machineId, entry, 'renew')
  }

  private handleP2pData(entry: Entry, data: TerminalP2pData): void {
    if (typeof data !== 'string') {
      const clear = entry.crypto.decryptTerminal(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      if (!clear) return
      if (clear.kind === TerminalBinaryKind.browser) {
        const local = encodeTerminalLocal(clear)
        if (local) entry.sink?.sendBinary(local)
        return
      }
      if (clear.kind !== TerminalBinaryKind.output && clear.kind !== TerminalBinaryKind.keyframe
        && clear.kind !== TerminalBinaryKind.sync) return
      // The first numbered frame the channel brings for this stream: the line below which a relay frame is a late one.
      if (!entry.p2pFloor.has(clear.streamId)) entry.p2pFloor.set(clear.streamId, clear.seq)
      // Phase 2 of a live migration confirmed: the responder has committed its own flip and this
      // stream's bytes are now genuinely arriving over p2p — safe to re-arm the ordinary
      // demote-on-mismatch rule for it (see the guard in the ws binary handler above).
      if (entry.p2pMigrating.delete(clear.streamId)) entry.p2pConfirmedAt.set(clear.streamId, Date.now())
      // Drain-barrier confirmation for a TURN-to-direct upgrade in flight (promoteShadow() phase 1):
      // this keyframe is the OLD (still-primary) connection's answer to the resync it sent to itself
      // over p2p, proving everything before that point has been accounted for.
      if (entry.upgradeDraining.delete(clear.streamId) && entry.upgradeDraining.size === 0) {
        entry.upgradeWaitResolve?.()
      }
      const local = encodeTerminalLocal(clear)
      if (local) entry.sink?.sendBinary(local)
      return
    }
    let wrapped: Frame
    try { wrapped = JSON.parse(data) as Frame } catch { return }
    if (typeof wrapped.type !== 'string' || !TERMINAL_P2P_UP_TYPES.has(wrapped.type)) return
    const plain = entry.crypto.unwrapIncoming(wrapped)
    if (!plain) return
    entry.sink?.sendFrame(plain) // real frame before the derived terminal_link_mode — see comment above
    this.noteTerminalResponse(entry, plain, 'p2p', sealNumber(wrapped))
    this.noteBrowserResponse(entry, plain)
  }

  /** An agent browser stream's control frame: on the channel the stream opened on. A frame that channel refuses goes
   *  over the relay (the machine keeps the stream's route whichever wire its frames come on), and the lost channel's
   *  streams end. An open takes the direct link when there is one, waiting for it as a terminal's open does. */
  private async sendBrowserFrame(machineId: string, entry: Entry, frame: Frame): Promise<void> {
    const payload = framePayload(frame)
    let channel: TerminalP2pInitiator | null
    if (frame.type === 'agent_browser_open') {
      if (typeof payload.requestId !== 'string') return
      const p2p = entry.p2p
      const ready = !!p2p && (p2p.isReady || await p2p.waitUntilReady(entry.p2pPolicy?.openWaitMs ?? 1_500))
      channel = ready && entry.p2p === p2p ? p2p : null
      if (entry.browserOpens.size >= BROWSER_OPENS_MAX) entry.browserOpens.delete(entry.browserOpens.keys().next().value!)
      entry.browserOpens.set(payload.requestId, channel)
    } else {
      const streamId = typeof payload.streamId === 'string' ? payload.streamId : ''
      channel = entry.browserStreams.get(streamId) ?? null
      if (frame.type === 'agent_browser_close') entry.browserStreams.delete(streamId)
    }
    const wrapped = JSON.stringify(entry.crypto.wrapOutgoing(frame))
    const direct = !!channel && channel === entry.p2p
    if (direct && channel!.send(wrapped, false)) return
    try { entry.ws.send(wrapped) } catch { /* closed — onClosed will fire */ }
    if (direct) this.demoteP2p(machineId, entry, 'send_failed')
  }

  /** An agent browser stream's keys and mouse: on its own channel only, never moved onto the relay. */
  private async sendBrowserBinary(machineId: string, entry: Entry, streamId: string, sealed: Uint8Array): Promise<void> {
    const channel = entry.browserStreams.get(streamId) ?? null
    if (!channel) {
      try { entry.ws.send(sealed, { binary: true }) } catch { /* closed — onClosed will fire */ }
      return
    }
    // A stream still bound to a channel that is gone was closed with it: what the page sends for it goes nowhere.
    if (channel !== entry.p2p) return
    entry.browserInputAt = Date.now()
    if (await channel.sendWithBackpressureRetry(Buffer.from(sealed), false)) { channel.asked(); return }
    if (entry.p2p === channel) this.demoteP2p(machineId, entry, 'send_failed')
  }

  /** The machine's word on a browser stream: its open's result binds it to the channel the open went on. */
  private noteBrowserResponse(entry: Entry, frame: Frame): void {
    const payload = framePayload(frame)
    const streamId = typeof payload.streamId === 'string' ? payload.streamId : ''
    if (frame.type === 'agent_browser_close') { entry.browserStreams.delete(streamId); return }
    if (frame.type !== 'agent_browser_open_result' || typeof payload.requestId !== 'string') return
    const channel = entry.browserOpens.get(payload.requestId) ?? null
    entry.browserOpens.delete(payload.requestId)
    if (!streamId) return
    entry.browserStreams.set(streamId, channel)
    // Opened on a channel that went while the machine answered.
    if (channel && channel !== entry.p2p) this.closeBrowserStream(entry, streamId)
  }

  /** A browser stream whose channel went: the app is told `route` (its panel reconnects once by itself), and the
   *  machine is told over the relay, so its exec ends. */
  private closeBrowserStream(entry: Entry, streamId: string): void {
    entry.browserStreams.delete(streamId)
    entry.sink?.sendFrame({ type: 'agent_browser_close', payload: { streamId, reason: 'route' } })
    const close = entry.crypto.wrapOutgoing({ type: 'agent_browser_close', payload: { streamId } })
    try { entry.ws.send(JSON.stringify(close)) } catch { /* relay close handles cleanup */ }
  }

  /** Every browser stream on [channel] ends with it. */
  private closeBrowserStreamsOn(entry: Entry, channel: TerminalP2pInitiator | null): void {
    if (!channel) return
    for (const [streamId, on] of [...entry.browserStreams]) if (on === channel) this.closeBrowserStream(entry, streamId)
  }

  /**
   * Which of the three paths this stream's bytes are on, for the local app's badge.
   *
   *   'p2p'   — ICE nominated a direct candidate pair.
   *   'turn'  — there IS a data channel, but ICE could only nominate a relay pair, so every byte goes
   *             through Cloudflare TURN. Still WebRTC, still E2EE, but billed per GB.
   *   'relay' — no data channel at all; the bytes are riding the backend WebSocket.
   *
   * 'turn' is additive: 'relay' keeps the exact meaning it has always had, so an older Desktop simply
   * drops the unknown value and shows no badge rather than mislabelling a TURN session as a WS one.
   *
   * A null `transport` (channel open but werift exposed no candidate pair yet) reads as 'p2p' — the
   * same optimistic answer this frame already gave before TURN existed.
   */
  private linkMode(entry: Entry, streamId: string): 'p2p' | 'turn' | 'relay' {
    if (!entry.p2pStreams.has(streamId)) return 'relay'
    return entry.p2p?.transport === 'relay' ? 'turn' : 'p2p'
  }

  /** [sealed]: the frame's pairwise seal number, when it had one (`sealNumber`). */
  private noteTerminalResponse(entry: Entry, frame: Frame, transport: 'p2p' | 'relay', sealed: number | null = null): void {
    const payload = framePayload(frame)
    const streamId = typeof payload.streamId === 'string' ? payload.streamId : ''
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : ''
    if (transport === 'p2p' && streamId && sealed !== null && !entry.p2pJsonFloor.has(streamId)) entry.p2pJsonFloor.set(streamId, sealed)
    // Any p2p-delivered frame for a stream still being migrated is itself proof the responder has
    // committed its flip — re-arm the ordinary demote-on-mismatch rule below for it.
    if (transport === 'p2p' && streamId && entry.p2pMigrating.delete(streamId)) entry.p2pConfirmedAt.set(streamId, Date.now())
    if (frame.type === 'terminal_ready' && requestId && streamId) {
      entry.streams.add(streamId) // the full "open, any transport" registry promoteOpenStreams() walks
      if (entry.p2pPendingOpens.delete(requestId) && transport === 'p2p') { entry.p2pStreams.add(streamId); this.watchLink(entry) }
      // Tell the local app (Desktop) which transport this stream just came up on — derived from
      // entry.p2pStreams' own post-update membership (the routing source of truth just above), not a
      // naive echo of `transport`, so a stale/duplicate terminal_ready can never report a mode that
      // doesn't match what's actually routing.
      entry.sink?.sendFrame({ type: 'terminal_link_mode', payload: { streamId, mode: this.linkMode(entry, streamId) } })
    } else if (frame.type === 'terminal_error' && requestId) {
      entry.p2pPendingOpens.delete(requestId)
    } else if (frame.type === 'terminal_closed' && streamId) {
      entry.p2pStreams.delete(streamId)
      entry.streams.delete(streamId)
      entry.p2pMigrating.delete(streamId)
      this.forgetFloor(entry, streamId)
      this.watchLink(entry)
    }
    // A non-terminal_ready frame for a stream still marked p2p but physically delivered over relay: a
    // quieter, single-stream demotion than demoteP2p() (which also tears down the whole p2p connection)
    // — still worth telling the local app about, since its badge would otherwise go stale. Suppressed
    // while p2pMigrating holds this streamId — see the ws binary handler's matching guard.
    // Not one that was already on the relay when the stream moved (lateOnRelay): handed on above, it changes no route.
    if (transport === 'relay' && streamId && entry.p2pStreams.has(streamId) && !entry.p2pMigrating.has(streamId)
      && this.lateOnRelay(entry, streamId, { json: typeof frame.type === 'string' ? frame.type : '', sealed })) return
    if (transport === 'relay' && streamId && !entry.p2pMigrating.has(streamId) && entry.p2pStreams.delete(streamId)) {
      this.forgetFloor(entry, streamId)
      this.watchLink(entry)
      entry.sink?.sendFrame({ type: 'terminal_link_mode', payload: { streamId, mode: 'relay' } })
    }
  }

  /**
   * Whether [clear], delivered over the relay for a stream on the channel, is a late one: sent before the machine moved
   * the stream, and only now arriving. The phone's rule (mobile/lib/p2p/terminal_p2p_plugin.dart `_lateOnRelay`).
   *
   * The relay is the slower wire: what the machine put on it before its flip routinely lands after the channel's first
   * frame for the stream. Taken for the channel breaking, it gave the whole channel up, every terminal on it, 0.4 to 1.1 s
   * after it came up (#6187). Late is told by number: everything the machine sent before its flip is numbered below the
   * channel's first frame for the stream (`p2pFloor`). A relay frame at or above it means the machine really is back on
   * the relay, and demotes as before. Until a numbered frame has come (the move confirmed by a JSON frame), a short grace
   * after the confirmation stands in.
   *
   * A late terminal frame is dropped, not handed on: the window has had the channel's first frame, numbered past it, and
   * so has already asked for a resync at that gap (or holds a keyframe that drew past it); handed on after it, the window
   * would take it for a gap of its own and ask again.
   *
   * The machine's JSON answers for the stream are sealed in a sequence of their own, so they have their own line: the
   * seal number of the first JSON frame the channel brought for the stream (`p2pJsonFloor`), else the same grace. A late
   * one is handed on as any answer is; it only does not take the stream off the channel, as one from the machine
   * really back on the relay does (noteTerminalResponse).
   */
  private lateOnRelay(entry: Entry, streamId: string, frame: { seq: number } | { json: string; sealed: number | null }): boolean {
    const json = 'json' in frame
    const floor = (json ? entry.p2pJsonFloor : entry.p2pFloor).get(streamId)
    const number = json ? frame.sealed : frame.seq
    const confirmedAt = entry.p2pConfirmedAt.get(streamId)
    const late = floor !== undefined ? number !== null && number < floor
      : confirmedAt !== undefined && Date.now() - confirmedAt < P2P_LATE_RELAY_GRACE_MS
    if (late && !entry.lateNoted.has(streamId)) {
      entry.lateNoted.add(streamId)
      console.log(`[p2p] late relay frame · machine=${sid(entry.machineId)} stream=${sid(streamId)} `
        + `${json ? `${logSafeType(frame.json)} n=${number}` : `seq=${number}`}${floor === undefined ? '' : ` < ${floor}`} · kept on p2p`)
    }
    return late
  }

  private forgetFloor(entry: Entry, streamId: string): void {
    entry.p2pFloor.delete(streamId)
    entry.p2pJsonFloor.delete(streamId)
    entry.p2pConfirmedAt.delete(streamId)
    entry.lateNoted.delete(streamId)
  }

  private demoteP2p(machineId: string, entry: Entry, reason: string): void {
    // The ONE place every demotion converges, regardless of cause (a bad send, ICE failing outright,
    // or ICE failing after this connection had already been direct for a while) — log here rather than
    // at each call site so none of them can silently fall through with zero trace. This was the exact
    // gap that made a real production case ("machine-remote-2 stuck on relay, remote-1 stayed p2p")
    // untraceable: the connection HAD been direct, then failed, and nothing printed a single line
    // about it — 'failed && !wasDirect' in startP2p()'s onState is the only sibling that already logs,
    // and it deliberately does not cover this case (see that method's own comment).
    console.log(`[p2p] demoted · machine=${sid(machineId)} reason=${reason} streams=${entry.p2pStreams.size}`)
    // The primary just died (or is dying) — an upgrade trial in flight for it no longer means anything,
    // and scheduleP2pRetry() below is about to take over recovery via the normal path anyway.
    if (entry.upgradeTimer) { clearTimeout(entry.upgradeTimer); entry.upgradeTimer = null }
    if (entry.renewTimer) { clearTimeout(entry.renewTimer); entry.renewTimer = null }
    if (entry.upgradeShadow) { void entry.upgradeShadow.stop('primary_demoted', true); entry.upgradeShadow = null }
    entry.upgradeDraining.clear()
    entry.upgradeWaitResolve = null
    const p2p = entry.p2p
    entry.p2p = null
    // Opens still waiting on this channel are kept: their result, when it comes, closes the stream (noteBrowserResponse).
    this.closeBrowserStreamsOn(entry, p2p)
    const streamIds = [...entry.p2pStreams]
    entry.p2pStreams.clear()
    entry.p2pPendingOpens.clear()
    // A line set on this channel says nothing of the next one.
    entry.p2pFloor.clear()
    entry.p2pJsonFloor.clear()
    entry.p2pConfirmedAt.clear()
    entry.lateNoted.clear()
    for (const streamId of streamIds) {
      entry.p2pMigrating.delete(streamId)
      const resync = entry.crypto.wrapOutgoing({ type: 'terminal_resync', payload: { streamId } })
      try { entry.ws.send(JSON.stringify(resync)) } catch { /* relay close handles cleanup */ }
      entry.sink?.sendFrame({ type: 'terminal_link_mode', payload: { streamId, mode: 'relay' } })
    }
    if (streamIds.length > 0) this.reportP2pResult(entry, 'dropped', undefined, reason)
    void p2p?.stop(reason)
    this.scheduleP2pRetry(machineId, entry)
  }

  /**
   * One retry policy for both ways an entry ends up needing p2p back: never reached 'direct' at all,
   * or reached it once and then got demoted. Either way `entry.p2p` is null here (the failed/demoted
   * instance already cleared it) so `startP2p`'s own guard will accept the retry once the timer fires.
   *
   * The budget is a ROLLING window (P2P_RETRY_HOURLY_CAP attempts within the trailing
   * P2P_RETRY_WINDOW_MS), not a lifetime total — see the constants' own comment for why: the reason a
   * connection can't reach p2p right now is often no longer true an hour from now (a changed IP, a
   * router reboot, a NAT binding that thawed), and a connection that burned its whole budget hours ago
   * should still get another shot rather than being stuck on relay for the rest of the daemon's uptime.
   */
  private scheduleP2pRetry(machineId: string, entry: Entry): void {
    // Every outcome below gets a line — this used to be silent end to end, which is exactly what made
    // "did it even try to retry?" unanswerable from harness.log for the machine-remote-2 case this
    // was added for: a retry can be skipped (already pending, or budget spent this hour) or scheduled
    // and then orphaned by the time it fires (the entry it was scheduled for got replaced), and each of
    // those needs to be a different, findable line rather than three ways to produce the same silence.
    if (entry.p2pRetryTimer) {
      console.log(`[p2p] retry already pending · machine=${sid(machineId)}`)
      return
    }
    const windowStart = Date.now() - P2P_RETRY_WINDOW_MS
    entry.p2pRetryTimestamps = entry.p2pRetryTimestamps.filter((t) => t > windowStart)
    if (entry.p2pRetryTimestamps.length >= P2P_RETRY_HOURLY_CAP) {
      console.log(`[p2p] retry budget exhausted · machine=${sid(machineId)} (${entry.p2pRetryTimestamps.length}/${P2P_RETRY_HOURLY_CAP} in the last hour)`)
      return
    }
    const delay = P2P_RETRY_DELAYS_MS[Math.min(entry.p2pRetryTimestamps.length, P2P_RETRY_DELAYS_MS.length - 1)]
    entry.p2pRetryTimestamps.push(Date.now())
    console.log(`[p2p] retry scheduled · machine=${sid(machineId)} in ${delay / 1000}s`
      + ` (${entry.p2pRetryTimestamps.length}/${P2P_RETRY_HOURLY_CAP} this hour)`)
    entry.p2pRetryTimer = setTimeout(() => {
      entry.p2pRetryTimer = null
      if (this.entries.get(machineId) !== entry) {
        console.log(`[p2p] retry orphaned · machine=${sid(machineId)} — entry was torn down/replaced meanwhile`)
        return
      }
      entry.p2p = null
      // With the policy of this moment: the credential the select brought may have ended since (#6191).
      void this.askPolicy(entry).then(() => {
        if (this.entries.get(machineId) !== entry) {
          console.log(`[p2p] retry orphaned · machine=${sid(machineId)} — entry was torn down/replaced meanwhile`)
          return
        }
        if (!entry.p2p) this.startP2p(machineId, entry)
      })
    }, delay)
    entry.p2pRetryTimer.unref?.()
  }

  /**
   * Migrate every stream already open on this entry (any transport) onto p2p, once it reaches
   * 'direct' — whether that is the very first success or a later retry succeeding. Two phases, both
   * reusing the existing terminal_resync frame rather than inventing a new signal:
   *
   *   1. Here: send terminal_resync over whichever transport the stream is CURRENTLY on (relay, since
   *      it is not yet in p2pStreams) — a drain barrier. The responder answers with a fresh keyframe
   *      over that same relay path once it has processed everything before this point.
   *   2. commitMigration(): once that keyframe arrives back over relay, THAT is the proof the drain
   *      landed, and only then do we flip this side to p2p and send a second terminal_resync — this
   *      time over p2p — which is what makes the responder flip its own routing table too.
   *
   * Never both transports live for the same direction at once: input keeps going over relay until
   * commitMigration flips p2pStreams, and output only starts riding p2p once the responder's own flip
   * (triggered by that second resync) lands.
   */
  private promoteOpenStreams(machineId: string, entry: Entry): void {
    for (const streamId of entry.streams) {
      if (entry.p2pStreams.has(streamId) || entry.p2pMigrating.has(streamId)) continue
      entry.p2pMigrating.set(streamId, Date.now())
      void this.sessionFor(machineId, entry).send({ type: 'terminal_resync', payload: { streamId } })
    }
  }

  /** Phase 2 of promoteOpenStreams() — see its doc comment. Sends directly on entry.p2p rather than
   *  through sessionFor().send(): a failure here should only abandon THIS stream's migration, not tear
   *  down the whole p2p connection the way sessionFor's own failure handling would. */
  private commitMigration(machineId: string, entry: Entry, streamId: string): void {
    if (!entry.p2p?.isReady) { entry.p2pMigrating.delete(streamId); return }
    const wrapped = entry.crypto.wrapOutgoing({ type: 'terminal_resync', payload: { streamId } })
    if (!entry.p2p.send(JSON.stringify(wrapped))) { entry.p2pMigrating.delete(streamId); return }
    entry.p2pStreams.add(streamId)
    this.watchLink(entry)
    // p2pMigrating is deliberately NOT cleared yet — that happens only once a p2p-delivered frame for
    // this stream actually arrives (handleP2pData / noteTerminalResponse), which is the real proof the
    // responder committed its own flip. Until then the demote-on-mismatch rule stays suppressed for it.
  }

  /**
   * Kicks off a periodic attempt to replace a TURN-relayed p2p connection with a true direct one.
   * Never touches entry.p2p until attemptUpgrade()'s shadow has already proven itself — see the Entry
   * interface's doc on upgradeShadow/upgradeDraining.
   */
  private scheduleUpgradeAttempt(machineId: string, entry: Entry): void {
    if (entry.upgradeTimer || entry.upgradeShadow || entry.upgradeDone) return
    if (entry.upgradeAttempts >= P2P_UPGRADE_MAX_ATTEMPTS) { entry.upgradeDone = true; return }
    entry.upgradeTimer = setTimeout(() => {
      entry.upgradeTimer = null
      if (this.entries.get(machineId) !== entry) return // entry was torn down/replaced meanwhile
      this.attemptUpgrade(machineId, entry)
    }, P2P_UPGRADE_RETRY_DELAY_MS)
    entry.upgradeTimer.unref?.()
  }

  /** One trial: negotiate a brand-new (shadow) p2p connection from scratch, entirely independent of the
   *  live primary, and see whether IT lands on a direct pair. The primary keeps serving traffic exactly
   *  as before for the whole trial — nothing here is wired into entry.p2pStreams/sessionFor() routing
   *  until promoteShadow() has already proven success, so nothing here can disrupt it.
   *
   *  The same steps move a live link onto a new TURN credential before its own ends (`renew`): for that
   *  reason the shadow is taken whichever pair it lands on, and its tries are counted by the credential's
   *  end, not by P2P_UPGRADE_MAX_ATTEMPTS. One shadow at a time, whatever the reason. */
  private attemptUpgrade(machineId: string, entry: Entry, reason: 'direct' | 'renew' = 'direct'): void {
    if (entry.upgradeShadow || !entry.p2p?.isReady || entry.p2p.transport !== 'relay' || !entry.p2pPolicy) return
    if (reason === 'direct') {
      if (entry.upgradeDone) return
      entry.upgradeAttempts++
    }
    const tag = reason === 'direct' ? `[p2p-upgrade]` : `[p2p-renew]`
    const policy = usablePolicy(entry.p2pPolicy)
    const shadow: TerminalP2pInitiator = new TerminalP2pInitiator({
      policy,
      upgrade: true,
      sendSignal: (type, payload) => {
        const wrapped = entry.crypto.wrapOutgoing({ type, payload })
        try { entry.ws.send(JSON.stringify(wrapped)) } catch { /* relay close handles cleanup */ }
      },
      // Identical to the primary's own wiring — correct both before promotion (nothing routes real data
      // here yet, so this never actually fires) and after (once promoted, this IS the primary).
      onData: (data) => this.handleP2pData(entry, data),
      onStep: (step, elapsedMs) => {
        console.log(`${tag} step · machine=${sid(machineId)} attempt=${entry.upgradeAttempts} ${step} +${Math.round(elapsedMs)}ms`)
      },
      onState: (state, setupMs, why) => {
        console.log(`${tag} ${state} · machine=${sid(machineId)} attempt=${entry.upgradeAttempts}`
          + ` +${Math.round(setupMs)}ms${why ? ` reason=${why}` : ''}`)
      },
      onUnavailable: (why) => {
        if (entry.p2p === shadow) {
          // Already promoted and now failing for real — an ordinary primary failure from here on.
          this.demoteP2p(machineId, entry, why)
        } else if (entry.upgradeShadow === shadow) {
          // Died as a trial, before cutover — the primary was never touched. Just abandon this attempt.
          entry.upgradeShadow = null
          entry.upgradeDraining.clear()
          entry.upgradeWaitResolve = null
          this.shadowAbandoned(machineId, entry, reason)
        }
      },
      // Once promoted this is the live link, asked when silent as the one before it was.
      ...this.probeDeps(machineId, entry, () => shadow),
    })
    entry.upgradeShadow = shadow
    shadow.start()
    void this.runUpgradeAttempt(machineId, entry, shadow, reason)
  }

  private async runUpgradeAttempt(machineId: string, entry: Entry, shadow: TerminalP2pInitiator, reason: 'direct' | 'renew'): Promise<void> {
    const ok = await shadow.waitUntilReady(P2P_UPGRADE_ATTEMPT_TIMEOUT_MS)
    if (entry.upgradeShadow !== shadow || this.entries.get(machineId) !== entry) return // superseded/torn down meanwhile
    // A trial for a direct pair gains nothing from a second link through TURN; a renewal does.
    if (!ok || (reason === 'direct' && shadow.transport === 'relay')) {
      entry.upgradeShadow = null
      void shadow.stop(reason === 'direct' ? 'upgrade_no_gain' : 'renew_failed', true)
      this.shadowAbandoned(machineId, entry, reason)
      return
    }
    await this.promoteShadow(machineId, entry, shadow, reason)
  }

  /** A shadow that was given up before the cutover: the live link is as it was. A direct trial goes by its own
   *  count; a renewal is tried again a minute later while its credential lasts, and hands the slot back. */
  private shadowAbandoned(machineId: string, entry: Entry, reason: 'direct' | 'renew'): void {
    if (reason === 'direct') { this.finishUpgradeAttempt(machineId, entry); return }
    this.scheduleRenewal(machineId, entry, true)
    this.scheduleUpgradeAttempt(machineId, entry)
  }

  private finishUpgradeAttempt(machineId: string, entry: Entry): void {
    if (entry.upgradeAttempts >= P2P_UPGRADE_MAX_ATTEMPTS) {
      entry.upgradeDone = true
      console.log(`[p2p-upgrade] giving up · machine=${sid(machineId)} staying on turn after ${entry.upgradeAttempts} attempts`)
      return
    }
    this.scheduleUpgradeAttempt(machineId, entry)
  }

  /**
   * Cuts entry.p2p over to `shadow`, which has already proven itself: a true direct pair, or for a renewal a link
   * on a credential that has not ended. Every bail-out
   * before the actual swap (the `entry.p2p = shadow` line) leaves the primary completely untouched —
   * that line is the one moment this can no longer be undone, and everything before it is written to
   * make that moment as late and as certain as possible.
   */
  private async promoteShadow(machineId: string, entry: Entry, shadow: TerminalP2pInitiator, reason: 'direct' | 'renew' = 'direct'): Promise<void> {
    const old = entry.p2p
    if (!old || entry.upgradeShadow !== shadow || this.entries.get(machineId) !== entry) {
      void shadow.stop('upgrade_stale', true)
      if (entry.upgradeShadow === shadow) entry.upgradeShadow = null
      this.shadowAbandoned(machineId, entry, reason)
      return
    }
    const streamIds = [...entry.p2pStreams]
    if (streamIds.length > 0) {
      // Phase 1 — drain barrier over the OLD (still-primary, still fully live) connection.
      const drained = await this.waitForUpgradeMilestone(entry, () => {
        for (const streamId of streamIds) entry.upgradeDraining.set(streamId, Date.now())
        for (const streamId of streamIds) {
          void this.sessionFor(machineId, entry).send({ type: 'terminal_resync', payload: { streamId } })
        }
      }, P2P_UPGRADE_DRAIN_TIMEOUT_MS)
      if (entry.upgradeShadow !== shadow || this.entries.get(machineId) !== entry) {
        // Torn down/superseded while draining — old was never touched either way, just clean up.
        entry.upgradeDraining.clear()
        void shadow.stop('upgrade_stale', true)
        return
      }
      if (!drained) {
        // Timed out — OLD IS STILL COMPLETELY UNTOUCHED. Abandon just this attempt.
        entry.upgradeDraining.clear()
        entry.upgradeShadow = null
        void shadow.stop('upgrade_drain_timeout', true)
        this.shadowAbandoned(machineId, entry, reason)
        return
      }
    }
    // Phase 2 — the actual cutover. entry.p2pStreams is untouched: every streamId in it was already
    // p2p and stays p2p, only the object behind entry.p2p changes. A browser stream cannot be drained or moved: it
    // ends here, after every bail-out above, so an abandoned upgrade closes nothing.
    this.closeBrowserStreamsOn(entry, old)
    old.watch(false)
    entry.p2p = shadow
    const { again, leftOut } = old.moveTo(shadow)
    entry.upgradeShadow = null
    this.watchLink(entry)
    const acked = await this.waitForUpgradeMilestone(entry, () => {
      for (const streamId of streamIds) {
        void this.sessionFor(machineId, entry).send({ type: 'terminal_resync', payload: { streamId } })
      }
      const wrapped = entry.crypto.wrapOutgoing({
        type: 'p2p_promote',
        payload: { sessionId: shadow.sessionId, protocolVersion: TERMINAL_P2P_PROTOCOL_VERSION },
      })
      try { entry.ws.send(JSON.stringify(wrapped)) } catch { /* relay close handles cleanup */ }
    }, P2P_PROMOTE_ACK_TIMEOUT_MS)
    const direct = shadow.transport !== 'relay'
    // A direct trial is done trying either way — see the field's own doc comment. A renewal that landed on
    // TURN again leaves the trials their count, and has a credential of its own to renew.
    if (reason === 'direct' || direct) entry.upgradeDone = true
    const tag = reason === 'direct' ? '[p2p-upgrade]' : '[p2p-renew]'
    if (again || leftOut) console.log(`${tag} sent again on the new link · machine=${sid(machineId)} frames=${again} left_out=${leftOut}`)
    if (acked) {
      void old.stop(reason === 'direct' ? 'upgraded' : 'renewed', false)
      console.log(reason === 'direct'
        ? `[p2p-upgrade] promoted · machine=${sid(machineId)} attempt=${entry.upgradeAttempts}`
        : `[p2p-renew] moved · machine=${sid(machineId)} via=${direct ? 'direct' : 'turn'}`)
      if (direct) this.turnOnly.delete(machineId) // a direct pair exists after all: negotiate it first next time
    } else {
      // Ack never arrived — keep OLD alive rather than guess it is safe to close; entry.upgradeOrphan is
      // closed wherever the entry itself is torn down (invalidate/ws-close/idle-linger). One at a time: an
      // older one, whose credential has ended since, goes now.
      void entry.upgradeOrphan?.stop('orphan_replaced', false)
      entry.upgradeOrphan = old
      console.log(`${tag} promote ack timeout · machine=${sid(machineId)} — keeping the old connection`
        + ' open until this entry is torn down')
    }
    if (reason === 'renew') {
      this.scheduleRenewal(machineId, entry)
      this.scheduleUpgradeAttempt(machineId, entry)
    }
  }

  /** One shared waiter shape for promoteShadow()'s two sequential phases (drain-complete, then
   *  promote-ack) — they never overlap, so entry.upgradeWaitResolve is reused rather than doubled.
   *  `start` runs AFTER the timeout/resolver are armed, so a same-tick resolve inside it can never race
   *  past a listener that is not wired up yet. */
  private waitForUpgradeMilestone(entry: Entry, start: () => void, timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false
      const done = (ok: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        entry.upgradeWaitResolve = null
        resolve(ok)
      }
      const timer = setTimeout(() => done(false), timeoutMs)
      timer.unref?.()
      entry.upgradeWaitResolve = () => done(true)
      start()
    })
  }

  private reportP2pResult(entry: Entry, outcome: string, setupMs?: number, reason?: string): void {
    try {
      entry.ws.send(JSON.stringify({
        type: 'p2p_result',
        payload: {
          outcome,
          ...(Number.isFinite(setupMs) ? { setupMs: Math.max(0, Math.round(setupMs!)) } : {}),
          ...(reason ? { reason: reason.slice(0, 64) } : {}),
        },
      }))
    } catch { /* diagnostics must never affect terminal transport */ }
  }
}
