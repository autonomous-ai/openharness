export const HOUR_MS = 60 * 60_000

/** Counts of named kinds, written as one log line at most once an hour: a measure with no timer of its own, so an idle
 *  daemon does no work for it. */
export class HourlyCounts<K extends string> {
  private readonly counts = new Map<K, number>()
  private since: number

  constructor(
    private readonly prefix: string,
    private readonly kinds: readonly K[],
    private readonly now: () => number,
    private readonly log: (line: string) => void = console.log,
  ) {
    this.since = now()
  }

  /** One more of `kind`. The first count HOUR_MS or more after the last line (or the start) first writes the line for
   *  the counts so far, unless every one was 0, and starts again from 0. */
  count(kind: K, n = 1): void {
    const t = this.now()
    if (t - this.since >= HOUR_MS) {
      if (this.counts.size > 0) {
        const mins = Math.floor((t - this.since) / 60_000)
        const parts = this.kinds.map((k) => `${k}=${this.counts.get(k) ?? 0}`).join(' ')
        this.log(`${this.prefix} · mins=${mins} · ${parts}`)
        this.counts.clear()
      }
      this.since = t
    }
    this.counts.set(kind, (this.counts.get(kind) ?? 0) + n)
  }
}
