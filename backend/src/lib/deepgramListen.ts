// The one place a Deepgram listen URL is built, so no request can leave without the opt-out.
// A leaf module: it opens no connection, so deepgramWav.ts can import it and stay clear of deepgram.ts.

/**
 * `mip_opt_out=true` keeps customer audio out of Deepgram's Model Improvement Program: it never trains
 * their models, and Deepgram keeps it only as long as it needs to process the request.
 */
function listenQuery(params: Record<string, string | number | boolean>): URLSearchParams {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) query.set(key, String(value))
  query.set('mip_opt_out', 'true')
  return query
}

/** [terms]: the words to expect (voiceTerms.ts), which nova-3 takes and no older model does. They are a person's own, so a request
 *  with any asks for redacted usage records. One without is as it always was. */
export function deepgramListenUrl(params: Record<string, string | number | boolean>, terms: readonly string[] = []): string {
  const query = listenQuery(params)
  for (const term of terms) query.append('keyterm', term)
  if (terms.length) query.set('redact_usage', 'true')
  return `https://api.deepgram.com/v1/listen?${query}`
}

/** A word's confidence is the chance that it is right, and under this it is very likely wrong, as Deepgram says of its own
 *  (developers.deepgram.com/docs/confidence, read 2026-12-29). */
const UNSURE_BELOW = 0.65
const UNSURE_MAX = 20
const UNSURE_CHARS_MAX = 60

/** The words of an answer that Deepgram itself doubts, each as it stands in the text, without the marks around it. */
export function unsureIn(words: unknown): string[] {
  if (!Array.isArray(words)) return []
  return (words as Array<{ word?: unknown; punctuated_word?: unknown; confidence?: unknown } | null>).flatMap((one) => {
    if (typeof one?.confidence !== 'number' || one.confidence >= UNSURE_BELOW) return []
    const word = [one.punctuated_word, one.word].find((said) => typeof said === 'string') as string | undefined
    const bare = word?.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '')
    return bare && bare.length <= UNSURE_CHARS_MAX ? [bare] : []
  }).slice(0, UNSURE_MAX)
}

/** The model of every live stream (#5666): nova-3 in every language, vi included, because speed is the point. The
 *  pre-recorded WAV path keeps its own measured choice (deepgramWav.ts). */
export const DEEPGRAM_LIVE_MODEL = 'nova-3'

/**
 * Deepgram's live socket for headerless 16-bit mono PCM. `endpointing=300` only marks segments final at pauses, so
 * words are confirmed sooner; the person's tap still ends the turn. The key rides the upgrade's Authorization header,
 * never this URL. [terms]: words will be named on it (voiceTerms.ts), a person's own, so it also asks for redacted usage
 * records (developers.deepgram.com/docs/redact-usage). Any other stream is asked for as it always was.
 */
export function deepgramLiveUrl({ lang, sr, terms }: { lang: string; sr: number; terms?: boolean }): string {
  return `wss://api.deepgram.com/v1/listen?${listenQuery({
    model: DEEPGRAM_LIVE_MODEL, language: lang, encoding: 'linear16', sample_rate: sr, channels: 1,
    interim_results: true, punctuate: true, smart_format: false, endpointing: 300,
  })}${terms ? '&redact_usage=true' : ''}`
}

/** A PCM sample rate a client states, held to what Deepgram is asked to read: 8-48 kHz, 16 kHz when unstated. */
export function clampSampleRate(sr: unknown): number {
  const n = parseInt(String(sr ?? 16000), 10) || 16000
  return Math.min(48000, Math.max(8000, n))
}
