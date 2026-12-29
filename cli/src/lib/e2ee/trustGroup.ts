/**
 * The trust group: every machine and viewer app of one account that has linked, directly or through
 * another member, so each can reach every other without typing a remote password again.
 *
 * Any two devices that already share an E2EE session exchange their whole roster. So A links B, A links
 * C ⇒ A tells B about C and C about B, and B↔C work, with no confirmation step. A computer known here
 * keeps its key whatever a roster says (machineKeys.ts). The backend cannot add anyone, since rosters
 * only cross sealed E2EE sessions between the devices.
 *
 * Removal propagates as a tombstone that beats every entry for that key but the person's own word here, given after it:
 * a link, or "It's mine". A newer entry another device tells of is noted beside it (`again`), and the person is asked.
 *
 * Persistence mirrors machinePeers.ts: ${ADAPTER_DATA_DIR}/e2e/group.json, 0600, never cached — the
 * daemon and a short-lived `harness link …` process both read and write it. A file that cannot be read
 * is never written over: an empty roster or block list put in its place would drop or un-block members.
 */
import { createHash } from 'crypto'
import { existsSync, mkdirSync } from 'fs'
import { basename, join } from 'path'
import { env } from '../../config/env.js'
import { StateFileUnreadable, atomicWriteFile, atomicWriteJson, jsonArray, jsonObject, readState, requireState, type TrustFile } from '../secureState.js'
import { errorKind } from '../log.js'
import { keptAccountDirs } from './accountTrust.js'
import { b64d, b64e, fingerprint } from './core.js'
import type { PeerKind } from './store.js'
import { DEVLOG_MAX_ACTIVE } from './deviceLog.js'

export interface GroupMember {
  pub: string           // base64 Ed25519 identity — the key every member pins/trusts
  machineId?: string    // set for kind 'machine' (a machine can be dialed; a viewer cannot)
  kind: PeerKind
  label: string
  at: number            // when this entry was stamped (link time); the newest entry for a key wins
  /** When the person last linked it here, or said here that it is theirs; of one from before this was kept, its entry's
   *  time then (`takeAsFound`). Kept here only, never sent. */
  mine?: number
}

export interface GroupTombstone {
  pub: string
  at: number
  /** The member whose session told this one of the removal: the key that session proved. Kept here only, never sent
   *  and never taken from a message; empty when it was told and by whom is not known, absent for a removal made here. */
  teller?: string
  /** In a message: the member that sends it was itself told, by whom it does not say. In no digest. */
  told?: true
  /** The key was linked here when it was taken out. Kept here only, as `teller` is. */
  known?: true
  /** The newest entry told of the key, later than the removal: the device is new here until the person answers. Another
   *  device's word, so it lets nothing in. */
  again?: number
  /** Read from a message that has a newer entry of the key itself: its teller holds the removal to be over. Never kept. */
  over?: true
}

export interface Roster {
  members: GroupMember[]
  removed: GroupTombstone[]
  /** The latest removal of a key once linked here that has no more place among the tombstones: an entry no later than this
   *  may be of one taken out. Kept here only, in no digest. */
  floor?: number
}

/** Whose place in a full roster comes first. */
export interface Places {
  byPerson: ReadonlySet<string>
  /** By the device log; null while that is not known. */
  named: ReadonlySet<string> | null
}

export interface MergeResult {
  roster: Roster
  /** Members new to this roster, or whose entry changed (label/machineId). */
  upserted: GroupMember[]
  /** Members this merge dropped because a tombstone beat them. */
  dropped: GroupMember[]
  /** Keys in by their entry that found no place: a removal that entry is past is over, and not kept. */
  noPlace: string[]
  /** Removed keys a newer entry was told of for the first time since. */
  again: string[]
}

/** As many as the device log names. */
export const MAX_MEMBERS = DEVLOG_MAX_ACTIVE
export const MAX_TOMBSTONES = 256
const MACHINE_ID_RE = /^[a-f0-9]{32}$/
/** An entry stamped further in the future than this is refused — it would outlive every later removal. */
const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000

const DIR = join(env.ADAPTER_DATA_DIR, 'e2e')
const FILE = join(DIR, 'group.json')
/** Keys this machine's own user unpaired (`harness unpair`): kept out of the trust stores here however
 *  often the group names them. Local only — never sent, so unpairing stays the one-machine act it was;
 *  `harness group remove` is the group-wide one. A new link to the key lifts it. */
const BLOCKED_FILE = join(DIR, 'group-blocked.json')
/** There once the rosters an update found here were taken as they are (`takeAsFound`). An older version leaves it alone. */
const FOUND_FILE = join(DIR, 'group-found.json')

