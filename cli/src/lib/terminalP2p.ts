import { randomUUID } from 'node:crypto'
import { BlockList, isIP } from 'node:net'
import type { RTCPeerConnection, RTCDataChannel, RTCIceCandidateInit } from 'werift'
import { env } from '../config/env.js'
import { pickTurnUrl, selectStunUrls, turnIpv4, type StunSelector, type TurnIpv4 } from './stunSelect.js'
import { armTurnTls } from './turnTlsGuard.js'
import { SentFrames, unconfirmedMessages } from './sentFrames.js'
import { LinkProbe, type LinkProbeTimes } from './linkProbe.js'
import { AGENT_BROWSER_DOWN_TYPES, AGENT_BROWSER_UP_TYPES } from './e2ee/applicationFrames.js'

export const TERMINAL_P2P_PROTOCOL_VERSION = 1
export const TERMINAL_P2P_CHANNEL = 'terminal-v1'
/**
 * The budget covers BOTH peers' gathering, not just ours, and 10s was too tight for that.
 *
 * Measured: our own gather is 100-400ms, but a peer whose network drops UDP to the STUN server stalls
 * the full 5s werift gather timeout (`getCandidatePromises(addresses, timeout = 5)`, hard-coded, not
 * exposed through RTCPeerConnection) before it can answer — 5027ms with a dead STUN in the list versus
 * 111ms with a live one. Add a TURN allocation over TLS and one relay round trip and the answer lands
 * around 7.2s, leaving under 3s for relay-to-relay connectivity checks, which is not enough. Observed
 * exactly that: `answer-in +7208ms` then death at +10001ms still in `connecting`.
 *
 * Raising it costs nothing user-visible: a terminal that opens before the channel is ready falls back
 * to the ws relay after `openWaitMs` (2.5s) regardless, and negotiation continuing in the background
 * only means LATER opens get p2p. Whichever side fires first aborts for both, so both ends need this.
 */
export const TERMINAL_P2P_NEGOTIATION_TIMEOUT_MS = 25_000
export const TERMINAL_P2P_MAX_BUFFERED_BYTES = 2 * 1024 * 1024
/**
 * ICE's `disconnected` state means checks are currently failing but the agent is still trying — it
 * can recover back to `connected` on its own within seconds after a brief wifi drop, NAT rebind, or
 * packet-loss blip, which is the whole reason WebRTC has this as a state distinct from `failed`.
 * Treating it as instantly fatal (as this file used to) killed the whole p2p connection over
 * hiccups that would have cleared up on their own. This is how long to wait for that self-recovery
 * before giving up and reporting it as a real failure ourselves.
 */
export const TERMINAL_P2P_DISCONNECT_GRACE_MS = 5_000
/** What a silent link is asked with (linkProbe.ts): the answerer sends it straight back. The channel's frames are
 *  JSON or sealed bytes, so these words are neither side's data. */
export const TERMINAL_P2P_PROBE = 'p2p_probe'

export const TERMINAL_P2P_SIGNAL_TYPES = new Set([
  'p2p_offer',
  'p2p_answer',
  'p2p_ice_candidate',
  'p2p_abort',
  // Owned entirely by RemoteRelayPool's TURN-to-direct upgrade orchestration (remoteRelay.ts), not by
  // TerminalP2pInitiator/TerminalP2pResponderPool's own protocol — these two just need to ride the same
  // encrypted signaling channel. p2p_promote: "cut the primary over to this already-negotiated shadow
  // session now." p2p_promote_ack: the responder confirming it did.
  'p2p_promote',
  'p2p_promote_ack',
])

export const TERMINAL_P2P_DOWN_TYPES = new Set([
  'terminal_capabilities', 'terminal_open', 'terminal_alive', 'terminal_ack',
  'terminal_input', 'terminal_resize', 'terminal_resync', 'terminal_close', 'terminal_scroll',
  // Deliberately no 'terminal_paste' here: it travels as a binary TerminalBinaryKind.paste frame,
  // not JSON, so it needs no entry in this JSON-type forwarding list — the binary channel already
  // crosses the P2P data channel on its own. 'terminal_chunked_upload_begin'/'_cancel' ARE JSON
  // (only the chunk payloads themselves are binary), so they need an entry here same as any other
  // down-direction control frame — missing this left `handleP2pData` (backendSocket.ts) silently
  // dropping every begin/cancel for a pane already on a direct p2p connection: no reply, no log,
  // indistinguishable from the wire itself being stuck.
  'terminal_chunked_upload_begin', 'terminal_chunked_upload_cancel',
  // An agent browser's stream rides the same direct link as a terminal's (its bytes are binary kind `browser`).
  ...AGENT_BROWSER_DOWN_TYPES,
])

export const TERMINAL_P2P_UP_TYPES = new Set([
  'terminal_capabilities_result', 'terminal_ready', 'terminal_keyframe',
  'terminal_output', 'terminal_closed', 'terminal_error',
  // The chunked-upload result/progress JSON replies — same reasoning as the down-direction set
  // above: dropped here (remoteRelay.ts's p2p-data handler) would strand the client's progress UI
  // even after the daemon itself did everything right.
  'terminal_chunked_upload_begin_result', 'terminal_chunked_upload_progress',
  'terminal_paste_image_result', 'terminal_paste_file_result',
  ...AGENT_BROWSER_UP_TYPES,
])

export type TerminalP2pState = 'connecting' | 'direct' | 'failed' | 'closed'
export type TerminalP2pData = string | Buffer

/** Cloudflare hands out one credential covering several urls; werift will only ever use one of them. */
export interface TerminalP2pTurn {
  urls: string[]
  username: string
  credential: string
}

export interface TerminalP2pPolicy {
  enabled: boolean
  protocolVersion: number
  stunUrls: string[]
  openWaitMs: number
  turn?: TerminalP2pTurn
  /** When `turn` was handed to this computer and when it ends, on this computer's clock (the backend says how
   *  long it has left). Absent from a backend that does not say: the credential is then used as it always was. */
  turnLife?: { handedAt: number; endsAt: number }
}

export interface TerminalP2pSignal {
  sessionId: string
  protocolVersion: number
  sdp?: string
  candidate?: RTCIceCandidateInit | null
  /** Our own abort's reason, for the peer's log. A peer's is never read: it is the peer's text, and its abort reads
   *  `peer_aborted` in our log lines and in the backend's p2p metric. */
  reason?: string
  stunUrls?: string[]
  /**
   * The responder is never sent a policy of its own — the backend only checks `enabled` on that side —
   * so the offer is the only way TURN credentials can reach it. Safe: this frame is E2EE between the
   * two peers, the credential is short-lived, and the backend minted it in the first place.
   */
  turn?: TerminalP2pTurn
  /** Set on the offer only when this negotiation is a TURN-to-direct upgrade trial for an already-live
   *  connId, not a fresh session — see TerminalP2pResponderPool.acceptUpgradeOffer(). */
  upgrade?: true
  /** Set on the answer by an answerer that sends a probe back (TERMINAL_P2P_PROBE). One that does not say so is
   *  sent none: to it a probe is a frame it cannot read. */
  probe?: true
}

