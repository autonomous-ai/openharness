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

export function deepgramListenUrl(params: Record<string, string | number | boolean>): string {
  return `https://api.deepgram.com/v1/listen?${listenQuery(params)}`
}

/** The model of every live stream (#5666): nova-3 in every language, vi included, because speed is the point. The
 *  pre-recorded WAV path keeps its own measured choice (deepgramWav.ts). */
export const DEEPGRAM_LIVE_MODEL = 'nova-3'

/**
 * Deepgram's live socket for headerless 16-bit mono PCM. `endpointing=300` only marks segments final at pauses, so
 * words are confirmed sooner; the person's tap still ends the turn. The key rides the upgrade's Authorization header,
 * never this URL.
 */
export function deepgramLiveUrl({ lang, sr }: { lang: string; sr: number }): string {
  return `wss://api.deepgram.com/v1/listen?${listenQuery({
    model: DEEPGRAM_LIVE_MODEL, language: lang, encoding: 'linear16', sample_rate: sr, channels: 1,
    interim_results: true, punctuate: true, smart_format: false, endpointing: 300,
  })}`
}

/** A PCM sample rate a client states, held to what Deepgram is asked to read: 8-48 kHz, 16 kHz when unstated. */
export function clampSampleRate(sr: unknown): number {
  const n = parseInt(String(sr ?? 16000), 10) || 16000
  return Math.min(48000, Math.max(8000, n))
}
