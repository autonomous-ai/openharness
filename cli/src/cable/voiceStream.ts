import { WebSocket, type RawData } from 'ws'

import { DeviceLine } from './deviceLine.js'
import { FrameLevels, voiceOf } from './voiceGain.js'
import { VoiceLevel } from './voiceLevel.js'
import { recordingRate, VoiceSegments, type AgainEnd, type RecordingLevel, type SegmentCounts, type SegmentTimer,
  type SegmentTranscriber, type VoiceRecording } from './voiceSegments.js'

/** The backend's streaming speech socket (backend/src/lib/voiceStreamWs.ts). */
export const VOICE_STREAM_PATH = '/api/voice-stream-ws'
/** The upgrade's wait. */
export const STREAM_OPEN_MS = 3_000
/** From the upgrade to `ready`. The backend gives Deepgram 3 s to open and says UPSTREAM_FAILED past them: this only
 *  bounds a backend that says nothing. */
export const STREAM_READY_MS = 4_000
/** From voice.end to a whole `done`. The backend's own finalize wait is 2 s, so a whole done lands before this. */
export const STREAM_FINAL_MS = 2_500
/** At most one `voice.partial` per this. */
export const PARTIAL_EVERY_MS = 200
/** A partial's text: the Pro's buffer is 512 bytes. */
export const PARTIAL_TEXT_MAX_BYTES = 400
/** How far past the cut the front looks for a word's start. */
const WORD_REACH_BYTES = 40
/** The fallback's longest clip, the route's FALLBACK_MAX_MS: a longer one is not sent again. */
const AGAIN_MAX_SECONDS = 60
/** The word lags a turn keeps for its p50: about 25 minutes of partials, past the 615 s a turn may run. */
const LAGS_MAX = 2_048
/** The backend's frames: a result's text is at most 4 KB. */
const MAX_PAYLOAD = 64 * 1024

/** The backend's error codes; any other is `unknown`, so no other text reaches the log. */
const STREAM_CODES: ReadonlySet<string> = new Set(['DAILY_VOICE_LIMIT_REACHED', 'VOICE_QUOTA_UNAVAILABLE',
  'UPSTREAM_FAILED', 'UPSTREAM_SLOW', 'TOO_LONG', 'BAD_AUDIO'])

/** Where a recording streams, and the account's sign-in it carries as its first subprotocol (cableHost.ts). */
export interface VoiceStreamDial { url: string; token(options?: { force?: boolean; failedToken?: string }): Promise<string> }

export type PartialState = 'live' | 'batch'
/** What the Pro shows while the person talks: `text` the confirmed words, then the interim ones; `stable` the UTF-8
 *  bytes of it that are confirmed; `cut` when older words were dropped from the front; `batch` once the stream failed
 *  and today's path took over (design §5.2). */
export interface PartialView { text: string; stable: number; cut: boolean; state: PartialState }

/**
 * The words on the Pro's glass: NFC, so its precomposed Vietnamese letters match, and at most 400 UTF-8 bytes, cut from
 * the front at a word (at a character in a run with no space, Japanese's or an emoji's). `stable` falls between
 * characters, as the confirmed text ends on one.
 */
export function partialView(confirmed: string, interim: string, joiner: string, state: PartialState): PartialView {
  // Normalised whole: a combining mark that opens the interim words joins the confirmed letter before it, which is then
  // no longer confirmed as it reads.
  const whole = (confirmed && interim ? confirmed + joiner + interim : confirmed || interim).normalize('NFC')
  const head = confirmed.normalize('NFC')
  let same = 0
  while (same < head.length && head.charCodeAt(same) === whole.charCodeAt(same)) same++
  if (same < head.length && same > 0 && /[\ud800-\udbff]/.test(whole[same - 1]!)) same--
  const headBytes = Buffer.byteLength(whole.slice(0, same))
  const bytes = Buffer.from(whole)
  if (bytes.length <= PARTIAL_TEXT_MAX_BYTES) return { text: whole, stable: headBytes, cut: false, state }
  let from = bytes.length - PARTIAL_TEXT_MAX_BYTES
  while ((bytes[from]! & 0xc0) === 0x80) from++
  // To the next word only when it starts close by: a long run with no space (Japanese, a path) is cut at a character.
  if (bytes[from - 1] !== 0x20) {
    const space = bytes.subarray(from, from + WORD_REACH_BYTES).indexOf(0x20)
    if (space !== -1 && from + space + 1 < bytes.length) from += space + 1
  }
  while (bytes[from] === 0x20) from++
  return { text: bytes.subarray(from).toString('utf8'), stable: Math.max(0, headBytes - from), cut: true, state }
}

