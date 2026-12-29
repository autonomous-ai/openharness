// Transcribing a WAV upload with Deepgram — the one path every voice surface shares.
//
// Lifted out of routes/cursor.ts so the dial's own endpoint (routes/voice.ts) cannot end up with a second
// copy of a decision that was MEASURED rather than chosen. The model-per-language map below cost a real
// afternoon to establish; two copies of it is how one of them silently stops matching.
import { env } from '../config/env.js'
import { deepgramListenUrl, unsureIn } from './deepgramListen.js'
import { STT_TIMEOUT_MS } from './sttTimeout.js'
import { wavDurationMs } from './wav.js'
import { logger } from '../utils/logger.js'

/**
 * A TWIN of VOICE_LANGS in lib/deepgram.ts, copied rather than imported.
 *
 * That module opens a network connection and owns the device's voice path; importing it here would put
 * this file's blast radius back onto the path it was written to stay clear of. Seven short strings are a
 * cheaper price than that coupling — but they ARE a twin, so a language added there belongs here too.
 */
export const VOICE_WAV_LANGS = new Set(['en', 'vi', 'es', 'fr', 'ja', 'it', 'de'])

/** The language a voice client stated. Unknown values fall back rather than failing: a transcript in the wrong
 *  language is recoverable by the person; a 400 in the middle of a spoken turn is not. */
export function pickVoiceLang(value: unknown): string {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return VOICE_WAV_LANGS.has(v) ? v : 'en'
}

/** A Deepgram call that gave no answer. `code` is safe to log and act on: Deepgram's HTTP status, `timeout`, `network`,
 *  `response` (an answer that cannot be read) or `key` (none set). The message can hold Deepgram's own words. */
export class DeepgramError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'DeepgramError'
  }
}

/** What fetch, or reading its answer, threw: the deadline's, or `code`. Its name and message stay, as a caller logs them. */
function deepgramFault(err: unknown, code: string): DeepgramError {
  const name = err instanceof Error ? err.name : 'DeepgramError'
  const fault = new DeepgramError(name === 'TimeoutError' ? 'timeout' : code, err instanceof Error ? err.message : String(err))
  fault.name = name
  return fault
}

/** How long a refusal's words are waited for: its status has already decided, and they are only for the Cursor route's
 *  log, so a body that stalls must not hold up the voice route's fallback. */
const REFUSAL_WORDS_MS = 1_000

/** A refusal's words: what came within REFUSAL_WORDS_MS, or '' when they cannot be read. A body still open then is let go,
 *  and its connection with it. */
