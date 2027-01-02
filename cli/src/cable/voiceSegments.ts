import { DeviceLine } from './deviceLine.js'
import { decibels, FrameLevels, gainFor, raised, voiceOf } from './voiceGain.js'
import { VoiceLevel } from './voiceLevel.js'

/** A 60 s segment (1.92 MB at 16 kHz) uploads in about 31 s at 0.5 Mbps: an attempt at four times that is stuck. */
export const ATTEMPT_TIMEOUT_MS = 120_000

/** A segment's words, and whether the backend has a fallback transcriber to ask when they are none (#5574). */
/** `unsure`: the words of it that the transcriber itself doubts. */
export interface Transcription { transcript: string; fallback: boolean; unsure?: string[] }
/** `fallback` asks the backend's fallback transcriber instead of its first one. `terms`: words that it is likely to hold. */
export interface TranscribeOptions { fallback?: boolean; terms?: readonly string[] }

/** A quiet rest after words shorter than this holds no word: it would spend an upload, and a refusal of it after Done
 *  would fail the turn and its words with it. */
export const AFTER_WORDS_MIN_MS = 250

/** Transcribes one segment; `signal` aborts its upload. */
export type SegmentTranscriber = (pcm: Buffer, signal: AbortSignal, options?: TranscribeOptions) => Promise<Transcription>

/** Injected, so tests reach the timeout with a fake; `AbortSignal.timeout` is not reached by fake timers. */
export interface SegmentTimer { set(fire: () => void, ms: number): unknown; clear(handle: unknown): void }

/** setTimeout (unref'd) and clearTimeout, read at call time. */
export const realTimer: SegmentTimer = {
  // Unref'd: an upload still pending never holds the process open.
  set: (fire, ms) => setTimeout(fire, ms).unref(),
  clear: handle => clearTimeout(handle as NodeJS.Timeout),
}

export interface SegmentCounts { segments: number; early: number; retries: number }

/** How again() ended: the transcriber answered (words or none), failed, ran out of time or was aborted. */
export type AgainEnd = 'answered' | 'failed' | 'timed out' | 'aborted'

/** A recording's peak, RMS, clip share, whether the dial's gate heard it, whether it held speech, how loud its loudest second was, for how
 *  many ms somebody spoke (voiceLevel.ts),
 *  its voice and floor, and its gain in dB. */
export interface RecordingLevel { peak: number; rms: number; clip: number; heard: boolean; speech: boolean; loud: number; spoken: number; voice: number; floor: number; gain: number }

/** [isOther]: as `VoiceRecording.isOther` has it. */
export interface VoiceSoFar { text: string; behindMs: number; listenedMs: number; isFinal: boolean; unsure: string[]; isOther?: boolean; /** The way to the recognizer and back, where it is a long one: its words come as much later. */ farMs?: number }

/** One recording on its way to text, as the cable session drives it: in segments (VoiceSegments) or streamed as it is
 *  spoken (VoiceStream, #5666). */
export interface VoiceRecording {
  push(chunk: Buffer): void
  /** [isVoice]: the dial's own ear heard somebody in it. */
  finish(isVoice?: boolean): Promise<string>
  abort(): void
  level(): RecordingLevel
  /** [isTooFew]: it gave words, but far too few for what was said. */
  again(ms: number, isTooFew?: boolean): Promise<{ text: string; end: AgainEnd }> | undefined
  /** For how many ms somebody spoke in it from [fromMs] on, and behind the word that was made out at [wordMs]: where it goes up whole,
   *  only once it is over. */
  spokenFrom(fromMs: number, wordMs?: number): number
  /** The most ms that they may have spoken in it, in whatever room. */
  mayHaveSpoken(fromMs?: number, toMs?: number): number
  /** For how many ms somebody spoke behind the last word that was made out, where that is known. */
  spokenAfter?(): number
  counts(): SegmentCounts
  /** The words of what was made out that the transcriber itself doubts. */
  unsure(): string[]
  /** The words known while it is still spoken: how far into the audio they reach, how much of it so far they do not, and whether none
   *  of them can change any more. Undefined where they are known at its end alone. */
  soFar?(): VoiceSoFar | undefined
  /** The words are now those of another listener in it than at first, who had them in another language: where one stood in the first one's says nothing of these. */
  readonly isOther?: boolean
  /** They stopped for a moment, and they go on after it: what it has missed may be asked for ahead of the end. */
  paused?(): void
  wentOn?(): void
  /** They speak now, about as loud as up to [wordMs], where their last word was, whatever of it is known yet. */
  speaks?(wordMs: number): boolean
  /** Somebody as near as they are was heard from [fromMs] to [toMs], or to its end. */
  isNear?(fromMs: number, toMs?: number): boolean
  /** And began then: the end of the word before is none of it. */
  isNearAnew?(fromMs: number): boolean
  /** What was made out from [fromMs] to [toMs] follows their near voice in one breath, though it is softer. */
  isOneBreath?(fromMs: number, toMs: number): boolean
  /** What was made out until [toMs], softer than they are, goes on into their near voice in one breath. */
  runsIn?(toMs: number): boolean
  /** How much of what sounds there is behind their near voice, and whether after a pause. */
  behindNear?(fromMs: number, toMs: number): { share: number; isPause: boolean }
}

