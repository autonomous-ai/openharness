/**
 * The second model server beside the first, one rule for the talk (door.ts) and for its small questions (reason.ts). Where the first has no word
 * after a second or a little more the second counts too, and the answer that comes first is given on: of a small question it is asked only then, of the talk from the beginning, as it
 * has to have read all of it by then. A first that said nothing twice in a row, or that fails, is away for a minute: of the talk the second answers by itself then, and a small
 * question goes to both at once, till the first answers one. Alone, the second had ordinary orders asked back for that minute (2026-12-31).
 *
 * For a minute or two on 2026-12-31 the small questions got no answer at all. Each was waited for to its end, answers that were true were taken out, as nobody could say whether they
 * were, and orders were not sent.
 */

/** A small question is answered in 0.4 s. Till then the person waited five seconds for it (2026-12-31). The talk's own is in door.ts. */
export const BESIDE_MS = 1_000
/** So long one that is away is waited for, where the second is not sure: nine in ten of its words are there in 0.42 s when it is well (2027-01-01). */
export const BACK_MS = 500
/** So long the first is away. */
const REST_MS = 60_000
/** So often in a row without a word it is away. */
const SILENT = 2

export interface Away {
  /** It is away now. */
  is(): boolean
  /** It is asked something: the number of that. */
  asked(): number
  answered(): void
  /** It answered though it was away: it is so no more. */
  back(): void
  /** It had no word in time for its [nth]. True: it is away from now on. */
  silent(nth: number): boolean
  /** It refused, or broke off. [why]: for a log. */
  failed(why?: string): void
}

/** [gone]: told each time it is away, and why. */
export function openAway({ now = Date.now, gone = () => {} }: { now?: () => number; gone?: (why: string) => void } = {}): Away {
  let downAt = -Infinity, times = 0, last = 0, counted = 0
  const is = (): boolean => now() - downAt < REST_MS
  const rests = (why = 'no word in time'): void => { const isNew = !is(); times = 0; counted = last; downAt = now(); if (isNew) gone(why) }
  return {
    is,
    asked: () => ++last,
    answered() { times = 0 },
    back() { times = 0; downAt = -Infinity },
    silent(nth) {
      // Many are asked in one moment, and a hiccup is one: of those asked before it was counted none counts again.
      if (nth <= counted) return false
      counted = last
      if (++times < SILENT) return false
      rests()
      return true
    },
    failed: rests,
  }
}
