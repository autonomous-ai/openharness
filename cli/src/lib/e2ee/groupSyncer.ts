/**
 * Keeps this machine's trust group (trustGroup.ts) in step with every other member, and turns what the
 * roster says into the two trust stores that actually gate a connection:
 *   - machinePeers.json — the key this machine expects when it DIALS a machine member;
 *   - paired.json (through E2eeManager) — the keys allowed to open a session HERE.
 *
 * Both halves of the exchange are one sealed RPC, `group_sync`, over the ordinary relay session: the
 * dialer sends its roster and itself, the dialed machine merges, answers with its own, and the dialer
 * merges that. Whatever changed is then pushed on to the other members, so a link made anywhere
 * reaches everyone who is online, and the rest catch up on their next contact.
 *
 * A machine shared across accounts (gateway/sharedTrust.ts, marked `shared` in both stores) is never part
 * of this: rosters are not exchanged with it, it is not seeded from its pin or its trust, and a
 * `group_sync` from it is refused. Otherwise sharing one machine would make the colleague's other
 * machines trusted here, and this account's trusted by theirs.
 */
import type { Frame, LocalClientSink } from '../../backendSocket.js'
import type { RelaySession } from '../remoteRelay.js'
import { StateFileUnreadable } from '../secureState.js'
import type { FormerKey, MachineKeys } from './machineKeys.js'
import type { MachinePeerStore } from './machinePeers.js'
import type { LinkedPeer } from './manager.js'
import { linkedByPerson, type PairedClient } from './store.js'
import { MAX_MEMBERS, parseMember, parseRoster, rosterDigest, tellersOf, wireRoster, type GroupMember, type GroupTombstone, type MergeResult, type Places, type Roster, type TrustGroupStore } from './trustGroup.js'
import { errorKind } from '../log.js'

/** The device key log's side of a `group_sync` (deviceLogSyncer.ts): its head rides every exchange, so
 *  two devices shown different logs find out, and one that is behind is handed what it is missing. */
export interface GroupSyncLogGossip {
  /** What this machine sends with its roster. */
  gossip: () => Record<string, unknown> | undefined
  /** What a peer sent; returns what to answer with (a responder's own head, and entries the peer lacks). */
  heard: (peerPub: string, raw: unknown) => Record<string, unknown> | undefined
}

export const GROUP_SYNC = 'group_sync'
/** The stamp a device's description of ITSELF carries: older than anything, so any removal beats it and
 *  a removed device cannot sync its way back in — only a new link (stamped now) can. */
export const SELF_STAMP = 1
const SYNC_TIMEOUT_MS = 20_000
const PERIODIC_MS = 10 * 60_000
/** A machine synced this recently is not synced again just because a session to it opened. */
const RECONTACT_MS = 5 * 60_000
/** After a round where a member could not be reached (or refused, having not heard of this machine yet),
 *  try again this soon — then less often. The periodic round takes over after the last. The first is 30 s, the backend's
 *  retry-after for an offline machine and the relay's longest hold: at 15 s the retry asked an offline machine again
 *  through the background pools before that was up (socket churn e2e, 2026-10-29). */
const RETRY_MS = [30_000, 60_000, 4 * 60_000]

export interface GroupSyncerDeps {
  store: TrustGroupStore
  peers: MachinePeerStore
  /** This machine, as the group should know it (stamped SELF_STAMP). */
  self: () => GroupMember
  /** Allow `peer` to open a session here (idempotent). `linkedAt`: the stamp of its entry in the group. */
  trust: (peer: LinkedPeer, linkedAt: number) => void
  /** Stop allowing `pub` here; drops its live sessions. */
  untrust: (pub: string) => void
  /** paired.json, for seeding the roster from links made before the group existed. */
  paired: () => PairedClient[]
  /** One sealed request/response with a machine over the relay; null when it could not be reached or
   *  did not answer (an older machine answers nothing for an unknown type). */
  request: (machineId: string, frame: Frame, timeoutMs: number) => Promise<Frame | null>
  /** Close every open relay session with `machineId` opened with a key it no longer has here. */
  dropSessions?: (machineId: string) => void
  /** Close every open relay session opened with `pub`, which was taken out here. */
  dropKey?: (pub: string) => void
  /** The keys the device key log names; null while that is not known. */
  named?: () => Iterable<string> | null
  /** The devices the device key log names, as it has them; null while that is not known. */
  listed?: () => ReadonlyMap<string, Omit<GroupMember, 'at'>> | null
  /** Keys a fork put out of trust here until reviewed (deviceLogSyncer.ts): never pinned, trusted or dialed. */
  suspended?: () => ReadonlySet<string>
  /** Machines worth dialing now; null = unknown, try every member. */
  reachable?: () => Set<string> | null
  /** Whether `pub` is a machine of another account trusted only because it is shared with this one (or this
   *  one with it): it never takes part in the group. */
  shared?: (pub: string) => boolean
  /** Whether the roster here is the account's this machine is signed in to (deviceLogSyncer `current`).
   *  While not, nothing is swapped: a daemon started after a switch of accounts read the new account's
   *  log only after its first rounds, and handed the roster of the account it left to the new one's
   *  machines. */
  ready?: () => boolean
  now?: () => number
  log?: (line: string) => void
}