/** One view per change, at most one per PARTIAL_EVERY_MS: the newest waits for its turn, and an older one waiting is
 *  dropped for it. */
class PartialPacer {
  private last?: PartialView
  private lastAt = -Infinity
  private waiting?: PartialView
  private handle?: unknown
  private stopped = false

  constructor(private readonly timer: SegmentTimer, private readonly now: () => number,
    private readonly show: (view: PartialView) => void) {}

  offer(view: PartialView): void {
    if (this.stopped) return
    this.waiting = view
    if (this.handle !== undefined) return
    const wait = this.lastAt + PARTIAL_EVERY_MS - this.now()
    if (wait <= 0) this.flush()
    else this.handle = this.timer.set(() => { this.handle = undefined; this.flush() }, wait)
  }

  stop(): void {
    this.stopped = true
    if (this.handle !== undefined) this.timer.clear(this.handle)
    this.handle = undefined
  }

  private flush(): void {
    const view = this.waiting
    this.waiting = undefined
    const last = this.last
    if (!view || this.stopped || (last && last.text === view.text && last.stable === view.stable &&
      last.cut === view.cut && last.state === view.state)) return
    this.last = view
    this.lastAt = this.now()
    this.show(view)
  }
}

type Phase = 'opening' | 'live' | 'done' | 'gone'
type StreamEnd = 'done' | 'batch' | 'again' | 'error'

/**
 * One Pro Talk turn streamed to the backend as it is spoken (#5666, design §5.3, §5.4): the words show while the person
 * talks, and the final text is one finalize round trip after the tap that stops.
 *
 * The audio is kept as it came, so when the stream cannot give a final it trusts (it would not open, dropped, said an
 * error, or no whole `done` came within 2.5 s of the end), the words it confirmed stay, and only the audio after the
 * last of them goes to a fresh VoiceSegments, today's path, with the chunks still to come. A day's quota spent or the
 * rate limit ends the turn in today's words instead: today's path would be refused the same way.
 */
export class VoiceStream implements VoiceRecording {
  private readonly rate: number
  private readonly lang: string
  private readonly joiner: string
  private readonly dial: VoiceStreamDial
  private readonly transcribe: SegmentTranscriber
  private readonly timer: SegmentTimer
  private readonly now: () => number
  private readonly log: (line: string) => void
  private readonly pacer: PartialPacer
  /** The recording as it came: what a takeover and again() send. Bounded by the session's VOICE_MAX_BYTES. */
  private chunks: Buffer[] = []
  private bytes = 0
  /** Chunks that came before `ready`: the backend refuses audio before it. */
  private queue: Buffer[] = []
  private phase: Phase = 'opening'
  private ws?: WebSocket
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
  private interim = ''
  /** A partial has been offered to the Pro: a takeover shows its state then. */
  private shownAny = false
  private batch?: VoiceSegments
  /** The quota's or the rate limit's words, said at the end. */
  private refusal?: DeviceLine
  private finishing = false
  private waiting?: { resolve(text: string): void; reject(error: unknown): void }
  private settled = false
  private aborted = false
  /** A whole `done` with no words: again() may ask the fallback, once. */
  private emptyDone = false
  private againUsed = false
  private againController?: AbortController
  private retries = 0
  private meter?: RecordingLevel
  // The turn's line (design §7): numbers only.
  private readonly startedAt: number
  private firstChunkAt?: number
  private endAt = 0
  private openMs?: number
  private firstMs?: number
  private finalMs?: number
  private partials = 0
  private shown = 0
  private readonly lags: number[] = []
  private end?: StreamEnd
  private kind = 'none'
  private reported = false

