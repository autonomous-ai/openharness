// gpt-4o-transcribe through OpenRouter: the voice route's fallback when Deepgram answers a heard clip with no words
// (#5574), or gives no answer (#6077). Paid on JEV_OPENROUTER_API_KEY. It never logs (the route writes the fallback
// line), never throws, and its result never carries the key or a provider's words: only the HTTP status, or a fixed one
// for a clip whose length cannot be read (AUDIO), an answer it cannot read (RESPONSE) or a call that got no answer
// (NETWORK). The language is only a hint to the model (a vi clip came back in Thai, #5955): an answer with a letter
// outside its scripts is none.
//
// The clip goes up exactly as it was uploaded, every byte, as one call. Nothing is cut (#5574, Diego, 7803520073): in
// real calls on 12-17 every way of cutting, pauses or only the silent edges, lost words, while gpt-4o-transcribe on
// whole clips matched 96-100% of the words with nothing made up.

import { env } from '../config/env.js'
import { wavDurationMs } from './wav.js'

/** Chosen on 12-17 (#5574): in real calls it took a whole 55.7 s vi clip and 43.9 s en, 99% of the words, none made up. */
export const FALLBACK_MODEL = 'openai/gpt-4o-transcribe'
const FALLBACK_ENDPOINT = 'https://openrouter.ai/api/v1/audio/transcriptions'
/**
 * The clip's deadline grows with it (#5574): 5 s plus 400 ms a second of audio, so a 60 s clip gets 29 s. On 12-17
 * whole 60 s clips took up to ~17 s. A clip past its deadline falls through to Deepgram, or fails when Deepgram was
 * asked first, so the base stays short rather than lengthening every failing wait.
 */
const FALLBACK_DEADLINE_MS = 5_000
const FALLBACK_DEADLINE_MS_PER_SECOND = 400
/**
 * The longest wait, reached at 212.5 s of audio: the route's longest clip, the phone's 5-minute take (#5723), would
 * otherwise wait 125 s. Real whole 5-minute calls took 18-21 s, one 82 s.
 */
const FALLBACK_DEADLINE_MAX_MS = 90_000

/** Whether an empty answer can be tried again by the fallback: a key, in every language. */
export function sttFallback(): boolean {
  return openRouterKey() !== undefined
}

/** The key, read at call time and trimmed: a secret set with its newline would be an illegal header on every call. */
function openRouterKey(): string | undefined {
  return env.JEV_OPENROUTER_API_KEY?.trim() || undefined
}

const LATIN = /[^\P{L}\p{scx=Latin}]/u
/**
 * A letter outside each voice language's scripts (#5955): gpt-4o-transcribe takes `language` as a hint, and answered a
 * vi clip in Thai. Script_Extensions lets ー and its half-width form pass for ja; marks, digits and punctuation are not
 * letters.
 */
export const FOREIGN_LETTER = new Map<string, RegExp>([
  ['en', LATIN], ['vi', LATIN], ['es', LATIN], ['fr', LATIN], ['it', LATIN], ['de', LATIN],
  ['ja', /[^\P{L}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Han}\p{scx=Latin}]/u],
])

export type FallbackOutcome = 'text' | 'empty' | 'script' | 'timeout' | 'failed'
export interface FallbackResult { transcript: string; outcome: FallbackOutcome; ms: number; status?: string }
/** `capMs` is what the caller has left: it can shorten the clip's deadline, never lengthen it. */
export type FallbackTranscriber = (audio: Buffer, lang: string, capMs?: number) => Promise<FallbackResult>

export interface FallbackTarget {
  endpoint: string
  key: () => string | undefined
  /** The clip's deadline: this, plus `deadlineMsPerSecond` for each second of it, at most `deadlineMaxMs`. */
  deadlineMs: number
  deadlineMsPerSecond: number
  deadlineMaxMs: number
  fetch?: typeof fetch
}

export function createFallbackStt(target: FallbackTarget): FallbackTranscriber {
  return async (audio, lang, capMs = Infinity) => {
    const key = target.key()
    if (!key) return { transcript: '', outcome: 'failed', ms: 0 }
    const durationMs = wavDurationMs(audio)
    if (durationMs === null) return { transcript: '', outcome: 'failed', ms: 0, status: 'AUDIO' }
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
    }, Math.min(target.deadlineMs + Math.round((target.deadlineMsPerSecond * durationMs) / 1000), target.deadlineMaxMs, capMs))
    // Only the text, or a fixed status: an error's words can echo the request, the key included.
    try {
      let response: Response
      try {
        response = await send(target.endpoint, {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: FALLBACK_MODEL,
            input_audio: { data: audio.toString('base64'), format: 'wav' },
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
      if (!transcript) return { transcript: '', outcome: 'empty', ms: ms() }
      if ((FOREIGN_LETTER.get(lang) ?? LATIN).test(transcript)) return { transcript: '', outcome: 'script', ms: ms() }
      return { transcript, outcome: 'text', ms: ms() }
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
  deadlineMaxMs: FALLBACK_DEADLINE_MAX_MS,
}

export const transcribeFallback: FallbackTranscriber = createFallbackStt(FALLBACK_TARGET)