/** The rate a recording is read at: the backend's WAV range, which also bounds the segment count whatever rate the dial
 *  states. */
export const recordingRate = (rate: number): number => Math.floor(Math.min(48_000, Math.max(8_000, rate)))

/** A segment's seconds, and where in it the cut window starts. */
const SEGMENT_SECONDS = 60
const WINDOW_START_SECONDS = 55

/**
 * The byte offset of the next cut of a segment's audio or more: the start of the quietest 20 ms frame in [55 s, 60 s),
 * the latest on a tie, so a segment ends in a pause rather than inside a word. A whole number of samples, so no sample
 * is split.
 */
function cutAt(pcm: Buffer, rate: number): number {
  const frame = Math.floor(rate / 50)
  let cut = 0
  let quietest = Infinity
  for (let start = Math.ceil(WINDOW_START_SECONDS * rate / frame) * frame; start + frame <= SEGMENT_SECONDS * rate; start += frame) {
    let squares = 0
    for (let i = start; i < start + frame; i++) {
      const s = pcm.readInt16LE(i * 2)
      squares += s * s
    }
    if (squares <= quietest) {
      quietest = squares
      cut = start
    }
  }
  return cut * 2
}

/** Whether a VoiceSegments given this whole recording, at a rate recordingRate gives, would raise any segment of it: each
 *  is judged by its own voice, so words after a long quiet are not outweighed by it. */
export function raisesAny(pcm: Buffer, rate: number): boolean {
  let rest = pcm
  for (;;) {
    const cut = rest.length >= SEGMENT_SECONDS * rate * 2 ? cutAt(rest, rate) : rest.length
    const levels = new FrameLevels(Math.floor(rate / 50))
    levels.add(rest.subarray(0, cut))
    if (gainFor(levels) > 1) return true
    if (cut === rest.length) return false
    rest = rest.subarray(cut)
  }
}

interface Segment { pcm: Buffer; retry: boolean }
interface Attempt { controller: AbortController; timeout: unknown }

/**
 * One recording, transcribed in segments of about 60 s while the person still talks.
 *
 * The dial waits 65 s for the answer after Done, and a 10-minute recording is a 19.2 MB WAV: posted whole at Done it
 * misses that wait below about 3 Mbps uplink. Uploaded a segment at a time as it arrives, at most one segment in
 * flight and the tail are left at Done.
 */
export class VoiceSegments implements VoiceRecording {
  private readonly rate: number
  /** Samples in a segment and in a 20 ms frame; bytes in a second. */
  private readonly segmentSamples: number
  private readonly frameSamples: number
  private readonly secondBytes: number
  private readonly lang: string
  /** The rest of a recording whose words were heard (a stream's takeover, voiceStream.ts): a short quiet one is sent too,
   *  from AFTER_WORDS_MIN_MS. */
  private readonly afterWords: boolean
  private readonly afterWordsBytes: number
  /** A note to Chief, answered as often with one word as with a sentence: short or quiet, it is sent. */
  private readonly short: boolean
  /** A stream has had this recording as it came, with no words for it: again() sends it so only to the fallback (#5340). */
  private readonly triedAsCame: boolean
  private readonly transcribe: SegmentTranscriber
  private readonly timer: SegmentTimer
  private readonly runningLevel: VoiceLevel
  private readonly frameLevels: FrameLevels
  /** The largest gain a segment went up with: 1 when every one went as it came. */
  private gain = 1
  private readonly count: SegmentCounts = { segments: 0, early: 0, retries: 0 }
  /** Audio not yet cut, kept as it came and joined once per cut: 8 KB chunks against a 1.92 MB segment. */
  private pending: Buffer[] = []
  private pendingBytes = 0
  private queue: Segment[] = []
  private attempt?: Attempt
  private readonly texts: string[] = []
  private readonly doubted: string[] = []
  private finishing = false
  private waiting?: { resolve(text: string): void; reject(error: unknown): void }
  /** Set by a failure that is not retried, or by abort(): nothing more is sent. */
  private stopped?: { error: unknown }
  /** A recording sent as one segment, as the dial sent it: what again() sends. */
  private asSent?: Buffer
  /** That recording went up raised. */
  private sentRaised = false
  /** Its answer offered the backend's fallback transcriber. */
  private offered = false

