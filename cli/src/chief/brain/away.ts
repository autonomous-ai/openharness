/**
 * The second model server beside the first, one rule for the talk (door.ts) and for its small questions (reason.ts). Where the first has no word after [BESIDE_MS] the second
 * is asked too, and the answer that comes first counts. A first that said nothing twice in a row, or that fails, is left alone for a minute: the second answers by itself.
 *
 * For a minute or two on 2026-12-31 the small questions got no answer at all. Each was waited for to its end, answers that were true were taken out, as nobody could say whether they
 * were, and orders were not sent.
 */

/** Till then the person waited five seconds for it (2026-12-31). The first word of a talk's request was there within 0.8 s for 13 of 16, and within 1.05 for one more; a small question is
 *  answered in 0.4. */
export const BESIDE_MS = 1_000
/** So long the first is left alone. */
const REST_MS = 60_000
/** So often in a row without a word it is away. */
const SILENT = 2

export interface Away {
  /** It is left alone now. */
  is(): boolean
  /** It is asked something: the number of that. */
  asked(): number
  answered(): void
  /** It had no word in time for its [nth]. True: it is away from now on. */
  silent(nth: number): boolean
  /** It refused, or broke off. */
  failed(): void
}

/** [gone]: told each time it is left alone. */
export function openAway({ now = Date.now, gone = () => {} }: { now?: () => number; gone?: () => void } = {}): Away {
  let downAt = -Infinity, times = 0, last = 0, counted = 0
  const is = (): boolean => now() - downAt < REST_MS
  const rests = (): void => { const isNew = !is(); times = 0; counted = last; downAt = now(); if (isNew) gone() }
  return {
    is,
    asked: () => ++last,
    answered() { times = 0 },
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
