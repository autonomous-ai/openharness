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
 * THE WORDS IT IS LIKELY TO HOLD (#6492, voiceTerms.ts), only where the query says `terms=1`; any other stream is served as
 * above, and sent to Deepgram as it always was. `ready` then has `terms:true`, as a backend from before ends the stream on a
 * frame it does not know. One text {"type":"terms", terms} is taken, before the audio, which never waits for it: a second,
 * a late or a too long one is counted and left. `partial` and `done` name the words Deepgram itself doubts, `unsure`.
 *
 * WHAT BOUNDS IT, all before Deepgram is asked anything: the person's own sign-in (the token as the first subprotocol,
 * as the device socket), one of the account's 10 streams and uploads running at once (lib/voiceSlots.ts, #6105), held
 * until the socket closes, and a day with a whole slice of voice left. Then while it runs: 16 KB a frame, 615 s of audio,
 * 15 s without audio, 12 minutes open, the day's voice, and Deepgram's own bounds (deepgramLive.ts), 4 s of audio it does
 * not answer among them.
 *
 * WHAT IT CHARGES. The day's voice is reserved as the audio comes, a 10 s slice as the audio enters it, each in the
 * quota's transaction, so streams running at once see each other and stop at the limit. The slices stay pending until
 * the stream ends, then it is settled once: a whole `done`, empty or not, pays all its audio; any other end pays the
 * audio up to the end of the last word Deepgram confirmed, as those words reached the daemon, whose fallback posts
 * only the audio after them (design §5.4). Held slices inside that are committed, the rest released; whole slices it
 * covers that the stream ended before holding are reserved then, one by one, and the slice it ends in becomes its exact
 * rest. What the day refuses at the end goes unpaid, logged as `unpaidMs`. The audio received and not charged is logged
 * in a line of its own, seconds only. No transcript reaches a log.
 *
 * WHAT IT COUNTS. The paid audio adds to the day's voice totals (lib/voiceUsage.ts) as the dial's, unless the query
 * says `surface=rest`: the phone's stream (#5723), counted as its posts to /api/voice/stt are.
 */
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { randomUUID } from 'node:crypto'
import type { RawData, WebSocket } from 'ws'
import { accessTokenFromProtocol, createWss, upgradeStatusText, WS_LIMITS } from './wsServer.js'
import { authenticateAccessToken, SsoAuthError } from './ssoAuth.js'
import { parseAutonomousEnvironment, type AutonomousEnvironment } from './autonomousEnvironment.js'
import { VoiceQuotaExceededError, voiceQuotaService } from './voiceQuota.js'
import { takeVoiceSlot } from './voiceSlots.js'
import { voiceIncrements, type VoiceSurface } from './voiceUsage.js'
import { recordVoiceUsage } from './productUsage.js'
import { pickVoiceLang } from './deepgramWav.js'
import { clampSampleRate, DEEPGRAM_LIVE_MODEL } from './deepgramListen.js'
import { openDeepgramLive, type DeepgramLive, type LiveDone } from './deepgramLive.js'
import { checkedTerms } from './voiceTerms.js'
import { guardedSendJson } from './wsSend.js'
import { logger } from '../utils/logger.js'

export const VOICE_STREAM_PATH = '/api/voice-stream-ws'
/** The daemon's own cap on a turn (VOICE_MAX_MS). */
export const STREAM_MAX_AUDIO_MS = 615_000
export const STREAM_IDLE_MS = 15_000
/** Over the longest recording at the pace it is spoken, and well under PENDING_RESERVATION_MS (voiceQuota.ts), after
 *  which a running stream's slices would be given back. */
export const STREAM_MAX_OPEN_MS = 12 * 60_000
/** The day's voice a stream reserves at a time, and the least the day must have left for one to open. */
export const STREAM_SLICE_MS = 10_000

type StreamCode = 'DAILY_VOICE_LIMIT_REACHED' | 'VOICE_QUOTA_UNAVAILABLE' | 'UPSTREAM_FAILED' | 'UPSTREAM_SLOW'
  | 'TOO_LONG' | 'BAD_AUDIO'
type Outcome = 'done' | 'partial' | 'quota_race' | 'closed' | 'dropped' | 'idle' | 'error'
interface Refusal { code: StreamCode; resetAt?: string }