async function refusalWords(res: Response): Promise<string> {
  const reader = res.body?.getReader()
  if (!reader) return ''
  // Cancelling ends the read below, as an end of the body does.
  const timer = setTimeout(() => { reader.cancel().catch(() => { /* already failed: nothing is open */ }) }, REFUSAL_WORDS_MS)
  const decoder = new TextDecoder()
  let words = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return words + decoder.decode()
      words += decoder.decode(value, { stream: true })
    }
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Deepgram, called directly rather than through lib/deepgram.ts, because that module's `transcribe()`
 * declares `encoding=linear16&sample_rate=…&channels=1` — a headerless PCM stream, which is exactly what
 * a WAV is not. A WAV opens with a 44-byte RIFF header and states its own rate; declaring those params
 * would feed the header in as audio and pin the wrong sample rate.
 *
 * So the query carries no encoding hints at all and the file goes up under its real Content-Type. Deepgram
 * reads the container and honours whatever rate and channel count the app actually recorded at.
 *
 * `timeoutMs` is what the caller has for this call: the voice route gives less when its fallback can still take the
 * clip (#6077). A call with no answer throws a DeepgramError.
 *
 * `terms` are the words the clip is likely to hold (voiceTerms.ts). Refused with them, it is asked for once more as if there
 * were none.
 */
export async function transcribeWavWithDeepgram(audio: Buffer, contentType: string, lang: string,
  timeoutMs = STT_TIMEOUT_MS, terms: readonly string[] = []): Promise<WavHeard> {
  // nova-2, which Vietnamese has here (below), takes none.
  if (!terms.length || lang === 'vi') return askDeepgram(audio, contentType, lang, timeoutMs, [])
  const by = performance.now() + timeoutMs
  try {
    return await askDeepgram(audio, contentType, lang, timeoutMs, terms)
  } catch (err) {
    if (!(err instanceof DeepgramError) || err.code !== '400') throw err
    return askDeepgram(audio, contentType, lang, Math.max(1, Math.round(by - performance.now())), [])
  }
}

/** `unsure`: the words of the transcript that Deepgram itself doubts. */
export interface WavHeard { transcript: string; unsure: string[] }

async function askDeepgram(audio: Buffer, contentType: string, lang: string, timeoutMs: number, terms: readonly string[]): Promise<WavHeard> {
  if (!env.DEEPGRAM_API_KEY) throw new DeepgramError('key', 'DEEPGRAM_API_KEY not set')
  // Model per language, and this is measured, not assumed. On a real 5s Vietnamese WAV, nova-3 with
  // `language=vi` returns an EMPTY transcript — no error, confidence 0.0, correct duration in the
  // metadata, just nothing. nova-2 transcribes the same file almost perfectly. nova-3 does handle `en`
  // (verified on an English WAV), so it stays for English, where it is the better model.
  // `language=multi` on nova-3 was also tried and came back as garbled cross-script noise.
  const model = lang === 'vi' ? 'nova-2' : 'nova-3'
  const url = deepgramListenUrl({ model, language: lang, punctuate: true, smart_format: false }, terms)
  let res: Response
  let body: string
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Token ${env.DEEPGRAM_API_KEY}`, 'Content-Type': contentType },
      body: new Uint8Array(audio),
      signal: AbortSignal.timeout(timeoutMs),
    })
    body = res.ok ? await res.text() : await refusalWords(res)
  } catch (err) {
    throw deepgramFault(err, 'network')
  }
  if (!res.ok) throw new DeepgramError(String(res.status), `Deepgram HTTP ${res.status}: ${body.slice(0, 200)}`)
  let data: {
    metadata?: { request_id?: unknown; duration?: unknown }
    results?: { channels?: Array<{ alternatives?: Array<{ transcript?: unknown; confidence?: unknown; words?: unknown }> }> }
  }
  let alt: { transcript?: unknown; confidence?: unknown; words?: unknown } | undefined
  let transcript: string
  try {
    data = JSON.parse(body)
    alt = data.results?.channels?.[0]?.alternatives?.[0]
    // No words is an empty transcript, which Deepgram sends as one. An answer that holds none says nothing about the
    // clip: read as no words, it would be charged and its words lost.
    if (!Array.isArray(data.results?.channels) || typeof alt?.transcript !== 'string') throw new Error('Deepgram sent no transcript')
    transcript = alt.transcript.trim()
  } catch (err) {
    throw deepgramFault(err, 'response')
  }
  // #5574: Vietnamese turns came back as an empty 200 for audio that reached Deepgram whole, and the log said
  // only `chars: 0`. This line tells whether Deepgram heard the whole clip, and its request id lets Deepgram
  // look the request up. Only numbers and a plain id: never the transcript, the audio or the rest of the answer.
  if (!transcript) {
    const id = data.metadata?.request_id
    const seconds = data.metadata?.duration
    logger.warn('deepgram empty transcript', {
      requestId: typeof id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(id) ? id : undefined,
      deepgramMs: finite(seconds) ? Math.round(seconds * 1000) : undefined,
      audioMs: wavDurationMs(audio),
      model,
      lang,
      confidence: finite(alt?.confidence) ? alt.confidence : undefined,
    })
  }
  return { transcript, unsure: unsureIn(alt?.words) }
}

function finite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n)
}