/** Both files, for whoever names the ones that cannot be read. */
export function trustGroupFiles(): TrustFile[] {
  return [{ file: FILE, parse: jsonObject }, { file: BLOCKED_FILE, parse: jsonArray }]
}

function isPub(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 64) return false
  try { return b64d(v).length === 32 } catch { return false }
}

function cleanLabel(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const label = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
  return label || null
}

function isStamp(v: unknown, now: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= now + MAX_CLOCK_SKEW_MS
}

/** One member as received from a peer or read from disk; null when anything about it is off. */
export function parseMember(raw: unknown, now = Date.now()): GroupMember | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (!isPub(r.pub) || !isStamp(r.at, now)) return null
  if (r.kind !== 'machine' && r.kind !== 'viewer') return null
  const machineId = typeof r.machineId === 'string' && MACHINE_ID_RE.test(r.machineId) ? r.machineId : undefined
  if (r.kind === 'machine' && !machineId) return null
  const label = cleanLabel(r.label) ?? (machineId ?? 'device')
  return { pub: r.pub, kind: r.kind, label, at: r.at, ...(r.kind === 'machine' ? { machineId } : {}) }
}

export function parseTombstone(raw: unknown, now = Date.now()): GroupTombstone | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (!isPub(r.pub) || !isStamp(r.at, now)) return null
  return {
    pub: r.pub, at: r.at, ...(r.told === undefined || r.told === false ? {} : { told: true as const }),
    ...(isStamp(r.again, now) && r.again > r.at ? { again: r.again } : {}),
  }
}

/** A roster as received from a peer: malformed entries are dropped, and the lists are capped. Of a removal also whether its
 *  teller has a newer entry of the key itself (`over`). */
export function parseRoster(raw: unknown, now = Date.now()): Roster {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const members = Array.isArray(r.members) ? r.members.slice(0, MAX_MEMBERS).map((m) => parseMember(m, now)).filter((m): m is GroupMember => !!m) : []
  const removed = Array.isArray(r.removed) ? r.removed.slice(0, MAX_TOMBSTONES).map((t) => parseTombstone(t, now)).filter((t): t is GroupTombstone => !!t) : []
  const entries = new Map(members.map((m) => [m.pub, m.at]))
  return { members, removed: removed.map((t) => (!t.again && (entries.get(t.pub) ?? 0) > t.at ? { ...t, over: true as const } : t)) }
}

function sameMember(a: GroupMember, b: GroupMember): boolean {
  return a.pub === b.pub && a.kind === b.kind && a.label === b.label && a.machineId === b.machineId && a.at === b.at
}

/**
 * Fold `incoming` into `local`. Pure. `selfPub` is this device's own identity: it is never taken in as
 * a member (a device does not trust itself through the group) and a tombstone for it is ignored — once
 * removed, the other members stop trusting it, which is what removal has to achieve. `teller` is the member
 * `incoming` came from, empty when it is not known, null for this machine's own; a removal in force here keeps the one it
 * has, but for the person's own word. `own`: the keys whose entry in `incoming` is that word. Past MAX_MEMBERS the person's
 * links come first, then the ones the device log names (`places`), then the rest: of each, the ones there before new ones
 * and the newest before the oldest.
 */
