/** What untrusted display text may not hold: control and format characters (an escape sequence, a bidi override, a
 *  zero-width space), which could redraw a terminal or pass one name for another, and line and paragraph separators
 *  (U+2028, U+2029), which break a line as a newline does. */
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

/** Untrusted display text without what it may not hold (`UNSHOWN`): the one cleaner of such text, so no reader of it
 *  keeps a character another drops (security review, 2026-12-11: line separators survived in headers). */
export const shownText = (value: string): string => value.replace(UNSHOWN, '')

/** A run of what a line shows no more of: a hidden mark (`UNSHOWN`) or white space that is not a plain space (a line
 *  break, a tab), with the white space around it. */
const UNSHOWN_RUN = / *(?:[^\S ]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}])[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*/gu

/** Untrusted text that is one line by design (a name, a folder, a status's words), as it is shown: a run of hidden marks
 *  and white space other than plain spaces (`UNSHOWN_RUN`) is one space where it held white space and nothing where it
 *  did not, then trimmed. Plain spaces of its own stay as they are: a command's "  (when)" keeps its two. */
export const shownOneLine = (value: string): string => value.replace(UNSHOWN_RUN, (run) => /\s/.test(run) ? ' ' : '').trim()

/** Untrusted text of several lines (an agent's answer) as it is shown: each line by `shownText`, a tab as a space, and
 *  each line break kept. */
export const shownLines = (value: string): string => value.split('\n').map((line) => shownText(line.replace(/\t/g, ' '))).join('\n')

/** What a creation waits for or why it failed, in its daemon's words, as `harness new`, `ps` and `wait` say them: one
 *  line (`shownOneLine`), 500 at most. '' for anything but a string. */
export const statusWords = (value: unknown): string => typeof value === 'string' ? cutText(shownOneLine(value), 500).trim() : ''

/** [value]'s first [max] UTF-16 units, without half an emoji: a cut inside a surrogate pair would leave a lone
 *  surrogate, which shows as a replacement character. The bound stays in UTF-16 units, as the bounds the cut text meets
 *  count (a message's names on the receiving computer, messages/model.ts `text`; a first prompt in the core,
 *  `MAX_FIRST_PROMPT_CHARS`). */
export const cutText = (value: string, max: number): string => {
  const cut = value.slice(0, Math.max(0, max))
  return cut.length < value.length ? cut.replace(/[\uD800-\uDBFF]$/, '') : cut
}

/** Untrusted display text: cleaned (`shownText`), then its size bound (`cutText`). */
export function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? cutText(shownText(value), max) : ''
}
