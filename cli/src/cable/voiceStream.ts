import { WebSocket, type RawData } from 'ws'

import { VoiceLimit } from './deviceLine.js'
import { FrameLevels, voiceOf } from './voiceGain.js'
import { AFTER_WORDS_MS, isTooFew, VoiceLevel } from './voiceLevel.js'
import { raisesAny, recordingRate, VoiceSegments, type AgainEnd, type RecordingLevel, type SegmentCounts, type SegmentTimer,
  type SegmentTranscriber, type VoiceRecording } from './voiceSegments.js'

/** The backend's streaming speech socket (backend/src/lib/voiceStreamWs.ts). */
export const VOICE_STREAM_PATH = '/api/voice-stream-ws'
/** The upgrade's wait, for all that are tried: the sound of so long is sent on as one opens. */
export const STREAM_OPEN_MS = 6_000
/** One is open in half a second, and in under one in all of a day's fifty (2026-12-31). Past that it hangs, and another is tried beside it. */
export const STREAM_BESIDE_MS = 1_000
/** That other one has so long until a new one takes its place. The first is kept: a line that is only slow gets to its end. */
export const STREAM_ANEW_MS = 2_000
/** From the upgrade to `ready`. The backend gives Deepgram 3 s to open and says UPSTREAM_FAILED past them: this only
 *  bounds a backend that says nothing. */
export const STREAM_READY_MS = 4_000
/** Deepgram tells what it has made out about once a second, a quarter of one behind the sound: a look with no word in it is over by then,
 *  with as much again for a slow way. */
const LOOK_MS = 1_000
const LOOK_LATE_MS = 700
/** The end of the sound so far that says whether somebody speaks in it: more than the gap between two syllables. */
const NOW_MS = 400
const AS_LOUD = 0.7
const WORD_IN_MS = 2_000
/** From voice.end to a whole `done`. The backend's own finalize wait is 2 s, so a whole done lands before this. */
export const STREAM_FINAL_MS = 2_500
/** Where the fallback was asked for all of it at the pause, what it gave is taken from here on: 44 ends of 44 were there within 0.34 s (2026-12-31). */
export const AHEAD_FINAL_MS = 700
/** And of a note to Chief that no word has shown of by then. Words show a quarter of a second after they are said, and the Pro
 *  ends a note half a second after the last: what would come later is rare, and the microphone is shut meanwhile. */
export const NO_WORD_MS = 300
/** That holds where the way to the backend and back takes no more than this. Where it does, such a note is waited for as much
 *  longer: a short answer would be lost each time. */
const FAR_MS = 250
/** And nor does it where the dial heard a voice, or the stream has only just opened (NEW_MS) and had all the sound at once: there
 *  the stream's own last word is waited for, which takes it a third of a second as a rule. */
export const LAST_WORD_MS = 1_500
const NEW_MS = 2_000
/** So long after the dial's pause, 0.65 s after their last sound, the stream is sure of what they said: it is of a word 0.3 s after its end, and the way here
 *  takes up to 0.25 s. Where it is sure of nothing by then, or of far too little, the fallback is asked at once, while the microphone waits for more of them;
 *  whose words count is settled at the end, as ever:
 *  English said to a stream for Vietnamese had no word in 4 sentences of 12, and 1.9 s went by behind the end of each (2026-12-31). */
export const SURE_MS = 200
/** Each such clip is paid for. */
const AHEAD_MOST = 2
/** The longest and the largest clip the backend's fallback takes (FALLBACK_MAX_MS, and FALLBACK_MAX_BYTES past its room
 *  for the header, in backend/src/routes/voice.ts): voiceStream.spec.ts fails when they differ. Past either the route
 *  would ask Deepgram, which the stream already did, so the clip is not sent again. */
export const AGAIN_MAX_SECONDS = 305
export const AGAIN_MAX_BYTES = AGAIN_MAX_SECONDS * 16_000 * 2
/** How long the second ask for an empty rest may take: the person's confirmed words wait for it (#6306). */
const REST_AGAIN_MS = 15_000
/** The word lags a turn keeps for its p50: about 25 minutes of partials, past the 615 s a turn may run. */
const LAGS_MAX = 2_048
/** The confirmed words a turn may hold, in characters: over 100 a second for all of its 615 s, where fast speech is about
 *  30, so only a broken backend passes it. */
const CONFIRMED_MAX = 64 * 1024
/** The backend's frames: a result's text is at most 4 KB. */
const MAX_PAYLOAD = 64 * 1024

