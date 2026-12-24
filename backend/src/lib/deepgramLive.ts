/**
 * Deepgram's live API, for the streaming voice socket (voiceStreamWs.ts, #5666): PCM goes in as it is spoken, interim
 * and confirmed text comes back, and a finalize flushes the rest.
 *
 * Deepgram is a peer this backend does not control, so every wait on it is bounded: its open (3 s), the finalize's
 * answer (2 s, shorter than the daemon's 2.5 s so the daemon always hears a `done`), the audio waiting to reach it
 * (256 KB, about 8 s), the audio it has and does not answer (4 s), and each result's text (4 KB). The key rides the
 * upgrade's Authorization header; no URL, log or failure detail carries it.
 */
import { WebSocket, type RawData } from 'ws'
import { deepgramLiveUrl } from './deepgramListen.js'

export const LIVE_OPEN_TIMEOUT_MS = 3_000
/** Deepgram closes a stream after about 10 s without audio; this keeps one open until the first chunk. */
export const KEEPALIVE_MS = 5_000
export const FINALIZE_TIMEOUT_MS = 2_000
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
export interface LiveResult { text: string; final: boolean; start: number; end: number }
/** `partial`: the finalize got no answer in time, so `text` is only what was confirmed before it. */
export interface LiveDone { text: string; ms: number; partial: boolean }

/** After `open`, exactly one of `done` or `failed` is called, once, unless the caller closes first. */
export interface LiveHandlers {
  open(): void
  result(result: LiveResult): void
  done(done: LiveDone): void
  /** `detail` is for the log: a status, a close code or a timeout, never the key or any text. */
  failed(code: LiveFailure, detail: string): void
}

export interface DeepgramLive {
  send(chunk: Buffer): void
  finalize(): void
  /** The caller's end: ends Deepgram's stream and calls no handler after. */
  close(): void
}

export interface DeepgramLiveOptions {
  apiKey: string
  lang: string
  sr: number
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

interface ResultsFrame {
  type?: unknown; start?: unknown; duration?: unknown; is_final?: unknown; from_finalize?: unknown
  channel?: { alternatives?: Array<{ transcript?: unknown }> }
}

const num = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0)

export function openDeepgramLive(opts: DeepgramLiveOptions, on: LiveHandlers): DeepgramLive {
  const ws = new WebSocket(opts.url ?? deepgramLiveUrl(opts), {
    headers: { Authorization: `Token ${opts.apiKey}` },
    maxPayload: LIVE_MAX_PAYLOAD,
    perMessageDeflate: false,
  })
  // Confirmed segments in order: the done's text, joined as the daemon joins them (none between Japanese ones).
  const finals: string[] = []
  const join = () => finals.join(opts.lang === 'ja' ? '' : ' ')
  let state: 'opening' | 'open' | 'finalizing' | 'ended' = 'opening'
  let keepAlive: NodeJS.Timeout | undefined
  let finalizeTimer: NodeJS.Timeout | undefined
  let finalizeStarted = 0
  // What Deepgram has not answered, and since when an answer is due: its last one, or later audio (AUDIO_GAP_MS).
  const silentBytes = (LIVE_SILENT_MS * opts.sr * 2) / 1000
  let unansweredBytes = 0
  let dueSince = 0
  let lastAudioAt: number | undefined
  let silentTimer: NodeJS.Timeout | undefined
  const openTimer = setTimeout(() => fail('UPSTREAM_FAILED', 'open timeout'), LIVE_OPEN_TIMEOUT_MS)

  const sendJson = (frame: object) => { try { ws.send(JSON.stringify(frame)) } catch { /* its close reports it */ } }

  function stop(): void {
    state = 'ended'
    clearTimeout(openTimer)
    clearInterval(keepAlive)
    clearTimeout(finalizeTimer)
    clearTimeout(silentTimer)
  }

  /** Ends Deepgram's side: CloseStream on an open socket makes it flush and close; one still opening is cut. */
  function shut(): void {
    if (ws.readyState === WebSocket.OPEN) { sendJson({ type: 'CloseStream' }); ws.close(1000) } else ws.terminate()
  }

  function fail(code: LiveFailure, detail: string): void {
    if (state === 'ended') return
    stop()
    shut()
    on.failed(code, detail)
  }

  function finish(partial: boolean): void {
    if (state !== 'finalizing') return
    stop()
    shut()
    on.done({ text: join(), ms: Math.round(performance.now() - finalizeStarted), partial })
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
    if (frame?.type !== 'Results') return
    // With text or none: it says Deepgram is listening.
    unansweredBytes = 0
    dueSince = performance.now()
    clearTimeout(silentTimer)
    silentTimer = undefined
    const transcript = frame.channel?.alternatives?.[0]?.transcript
    const text = typeof transcript === 'string' ? cutUtf8(transcript.trim(), RESULT_TEXT_MAX_BYTES) : ''
    const final = frame.is_final === true
    if (text) {
      if (final) finals.push(text)
      const start = num(frame.start)
      on.result({ text, final, start, end: start + num(frame.duration) })
    }
    if (frame.from_finalize === true) finish(false)
  })

  return {
    send(chunk) {
      if (state !== 'open') return
      clearInterval(keepAlive)
      ws.send(chunk)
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
