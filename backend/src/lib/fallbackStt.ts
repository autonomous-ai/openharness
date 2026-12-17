// gpt-4o-transcribe through OpenRouter: the voice route's fallback when Deepgram answers a heard dial clip with no words
// (#5574). Paid on JEV_OPENROUTER_API_KEY. It never logs (the route writes the fallback line), never throws, and its
// result never carries the key or a provider's words: only the HTTP status, or a fixed one for a clip it cannot send
// (AUDIO), an answer it cannot read (RESPONSE), a call that got no answer (NETWORK) or a clip with no speech (QUIET).

import { env } from '../config/env.js'
import { wavPcm } from './wav.js'

/** Chosen on 12-17 (#5574): in real calls it took a whole 55.7 s vi clip and 43.9 s en, 99% of the words, none made up. */
export const FALLBACK_MODEL = 'openai/gpt-4o-transcribe'
const FALLBACK_ENDPOINT = 'https://openrouter.ai/api/v1/audio/transcriptions'
/**
 * The clip's deadline grows with it (#5574): 5 s plus 400 ms a second of audio as it came, so the route's longest clip,
 * 60 s, gets 29 s. On 12-17 whole 60 s clips took up to ~17 s before their silent tails were trimmed. A clip past its
 * deadline falls through to Deepgram, so the base stays short rather than lengthening every failing wait.
 */
const FALLBACK_DEADLINE_MS = 5_000
const FALLBACK_DEADLINE_MS_PER_SECOND = 400

const FRAMES_PER_SECOND = 50
/**
 * Only the clip's edges are trimmed, from MARGIN_MS before its first speech to MARGIN_MS after its last, for the wait:
 * on 12-17 (#5574) a 60 s clip with a silent tail took ~17 s whole and ~3.7 s trimmed. Its pauses go up untouched: every
 * way of cutting them out lost real words with gpt-4o-transcribe (66% and 44% of the words matched), while the whole
 * clip and the edge trim alone kept 99-100%, none made up. (Whisper large-v3, tried first, made words up in silence:
 * 15 at the end of a clip padded with 4.3 s of it.)
 * - A 20 ms frame is voiced when its RMS is at least VOICED_FLOOR and VOICED_SHARE of the clip's 95th-percentile frame,
 *   so a quiet speaker still counts. Room noise above a tenth of the speech, such as 450 under 3,000 (the dial's floor
 *   in the logs runs ~200-670), counts as voice and is sent: it costs wait, not words. The share is capped at
 *   VOICED_CAP: on a clip of a second or so the full-scale taps are its 95th-percentile frame, and a tenth of them would
 *   hide a short reply. A frame the dial's own gate counts (cli/src/cable/voiceLevel.ts: mean |sample| over 600, so RMS
 *   over 600) is always voiced here, so a clip the dial heard is never QUIET.
 * - Speech is a run of SPEECH_RUN_FRAMES voiced frames unbroken, 320 ms, the dial's own voice gate: the full-scale taps
 *   that start and end a dial recording, and clicks, are a frame or two and never count.
 */
const VOICED_FLOOR = 200
const VOICED_SHARE = 0.1
const VOICED_CAP = 600
const SPEECH_RUN_FRAMES = 16
const MARGIN_MS = 300

/** Whether an empty answer can be tried again by the fallback: a key, in every language. */
export function sttFallback(): boolean {
  return openRouterKey() !== undefined
}

/** The key, read at call time and trimmed: a secret set with its newline would be an illegal header on every call. */
function openRouterKey(): string | undefined {
  return env.JEV_OPENROUTER_API_KEY?.trim() || undefined
}

export type FallbackOutcome = 'text' | 'empty' | 'timeout' | 'failed'
export interface FallbackResult { transcript: string; outcome: FallbackOutcome; ms: number; status?: string }
export type FallbackTranscriber = (audio: Buffer, lang: string) => Promise<FallbackResult>

/** Which 20 ms frames of 16-bit mono `pcm` are speech: voiced, in a run of SPEECH_RUN_FRAMES or more. */
function speechFrames(pcm: Buffer, frame: number): boolean[] {
  const rms = Array.from({ length: Math.floor(pcm.length / 2 / frame) }, (_, k) => {
    let squares = 0
    for (let i = k * frame; i < (k + 1) * frame; i++) {
      const s = pcm.readInt16LE(i * 2)
      squares += s * s
    }
    return Math.sqrt(squares / frame)
  })
  const sorted = rms.toSorted((a, b) => a - b)
  const at = (share: number) => sorted[Math.floor(share * (sorted.length - 1))] ?? 0
  const threshold = Math.max(VOICED_FLOOR, Math.min(VOICED_CAP, VOICED_SHARE * at(0.95)))
  const speech = rms.map(() => false)
  for (let start = 0; start < rms.length; ) {
    let end = start
    while (end < rms.length && rms[end]! >= threshold) end++
    if (end - start >= SPEECH_RUN_FRAMES) speech.fill(true, start, end)
    start = Math.max(end, start + 1)
  }
  return speech
}