/** The backend's error codes; any other is `unknown`, so no other text reaches the log. */
const STREAM_CODES: ReadonlySet<string> = new Set(['DAILY_VOICE_LIMIT_REACHED', 'VOICE_QUOTA_UNAVAILABLE',
  'UPSTREAM_FAILED', 'UPSTREAM_SLOW', 'TOO_LONG', 'BAD_AUDIO'])

/** Where a recording streams, and the account's sign-in it carries as its first subprotocol (cableHost.ts). */
export interface VoiceStreamDial { url: string; token(options?: { force?: boolean; failedToken?: string }): Promise<string> }

type Phase = 'opening' | 'live' | 'done' | 'gone'
/** The fallback, asked for the first [ms] of the sound. */
interface Ask { ms: number; controller: AbortController; answer: Promise<{ text: string; end: AgainEnd }>; got?: { text: string; end: AgainEnd } }
type StreamEnd = 'done' | 'batch' | 'again' | 'error'

/**
 * One dial's Talk turn or Reply streamed to the backend as it is spoken (#5666, #5916, design §5.3, §5.4): the final
 * text is one finalize round trip after the tap that stops. The dial is shown no words as they come: it keeps its own
 * Listening screen (#5804).
 *
 * The audio is kept as it came, so when the stream cannot give a final it trusts (it would not open, dropped, said an
 * error, or no whole `done` came within 2.5 s of the end), the words it confirmed stay, and only the audio after the
 * last of them goes to a fresh VoiceSegments, today's path, with the chunks still to come. So does a quiet recording a
 * whole `done` had no words for, all of it: today's path raises it, and the stream sent it as it came. A rest that holds
 * speech and comes back with no words is asked for once more, as a whole such turn is (again()). A day's quota
 * spent ends the turn in the daily limit's words instead: today's path would be refused the same way.
 *
 * A note to Chief (`short`) that no word came of is none of these: it is the room, which ends a recording many times in a
 * talk, and the microphone stays shut until it is answered. Raised, it was an "I" that Chief answered (2026-12-29). Only one
 * in which the dial's ear or its gate heard somebody is asked for once more, and that already as they pause (paused()).
 */
export class VoiceStream implements VoiceRecording {
  private readonly rate: number
  private readonly lang: string
  private readonly joiner: string
  private readonly dial: VoiceStreamDial
  private readonly transcribe: SegmentTranscriber
  private readonly timer: SegmentTimer
  private readonly againByMs: number
  private readonly short: boolean
  private readonly now: () => number
  private readonly log: (line: string) => void
  /** The recording as it came: what a takeover and again() send. Bounded by the session's VOICE_MAX_BYTES. */
  private chunks: Buffer[] = []
  private bytes = 0
  /** Chunks that came before `ready`: the backend refuses audio before it. */
  private queue: Buffer[] = []
  private phase: Phase = 'opening'
  private ws?: WebSocket
  /** Those that are not open yet, two at most and the oldest first: the first to open is the stream, and the others are let go. */
  private trying: WebSocket[] = []
  private beside?: unknown
  private openedAt = 0
  private tries = 0
  /** The token the socket was opened with, for the one refresh a 401 earns. */
  private token = ''
  private refreshed = false
  /** The upgrade's or `ready`'s wait. */
  private opening?: unknown
  /** The final's wait, from voice.end. */
  private final?: unknown
  /** The words Deepgram confirmed, joined, and where the last of them ends in the audio, in ms. */
  private confirmed = ''
  private confirmedMs = 0
  /** Those it may still change, after the confirmed ones, and how far into the audio it has listened. */
  private tentative = ''
  private listenedMs = 0
  /** The way to the backend and back, measured as the stream opens. */
  private tripMs?: number
  private liveAt = 0
  /** The dial's own ear heard somebody in it. */
  private isVoice = false
  /** The words of each that the backend says are doubted. */
  private doubted: string[] = []
  private tentativeDoubted: string[] = []
  private readonly terms: readonly string[]
  /** Whether the backend takes them: none has said so before it is ready. */
  private takesTerms: boolean | undefined
  private readonly more?: () => void
  private readonly opened?: (limit?: VoiceLimit) => void
  private batch?: VoiceSegments
  /** The spent day's words, said at the end. */
  private refusal?: VoiceLimit
  private finishing = false
  private waiting?: { resolve(text: string): void; reject(error: unknown): void }
  private settled = false
  private aborted = false
  /** A whole `done` with no words: again() may ask the fallback, once. */
  private emptyDone = false
  private againUsed = false
  private asked?: Ask
  /** The fallback is asked ahead of the end: the wait for it at a pause, how many times it was, and what came of it, for the log. */
  private sure?: unknown
  private aheads = 0
  private aheadAt = 0
  private aheadMs?: number
  private isAheadUsed = false
  private retries = 0
  private meter?: RecordingLevel
  /** Of all of its sound, whoever gives the words. */
  private readonly heardIn: VoiceLevel
  /** A takeover made nothing out of the rest, behind words that were sure. */
  private isRestWordless = false
  // The turn's line (design §7): numbers only.
  private firstChunkAt?: number
  private endAt = 0
  private openMs?: number
  private firstMs?: number
  private finalMs?: number
  private partials = 0
  private readonly lags: number[] = []
  private end?: StreamEnd
  private kind = 'none'
  private reported = false

