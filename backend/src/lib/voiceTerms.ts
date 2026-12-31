/**
 * The words a live stream is likely to hold: the names of the person's agents, what waits for them. Their computer names
 * them, the likeliest first, and Deepgram hears them right for it (developers.deepgram.com/docs/keyterm). They are the
 * person's own: no log holds one, only how many. They reach Deepgram as strings in a JSON frame, never in an address. One
 * that nobody says is left out, and a list that is too long is not taken: none is worth losing what was said.
 */

export const VOICE_TERMS_MAX = 100
/** An upload's list: JSON in base64url, as a name has letters no header takes. An older backend reads no such header. */
export const VOICE_TERMS_HEADER = 'x-harness-voice-terms'
/** Deepgram's own most in all of them, past which it refuses the whole list. */
const TOKENS_MAX = 500
const TERM_CHARS_MAX = 60

/** Letters and digits of any script, and the marks a name has: no path, address, key or list. */
const TERM = /^[\p{L}\p{M}\p{N} '’.&+-]+$/u

/** What Deepgram makes of [term] at most, as far as that can be told from here: about three bytes a token. */
const tokensOf = (term: string): number => term.split(' ').reduce((n, word) => n + Math.ceil(Buffer.byteLength(word) / 3), 0)

/** Undefined: no list, or one that is too long. */
export function checkedTerms(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const terms = new Map<string, string>()
  let tokens = 0
  for (const one of value) {
    if (typeof one !== 'string') continue
    const term = one.normalize('NFC').replace(/\s+/g, ' ').trim()
    if (term.length < 2 || term.length > TERM_CHARS_MAX || !TERM.test(term) || !/\p{L}/u.test(term)) continue
    if (terms.has(term.toLowerCase())) continue
    tokens += tokensOf(term)
    if (terms.size === VOICE_TERMS_MAX || tokens > TOKENS_MAX) return undefined
    terms.set(term.toLowerCase(), term)
  }
  return [...terms.values()]
}

/** An upload's words. None where the header is no list, or one that is too long: it is heard all the same. */
export function termsFromHeader(value: unknown): string[] {
  if (typeof value !== 'string') return []
  try { return checkedTerms(JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))) ?? [] } catch { return [] }
}
