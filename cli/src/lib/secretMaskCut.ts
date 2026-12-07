/**
 * A text someone else cut (a host's preview, a title cut to 64) may end in part of a key that no shape matches any more,
 * so `maskSecrets` alone would show it. The run of characters at the cut is dropped, unless it ends in a `[secret]`
 * (then it was masked whole), and the rest is masked. A text that is one run cut mid-key comes back empty, or as the
 * cutter's `…`: the caller picks what to show instead. Put a text through it once: each pass drops another run.
 */
import { maskSecrets } from './secretMask.js'

const MASK = '[secret]'
const ELLIPSIS = '…'

/** [text] masked, with the run at each cut end ([cut.head], [cut.tail]) dropped unless it ends in a mask. */
export function maskCut(text: string, cut: { head?: boolean; tail?: boolean }): { text: string; count: number } {
  // The cutter's own `…` is not part of the run it cut, so it is kept aside and put back.
  const before = cut.head && text.startsWith(ELLIPSIS) ? ELLIPSIS : ''
  const after = cut.tail && text.endsWith(ELLIPSIS) ? ELLIPSIS : ''
  const { text: masked, count } = maskSecrets(text.slice(before.length, text.length - after.length))
  let rest = masked
  if (cut.head) rest = rest.replace(/^\S+\s*/, (run) => (run.trimEnd().startsWith(MASK) ? run : ''))
  if (cut.tail) rest = rest.replace(/\s*\S+$/, (run) => (run.trimStart().endsWith(MASK) ? run : ''))
  return { text: before + rest + after, count }
}
