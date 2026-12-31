/**
 * Chief stops by itself after seven days with no Pro on this computer (chief.md, "When Chief runs and stops"), with no
 * restart of Harness: a weekend and a short trip pass without it losing the thread; longer, it would read for somebody
 * who no longer uses it. The next Pro starts it again, and its decisions and rules are still there.
 *
 * This computer's half: the week counts from when the last Pro here left, or greeted (`lastPro`, the time of the
 * chief-voice folder, which Harness also starts it by).
 */

/** How long Chief goes on with no Pro here. */
export const WEEK_MS = 7 * 24 * 3_600_000
/** A Mac's timers stand still while it sleeps: the wall clock is read again at least this often while it waits. */
const LOOK_MS = 3_600_000
/** A sending is under way at its time: looked at again after this. */
const BUSY_MS = 60_000

export interface ChiefWeekDeps {
  /** When a Pro was last here, 0 for never. */
  lastPro(): number
  hasPro(): boolean
  /** A sending to an agent is under way. */
  isBusy(): boolean
  /** Chief's process stops; the next Pro starts it. */
  rest(): void
  now?: () => number
}

export class ChiefWeek {
  private timer: NodeJS.Timeout | undefined
  private readonly now: () => number
  /** When a round dial last asked for him: it starts his process before he comes up there, and so before it is a Pro to the desk. */
  private askedAt = 0

  constructor(private readonly deps: ChiefWeekDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Harness started Chief from a Pro of the last week. */
  started(): void { this.wait() }
  /** A Pro is here: nothing is counted while it is. */
  came(): void { this.clear() }
  /** A round dial that can show Chief said hello. */
  asked(): void {
    this.askedAt = this.now()
    this.wait()
  }
  /** The last Pro here left. */
  left(): void { this.wait() }
  close(): void { this.clear() }

  private wait(): void {
    this.clear()
    if (this.deps.hasPro()) return
    const left = Math.max(this.deps.lastPro(), this.askedAt) + WEEK_MS - this.now()
    if (left > 0) return this.again(Math.min(left, LOOK_MS))
    if (this.deps.isBusy()) return this.again(BUSY_MS)
    this.deps.rest()
  }

  private again(ms: number): void {
    this.timer = setTimeout(() => this.wait(), ms)
    // It never keeps the devices process up by itself.
    this.timer.unref()
  }

  private clear(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }
}