export interface VoiceStreamOptions {
  apiKey: string | undefined
  /** Test seam: where Deepgram's live socket is. */
  deepgramUrl?: (p: { lang: string; sr: number; terms?: true }) => string
}

const wss = createWss(WS_LIMITS.voiceStream, { echoFirstProtocol: true })

/** An upgrade refused with an HTTP status. The daemon refreshes its token once on a 401, and falls back to its batch
 *  path on any other. */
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

  return (req, socket, head) => {
    if (!apiKey) { refuse(socket, 503); return }
    const token = accessTokenFromProtocol(req)
    if (!token) { refuse(socket, 401); return }
    let lang: string, sr: number, autonomousEnv: AutonomousEnvironment, surface: VoiceSurface, terms: boolean
    try {
      const params = new URL(req.url ?? '', 'http://x').searchParams
      lang = pickVoiceLang(params.get('lang'))
      // Only the one known value: the released daemon sends none, so anything else stays the dial's. Never kept or logged.
      surface = params.get('surface') === 'rest' ? 'rest' : 'dial'
      sr = clampSampleRate(params.get('sr') ?? undefined)
      terms = params.get('terms') === '1'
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
      const release = await takeVoiceSlot(user.sub)
      if (!release) {
        logger.warn('voice-stream: too many running at once', { user: user.sub })
        refuse(socket, 503)
        return
      }
      // The socket's close is the one end every stream has: refused, gone before the upgrade, done, dropped or shut down.
      if (socket.destroyed) { release(); return }
      socket.once('close', release)
      // A day that cannot hold one slice never opens Deepgram. Read before the upgrade, answered after it: the daemon needs
      // the code (and when it resets), which only a frame carries. What a stream may spend is reserved as it runs.
      let refusal: Refusal | undefined
      try {
        const quota = await voiceQuotaService.snapshotForUser(user.sub, user.autonomousEnv)
        if (quota.remainingSeconds !== null && quota.remainingSeconds * 1000 < STREAM_SLICE_MS) {
          refusal = { code: 'DAILY_VOICE_LIMIT_REACHED', resetAt: quota.resetAt }
        }
      } catch (err) {
        logger.error('voice-stream: daily voice quota unavailable', { user: user.sub, error: errMsg(err) })
        refusal = { code: 'VOICE_QUOTA_UNAVAILABLE' }
      }
      if (socket.destroyed) return
      const ctx = { userId: user.sub, autonomousEnv: user.autonomousEnv, lang, sr, surface, terms }
      wss.handleUpgrade(req, socket, head, (ws) => stream(ws, ctx, refusal))
    })().catch((err) => {
      logger.warn('voice-stream upgrade failed', { error: errMsg(err) })
      refuse(socket, 503)
    })
  }

  function stream(ws: WebSocket, ctx: { userId: string; autonomousEnv: string; lang: string; sr: number; surface: VoiceSurface; terms: boolean },
    refusal: Refusal | undefined): void {
    const { userId, autonomousEnv, lang, sr, surface, terms: takesTerms } = ctx
    const streamId = randomUUID()
    const began = performance.now()
    const since = (from: number) => Math.round(performance.now() - from)
    const bytesPerMs = (sr * 2) / 1000
    let audioBytes = 0
    const audioMs = () => audioBytes / bytesPerMs
    /** Where the last word Deepgram confirmed ends in the audio. */
    let confirmedMs = 0
    let firstAudioAt: number | undefined
    let openMs: number | undefined, firstPartialMs: number | undefined, finalizeMs: number | undefined
    let chars: number | undefined
    let unsure: number | undefined
    /** The one list has come, and how many others did that were not taken. */
    let listed = false
    let listsLeft = 0
    /** The first answer to the finalize was short of the audio, so the rest was waited for (deepgramLive.ts). */
    let flushed: true | undefined
    let partials = 0
    let phase: 'opening' | 'streaming' | 'finalizing' | 'ended' = 'opening'
    let idle: NodeJS.Timeout | undefined
    let longest: NodeJS.Timeout | undefined
    let live: DeepgramLive | undefined
    // The quota's work, one step at a time: the slices in order, then the settle after the last of them.
    let quotaWork: Promise<unknown> = Promise.resolve()
    /** Slices asked for, and those held: a prefix of them, as a refused slice ends the stream. */
    let sliced = 0
    let held = 0
    let usedMsBefore: number | undefined
    const sliceId = (n: number | 'r') => `stream-${streamId}-${n}`

    const send = (frame: object) => guardedSendJson(ws, frame, 'must', { kind: 'voice-stream' })
    // The one line a stream, once it is settled: numbers, its outcome and its code. Never the text.
    const logLine = (outcome: Outcome, code: StreamCode | undefined, unpaidMs: number) => logger.info('voice-stream', {
      user: userId, model: DEEPGRAM_LIVE_MODEL, lang, audioMs: Math.round(audioMs()), openMs,
      firstPartialMs, partials, finalizeMs, chars, outcome, unpaidMs, ...(flushed ? { flushed } : {}), ...(code ? { code } : {}),
      ...(live?.expected ? { terms: live.expected } : {}), ...(unsure ? { unsure } : {}), ...(listsLeft ? { listsLeft } : {}),
    })
    /** Ends the stream's work and settles what it pays, once whichever way it ends. False when it had already ended. */
    const stop = (outcome: Outcome, code?: StreamCode, whole?: LiveDone): boolean => {
      if (phase === 'ended') return false
      phase = 'ended'
      clearTimeout(idle)
      clearTimeout(longest)
      live?.close()
      const chargedMs = whole ? audioMs() : Math.min(confirmedMs, audioMs())
      // Settled whatever the steps before it did: a step that threw never skips the settle or its line.
      quotaWork = quotaWork
        .catch((err) => logger.error('voice-stream: quota step failed', { user: userId, error: errMsg(err) }))
        .then(() => settle(chargedMs, whole?.ms ?? 0))
        .then(({ raced, unpaidMs }) => {
          logLine(raced ? 'quota_race' : outcome, code, unpaidMs)
          const unchargedMs = audioMs() - chargedMs + unpaidMs
          if (unchargedMs >= 1000) logger.info('voice-stream audio not charged', { seconds: Math.round(unchargedMs / 1000) })
        })
      return true
    }
    const fail = (code: StreamCode, outcome: Outcome = 'error', extra: object = {}) => {
      if (!stop(outcome, code)) return
      send({ type: 'error', code, ...extra })
      ws.close(1000)
    }
    const armIdle = () => {
      clearTimeout(idle)
      idle = setTimeout(() => fail('TOO_LONG', 'idle'), STREAM_IDLE_MS)
    }

    // `ws` closes the socket itself on a frame it refuses; only one past 16 KB (1009) is the daemon's audio.
    ws.on('error', (err: Error & { code?: string }) => {
      if (err.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') stop('error', 'BAD_AUDIO')
      else stop('dropped')
    })
    // Every end passes here too, a server shutdown's included (wsServer.ts drainAllSockets).
    ws.on('close', () => stop('dropped'))
    if (refusal) { fail(refusal.code, 'error', refusal.resetAt ? { resetAt: refusal.resetAt } : {}); return }
    armIdle()
    longest = setTimeout(() => fail('TOO_LONG'), STREAM_MAX_OPEN_MS)

    /** Reserves the next slice. A day that cannot hold it, or a quota that cannot answer, ends the stream. */
    function reserveSlice(): void {
      const n = sliced++
      quotaWork = quotaWork.then(async () => {
        if (phase === 'ended') return
        try {
          const reservation = await voiceQuotaService.reserveForUser(userId, autonomousEnv, sliceId(n), STREAM_SLICE_MS)
          held++
          usedMsBefore ??= reservation.usedMsBefore
        } catch (err) {
          if (err instanceof VoiceQuotaExceededError) {
            fail('DAILY_VOICE_LIMIT_REACHED', 'error', { resetAt: err.snapshot.resetAt })
            return
          }
          // Ended first, so a log that throws cannot keep the stream going.
          fail('VOICE_QUOTA_UNAVAILABLE')
          logger.error('voice-stream: daily voice quota unavailable', { user: userId, error: errMsg(err) })
        }
      })
    }

    /** One quota step on its own: a failure is logged and stops no other step. */
    async function step(what: string, run: () => Promise<unknown>): Promise<boolean> {
      try { await run(); return true } catch (err) {
        logger.error(`voice-stream: quota ${what} failed`, { user: userId, error: errMsg(err) })
        return false
      }
    }

    /**
     * Pays [chargedMs]. Commits first, each on its own, so a failed release cannot leave a paid slice pending: held slices
     * inside it are committed, then the others released. Then what it covers beyond them: the whole slices the stream
     * ended before holding, one by one, then the exact rest. The day refusing one of these (two streams raced past the
     * limit) leaves the rest unpaid; `raced` says so and `unpaidMs` says how much, a failed commit counted in it too.
     */
    async function settle(chargedMs: number, transcribeMs: number): Promise<{ raced: boolean; unpaidMs: number }> {
      const wholeSlices = Math.floor(chargedMs / STREAM_SLICE_MS)
      let paidMs = 0
      let raced = false
      for (let n = 0; n < Math.min(held, wholeSlices); n++) {
        if (await step('commit', () => voiceQuotaService.commit(sliceId(n)))) paidMs += STREAM_SLICE_MS
      }
      for (let n = wholeSlices; n < held; n++) await step('release', () => voiceQuotaService.release(sliceId(n)))
      const owed: Array<[number | 'r', number]> = []
      for (let n = held; n < wholeSlices; n++) owed.push([n, STREAM_SLICE_MS])
      const restMs = chargedMs - wholeSlices * STREAM_SLICE_MS
      if (restMs > 0) owed.push(['r', restMs])
      for (const [n, ms] of owed) {
        try {
          const reservation = await voiceQuotaService.reserveForUser(userId, autonomousEnv, sliceId(n), ms)
          usedMsBefore ??= reservation.usedMsBefore
        } catch (err) {
          if (err instanceof VoiceQuotaExceededError) raced = true
          else logger.error('voice-stream: quota reserve failed', { user: userId, error: errMsg(err) })
          break
        }
        if (await step('commit', () => voiceQuotaService.commit(sliceId(n)))) paidMs += ms
      }
      if (paidMs > 0) void recordVoiceUsage(userId, new Date(), voiceIncrements(surface, usedMsBefore ?? 0, paidMs, transcribeMs))
      return { raced, unpaidMs: Math.round(chargedMs - paidMs) }
    }

    const asked = { lang, sr, ...(takesTerms ? { terms: true as const } : {}) }
    live = openDeepgramLive({ apiKey: apiKey!, ...asked, url: opts.deepgramUrl?.(asked) }, {
      open() {
        if (phase !== 'opening') return
        phase = 'streaming'
        openMs = since(began)
        send({ type: 'ready', model: DEEPGRAM_LIVE_MODEL, ...(takesTerms ? { terms: true } : {}) })
      },
      result(result) {
        if (phase === 'ended') return
        if (firstPartialMs === undefined && firstAudioAt !== undefined) firstPartialMs = since(firstAudioAt)
        if (result.final) confirmedMs = Math.max(confirmedMs, result.end * 1000)
        partials++
        send({ type: 'partial', ...result })
      },
      done(done) {
        if (phase === 'ended') return
        finalizeMs = done.ms
        chars = done.text.length
        flushed = done.flushed
        unsure = done.unsure?.length
        if (!stop(done.partial ? 'partial' : 'done', undefined, done.partial ? undefined : done)) return
        send({ type: 'done', text: done.text, ms: done.ms, ...(done.partial ? { partial: true } : {}), ...(done.unsure ? { unsure: done.unsure } : {}) })
        ws.close(1000)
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
        if (audioMs() > STREAM_MAX_AUDIO_MS) { fail('TOO_LONG'); return }
        while (sliced * STREAM_SLICE_MS < audioMs()) reserveSlice()
        live!.send(chunk)
        armIdle()
        return
      }
      let type: unknown, terms: unknown
      try { ({ type, terms } = (JSON.parse(raw.toString()) ?? {}) as { type?: unknown; terms?: unknown }) } catch { /* answered below */ }
      if (type === 'close') { stop('closed'); ws.close(1000); return }
      if (type === 'finalize' && phase === 'streaming') {
        phase = 'finalizing'
        clearTimeout(idle)
        live!.finalize()
        return
      }
      if (type === 'terms' && takesTerms) {
        const list = phase === 'streaming' && !audioBytes && !listed ? checkedTerms(terms) : undefined
        listed = true
        if (list) live!.expect(list)
        else listsLeft++
        return
      }
      fail('BAD_AUDIO')
    })
  }
}