/**
 * The 16-bit mono samples of a clip to send: from MARGIN_MS before its first speech to MARGIN_MS after its last, all
 * between untouched; null when the clip holds no speech.
 */
export function trimmedAudio(pcm: Buffer, rate: number): Buffer | null {
  // A frame is the whole samples of 20 ms, as the daemon frames them: 160 at 8 kHz, the least rate a WAV is taken at.
  const frame = Math.floor(rate / FRAMES_PER_SECOND)
  const margin = (MARGIN_MS * FRAMES_PER_SECOND) / 1000
  const speech = speechFrames(pcm, frame)
  const first = speech.indexOf(true)
  if (first < 0) return null
  const last = speech.lastIndexOf(true)
  return pcm.subarray(Math.max(0, first - margin) * frame * 2, Math.min(pcm.length / 2, (last + 1 + margin) * frame) * 2)
}

/** A 16-bit mono PCM WAV of `pcm` at `rate`, with the plain 44-byte header. */
function wavOf(pcm: Buffer, rate: number): Buffer {
  const head = Buffer.alloc(44)
  head.write('RIFF', 0, 'ascii')
  head.writeUInt32LE(36 + pcm.length, 4)
  head.write('WAVEfmt ', 8, 'ascii')
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20) // PCM
  head.writeUInt16LE(1, 22) // mono
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36, 'ascii')
  head.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([head, pcm])
}

export interface FallbackTarget {
  endpoint: string
  key: () => string | undefined
  /** The clip's deadline: this, plus `deadlineMsPerSecond` for each second of it as it came. */
  deadlineMs: number
  deadlineMsPerSecond: number
  fetch?: typeof fetch
}

export function createFallbackStt(target: FallbackTarget): FallbackTranscriber {
  return async (audio, lang) => {
    const key = target.key()
    if (!key) return { transcript: '', outcome: 'failed', ms: 0 }
    const wav = wavPcm(audio)
    if (!wav) return { transcript: '', outcome: 'failed', ms: 0, status: 'AUDIO' }
    const speech = trimmedAudio(wav.pcm, wav.sampleRate)
    // No speech, so no call: QUIET tells it in the log from an empty answer.
    if (!speech) return { transcript: '', outcome: 'empty', ms: 0, status: 'QUIET' }
    const send = target.fetch ?? fetch
    const started = performance.now()
    const ms = () => Math.round(performance.now() - started)
    const controller = new AbortController()
    let timedOut = false
    // A failure once the deadline has aborted the call is the deadline's.
    const failed = (status: string): FallbackResult =>
      timedOut ? { transcript: '', outcome: 'timeout', ms: ms() } : { transcript: '', outcome: 'failed', ms: ms(), status }
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, target.deadlineMs + Math.round((target.deadlineMsPerSecond * wav.pcm.length) / 2 / wav.sampleRate))
    // Only the text, or a fixed status: an error's words can echo the request, the key included.
    try {
      let response: Response
      try {
        response = await send(target.endpoint, {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: FALLBACK_MODEL,
            input_audio: { data: wavOf(speech, wav.sampleRate).toString('base64'), format: 'wav' },
            language: lang,
          }),
          signal: controller.signal,
        })
      } catch {
        return failed('NETWORK')
      }
      if (response.status !== 200) return failed(String(response.status))
      let body: unknown
      try {
        body = await response.json()
      } catch {
        return failed('RESPONSE')
      }
      const text = (body as { text?: unknown } | null)?.text
      if (typeof text !== 'string') return failed('RESPONSE')
      const transcript = text.trim()
      return transcript ? { transcript, outcome: 'text', ms: ms() } : { transcript: '', outcome: 'empty', ms: ms() }
    } finally {
      clearTimeout(timer)
      // The body of an answer not read, a non-200's, is let go.
      controller.abort()
    }
  }
}

/** What the route's client is built from, exported so a test pins it. */
export const FALLBACK_TARGET: FallbackTarget = {
  endpoint: FALLBACK_ENDPOINT,
  key: openRouterKey,
  deadlineMs: FALLBACK_DEADLINE_MS,
  deadlineMsPerSecond: FALLBACK_DEADLINE_MS_PER_SECOND,
}

export const transcribeFallback: FallbackTranscriber = createFallbackStt(FALLBACK_TARGET)
