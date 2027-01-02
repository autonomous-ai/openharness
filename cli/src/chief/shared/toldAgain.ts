/** One recording is told twice: the words that were sure as it ended, and a moment later all that it was made out as. */

const plain = (text: string): string => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()

/** The same words: how a transcriber writes them may change as it hears the rest. */
export const isSame = (a: string, b: string): boolean => plain(a) === plain(b)

/** What [text] has behind [known], however often it begins with that: a "Yes." was made out as "Yes. Yes." (2026-12-31). '' where that is
 *  all of it, undefined where it does not begin with it. */
export function moreIn(text: string, known: string): string | undefined {
  if (isSame(text, known)) return ''
  const words = text.trim().split(/\s+/)
  for (let n = 1; n < words.length; n++) if (isSame(words.slice(0, n).join(' '), known)) {
    const rest = words.slice(n).join(' ')
    return moreIn(rest, known) ?? rest
  }
  return undefined
}

/** How many words of [last] are others than in [known], and whether the last one alone is: numbers for a log, and no word of it. */
export function othersIn(last: string, known: string): { words: number; others: number; isLastAlone: boolean } {
  const [now, was] = [last, known].map((text) => plain(text).split(' ').filter(Boolean)) as [string[], string[]]
  let from = 0, behind = 0
  while (from < Math.min(now.length, was.length) && now[from] === was[from]) from++
  while (behind < Math.min(now.length, was.length) - from && now.at(-1 - behind) === was.at(-1 - behind)) behind++
  const others = Math.max(now.length, was.length) - from - behind
  return { words: now.length, others, isLastAlone: others === 1 && now.length === was.length && from === now.length - 1 }
}