export interface TerminalP2pInitiatorDeps {
  policy: TerminalP2pPolicy
  sendSignal: (type: string, payload: TerminalP2pSignal) => void
  onData: (data: TerminalP2pData) => void
  onState?: (state: TerminalP2pState, setupMs: number, reason?: string) => void
  onUnavailable?: (reason: string) => void
  now?: () => number
  selectStunUrls?: StunSelector
  turnIpv4?: TurnIpv4
  /** Coarse negotiation milestones, for working out WHERE a slow setup spends its time. */
  onStep?: (step: string, elapsedMs: number) => void
  /** This instance is a shadow trial negotiated alongside an already-live connection (see
   *  RemoteRelayPool's TURN-to-direct upgrade), not a fresh session — tags the offer so the responder
   *  routes it to acceptUpgradeOffer() instead of tearing down the connId's live entry. */
  upgrade?: boolean
  /** Only TURN reached this machine last time (RemoteRelayPool's turn-first memory): gather relay
   *  candidates only, so ICE settles on the relay pair at once instead of timing out direct pairs for
   *  ~8s first. Ignored without a TURN credential, which would leave nothing to gather. */
  relayOnly?: boolean
  /** A probe went out on the watched link, and the probe of `probedAt` brought nothing back (linkProbe.ts). */
  onProbe?: () => void
  onQuiet?: (probedAt: number) => void
  probeTimes?: LinkProbeTimes
}

type ReadyWaiter = (ready: boolean) => void

function validSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value)
}

function parseSignal(value: unknown): TerminalP2pSignal | null {
  if (!value || typeof value !== 'object') return null
  const payload = value as Record<string, unknown>
  if (!validSessionId(payload.sessionId)
    || payload.protocolVersion !== TERMINAL_P2P_PROTOCOL_VERSION) return null
  return payload as unknown as TerminalP2pSignal
}

interface TurnChoice {
  url: string
  username: string
  credential: string
}

function peerConfig(stunUrls: string[], turn?: TurnChoice, relayOnly = false): ConstructorParameters<typeof RTCPeerConnection>[0] {
  const iceServers: Array<{ urls: string[]; username?: string; credential?: string }> = []
  if (stunUrls.length > 0) iceServers.push({ urls: stunUrls })
  if (turn) iceServers.push({ urls: [turn.url], username: turn.username, credential: turn.credential })
  return {
    iceServers,
    // Diagnostic only (TERMINAL_P2P_FORCE_RELAY): drops host and srflx so nothing but a TURN
    // allocation can be nominated. Note it also skips STUN gathering entirely inside werift, which is
    // why a forced run is fast even on a network where STUN is unreachable.
    ...(env.TERMINAL_P2P_FORCE_RELAY || (relayOnly && turn) ? { iceTransportPolicy: 'relay' as const } : {}),
    // Otherwise left at the default 'all' deliberately: that is what produces "direct first, relay only
    // if nothing else works". werift scores candidates host 126 > srflx 100 > relay 0, so a TURN relay
    // pair is only ever nominated once every direct pair has failed. Setting 'relay' for every session
    // would force it through Cloudflare — and bill for it; `relayOnly` is only ever a machine that
    // reached nothing else last time.
    iceFilterCandidatePair: relayCanReach,
    // Terminal keyframes can approach 480 KiB. SCTP fragments them, but advertise enough room so
    // the peer never rejects the message at the WebRTC API boundary before fragmentation happens.
    maxMessageSize: 512 * 1024,
  }
}

/** Addresses no public TURN server can send to: private, carrier-grade NAT (Tailscale), loopback, link-local. */
const UNREACHABLE_FROM_TURN = new BlockList()
UNREACHABLE_FROM_TURN.addSubnet('0.0.0.0', 8, 'ipv4')
UNREACHABLE_FROM_TURN.addSubnet('10.0.0.0', 8, 'ipv4')
UNREACHABLE_FROM_TURN.addSubnet('100.64.0.0', 10, 'ipv4')
UNREACHABLE_FROM_TURN.addSubnet('127.0.0.0', 8, 'ipv4')
UNREACHABLE_FROM_TURN.addSubnet('169.254.0.0', 16, 'ipv4')
UNREACHABLE_FROM_TURN.addSubnet('172.16.0.0', 12, 'ipv4')
UNREACHABLE_FROM_TURN.addSubnet('192.168.0.0', 16, 'ipv4')
UNREACHABLE_FROM_TURN.addAddress('::', 'ipv6')
UNREACHABLE_FROM_TURN.addAddress('::1', 'ipv6')
UNREACHABLE_FROM_TURN.addSubnet('fc00::', 7, 'ipv6')
UNREACHABLE_FROM_TURN.addSubnet('fe80::', 10, 'ipv6')

/**
 * Keeps every pair but one kind: our TURN allocation paired with a peer address that no TURN server on
 * the internet can reach. Those pairs can never connect, and with werift they used to cost the whole
 * negotiation.
 *
 * Measured 2026-10-20 against the 8x4090 (Docker and libvirt bridges, so four private host candidates):
 * Cloudflare answers a ChannelBind to a private peer with a 401 that carries no MESSAGE-INTEGRITY.
 * werift drops that answer as unverified and retransmits until it times out, about 6.7s per peer, and
 * it runs ChannelBinds one at a time. Four private peers ahead of the public one outlasted the 25s
 * negotiation timeout, so every TURN-first negotiation died in `connecting` (0 of 14 in harness.log).
 * With these pairs dropped, the same relay-only negotiation connected in about 1s, three times of three.
 *
 * Host-to-host pairs are kept, so two machines on one LAN or one tailnet still connect directly. If the
 * backend ever hands out a TURN server inside the peer's own network, this filter has to go.
 */
export function relayCanReach(pair: { localCandidate: { type: string }; remoteCandidate: { host: string } }): boolean {
  if (pair.localCandidate.type !== 'relay') return true
  // A scope id (`fe80::1%en0`) is not part of the address.
  let host = pair.remoteCandidate.host.split('%')[0]!
  // An IPv4 address written as IPv6 (`::ffff:10.0.0.1`) is the IPv4 address.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(host)
  if (mapped) host = mapped[1]!
  const family = isIP(host)
  // A name (an mDNS `.local` candidate) is left to ICE: nothing here knows where it points.
  if (family === 0) return true
  return !UNREACHABLE_FROM_TURN.check(host, family === 4 ? 'ipv4' : 'ipv6')
}

