/**
 * The key each computer is known by here, and when another one may take its place with no link by the person: once the
 * account's signed log let the last one go. A computer set up again comes back with a new key.
 */
import { DEVLOG_MAX_ACTIVE, type DevLogEntry, type DevLogMember } from './deviceLog.js'

/** The key a computer had here when its pin went. `letGo`: the log took it out by a device known here, by the computer
 *  itself or by this one, so the next key the log names for it is taken as any new computer's. `byPerson`: the person had
 *  linked it, `linkedAt` when. */
export interface FormerKey { pub: string; letGo: boolean; byPerson?: true; linkedAt?: number }

/** From this many former keys on, one let go is forgotten for another. One held to never is, so no unknown computer comes
 *  in by another's word while there are that many: it may be one that was known. */
export const FORMER_MAX = 256

export class MachineKeys {
  /** `byPerson`: the keys the person linked, phones' too, which no other device brought. */
  constructor(
    readonly pinned: ReadonlyMap<string, string>, readonly former: ReadonlyMap<string, FormerKey>,
    readonly byPerson: ReadonlySet<string> = new Set(),
  ) {}

  keyOf(machineId: string): string | undefined {
    return this.pinned.get(machineId) ?? this.former.get(machineId)?.pub
  }

  /** Whether `pub` is, or was, another computer's key here than `machineId`'s (none: a phone's or an app's). */
  isOthers(pub: string, machineId?: string): boolean {
    const ids = [...this.pinned].filter(([, key]) => key === pub).map(([id]) => id)
    for (const [id, was] of this.former) if (was.pub === pub) ids.push(id)
    return ids.length > 0 && !ids.includes(machineId ?? '')
  }

  /** Whether `pub` may be `machineId`'s key with no link by the person: it is the key it has, the computer is new here, or
   *  the log names it (`fromLog`) after it let the last one go. */
  takes(machineId: string, pub: string, fromLog = false): boolean {
    const held = this.pinned.get(machineId)
    if (held !== undefined) return held === pub
    const was = this.former.get(machineId)
    if (!was) return !this.formerFull(fromLog)
    return was.letGo ? fromLog : was.pub === pub
  }

  /** Whether a computer not among the former keys may be one that was forgotten. The log may name one let go. */
  private formerFull(fromLog: boolean): boolean {
    if (this.former.size < FORMER_MAX) return false
    return !fromLog || [...this.former.values()].filter((f) => !f.letGo).length >= FORMER_MAX
  }

  /** Whether the person's link with `machineId` finds room: on the account's signed list (`active`) unless that names it or
   *  it is linked here, and in the trust group, which holds as many: only others the person linked keep their place there. */
  roomFor(machineId: string, active: readonly DevLogMember[]): boolean {
    const held = this.pinned.get(machineId)
    if (held === undefined && active.length >= DEVLOG_MAX_ACTIVE && !active.some((m) => m.machineId === machineId)) return false
    return this.byPerson.size - (held !== undefined && this.byPerson.has(held) ? 1 : 0) < DEVLOG_MAX_ACTIVE
  }

  /** Every computer's key once `entries` are read, one after another: a removal takes the key out, and lets it go when
   *  `letsGo` says so; an `add` is the next key of one let go. */
  walk(entries: readonly DevLogEntry[], letsGo: (e: DevLogEntry) => boolean): MachineKeys {
    const pinned = new Map(this.pinned)
    const former = new Map(this.former)
    const now = new MachineKeys(pinned, former)
    for (const e of [...entries].sort((a, b) => a.seq - b.seq)) {
      if (e.kind !== 'machine') continue
      if (e.op === 'add') {
        if (now.takes(e.machineId, e.pub, true)) pinned.set(e.machineId, e.pub)
      } else if (now.keyOf(e.machineId) === e.pub) {
        pinned.delete(e.machineId)
        former.set(e.machineId, { pub: e.pub, letGo: letsGo(e) })
      }
    }
    return now
  }

  /** The keys that went on the way to `next`, by computer. One with a new key there is let go: that key is pinned as it
   *  is trusted. */
  gone(next: MachineKeys): Map<string, FormerKey> {
    const out = new Map<string, FormerKey>()
    for (const machineId of new Set([...next.pinned.keys(), ...next.former.keys()])) {
      const had = this.keyOf(machineId)
      const was = next.former.get(machineId)
      if (next.pinned.has(machineId)) {
        if (had !== undefined && had !== next.pinned.get(machineId)) out.set(machineId, { pub: had, letGo: true })
      } else if (was && (this.pinned.has(machineId) || this.former.get(machineId)?.pub !== was.pub || this.former.get(machineId)?.letGo !== was.letGo)) {
        out.set(machineId, was)
      }
    }
    return out
  }
}
