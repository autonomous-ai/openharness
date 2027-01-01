import { setTimeout as really } from 'node:timers/promises'
import { vi } from 'vitest'

/**
 * Lets [ms] pass on faked timers, a second at a time, with what crosses real sockets between. Leapt over in one go, a server
 * that is well never gets to answer, and its link is rightly given up (lib/linkWatch.ts).
 */
export async function passes(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 1_000) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 1_000))
    await really(1)
  }
}