  constructor(options: { rate: number; lang: string; dial: VoiceStreamDial; transcribe: SegmentTranscriber;
    timer: SegmentTimer; /** From voice.end, how long a second ask may run until. */ againByMs: number;
    /** As VoiceSegments has it, for what a takeover hands it. */ short?: boolean;
    /** Told as `soFar` may have more. */ more?: () => void;
    /** Told that the backend listens, or that the day of voice is used up: where it knows that as it opens, before anybody has spoken. */ opened?: (limit?: VoiceLimit) => void;
    /** The words the turn is likely to hold (voiceTerms.ts). */ terms?: readonly string[]; now?: () => number; log(line: string): void }) {
    this.rate = recordingRate(options.rate)
    this.lang = options.lang
    // As VoiceSegments joins its texts: Japanese is written without spaces between words.
    this.joiner = options.lang === 'ja' ? '' : ' '
    this.dial = options.dial
    this.transcribe = options.transcribe
    this.timer = options.timer
    this.againByMs = options.againByMs
    this.short = options.short === true
    this.more = options.more
    this.opened = options.opened
    this.terms = options.terms ?? []
    this.now = options.now ?? (() => performance.now())
    this.log = options.log
    this.heardIn = new VoiceLevel(this.rate)
    // Opened at once, so the first audio does not wait for it.
    this.open()
  }

  push(chunk: Buffer): void {
    if (this.aborted || this.finishing) return
    this.chunks.push(chunk)
    this.heardIn.add(chunk)
    this.bytes += chunk.length
    this.firstChunkAt ??= this.now()
    // The backend tells only of what has a word in it, so after a final one the next second is known by its silence.
    if (this.phase === 'live' && this.confirmed && !this.tentative && this.soundMs() - this.listenedMs >= LOOK_MS + LOOK_LATE_MS) {
      this.listenedMs += LOOK_MS
      this.more?.()
    }
    if (this.batch) this.batch.push(chunk)
    else if (this.phase === 'live') this.ws?.send(chunk)
    else if (this.phase === 'opening') this.queue.push(chunk)
  }

  /** Called once, at voice.end. */
  finish(isVoice = false): Promise<string> {
    this.finishing = true
    this.clearSure()
    this.isVoice = isVoice
    this.endAt = this.now()
    const finished = new Promise<string>((resolve, reject) => { this.waiting = { resolve, reject } })
    // Nothing answers, and they are through: the clip waits for no line.
    if (this.phase === 'opening' && !this.ws && this.endAt - this.openedAt >= STREAM_BESIDE_MS) this.takeOver('open_timeout')
    else if (this.refusal) this.fail(this.refusal)
    else if (this.batch) this.finishBatch()
    else if (this.short && this.phase === 'live' && !this.confirmed && !this.tentative) {
      this.meter = this.read()
      const { speech, heard } = this.meter, isVoiceOrNew = isVoice || heard || this.endAt - this.liveAt < NEW_MS
      const ms = (isVoiceOrNew ? LAST_WORD_MS : speech ? NO_WORD_MS : 0) + this.farMs()
      if (ms > 0) this.last(ms, () => this.nothing('no_word'))
      else this.nothing('nobody')
    } else {
      const ahead = this.ahead(), takesOver = (): void => this.takeOver('final_timeout')
      if (ahead && (this.confirmed || this.tentative)) this.last(AHEAD_FINAL_MS + this.farMs(), () => {
        this.final = this.timer.set(takesOver, Math.max(0, STREAM_FINAL_MS - AHEAD_FINAL_MS - this.farMs()))
        void ahead.answer.then(({ text }) => this.takeAhead(text))
      })
      else this.last(STREAM_FINAL_MS, takesOver)
      // Read once, the finalize on its way: the whole recording is in.
      this.meter = this.read()
    }
    return finished
  }

