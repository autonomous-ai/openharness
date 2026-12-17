/**
 * Transcription for the cabled dial.
 *
 *   POST /api/voice/stt?lang=vi[&fallback=1]    multipart, one part `file` (WAV) → { transcript, lang, fallback }
 *
 * ONE difference from routes/cursor.ts's endpoint, and it is the whole reason this file exists: this one
 * is authenticated by the caller's **SSO access token**, not by a shared secret. The `harness` CLI signs
 * in (`harness login`) and holds a real bearer token that refreshes itself; the dial holds no credential
 * at all and never talks to this service — it hands its audio down a USB cable to the daemon, and the
 * daemon is the one with an account.
 *
 * That matters beyond tidiness. The CLI ships from a PUBLIC repository, so a shared secret baked into it
 * is a secret nobody has. A bearer token is issued per person, expires, and can be revoked.
 *
 * NOT in the auth middleware's skip-list, deliberately: being absent from that list is what applies the
 * SSO gate, so `req.user` is populated here and an unauthenticated request never reaches this handler.
 *
 * WHAT BOUNDS IT. Every clip is paid on Harness's Deepgram key, so a signed-in account is held to what its
 * device would be held to (lib/deviceWs.ts), in this order, each before anything is spent on the next:
 *   1. a per-minute cap per account, counted in Redis across every pod (lib/rateLimit.ts);
 *   2. the process-wide voice memory budget (lib/voiceBudget.ts), taken for the whole request before the
 *      upload is buffered and given back once it is answered;
 *   3. the account's plan's daily voice seconds (lib/voiceQuota.ts), charged by the clip's length before
 *      Deepgram is called and given back when Deepgram fails. Only PCM WAV is taken, so that length is
 *      known from the bytes (wavDurationMs).
 *
 * THE FALLBACK (#5574). Every answer's `fallback` says whether an empty transcript in its language can be tried again
 * by NVIDIA's hosted Parakeet (lib/parakeet.ts): a model serves the language and NVIDIA_API_KEY is set. The daemon's one
 * retry of a heard clip then sends `fallback=1`, and that upload goes to Parakeet instead of Deepgram, paid on NVIDIA's
 * key and bounded by the same three checks, for a clip of at most PARAKEET_MAX_MS. Its seconds are kept when Parakeet
 * answered, words or none. When it failed or timed out, the same upload goes on to Deepgram as any other does.
 *
 * WHAT IT COUNTS. Each transcribed clip adds to the day's voice totals (lib/voiceUsage.ts), the dial's apart: the
 * devices' upload alone sends DIAL_VOICE_SURFACE_HEADER. Counts only, under the account's sharing choice.
 */
import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import multipart from '@fastify/multipart'

import { VOICE_WAV_LANGS, transcribeWavWithDeepgram } from '../lib/deepgramWav.js'
import { nvidiaKey, parakeetFallback, parakeetModel, transcribeWithParakeet } from '../lib/parakeet.js'
import { createRateLimiter } from '../lib/rateLimit.js'
import { wavDurationMs } from '../lib/wav.js'
import { releaseVoice, reserveVoice } from '../lib/voiceBudget.js'
import { VoiceQuotaExceededError, voiceQuotaService } from '../lib/voiceQuota.js'
import { voiceIncrements, voiceSurface } from '../lib/voiceUsage.js'
import { recordVoiceUsage } from '../lib/productUsage.js'
import { DIAL_VOICE_SURFACE_HEADER } from '../types/dialUsage.js'
import { sendError, sendSuccess } from '../utils/response.js'
import { logger } from '../utils/logger.js'

export const VOICE_STT_PATH = '/api/voice/stt'

/** ~25 MB — far above any dictation clip this serves, while still bounding one request's buffer. */
const MAX_AUDIO_BYTES = 25 * 1024 * 1024

/** Per account. Dictation is a clip every few seconds at most; a client in a loop does not get far. */
const PER_MINUTE = 10
const MINUTE_MS = 60_000