export class GroupSyncer {
  private readonly now: () => number
  private readonly lastSynced = new Map<string, number>()
  private readonly inFlight = new Map<string, Promise<boolean>>()
  private fanOutTimer: ReturnType<typeof setTimeout> | null = null
  /** When the pending fan-out runs. */
  private fanOutAt = 0
  private periodic: ReturnType<typeof setInterval> | null = null
  private retryRound = 0
  /** Bumped when the account changes: an exchange started before is not merged into the new roster. */
  private generation = 0
  /** How many of the device log's keys last found no room, so each number is said once. */
  private noRoom = 0
  /** `Roster.floor` as last said. */
  private floor?: number
  /** What `cannotRead` last said could not be read; null once `keptOut` could read both again. */
  private unreadable: string | null = null
  /** Set once the device key log is wired up; the exchange works without it, as with an older peer. */
  devlog: GroupSyncLogGossip | null = null
  /** A member the GROUP removed (a tombstone that arrived by `group_sync` — from a device that
   *  predates the device key log, say): the log must hear of it too, or it would trust the key again. `teller` is the
   *  member that told it, empty when it is not known which; none for a removal made here. */
  onDropped: ((pub: string, teller?: string) => void) | null = null
  /** A newer entry was told of a key removed here (`toldAgain`). */
  onToldAgain: (() => void) | null = null

  constructor(private readonly deps: GroupSyncerDeps) {
    this.now = deps.now ?? (() => Date.now())
  }

  /** Seed the roster from links that predate it, re-apply it to the trust stores, and start the
   *  periodic catch-up. Safe to call once per daemon. */
  start(): void {
    this.settle()
    this.seedFromExistingLinks()
    this.applyAll()
    this.scheduleFanOut(30_000)
    this.periodic = setInterval(() => this.scheduleFanOut(0), PERIODIC_MS)
    this.periodic.unref?.()
  }

  stop(): void {
    if (this.periodic) clearInterval(this.periodic)
    if (this.fanOutTimer) clearTimeout(this.fanOutTimer)
    this.periodic = null
    this.fanOutTimer = null
    this.settleBlocks()
  }

  settleBlocks(): void { this.deps.store.settleBlocks() }

  roster(): Roster { return this.deps.store.read() }

  /** The trust stores were swapped for another account's (accountTrust.ts): who was synced, and what is
   *  on its way, belong to the one left. */
  reset(): void {
    this.generation++
    this.lastSynced.clear()
    this.inFlight.clear()
  }

  /** Into the roster; one that gives up its place there stays trusted here all the same. `own`: the keys it has by the
   *  person's word here. */
  private merge(incoming: Roster, teller: string | null = null, own: ReadonlyMap<string, number> = new Map()): MergeResult {
    const linked = incoming.removed.length ? this.links() : new Map<string, GroupMember>()
    const removed = incoming.removed.map((t) => ({ ...t, ...((linked.get(t.pub)?.at ?? Infinity) <= t.at ? { known: true as const } : {}) }))
    const times = incoming.removed.length ? this.linkTimes() : new Map<string, number>()
    // Its last link here speaks for a device, whether the roster has it or not.
    const besides = this.linkedSince(incoming.removed, linked, times)
    const said = new Map([...own, ...besides.flatMap((m) => (times.has(m.pub) ? [[m.pub, times.get(m.pub)!] as const] : []))])
    const result = this.deps.store.merge({ members: [...incoming.members, ...besides], removed }, this.selfPub(), teller, () => this.places(said.keys()), said)
    const { floor } = result.roster
    if (floor && floor !== this.floor) this.deps.log?.(`[group] more removals than are kept: a device new here linked before ${new Date(floor).toISOString()} comes in by a link alone`)
    this.floor = floor
    const here = new Set([...[...result.roster.members, ...result.dropped].map((m) => m.pub), ...result.noPlace])
    const entries = incoming.members.filter((m) => result.noPlace.includes(m.pub))
    if (entries.length) this.stamp(entries)
    return { ...result, dropped: [...result.dropped, ...this.unlisted(incoming.removed, here)] }
  }

  /** The links here `removed` names that are later than that, where the roster has not got them: of a device with no place on
   *  it, or linked again by the person (`times`) by a code, which says no kind. */
  private linkedSince(removed: readonly GroupTombstone[], linked: ReadonlyMap<string, GroupMember>, times: ReadonlyMap<string, number>): GroupMember[] {
    const later = removed.filter((t) => Math.max(linked.get(t.pub)?.at ?? 0, times.get(t.pub) ?? 0) > t.at)
    if (!later.length) return []
    const members = new Map(this.deps.store.read().members.map((m) => [m.pub, m]))
    const noKind = new Set(this.deps.paired().filter((p) => !p.kind).map((p) => p.identityPub))
    const listed = noKind.size ? this.deps.listed?.() : null
    return later.flatMap((t): GroupMember[] => {
      const at = times.get(t.pub) ?? 0
      const member = members.get(t.pub)
      if (member) return at > t.at ? [{ ...member, at: Math.max(member.at, at) }] : []
      const link = linked.get(t.pub)
      if (link && !noKind.has(t.pub)) return [{ ...link, at: Math.max(link.at, at) }]
      // One the list does not name either, or the Wi-Fi device, never was of the group.
      const named = listed?.get(t.pub)
      return named?.kind === 'viewer' && at > t.at ? [{ ...named, at }] : []
    })
  }