  constructor(options: { rate: number; lang: string; dial: VoiceStreamDial; transcribe: SegmentTranscriber;
    timer: SegmentTimer; now?: () => number; onPartial(view: PartialView): void; log(line: string): void }) {
    this.rate = recordingRate(options.rate)
    this.lang = options.lang
    // As VoiceSegments joins its texts: Japanese is written without spaces between words.
    this.joiner = options.lang === 'ja' ? '' : ' '
    this.dial = options.dial
    this.transcribe = options.transcribe
    this.timer = options.timer
    this.now = options.now ?? (() => performance.now())
    this.log = options.log
    this.pacer = new PartialPacer(this.timer, this.now, view => { this.shown++; options.onPartial(view) })
    this.startedAt = this.now()
    // Opened at once, so the first audio does not wait for it.
    this.open()
  }

  push(chunk: Buffer): void {
    if (this.aborted || this.finishing) return
    this.chunks.push(chunk)
    this.bytes += chunk.length
    this.firstChunkAt ??= this.now()
    if (this.batch) this.batch.push(chunk)
    else if (this.phase === 'live') this.ws?.send(chunk)
    else if (this.phase === 'opening') this.queue.push(chunk)
  }

  /** Called once, at voice.end. */
  finish(): Promise<string> {
    this.finishing = true
    this.endAt = this.now()
    const finished = new Promise<string>((resolve, reject) => { this.waiting = { resolve, reject } })
    if (this.refusal) this.fail(this.refusal)
    else if (this.batch) this.finishBatch()
    else {
      // Before ready, ready() sends it after the queued audio.
      if (this.phase === 'live') this.send({ type: 'finalize' })
      this.final = this.timer.set(() => { this.final = undefined; this.takeOver('final_timeout') }, STREAM_FINAL_MS)
    }
    // Read once, the finalize on its way: the whole recording is in.
    if (!this.batch) this.meter = this.read()
    return finished
  }

  abort(): void {
    if (this.aborted) return
    this.aborted = true
    if (!this.settled) {
      this.end = this.end === 'batch' ? 'batch' : 'error'
      if (this.end === 'error' && !this.refusal) this.kind = 'aborted'
    }
    this.leave()
    this.clearFinal()
    this.pacer.stop()
    this.batch?.abort()
    this.againController?.abort()
    this.fail(new DOMException('Voice recording cancelled', 'AbortError'))
    this.chunks = []
    this.queue = []
    this.report()
  }

  /** The kept clip read as VoiceSegments reads a recording, with no gain: the stream sends it as it came. A takeover's
   *  is today's path's own. */
  level(): RecordingLevel {
    return this.batch?.level() ?? this.meter ?? this.read()
  }

  /**
   * After a whole `done` with no words for speech the gate heard: the kept clip, as it came, to the backend's fallback
   * transcriber, since the stream has tried Deepgram already (design §5.3). Once, for a clip of 60 s at most. A
   * takeover's is today's path's own.
   */
  again(ms: number): Promise<{ text: string; end: AgainEnd }> | undefined {
    if (this.batch) return this.batch.again(ms)
    const used = this.againUsed
    this.againUsed = true
    if (used || !this.emptyDone || this.aborted || ms <= 0 || this.bytes > AGAIN_MAX_SECONDS * this.rate * 2) return undefined
    this.retries = 1
    this.end = 'again'
    const pcm = this.clip()
    const controller = new AbortController()
    this.againController = controller
    return new Promise(resolve => {
      let timedOut = false
      controller.signal.addEventListener('abort', () => resolve({ text: '', end: timedOut ? 'timed out' : 'aborted' }), { once: true })
      const timeout = this.timer.set(() => { timedOut = true; controller.abort() }, ms)
      this.transcribe(pcm, controller.signal, { fallback: true })
        .then(answer => resolve({ text: typeof answer?.transcript === 'string' ? answer.transcript.trim() : '', end: 'answered' }),
          () => resolve({ text: '', end: 'failed' }))
        .finally(() => this.timer.clear(timeout))
    })
  }

