/**
 * A receiver's push of its delivery status changes to the machines that sent the messages (#5299, spec section 3), so
 * a sender need not ask every 15 s. Changes wait PUSH_BATCH_MS and go to each sender machine together, at most
 * PUSH_MAX a push, one push at a time to a machine. A push that fails is not tried again: the sender's own asks still
 * bring the statuses.
 */
import type { DeliveryStatus } from './model.js'

export const PUSH_BATCH_MS = 1_000
export const PUSH_MAX = 200
/** The most pushes a machine takes from one other machine within PUSH_LIMIT_MS: a receiver sends one a second, more
 *  only for over PUSH_MAX changes. Past it a push is not read, and the safety ask brings what it said. */
export const PUSH_LIMIT = 10
export const PUSH_LIMIT_MS = 10_000
/** A sender that answered `status_changed` with an unknown action (an older release) is not pushed to for this long;
 *  it keeps asking, as it always did. */
export const PUSH_REFUSED_MS = 60 * 60_000
export type PushResult = 'sent' | 'refused' | 'failed'

export class StatusPush {
  /** Per sender machine, the latest status of each (messageId, agentId): bounded by this machine's deliveries. */
  private waiting = new Map<string, Map<string, DeliveryStatus>>()
  private refusedAt = new Map<string, number>()
  /** The machines a push is under way to: what changes for one meanwhile waits for it, so a later status never lands
   *  before an earlier one, an older queued reason last (final review). Bounded as `waiting` is. */
  private sending = new Set<string>()
  private timer: NodeJS.Timeout | undefined
  /** Bumped by stop(), so a flush still sending sends none of its remaining pushes. */
  private generation = 0

  constructor(private deps: { send(machineId: string, statuses: DeliveryStatus[]): Promise<PushResult>; now(): number }) {}

  /** A status of a message `machineId` sent changed here: it goes in that machine's next push, the last per
   *  (messageId, agentId) kept. Nothing is kept for a machine refusing pushes. One timer, PUSH_BATCH_MS, armed by
   *  the first change after a flush; at the flush each machine gets its statuses in pushes of at most PUSH_MAX, one
   *  after another, once no push to it is under way. 'refused' stops pushes to that machine for PUSH_REFUSED_MS;
   *  'failed' is not retried. */
  changed(machineId: string, status: DeliveryStatus): void {
    if (this.refusing(machineId)) return
    let mine = this.waiting.get(machineId)
    if (!mine) this.waiting.set(machineId, mine = new Map())
    mine.set(`${status.messageId} ${status.agentId}`, status)
    this.arm()
  }

  /** Drops what waits and the timer: nothing is sent after. */
  stop(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.waiting.clear()
    this.generation++
  }

  private refusing(machineId: string): boolean {
    const at = this.refusedAt.get(machineId)
    if (at === undefined) return false
    if (this.deps.now() - at < PUSH_REFUSED_MS) return true
    this.refusedAt.delete(machineId)
    return false
  }

  private arm(): void {
    if (this.timer) return
    this.timer = setTimeout(() => this.flush(), PUSH_BATCH_MS)
    this.timer.unref?.()
  }

  private flush(): void {
    this.timer = undefined
    for (const [machineId, statuses] of this.waiting) {
      if (this.sending.has(machineId)) continue
      this.waiting.delete(machineId)
      this.sending.add(machineId)
      void this.push(machineId, [...statuses.values()], this.generation).then(() => {
        this.sending.delete(machineId)
        // What changed while it was under way goes in the next flush.
        if (this.waiting.has(machineId)) this.arm()
      })
    }
  }

  private async push(machineId: string, statuses: DeliveryStatus[], generation: number): Promise<void> {
    for (let i = 0; i < statuses.length; i += PUSH_MAX) {
      if (generation !== this.generation || this.refusing(machineId)) return
      // send answers 'failed' for its own errors; a throw is one failed push too, never an unhandled rejection.
      const result = await this.deps.send(machineId, statuses.slice(i, i + PUSH_MAX)).catch((): PushResult => 'failed')
      if (result === 'refused') this.refusedAt.set(machineId, this.deps.now())
    }
  }
}
