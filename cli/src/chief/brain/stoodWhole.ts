/** An order of theirs that had stood whole at a pause, and strangers' words behind it in the same recording: which of it all is the order (talk.ts `standsAlone`). */
import { turnsRound } from './behindIt.js'
import { takesBack } from './change.js'
import { plain } from './heard.js'
import { limitsIt } from './second.js'
import { sentences } from './speech.js'

/** So many sentences behind it are looked at. */
const BEHIND = 3
const wordsIn = (text: string): string[] => text.trim().split(/\s+/)

/** What of [all] they had said as [stood] was, in the words that it was made out as at the end, and with it what right behind it limits it or takes it back ([whole]): whose that is
 *  nobody knows, and "but not before nine" was lost. [rest]: what stands behind that. Undefined where there is no more in [all] than that, or it does not begin with it. */
export function ownOf(all: string, stood: string): { own: string; whole: string; rest: string } | undefined {
  const words = wordsIn(all), its = wordsIn(stood), last = plain(its.at(-1)!), known = new Set(its.map(plain))
  const ends = (by: (word: string) => boolean, least: number): number | undefined => [0, 1, -1, 2, -2].map((more) => its.length + more)
    .find((n) => n > 0 && by(words[n - 1] ?? '') && words.slice(0, n).filter((word) => known.has(plain(word))).length >= least * 0.75)
  // A word more or less of it is made out by then, and the last one is what changes most: "twenty five." is "25." at the end, and the sentence ends there all the same.
  const end = ends((word) => plain(word) === last, its.length) ?? ends((word) => /[.!?…]$/u.test(word), its.length - 1)
  if (end === undefined || end >= words.length) return undefined
  const own = words.slice(0, end).join(' ').replace(/[,;:]$/u, ''), behind = sentences(words.slice(end).join(' '))
  // "In green. But not before nine.": what stands before a limit belongs to it too.
  const upTo = behind.slice(0, BEHIND).findLastIndex((one) => turnsRound(one) || takesBack(one) || limitsIt(one)) + 1
  return { own, whole: [own, ...behind.slice(0, upTo)].join(' '), rest: behind.slice(upTo).join(' ') }
}