/** The longest clip Parakeet is asked: the daemon's single segment, at most 60 s. A unary call sends the whole clip as
 *  one message to NVIDIA and a streaming one in 32 KB messages, up to ~60 at 16 kHz, so without this bound a single
 *  upload could send as much as the route accepts. The call's deadline grows with the clip, so this also bounds the
 *  wait, at 20 s. */
const PARAKEET_MAX_MS = 60_000

function dailyLimitMessage(err: VoiceQuotaExceededError): string {
  const minutes = Math.round(err.snapshot.limitSeconds / 60)
  return `You've used today's voice limit (${minutes} minutes a day). It resets at midnight UTC.`
}

/** The language the dial stated. Unknown values fall back rather than failing: a transcript in the wrong
 *  language is recoverable by the person; a 400 in the middle of a spoken turn is not. */
function pickLang(value: unknown): string {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return VOICE_WAV_LANGS.has(v) ? v : 'en'
}

export async function voiceRoutes(app: FastifyInstance): Promise<void> {
  // Registered inside this plugin's scope, not in server.ts: multipart parsing exists for this route and
  // nothing else, so no other endpoint's body handling changes by adding it.
  await app.register(multipart, { limits: { fileSize: MAX_AUDIO_BYTES, files: 1 } })

  // Per plugin instance, so each app (and each test) counts from zero in this process when Redis is absent.
  const perMinute = createRateLimiter('voice-stt', MINUTE_MS, PER_MINUTE)

  if (!nvidiaKey()) logger.info('parakeet fallback off: no NVIDIA_API_KEY')

  app.post(VOICE_STT_PATH, async (req, reply) => {
    const userId = req.user?.sub ?? ''
    if (!(await perMinute.allows(userId))) {
      sendError(reply, 'Too many voice clips in a minute. Wait a moment and try again.', 'RATE_LIMITED', 429)
      return
    }

    // The whole request is an upper bound on the clip it carries: Node reads no more than Content-Length,
    // and a request without one (chunked) is held to the most this route accepts.
    const declared = Number(req.headers['content-length'])
    const held = Number.isFinite(declared) && declared > 0 ? Math.min(declared, MAX_AUDIO_BYTES + 64 * 1024) : MAX_AUDIO_BYTES
    if (!reserveVoice(held)) {
      logger.warn('voice-stt: voice memory budget full', { user: userId, bytes: held })
      sendError(reply, 'Voice is busy right now. Try again in a moment.', 'VOICE_BUSY', 503)
      return
    }
    try {
      await transcribe(req, reply, userId)
    } finally {
      releaseVoice(held)
    }
  })

  async function transcribe(req: FastifyRequest, reply: FastifyReply, userId: string): Promise<void> {
    // Where the request's time went, in whole ms: reading what is left of the upload once sign-in has passed, the day's
    // quota, Deepgram, and all of it from the request's arrival (sign-in, the commit and the rest between are only in
    // total). The caller logs it beside its own wait, so a slow answer names its part (#5340).
    const began = performance.now()
    const since = (from: number) => Math.round(performance.now() - from)
    let file
    try {
      file = await req.file()
    } catch {
      sendError(reply, 'Expected a multipart/form-data upload', 'BAD_REQUEST', 400)
      return
    }
    if (!file) {
      sendError(reply, 'Missing audio file', 'BAD_REQUEST', 400)
      return
    }

    let audio: Buffer
    try {
      audio = await file.toBuffer()
    } catch {
      sendError(reply, 'That recording is too long to transcribe', 'PAYLOAD_TOO_LARGE', 413)
      return
    }
    if (audio.length === 0) {
      sendError(reply, 'Empty audio file', 'BAD_REQUEST', 400)
      return
    }

    const readMs = since(began)
    const durationMs = wavDurationMs(audio)
    if (durationMs === null) {
      sendError(reply, 'Voice recordings must be uncompressed WAV audio', 'UNSUPPORTED_AUDIO', 415)
      return
    }

    const uploadId = `stt-${randomUUID()}`
    // One moment for the charge and its count: a clip answered after midnight counts on the day it was charged to.
    const now = new Date()
    const quotaStarted = performance.now()
    let reservation
    try {
      reservation = await voiceQuotaService.reserveForUser(userId, req.user?.autonomousEnv ?? 'prod', uploadId, durationMs, now)
    } catch (err) {
      if (err instanceof VoiceQuotaExceededError) {
        sendError(reply, dailyLimitMessage(err), err.code, 429, {
          limitSeconds: err.snapshot.limitSeconds,
          resetAt: err.snapshot.resetAt,
        })
        return
      }
      logger.error('voice-stt: daily voice quota unavailable', { user: userId, error: err instanceof Error ? err.message : String(err) })
      sendError(reply, 'Voice is unavailable right now. Try again in a moment.', 'VOICE_QUOTA_UNAVAILABLE', 503)
      return
    }

    const quotaMs = since(quotaStarted)
    const query = req.query as { lang?: unknown; fallback?: unknown } | undefined
    const lang = pickLang(query?.lang)
    const offered = parakeetFallback(lang)
    // Exactly the one value: a repeated query parses to an array, and anything else is an ordinary upload.
    const viaParakeet = query?.fallback === '1' && offered && durationMs <= PARAKEET_MAX_MS
    const started = performance.now()
    const timed = (sttMs: number) => reply.header('server-timing',
      `read;dur=${readMs}, quota;dur=${quotaMs}, stt;dur=${sttMs}, total;dur=${Math.round(reply.elapsedTime)}`)
    try {
      let transcript: string | undefined
      if (viaParakeet) {
        // It never throws, and its result carries no error's words: only a status name to log.
        const result = await transcribeWithParakeet(audio, lang)
        if (result.outcome === 'text' || result.outcome === 'empty') transcript = result.transcript
        logger.info('voice-stt fallback', {
          user: userId,
          model: parakeetModel(lang)!.model,
          lang,
          ms: result.ms,
          chars: transcript?.length ?? 0,
          outcome: result.outcome,
          ...(result.status ? { status: result.status } : {}),
        })
      }
      // Parakeet down, unknown or out of trial: the upload goes to Deepgram as any other, so a raised clip's unraised
      // Deepgram retry (#5173), which this one is, still finds the words.
      const viaDeepgram = transcript === undefined
      if (transcript === undefined) {
        // Always WAV: the bytes were checked as PCM WAV above, so the caller's own type never chooses a decoder.
        transcript = await transcribeWavWithDeepgram(audio, 'audio/wav', lang)
      }
      const transcribeMs = performance.now() - started
      const sttMs = Math.round(transcribeMs)
      await voiceQuotaService.commit(uploadId).catch((err) => {
        // Left pending, the cleanup worker would hand these seconds back: logged, never silent.
        logger.error('voice-stt: quota commit failed', { user: userId, error: err instanceof Error ? err.message : String(err) })
      })
      // Only a clip charged by this request: one already charged counted when it was. Not awaited, and it never
      // throws: counting never holds or fails the answer.
      if (reservation.state === 'reserved') {
        const surface = voiceSurface(req.headers[DIAL_VOICE_SURFACE_HEADER])
        void recordVoiceUsage(userId, now, voiceIncrements(surface, reservation.usedMsBefore, durationMs, transcribeMs))
      }
      // The user is logged, the words are not. A transcript is the most private thing this service sees,
      // and the useful diagnostics — did it arrive, how big, what language, did it come back empty — do
      // not require keeping it. A clip Parakeet answered has only its fallback line above.
      if (viaDeepgram) {
        logger.info('voice-stt', {
          user: userId,
          bytes: audio.length,
          lang,
          chars: transcript.length,
          readMs,
          quotaMs,
          sttMs,
        })
      }
      timed(sttMs)
      sendSuccess(reply, { transcript, lang, fallback: offered })
    } catch (err) {
      const sttMs = since(started)
      await voiceQuotaService.release(uploadId).catch(() => { /* the cleanup worker releases a stale pending one */ })
      logger.error('voice-stt failed', {
        user: userId,
        error: err instanceof Error ? err.message : String(err),
        sttMs,
      })
      timed(sttMs)
      sendError(reply, 'Transcription failed', 'STT_FAILED', 502)
    }
  }
}