/** Shared by both sides: same validation, same reason. Anything malformed degrades to STUN-only. */
export function readTurn(value: unknown): TerminalP2pTurn | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const { username, credential } = raw
  if (typeof username !== 'string' || !username || username.length > 512) return undefined
  if (typeof credential !== 'string' || !credential || credential.length > 512) return undefined
  const urls = Array.isArray(raw.urls)
    ? raw.urls.filter((url): url is string => typeof url === 'string' && /^turns?:/i.test(url)).slice(0, 8)
    : []
  if (urls.length === 0) return undefined
  return { urls, username, credential }
}

function turnChoice(turn: TerminalP2pTurn | undefined, udpReachable: boolean | null, ipv4: string | null): TurnChoice | undefined {
  if (!turn) return undefined
  const url = pickTurnUrl(turn.urls, udpReachable, ipv4)
  return url ? { url, username: turn.username, credential: turn.credential } : undefined
}

/** When each kind of our own addresses first came in a gather, for the log: the slow step is the one that says so.
 *  Kinds and times only, never an address. */
function timeGather(pc: RTCPeerConnection, turn: boolean): () => string {
  const startedAt = performance.now()
  const came = new Map<string, number>()
  pc.onIceCandidate.subscribe((candidate) => {
    const type = /\btyp (host|srflx|relay)\b/.exec(candidate?.candidate ?? '')?.[1]
    if (type && !came.has(type)) came.set(type, performance.now() - startedAt)
  })
  const said = (type: string): string => came.has(type) ? `${Math.round(came.get(type)!)}ms` : 'none'
  return () => `local ${said('host')}, STUN ${said('srflx')}${turn ? `, TURN ${said('relay')}` : ''}`
}

/**
 * Does the nominated pair send its bytes through a TURN allocation?
 *
 * BOTH ends decide this, not just ours. One relay candidate is enough for ICE to connect, so a pair of
 * our srflx with the peer's relay is fully relayed by Cloudflare — and reading only the local side
 * (which is what this did at first) reports it as 'direct' and under-counts exactly the traffic that
 * gets billed per GB. werift's RTCIceCandidate carries only the SDP line, so the type comes out of
 * the string.
 */
export function isRelayedPair(local: string, remote?: string): boolean {
  const relay = /\btyp relay\b/
  return relay.test(local) || (typeof remote === 'string' && relay.test(remote))
}

/**
 * The nominated pair as `<ours>→<peer's>` candidate types and whether it crosses TURN, for the
 * channel-open line. A phone on 4G sits behind its carrier's NAT, so a direct pair is rare there and
 * every key pays the round trip through Cloudflare instead; without this the log could not say which
 * path a slow round of typing ran on.
 */
export function describePair(local: string, remote?: string): string {
  const type = (line?: string): string => /\btyp (\w+)/.exec(line ?? '')?.[1] ?? '?'
  return `${type(local)}→${type(remote)} (${isRelayedPair(local, remote) ? 'TURN' : 'direct'})`
}

/** [handed]: the bytes a moved link's traffic brought at once, on top of what this link holds itself. Without that room
 *  the first word after a move from a full link is refused, and the new link given up with all it was handed. */
function channelCanSend(channel: RTCDataChannel | null, handed = 0): channel is RTCDataChannel {
  return channel?.readyState === 'open'
    && channel.bufferedAmount < TERMINAL_P2P_MAX_BUFFERED_BYTES + handed
}

/**
 * Waits for `channel`'s send buffer to drop back under the ceiling, using the
 * `bufferedAmountLowThreshold`/`bufferedAmountLow` plumbing this file already configures
 * (`wireChannel`/`wireResponderEntry` below) but never previously consulted — a burst of sends (a
 * chunked upload's chunks, fired back-to-back) can cross `TERMINAL_P2P_MAX_BUFFERED_BYTES` well
 * before the real network has drained the backlog, and without this wait every `send()` call in that
 * window was mistaken for the channel being dead outright. Resolves `false` on a genuine channel
 * closure or if the buffer hasn't cleared within `timeoutMs` — either way, the caller's existing
 * fall-back-to-relay-and-demote behavior is exactly what should happen next.
 */
export async function waitForBufferedAmountLow(channel: RTCDataChannel, timeoutMs: number): Promise<boolean> {
  if (channel.readyState !== 'open') return false
  if (channel.bufferedAmount < TERMINAL_P2P_MAX_BUFFERED_BYTES) return true
  try {
    await channel.bufferedAmountLow.asPromise(timeoutMs)
  } catch {
    return false // timed out, or the channel errored while we waited
  }
  return channel.readyState === 'open' && channel.bufferedAmount < TERMINAL_P2P_MAX_BUFFERED_BYTES
}

/** Sends a moved link's unconfirmed frames on the new one. Stops at the first it refuses, so the order holds. */
function sendAgain(taken: { frames: TerminalP2pData[]; leftOut: number }, send: (data: TerminalP2pData) => boolean): { again: number; leftOut: number } {
  let again = 0
  while (again < taken.frames.length && send(taken.frames[again]!)) again++
  return { again, leftOut: taken.leftOut + taken.frames.length - again }
}

/** Source side: owns the offerer for one pooled remote-machine relay connection. */
export class TerminalP2pInitiator {
  readonly sessionId = randomUUID()
  private readonly startedAt: number
  private readonly now: () => number
  private readonly selectStunUrls: StunSelector
  private pc: RTCPeerConnection | null = null
  private channel: RTCDataChannel | null = null
  private ready = false
  private starting = false
  private finished = false
  private timeout: ReturnType<typeof setTimeout> | null = null
  private disconnectGraceTimer: ReturnType<typeof setTimeout> | null = null
  private waiters: ReadyWaiter[] = []
  private sawAnswer = false
  private peerProbes = false
  private watched = false
  private readonly sent = new SentFrames('words')
  /** The link this one was moved onto: what is still handed to this one goes there. */
  private movedTo: TerminalP2pInitiator | null = null
  /** Bytes taken over from the link before this one, until they are gone (`channelCanSend`). */
  private handed = 0
  /** The frames waiting here for room, in their order (`sendWithBackpressureRetry`): a move takes them along. */
  private readonly waitingForRoom = new Set<{ data: TerminalP2pData; again: boolean; answer: (sent: boolean) => void }>()
  private readonly probe: LinkProbe

  constructor(private readonly deps: TerminalP2pInitiatorDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.selectStunUrls = deps.selectStunUrls ?? selectStunUrls
    this.startedAt = this.now()
    this.probe = new LinkProbe({
      send: () => {
        if (!channelCanSend(this.channel)) return
        try { this.channel.send(TERMINAL_P2P_PROBE) } catch { return /* the channel's own failure says so */ }
        this.noteSent(TERMINAL_P2P_PROBE, false)
      },
      onProbe: () => this.deps.onProbe?.(),
      onQuiet: (probedAt) => this.deps.onQuiet?.(probedAt),
      times: deps.probeTimes,
    })
  }