export function mergeRoster(
  local: Roster, incoming: Roster, selfPub: string, teller: string | null = null, places: () => Places = () => ({ byPerson: new Set(), named: new Set() }),
  own: ReadonlyMap<string, number> = new Map(),
): MergeResult {
  const tombs = new Map<string, number>()
  for (const t of [...local.removed, ...incoming.removed]) {
    if (t.pub === selfPub) continue
    tombs.set(t.pub, Math.max(tombs.get(t.pub) ?? 0, t.at))
  }
  const members = new Map<string, GroupMember>()
  for (const m of local.members) if (m.pub !== selfPub) members.set(m.pub, m)
  const before = new Map(members)

  for (const m of incoming.members) {
    if (m.pub === selfPub) continue
    const existing = members.get(m.pub)
    const mine = own.has(m.pub) ? Math.max(own.get(m.pub)!, existing?.mine ?? 0) : existing?.mine
    if (!existing || m.at > existing.at) members.set(m.pub, mine === undefined ? m : { ...m, mine })
    else if (mine !== existing.mine) members.set(m.pub, { ...existing, mine })
  }
  // Only the person's own word here beats a removal that is kept, here or by the one that tells it. Another newer entry of
  // such a key is noted.
  const kept = new Set([...local.removed.filter((t) => !before.has(t.pub)), ...incoming.removed.filter((t) => !t.over)].map((t) => t.pub))
  const again = new Map<string, number>()
  const tell = (pub: string, at: number): void => { if (at > (tombs.get(pub) ?? Infinity)) again.set(pub, Math.max(again.get(pub) ?? 0, at)) }
  for (const t of [...local.removed, ...incoming.removed]) if (t.again) tell(t.pub, t.again)
  const dropped: GroupMember[] = []
  for (const [pub, m] of [...members]) {
    const tomb = tombs.get(pub)
    if (tomb === undefined || (m.mine ?? 0) > tomb || (!kept.has(pub) && m.at > tomb)) continue
    members.delete(pub)
    if (before.has(pub)) dropped.push(before.get(pub)!)
    tell(pub, m.at)
  }
  const newest = (a: GroupMember, b: GroupMember): number => b.at - a.at
  let list = [...members.values()].sort(newest)
  if (list.length > MAX_MEMBERS) {
    const { byPerson, named } = places()
    const rank = (m: GroupMember): number => (byPerson.has(m.pub) ? 0 : named?.has(m.pub) ? 2 : 4) + (before.has(m.pub) ? 0 : 1)
    list = list.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_MEMBERS).sort(newest)
  }
  const placed = new Set(list.map((m) => m.pub))
  const noPlace = new Set([...members.keys()].filter((pub) => !placed.has(pub)))
  // A tombstone only matters while some entry it beats could still be around: the newest ones are kept. First those made
  // here, which nothing told pushes out, then those of a key the device log names, then of one that was linked here.
  // Past the bound, one stays as long as the log names its key: it names DEVLOG_MAX_ACTIVE at most. As many stay while it
  // is not known what it names.
  const held = new Map(local.removed.map((t) => [t.pub, t.teller]))
  const heard = tellersOf(incoming, teller)
  const known = new Set([...local.removed, ...incoming.removed].filter((t) => t.known).map((t) => t.pub))
  const removed = [...tombs].filter(([pub]) => !noPlace.has(pub)).map(([pub, at]): GroupTombstone => {
    // One a newer entry beat is over: what is told of the key from here on is not its word.
    if (members.has(pub)) return { pub, at, teller: '' }
    const from = heard.has(pub) && !(teller !== null && held.has(pub) && !before.has(pub)) ? heard.get(pub) : held.get(pub)
    return {
      pub, at, ...(from !== undefined ? { teller: b64e(b64d(from)) } : {}), ...(known.has(pub) || before.has(pub) ? { known: true as const } : {}),
      ...(again.has(pub) ? { again: again.get(pub)! } : {}),
    }
  }).sort((a, b) => b.at - a.at)
  let floor = local.floor ?? 0
  if (removed.length > MAX_TOMBSTONES) {
    const { named } = places()
    const rank = (t: GroupTombstone): number => t.teller === undefined ? 0 : (named?.has(t.pub) ? 1 : 3) + (t.known ? 0 : 1)
    for (const [i, t] of removed.sort((a, b) => rank(a) - rank(b)).splice(MAX_TOMBSTONES).entries()) {
      if (named ? named.has(t.pub) : i < DEVLOG_MAX_ACTIVE) removed.push(t)
      else if (t.known) floor = Math.max(floor, t.at)
    }
  }
  const upserted = list.filter((m) => { const prev = before.get(m.pub); return !prev || !sameMember(prev, m) })
  const noted = new Set(local.removed.filter((t) => t.again).map((t) => t.pub))
  return {
    roster: { members: list, removed, ...(floor ? { floor } : {}) }, upserted, dropped, noPlace: [...noPlace],
    again: removed.filter((t) => t.again && !noted.has(t.pub)).map((t) => t.pub),
  }
}

/** Whose word each removal in `incoming` is, sent by `teller` (null: this machine's own): empty for one it was told itself. */
export function tellersOf(incoming: Roster, teller: string | null): Map<string, string | undefined> {
  const told = new Set(incoming.removed.filter((t) => t.told).map((t) => t.pub))
  return new Map(incoming.removed.map((t) => [t.pub, teller === null ? undefined : told.has(t.pub) ? '' : teller]))
}

/** Order-independent digest, so two members can tell in one message whether they already agree. */
export function rosterDigest(roster: Roster): string {
  const members = [...roster.members].sort((a, b) => a.pub.localeCompare(b.pub)).map((m) => [m.pub, m.kind, m.machineId ?? '', m.label, m.at])
  const removed = [...roster.removed].sort((a, b) => a.pub.localeCompare(b.pub)).map((t) => [t.pub, t.at, ...(t.again ? [t.again] : [])])
  return createHash('sha256').update(JSON.stringify({ members, removed })).digest('base64')
}

