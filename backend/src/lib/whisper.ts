// Whisper large-v3 through OpenRouter: the voice route's fallback when Deepgram answers a heard dial clip with no words
// (#5574). Paid on JEV_OPENROUTER_API_KEY. It never logs (the route writes the fallback line), never throws, and its
// result never carries the key or a provider's words: only the HTTP status, or a fixed one for a clip it cannot send
// (AUDIO), an answer it cannot read (RESPONSE) or a call that got no answer (NETWORK).

import { env } from '../config/env.js'
import { wavPcm } from './wav.js'

export const WHISPER_MODEL = 'openai/whisper-large-v3'
const WHISPER_ENDPOINT = 'https://openrouter.ai/api/v1/audio/transcriptions'
/**
 * The clip's deadline grows with it (#5574, as in #5630): 5 s plus 250 ms a second of audio, so the route's longest
 * clip, 60 s, gets 20 s. Real calls on 12-17 answered a 3.6 s clip in 1.1-1.9 s and a 28 s piece in 3.5 s; the pieces
 * of a 56 s clip in 2.6-4.4 s at once. A clip past its deadline falls through to Deepgram, so the base stays short
 * rather than lengthening every failing wait.
 */
const WHISPER_DEADLINE_MS = 5_000
const WHISPER_DEADLINE_MS_PER_SECOND = 250

/**
 * The longest piece sent in one call. On 12-17 (#5574) OpenRouter's whisper-large-v3 returned 191 of ~726 chars for a
 * 55.9 s vi clip and 575 of ~996 for 54 s en: it transcribes about one 30 s window. The two halves of each came back
 * whole (362 + 360, 497 + 487).
 */
const PIECE_SECONDS = 30
/** A piece is cut in its last 5 s, at the quietest 20 ms frame, so no cut lands mid-word: the daemon's own segment
 *  rule (cli/src/cable/voiceSegments.ts cutAt), at 30 s. */
const CUT_WINDOW_SECONDS = 5
const FRAMES_PER_SECOND = 50

/**
 * Whisper invents words on silence: on 12-17 (#5574) a 55.7 s vi clip padded with 4.3 s of digital silence came back
 * whole plus 15 made-up words, a channel's outro. So only voice is sent. A 20 ms frame is voiced when its RMS is at
 * least VOICED_FLOOR and VOICED_SHARE of the clip's 95th-percentile frame: the dial's noise floor in the logs runs
 * ~200-670 while speech frames run in the thousands, and the share is relative so a quiet speaker still counts. The
 * clip is trimmed to VOICE_MARGIN_FRAMES (300 ms) before its first voiced frame and after its last, and a piece with
 * no voiced frame is not sent.
 */
const VOICED_FLOOR = 200
const VOICED_SHARE = 0.1
const VOICED_PERCENTILE = 0.95
const VOICE_MARGIN_FRAMES = 15

/** Whether an empty answer can be tried again by Whisper: a key, in every language. */
export function whisperFallback(): boolean {
  return openRouterKey() !== undefined
}

/** The key, read at call time and trimmed: a secret set with its newline would be an illegal header on every call. */
function openRouterKey(): string | undefined {
  return env.JEV_OPENROUTER_API_KEY?.trim() || undefined
}

export type WhisperOutcome = 'text' | 'empty' | 'timeout' | 'failed'
export interface WhisperResult { transcript: string; outcome: WhisperOutcome; ms: number; status?: string }
export type WhisperTranscriber = (audio: Buffer, lang: string) => Promise<WhisperResult>

/** A frame is the whole samples of 20 ms, as the daemon frames them: 160 at 8 kHz, the least rate a WAV is taken at. */
const frameOf = (rate: number) => Math.floor(rate / FRAMES_PER_SECOND)

/** The sum of the squares of a frame's samples, `from` its first. */
function energy(pcm: Buffer, from: number, frame: number): number {
  let squares = 0
  for (let i = from; i < from + frame; i++) {
    const s = pcm.readInt16LE(i * 2)
    squares += s * s
  }
  return squares
}

interface Voice { from: number; to: number; heard: (from: number, to: number) => boolean }

/**
 * The samples worth sending, `from` to `to`, and whether a stretch of them has a voiced frame; null when none has.
 * Bounds are in samples.
 */
function voice(pcm: Buffer, rate: number): Voice | null {
  const frame = frameOf(rate)
  const rms = Array.from({ length: Math.floor(pcm.length / 2 / frame) },
    (_, k) => Math.sqrt(energy(pcm, k * frame, frame) / frame))
  const sorted = rms.toSorted((a, b) => a - b)
  const loud = sorted[Math.floor(VOICED_PERCENTILE * (sorted.length - 1))] ?? 0
  const threshold = Math.max(VOICED_FLOOR, VOICED_SHARE * loud)
  const voiced = rms.map((value) => value >= threshold)
  const first = voiced.indexOf(true)
  if (first < 0) return null
  const last = voiced.lastIndexOf(true)
  return {
    from: Math.max(0, first - VOICE_MARGIN_FRAMES) * frame,
    to: Math.min(pcm.length / 2, (last + 1 + VOICE_MARGIN_FRAMES) * frame),
    // Every frame that overlaps the stretch counts.
    heard: (from, to) => voiced.slice(Math.floor(from / frame), Math.ceil(to / frame)).includes(true),
  }
}