  /** In a full roster the person's links stay, the `own` ones made now too, then the ones the device log names. */
  private places(own: Iterable<string> = []): Places {
    const byPerson = this.machineKeys()?.byPerson ?? this.deps.store.read().members.map((m) => m.pub)
    return { byPerson: new Set([...byPerson, ...own]), named: this.named() }
  }

  /** The newest link of those paired here that `entries` name, for one with no place on the roster. */
  private stamp(entries: readonly GroupMember[]): void {
    const paired = new Map(this.deps.paired().map((p) => [p.identityPub, p]))
    for (const { pub, at } of entries) {
      const p = paired.get(pub)
      if (!p) continue
      try {
        this.deps.trust({ pub, kind: p.kind, machineId: p.machineId, label: p.label }, at)
      } catch (err) {
        this.deps.log?.(`[group] could not note the link of ${pub.slice(0, 8)}: ${errorKind(err)}`)
      }
    }
  }

  /** The ones `removed` names that are linked here with no place on the roster, by a link no newer than that. `listed`: the
   *  ones that have one, or had. */
  private unlisted(removed: readonly GroupTombstone[], listed: ReadonlySet<string>): GroupMember[] {
    if (!removed.length) return []
    const [linked, times] = [this.links(), this.linkTimes()]
    return removed.flatMap((t) => { const m = listed.has(t.pub) ? undefined : linked.get(t.pub); return m && (times.get(t.pub) ?? 0) <= t.at ? [m] : [] })
  }

  /** When the person last linked each key here; the pairings that never say what they are too. An entry told since is no
   *  link of theirs. */
  private linkTimes(): Map<string, number> {
    const times = new Map<string, number>()
    for (const p of this.deps.paired()) if (!p.shared && (p.byPerson || !p.kind)) times.set(p.identityPub, p.pairedAt)
    for (const p of this.deps.peers.list()) if (!p.shared && p.byPerson) times.set(p.pub, Math.max(p.linkedAt, times.get(p.pub) ?? 0))
    return times
  }

  /** What is linked here, on the roster or not, stamped with its last link. */
  private links(): Map<string, GroupMember> {
    const linked = new Map<string, GroupMember>()
    for (const p of this.deps.paired()) {
      if (!p.shared) linked.set(p.identityPub, { pub: p.identityPub, kind: p.kind ?? 'viewer', label: p.label, at: p.linkedAt ?? p.pairedAt })
    }
    for (const p of this.deps.peers.list()) {
      if (!p.shared) linked.set(p.pub, { pub: p.pub, kind: 'machine', machineId: p.machineId, label: p.label, at: Math.max(p.linkedAt, linked.get(p.pub)?.at ?? 0) })
    }
    return linked
  }

  /** The person's word: `member`'s key is its machine's from here on. Any it had before is let in no more, here alone. */
  private repin(member: GroupMember, machineId: string): void {
    const held = this.deps.peers.get(machineId)
    // Linked anew each time: a removal older than that is over.
    if (held?.pub !== member.pub || !held.shared) this.deps.peers.pin(machineId, member.pub, member.label, member.at)
    this.deps.dropSessions?.(machineId)
    this.onlyKey(machineId, member.pub, held?.pub)
  }

  /** `pub` is the one key of `machineId` here: any other of its keys, and `was`, is neither let in nor listed. */
  private onlyKey(machineId: string, pub: string, was?: string): void {
    const others = new Set([
      ...this.deps.store.read().members.filter((m) => m.machineId === machineId).map((m) => m.pub),
      ...this.deps.paired().filter((p) => p.machineId === machineId).map((p) => p.identityPub),
      ...(was ? [was] : []),
    ])
    others.delete(pub)
    if (!others.size) return
    for (const other of others) this.deps.untrust(other)
    this.deps.store.leave(others)
  }

  /** A device just linked to or from this machine over the remote password: it joins the group, and the
   *  rest of the group hears of it. */
  linked(peer: LinkedPeer): void {
    if (!peer.kind) return // an older joiner that did not say what it is — it stays a plain pairing
    const member = parseMember({ ...peer, at: this.deps.store.linkStamp(peer.pub, this.now()) }, this.now())
    if (!member || (member.machineId && member.machineId === this.deps.self().machineId)) return
    this.deps.store.unblock(member.pub) // linking again is the way back after an unpair
    if (member.machineId) this.repin(member, member.machineId)
    this.apply(this.merge({ members: [member], removed: [] }, null, new Map([[member.pub, member.at]])))
    this.scheduleFanOut(0)
  }

  /** A key just paired here by a code, which says no kind: a phone or browser the roster or the device list knows is linked as
   *  one that says so. Any other stays a plain pairing. Never throws: the pairing itself stands. */
  linkedByCode(pub: string): void {
    try {
      const known = this.deps.store.read().members.find((m) => m.pub === pub) ?? this.deps.listed?.()?.get(pub)
      if (known?.kind === 'viewer') this.linked({ pub, kind: 'viewer', label: known.label })
    } catch (err) {
      this.deps.log?.(`[group] ${pub.slice(0, 8)} is paired here, but the group is not told: ${errorKind(err)}`)
    }
  }

