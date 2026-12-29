/**
 * Transcription for the cabled dial.
 *
 *   POST /api/voice/stt?lang=vi[&fallback=1]    multipart, one part `file` (WAV) → { transcript, lang, fallback[, unsure] }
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
 *   1. one of the account's 10 streams and uploads running at once (lib/voiceSlots.ts, #6105);
 *   2. the process-wide voice memory budget (lib/voiceBudget.ts), taken as the first is for the whole request,
 *      before the upload is buffered, and given back once it is answered or its client leaves while it is read;
 *   3. the account's plan's daily voice seconds (lib/voiceQuota.ts), charged by the clip's length before
 *      Deepgram is called and given back when no transcriber answers. Only PCM WAV is taken, so that length is
 *      known from the bytes (wavDurationMs).
 * How many clips an account sends one after another is held to what every signed-in route is
 * (middlewares/routeRateLimit.ts), far above any person dictating (#6103).
 *
 * THE FALLBACK (#5574). Every answer's `fallback` says whether this clip, empty, can be tried again by
 * ElevenLabs' scribe-v3 through OpenRouter (lib/fallbackStt.ts), in any language: JEV_OPENROUTER_API_KEY is set and the
 * clip is within FALLBACK_MAX_MS and FALLBACK_MAX_BYTES. The daemon's one retry of a heard clip then sends
 * `fallback=1`, and that upload goes to the fallback as it came instead of Deepgram, paid on OpenRouter's key and
 * bounded by the same checks. Its seconds are kept when the fallback answered, words or none; an answer in a
 * script outside the clip's language is none (#5955).
 *
 * A DEEPGRAM FAULT (#6077). When Deepgram gives no answer (refused, a spent balance, timed out, unreachable), the same
 * upload goes to the fallback in the same request, if it takes the clip and the client is still connected. Its answer
 * says `fallback: false`, as the fallback has had the clip.
 *
 * WHEN THE FALLBACK FAILS, asked first or after Deepgram, the upload fails: one 502 and the seconds back. Deepgram is
 * never asked after it.
 *
 * THE WORDS TO EXPECT. A client may name them in VOICE_TERMS_HEADER (lib/voiceTerms.ts), checked and bounded here, and
 * never logged. `unsure`: the words of the transcript that Deepgram itself doubts, left out when there are none.
 *
 * WHAT IT COUNTS. Each transcribed clip adds to the day's voice totals (lib/voiceUsage.ts), the dial's apart: the
 * devices' upload alone sends DIAL_VOICE_SURFACE_HEADER. Counts only, under the account's sharing choice.
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import multipart from '@fastify/multipart'

import { DeepgramError, pickVoiceLang, transcribeWavWithDeepgram } from '../lib/deepgramWav.js'
import { wavDurationMs } from '../lib/wav.js'
import { FALLBACK_MODEL, sttFallback, transcribeFallback } from '../lib/fallbackStt.js'
import { releaseVoice, reserveVoice } from '../lib/voiceBudget.js'
import { VoiceQuotaExceededError, voiceQuotaService } from '../lib/voiceQuota.js'
import { takeVoiceSlot } from '../lib/voiceSlots.js'
import { termsFromHeader, VOICE_TERMS_HEADER } from '../lib/voiceTerms.js'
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
 *  cli/src/cable/voiceStream.ts, which voiceStream.spec.ts holds to this). The wait is bounded by the fallback's own
 *  deadline, at most 90 s; FALLBACK_MAX_BYTES bounds its size. */
const FALLBACK_MAX_MS = 305_000
/** The largest clip the fallback is asked: FALLBACK_MAX_MS of audio as the phone and the daemon record it, 16 kHz mono
 *  16-bit, plus room for the header. A clip of the same length at a higher rate, more channels or more bits is larger,
 *  and goes to Deepgram as any upload does. The fallback's own copies of it are held in the voice budget besides
 *  (FALLBACK_COPIES). */
const FALLBACK_MAX_BYTES = 305 * 16_000 * 2 + 64 * 1024
/** What the fallback holds beside the upload while it has the clip: its base64 text, the JSON body built from it and
 *  fetch's buffer of that body, about the clip's size each. */
const FALLBACK_COPIES = 3
/** Deepgram's wait when the fallback can still take the clip (#6077): a dial waits 65 s after Done, and a 60 s clip is
 *  then 20 s here plus the fallback's 29 s. Deepgram's medians were 2.0, 3.0 and 3.1 s for 15, 60 and 300 s clips on
 *  12-24, and the slowest of the 15 calls 12.6 s. */
const DEEPGRAM_FIRST_MS = 20_000
/** Deepgram and then the fallback, from the start of the STT step (#6077): the phone waits 120 s, and this leaves 20 s
 *  to upload. A 5-minute take then has 80 s at the fallback, where real ones took 6.1 and 7.6 s on 12-24. */
const DEEPGRAM_FIRST_BUDGET_MS = 100_000

/** Whether the fallback would take this clip: both the answer's `fallback` and a `fallback=1` upload ask this, so the
 *  daemon or phone is never told of a retry the route would then send to Deepgram. */
function fallbackTakes(durationMs: number, bytes: number): boolean {
  return sttFallback() && durationMs <= FALLBACK_MAX_MS && bytes <= FALLBACK_MAX_BYTES
}

function dailyLimitMessage(err: VoiceQuotaExceededError): string {
  const minutes = Math.round(err.snapshot.limitSeconds / 60)
  const limit = minutes > 120 ? `${minutes / 60} hours` : `${minutes} minutes`
  return `You've used today's voice limit (${limit} a day). It resets at midnight UTC.`
}