/** What a peer is sent of a roster: of each removal whether this machine was told of it, never by whom. It reads the first
 *  MAX_TOMBSTONES alone, so those of the keys the device log names (`named`) go first. */
export function wireRoster(roster: Roster, named: ReadonlySet<string> | null = null): Roster {
  const later = (t: GroupTombstone): number => (named?.has(t.pub) ? 0 : 1)
  return {
    members: roster.members.map(({ mine: _m, ...m }) => m),
    removed: [...roster.removed].sort((a, b) => later(a) - later(b)).map(({ pub, at, teller, again }) => ({
      pub, at, ...(teller === undefined ? {} : { told: true as const }), ...(again ? { again } : {}),
    })),
  }
}

function parseGroup(text: string): Roster {
  const raw = jsonObject(text)
  // What is kept here stands though the clock was set back behind it since.
  const removed = (Array.isArray(raw.removed) ? raw.removed as Array<Partial<GroupTombstone> | null> : []).flatMap((t) => {
    const own = parseTombstone(t, Infinity)
    if (!own) return []
    const { teller, known } = t!
    return [{ pub: own.pub, at: own.at, ...(own.again ? { again: own.again } : {}), ...(teller === undefined ? {} : { teller: isPub(teller) ? teller : '' }), ...(known ? { known: true as const } : {}) }]
  })
  const mine = new Map((Array.isArray(raw.members) ? raw.members as Array<Partial<GroupMember> | null> : []).flatMap((m) => (isStamp(m?.mine, Infinity) ? [[m!.pub, m!.mine!] as const] : [])))
  const members = parseRoster(raw, Infinity).members.map((m) => (mine.has(m.pub) ? { ...m, mine: mine.get(m.pub)! } : m))
  return { members, removed, ...(typeof raw.floor === 'number' ? { floor: raw.floor } : {}) }
}
const parseBlocked = (text: string): Set<string> => new Set(jsonArray(text).filter(isPub))

/** The person's own words in it. */
const said = (roster: Roster): unknown[] => roster.members.filter((m) => m.mine).map((m) => [m.pub, m.mine])

const SAVE_AGAIN_MS = 60_000

export class TrustGroupStore {
  /** Set by each `read` that found group.json but could not read it: the empty roster it answered is not the
   *  roster, so a merge must not build on it and write it back. */
  private unreadable: StateFileUnreadable | null = null
  /** Blocked, while the list could not be written. */
  private readonly unsaved = new Set<string>()
  private saveAgainAt = 0
  private found = false
  private foundSaid = false

  /** The roster; empty when there is none, or when group.json cannot be read (the reader says so once). */
  read(): Roster {
    const read = readState(FILE, 'trust', parseGroup)
    this.unreadable = read.state === 'unreadable' ? new StateFileUnreadable(basename(FILE), read.failure, read.readFailed) : null
    return read.state === 'ok' ? read.value : { members: [], removed: [] }
  }

  write(roster: Roster): void {
    mkdirSync(DIR, { recursive: true, mode: 0o700 })
    atomicWriteJson(FILE, roster, 'trust')
  }

  /** The devices the first version to keep `mine` finds here, in every account's roster: known by their entry's time, as
   *  they were. Once: what is written over it later by an older version is not the person's word. Throws while group.json
   *  cannot be read; a kept account's that cannot be read or written is left. While group.json takes no write, the next merge
   *  tries again. */
  private takeAsFound(): void {
    if (this.found ||= existsSync(FOUND_FILE)) return
    const mark = (file: string): boolean => {
      const read = readState(file, 'trust', parseGroup)
      if (read.state === 'unreadable' && file === FILE) throw new StateFileUnreadable(basename(FILE), read.failure, read.readFailed)
      if (read.state !== 'ok' || read.value.members.every((m) => m.mine)) return true
      return this.saved(file, { ...read.value, members: read.value.members.map((m) => ({ ...m, mine: m.mine ?? m.at })) })
    }
    if (!mark(FILE)) return
    for (const dir of keptAccountDirs()) mark(join(dir, basename(FILE)))
    this.saved(FOUND_FILE, { at: Date.now() })
    this.found = true
  }

  private saved(file: string, value: object): boolean {
    try {
      mkdirSync(DIR, { recursive: true, mode: 0o700 })
      atomicWriteJson(file, value, 'trust')
      return true
    } catch (err) {
      if (!this.foundSaid) console.warn(`[group] the devices known before the update are not marked yet: ${errorKind(err)}`)
      this.foundSaid = true
      return false
    }
  }

