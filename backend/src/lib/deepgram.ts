import { env } from '../config/env.js'
import { logger } from '../utils/logger.js'
import { deepgramListenUrl } from './deepgramListen.js'
import { STT_TIMEOUT_MS } from './sttTimeout.js'

// Deepgram pre-recorded (batch) STT. We buffer the device's streamed PCM and send it as one
// request here. Audio is raw linear16 (16-bit LE) mono at 16 kHz — declared via query params.
// - nova-3: latest model. Every language below is on its supported list, so one model covers them all.
// - language: pinned to the speaker's language (chosen in the device Settings, sent per utterance) —
//   pinning is more accurate on short clips than auto-detect.
// - smart_format=false: keep it verbatim — smart_format rewrites numbers/dates and would mangle
//   spoken commands; we still punctuate for readability.
// Unlike Gemini, this is a dedicated ASR: it returns an empty transcript on silence instead of
// hallucinating a sentence.
// The voice languages the backend transcribes. `stt.ts` re-exports this list and `deviceWs.ts` gates
// the inbound `voice_start` on it. Its twin is `VOICE_WAV_LANGS` in `lib/deepgramWav.ts` (the dial's and
// the phone's WAV path), and the apps that offer the list keep their own copies:
// `cli/src/devices/client.ts`, `desktop/lib/devices/device_settings.dart`,
// `device-app/src-tauri/src/types.rs`, `mobile/lib/phone/voice_language.dart`, `tui/src/hardware.rs`.
// Adding a language is a line in each. The firmware keeps no list: it stores and sends the code it is given.
//
// An unrecognised code is coerced rather than passed through: Deepgram answers an unsupported
// `language` with a 400, which would lose the whole utterance instead of transcribing it imperfectly.
export const VOICE_LANGS = ['en', 'vi', 'es', 'fr', 'ja', 'it', 'de'] as const
export type VoiceLang = (typeof VOICE_LANGS)[number]
const ALLOWED_LANGS = new Set<string>(VOICE_LANGS)
/** Coerce anything to a supported code. Unknown/absent → 'en', matching the device's factory default. */
export function normalizeLang(lang: unknown): VoiceLang {
  return typeof lang === 'string' && ALLOWED_LANGS.has(lang) ? (lang as VoiceLang) : 'en'
}
const dgUrl = (sampleRate: number, lang: string) => deepgramListenUrl({
  model: 'nova-3', language: lang, punctuate: true, smart_format: false,
  encoding: 'linear16', sample_rate: sampleRate, channels: 1,
})

/** Transcribe raw linear16/mono PCM at `sampleRate` Hz in `lang` (see VOICE_LANGS). Returns '' if empty. */
export async function transcribe(pcm: Buffer, sampleRate = 16000, lang = 'en'): Promise<string> {
  if (!env.DEEPGRAM_API_KEY) throw new Error('DEEPGRAM_API_KEY not set')
  const language = normalizeLang(lang)
  const res = await fetch(dgUrl(sampleRate, language), {
    method: 'POST',
    headers: {
      Authorization: `Token ${env.DEEPGRAM_API_KEY}`,
      'Content-Type': 'application/octet-stream',
    },
    body: pcm,
    signal: AbortSignal.timeout(STT_TIMEOUT_MS),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Deepgram HTTP ${res.status}: ${body.slice(0, 200)}`)
  }
  const data = (await res.json()) as {
    results?: {
      channels?: Array<{
        detected_language?: string
        language_confidence?: number
        alternatives?: Array<{ transcript?: string; confidence?: number }>
      }>
    }
  }
  const channel = data.results?.channels?.[0]
  const alt = channel?.alternatives?.[0]
  const transcript = (alt?.transcript ?? '').trim()
  logger.info('deepgram transcript', {
    chars: transcript.length,
    lang: channel?.detected_language,
    langConf: channel?.language_confidence,
    conf: alt?.confidence,
  })
  return transcript
}