  /** What a slow way to the backend and back adds to each wait for it. */
  private farMs(): number { return this.tripMs !== undefined && this.tripMs > FAR_MS ? this.tripMs : 0 }

  abort(): void {
    if (this.aborted) return
    this.aborted = true
    if (!this.settled) {
      this.end = this.end === 'batch' ? 'batch' : 'error'
      if (this.end === 'error' && !this.refusal) this.kind = 'aborted'
    }
    this.leave()
    this.clearFinal()
    this.batch?.abort()
    this.clearSure()
    this.asked?.controller.abort()
    this.fail(new DOMException('Voice recording cancelled', 'AbortError'))
    this.chunks = []
    this.queue = []
    this.report()
  }

  /** The kept clip read as VoiceSegments reads a recording, with no gain: the stream sends it as it came. A takeover's
   *  is today's path's own, of the rest alone, but for how long somebody spoke. */
  level(): RecordingLevel {
    return this.batch ? { ...this.batch.level(), spoken: this.spokenFrom(0) } : this.meter ?? this.read()
  }

  /**
   * After a whole `done` with no words, for a recording that held speech: the kept clip, as it came, to the backend's
   * fallback transcriber, since the stream has tried Deepgram already (design §5.3). Once, for a clip the fallback
   * takes. A takeover's is today's path's own. [isTooFew]: it gave words, but far too few: the whole clip goes, whoever gave them.
   */
  again(ms: number, isTooFew = false): Promise<{ text: string; end: AgainEnd }> | undefined {
    if (this.batch && !isTooFew) return this.batch.again(ms)
    const used = this.againUsed
    this.againUsed = true
    if (used || !(this.emptyDone || isTooFew) || this.aborted || ms <= 0 || !this.isFit()) return undefined
    this.retries = 1
    this.end = 'again'
    const ahead = this.ahead()
    this.isAheadUsed = ahead !== undefined
    const { controller, answer } = ahead ?? this.ask()
    return new Promise(resolve => {
      let timedOut = false
      controller.signal.addEventListener('abort', () => resolve({ text: '', end: timedOut ? 'timed out' : 'aborted' }), { once: true })
      const timeout = this.timer.set(() => { timedOut = true; controller.abort() }, ms)
      void answer.then(resolve).finally(() => this.timer.clear(timeout))
    })
  }

  /** The dial says that they stopped for a moment. Where the stream has no word by then, or far too few for the sound, all is asked for at once, and nowhere else: it is
   *  charged to their day once more. Of 490 so asked 31 were used, 30 of them with no word and one with too few (2026-12-31). [isKnown]: asked by when it would be sure of them: whether somebody else is. */
  paused(isKnown?: () => boolean): void {
    if (this.sure !== undefined || this.aheads >= AHEAD_MOST || this.finishing || this.phase !== 'live' || this.ahead()) return
    this.sure = this.timer.set(() => {
      this.sure = undefined
      if (this.phase !== 'live' || !this.isFit() || isKnown?.() || this.hasEnough()) return
      this.aheads++
      this.aheadAt = this.now()
      const ask = this.ask()
      void ask.answer.then(() => {
        if (this.asked === ask) this.aheadMs = this.now() - this.aheadAt
      })
    }, SURE_MS + this.farMs())
  }

  /** It has told of words, sure of them or not, that can take as long to say as was spoken. */
  private hasEnough(): boolean {
    const text = this.soFar()?.text ?? ''
    return text !== '' && !isTooFew(text, this.spokenFrom(0))
  }

  /** The stream is sure of words, and they can be all of what was said. */
  isSure(): boolean {
    return this.confirmed !== '' && !isTooFew(this.confirmed, this.spokenFrom(0)) && this.spokenFrom(this.confirmedMs) <= AFTER_WORDS_MS
  }

  /** The dial says that they go on: what was asked for is not all of it. */
  wentOn(): void {
    this.clearSure()
    this.dropAhead()
  }

  private dropAhead(): void {
    this.asked?.controller.abort()
    this.asked = undefined
  }

  /** What was asked for at a pause, where all was still since and it did not fail. */
  private ahead(): Ask | undefined {
    const { asked } = this
    return asked && (!asked.got || asked.got.end === 'answered') && this.heardIn.isStillFrom(asked.ms) ? asked : undefined
  }