  constructor(options: { rate: number; lang: string; transcribe: SegmentTranscriber; timer: SegmentTimer; afterWords?: boolean; triedAsCame?: boolean; short?: boolean }) {
    const rate = recordingRate(options.rate)
    this.rate = rate
    this.segmentSamples = SEGMENT_SECONDS * rate
    this.frameSamples = Math.floor(rate / 50)
    this.secondBytes = rate * 2
    this.runningLevel = new VoiceLevel(rate)
    this.frameLevels = new FrameLevels(this.frameSamples)
    this.lang = options.lang
    this.afterWords = options.afterWords === true
    this.triedAsCame = options.triedAsCame === true
    this.short = options.short === true
    this.afterWordsBytes = Math.floor(rate * AFTER_WORDS_MIN_MS / 1000) * 2
    this.transcribe = options.transcribe
    this.timer = options.timer
  }

  push(chunk: Buffer): void {
    if (this.stopped || this.finishing) return
    this.pending.push(chunk)
    this.pendingBytes += chunk.length
    while (this.pendingBytes >= this.segmentSamples * 2) {
      const pending = Buffer.concat(this.pending, this.pendingBytes)
      const cut = cutAt(pending, this.rate)
      // A copy, so the segment's memory is freed once its upload settles instead of being held by the rest.
      const rest = Buffer.from(pending.subarray(cut))
      this.pending = [rest]
      this.pendingBytes = rest.length
      this.add(pending.subarray(0, cut))
    }
  }

  /** Called once, at Done: the pending audio is the last segment. */
  finish(): Promise<string> {
    this.finishing = true
    return new Promise<string>((resolve, reject) => {
      this.waiting = { resolve, reject }
      if (this.pendingBytes === 0) return this.next()
      const tail = Buffer.concat(this.pending, this.pendingBytes)
      this.pending = []
      this.pendingBytes = 0
      this.add(tail)
    })
  }

  abort(): void {
    if (!this.stopped) this.stop(new DOMException('Voice recording cancelled', 'AbortError'))
  }

  /** Complete once finish() has been called: the whole recording's peak, RMS and share of samples at full scale and
   *  whether the dial's gate heard it and whether it held speech, as the dial sent it; its voice and floor over 20 ms
   *  frames (voiceGain.ts); and the largest gain a segment went up with, in dB. */
  level(): RecordingLevel {
    return { ...this.runningLevel.read(), ...voiceOf(this.frameLevels), gain: decibels(this.gain) }
  }

  spokenFrom(fromMs: number, wordMs?: number): number { return this.runningLevel.spokenFrom(fromMs, wordMs) }
  mayHaveSpoken(fromMs?: number, toMs?: number): number { return this.runningLevel.mayHaveSpoken(fromMs, toMs) }

  /**
   * Once, after finish() gave no words, when the recording went up raised (#5173) or its answer offered the backend's
   * fallback (#5574): the recording sent again, always as the dial sent it, with no gain, so a raise that hurt cannot
   * miss twice; with a fallback offered, it asks for it. Its words, '' when it has none, fails, is aborted or takes over
   * `ms`, and how it ended, so the log tells a cut from a miss. Undefined, and nothing sent, for a recording of several
   * segments, one that went up as it came, here or in a stream, with no fallback offered, a second call, or no time left.
   */
  again(ms: number): Promise<{ text: string; end: AgainEnd }> | undefined {
    const pcm = this.asSent
    this.asSent = undefined
    if (!pcm || this.stopped || ms <= 0 || !((this.sentRaised && !this.triedAsCame) || this.offered)) return undefined
    const controller = new AbortController()
    const attempt: Attempt = { controller, timeout: undefined }
    this.attempt = attempt
    return new Promise(resolve => {
      // abort() and the timeout both abort it: no words. Marked before the abort, whose listener reads it.
      let timedOut = false
      controller.signal.addEventListener('abort', () => resolve({ text: '', end: timedOut ? 'timed out' : 'aborted' }), { once: true })
      attempt.timeout = this.timer.set(() => { timedOut = true; this.end(attempt); controller.abort() }, ms)
      this.transcribe(pcm, controller.signal, this.offered ? { fallback: true } : undefined)
        .then(answer => resolve({ text: typeof answer?.transcript === 'string' ? answer.transcript.trim() : '', end: 'answered' }),
          () => resolve({ text: '', end: 'failed' }))
        .finally(() => { if (this.attempt === attempt) this.end(attempt) })
    })
  }