  /** Whether this link is asked when it falls silent: only while a terminal is open on it, so a link with none
   *  costs no timer and no byte, and only with an answerer that sends probes back. */
  watch(on: boolean): void {
    this.watched = on
    if (on && this.ready && this.peerProbes) this.probe.start()
    else this.probe.stop()
  }

  /** A key or an ask went out on this link: with nothing back it is probed sooner (linkProbe.ts). */
  asked(): void { this.probe.asked() }

  get probing(): boolean { return this.probe.running }

  /** The life of the TURN credential this link was negotiated with, when the backend said it. */
  get turnLife(): TerminalP2pPolicy['turnLife'] { return this.deps.policy.turnLife }

  private step(label: string): void {
    this.deps.onStep?.(label, this.now() - this.startedAt)
  }

  get isReady(): boolean { return this.ready && channelCanSend(this.channel, this.handed) }

  /**
   * Which path ICE actually nominated, once the channel is open. 'relay' means the bytes are going
   * through Cloudflare TURN, which is billed per GB — without reporting this we would have no idea how
   * much of the traffic costs money. `null` while still negotiating, or if werift exposes no pair.
   */
  /**
   * Why a negotiation went nowhere, in one line. The distinction that matters is `answer=no`: it means
   * the peer never replied to our offer, so no candidate of ours — STUN or TURN — was ever going to be
   * tried. That is a peer problem, not a connectivity one, and no amount of relay fixes it.
   */
  get negotiationFacts(): string {
    // Both sides gather before signalling (nothing sends a candidate on its own), so the candidate
    // types live in the descriptions, NOT in the trickle frames — counting those would always read 0
    // and hide exactly the asymmetry that matters: whether the PEER managed a relay candidate too.
    // The peer writes its own description, so a type is one of ICE's four words or `other`: this reaches the log.
    const types = (sdp: string): string =>
      [...new Set([...sdp.matchAll(/typ (\w+)/g)].map((m) => /^(host|srflx|prflx|relay)$/.test(m[1]) ? m[1] : 'other'))].join('/') || 'none'
    return `answer=${this.sawAnswer ? 'yes' : 'no'}`
      + ` ours=${types(this.pc?.localDescription?.sdp ?? '')}`
      + ` peer=${types(this.pc?.remoteDescription?.sdp ?? '')}`
      + ` ice=${this.pc?.connectionState ?? '-'}`
  }

  get transport(): 'direct' | 'relay' | null {
    const pc = this.pc
    if (!pc || !this.ready) return null
    for (const iceTransport of pc.iceTransports) {
      const pair = iceTransport.getSelectedCandidatePair?.()
      if (!pair?.local?.candidate) continue
      return isRelayedPair(pair.local.candidate, pair.remote?.candidate) ? 'relay' : 'direct'
    }
    return null
  }

  start(): void {
    // `starting`, not `this.pc`: the peer connection is only built after the STUN race below, so for
    // those few hundred ms `this.pc` is still null and would let a second start() build a second one.
    if (this.starting || this.pc || this.finished || !this.deps.policy.enabled) return
    this.starting = true
    // Armed here rather than in begin() so the race runs INSIDE the 10s budget instead of on top of
    // it, and so a selector that somehow never settles still fails this initiator instead of hanging
    // it forever. It also keeps setupMs on the same origin as before (startedAt, set in the ctor).
    this.timeout = setTimeout(() => this.fail('negotiation_timeout'), TERMINAL_P2P_NEGOTIATION_TIMEOUT_MS)
    this.timeout.unref?.()
    this.deps.onState?.('connecting', 0)
    void this.begin().catch(() => this.fail('offer_failed'))
  }

  private async begin(): Promise<void> {
    let stunUrls = this.deps.policy.stunUrls
    let udpReachable: boolean | null = null
    // Beside the STUN race, so it costs no time of its own.
    const turnAddress = (this.deps.turnIpv4 ?? turnIpv4)(this.deps.policy.turn?.urls ?? [])
    try {
      const selection = await this.selectStunUrls(stunUrls)
      stunUrls = selection.urls
      udpReachable = selection.udpReachable
    } catch { /* the selector contract is that it never rejects; keep the policy order regardless */ }
    // Found by QA on a quiet machine: idle gateways loaded werift without a single P2P signal.
    // Node shares this deferred module across negotiations; relay-only connections never load it.
    const { RTCPeerConnection } = await import('werift')
    if (this.finished) return
    this.step('stun-raced')
    const ipv4 = await turnAddress
    // stop()/fail() may have run while STUN, the import or the lookup was in flight. Building the connection now would
    // strand it: nothing holds a reference any more, so its UDP sockets would never be closed.
    if (this.finished) return
    if (this.deps.policy.turn) this.step('turn-named')
    const turn = turnChoice(this.deps.policy.turn, udpReachable, ipv4)
    // Before gather dials. A TLS reset on this socket used to reject an unhandled promise
    // and exit the gateway (armTurnTls).
    armTurnTls(turn)
    const pc = new RTCPeerConnection(peerConfig(stunUrls, turn, this.deps.relayOnly))
    const channel = pc.createDataChannel(TERMINAL_P2P_CHANNEL, { ordered: true })
    this.pc = pc
    this.channel = channel
    this.wirePeer(pc)
    this.wireChannel(channel)
    void this.createOffer(pc, timeGather(pc, !!turn))
  }

  private async createOffer(pc: RTCPeerConnection, gathered: () => string): Promise<void> {
    try {
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      if (this.pc !== pc || this.finished) return
      this.step(`gathered (${gathered()})`)
      const local = pc.localDescription
      if (!local) throw new Error('local_description_missing')
      this.deps.sendSignal('p2p_offer', {
        sessionId: this.sessionId,
        protocolVersion: TERMINAL_P2P_PROTOCOL_VERSION,
        sdp: local.sdp,
        // The RAW policy list, not the raced order: the responder runs its own race, and the two peers
        // need not agree on a server — a srflx candidate is each peer's own public address.
        stunUrls: this.deps.policy.stunUrls,
        ...(this.deps.policy.turn ? { turn: this.deps.policy.turn } : {}),
        ...(this.deps.upgrade ? { upgrade: true as const } : {}),
      })
      this.step('offer-sent')
    } catch {
      this.fail('offer_failed')
    }
  }