  /** The fallback takes a clip so long. */
  private isFit(): boolean { return this.bytes <= Math.min(AGAIN_MAX_SECONDS * this.rate * 2, AGAIN_MAX_BYTES) }

  /** Asks the fallback for all there is of it, and no more for less. */
  private ask(): Ask {
    this.dropAhead()
    const controller = new AbortController()
    const ask: Ask = { ms: this.soundMs(), controller, answer: this.transcribe(this.clip(), controller.signal, { fallback: true })
      .then(answer => ({ text: typeof answer?.transcript === 'string' ? answer.transcript.trim() : '', end: 'answered' as const }),
        () => ({ text: '', end: 'failed' as const }))
      .then(got => ask.got = got) }
    this.asked = ask
    return ask
  }

  counts(): SegmentCounts {
    return this.batch?.counts() ?? { segments: 1, early: 0, retries: this.retries }
  }

  unsure(): string[] { return [...this.doubted, ...this.batch?.unsure() ?? []] }

  /** It takes sound still: neither over nor failed. */
  get waits(): boolean { return this.phase === 'opening' || this.phase === 'live' }

  /** They speak now, though no word of it is known yet: the last of the sound is about as loud as the two seconds up to [wordMs], in which
   *  their last word was. Others in the room are further from the microphone. */
  speaks(wordMs: number): boolean {
    const pcm = this.clip(), at = (ms: number) => Math.max(0, Math.round(ms / 1_000 * this.rate) * 2)
    const loudest = (fromMs: number, toMs: number, of: number) => {
      const levels = new FrameLevels(Math.floor(this.rate / 50))
      levels.add(pcm.subarray(at(fromMs), at(toMs)))
      return levels.at(1 - of)
    }
    const now = loudest(this.soundMs() - NOW_MS, this.soundMs(), 1 / 4)
    return now > 0 && now >= AS_LOUD * loudest(wordMs - WORD_IN_MS, wordMs, 1 / 10)
  }

  /** Of a stream only: how far it had listened as it was sure of them is known. Speech that it missed before that is not behind them. */
  spokenAfter(): number {
    return !this.confirmed || (this.batch ? !this.isRestWordless : this.tentative) ? 0 : this.spokenFrom(this.confirmedMs)
  }

  isNear(fromMs: number, toMs?: number): boolean { return this.heardIn.isNear(fromMs, toMs) }
  isNearAnew(fromMs: number): boolean { return this.heardIn.isNearAnew(fromMs) }
  isOneBreath(fromMs: number, toMs: number): boolean { return this.heardIn.isOneBreath(fromMs, toMs) }
  runsIn(toMs: number): boolean { return this.heardIn.runsIn(toMs) }
  behindNear(fromMs: number, toMs: number): { share: number; isPause: boolean } { return this.heardIn.behindNear(fromMs, toMs) }

  spokenFrom(fromMs: number, wordMs?: number): number { return this.heardIn.spokenFrom(fromMs, wordMs) }
  mayHaveSpoken(fromMs?: number, toMs?: number): number { return this.heardIn.mayHaveSpoken(fromMs, toMs) }

  private soundMs(): number { return this.bytes / 2 / this.rate * 1_000 }

  soFar(): { text: string; behindMs: number; listenedMs: number; isFinal: boolean; unsure: string[]; farMs?: number } | undefined {
    if (this.phase !== 'live') return undefined
    const farMs = this.farMs()
    return { ...(farMs && { farMs }), unsure: [...this.doubted, ...this.tentativeDoubted], text: [this.confirmed, this.tentative].filter(Boolean).join(this.joiner), behindMs: this.soundMs() - this.listenedMs, listenedMs: this.listenedMs, isFinal: !this.tentative }
  }

  /** A URL or token the socket refuses throws as it is made: the batch path, never a rejection left unhandled, which
   *  would end the devices process. */
  private open(): void {
    this.connect().catch(() => this.takeOver('bad_dial'))
  }

  private async connect(): Promise<void> {
    this.openedAt = this.now()
    this.tries = 0
    this.triesBeside(STREAM_BESIDE_MS)
    this.opening = this.timer.set(() => { this.opening = undefined; this.takeOver('open_timeout') }, STREAM_OPEN_MS)
    let token: string
    try {
      token = await (this.refreshed ? this.dial.token({ force: true, failedToken: this.token }) : this.dial.token())
    } catch {
      return this.takeOver('token')
    }
    if (this.phase !== 'opening' || this.aborted) return
    this.token = token
    this.dialOne()
  }

