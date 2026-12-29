/**
 * When this machine asks another what became of its messages waiting there (#5299, spec section 3). A receiver of
 * this release pushes each change (`status_changed`) and says so in its answers (`pushes`), so it is asked only at
 * wake and then every REMOTE_SAFETY_MS, for a push that was lost, and at the next look after a push this machine did
 * not read or an answer a push overtook (`askSoon`). An older receiver is asked every REMOTE_STATUS_MS, as before, but
 * about a message LIMITS.expiry old only every REMOTE_SAFETY_MS: it never ends one, and its 15 s ask would go on for
 * good. In memory only: after a restart, the wake ask learns again which machines push, and a machine
 * is older only once it answered without `pushes`: one merely away as this machine started is not.
 */
import { LIMITS } from './model.js'

/** How often a message waiting on a machine that does not push is asked about. */
export const REMOTE_STATUS_MS = 15_000
/** How often a machine that pushes is asked anyway, and an older one about a message LIMITS.expiry old. */
export const REMOTE_SAFETY_MS = 15 * 60_000
export type AskKind = 'wake' | 'safety' | 'older'

/** One machine's word and clocks: `answered` once it answered or pushed, `pushes` as it last said; `heard`, the pushes
 *  heard from it (`pushesHeard`); `askedAt` for its asks, `oldAskedAt` for those about messages LIMITS.expiry old;
 *  `soon`, asked at the next look whatever the clocks say (`askSoon`). */
type Clocks = { answered: boolean; pushes: boolean; heard: number; askedAt: number; oldAskedAt: number; soon: boolean }

export class StatusAsks {
  /** Bounded by the directory's machines (`keepOnly`). */
  private machines = new Map<string, Clocks>()

  constructor(private now: () => number) {}

  /** A deliver or status answer from machineId: it pushes as its answer says, and its ask clocks start from now. An
   *  answer to an ask made within REMOTE_STATUS_MS keeps that ask's time: restarted at its answer, some ms later, the
   *  next look 15 s on would find it not due, and the 15 s ask would come every 30 s. The clock of the asks about old
   *  messages is not restarted: a hand-over every few minutes to that machine would keep them from ever being asked. */
  answered(machineId: string, pushes: boolean): void {
    const clocks = this.clocks(machineId)
    clocks.answered = true
    clocks.pushes = pushes
    if (!(this.now() - clocks.askedAt < REMOTE_STATUS_MS)) clocks.askedAt = this.now()
  }

  /** A push from machineId: it pushes, whatever it answered before. Its clocks go on: a push is no answer to an ask. */
  pushed(machineId: string): void {
    const clocks = this.clocks(machineId)
    clocks.answered = clocks.pushes = true
    clocks.heard++
  }

  /** The pushes heard from machineId so far: an ask or a hand-over notes it as it goes, and its answer tells by it
   *  whether a push came meanwhile, which may be newer than that answer (the service's `applyRemote`). */
  pushesHeard(machineId: string): number {
    return this.machines.get(machineId)?.heard ?? 0
  }

  /** machineId is asked about everything waiting there at the next look, within REMOTE_STATUS_MS: a push of its was not
   *  read (the service's PUSH_LIMIT), or an answer of its a push overtook was not taken whole, and what either said is
   *  then known 15 s later at most, not at the safety ask 15 minutes on. One that pushes past the limit for good is
   *  asked every 15 s, as before the push: no more. Only an ask made after this clears it: an answer to one already out
   *  may not know what that push said. */
  askSoon(machineId: string): void {
    this.clocks(machineId).soon = true
  }

  /** Whether machineId runs a release from before the push: it answered, and its last answer lacked `pushes`. A machine
   *  not heard from since this one started is not known to be (2026-12-14 final review). */
  older(machineId: string): boolean {
    const clocks = this.machines.get(machineId)
    return clocks?.answered === true && !clocks.pushes
  }

  /** Which of the ids waiting on machineId to ask about now. Wake: all, 'wake'. A pushing machine: all, every
   *  REMOTE_SAFETY_MS, 'safety', and at once after `askSoon`. Any other: those under LIMITS.expiry old every
   *  REMOTE_STATUS_MS, and the older ones every REMOTE_SAFETY_MS, 'older'. Null: none due. A machine never asked is
   *  due at once. The clocks of what it returns start now: one that does not answer is asked again only when due
   *  again. */
  due(machineId: string, waiting: ReadonlyArray<{ id: string; at: number }>, wake: boolean): { kind: AskKind; ids: string[] } | null {
    if (!waiting.length) return null
    const clocks = this.clocks(machineId)
    const now = this.now()
    if (wake || clocks.soon || (clocks.pushes && now - clocks.askedAt >= REMOTE_SAFETY_MS)) {
      clocks.askedAt = clocks.oldAskedAt = now
      clocks.soon = false
      return { kind: wake ? 'wake' : 'safety', ids: waiting.map((w) => w.id) }
    }
    if (clocks.pushes) return null
    const youngDue = now - clocks.askedAt >= REMOTE_STATUS_MS
    const oldDue = now - clocks.oldAskedAt >= REMOTE_SAFETY_MS
    let young = false, old = false
    const ids = waiting.filter((w) => {
      const isOld = now - w.at >= LIMITS.expiry
      if (isOld ? !oldDue : !youngDue) return false
      if (isOld) old = true
      else young = true
      return true
    }).map((w) => w.id)
    if (!ids.length) return null
    // Only the clock of what is asked starts again: with no old message asked, one turning 7 days old is asked about
    // at the next look rather than up to 15 minutes later.
    if (young) clocks.askedAt = now
    if (old) clocks.oldAskedAt = now
    return { kind: 'older', ids }
  }

  /** Forgets every machine not in machineIds (the directory's). */
  keepOnly(machineIds: ReadonlySet<string>): void {
    for (const machineId of this.machines.keys()) if (!machineIds.has(machineId)) this.machines.delete(machineId)
  }

  private clocks(machineId: string): Clocks {
    let clocks = this.machines.get(machineId)
    if (!clocks) this.machines.set(machineId, clocks = { answered: false, pushes: false, heard: 0, askedAt: -Infinity, oldAskedAt: -Infinity, soon: false })
    return clocks
  }
}