/** Where 16-bit samples are cut: each piece at most 30 s, the last one whatever remains, 1 s at least. */
function cuts(pcm: Buffer, rate: number): number[] {
  const samples = pcm.length / 2
  const pieceSamples = PIECE_SECONDS * rate
  const windowSamples = (PIECE_SECONDS - CUT_WINDOW_SECONDS) * rate
  // The search stops 1 s before the clip ends: a last piece of a frame or two may be refused, or heard as words that
  // were never said. A piece's window still has 4 s at least, as only a clip longer than 30 s from `start` is cut.
  const lastCut = samples - rate
  const frame = frameOf(rate)
  const at: number[] = []
  for (let start = 0; samples - start > pieceSamples; ) {
    let cut = start + pieceSamples
    let quietest = Infinity
    // Frames on the piece's own grid; the latest of equally quiet ones wins, keeping the piece as long as it can be.
    const end = Math.min(start + pieceSamples, lastCut)
    for (let from = start + Math.ceil(windowSamples / frame) * frame; from + frame <= end; from += frame) {
      const squares = energy(pcm, from, frame)
      if (squares <= quietest) {
        quietest = squares
        cut = from
      }
    }
    at.push(cut)
    start = cut
  }
  return at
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

/** A piece that did not answer with words: the fixed status it fails the clip with. */
class PieceFailed {
  constructor(readonly status: string) {}
}

export interface WhisperTarget {
  endpoint: string
  key: () => string | undefined
  /** The whole clip's deadline: this, plus `deadlineMsPerSecond` for each second of it. */
  deadlineMs: number
  deadlineMsPerSecond: number
  fetch?: typeof fetch
}

export function createWhisper(target: WhisperTarget): WhisperTranscriber {
  return async (audio, lang) => {
    const key = target.key()
    if (!key) return { transcript: '', outcome: 'failed', ms: 0 }
    const wav = wavPcm(audio)
    if (!wav) return { transcript: '', outcome: 'failed', ms: 0, status: 'AUDIO' }
    const speech = voice(wav.pcm, wav.sampleRate)
    if (!speech) return { transcript: '', outcome: 'empty', ms: 0 }
    const send = target.fetch ?? fetch
    const started = performance.now()
    const controller = new AbortController()

    // Only the text, or a fixed status: an error's words can echo the request, the key included.
    const ask = async (pcm: Buffer): Promise<string> => {
      let response: Response
      try {
        response = await send(target.endpoint, {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: WHISPER_MODEL,
            input_audio: { data: wavOf(pcm, wav.sampleRate).toString('base64'), format: 'wav' },
            language: lang,
          }),
          signal: controller.signal,
        })
      } catch {
        throw new PieceFailed('NETWORK')
      }
      if (response.status !== 200) throw new PieceFailed(String(response.status))
      let body: unknown
      try {
        body = await response.json()
      } catch {
        throw new PieceFailed('RESPONSE')
      }
      const text = (body as { text?: unknown } | null)?.text
      if (typeof text !== 'string') throw new PieceFailed('RESPONSE')
      return text.trim()
    }

    // Cut from the voice alone. Some piece is always sent: every voiced frame lies between `from` and `to`.
    const sent = wav.pcm.subarray(speech.from * 2, speech.to * 2)
    const bounds = [0, ...cuts(sent, wav.sampleRate), sent.length / 2].map((at) => speech.from + at)
    const pieces = bounds.slice(1).flatMap((end, i) =>
      speech.heard(bounds[i]!, end) ? [wav.pcm.subarray(bounds[i]! * 2, end * 2)] : [])
    // The whole clip's length, trimmed or not: the deadline only bounds the wait.
    const seconds = wav.pcm.length / 2 / wav.sampleRate
    return new Promise<WhisperResult>((resolve) => {
      // The first end wins: the deadline, a piece's failure, or every piece's words. Then the calls still open stop.
      const finish = (result: Omit<WhisperResult, 'ms'>) => {
        clearTimeout(timer)
        controller.abort()
        resolve({ ...result, ms: Math.round(performance.now() - started) })
      }
      const timer = setTimeout(() => finish({ transcript: '', outcome: 'timeout' }),
        target.deadlineMs + Math.round(target.deadlineMsPerSecond * seconds))
      Promise.all(pieces.map(ask)).then(
        (texts) => {
          const transcript = texts.filter(Boolean).join(' ')
          finish(transcript ? { transcript, outcome: 'text' } : { transcript: '', outcome: 'empty' })
        },
        (error: unknown) => finish({ transcript: '', outcome: 'failed', status: error instanceof PieceFailed ? error.status : 'RESPONSE' }),
      )
    })
  }
}

/** What the route's client is built from, exported so a test pins it. */
export const WHISPER_TARGET: WhisperTarget = {
  endpoint: WHISPER_ENDPOINT,
  key: openRouterKey,
  deadlineMs: WHISPER_DEADLINE_MS,
  deadlineMsPerSecond: WHISPER_DEADLINE_MS_PER_SECOND,
}

export const transcribeWithWhisper: WhisperTranscriber = createWhisper(WHISPER_TARGET)