  /** Remove a member everywhere (`harness group remove`, `harness link unlink`). Forgotten here first, whether or
   *  not the roster holds it (a link that predates the group): a roster that cannot be written must not leave it
   *  pinned or trusted, nor stop the caller before it takes the key out of the device log too. `teller`: the member whose
   *  word it was, on the log's way to signing it; empty when that is not known, null for the person's own word here. */
  remove(pub: string, teller: string | null = null): boolean {
    const known = this.deps.store.read().members.some((m) => m.pub === pub)
    const at = Math.max(this.now(), (this.links().get(pub)?.at ?? 0) + 1)
    this.forget(pub)
    let dropped = false
    try {
      const result = this.deps.store.remove(pub, this.selfPub(), at, teller, () => this.places())
      this.apply(result, new Map([[pub, teller ?? undefined]]))
      dropped = result.dropped.length > 0
    } catch (err) {
      this.deps.log?.(`[group] ${pub.slice(0, 8)} is removed here, but the group is not told: ${errorKind(err)}`)
      try {
        this.deps.store.block(pub) // so nothing but the person's link here brings it back
      } catch (blocked) {
        this.deps.log?.(`[group] could not keep ${pub.slice(0, 8)} out: ${errorKind(blocked)}`)
      }
    }
    this.scheduleFanOut(0)
    return known || dropped
  }

  /** A fork put these keys out of trust here: unpin, untrust and stop dialing them — locally only (no
   *  tombstone, so nothing is removed for anyone else) until `resume`. */
  suspend(pubs: readonly string[]): void {
    for (const pub of pubs) this.forget(pub, true)
  }

  /** The suspension was lifted (a review): pin and trust the roster again. */
  resume(): void {
    this.applyAll()
  }

  /** This machine's user unpaired `pub` (`harness unpair`): stop trusting and dialing it HERE, and keep
   *  it that way — without this the next round would put back what the roster still names. Forgotten
   *  first: a block list that cannot be written still leaves the key untrusted here. */
  unpaired(pub: string): void {
    this.forget(pub)
    this.deps.store.block(pub)
  }

  /** Keys the device key log holds (deviceLogSyncer.ts): members of the group like any link, stamped
   *  when they joined the log, so a device that predates the log hears of them through the group. A key
   *  the roster holds already, as it is, is trusted here too if it is not: the merge has nothing new to
   *  say about it, and when it was all that trusted a key, one roster that outran this machine's trust
   *  (a crash between the two writes, a peer's roster first) kept that device out for good. */
  adoptFromLog(members: Array<{ pub: string; kind: GroupMember['kind']; machineId: string; label: string; addedAt: number }>): void {
    const now = this.now()
    const parsed = this.known(members
      .map((m) => parseMember({ pub: m.pub, kind: m.kind, label: m.label, at: Math.min(m.addedAt, now), ...(m.machineId ? { machineId: m.machineId } : {}) }, now))
      .filter((m): m is GroupMember => m !== null), true)
    if (!parsed.length) return
    const before = rosterDigest(this.deps.store.read())
    let merged: MergeResult
    try {
      merged = this.merge({ members: parsed, removed: [] })
    } catch (err) {
      // A roster that cannot be read trusts nobody new; the device log asks again at its next read.
      if (!(err instanceof StateFileUnreadable)) throw err
      this.deps.log?.(`[group] the device log's keys are not trusted here: ${errorKind(err)}`)
      return
    }
    const paired = new Set(this.deps.paired().map((p) => p.identityPub))
    const untrusted = merged.roster.members.filter((m) =>
      !paired.has(m.pub) && parsed.some((p) => p.pub === m.pub) && !merged.upserted.some((u) => u.pub === m.pub))
    const result = { ...merged, upserted: [...merged.upserted, ...untrusted] }
    this.apply(result, undefined, true)
    const held = new Set(result.roster.members.map((m) => m.pub))
    const out = parsed.filter((m) => !held.has(m.pub)).length
    if (out && out !== this.noRoom) this.deps.log?.(`[group] no room for ${out} of the device log's keys: ${MAX_MEMBERS} are kept`)
    this.noRoom = out
    if (rosterDigest(result.roster) !== before) this.scheduleFanOut(1_000)
  }

  /** The keys these computers had here, as the device log leaves them (deviceLogSyncer.ts): each is unpinned, and its
   *  sessions go. */
  letGo(former: ReadonlyMap<string, FormerKey>): void {
    for (const [machineId, was] of former) {
      this.unpin(was.pub, () => this.deps.peers.letGo(machineId, was))
      this.deps.dropSessions?.(machineId)
    }
  }

  /** Whether the group removed `pub` and nothing has put it back. */
  tombstoned(pub: string): boolean {
    const roster = this.deps.store.read()
    const removed = roster.removed.find((t) => t.pub === pub)
    return !!removed && !roster.members.some((m) => m.pub === pub) && (this.linkTimes().get(pub) ?? 0) <= removed.at
  }

  /** The keys removed here that another device has a newer entry of: out, and new here until the person answers. */
  toldAgain(): ReadonlySet<string> {
    return new Set(this.deps.store.read().removed.filter((t) => t.again).map((t) => t.pub))
  }