  async handleSignal(type: string, value: unknown): Promise<boolean> {
    if (!TERMINAL_P2P_SIGNAL_TYPES.has(type)) return false
    const payload = parseSignal(value)
    if (!payload || payload.sessionId !== this.sessionId || this.finished) return true
    const pc = this.pc
    if (!pc) return true
    try {
      if (type === 'p2p_answer' && typeof payload.sdp === 'string') {
        this.sawAnswer = true
        this.peerProbes = payload.probe === true
        this.step('answer-in')
        await pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp })
      } else if (type === 'p2p_ice_candidate') {
        await pc.addIceCandidate(payload.candidate ?? null)
      } else if (type === 'p2p_abort') {
        this.fail('peer_aborted')
      }
    } catch {
      this.fail('signal_invalid')
    }
    return true
  }

  private noteSent(data: TerminalP2pData, again: boolean): void {
    this.sent.add(data, again, unconfirmedMessages(this.pc, this.channel?.id))
  }

  /** [again]: whether a move of the link sends it once more if it is not confirmed by then. Not an agent browser's: its
   *  stream ends with the link it opened on. */
  send(data: TerminalP2pData, again = true): boolean {
    if (this.movedTo) return again && this.movedTo.send(data)
    const channel = this.channel
    if (channel?.bufferedAmount === 0) this.handed = 0
    if (!this.isReady || !channelCanSend(channel, this.handed)) return false
    try {
      channel.send(data)
      this.noteSent(data, again)
      return true
    } catch {
      // Let the caller put the already-encrypted frame on WebSocket first. Failing synchronously
      // here can emit a higher-counter resync before that fallback frame and make it look replayed.
      queueMicrotask(() => this.fail('send_failed'))
      return false
    }
  }

  /** This link's traffic goes to [next] from here on: first what this one has not had confirmed, sealed as it was and
   *  in its order (sentFrames.ts), then what waits here for room. Says how many went again and how many could not. */
  moveTo(next: TerminalP2pInitiator): { again: number; leftOut: number } {
    this.movedTo = next
    const sent = sendAgain(this.sent.take(unconfirmedMessages(this.pc, this.channel?.id)), (data) => next.takeOver(data))
    for (const { data, again, answer } of [...this.waitingForRoom]) answer(again && next.takeOver(data))
    return sent
  }

  /** A frame the link before this one had in hand as it was moved here. */
  private takeOver(data: TerminalP2pData): boolean {
    const sent = this.send(data)
    if (sent) this.handed += data.length
    return sent
  }

  /**
   * Same contract as `send()`, but a failure caused purely by backpressure (the channel is still
   * `open`, just over `TERMINAL_P2P_MAX_BUFFERED_BYTES` right now) gets ONE bounded chance to drain
   * before being reported as failure — see `waitForBufferedAmountLow`'s own comment for why this
   * exists. A `send()` failure for any other reason (channel not open/ready, or `channel.send()`
   * itself threw, which schedules `fail()`) is NOT retried: re-reading `channel.readyState` fresh
   * rather than trusting `this.isReady` is what tells the two apart, since a queued `fail()` from a
   * hard send error hasn't necessarily flipped `this.ready` by the time this runs.
   */
  async sendWithBackpressureRetry(data: TerminalP2pData, again = true, drainTimeoutMs = 5_000): Promise<boolean> {
    if (this.send(data, again)) return true
    const channel = this.channel
    if (!channel || channel.readyState !== 'open') return false
    return new Promise<boolean>((resolve) => {
      const waiting = { data, again, answer: (sent: boolean): void => { this.waitingForRoom.delete(waiting); resolve(sent) } }
      this.waitingForRoom.add(waiting)
      void waitForBufferedAmountLow(channel, drainTimeoutMs).then((room) => {
        // Not there any more: the move took it along.
        if (this.waitingForRoom.has(waiting)) waiting.answer(room && this.send(data, again))
      })
    })
  }

  waitUntilReady(timeoutMs: number): Promise<boolean> {
    if (this.isReady) return Promise.resolve(true)
    if (this.finished || timeoutMs <= 0) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      let settled = false
      const done = (ready: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.waiters = this.waiters.filter((waiter) => waiter !== done)
        resolve(ready)
      }
      const timer = setTimeout(() => done(false), timeoutMs)
      timer.unref?.()
      this.waiters.push(done)
    })
  }

  async stop(reason = 'closed', notifyPeer = true): Promise<void> {
    if (this.finished) return
    this.finished = true
    this.ready = false
    this.probe.stop()
    if (this.timeout) clearTimeout(this.timeout)
    this.timeout = null
    this.clearDisconnectGrace()
    for (const waiter of this.waiters.splice(0)) waiter(false)
    if (notifyPeer) {
      this.deps.sendSignal('p2p_abort', {
        sessionId: this.sessionId,
        protocolVersion: TERMINAL_P2P_PROTOCOL_VERSION,
        reason,
      })
    }
    try { this.channel?.close() } catch { /* already closed */ }
    const pc = this.pc
    this.channel = null
    this.pc = null
    if (pc) await pc.close().catch(() => { /* best effort */ })
    this.deps.onState?.('closed', this.now() - this.startedAt, reason)
  }

  private clearDisconnectGrace(): void {
    if (this.disconnectGraceTimer) { clearTimeout(this.disconnectGraceTimer); this.disconnectGraceTimer = null }
  }

  private wirePeer(pc: RTCPeerConnection): void {
    pc.connectionStateChange.subscribe((state) => {
      if (this.pc !== pc || this.finished) return
      this.step(`ice-${state}`)
      if (state === 'failed') { this.clearDisconnectGrace(); this.fail('peer_failed'); return }
      if (state === 'disconnected') {
        if (this.disconnectGraceTimer) return // already waiting on a previous disconnect
        this.disconnectGraceTimer = setTimeout(() => {
          this.disconnectGraceTimer = null
          if (this.pc === pc && !this.finished) this.fail('peer_disconnected_timeout')
        }, TERMINAL_P2P_DISCONNECT_GRACE_MS)
        this.disconnectGraceTimer.unref?.()
        return
      }
      // Any other state (back to 'connected', or 'connecting' mid-ICE-restart) means it self-healed —
      // a pending grace timer from an earlier 'disconnected' no longer applies.
      this.clearDisconnectGrace()
    })
  }

  private wireChannel(channel: RTCDataChannel): void {
    channel.bufferedAmountLowThreshold = 256 * 1024
    channel.stateChanged.subscribe((state) => {
      if (this.channel !== channel || this.finished) return
      if (state === 'open') {
        this.ready = true
        if (this.timeout) clearTimeout(this.timeout)
        this.timeout = null
        for (const waiter of this.waiters.splice(0)) waiter(true)
        this.watch(this.watched)
        this.deps.onState?.('direct', this.now() - this.startedAt)
      } else if ((state === 'closed' || state === 'closing') && this.ready) {
        this.fail('channel_closed')
      }
    })
    channel.onMessage.subscribe((data) => {
      if (this.channel !== channel || this.finished) return
      this.probe.heard()
      if (data !== TERMINAL_P2P_PROBE) this.deps.onData(data)
    })
    channel.error.subscribe(() => this.fail('channel_error'))
  }

  private fail(reason: string): void {
    if (this.finished) return
    const wasReady = this.ready
    this.ready = false
    this.deps.onState?.('failed', this.now() - this.startedAt, reason)
    if (wasReady) this.deps.onUnavailable?.(reason)
    void this.stop(reason)
  }
}

