/**
 * Deepgram's live API, for the streaming voice socket (voiceStreamWs.ts, #5666): PCM goes in as it is spoken, interim
 * and confirmed text comes back, and a finalize flushes the rest: its answer, and what comes after one that ends before
 * the audio does.
 *
 * Deepgram is a peer this backend does not control, so every wait on it is bounded: its open (3 s), the finalize's
 * answer (2 s, shorter than the daemon's 2.5 s so the daemon always hears a `done`), the audio waiting to reach it
 * (256 KB, about 8 s), the audio it has and does not answer (4 s), and each result's text (4 KB). The key rides the
 * upgrade's Authorization header; no URL, log or failure detail carries it.
 */
import { WebSocket, type RawData } from 'ws'
import { deepgramLiveUrl, unsureIn } from './deepgramListen.js'

export const LIVE_OPEN_TIMEOUT_MS = 3_000
/** Deepgram closes a stream after about 10 s without audio; this keeps one open until the first chunk. */
export const KEEPALIVE_MS = 5_000
export const FINALIZE_TIMEOUT_MS = 2_000
/**
 * A Deepgram still behind answers a finalize with only what it has heard, and sends the rest once told to close (#6305).
 * An answer that ends further than this before the audio does is not the last: such takes fell 0.55-1.5 s short and
 * lost their last words, and one whose stream kept up 10 ms at most (12-27).
 */
const FINALIZE_SHORT_MS = 100
/** Deepgram's answers follow each other to the hundredth of a second (489 of 489, 12-27). */
const ANSWER_ROUNDING_MS = 10
export const LIVE_SLOW_BYTES = 256 * 1024
/**
 * Before the finalize, Deepgram is taken as silent once it holds this much audio it has not answered, and this long has
 * passed since its last answer (#6077). Healthy, it answers through silence too, at most 1.15 s apart (7 real streams,
 * 12-24).
 */
const LIVE_SILENT_MS = 4_000
/**
 * Audio that comes after a longer gap than this starts that wait again. A client's stall leaves its last second
 * unanswered and then sends the missed audio in one burst, which Deepgram answered in 0.22-0.32 s: counted from its last
 * answer alone, 7 of 8 healthy streams would have ended there.
 */
const AUDIO_GAP_MS = 1_000
export const RESULT_TEXT_MAX_BYTES = 4 * 1024
/** A Results frame is a few KB; anything far past it is not one. */
const LIVE_MAX_PAYLOAD = 64 * 1024

export type LiveFailure = 'UPSTREAM_FAILED' | 'UPSTREAM_SLOW'
/** `unsure`: the words of `text` that Deepgram doubts, on a stream that names words, left out when there are none. */
export interface LiveResult { text: string; final: boolean; start: number; end: number; unsure?: string[] }
/** `partial`: the finalize got no answer to the end of the audio in time, so `text` is only what was confirmed.
 *  `flushed`: its first answer was short, so the rest was waited for. */
export interface LiveDone { text: string; ms: number; partial: boolean; flushed?: true; unsure?: string[] }

/** After `open`, exactly one of `done` or `failed` is called, once, unless the caller closes first. */
export interface LiveHandlers {
  open(): void
  result(result: LiveResult): void
  done(done: LiveDone): void
  /** `detail` is for the log: a status, a close code or a timeout, never the key or any text. */
  failed(code: LiveFailure, detail: string): void
}

export interface DeepgramLive {
  /** The words the recording is likely to hold, the likeliest first (voiceTerms.ts), once for a stream opened with `terms`. The
   *  audio never waits for them, and those it does not take change nothing of what it hears. */
  expect(terms: readonly string[]): void
  /** How many it holds. */
  readonly expected: number
  send(chunk: Buffer): void
  finalize(): void
  /** The caller's end: ends Deepgram's stream and calls no handler after. */
  close(): void
}

export interface DeepgramLiveOptions {
  apiKey: string
  lang: string
  sr: number
  /** Words will be named on it. */
  terms?: boolean
  /** Test seam: a local stand-in for Deepgram. */
  url?: string
}

/** [text] cut to [max] UTF-8 bytes, never inside a character. */
export function cutUtf8(text: string, max: number): string {
  const bytes = Buffer.from(text)
  if (bytes.length <= max) return text
  let end = max
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--
  return bytes.subarray(0, end).toString('utf8')
}

/** A word as two answers can be compared by it: no case, and no marks around it. */
const bare = (word: string | undefined): string =>
  (word ?? '').normalize('NFC').toLowerCase().replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '')