  /** The person's "It's mine" here on such a key: it is back. False when it may not be: its computer has another key here,
   *  or the group is full of the person's own links. */
  takeBack(m: { pub: string; kind: GroupMember['kind']; machineId: string; label: string }): boolean {
    const entry = parseMember({ pub: m.pub, kind: m.kind, label: m.label, at: this.now(), ...(m.machineId ? { machineId: m.machineId } : {}) }, this.now())
    if (!entry || (entry.machineId && !this.machineKeys()?.takes(entry.machineId, entry.pub, true))) return false
    const { byPerson } = this.places()
    const { members } = this.deps.store.read()
    if (members.length >= MAX_MEMBERS && members.every((x) => byPerson.has(x.pub))) return false
    const member = { ...entry, at: this.deps.store.linkStamp(entry.pub, this.now()) }
    this.apply(this.merge({ members: [member], removed: [] }, null, new Map([[entry.pub, member.at]])), undefined, true)
    this.scheduleFanOut(0)
    return true
  }

  /** The member that told this machine of the removal of `pub`: empty when it is not known which, undefined when it was
   *  made here. */
  teller(pub: string): string | undefined {
    return this.deps.store.read().removed.find((t) => t.pub === pub)?.teller
  }

  /** Whether `pub` is a member of the group. */
  isMember(pub: string): boolean {
    return this.deps.store.read().members.some((m) => m.pub === pub)
  }

  /** Whether this machine's user unpaired `pub` here. A block list that cannot be read blocks nobody:
   *  "cannot tell" is not "blocked", and the device key log must still show every NEW DEVICE alert. */
  isBlocked(pub: string): boolean {
    try {
      return this.deps.store.blocked().has(pub)
    } catch (err) {
      if (err instanceof StateFileUnreadable) return false
      throw err
    }
  }

  /** A session to `machineId` just opened: a good moment to compare rosters, unless we just did. */
  sessionOpened(machineId: string): void {
    const last = this.lastSynced.get(machineId) ?? 0
    if (this.now() - last < RECONTACT_MS) return
    void this.syncWith(machineId)
  }

  /** Responder side of `group_sync`, for a sealed request from the session identity `peerPub`. */
  handle(peerPub: string, payload: Record<string, unknown>): Record<string, unknown> {
    if (this.deps.shared?.(peerPub)) return { error: 'SHARED' }
    if (this.deps.ready?.() === false) {
      const none: Roster = { members: [], removed: [] }
      return { ...none, digest: rosterDigest(none) }
    }
    const now = this.now()
    const incoming = parseRoster(payload, now)
    const self = parseMember(payload.self, now)
    // A peer may describe only itself — its `self` must be the key its session proved.
    if (self && self.pub === peerPub) {
      // Added again under another id with the key it had: its own word is the later one, whatever its stamp.
      const held = this.deps.store.read().members.find((m) => m.pub === peerPub)
      incoming.members.push(held && held.machineId !== self.machineId ? { ...self, at: Math.max(self.at, held.at + 1) } : self)
    }
    this.take(incoming, peerPub)
    const before = rosterDigest(this.deps.store.read())
    const result = this.merge(incoming, peerPub)
    this.apply(result, tellersOf(incoming, peerPub))
    // A member that reached us is one we can reach: put back a pin the relay dropped when this machine
    // dialed it before it had heard of us (remoteRelay.ts unlinks a peer that answers e2e_denied).
    this.applyAll()
    if (rosterDigest(result.roster) !== before) this.scheduleFanOut(1_000)
    const devlog = this.devlog?.heard(peerPub, payload.devlog)
    return { self: this.deps.self(), ...this.wire(result.roster), digest: rosterDigest(result.roster), ...(devlog ? { devlog } : {}) }
  }

  /** Initiator side: exchange rosters with one machine; true when it answered. Never throws. */
  syncWith(machineId: string): Promise<boolean> {
    const running = this.inFlight.get(machineId)
    if (running) return running
    const task = this.exchange(machineId).catch(() => false).finally(() => this.inFlight.delete(machineId))
    this.inFlight.set(machineId, task)
    return task
  }

  /** Every reachable machine member (and every machine pinned outside the roster), all at once. `everyone`: the ones last
   *  listed offline too, for what must not be decided on an old list. */
  async syncAll(everyone = false): Promise<void> {
    if (this.deps.ready?.() === false) { this.retryLater(); return }
    // Put back any pin the relay dropped. A member can hear of another before that one hears of it,
    // and its first dial is then refused — remoteRelay.ts unlinks a peer that answers e2e_denied. The
    // roster still says they belong together, so they are re-pinned and tried again on this round.
    this.applyAll()
    const reachable = this.deps.reachable?.() ?? null
    const self = this.deps.self().machineId
    const targets = new Set<string>()
    let suspended: ReadonlySet<string>
    try {
      suspended = this.deps.suspended?.() ?? new Set<string>()
    } catch (err) {
      // A suspended key is never dialed, and which those are cannot be told: no round until it can.
      if (!(err instanceof StateFileUnreadable)) throw err
      this.cannotRead('the device log')
      this.retryLater()
      return
    }
    for (const m of this.deps.store.read().members) if (m.kind === 'machine' && m.machineId && !suspended.has(m.pub)) targets.add(m.machineId)
    for (const p of this.deps.peers.list()) if (!suspended.has(p.pub) && !p.shared) targets.add(p.machineId)
    if (self) targets.delete(self)
    for (const machineId of this.deps.peers.gone()) targets.delete(machineId)
    // All at once: one machine that never answers (offline, or too old to know the frame) must not
    // hold up the rest for its whole timeout.
    const due = [...targets].filter((machineId) => everyone || !reachable || reachable.has(machineId))
    const answered = await Promise.all(due.map((machineId) => this.syncWith(machineId)))
    const members = new Set(this.deps.store.read().members.map((m) => m.machineId))
    const missed = due.some((machineId, i) => !answered[i] && members.has(machineId))
    if (!missed) { this.retryRound = 0; return }
    this.retryLater()
  }