  counts(): SegmentCounts {
    return this.batch?.counts() ?? { segments: 1, early: 0, retries: this.retries }
  }

  /** A URL or token the socket refuses throws as it is made: the batch path, never a rejection left unhandled, which
   *  would end the devices process. */
  private open(): void {
    this.connect().catch(() => this.takeOver('bad_dial'))
  }

  private async connect(): Promise<void> {
    this.opening = this.timer.set(() => { this.opening = undefined; this.takeOver('open_timeout') }, STREAM_OPEN_MS)
    let token: string
    try {
      token = await (this.refreshed ? this.dial.token({ force: true, failedToken: this.token }) : this.dial.token())
    } catch {
      return this.takeOver('token')
    }
    if (this.phase !== 'opening' || this.aborted) return
    this.token = token
    const ws = new WebSocket(this.dial.url, [token], { perMessageDeflate: false, maxPayload: MAX_PAYLOAD })
    this.ws = ws
    let status = 0
    ws.on('unexpected-response', (_request, response) => {
      status = response.statusCode ?? 0
      response.resume()
      ws.terminate()
    })
    // Every failure ends in `close`, which decides.
    ws.on('error', () => undefined)
    ws.on('open', () => {
      if (this.ws !== ws) return
      this.clearOpening()
      this.opening = this.timer.set(() => { this.opening = undefined; this.takeOver('ready_timeout') }, STREAM_READY_MS)
    })
    ws.on('message', (data: RawData, binary: boolean) => {
      if (this.ws === ws && !binary) this.frame(data)
    })
    ws.on('close', () => {
      if (this.ws !== ws) return
      this.ws = undefined
      this.closed(status)
    })
  }

  private closed(status: number): void {
    if (status === 401 && !this.refreshed && this.phase === 'opening') {
      this.refreshed = true
      this.clearOpening()
      this.open()
    } else if (status === 429) {
      this.refuse(new DeviceLine('quota'), 'http429')
    } else if (this.phase === 'opening' || this.phase === 'live') {
      this.takeOver(status ? `http${status}` : this.phase === 'opening' ? 'unopened' : 'dropped')
    }
  }

  private frame(data: RawData): void {
    let frame: { type?: unknown; text?: unknown; final?: unknown; end?: unknown; code?: unknown; partial?: unknown }
    try {
      frame = JSON.parse(data.toString()) as typeof frame
    } catch {
      return this.takeOver('unknown')
    }
    if (!frame || typeof frame !== 'object') return this.takeOver('unknown')
    if (frame.type === 'ready' && this.phase === 'opening') return this.ready()
    if (frame.type === 'partial' && this.phase === 'live') return this.partial(frame)
    if (frame.type === 'done' && this.phase === 'live') {
      if (!this.finishing) return this.takeOver('unknown')
      if (frame.partial === true) return this.takeOver('partial')
      this.phase = 'done'
      this.emptyDone = typeof frame.text !== 'string' || !frame.text.trim()
      this.end = 'done'
      this.leave()
      return this.settle(typeof frame.text === 'string' ? frame.text.trim() : '')
    }
    if (frame.type === 'error') {
      const code = typeof frame.code === 'string' && STREAM_CODES.has(frame.code) ? frame.code : 'unknown'
      // A spent day only: today's path would be refused the same way, so the turn ends in today's words for it. A quota
      // the backend could not read is the batch route's to read again.
      if (code === 'DAILY_VOICE_LIMIT_REACHED') return this.refuse(new DeviceLine('quota'), code)
      return this.takeOver(code)
    }
  }

  private ready(): void {
    this.phase = 'live'
    this.clearOpening()
    this.openMs = this.now() - this.startedAt
    for (const chunk of this.queue) this.ws?.send(chunk)
    this.queue = []
    if (this.finishing) this.send({ type: 'finalize' })
  }