  private triesBeside(ms: number): void {
    this.beside = this.timer.set(() => {
      this.beside = undefined
      if (this.finishing) return this.takeOver('open_timeout')
      this.triesBeside(STREAM_ANEW_MS)
      // Without a token yet there is none to have another beside it.
      if (!this.trying.length) return
      this.letGo(this.trying.splice(1))
      this.dialOne()
    }, ms)
  }

  private dialOne(): void {
    this.tries++
    // Said at the opening, and only with words to name: any other stream is the service's as it always was.
    const ws = new WebSocket(`${this.dial.url}${this.terms.length ? '&terms=1' : ''}`, [this.token], { perMessageDeflate: false, maxPayload: MAX_PAYLOAD })
    this.trying.push(ws)
    let status = 0
    ws.on('unexpected-response', (_request, response) => {
      status = response.statusCode ?? 0
      response.resume()
      ws.terminate()
    })
    // Every failure ends in `close`, which decides.
    ws.on('error', () => undefined)
    ws.on('open', () => {
      if (!this.trying.includes(ws)) return
      this.ws = ws
      this.trying = this.trying.filter((one) => one !== ws)
      this.clearOpening()
      this.opening = this.timer.set(() => { this.opening = undefined; this.takeOver('ready_timeout') }, STREAM_READY_MS)
    })
    ws.on('message', (data: RawData, binary: boolean) => {
      if (this.ws === ws && !binary) this.frame(data)
    })
    ws.on('close', () => {
      const isTried = this.trying.includes(ws)
      if (this.ws !== ws && !isTried) return
      if (isTried) this.trying = this.trying.filter((one) => one !== ws)
      else this.ws = undefined
      // One that only broke off says nothing of the one beside it.
      if (status || !this.trying.length) this.closed(status)
    })
  }

  private closed(status: number): void {
    if (status === 401 && !this.refreshed && this.phase === 'opening') {
      this.refreshed = true
      this.clearOpening()
      this.open()
    } else if (this.phase === 'opening' || this.phase === 'live') {
      this.takeOver(status ? `http${status}` : this.phase === 'opening' ? 'unopened' : 'dropped')
    }
  }

  private frame(data: RawData): void {
    let frame: { type?: unknown; text?: unknown; final?: unknown; end?: unknown; code?: unknown; partial?: unknown; terms?: unknown; unsure?: unknown; resetAt?: unknown }
    try {
      frame = JSON.parse(data.toString()) as typeof frame
    } catch {
      return this.takeOver('unknown')
    }
    if (!frame || typeof frame !== 'object') return this.takeOver('unknown')
    if (frame.type === 'ready' && this.phase === 'opening') return this.ready(frame.terms === true)
    if (frame.type === 'partial' && this.phase === 'live') return this.partial(frame)
    if (frame.type === 'done' && this.phase === 'live') {
      if (!this.finishing) return this.takeOver('unknown')
      if (frame.partial === true) return this.takeOver('partial')
      const text = typeof frame.text === 'string' ? frame.text.trim() : ''
      // A quiet voice the gate did not hear, which today's path would raise. Once: the takeover hears no later frame. It
      // raises nothing under a second: a word that short, and speech today's path would not raise, are again()'s, which
      // asks the fallback. Read only here, so a turn with words, or speech the gate heard, does not pay for it.
      if (!text && !this.short && !this.level().heard && raisesAny(this.clip(), this.rate)) return this.takeOver('quiet')
      this.phase = 'done'
      this.emptyDone = !text && (!this.short || this.isVoice || this.level().heard)
      this.doubted = wordsOf(frame.unsure)
      this.end = 'done'
      this.leave()
      return this.settle(text)
    }
    if (frame.type === 'error') {
      const code = typeof frame.code === 'string' && STREAM_CODES.has(frame.code) ? frame.code : 'unknown'
      // A spent day only: today's path would be refused the same way, so the turn ends in the daily limit's words.
      // A quota the backend could not read is the batch route's to read again.
      if (code === 'DAILY_VOICE_LIMIT_REACHED') return this.refuse(new VoiceLimit(frame.resetAt), code)
      return this.takeOver(code)
    }
  }

  /** [takesTerms]: a backend from before them ends the stream on a frame it does not know. */
  private ready(takesTerms: boolean): void {
    this.phase = 'live'
    this.takesTerms = takesTerms
    this.clearOpening()
    this.liveAt = this.now()
    this.opened?.()
    // How long its sound waited for it: one that was open before had none yet.
    this.openMs = this.firstChunkAt === undefined ? 0 : this.liveAt - this.firstChunkAt
    this.ws?.once('pong', () => { this.tripMs = this.now() - this.liveAt })
    this.ws?.ping()
    if (takesTerms && this.terms.length) this.send({ type: 'terms', terms: this.terms })
    for (const chunk of this.queue) this.ws?.send(chunk)
    this.queue = []
    if (this.finishing) this.send({ type: 'finalize' })
  }