export interface TerminalP2pResponderPoolDeps {
  sendSignal: (connId: string, type: string, payload: TerminalP2pSignal) => void
  onData: (connId: string, data: TerminalP2pData) => void
  onUnavailable?: (connId: string, reason: string) => void
  selectStunUrls?: StunSelector
}

interface ResponderEntry {
  sessionId: string
  pc: RTCPeerConnection
  channel: RTCDataChannel | null
  sent: SentFrames
  /** As the initiator's `handed`. */
  handed: number
  ready: boolean
  timeout: ReturnType<typeof setTimeout>
  disconnectGraceTimer: ReturnType<typeof setTimeout> | null
  closing: boolean
  /** How the answer's time was spent, said once it is sent and once the channel opens: the phone's own log
   *  times only its side (offer to answer took ~0.7s on 2026-10-15, with no line here saying where). */
  timing: { offeredAt: number; stunMs: number; libraryMs: number; nameMs: number; gathered: () => string }
}

/** Target side: one responder per authenticated source connId. */
export class TerminalP2pResponderPool {
  private readonly entries = new Map<string, ResponderEntry>()
  /** Per-connId offer generation. acceptOffer() awaits twice before it publishes its entry, so two
   *  offers arriving back to back can interleave (handleSignal is dispatched, not serialised) and the
   *  loser's peer connection would be orphaned by the winner's entries.set(). Bump on entry, re-check
   *  after every await. Pre-existing race — the STUN selection below only widens the window. */
  private readonly offerSeq = new Map<string, number>()
  /** One live connId's primary connection may have an upgrade trial negotiating alongside it — kept in
   *  a separate map, keyed by the SAME connId, so the primary is never touched while a trial is live.
   *  See acceptUpgradeOffer()/promote(). */
  private readonly shadowEntries = new Map<string, ResponderEntry>()
  /** Same purpose as offerSeq, but tracked separately: a primary offer and an upgrade offer for the
   *  same connId are unrelated negotiations and must not invalidate each other's generation. */
  private readonly shadowOfferSeq = new Map<string, number>()
  private readonly selectStunUrls: StunSelector

  constructor(private readonly deps: TerminalP2pResponderPoolDeps) {
    this.selectStunUrls = deps.selectStunUrls ?? selectStunUrls
  }

  async handleSignal(connId: string, type: string, value: unknown): Promise<boolean> {
    if (!TERMINAL_P2P_SIGNAL_TYPES.has(type)) return false
    const payload = parseSignal(value)
    if (!payload) return true
    if (type === 'p2p_offer' && typeof payload.sdp === 'string') {
      if (payload.upgrade === true) await this.acceptUpgradeOffer(connId, payload)
      else await this.acceptOffer(connId, payload)
      return true
    }
    if (type === 'p2p_promote') {
      await this.promote(connId, payload)
      return true
    }
    const entry = this.entries.get(connId)
    if (entry && entry.sessionId === payload.sessionId) {
      try {
        if (type === 'p2p_ice_candidate') await entry.pc.addIceCandidate(payload.candidate ?? null)
        else if (type === 'p2p_abort') await this.closeConnection(connId, 'peer_aborted', false)
      } catch {
        await this.closeConnection(connId, 'signal_invalid')
      }
      return true
    }
    // Not the primary's session — try the upgrade trial, if one is in flight for this connId.
    const shadow = this.shadowEntries.get(connId)
    if (shadow && shadow.sessionId === payload.sessionId) {
      try {
        if (type === 'p2p_ice_candidate') await shadow.pc.addIceCandidate(payload.candidate ?? null)
        else if (type === 'p2p_abort') await this.closeShadow(connId, 'peer_aborted')
      } catch {
        await this.closeShadow(connId, 'signal_invalid')
      }
    }
    return true
  }

  /** Which path ICE nominated for this connection's channel, as the initiator's `transport` reads it: 'relay' is
   *  Cloudflare TURN, billed per GB. Null while it negotiates, or when werift exposes no pair. */
  transport(connId: string): 'direct' | 'relay' | null {
    const entry = this.entries.get(connId)
    if (!entry?.ready) return null
    for (const iceTransport of entry.pc.iceTransports) {
      const pair = iceTransport.getSelectedCandidatePair?.()
      if (!pair?.local?.candidate) continue
      return isRelayedPair(pair.local.candidate, pair.remote?.candidate) ? 'relay' : 'direct'
    }
    return null
  }

  /** [again]: as the initiator's `send`. */
  send(connId: string, data: TerminalP2pData, again = true): boolean {
    const entry = this.entries.get(connId)
    const channel = entry?.channel ?? null
    if (entry && channel?.bufferedAmount === 0) entry.handed = 0
    if (!entry?.ready || !channelCanSend(channel, entry.handed)) return false
    try {
      channel.send(data)
      entry.sent.add(data, again, unconfirmedMessages(entry.pc, channel.id))
      return true
    } catch {
      void this.closeConnection(connId, 'send_failed')
      return false
    }
  }

  /** The connection's session ended, and its keys with it: nothing sealed with them is sent again. */
  forgetSent(connId: string): void {
    this.entries.get(connId)?.sent.clear()
  }

  /** Shared teardown body for both the primary map and the shadow map — takes the entry directly
   *  rather than looking it up by connId, because by the time promote() needs to close the OLD primary,
   *  `entries.get(connId)` already points at the just-promoted shadow. Looking it up again here would
   *  close the wrong connection. */
  private async teardown(connId: string, entry: ResponderEntry, reason: string, notifyPeer: boolean): Promise<void> {
    if (entry.closing) return
    entry.closing = true
    clearTimeout(entry.timeout)
    if (entry.disconnectGraceTimer) clearTimeout(entry.disconnectGraceTimer)
    if (notifyPeer) {
      this.deps.sendSignal(connId, 'p2p_abort', {
        sessionId: entry.sessionId,
        protocolVersion: TERMINAL_P2P_PROTOCOL_VERSION,
        reason,
      })
    }
    try { entry.channel?.close() } catch { /* already closed */ }
    await entry.pc.close().catch(() => { /* best effort */ })
  }

