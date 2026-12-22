/** What untrusted display text may not hold: control and format characters (an escape sequence, a bidi override, a
 *  zero-width space), which could redraw a terminal or pass one name for another, and line and paragraph separators
 *  (U+2028, U+2029), which break a line as a newline does. */
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

/** Untrusted display text without what it may not hold (`UNSHOWN`): the one cleaner of such text, so no reader of it
 *  keeps a character another drops (security review, 2026-12-11: line separators survived in headers). */
export const shownText = (value: string): string => value.replace(UNSHOWN, '')

/** Untrusted text that is one line by design (a name, a folder, a status's words), as it is shown: each run of white
 *  space, a newline too, one space, then `shownText`. */
export const shownLine = (value: string): string => shownText(value.replace(/\s+/g, ' '))

/** [value]'s first [max] UTF-16 units, without half an emoji: a cut inside a surrogate pair would leave a lone
 *  surrogate, which shows as a replacement character. The bound stays in UTF-16 units, as the bounds the cut text meets
 *  count (a message's names on the receiving computer, messages/model.ts `text`; a first prompt in the core,
 *  `MAX_FIRST_PROMPT_CHARS`). */
export const cutText = (value: string, max: number): string => value.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')

/** Untrusted display text: cleaned (`shownText`), then its size bound (`cutText`). */
export function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? cutText(shownText(value), max) : ''
}
