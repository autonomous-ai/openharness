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
 *   1. a per-minute cap per account, counted in Redis across every pod with the streaming voice socket's streams
 *      (lib/rateLimit.ts `voiceRateLimiter`);
 *   2. the process-wide voice memory budget (lib/voiceBudget.ts), taken for the whole request before the
 *      upload is buffered and given back once it is answered;
 *   3. the account's plan's daily voice seconds (lib/voiceQuota.ts), charged by the clip's length before
 *      Deepgram is called and given back when no transcriber answers. Only PCM WAV is taken, so that length is
 *      known from the bytes (wavDurationMs).
 *
 * THE FALLBACK (#5574). Every answer's `fallback` says whether this clip, empty, can be tried again by
 * ElevenLabs' scribe-v3 through OpenRouter (lib/fallbackStt.ts), in any language: JEV_OPENROUTER_API_KEY is set and the
 * clip is within FALLBACK_MAX_MS and FALLBACK_MAX_BYTES. The daemon's one retry of a heard clip then sends
 * `fallback=1`, and that upload goes to the fallback as it came instead of Deepgram, paid on OpenRouter's key and
 * bounded by the same three checks. Its seconds are kept when the fallback answered, words or none; an answer in a
 * script outside the clip's language is none (#5955). When it failed or timed out, the same upload goes on to Deepgram,
 * if the client is still connected.
 *
 * A DEEPGRAM FAULT (#6077). When Deepgram gives no answer (refused, a spent balance, timed out, unreachable), the same
 * upload goes to the fallback in the same request, if it takes the clip, this request has not asked it yet and the
 * client is still connected. Its answer says `fallback: false`, as the fallback has had the clip. Both failing is one
 * 502 and the seconds back.
 *
 * WHILE DEEPGRAM IS DOWN (#6077, lib/deepgramSkip.ts). After a timeout, or three other faults in a row, a clip the
 * fallback takes goes there first, and to Deepgram only when the fallback fails, so nobody waits out the same fault
 * again. A minute later one clip at a time tries Deepgram first, until it answers. Every Deepgram call here counts,
 * each for the model it is sent to alone.
 *
 * WHAT IT COUNTS. Each transcribed clip adds to the day's voice totals (lib/voiceUsage.ts), the dial's apart: the
 * devices' upload alone sends DIAL_VOICE_SURFACE_HEADER. Counts only, under the account's sharing choice.
 */
import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import multipart from '@fastify/multipart'

import {
  DeepgramError, deepgramWavModel, pickVoiceLang, transcribeWavWithDeepgram, type DeepgramWavModel,
} from '../lib/deepgramWav.js'
import { createDeepgramSkip, type DeepgramSkip } from '../lib/deepgramSkip.js'
import { voiceRateLimiter } from '../lib/rateLimit.js'
import { wavDurationMs } from '../lib/wav.js'
import { FALLBACK_MODEL, sttFallback, transcribeFallback } from '../lib/fallbackStt.js'
import { releaseVoice, reserveVoice } from '../lib/voiceBudget.js'
import { VoiceQuotaExceededError, voiceQuotaService } from '../lib/voiceQuota.js'
import { voiceIncrements, voiceSurface } from '../lib/voiceUsage.js'
import { recordVoiceUsage } from '../lib/productUsage.js'
import { DIAL_VOICE_SURFACE_HEADER } from '../types/dialUsage.js'
import { STT_TIMEOUT_MS } from '../lib/sttTimeout.js'
import { sendError, sendSuccess } from '../utils/response.js'
import { logger } from '../utils/logger.js'

export const VOICE_STT_PATH = '/api/voice/stt'

/** ~25 MB — far above any dictation clip this serves, while still bounding one request's buffer. */
const MAX_AUDIO_BYTES = 25 * 1024 * 1024

/** The longest clip the fallback is asked: the phone's whole 5-minute take (maxTake, #5723), sent whole and never cut,
 *  as cutting lost words (#5574), plus 5 s: a take that runs to the cap ends a fraction past 300 s, as the recorder
 *  hands over its last buffers after the timer (a real one was 300.2 s, #5723). The daemon asks for as much: a Pro's
 *  stream that ends with no words for speech it heard sends the whole take again, up to 305 s (AGAIN_MAX_SECONDS in
 *  cli/src/cable/voiceStream.ts, which voiceStream.spec.ts holds to this). The wait is bounded by STT_BUDGET_MS;
 *  FALLBACK_MAX_BYTES bounds its size. */
const FALLBACK_MAX_MS = 305_000
/** The largest clip the fallback is asked: FALLBACK_MAX_MS of audio as the phone and the daemon record it, 16 kHz mono
 *  16-bit, plus room for the header. A clip of the same length at a higher rate, more channels or more bits is larger,
 *  and goes to Deepgram as any upload does. The fallback's own copies of it are held in the voice budget besides
 *  (FALLBACK_COPIES). */
const FALLBACK_MAX_BYTES = 305 * 16_000 * 2 + 64 * 1024
/** What the fallback holds beside the upload while it has the clip: its base64 text, the JSON body built from it and
 *  fetch's buffer of that body, about the clip's size each. */
const FALLBACK_COPIES = 3
/** The whole transcription of a `fallback=1` request, the fallback and then Deepgram, from the start of its STT step:
 *  under the server's 120 s idle connectionTimeout (server.ts), which would otherwise drop an answer already charged.
 *  The fallback's deadline is at most 90 s; Deepgram gets what is left, at most its own STT_TIMEOUT_MS. */
const STT_BUDGET_MS = 110_000
/** Deepgram's wait when it is asked first and the fallback can still take the clip (#6077): a dial waits 65 s after Done,
 *  and a 60 s clip is then 20 s here plus the fallback's 29 s. Deepgram's medians were 2.0, 3.0 and 3.1 s for 15, 60 and
 *  300 s clips on 12-24, and the slowest of the 15 calls 12.6 s. */
const DEEPGRAM_FIRST_MS = 20_000
/** Deepgram and the fallback, whichever is first, from the start of the STT step (#6077): the phone waits 120 s, and
 *  this leaves it 20 s to upload. A 5-minute take then has 80 s at the fallback, where real ones took 6.1 and 7.6 s on
 *  12-24. */
const DEEPGRAM_FIRST_BUDGET_MS = 100_000

/** Whether the fallback would take this clip: both the answer's `fallback` and a `fallback=1` upload ask this, so the
 *  daemon or phone is never told of a retry the route would then send to Deepgram. */
function fallbackTakes(durationMs: number, bytes: number): boolean {
  return sttFallback() && durationMs <= FALLBACK_MAX_MS && bytes <= FALLBACK_MAX_BYTES
}

function dailyLimitMessage(err: VoiceQuotaExceededError): string {
  const minutes = Math.round(err.snapshot.limitSeconds / 60)
  return `You've used today's voice limit (${minutes} minutes a day). It resets at midnight UTC.`
}

export async function voiceRoutes(app: FastifyInstance): Promise<void> {
  // Registered inside this plugin's scope, not in server.ts: multipart parsing exists for this route and
  // nothing else, so no other endpoint's body handling changes by adding it.
  await app.register(multipart, { limits: { fileSize: MAX_AUDIO_BYTES, files: 1 } })

  // Per plugin instance, so each app (and each test) counts from zero in this process when Redis is absent.
  const perMinute = voiceRateLimiter()
  // One per model an upload can go to, which the type holds to deepgramWavModel's. The app is made once a process.
  const deepgramSkips: Record<DeepgramWavModel, DeepgramSkip> = {
    'nova-2': createDeepgramSkip('nova-2'),
    'nova-3': createDeepgramSkip('nova-3'),
  }

  if (!sttFallback()) logger.info('stt fallback off: no JEV_OPENROUTER_API_KEY')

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
    const lang = pickVoiceLang(query?.lang)
    const offered = fallbackTakes(durationMs, audio.length)
    // Exactly the one value: a repeated query parses to an array, and anything else is an ordinary upload.
    const viaFallback = query?.fallback === '1' && offered
    const started = performance.now()
    const timed = (sttMs: number) => reply.header('server-timing',
      `read;dur=${readMs}, quota;dur=${quotaMs}, stt;dur=${sttMs}, total;dur=${Math.round(reply.elapsedTime)}`)
    // Whether this request has asked the fallback: it is asked once at most.
    let asked = false
    /** The fallback's answer, '' for none in the clip's script, or undefined when it failed or was not asked for want of
     *  memory. `after` is why it stands in for Deepgram, a fault's code or `skip`, and what is left for it. */
    const askFallback = async (after?: { cause: string; capMs: number }): Promise<string | undefined> => {
      const copies = FALLBACK_COPIES * audio.length
      if (!reserveVoice(copies)) {
        logger.warn('voice-stt fallback skipped: voice memory budget full', { user: userId, bytes: copies })
        return undefined
      }
      asked = true
      let result
      try {
        // It never throws, and its result carries no error's words: only a status to log.
        result = await (after ? transcribeFallback(audio, lang, after.capMs) : transcribeFallback(audio, lang))
      } finally {
        releaseVoice(copies)
      }
      const answered = result.outcome === 'text' || result.outcome === 'empty' || result.outcome === 'script'
      logger.info('voice-stt fallback', {
        user: userId,
        model: FALLBACK_MODEL,
        lang,
        ms: result.ms,
        chars: answered ? result.transcript.length : 0,
        outcome: result.outcome,
        ...(result.status ? { status: result.status } : {}),
        ...(after ? { cause: after.cause } : {}),
      })
      return answered ? result.transcript : undefined
    }
    /** Whether nobody is left to read the words, so the second provider, `next`, does not get the clip: said in the log.
     *  The response's side is asked, as req.raw.destroyed is true once an upload has been read, its client there or not. */
    const clientGone = (next: 'fallback' | 'deepgram', cause: string): boolean => {
      if (reply.raw.destroyed) logger.info(`voice-stt ${next} skipped: client gone`, { user: userId, cause })
      return reply.raw.destroyed
    }
    const deepgramSkip = deepgramSkips[deepgramWavModel(lang)]
    try {
      const place = offered && !viaFallback ? deepgramSkip.place() : 'open'
      // An answer in another script is none, and stands: Deepgram is not asked after it.
      let transcript: string | undefined
      if (viaFallback) transcript = await askFallback()
      // Deepgram's time is kept back, should the fallback fail.
      else if (place === 'skip') transcript = await askFallback({ cause: 'skip', capMs: DEEPGRAM_FIRST_BUDGET_MS - DEEPGRAM_FIRST_MS })
      const fallbackFirst = viaFallback ? 'fallback' : place === 'skip' ? 'skip' : undefined
      if (fallbackFirst && transcript === undefined && clientGone('deepgram', fallbackFirst)) throw new Error('client gone')
      let viaDeepgram = false
      let afterFault = false
      // The fallback down, out of credit, past its deadline or with no memory for it: the upload goes to Deepgram as any
      // other, so a raised clip's unraised Deepgram retry (#5173), which this one is, still finds the words.
      if (transcript === undefined) {
        // After a fallback, what the budget has left, however little: a short wait beats no try.
        const deepgramMs = offered && !viaFallback
          ? DEEPGRAM_FIRST_MS
          : Math.min(STT_TIMEOUT_MS, Math.max(0, STT_BUDGET_MS - since(started)))
        try {
          // Always WAV: the bytes were checked as PCM WAV above, so the caller's own type never chooses a decoder.
          transcript = await deepgramSkip.watch(place, () => transcribeWavWithDeepgram(audio, 'audio/wav', lang, deepgramMs))
          viaDeepgram = true
        } catch (err) {
          // Only Deepgram's own call is inside this try: nothing that fails after its words sends the clip again. A
          // clip there was no memory for (`fallback=1`, or a skip) has not been to the fallback: it goes now, if its
          // copies fit.
          if (!offered || asked) throw err
          const cause = err instanceof DeepgramError ? err.code : 'error'
          if (clientGone('fallback', cause)) throw err
          transcript = await askFallback({
            cause,
            capMs: Math.max(0, DEEPGRAM_FIRST_BUDGET_MS - since(started)),
          })
          if (transcript === undefined) throw err
          afterFault = true
        }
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
      // not require keeping it. A clip the fallback answered has only its fallback line above.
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
      // Never offered again once this request asked it, answered or failed: the client would send it the same clip. A
      // `fallback=1` answer keeps its true, as its client sends no more.
      sendSuccess(reply, { transcript, lang, fallback: offered && (viaFallback ? !afterFault : !asked) })
    } catch (err) {
      const sttMs = since(started)
      await voiceQuotaService.release(uploadId).catch(() => { /* the cleanup worker releases a stale pending one */ })
      logger.error('voice-stt failed', {
        user: userId,
        // A Deepgram fault by its code: its message can hold Deepgram's own words.
        error: err instanceof DeepgramError ? err.code : err instanceof Error ? err.message : String(err),
        sttMs,
      })
      timed(sttMs)
      sendError(reply, 'Transcription failed', 'STT_FAILED', 502)
    }
  }
}