interface ResultsFrame {
  type?: unknown; start?: unknown; duration?: unknown; is_final?: unknown; from_finalize?: unknown; code?: unknown
  channel?: { alternatives?: Array<{ transcript?: unknown; words?: unknown }> }
}

/** The most words doubted that a `done` names. */
const UNSURE_IN_ALL_MAX = 100

const num = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0)

export function openDeepgramLive(opts: DeepgramLiveOptions, on: LiveHandlers): DeepgramLive {
  const ws = new WebSocket(opts.url ?? deepgramLiveUrl(opts), {
    headers: { Authorization: `Token ${opts.apiKey}` },
    maxPayload: LIVE_MAX_PAYLOAD,
    perMessageDeflate: false,
  })
  // Confirmed segments in order: the done's text, joined as the daemon joins them (none between Japanese ones).
  const finals: string[] = []
  const unsure: string[] = []
  // The words it was last told to expect, and how many of them it holds.
  let terms: readonly string[] = []
  let expected = 0
  const join = () => finals.join(opts.lang === 'ja' ? '' : ' ')
  let state: 'opening' | 'open' | 'finalizing' | 'ended' = 'opening'
  let keepAlive: NodeJS.Timeout | undefined
  let finalizeTimer: NodeJS.Timeout | undefined
  let finalizeStarted = 0
  // The audio Deepgram was sent, and how far into it its final answers reach, those with words, and the last word, in ms.
  let sentBytes = 0
  let heardMs = 0
  let wordsMs = 0
  let lastWordMs = 0
  // The finalize's answer was short, and Deepgram is told to close, which makes it send the rest.
  let flushing = false
  /** Where that answer ended. */
  let cutMs = 0
  // What Deepgram has not answered, and since when an answer is due: its last one, or later audio (AUDIO_GAP_MS).
  const silentBytes = (LIVE_SILENT_MS * opts.sr * 2) / 1000
  let unansweredBytes = 0
  let dueSince = 0
  let lastAudioAt: number | undefined
  let silentTimer: NodeJS.Timeout | undefined
  const openTimer = setTimeout(() => fail('UPSTREAM_FAILED', 'open timeout'), LIVE_OPEN_TIMEOUT_MS)

  const sendJson = (frame: object) => { try { ws.send(JSON.stringify(frame)) } catch { /* its close reports it */ } }
  const configure = (next: readonly string[]) => {
    terms = next
    if (terms.length) sendJson({ type: 'Configure', keyterms: terms })
  }

  function stop(): void {
    state = 'ended'
    clearTimeout(openTimer)
    clearInterval(keepAlive)
    clearTimeout(finalizeTimer)
    clearTimeout(silentTimer)
  }

  /** Ends Deepgram's side: CloseStream on an open socket makes it flush and close; one still opening is cut. */
  function shut(): void {
    if (ws.readyState !== WebSocket.OPEN) { ws.terminate(); return }
    if (!flushing) sendJson({ type: 'CloseStream' })
    ws.close(1000)
  }

  function fail(code: LiveFailure, detail: string): void {
    if (state === 'ended') return
    // Told to close, Deepgram may end before the rest: what it confirmed stands.
    if (flushing) { finish(true); return }
    stop()
    shut()
    on.failed(code, detail)
  }

  function finish(partial: boolean): void {
    if (state !== 'finalizing') return
    stop()
    shut()
    on.done({ text: join(), ms: Math.round(performance.now() - finalizeStarted), partial, ...(flushing ? { flushed: true } : {}), ...(unsure.length ? { unsure } : {}) })
  }

  ws.on('open', () => {
    if (state !== 'opening') return
    clearTimeout(openTimer)
    state = 'open'
    keepAlive = setInterval(() => sendJson({ type: 'KeepAlive' }), KEEPALIVE_MS)
    on.open()
  })
  // A refused upgrade reads "Unexpected server response: <status>"; the key is in a header, never in the message.
  ws.on('error', (err) => fail('UPSTREAM_FAILED', err.message.slice(0, 80)))
  ws.on('close', (code) => fail('UPSTREAM_FAILED', `close ${code}`))
  ws.on('message', (raw: RawData, binary: boolean) => {
    if (binary || state === 'ended') return
    let frame: ResultsFrame
    try { frame = JSON.parse(raw.toString()) as ResultsFrame } catch { return }
    if (frame?.type === 'ConfigureSuccess') expected = terms.length
    // Its own count of what they come to, which nobody else knows: the likelier half is asked for.
    if (state === 'open' && frame?.type === 'ConfigureFailure' && frame.code === 'CONFIGURE_KEYTERM_LIMIT_EXCEEDED') configure(terms.slice(0, terms.length >> 1))
    if (frame?.type !== 'Results') return
    // With text or none: it says Deepgram is listening.
    unansweredBytes = 0
    dueSince = performance.now()
    clearTimeout(silentTimer)
    silentTimer = undefined
    const { transcript, words: timed } = frame.channel?.alternatives?.[0] ?? {}
    const words: Array<{ start?: unknown; end?: unknown } | null> = Array.isArray(timed) ? timed : []
    let twice = 0
    let text = typeof transcript === 'string' ? cutUtf8(transcript.trim(), RESULT_TEXT_MAX_BYTES) : ''
    const final = frame.is_final === true
    const start = num(frame.start)
    const end = start + num(frame.duration)
    if (flushing && final) {
      if (text && start * 1000 < wordsMs - ANSWER_ROUNDING_MS) {
        // Confirmed before: its words are not taken twice. One that also goes on past them cannot be cut at a word.
        if (end * 1000 > wordsMs + ANSWER_ROUNDING_MS) finish(true)
        return
      }
      // Audio in between that no answer covers: the client asks for it again.
      if (start * 1000 > heardMs + FINALIZE_SHORT_MS) { finish(true); return }
      // The finalize cuts inside a word too, which Deepgram then hears on both sides: the last one ends up to 0.07 s before
      // the cut, the next starts on it. Once is enough. Not in Japanese: with no spaces, the word would be the whole answer.
      const onCut = (at: number) => Math.abs(at * 1000 - cutMs) <= ANSWER_ROUNDING_MS
      const [first] = text.split(/\s/, 1)
      if (opts.lang !== 'ja' && onCut(start) && words[0] && onCut(num(words[0].start)) && cutMs - lastWordMs <= FINALIZE_SHORT_MS &&
        bare(first) && bare(first) === bare(finals.at(-1)?.split(/\s/).at(-1))) {
        text = text.slice(first.length).trim()
        twice = 1
      }
    }
    if (final) heardMs = Math.max(heardMs, end * 1000)
    if (text) {
      const doubted = opts.terms ? unsureIn(words.slice(twice)) : []
      if (final) {
        finals.push(text)
        unsure.push(...doubted.slice(0, UNSURE_IN_ALL_MAX - unsure.length))
        wordsMs = end * 1000
        lastWordMs = num(words.at(-1)?.end) * 1000
      }
      on.result({ text, final, start, end, ...(doubted.length ? { unsure: doubted } : {}) })
    }
    if (state !== 'finalizing' || !(flushing || frame.from_finalize === true)) return
    if (heardMs >= (sentBytes * 1000) / (opts.sr * 2) - FINALIZE_SHORT_MS) { finish(false); return }
    if (flushing) return
    flushing = true
    cutMs = heardMs
    sendJson({ type: 'CloseStream' })
  })

  return {
    expect(next) { if (opts.terms && state === 'open') configure(next) },
    get expected() { return expected },
    send(chunk) {
      if (state !== 'open') return
      clearInterval(keepAlive)
      ws.send(chunk)
      sentBytes += chunk.length
      if (ws.bufferedAmount > LIVE_SLOW_BYTES) { fail('UPSTREAM_SLOW', `buffered over ${LIVE_SLOW_BYTES}`); return }
      const now = performance.now()
      const resumed = lastAudioAt === undefined || now - lastAudioAt > AUDIO_GAP_MS
      if (resumed) dueSince = now
      lastAudioAt = now
      unansweredBytes += chunk.length
      if (unansweredBytes < silentBytes || (silentTimer && !resumed)) return
      clearTimeout(silentTimer)
      silentTimer = setTimeout(() => fail('UPSTREAM_SLOW', 'silent'), Math.max(0, dueSince + LIVE_SILENT_MS - now))
    },
    finalize() {
      if (state !== 'open') return
      state = 'finalizing'
      clearInterval(keepAlive)
      clearTimeout(silentTimer)
      finalizeStarted = performance.now()
      sendJson({ type: 'Finalize' })
      finalizeTimer = setTimeout(() => finish(true), FINALIZE_TIMEOUT_MS)
    },
    close() {
      if (state === 'ended') return
      stop()
      shut()
    },
  }
}
