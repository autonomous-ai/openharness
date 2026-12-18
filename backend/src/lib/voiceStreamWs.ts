/**
 * The streaming speech socket, `/api/voice-stream-ws` (#5666, docs/plans/2026-12-18-pro-voice-stream-design.md §5.2).
 *
 * The daemon streams a Pro's Talk turn here as it is spoken, and this relays it to Deepgram's live API
 * (deepgramLive.ts) on Harness's key, so the words show while the person talks and the turn is final soon after the
 * tap that stops it.
 *
 *   in:  binary PCM chunks (16-bit mono, between `ready` and `finalize`), text {"type":"finalize"} / {"type":"close"}
 *   out: ready {model}, partial {text, final, start, end}, done {text, ms[, partial:true]}, error {code[, resetAt]}
 *        then a close
 *
 * WHAT BOUNDS IT, all before Deepgram is asked anything: the person's own sign-in (the token as the first subprotocol,
 * as the device socket), the per-minute count /api/voice/stt keeps (one name, so clips and streams count together), and
 * what is left of the day's voice, read at open. Then while it runs: 16 KB a frame, 615 s of audio, 15 s without
 * audio, and what was left of the day.
 *
 * WHAT IT CHARGES: only a whole `done`, empty or not, its exact audio, once. Any other end (an error, a close, a
 * partial done) costs nothing, as a clip Deepgram fails is given back. No transcript reaches a log.
 */
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { randomUUID } from 'node:crypto'
import type { RawData, WebSocket } from 'ws'
import { accessTokenFromProtocol, createWss, upgradeStatusText, WS_LIMITS } from './wsServer.js'
import { authenticateAccessToken, SsoAuthError } from './ssoAuth.js'
import { parseAutonomousEnvironment, type AutonomousEnvironment } from './autonomousEnvironment.js'
import { voiceRateLimiter } from './rateLimit.js'
import { VoiceQuotaExceededError, voiceQuotaService } from './voiceQuota.js'
import { voiceIncrements } from './voiceUsage.js'
import { recordVoiceUsage } from './productUsage.js'
import { pickVoiceLang } from './deepgramWav.js'
import { clampSampleRate, DEEPGRAM_LIVE_MODEL } from './deepgramListen.js'
import { openDeepgramLive, type DeepgramLive, type LiveDone } from './deepgramLive.js'
import { guardedSendJson } from './wsSend.js'
import { logger } from '../utils/logger.js'

export const VOICE_STREAM_PATH = '/api/voice-stream-ws'
/** The daemon's own cap on a turn (VOICE_MAX_MS). */
export const STREAM_MAX_AUDIO_MS = 615_000
export const STREAM_IDLE_MS = 15_000

type StreamCode = 'DAILY_VOICE_LIMIT_REACHED' | 'VOICE_QUOTA_UNAVAILABLE' | 'UPSTREAM_FAILED' | 'UPSTREAM_SLOW'
  | 'TOO_LONG' | 'BAD_AUDIO'
type Outcome = 'done' | 'partial' | 'quota_race' | 'charge_failed' | 'closed' | 'dropped' | 'idle' | 'error'
interface Refusal { code: StreamCode; resetAt?: string }

export interface VoiceStreamOptions {
  apiKey: string | undefined
  /** Test seam: where Deepgram's live socket is. */
  deepgramUrl?: (p: { lang: string; sr: number }) => string
}

const wss = createWss(WS_LIMITS.voiceStream, { echoFirstProtocol: true })

/** An upgrade refused with an HTTP status: the daemon refreshes its token on a 401 and falls back to its batch path
 *  on any other. */