function busy(reply: FastifyReply): void {
  sendError(reply, 'Voice is busy right now. Try again in a moment.', 'VOICE_BUSY', 503)
}

/** [reading], or a rejection once the client is gone: the multipart reader does not always end with the connection, and
 *  the request's slot and memory are given back when it does. */
function whileConnected<T>(raw: IncomingMessage, reading: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const gone = () => reject(new Error('client gone'))
    if (raw.aborted) gone()
    raw.once('aborted', gone)
    reading.then(resolve, reject)
  })
}

export async function voiceRoutes(app: FastifyInstance): Promise<void> {
  // Registered inside this plugin's scope, not in server.ts: multipart parsing exists for this route and
  // nothing else, so no other endpoint's body handling changes by adding it.
  // An upload is one part, the audio: every client sends the language in the query.
  await app.register(multipart, { limits: { fileSize: MAX_AUDIO_BYTES, files: 1, fields: 0, parts: 1 } })
  // What an answered upload still sends is read and dropped, so its connection serves the next request.
  app.addHook('onResponse', async (req) => { req.raw.resume() })

  if (!sttFallback()) logger.info('stt fallback off: no JEV_OPENROUTER_API_KEY')

  app.post(VOICE_STT_PATH, async (req, reply) => {
    const userId = req.user?.sub ?? ''
    const release = await takeVoiceSlot(userId)
    if (!release) {
      logger.warn('voice-stt: too many running at once', { user: userId })
      busy(reply)
      return
    }
    try {
      await withinBudget(req, reply, userId)
    } finally {
      release()
    }
  })

  async function withinBudget(req: FastifyRequest, reply: FastifyReply, userId: string): Promise<void> {
    // The whole request is an upper bound on the clip it carries: Node reads no more than Content-Length,
    // and a request without one (chunked) is held to the most this route accepts.
    const declared = Number(req.headers['content-length'])
    const held = Number.isFinite(declared) && declared > 0 ? Math.min(declared, MAX_AUDIO_BYTES + 64 * 1024) : MAX_AUDIO_BYTES
    if (!reserveVoice(held)) {
      logger.warn('voice-stt: voice memory budget full', { user: userId, bytes: held })
      busy(reply)
      return
    }
    try {
      await transcribe(req, reply, userId)
    } finally {
      releaseVoice(held)
    }
  }

  async function transcribe(req: FastifyRequest, reply: FastifyReply, userId: string): Promise<void> {
    // Where the request's time went, in whole ms: reading what is left of the upload once sign-in has passed, the day's
    // quota, Deepgram, and all of it from the request's arrival (sign-in, the commit and the rest between are only in
    // total). The caller logs it beside its own wait, so a slow answer names its part (#5340).
    const began = performance.now()
    const since = (from: number) => Math.round(performance.now() - from)
    let file
    try {
      file = await whileConnected(req.raw, req.file())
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
      audio = await whileConnected(req.raw, file.toBuffer())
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
    /** The fallback's answer, '' for none in the clip's script. `after` is the Deepgram fault it stands in for: when the
     *  fallback gives no answer either, the request fails with that one, else with the fallback's own, by a code. */
    const askFallback = async (after?: { err: unknown; cause: string }): Promise<string> => {
      const failure = (code: string) => after?.err ?? new Error(`fallback ${code}`)
      const copies = FALLBACK_COPIES * audio.length
      if (!reserveVoice(copies)) {
        logger.warn('voice-stt fallback skipped: voice memory budget full', { user: userId, bytes: copies })
        throw failure('memory')
      }
      let result
      try {
        // It never throws, and its result carries no error's words: only a status to log.
        result = await (after
          ? transcribeFallback(audio, lang, Math.max(0, DEEPGRAM_FIRST_BUDGET_MS - since(started)))
          : transcribeFallback(audio, lang))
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
      if (!answered) throw failure(result.status ?? result.outcome)
      return result.transcript
    }
    try {
      let transcript: string
      let unsure: string[] = []
      let viaDeepgram = false
      const terms = termsFromHeader(req.headers[VOICE_TERMS_HEADER])
      if (viaFallback) {
        transcript = await askFallback()
      } else {
        try {
          // Always WAV: the bytes were checked as PCM WAV above, so the caller's own type never chooses a decoder.
          ({ transcript, unsure } = await transcribeWavWithDeepgram(audio, 'audio/wav', lang, offered ? DEEPGRAM_FIRST_MS : STT_TIMEOUT_MS,
            ...(terms.length ? [terms] : [])))
          viaDeepgram = true
        } catch (err) {
          // Only Deepgram's own call is inside this try: nothing that fails after its words sends the clip again.
          if (!offered) throw err
          const cause = err instanceof DeepgramError ? err.code : 'error'
          // Nobody is left to read the words, so no second provider gets the clip. The response's side is asked, as
          // req.raw.destroyed is true once an upload has been read, its client there or not.
          if (reply.raw.destroyed) {
            logger.info('voice-stt fallback skipped: client gone', { user: userId, cause })
            throw err
          }
          transcript = await askFallback({ err, cause })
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
      // Not offered again after a fault: the fallback has had this clip, and the client would send it the same one. A
      // `fallback=1` answer keeps its true, as its client sends no more.
      sendSuccess(reply, { transcript, lang, fallback: offered && (viaDeepgram || viaFallback), ...(unsure.length ? { unsure } : {}) })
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
