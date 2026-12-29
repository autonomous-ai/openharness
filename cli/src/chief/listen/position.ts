/** Where Chief is in a conversation: what of it is kept already. A history has no ids or times a reader could count by
 *  (`session_get`), only pages that begin at a turn, each with a cursor that names where. */
import type { Said } from './history.js'
import type { KeptLine } from './kept.js'

/** The last turn as it was read: where it starts, and how many of its messages are kept, updates not counted. */
export interface Mark { session: string; cursor: string; taken: number }

/** How many messages on end must be the same for a place to be known by its words. */
export const CONTEXT = 8
/** Fewer are enough where the page or the file begins, but not one or two: "continue" is said again and again. */
const LEAST = 3
/** An engine may have written on the last words that were read: so many are let go before a place is given up. */
const LET_GO = 4

/** Without the updates, which older files have none of (history.ts). */
export const signs = <T extends { update?: true }>(all: readonly T[]): T[] => all.filter(({ update }) => !update)
/** The index in [said] right after the first [count] of its signs. */
export const afterSigns = (said: readonly Said[], count: number): number => (count ? said.indexOf(signs(said)[count - 1]!) + 1 : 0)

const isSame = (kept: KeptLine | undefined, said: Said | undefined): boolean => !!kept && !!said && kept.from === said.from && kept.text === said.text

/** Whether [said], the messages from where [mark] starts, still hold what was taken of them. */
export function holds(mark: Mark, said: readonly Said[], kept: readonly KeptLine[]): boolean {
  const its = signs(said)
  return mark.taken <= its.length && (mark.taken === 0 || isSame(signs(kept).at(-1), its[mark.taken - 1]))
}

/**
 * The index of the first of [said] that comes after [kept], by the words alone: after a crash, or when an engine wrote
 * its history anew. Null when they do not meet. [isWhole]: nothing comes before [said] in its conversation.
 */
export function newAfter(kept: readonly KeptLine[], said: readonly Said[], isWhole: boolean): number | null {
  const known = signs(kept), its = signs(said)
  for (let letGo = 0; letGo <= LET_GO && letGo < known.length; letGo++) {
    const end = known.length - 1 - letGo
    for (let at = its.length - 1; at >= 0; at--) {
      let same = 0
      while (same < CONTEXT && end - same >= 0 && at - same >= 0 && isSame(known[end - same], its[at - same])) same++
      if (same === CONTEXT || same >= LEAST && (end - same < 0 || at - same < 0) || same > 0 && letGo === 0 && isWhole && at - same < 0) return afterSigns(said, at + 1)
    }
  }
  return null
}