function refuse(socket: Duplex, status: number): void {
  if (socket.destroyed) return
  try { socket.write(`HTTP/1.1 ${status} ${upgradeStatusText(status)}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`) } catch { /* ignore */ }
  socket.destroy()
}

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** The upgrade handler for server.ts's router. Made once at start, which is when a missing key is said. */
export function createVoiceStreamUpgrade(opts: VoiceStreamOptions): (req: IncomingMessage, socket: Duplex, head: Buffer) => void {
  const { apiKey } = opts
  if (!apiKey) logger.info('voice stream off: no DEEPGRAM_API_KEY')
  const perMinute = voiceRateLimiter()

  return (req, socket, head) => {
    if (!apiKey) { refuse(socket, 503); return }
    const token = accessTokenFromProtocol(req)
    if (!token) { refuse(socket, 401); return }
    let lang: string, sr: number, autonomousEnv: AutonomousEnvironment
    try {
      const params = new URL(req.url ?? '', 'http://x').searchParams
      lang = pickVoiceLang(params.get('lang'))
      sr = clampSampleRate(params.get('sr') ?? undefined)
      autonomousEnv = parseAutonomousEnvironment(params.get('autonomousEnv'))
    } catch { refuse(socket, 400); return }

    void (async () => {
      let user
      try {
        user = await authenticateAccessToken(token, autonomousEnv, { allowHarnessSession: 'computer' })
      } catch (err) {
        const code = err instanceof SsoAuthError ? err.code : undefined
        refuse(socket, code === 'INVALID_TOKEN' ? 401
          : code === 'AUTONOMOUS_ENV_MISMATCH' || code === 'AUTONOMOUS_ENV_NOT_ALLOWED' ? 403 : 503)
        return
      }
      if (!(await perMinute.allows(user.sub))) { refuse(socket, 429); return }
      // Read before the upgrade, answered after it: the daemon needs the code (and when it resets), which only a frame
      // carries. Either way Deepgram is never opened.
      let remainingMs = Infinity
      let refusal: Refusal | undefined
      let resetAt: string | undefined
      try {
        const quota = await voiceQuotaService.snapshotForUser(user.sub, user.autonomousEnv)
        resetAt = quota.resetAt
        if (quota.remainingSeconds !== null) remainingMs = quota.remainingSeconds * 1000
        if (remainingMs <= 0) refusal = { code: 'DAILY_VOICE_LIMIT_REACHED', resetAt }
      } catch (err) {
        logger.error('voice-stream: daily voice quota unavailable', { user: user.sub, error: errMsg(err) })
        refusal = { code: 'VOICE_QUOTA_UNAVAILABLE' }
      }
      if (socket.destroyed) return
      const ctx = { userId: user.sub, autonomousEnv: user.autonomousEnv, lang, sr, remainingMs, resetAt }
      wss.handleUpgrade(req, socket, head, (ws) => stream(ws, ctx, refusal))
    })().catch((err) => {
      logger.warn('voice-stream upgrade failed', { error: errMsg(err) })
      refuse(socket, 503)
    })
  }

  function stream(ws: WebSocket, ctx: { userId: string; autonomousEnv: string; lang: string; sr: number;
    remainingMs: number; resetAt: string | undefined }, refusal: Refusal | undefined): void {
    const { userId, lang, sr } = ctx
    const streamId = randomUUID()
    const began = performance.now()
    const since = (from: number) => Math.round(performance.now() - from)
    const bytesPerMs = (sr * 2) / 1000
    let audioBytes = 0
    let firstAudioAt: number | undefined
    let openMs: number | undefined, firstPartialMs: number | undefined, finalizeMs: number | undefined
    let chars: number | undefined
    let partials = 0
    let phase: 'opening' | 'streaming' | 'finalizing' | 'ended' = 'opening'
    let idle: NodeJS.Timeout | undefined
    let live: DeepgramLive | undefined

    const send = (frame: object) => guardedSendJson(ws, frame, 'must', { kind: 'voice-stream' })
    // The one line a stream: numbers, its outcome and its code. Never the text.
    const logLine = (outcome: Outcome, code?: StreamCode) => logger.info('voice-stream', {
      user: userId, model: DEEPGRAM_LIVE_MODEL, lang, audioMs: Math.round(audioBytes / bytesPerMs), openMs,
      firstPartialMs, partials, finalizeMs, chars, outcome, ...(code ? { code } : {}),
    })
    /** Stops the stream's work. False when it had already stopped. */
    const stop = (): boolean => {
      if (phase === 'ended') return false
      phase = 'ended'
      clearTimeout(idle)
      live?.close()
      return true
    }
    const end = (outcome: Outcome, code?: StreamCode) => { if (stop()) logLine(outcome, code) }
    const fail = (code: StreamCode, outcome: Outcome = 'error', extra: object = {}) => {
      if (!stop()) return
      send({ type: 'error', code, ...extra })
      ws.close(1000)
      logLine(outcome, code)
    }
    const armIdle = () => {
      clearTimeout(idle)
      idle = setTimeout(() => fail('TOO_LONG', 'idle'), STREAM_IDLE_MS)
    }

    // A frame `ws` refuses (over 16 KB, not valid WebSocket) closes the socket itself; this only names it.
    ws.on('error', () => end('error', 'BAD_AUDIO'))
    ws.on('close', () => end('dropped'))
    if (refusal) { fail(refusal.code, 'error', refusal.resetAt ? { resetAt: refusal.resetAt } : {}); return }
    armIdle()

    /** Charges a whole done its exact audio, once per stream id: the reserve, its commit, then the dial's counts. */
    async function charge(done: LiveDone): Promise<Outcome> {
      const uploadId = `stream-${streamId}`
      const durationMs = audioBytes / bytesPerMs
      const now = new Date()
      try {
        const reservation = await voiceQuotaService.reserveForUser(userId, ctx.autonomousEnv, uploadId, durationMs, now)
        await voiceQuotaService.commit(uploadId).catch((err) => {
          // Left pending, the cleanup worker would hand these seconds back: logged, never silent.
          logger.error('voice-stream: quota commit failed', { user: userId, error: errMsg(err) })
        })
        if (reservation.state === 'reserved') {
          void recordVoiceUsage(userId, now, voiceIncrements('dial', reservation.usedMsBefore, durationMs, done.ms))
        }
        return 'done'
      } catch (err) {
        // Two streams raced past what was left: the words are delivered, this one goes uncharged. Bounded by one stream,
        // as each stops at what was left when it opened.
        if (err instanceof VoiceQuotaExceededError) return 'quota_race'
        logger.error('voice-stream: quota charge failed', { user: userId, error: errMsg(err) })
        return 'charge_failed'
      }
    }

    live = openDeepgramLive({ apiKey: apiKey!, lang, sr, url: opts.deepgramUrl?.({ lang, sr }) }, {
      open() {
        if (phase !== 'opening') return
        phase = 'streaming'
        openMs = since(began)
        send({ type: 'ready', model: DEEPGRAM_LIVE_MODEL })
      },
      result(result) {
        if (phase === 'ended') return
        if (firstPartialMs === undefined && firstAudioAt !== undefined) firstPartialMs = since(firstAudioAt)
        partials++
        send({ type: 'partial', ...result })
      },
      done(done) {
        if (!stop()) return
        finalizeMs = done.ms
        chars = done.text.length
        send({ type: 'done', text: done.text, ms: done.ms, ...(done.partial ? { partial: true } : {}) })
        ws.close(1000)
        if (done.partial) { logLine('partial'); return }
        void charge(done).then((outcome) => logLine(outcome))
      },
      failed(code, detail) {
        logger.warn('voice-stream: deepgram failed', { user: userId, code, detail })
        fail(code)
      },
    })

    ws.on('message', (raw: RawData, binary: boolean) => {
      if (phase === 'ended') return
      if (binary) {
        // Audio only between ready and finalize: the daemon holds its chunks until ready.
        if (phase !== 'streaming') { fail('BAD_AUDIO'); return }
        const chunk = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw as Buffer)
        audioBytes += chunk.length
        firstAudioAt ??= performance.now()
        const audioMs = audioBytes / bytesPerMs
        if (audioMs > STREAM_MAX_AUDIO_MS) { fail('TOO_LONG'); return }
        if (audioMs > ctx.remainingMs) { fail('DAILY_VOICE_LIMIT_REACHED', 'error', { resetAt: ctx.resetAt }); return }
        live!.send(chunk)
        armIdle()
        return
      }
      let type: unknown
      try { type = (JSON.parse(raw.toString()) as { type?: unknown } | null)?.type } catch { /* answered below */ }
      if (type === 'close') { end('closed'); ws.close(1000); return }
      if (type === 'finalize' && phase === 'streaming') {
        phase = 'finalizing'
        clearTimeout(idle)
        live!.finalize()
        return
      }
      fail('BAD_AUDIO')
    })
  }
}