  private partial(frame: { text?: unknown; final?: unknown; end?: unknown }): void {
    this.partials++
    const text = typeof frame.text === 'string' ? frame.text.trim() : ''
    const endMs = typeof frame.end === 'number' && Number.isFinite(frame.end) && frame.end >= 0 ? frame.end * 1000 : undefined
    const at = this.now()
    if (this.firstChunkAt !== undefined) {
      if (text && this.firstMs === undefined) this.firstMs = at - this.firstChunkAt
      if (endMs !== undefined && this.lags.length < LAGS_MAX) this.lags.push(at - (this.firstChunkAt + endMs))
    }
    if (frame.final === true) {
      if (text) this.confirmed = this.confirmed ? this.confirmed + this.joiner + text : text
      if (endMs !== undefined) this.confirmedMs = Math.max(this.confirmedMs, endMs)
      this.interim = ''
    } else {
      this.interim = text
    }
    this.show('live')
  }

  private show(state: PartialState): void {
    this.shownAny = true
    this.pacer.offer(partialView(this.confirmed, this.interim, this.joiner, state))
  }

  /**
   * The stream gave no final it can trust: close it and hear nothing more from it, tell the Pro, and hand the audio after
   * the last confirmed word, and the chunks still to come, to today's path (design §5.4).
   */
  private takeOver(kind: string): void {
    if (this.phase === 'done' || this.phase === 'gone' || this.aborted) return
    this.phase = 'gone'
    this.end = 'batch'
    this.kind = kind
    this.leave()
    this.clearFinal()
    if (this.shownAny) this.show('batch')
    // After confirmed words, a short quiet rest may still hold the last of them (from 250 ms: VoiceSegments).
    const batch = new VoiceSegments({ rate: this.rate, lang: this.lang, transcribe: this.transcribe, timer: this.timer,
      afterWords: this.confirmed !== '' })
    this.batch = batch
    // Whole samples, so no sample is split.
    const from = Math.min(this.bytes, Math.floor(this.confirmedMs * this.rate / 1000) * 2)
    if (this.bytes > from) batch.push(this.clip().subarray(from))
    this.queue = []
    if (this.finishing) this.finishBatch()
  }

  private finishBatch(): void {
    this.batch!.finish().then(
      text => this.settle([this.confirmed, text].map(part => part.trim()).filter(Boolean).join(this.joiner)),
      error => this.fail(error))
  }

  private refuse(line: DeviceLine, kind: string): void {
    if (this.phase === 'done' || this.phase === 'gone' || this.aborted) return
    this.phase = 'gone'
    this.refusal = line
    this.end = 'error'
    this.kind = kind
    this.leave()
    this.clearFinal()
    this.queue = []
    if (this.finishing) this.fail(line)
  }

  private settle(text: string): void {
    if (this.settled || !this.waiting) return
    this.settled = true
    this.clearFinal()
    this.pacer.stop()
    this.finalMs = this.now() - this.endAt
    this.waiting.resolve(text)
  }

  private fail(error: unknown): void {
    if (this.settled || !this.waiting) return
    this.settled = true
    this.clearFinal()
    this.pacer.stop()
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

  private send(frame: { type: string }, ws = this.ws): void {
    try { ws?.send(JSON.stringify(frame)) } catch { /* its close says so */ }
  }

  private clearOpening(): void {
    if (this.opening !== undefined) this.timer.clear(this.opening)
    this.opening = undefined
  }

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
    const level = new VoiceLevel(this.rate)
    level.add(pcm)
    const frames = new FrameLevels(Math.floor(this.rate / 50))
    frames.add(pcm)
    return { ...level.read(), ...voiceOf(frames), gain: 0 }
  }

  /** The turn's one line, numbers only (design §7). */
  private report(): void {
    if (this.reported) return
    this.reported = true
    const ms = (value: number | undefined) => value === undefined ? '-' : String(Math.round(value))
    const lags = [...this.lags].sort((a, b) => a - b)
    this.log(`cable: voice stream open=${ms(this.openMs)} first=${ms(this.firstMs)} ` +
      `lag=${ms(lags[Math.floor(lags.length / 2)])} partials=${this.partials} shown=${this.shown} ` +
      `final=${ms(this.finalMs)} end=${this.end ?? 'error'} kind=${this.kind}`)
  }
}
