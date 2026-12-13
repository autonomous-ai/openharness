// The same rule as the hook's own observedTitle. Two copies on purpose: the hook is one file that ships alone, and
// this process must not load the core's code. The hook's test holds the copies together for titles with no key.
// Only this copy masks keys: the hook ships alone and gets no second masker, so the devices mask what it sends.
import { maskSecrets } from '../../lib/secretMask.js'
import { cutMasked } from '../../lib/secretMaskCut.js'

export const MAX_TITLE = 64

/** The title to show, or undefined for none. */
export function observedTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  // Masked before the cut: a key cut first would leave a part no shape matches any more.
  let title = maskSecrets(value.replace(/\s+/g, ' ').trim()).text
  if (title.length > MAX_TITLE) {
    // The hook's cut, at 64 UTF-16 units: a cut between the two halves of a surrogate pair would leave half a character.
    const kept = title.slice(0, MAX_TITLE).replace(/[\ud800-\udbff]$/, '')
    // The same many characters, never ending in part of a mask.
    title = cutMasked(title, Array.from(kept).length).trim()
  }
  // eslint-disable-next-line no-control-regex -- control characters are what this rejects
  if (title === '' || /[\u0000-\u001f\u007f]/.test(title)) return undefined
  return title
}
