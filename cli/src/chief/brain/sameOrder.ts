/**
 * Whether an order is one that went a moment before, in the same turn, in other words. "Yes, and show the distance next to each pin." went whole as their answer,
 * and once more as "Show the distance next to each pin.": the agent read one wish twice, and the second may be done over the first (2026-12-31).
 *
 * In doubt it is another one, and goes: an order twice is less bad than one that they gave, heard "sent" to, and nobody got.
 */
import { content, isSameWay, plain } from './heard.js'
import { A_NUMBER } from './withChange.js'

/** What tells one order from another: its words that mean something, and each number, so that "page one" is not "page two". */
const tellingIn = (text: string): string[] => plain(text).split(' ').flatMap((word) => (A_NUMBER.test(word) ? word : content(word)))
const without = (words: string[], these: string[]): string[] => { const left = [...these]; return words.filter((word) => { const at = left.indexOf(word); if (at >= 0) left.splice(at, 1); return at < 0 }) }

/** [message], made of [words] of theirs, is what went as [went]. [heard]: all that they say now. [names]: whom it is for. */
export function isSameOrder(message: string, { went, words, heard, names }: { went: string; words: string; heard: string; names: string[] }): boolean {
  const its = tellingIn(message), had = tellingIn(went), theirs = tellingIn(words), all = tellingIn(heard), who = new Set(names.flatMap(tellingIn))
  if (!its.length || !isSameWay(message, went)) return false
  // Its words come once more in what they said: "run the tests, fix the list, and run the tests again".
  const rest = without(all, had)
  if (its.every((word) => rest.includes(word))) return false
  const isOfIt = theirs.some((word) => !who.has(word)) && theirs.every((word) => had.includes(word) || who.has(word))
  // Where they were all of what went, a word of the question that the model put with them is nothing new. "Yes, both." tells of nothing by itself.
  return its.every((word) => had.includes(word) || who.has(word) || (isOfIt && !all.includes(word)))
}