  async closeConnection(connId: string, reason = 'closed', notifyPeer = true): Promise<void> {
    // A connection that is gone takes its offers still in flight with it. One inside its STUN race has no
    // entry yet, and finding its generation unchanged it went on to build a responder — a TURN allocation
    // with it — for nobody, kept to the negotiation timeout. P2P signals no longer queue behind the
    // connection's other frames (the gateway's `signalChains`), which is what lets a disconnect overtake its
    // offer (review, 2026-10-19).
    if (reason === 'client_disconnected') {
      this.offerSeq.delete(connId)
      this.shadowOfferSeq.delete(connId)
    }
    const entry = this.entries.get(connId)
    if (entry && !entry.closing) {
      this.entries.delete(connId)
      // Every reason but 'superseded' retires the connId for good, so drop its generation counter too
      // or the map grows for the life of the daemon. 'superseded' is excluded because that call comes
      // from acceptOffer itself, which has already claimed the current generation and still needs it as
      // its own liveness check across the awaits that follow.
      if (reason !== 'superseded') this.offerSeq.delete(connId)
      await this.teardown(connId, entry, reason, notifyPeer)
    }
    // A trial upgrade tied to this connId's primary no longer means anything once the primary itself is
    // gone (or is being superseded by a fresh, non-upgrade offer) — retire it too rather than leaking it.
    await this.closeShadow(connId, reason)
  }

  private async closeShadow(connId: string, reason: string): Promise<void> {
    const shadow = this.shadowEntries.get(connId)
    if (!shadow || shadow.closing) return
    this.shadowEntries.delete(connId)
    this.shadowOfferSeq.delete(connId)
    // The initiator tracks its own shadow's lifecycle locally (waitUntilReady's own timeout) rather than
    // depending on a signal from here, so this never notifies the peer — one fewer round trip for a
    // trial that, by definition, has no traffic riding on it yet.
    await this.teardown(connId, shadow, reason, false)
  }