  private partial(frame: { text?: unknown; final?: unknown; end?: unknown; unsure?: unknown }): void {
    this.partials++
    const text = typeof frame.text === 'string' ? frame.text.trim() : ''
    const endMs = typeof frame.end === 'number' && Number.isFinite(frame.end) && frame.end >= 0 ? frame.end * 1000 : undefined
    const at = this.now()
    if (this.firstChunkAt !== undefined) {
      if (text && this.firstMs === undefined) this.firstMs = at - this.firstChunkAt
      if (endMs !== undefined && this.lags.length < LAGS_MAX) this.lags.push(at - (this.firstChunkAt + endMs))
    }
    if (endMs !== undefined) this.listenedMs = Math.max(this.listenedMs, endMs)
    this.tentative = frame.final === true ? '' : text
    this.tentativeDoubted = frame.final === true ? [] : wordsOf(frame.unsure)
    if (frame.final !== true) return this.more?.()
    if (text) this.confirmed = this.confirmed ? this.confirmed + this.joiner + text : text
    this.doubted.push(...wordsOf(frame.unsure))
    if (this.confirmed.length > CONFIRMED_MAX) {
      // No word of such a stream is trusted, nor where one ends: today's path hears the whole recording.
      this.confirmed = ''
      this.confirmedMs = 0
      this.doubted = []
      return this.takeOver('unknown')
    }
    if (endMs !== undefined) this.confirmedMs = Math.max(this.confirmedMs, endMs)
    this.more?.()
  }

  /** Asks for the stream's last words, and gives them [ms]. */
  private last(ms: number, late: () => void): void {
    // Before ready, ready() sends it after the queued audio.
    if (this.phase === 'live') this.send({ type: 'finalize' })
    this.final = this.timer.set(() => { this.final = undefined; late() }, ms)
  }

  /** A note to Chief that no word came of: over, whatever the stream still has to say. */
  private nothing(kind: string): void {
    this.phase = 'done'
    this.end = 'done'
    this.kind = kind
    this.emptyDone = this.isVoice || this.meter!.heard
    this.leave()
    this.settle('')
  }

  /**
   * The stream gave no final it can trust: close it and hear nothing more from it, and hand the audio after the last
   * confirmed word, and the chunks still to come, to today's path (design §5.4).
   */
  private takeOver(kind: string): void {
    if (this.phase === 'done' || this.phase === 'gone' || this.aborted) return
    this.phase = 'gone'
    this.end = 'batch'
    this.kind = kind
    this.leave()
    this.clearFinal()
    // After confirmed words, a short quiet rest may still hold the last of them (from 250 ms: VoiceSegments).
    const batch = new VoiceSegments({ rate: this.rate, lang: this.lang, transcribe: this.transcribe, timer: this.timer,
      afterWords: this.confirmed !== '', triedAsCame: kind === 'quiet', short: this.short })
    this.batch = batch
    // Whole samples, so no sample is split.
    const from = Math.min(this.bytes, Math.floor(this.confirmedMs * this.rate / 1000) * 2)
    if (this.bytes > from) batch.push(this.clip().subarray(from))
    this.queue = []
    if (this.finishing) this.finishBatch()
  }

  /** The stream does not end, and the fallback had all of it since the pause: its words are what they said. */
  private takeAhead(text: string): void {
    if (this.phase !== 'live' || this.aborted || this.isSure() || !text || isTooFew(text, this.spokenFrom(0))) return
    this.phase = 'gone'
    this.end = 'again'
    this.kind = 'final_timeout'
    this.againUsed = this.isAheadUsed = true
    // What it had made out is not what counts, so neither is what it missed or doubts.
    this.confirmed = this.tentative = ''
    this.doubted = []
    this.leave()
    this.settle(text)
  }

  private finishBatch(): void {
    const batch = this.batch!
    batch.finish().then(text => text || !this.confirmed ? text : this.restAgain(batch)).then(
      text => { this.isRestWordless = !text.trim(); this.settle([this.confirmed, text].map(part => part.trim()).filter(Boolean).join(this.joiner)) },
      error => this.fail(error))
  }