  private retryLater(): void {
    const delay = RETRY_MS[this.retryRound]
    if (delay === undefined) return // the periodic round takes over
    this.retryRound++
    this.scheduleFanOut(delay, true)
  }

  private async exchange(machineId: string): Promise<boolean> {
    const pin = this.deps.peers.get(machineId)
    if (!pin || pin.shared || this.deps.ready?.() === false) return false
    const generation = this.generation
    const local = this.deps.store.read()
    const sent = rosterDigest(local)
    const devlog = this.devlog?.gossip()
    const reply = await this.deps.request(machineId, {
      type: GROUP_SYNC,
      payload: {
        requestId: `gs-${this.now()}-${Math.random().toString(36).slice(2, 8)}`, self: this.deps.self(), ...this.wire(local), digest: sent,
        ...(devlog ? { devlog } : {}),
      },
    }, SYNC_TIMEOUT_MS).catch(() => null)
    if (!reply || generation !== this.generation) return false
    this.lastSynced.set(machineId, this.now())
    const payload = (reply.payload ?? {}) as Record<string, unknown>
    if (typeof payload.error === 'string') return false
    const now = this.now()
    const incoming = parseRoster(payload, now)
    const theirSelf = parseMember(payload.self, now)
    // The answering machine may describe only itself, as the key this machine dialed and verified.
    if (theirSelf && theirSelf.pub === pin.pub && theirSelf.machineId === machineId) incoming.members.push(theirSelf)
    if (payload.devlog !== undefined) this.devlog?.heard(pin.pub, payload.devlog)
    this.take(incoming)
    // Compared with the roster as it is now, not the one sent: a link can land while this was in flight.
    const before = rosterDigest(this.deps.store.read())
    const result = this.merge(incoming, pin.pub)
    this.apply(result, tellersOf(incoming, pin.pub))
    if (rosterDigest(result.roster) !== before) {
      this.deps.log?.(`[group] ${machineId.slice(0, 8)}: +${result.upserted.length} −${result.dropped.length}`)
      this.scheduleFanOut(1_000)
    } else if (before !== sent) this.scheduleFanOut(0) // its news joined this exchange, which went without it
    return true
  }

  /** `retry`: a follow-up to a round that missed someone. Anything else is news, which starts the
   *  retry schedule over. */
  private scheduleFanOut(delayMs: number, retry = false): void {
    if (!retry) this.retryRound = 0
    if (this.fanOutTimer) {
      // News does not wait behind a retry for a missed member (review of #2104): a link made during a 30 s retry went
      // out at the retry, not at once. A retry never moves a fan-out that is already due sooner.
      if (retry || Date.now() + delayMs >= this.fanOutAt) return
      clearTimeout(this.fanOutTimer)
    }
    this.fanOutAt = Date.now() + delayMs
    this.fanOutTimer = setTimeout(() => {
      this.fanOutTimer = null
      // What changed reaches every member, not just the recently-contacted ones.
      this.lastSynced.clear()
      void this.syncAll().catch(() => { /* next round */ })
    }, delayMs)
    this.fanOutTimer.unref?.()
  }

  private selfPub(): string { return this.deps.self().pub }

  /** Links made before the group existed: every pinned machine and every paired peer that said what it is. */
  private seedFromExistingLinks(): void {
    const seed: GroupMember[] = []
    for (const p of this.deps.peers.list()) {
      if (p.shared) continue
      const m = parseMember({ pub: p.pub, machineId: p.machineId, kind: 'machine', label: p.label, at: p.linkedAt || SELF_STAMP }, this.now())
      if (m) seed.push(m)
    }
    for (const p of this.deps.paired()) {
      if (!p.kind || p.shared) continue
      const m = parseMember({ pub: p.identityPub, machineId: p.machineId, kind: p.kind, label: p.label, at: p.linkedAt ?? (p.pairedAt || SELF_STAMP) }, this.now())
      if (m) seed.push(m)
    }
    if (!seed.length) return
    try {
      // Also one the person made while no daemon ran.
      const gone = new Map(this.deps.store.read().removed.map((t) => [t.pub, t.at]))
      const own = new Map([...this.linkTimes()].filter(([pub, at]) => at > (gone.get(pub) ?? 0)))
      this.merge({ members: this.known(seed), removed: [] }, null, own)
    } catch (err) {
      // Those links stay trusted as they are; the rest of start() must run, or the group never syncs in this process.
      this.deps.log?.(`[group] the links made before the group are not added to it: ${errorKind(err)}`)
    }
  }