  async stop(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((connId) => this.closeConnection(connId, 'shutdown', false)))
    await Promise.all([...this.shadowEntries.keys()].map((connId) => this.closeShadow(connId, 'shutdown')))
    // Also drops generations for offers still inside their STUN race, which makes them bail instead of
    // building a peer connection nothing would ever close.
    this.offerSeq.clear()
    this.shadowOfferSeq.clear()
  }

  private async acceptOffer(connId: string, payload: TerminalP2pSignal): Promise<void> {
    const seq = (this.offerSeq.get(connId) ?? 0) + 1
    this.offerSeq.set(connId, seq)
    await this.closeConnection(connId, 'superseded', false)
    if (this.offerSeq.get(connId) !== seq) return
    const entry = await this.buildResponderEntry(connId, payload, () => this.offerSeq.get(connId) === seq)
    if (!entry) return
    this.entries.set(connId, entry)
    this.wireResponderEntry(connId, entry, () => this.entries.get(connId) === entry, (reason) => this.closeConnection(connId, reason))
    await this.answerOffer(connId, entry, payload, () => this.entries.get(connId) === entry, (reason) => this.closeConnection(connId, reason))
  }

  /** Mirrors acceptOffer(), but never touches the connId's live primary entry — see the class-level
   *  doc on shadowEntries. Failure at any point here costs nothing but this one trial. */
  private async acceptUpgradeOffer(connId: string, payload: TerminalP2pSignal): Promise<void> {
    const seq = (this.shadowOfferSeq.get(connId) ?? 0) + 1
    this.shadowOfferSeq.set(connId, seq)
    await this.closeShadow(connId, 'superseded') // retire a stale trial for this connId, if any
    if (this.shadowOfferSeq.get(connId) !== seq) return
    const entry = await this.buildResponderEntry(connId, payload, () => this.shadowOfferSeq.get(connId) === seq)
    if (!entry) return
    this.shadowEntries.set(connId, entry)
    this.wireResponderEntry(connId, entry, () => this.shadowEntries.get(connId) === entry, (reason) => this.closeShadow(connId, reason))
    await this.answerOffer(connId, entry, payload, () => this.shadowEntries.get(connId) === entry, (reason) => this.closeShadow(connId, reason))
  }

  /** STUN race + RTCPeerConnection construction shared by acceptOffer/acceptUpgradeOffer. `stillCurrent`
   *  is re-checked after STUN and the library load so a superseded offer never publishes a
   *  peer connection nothing would ever close. Returns null when superseded — caller just returns. */
  private async buildResponderEntry(
    connId: string,
    payload: TerminalP2pSignal,
    stillCurrent: () => boolean,
  ): Promise<ResponderEntry | null> {
    // Kept in step with remoteRelay.ts's own cap on the offerer's side (p2pPolicy()'s stunUrls slice)
    // and with the backend's default STUN list length — see that file's comment for why the two must
    // match: this ceiling is unreachable in practice if the offerer's own is lower.
    const offeredStunUrls = Array.isArray(payload.stunUrls)
      ? payload.stunUrls.filter((url): url is string => typeof url === 'string' && /^stuns?:/i.test(url)).slice(0, 10)
      : []
    // The offerer raced these too, and may well have landed on a different server. That is fine: a
    // srflx candidate is each peer's own public address, so the two sides need not agree on who to ask.
    const offeredAt = performance.now()
    const offeredTurn = readTurn(payload.turn)
    const turnAddress = turnIpv4(offeredTurn?.urls ?? [])
    const selection = await this.selectStunUrls(offeredStunUrls)
    const selectedAt = performance.now()
    const { RTCPeerConnection } = await import('werift')
    const loadedAt = performance.now()
    const ipv4 = await turnAddress
    const namedAt = performance.now()
    if (!stillCurrent()) return null
    const turn = turnChoice(offeredTurn, selection.udpReachable, ipv4)
    // Same guard as the offerer: this is the side that dials turns:443 when UDP did not answer.
    armTurnTls(turn)
    const pc = new RTCPeerConnection(peerConfig(selection.urls, turn))
    const entry: ResponderEntry = {
      sessionId: payload.sessionId,
      pc,
      channel: null,
      sent: new SentFrames('binary'),
      handed: 0,
      ready: false,
      closing: false,
      disconnectGraceTimer: null,
      timing: { offeredAt, stunMs: selectedAt - offeredAt, libraryMs: loadedAt - selectedAt, nameMs: namedAt - loadedAt, gathered: timeGather(pc, !!turn) },
      timeout: setTimeout(() => {
        if (entry.ready) this.deps.onUnavailable?.(connId, 'negotiation_timeout')
        void (stillCurrent() ? this.closeConnection(connId, 'negotiation_timeout') : this.closeShadow(connId, 'negotiation_timeout'))
      }, TERMINAL_P2P_NEGOTIATION_TIMEOUT_MS),
    }
    entry.timeout.unref?.()
    return entry
  }

  /** connectionStateChange/onDataChannel wiring shared by acceptOffer/acceptUpgradeOffer. `notifyPeer`
   *  reporting via deps.onUnavailable is deliberately gated on `isPrimary()` — a trial failing before it
   *  is ever promoted is not the connId's p2p becoming unavailable, since the real primary (if any) is
   *  untouched throughout. */
  private wireResponderEntry(
    connId: string,
    entry: ResponderEntry,
    isCurrent: () => boolean,
    close: (reason: string) => Promise<void>,
  ): void {
    entry.pc.connectionStateChange.subscribe((state) => {
      if (!isCurrent() || entry.closing) return
      if (state === 'failed') {
        if (entry.disconnectGraceTimer) { clearTimeout(entry.disconnectGraceTimer); entry.disconnectGraceTimer = null }
        if (entry.ready && this.entries.get(connId) === entry) this.deps.onUnavailable?.(connId, 'peer_failed')
        void close('peer_failed')
        return
      }
      if (state === 'disconnected') {
        if (entry.disconnectGraceTimer) return // already waiting on a previous disconnect
        // Same reasoning as TerminalP2pInitiator's wirePeer: 'disconnected' is ICE still trying, not a
        // verdict — give it a beat to recover on its own before treating this as a real failure.
        entry.disconnectGraceTimer = setTimeout(() => {
          entry.disconnectGraceTimer = null
          if (!isCurrent() || entry.closing) return
          if (entry.ready && this.entries.get(connId) === entry) this.deps.onUnavailable?.(connId, 'peer_disconnected_timeout')
          void close('peer_disconnected_timeout')
        }, TERMINAL_P2P_DISCONNECT_GRACE_MS)
        entry.disconnectGraceTimer.unref?.()
        return
      }
      if (entry.disconnectGraceTimer) { clearTimeout(entry.disconnectGraceTimer); entry.disconnectGraceTimer = null }
    })
    entry.pc.onDataChannel.subscribe((channel) => {
      if (!isCurrent() || channel.label !== TERMINAL_P2P_CHANNEL) {
        channel.close()
        return
      }
      entry.channel = channel
      channel.bufferedAmountLowThreshold = 256 * 1024
      channel.stateChanged.subscribe((state) => {
        if (!isCurrent() || entry.closing) return
        if (state === 'open') {
          entry.ready = true
          clearTimeout(entry.timeout)
          const pair = entry.pc.iceTransports.map((t) => t.getSelectedCandidatePair?.()).find((p) => p?.local?.candidate)
          const over = pair ? `, over ${describePair(pair.local.candidate, pair.remote?.candidate)}` : ''
          console.log(`[terminal-p2p] conn=${connId.slice(0, 8)} channel open +${Math.round(performance.now() - entry.timing.offeredAt)}ms after the offer${over}`)
        } else if ((state === 'closed' || state === 'closing') && entry.ready) {
          entry.ready = false
          if (this.entries.get(connId) === entry) this.deps.onUnavailable?.(connId, 'channel_closed')
          void close('channel_closed')
        }
      })
      channel.onMessage.subscribe((data) => {
        // The offerer asking whether the link is there: sent straight back, and no data of anyone's.
        if (data === TERMINAL_P2P_PROBE) {
          if (entry.closing) return
          try { channel.send(data) } catch { return /* the channel's own failure says so */ }
          entry.sent.add(data, false, unconfirmedMessages(entry.pc, channel.id))
          return
        }
        // True for the trial's own channel too — never actually reached before promote() moves this
        // entry into `entries`, since the initiator only ever writes to its OWN entry.p2p, which stays
        // the primary throughout a trial. Kept identical to the pre-refactor primary-only check instead
        // of narrowing it, so promotion needs no re-wiring here.
        if ((this.entries.get(connId) === entry || this.shadowEntries.get(connId) === entry) && !entry.closing) {
          this.deps.onData(connId, data)
        }
      })
      channel.error.subscribe(() => {
        if (entry.ready && this.entries.get(connId) === entry) this.deps.onUnavailable?.(connId, 'channel_error')
        void close('channel_error')
      })
    })
  }

  /** setRemoteDescription/createAnswer/setLocalDescription + sending the answer — shared tail of
   *  acceptOffer/acceptUpgradeOffer. */
  private async answerOffer(
    connId: string,
    entry: ResponderEntry,
    payload: TerminalP2pSignal,
    isCurrent: () => boolean,
    close: (reason: string) => Promise<void>,
  ): Promise<void> {
    try {
      await entry.pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp! })
      const answer = await entry.pc.createAnswer()
      await entry.pc.setLocalDescription(answer)
      if (!isCurrent() || entry.closing) return
      const local = entry.pc.localDescription
      if (!local) throw new Error('local_description_missing')
      this.deps.sendSignal(connId, 'p2p_answer', {
        sessionId: payload.sessionId,
        protocolVersion: TERMINAL_P2P_PROTOCOL_VERSION,
        sdp: local.sdp,
        probe: true,
      })
      const { offeredAt, stunMs, libraryMs, nameMs, gathered } = entry.timing
      const total = performance.now() - offeredAt
      console.log(`[terminal-p2p] conn=${connId.slice(0, 8)} answered +${Math.round(total)}ms after the offer`
        + ` (stun ${Math.round(stunMs)}ms, peer library ${Math.round(libraryMs)}ms, TURN name ${Math.round(nameMs)}ms, gather and answer ${Math.round(total - stunMs - libraryMs - nameMs)}ms: ${gathered()})`)
    } catch {
      await close('answer_failed')
    }
  }

  /** Cuts the connId's primary connection over to an already-negotiated-and-ready shadow trial. The
   *  shadow must already be at the sessionId named in payload — this never builds a peer connection
   *  itself, only swaps which one `entries` points at and retires whichever was there before. */
  private async promote(connId: string, payload: TerminalP2pSignal): Promise<void> {
    const shadow = this.shadowEntries.get(connId)
    if (!shadow || shadow.sessionId !== payload.sessionId || shadow.closing) return
    this.shadowEntries.delete(connId)
    this.shadowOfferSeq.delete(connId)
    const old = this.entries.get(connId)
    this.entries.set(connId, shadow)
    // The old link closes now: what it has not had confirmed goes first on the new one.
    if (old && !old.closing) {
      const { again, leftOut } = sendAgain(old.sent.take(unconfirmedMessages(old.pc, old.channel?.id)), (data) => {
        const sent = this.send(connId, data)
        if (sent) shadow.handed += data.length
        return sent
      })
      if (again || leftOut) console.log(`[terminal-p2p] conn=${connId.slice(0, 8)} moved, sent again ${again}, left out ${leftOut}`)
    }
    // notifyPeer:false — the initiator closes its own old side once OUR ack reaches it, so an abort
    // frame from here would only race that and risk landing after the initiator already moved on.
    if (old && !old.closing) void this.teardown(connId, old, 'upgraded', false)
    this.deps.sendSignal(connId, 'p2p_promote_ack', {
      sessionId: payload.sessionId,
      protocolVersion: TERMINAL_P2P_PROTOCOL_VERSION,
    })
  }
}
