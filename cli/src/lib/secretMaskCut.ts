/**
 * A text someone else cut (a host's preview, a title cut to 64) may end in part of a key that no shape matches any more,
 * so `maskSecrets` alone would show it. The run of characters at the cut is dropped, unless it is a `[secret]` with only
 * punctuation beside it (then it was masked whole), and the rest is masked. A text that is one run cut mid-key comes back
 * empty, or as the cutter's `…`: the caller picks what to show instead. Put a text through it once: each pass drops
 * another run. A text cut after masking goes through `cutMasked`, so it never ends in part of a `[secret]`.
 */
import { maskSecrets } from './secretMask.js'

export const MASK = '[secret]'
const ELLIPSIS = '…'

// A run at a cut that is a mask with punctuation beside it (`[secret].`, `key="[secret]"`, `"[secret]",`) was masked
// whole: the cut fell after it.
const TAIL_MASKED = /\[secret\][.,;:!?()[\]{}"'`]*$/
const HEAD_MASKED = /^[.,;:!?()[\]{}"'`]*\[secret\]/
// A private key's END line, as secretMask.ts's shape ends it. A head cut that fell inside the key leaves its body before
// this line with no BEGIN, which no shape matches.
const PRIVATE_KEY_END = /-----END[A-Z ]*PRIVATE KEY(?: BLOCK)?-----\s*/

/** [text] masked, with the run at each cut end ([cut.head], [cut.tail]) dropped unless a mask stands whole at it. */
export function maskCut(text: string, cut: { head?: boolean; tail?: boolean }): { text: string; count: number } {
  // The cutter's own `…` is not part of the run it cut, so it is kept aside and put back.
  const before = cut.head && text.startsWith(ELLIPSIS) ? ELLIPSIS : ''
  const after = cut.tail && text.endsWith(ELLIPSIS) ? ELLIPSIS : ''
  let body = text.slice(before.length, text.length - after.length)
  let head = cut.head
  const end = head ? PRIVATE_KEY_END.exec(body) : null
  if (end && !body.slice(0, end.index).includes('-----BEGIN')) {
    // The part of a private key goes through its END line; what follows starts whole.
    body = body.slice(end.index + end[0].length)
    head = false
  }
  const { text: masked, count } = maskSecrets(body)
  let rest = masked
  if (head) rest = rest.replace(/^\S+\s*/, (run) => (HEAD_MASKED.test(run) ? run : ''))
  if (cut.tail) rest = rest.replace(/\s*\S+$/, (run) => (TAIL_MASKED.test(run) ? run : ''))
  return { text: before + rest + after, count }
}

/** [masked] cut to [max] code points, [ellipsis] the last of them when cut: by code point, as a cut through an emoji's
 *  surrogate pair leaves a broken character, and before a `[secret]` the cut would keep part of, which reads as text. */
export function cutMasked(masked: string, max: number, ellipsis = ''): string {
  const chars = Array.from(masked)
  if (chars.length <= max) return masked
  const kept = chars.slice(0, max - Array.from(ellipsis).length).join('')
  // The kept part is a prefix of the masked text, so an index in one is the same in the other.
  const open = kept.lastIndexOf('[')
  const partial = open >= 0 && open + MASK.length > kept.length && masked.startsWith(MASK, open)
  return `${partial ? kept.slice(0, open).trimEnd() : kept}${ellipsis}`
}