  /** What changed while no daemon could follow it: a computer the person linked with another key (`harness link connect`), a
   *  removal or a key the device log let go, cut short as this process ended. */
  private settle(): void {
    try {
      const keys = this.machineKeys()
      const roster = this.deps.store.read()
      for (const { pub } of this.unlisted(roster.removed, new Set(roster.members.map((m) => m.pub)))) this.forget(pub)
      if (!keys) return
      for (const [machineId, pub] of keys.pinned) if (keys.byPerson.has(pub)) this.onlyKey(machineId, pub)
      const members = this.deps.store.read().members
      const known = new Set(this.known(members).map((m) => m.pub))
      const strays = members.filter((m) => !known.has(m.pub))
      for (const m of strays) {
        const was = keys.former.get(m.machineId ?? '')
        if (was?.letGo && was.pub === m.pub) this.deps.untrust(m.pub)
      }
      this.deps.store.leave(new Set(strays.map((m) => m.pub)))
    } catch (err) {
      this.deps.log?.(`[group] what changed while the daemon was off is not settled: ${errorKind(err)}`)
    }
  }

  /** `members` without another account's, and without a computer known here under another key: neither is taken nor
   *  handed on. Nor is one not here whose entry is no later than a removal the list has lost (`Roster.floor`), nor one that
   *  calls a key known here something else than it is; only `teller` itself says that it is a computer by another id. Of two
   *  keys for one new computer the first counts. `fromLog`: the device log names them. No computer while the keys here
   *  cannot be read. `other`: gets those left out as another key of their computer is known here. */
  private known(members: GroupMember[], fromLog = false, teller?: string, other?: GroupMember[]): GroupMember[] {
    const keys = this.machineKeys()
    // Which computer each key is here, none for a phone's: as the roster has it, else as it was paired.
    const here = new Map<string, { machineId?: string }>()
    for (const p of this.deps.paired()) if (p.kind) here.set(p.identityPub, p)
    const { members: listed, floor = 0 } = this.deps.store.read()
    for (const m of listed) here.set(m.pub, m)
    const linked = floor ? this.links() : here
    const others = new Set(this.deps.peers.list().filter((p) => p.shared).map((p) => p.pub))
    const first = new Map<string, string>()
    return members.filter((m) => {
      if (others.has(m.pub) || this.deps.shared?.(m.pub)) return false
      if (m.at <= floor && !here.has(m.pub) && !linked.has(m.pub)) return false
      if (!fromLog && m.pub !== teller) {
        const is = here.get(m.pub)
        if (is ? is.machineId !== m.machineId : keys?.isOthers(m.pub, m.machineId)) return false
      }
      if (!m.machineId) return true
      if (!keys?.takes(m.machineId, m.pub, fromLog)) { other?.push(m); return false }
      if (!first.has(m.machineId)) first.set(m.machineId, m.pub)
      return first.get(m.machineId) === m.pub
    })
  }

  /** What a peer sent, less the entries not taken here, and the removals it says are over by one of those. An entry left out
   *  for its computer's other key still says that a removal kept here is older: the person is asked, and no list is told. */
  private take(incoming: Roster, teller?: string): void {
    const other: GroupMember[] = []
    incoming.members = this.known(incoming.members, false, teller, other)
    const taken = new Set(incoming.members.map((m) => m.pub))
    const newer = new Map(other.map((m) => [m.pub, m.at]))
    const { members, removed } = this.deps.store.read()
    const here = new Set(members.map((m) => m.pub))
    const waits = removed.filter((t) => !here.has(t.pub) && (newer.get(t.pub) ?? 0) > t.at)
    incoming.removed = [...incoming.removed.filter((t) => !t.over || taken.has(t.pub)), ...waits.map(({ pub, at }) => ({ pub, at, again: newer.get(pub)! }))]
  }

  private machineKeys(): MachineKeys | null {
    try {
      return this.deps.peers.keys(linkedByPerson(this.deps.paired()))
    } catch (err) {
      if (!(err instanceof StateFileUnreadable)) throw err
      return null
    }
  }

  private applyAll(): void {
    this.apply({ upserted: this.deps.store.read().members, dropped: [] })
  }

  /** `tellers`: whose word each removal was (`remove`). `fromLog`: the device log named the upserted ones. */
  private apply(result: Pick<MergeResult, 'upserted' | 'dropped'> & { again?: string[] }, tellers: ReadonlyMap<string, string | undefined> = new Map(), fromLog = false): void {
    const selfMachine = this.deps.self().machineId
    const keptOut = this.keptOut()
    const keys = this.machineKeys()
    for (const m of result.upserted) {
      if (!keptOut || keptOut.has(m.pub)) continue
      try {
        if (m.kind === 'machine' && m.machineId && m.machineId !== selfMachine && keys?.pinned.get(m.machineId) !== m.pub) {
          // Another key for a computer known here: only the person's link changes that one. A machine the backend said was
          // deleted (remoteRelay.ts) stays in other members' rosters: it is trusted, as its identity is spent, and not
          // pinned, which made the relay dial it for good.
          if (!this.deps.peers.adopt(m.machineId, m.pub, m.label, m.at, fromLog)) continue
        }
        this.deps.trust({ pub: m.pub, machineId: m.machineId, kind: m.kind, label: m.label }, m.at)
      } catch (err) {
        this.deps.log?.(`[group] could not apply ${m.pub.slice(0, 8)}: ${errorKind(err)}`)
      }
    }
    const asked = result.dropped.length ? this.toldAgain() : new Set<string>()
    for (const m of result.dropped) {
      this.forget(m.pub)
      // Told of again since: whether it goes from the log too is the person's to say.
      if (asked.has(m.pub)) continue
      try { this.onDropped?.(m.pub, tellers.get(m.pub)) } catch { /* the removal here stands */ }
    }
    if (result.again?.length) try { this.onToldAgain?.() } catch { /* shown at the log's next read */ }
  }