  /** Merge and persist; returns what changed so the caller can pin/trust or unpin/untrust. Throws
   *  StateFileUnreadable while group.json cannot be read. A block list that cannot be read does not stop it: the roster
   *  holds no block, so a removal still lands, and GroupSyncer pins and trusts nobody new meanwhile. */
  merge(incoming: Roster, selfPub: string, teller: string | null = null, places?: () => Places, own?: ReadonlyMap<string, number>): MergeResult {
    this.takeAsFound()
    const local = this.read()
    if (this.unreadable) throw this.unreadable
    const result = mergeRoster(local, incoming, selfPub, teller, places, own)
    // Who told of a removal is in no digest, and changes here alone.
    const same = rosterDigest(local) === rosterDigest(result.roster) && JSON.stringify([local.removed, local.floor]) === JSON.stringify([result.roster.removed, result.roster.floor])
      && JSON.stringify(said(local)) === JSON.stringify(said(result.roster))
    if (result.upserted.length || result.dropped.length || !same) this.write(result.roster)
    return result
  }

  /** The stamp of a link the person makes now: past any removal of `pub`, also one stamped ahead of the clock here. One too
   *  far ahead for any entry to pass goes. */
  linkStamp(pub: string, now = Date.now()): number {
    const roster = this.read()
    const past = (roster.removed.find((t) => t.pub === pub)?.at ?? 0) + 1
    if (isStamp(past, now)) return Math.max(now, past)
    this.write({ ...roster, removed: roster.removed.filter((t) => t.pub !== pub) })
    return now
  }

  /** Remove a member everywhere: a tombstone newer than its current entry, and than any told of since it was removed. */
  remove(pub: string, selfPub: string, at = Date.now(), teller: string | null = null, places?: () => Places): MergeResult {
    const roster = this.read()
    const last = Math.max(roster.members.find((m) => m.pub === pub)?.at ?? 0, roster.removed.find((t) => t.pub === pub)?.again ?? 0)
    return this.merge({ members: [], removed: [{ pub, at: Math.max(at, last + 1), known: true }] }, selfPub, teller, places)
  }

  /** `pubs` leave this machine's roster, and no other's: no tombstone is written. */
  leave(pubs: ReadonlySet<string>): void {
    const roster = this.read()
    const members = roster.members.filter((m) => !pubs.has(m.pub))
    if (members.length < roster.members.length) this.write({ ...roster, members })
  }

  /** Throws StateFileUnreadable when the list cannot be read: an empty one would un-block every key on it. Holds what could
   *  not be saved too, and tries to save it, once a minute. */
  blocked(): Set<string> {
    const blocked = this.savedBlocks()
    const unsaved = [...this.unsaved].filter((pub) => !blocked.has(pub))
    for (const pub of unsaved) blocked.add(pub)
    if (unsaved.length && Date.now() >= this.saveAgainAt) try { this.writeBlocked(blocked) } catch { /* a minute later */ }
    return blocked
  }

  /** The last try to save what waits, as this account or this process is left: it is not the next one's. */
  settleBlocks(): void {
    this.saveAgainAt = 0
    try { this.blocked() } catch { /* its reader said so */ }
    this.unsaved.clear()
  }

  block(pub: string): void {
    this.unsaved.add(pub)
    const blocked = this.savedBlocks()
    if (blocked.has(pub)) this.unsaved.delete(pub)
    else this.writeBlocked(new Set([...blocked, ...this.unsaved]))
  }

  unblock(pub: string): void {
    this.unsaved.delete(pub)
    const blocked = this.blocked()
    if (blocked.delete(pub)) this.writeBlocked(blocked)
  }

  private savedBlocks(): Set<string> {
    return requireState(BLOCKED_FILE, parseBlocked) ?? new Set()
  }

  /** The members as they are shown. */
  list(): Array<Omit<GroupMember, 'mine'> & { fingerprint: string }> {
    return this.read().members.map(({ mine: _m, ...m }) => ({ ...m, fingerprint: fingerprint(b64d(m.pub)) }))
  }

  private writeBlocked(blocked: Set<string>): void {
    this.saveAgainAt = Date.now() + SAVE_AGAIN_MS
    mkdirSync(DIR, { recursive: true, mode: 0o700 })
    atomicWriteFile(BLOCKED_FILE, JSON.stringify([...blocked].slice(-MAX_MEMBERS)), 'trust')
    this.unsaved.clear()
  }
}