  unsure(): string[] { return this.doubted }

  counts(): SegmentCounts {
    return { ...this.count }
  }

  private add(pcm: Buffer): void {
    this.runningLevel.add(pcm)
    // Each segment by its own voice: it goes up while the person still talks, before the rest is heard.
    const levels = new FrameLevels(this.frameSamples)
    levels.add(pcm)
    this.frameLevels.merge(levels)
    // The tail of a recording no segment was cut from is all of it: under a second with no speech in it, it is a press
    // with nothing said. It has no words, as an empty transcript has, and spends no upload or voice time. Not a note to
    // Chief: this misses two of three quiet "yes"es (voiceLevel.spec.ts, a hiss at its end at an RMS of 1000).
    if (this.finishing && this.count.segments === 0 && pcm.length < this.secondBytes && !this.short && !this.runningLevel.read().speech &&
      !(this.afterWords && pcm.length >= this.afterWordsBytes)) {
      return this.next()
    }
    const gain = gainFor(levels)
    this.gain = Math.max(this.gain, gain)
    // The whole recording, no segment cut before it: at most 60 s, which pending held already. A longer one is not kept,
    // as sending it all again would not fit in the dial's wait. One that goes up as it came is kept too, but again()
    // sends it only to the backend's fallback: to the same transcriber it is the same request, with the same answer
    // (#5340). raised() returns it unchanged at a gain of 1, so keeping it costs no copy.
    if (this.finishing && this.count.segments === 0 && this.queue.length === 0) {
      this.asSent = pcm
      this.sentRaised = gain !== 1
    }
    // Raised once, so a retry sends the same bytes.
    this.queue.push({ pcm: raised(pcm, gain), retry: false })
    this.next()
  }

  /** One upload in flight, in order: segments share one uplink, so a second at once would only slow the first. */
  private next(): void {
    const segment = this.attempt ? undefined : this.queue.shift()
    if (segment) this.start(segment)
    else this.settle()
  }

  private start(segment: Segment): void {
    if (segment.retry) this.count.retries++
    else {
      this.count.segments++
      if (!this.finishing) this.count.early++
    }
    const controller = new AbortController()
    const attempt: Attempt = { controller, timeout: undefined }
    this.attempt = attempt
    attempt.timeout = this.timer.set(() => {
      controller.abort()
      // The daemon's own line, so the voice catch-all shows it rather than its generic one (#5352).
      this.failed(attempt, segment, new DeviceLine('upload_timed_out'))
    }, ATTEMPT_TIMEOUT_MS)
    // The transcriber may ignore the signal (it awaits the access token before fetch): answered() and failed() drop
    // an answer to an attempt that timed out or was aborted, so it is never used. A throw in either (a transcript that
    // is not text: it is the backend's JSON) fails the recording, as it failed the turn when Done posted it whole; left
    // on this promise it would end the devices process, and finish() would never settle.
    this.transcribe(segment.pcm, controller.signal)
      .then(answer => this.answered(attempt, answer), error => this.failed(attempt, segment, error))
      .catch((error: unknown) => { if (!this.stopped) this.stop(error) })
  }

  private answered(attempt: Attempt, answer: Transcription): void {
    if (attempt !== this.attempt) return
    this.end(attempt)
    // Not checked to be text here: settle() fails the recording on one that is not.
    this.texts.push(answer.transcript)
    this.doubted.push(...answer.unsure ?? [])
    this.offered = answer.fallback === true
    this.next()
  }

  private failed(attempt: Attempt, segment: Segment, error: unknown): void {
    if (attempt !== this.attempt) return
    this.end(attempt)
    // Never after Done, so a recording under a minute makes one request after Done, as before segments.
    if (segment.retry || this.finishing) return this.stop(error)
    segment.retry = true
    this.queue.unshift(segment)
    this.next()
  }

  private end(attempt: Attempt): void {
    this.timer.clear(attempt.timeout)
    this.attempt = undefined
  }

  private stop(error: unknown): void {
    this.stopped = { error }
    this.queue = []
    this.pending = []
    this.pendingBytes = 0
    const attempt = this.attempt
    if (attempt) {
      this.end(attempt)
      attempt.controller.abort()
    }
    this.settle()
  }

  private settle(): void {
    const waiting = this.waiting
    if (!waiting) return
    if (this.stopped) waiting.reject(this.stopped.error)
    else if (this.attempt || this.queue.length > 0) return
    // Japanese is written without spaces between words; the backend's other languages put one between them.
    else waiting.resolve(this.texts.map(text => text.trim()).filter(Boolean).join(this.lang === 'ja' ? '' : ' '))
    this.waiting = undefined
  }
}