  /** Keys never pinned or trusted here: blocked, or suspended by a fork. Null while the block list or the
   *  device log cannot be read: either may be what keeps a member out, so nobody new comes in meanwhile. */
  private keptOut(): ReadonlySet<string> | null {
    let reading = 'the block list'
    try {
      const blocked = this.deps.store.blocked()
      reading = 'the device log'
      const kept = new Set([...blocked, ...(this.deps.suspended?.() ?? [])])
      this.unreadable = null
      return kept
    } catch (err) {
      if (!(err instanceof StateFileUnreadable)) throw err
      this.cannotRead(reading)
      return null
    }
  }

  /** Says once that `reading` cannot be read, until it can: every round and every sync gets here, and the reader
   *  has named the file already. */
  private cannotRead(reading: string): void {
    if (this.unreadable === reading) return
    this.unreadable = reading
    this.deps.log?.(`[group] ${reading} cannot be read: nobody new is pinned or trusted`)
  }

  /** `back`: it is only held off for now, and is the person's still when it comes back. */
  private forget(pub: string, back = false): void {
    for (const p of this.deps.peers.list()) {
      if (p.pub !== pub) continue
      this.unpin(pub, () => (p.shared || back ? this.deps.peers.unlink(p.machineId) : this.deps.peers.letGo(p.machineId, { pub, letGo: false })))
    }
    if (!back) this.unpin(pub, () => this.deps.peers.takenOut(pub))
    try {
      this.deps.untrust(pub)
    } catch (err) {
      this.deps.log?.(`[group] could not remove ${pub.slice(0, 8)}: ${errorKind(err)}`)
    }
    this.deps.dropKey?.(pub)
  }

  /** `unpin`. A key that could not be kept as its former one is said: the pin is gone all the same. */
  private unpin(pub: string, unpin: () => void): void {
    try {
      unpin()
    } catch (err) {
      this.deps.log?.(`[group] could not keep which key ${pub.slice(0, 8)} was: ${errorKind(err)}`)
    }
  }

  /** What a peer is sent. A removal that waits for the person here goes with the newer entry told of its key, as the device
   *  log has it: a version from before `again` goes by that. It waits while the log is not known or there is no room. */
  private wire(roster: Roster): Roster {
    const waiting = roster.removed.filter((t) => t.again)
    if (!waiting.length) return wireRoster(roster, this.named())
    const listed = this.deps.listed?.() ?? null
    const entries = waiting.flatMap((t): GroupMember[] => { const m = listed?.get(t.pub); return m ? [{ ...m, at: t.again! }] : [] })
      .slice(0, Math.max(0, MAX_MEMBERS - roster.members.length))
    const sent = new Set(entries.map((m) => m.pub))
    const removed = roster.removed.filter((t) => !t.again || sent.has(t.pub) || (listed && !listed.has(t.pub)))
    return wireRoster({ ...roster, members: [...roster.members, ...entries], removed }, listed && new Set(listed.keys()))
  }

  /** The keys the device log names; null while that is not known. */
  private named(): ReadonlySet<string> | null {
    try {
      const named = this.deps.named?.()
      return named ? new Set(named) : null
    } catch (err) {
      if (!(err instanceof StateFileUnreadable)) throw err
      return null
    }
  }
}

/** `GroupSyncerDeps.request` over a background relay session (its own pool — it never takes the
 *  window's sink): select the machine, send one sealed frame, wait for its `_result`, detach. */
export function relayRequester(
  pool: { acquireIsolated: (machineId: string, autonomousEnv: string, selectFrame: Frame, sink: LocalClientSink, onClosed: (code: number, reason: string) => void) => Promise<RelaySession> },
  autonomousEnv: () => string,
): GroupSyncerDeps['request'] {
  return (machineId, frame, timeoutMs) => new Promise<Frame | null>((resolve) => {
    const requestId = (frame.payload as Record<string, unknown> | undefined)?.requestId
    let session: RelaySession | null = null
    let done = false
    const finish = (result: Frame | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      session?.detach()
      resolve(result)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    const sink: LocalClientSink = {
      sendFrame: (f) => {
        const p = (f.payload ?? {}) as Record<string, unknown>
        if (f.type === `${frame.type}_result` && p.requestId === requestId) finish(f)
        return true
      },
      sendBinary: () => true,
    }
    pool.acquireIsolated(machineId, autonomousEnv(), { type: 'machine_select', payload: { machineId } }, sink, () => finish(null))
      .then((s) => {
        session = s
        if (done) { s.detach(); return }
        return s.send(frame)
      })
      .catch(() => finish(null))
  })
}
