/**
 * The words a recording is likely to hold: the names of the person's agents, what waits for them. Their computer sends
 * them, the likeliest first, and Deepgram hears them right for it (keyterm prompting, deepgramListen.ts). They are the
 * person's own: no log holds one, only how many. One that nobody says is left out and never refused, as none is worth
 * losing what was said.
 */

/** Deepgram's own most: 100 terms, and 500 tokens in all of them, past which it refuses the whole list. */
export const VOICE_TERMS_MAX = 100
const TOKENS_MAX = 500
const TERM_CHARS_MAX = 60
/** The upload's own: JSON in base64url, as a name has letters no header takes. An older backend reads no such header. */
export const VOICE_TERMS_HEADER = 'x-harness-voice-terms'

/** Letters and digits of any script, and the marks a name has: no path, address, key or list. */
const TERM = /^[\p{L}\p{M}\p{N} '’.&+-]+$/u

/** What Deepgram makes of [term] at most, as far as that can be told from here: about three bytes a token. */
const tokensOf = (term: string): number => term.split(' ').reduce((n, word) => n + Math.ceil(Buffer.byteLength(word) / 3), 0)

export function checkedTerms(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const terms = new Map<string, string>()
  let tokens = 0
  for (const one of value) {
    if (terms.size === VOICE_TERMS_MAX) break
    if (typeof one !== 'string') continue
    const term = one.normalize('NFC').replace(/\s+/g, ' ').trim()
    if (term.length < 2 || term.length > TERM_CHARS_MAX || !TERM.test(term) || !/\p{L}/u.test(term)) continue
    if (terms.has(term.toLowerCase())) continue
    tokens += tokensOf(term)
    if (tokens > TOKENS_MAX) break
    terms.set(term.toLowerCase(), term)
  }
  return [...terms.values()]
}

export function termsFromHeader(value: unknown): string[] {
  if (typeof value !== 'string') return []
  try { return checkedTerms(JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))) } catch { return [] }
}
