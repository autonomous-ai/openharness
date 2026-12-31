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