  /** The words of a rest that came back with none though it held speech: the confirmed ones would otherwise
   *  go without it, and nothing would say so. '' when there are still none. */
  private async restAgain(batch: VoiceSegments): Promise<string> {
    const ms = Math.min(REST_AGAIN_MS, this.againByMs - (this.now() - this.endAt))
    const again = batch.level().speech ? await batch.again(ms) : undefined
    if (!again) return ''
    this.log(`cable: voice rest again · ${again.end === 'answered' ? `transcript=${again.text.length}` : again.end}`)
    this.end = 'again'
    return again.text
  }

  private refuse(line: VoiceLimit, kind: string): void {
    if (this.phase === 'done' || this.phase === 'gone' || this.aborted) return
    this.phase = 'gone'
    this.refusal = line
    this.end = 'error'
    this.kind = kind
    this.leave()
    this.clearFinal()
    this.queue = []
    this.opened?.(line)
    if (this.finishing) this.fail(line)
  }

  private settle(text: string): void {
    if (this.settled || !this.waiting) return
    this.settled = true
    this.clearFinal()
    this.finalMs = this.now() - this.endAt
    this.waiting.resolve(text)
  }

  private fail(error: unknown): void {
    if (this.settled || !this.waiting) return
    this.settled = true
    this.clearFinal()
    this.finalMs = this.now() - this.endAt
    this.waiting.reject(error)
  }

  /** Stops hearing the socket; an open one is told `close` first, so the backend ends its stream unpaid. */
  private leave(): void {
    this.clearOpening()
    const ws = this.ws
    this.ws = undefined
    if (!ws) return
    if (ws.readyState === WebSocket.OPEN) {
      this.send({ type: 'close' }, ws)
      ws.close(1000)
    } else {
      ws.terminate()
    }
  }

  private send(frame: { type: string; terms?: readonly string[] }, ws = this.ws): void {
    try { ws?.send(JSON.stringify(frame)) } catch { /* its close says so */ }
  }

  private clearSure(): void {
    if (this.sure !== undefined) this.timer.clear(this.sure)
    this.sure = undefined
  }

  private clearOpening(): void {
    if (this.opening !== undefined) this.timer.clear(this.opening)
    if (this.beside !== undefined) this.timer.clear(this.beside)
    this.opening = this.beside = undefined
    this.letGo(this.trying.splice(0))
  }

  /** None is left open that nobody uses. */
  private letGo(some: WebSocket[]): void { for (const ws of some) ws.terminate() }

  private clearFinal(): void {
    if (this.final !== undefined) this.timer.clear(this.final)
    this.final = undefined
  }

  private clip(): Buffer {
    if (this.chunks.length > 1) this.chunks = [Buffer.concat(this.chunks, this.bytes)]
    return this.chunks[0] ?? Buffer.alloc(0)
  }

  private read(): RecordingLevel {
    const pcm = this.clip()
    const frames = new FrameLevels(Math.floor(this.rate / 50))
    frames.add(pcm)
    return { ...this.heardIn.read(), ...voiceOf(frames), gain: 0 }
  }

  /** The turn's one line, numbers only (design §7). */
  private report(): void {
    // Opened ahead, and nothing was said.
    if (this.reported || (this.aborted && this.firstChunkAt === undefined)) return
    this.reported = true
    const ms = (value: number | undefined) => value === undefined ? '-' : String(Math.round(value))
    const lags = [...this.lags].sort((a, b) => a - b)
    const taken = this.takesTerms === undefined ? '-' : this.takesTerms ? 'yes' : 'no'
    this.log(`cable: voice stream ${this.terms.length ? `terms=${this.terms.length} taken=${taken} ` : ''}${this.tries > 1 ? `tries=${this.tries} ` : ''}open=${ms(this.openMs)} trip=${ms(this.tripMs)} first=${ms(this.firstMs)} ` +
      `lag=${ms(lags[Math.floor(lags.length / 2)])} partials=${this.partials} ` +
      `final=${ms(this.finalMs)} end=${this.end ?? 'error'} kind=${this.kind}`)
    if (this.aheads) this.log(`cable: voice asked ahead · asks=${this.aheads} took=${ms(this.aheadMs)} before=${ms(this.endAt - this.aheadAt)} used=${this.isAheadUsed ? 1 : 0}`)
  }
}

/** The words a backend's frame says are doubted: an older one says none. */
export const wordsOf = (unsure: unknown): string[] => Array.isArray(unsure) ? unsure.filter((word) => typeof word === 'string') : []
