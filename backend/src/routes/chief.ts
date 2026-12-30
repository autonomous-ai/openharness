/**
 * Chief's model and voice behind the Harness sign-in (devices/harness-pro/docs/chief.md, "Behind the sign-in").
 *
 *   POST /api/chief/token                 a computer's sign-in → { token, expiresIn, model }
 *   POST /api/chief/v1/messages           that token, Anthropic's Messages format → the relay's answer, streamed through
 *   POST /api/chief/v1/chat/completions   that token, { messages } → one word, and how likely each of the others was
 *   POST /api/chief/speech                a sign-in, { text } → 16 kHz mono PCM16, streamed through
 *
 * WHY A TOKEN OF ITS OWN. The model is called by Claude Code, which holds what it calls with for days, in a process that
 * reads other agents' words. So it holds a token that opens this model and nothing else of the account's, lives 30
 * minutes, and ends with the computer's session: signed out, the next request is refused, on every pod
 * (lib/harnessSession.ts). Claude Code asks for the next one by itself (cli/src/chief/model.ts). Speech is asked for by
 * Harness's own process, which has the sign-in, as `/api/voice/stt` is.
 *
 * WHAT IS FIXED HERE. The model, the voice, and the relay's address and key: a caller names none of them.
 *
 * WHAT IS NOT KEPT. Anything anyone wrote or said: not here, and in no log line, error or measure. A log line is a failure's,
 * with the account, a status and a time: Chief asks thousands of times a day, so what went well is only counted.
 *
 * WHAT BOUNDS IT is in lib/chiefLimits.ts, and below: the size of a request and how long one may take.
 */
import { once } from 'node:events'
import { PassThrough, Transform, type Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  askModel, askVoice, CHIEF_MODEL, chiefRelayConfigured, drop, eventsOf, formatHeaders, MODEL_PATHS, modelRequest, mostOf, openWait, refusalOf,
  tokensOf, usageReader, wholeOf, wordRequest, type Passing, type Refusal,
} from '../lib/chiefRelay.js'
import {
  CHARACTERS_A_DAY, MODEL_AT_ONCE, openRoom, secondsLeftToday, takeModelSlot, takeSpeechSlot, takeToday, TOKENS_A_DAY, type Room,
} from '../lib/chiefLimits.js'
import { authenticateChiefToken, CHIEF_TOKEN_TTL_SEC, issueChiefToken } from '../lib/harnessSession.js'
import { metrics } from '../lib/metrics.js'
import { createRateLimiter } from '../lib/rateLimit.js'
import { bearerToken, SsoAuthError } from '../lib/ssoAuth.js'
import { errorHandler } from '../middlewares/errorHandler.js'
import { validateBody } from '../middlewares/validation.js'
import { sendError, sendSuccess } from '../utils/response.js'
import { logger } from '../utils/logger.js'

/** The model holds 262,144 tokens, which are about 1.3 MB as they are sent. */
const MODEL_MAX_BYTES = 4 * 1024 * 1024
/** The whole of it has come by then: the longest there is at 400 kbit a second. A laptop that slept in the middle, or one that
 *  sends nothing, does not keep its place. */
const MODEL_COMES_MS = 30_000
/** A long conversation takes the relay a while to read, and an answer that is not a stream comes all at once. Cloudflare, in
 *  front of this server, answers for it with a page of its own after 100 s of silence; Claude Code gives up after 10 minutes. */
const MODEL_WAITS = { silenceMs: 90_000, wholeMs: 600_000 }

/** Sixteen seconds of speech, the most a Pro is sent, are about 250 letters. */
const SPEECH_MAX_CHARACTERS = 1_000
/** Those letters in any script, each escaped as JSON may. */
const SPEECH_MAX_BYTES = 8 * 1024
const SPEECH_WAITS = { silenceMs: 10_000, wholeMs: 30_000 }

const MINUTE_MS = 60_000
/** As many as fit in a minute at a second each, twice over, so only a loop of refusals meets it. */
const asksAMinute = createRateLimiter('chief-model', MINUTE_MS, 2 * 60 * MODEL_AT_ONCE)
const tokensAMinute = createRateLimiter('chief-token', MINUTE_MS, 60)

const NOT_SET_UP = 'Chief is not set up on this server'

/** Runs [done] when the answer's connection is over, however the request ended: answered, refused or its caller gone. */
function afterwards(reply: FastifyReply, done: () => void): void {
  if (reply.raw.destroyed) done()
  else reply.raw.once('close', done)
}

export async function chiefRoutes(app: FastifyInstance): Promise<void> {
  if (!chiefRelayConfigured()) logger.info('chief off: no CHIEF_RELAY_URL and CHIEF_RELAY_KEY')
  await app.register(modelRoutes)

  // The sign-in's own gate applies (middlewares/authMiddleware.ts). Only a computer runs Chief, and only its Harness session
  // can be ended at once: a sign-in of the account service's is told apart from one that is over, as the computer has only
  // to renew it to be given a session (routes/auth.ts `harnessSession`).
  app.post('/api/chief/token', async (req, reply) => {
    const { sub: userId, harnessSessionId, harnessSessionKind } = req.user!
    if (!chiefRelayConfigured()) return sendError(reply, NOT_SET_UP, 'CHIEF_NOT_CONFIGURED', 503)
    if (!harnessSessionId || harnessSessionKind !== 'computer') {
      return sendError(reply, 'Chief needs a computer signed in to Harness', 'COMPUTER_SESSION_REQUIRED', 403)
    }
    if (!await tokensAMinute.allows(userId)) return sendError(reply, 'Too many requests. Try again in a minute.', 'RATE_LIMITED', 429)
    try {
      return sendSuccess(reply, { token: await issueChiefToken(harnessSessionId, userId), expiresIn: CHIEF_TOKEN_TTL_SEC, model: CHIEF_MODEL })
    } catch (err) {
      logger.error('chief: no token could be made', undefined, { user: userId, error: err instanceof Error ? err.name : 'unknown' })
      return sendError(reply, 'Authentication service unavailable', 'AUTH_SERVICE_UNAVAILABLE', 503)
    }
  })

  app.post<{ Body: { text: string } }>('/api/chief/speech', {
    bodyLimit: SPEECH_MAX_BYTES,
    preHandler: [validateBody(z.object({ text: z.string().trim().min(1).max(SPEECH_MAX_CHARACTERS) }))],
  }, async (req, reply) => {
    const { text } = req.body
    const userId = req.user!.sub
    if (!chiefRelayConfigured()) return sendError(reply, NOT_SET_UP, 'CHIEF_NOT_CONFIGURED', 503)
    const release = await takeSpeechSlot(userId)
    if (!release) return sendError(reply, 'Chief is already speaking', 'SPEECH_BUSY', 429)
    afterwards(reply, release)
    let settle
    try {
      settle = await takeToday('characters', userId, text.length, CHARACTERS_A_DAY)
    } catch (err) {
      logger.error('chief: the day\'s count could not be read', undefined, { user: userId, what: 'speech', error: err instanceof Error ? err.name : 'unknown' })
      return sendError(reply, 'Chief\'s voice is unavailable. Try again.', 'SPEECH_UNAVAILABLE', 503)
    }
    if (!settle) {
      reply.header('retry-after', String(secondsLeftToday()))
      return sendError(reply, 'Chief has said all it can today. It starts again at midnight UTC.', 'DAILY_SPEECH_LIMIT', 429)
    }
    const took = await relayed(req, reply, {
      what: 'speech', waits: SPEECH_WAITS, type: 'audio/pcm', ask: (signal) => askVoice(text, signal),
      refused: () => { sendError(reply, 'Chief\'s voice did not answer', 'SPEECH_FAILED', 502) },
      used: (bytes) => ({ characters: bytes > 0 ? text.length : 0 }),
    })
    if (!took) await settle(0)
    return reply
  })
}

/** A refusal in Anthropic's own shape, which Claude Code reads. `again: false`: asking again now cannot help. */
function refuse(reply: FastifyReply, status: number, type: string, message: string, { retryAfter, again }: { retryAfter?: number; again?: false } = {}): FastifyReply {
  if (retryAfter) reply.header('retry-after', String(retryAfter))
  if (again === false) reply.header('x-should-retry', 'false')
  return reply.code(status).send({ type: 'error', error: { type, message } })
}

const DID_NOT_ANSWER = 'Chief\'s model did not answer.'
/** The end of a stream that failed after it began. */
const FAILED = `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message: DID_NOT_ANSWER } })}\n\n`
/** The words Claude Code knows a full conversation by, so that Chief begins a new one. */
const TOO_LONG = 'prompt is too long'
/** What a refusal of the relay's is to Claude Code. Never a 401 or 403, which would send it for a new token over a key of ours. */
const REFUSED: Record<Refusal, (reply: FastifyReply) => FastifyReply> = {
  too_long: (reply) => refuse(reply, 400, 'invalid_request_error', TOO_LONG),
  invalid: (reply) => refuse(reply, 400, 'invalid_request_error', 'Chief\'s model could not take that request.'),
  busy: (reply) => refuse(reply, 529, 'overloaded_error', 'Chief\'s model is busy.', { retryAfter: 2 }),
  key: (reply) => refuse(reply, 502, 'api_error', DID_NOT_ANSWER, { again: false }),
  down: (reply) => refuse(reply, 502, 'api_error', DID_NOT_ANSWER),
}

const WORD_URL = `/api/chief${MODEL_PATHS.word}`
const whatOf = (req: FastifyRequest): 'model' | 'word' => (req.routeOptions.url === WORD_URL ? 'word' : 'model')

/**
 * A request as it goes on, or why it does not. What it was read as goes with this function's end, and is not to be named where the relay is
 * waited for: small things take up to twenty times their letters in memory, and an answer may take minutes. Nor is what goes on longer
 * than what may come: a number can be written longer than it was sent.
 */
function written(req: FastifyRequest): { sent: Uint8Array<ArrayBuffer>; stream: boolean; most: number } | { why: string } {
  const body = req.body as Record<string, unknown> | null | undefined, what = whatOf(req)
  req.body = undefined
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) return { why: 'A request needs its messages.' }
  const text = what === 'word' ? wordRequest(body) : modelRequest(body)
  if (text === null) return { why: 'Chief\'s model takes words and the caller\'s own tools.' }
  const sent = new TextEncoder().encode(text)
  return sent.length > MODEL_MAX_BYTES ? { why: TOO_LONG } : { sent, stream: what === 'model' && body.stream === true, most: mostOf(what, sent, body) }
}

/** What Claude Code calls, under `ANTHROPIC_BASE_URL` = <backend>/api/chief, and Chief's own process: everything here takes Chief's
 *  token alone. */
async function modelRoutes(app: FastifyInstance): Promise<void> {
  app.setErrorHandler(async (error: Error & { statusCode?: number; code?: string }, req, reply) => {
    const status = error.statusCode ?? 500
    if (status === 413 || status === NO_ROOM) {
      // Answered while it is still being sent, the caller hears only that the connection broke, and sends it all again.
      req.raw.unpipe().resume()
      await finished(req.raw).catch(() => { /* its caller left */ })
      // Not the format's 413, which Claude Code takes for too many pictures.
      return status === 413 ? REFUSED.too_long(reply) : noRoom(req, reply)
    }
    if (status >= 400 && status < 500) return refuse(reply, 400, 'invalid_request_error', 'That request could not be read.')
    return errorHandler(error as Parameters<typeof errorHandler>[0], req, reply)
  })

  app.addHook('onRequest', async (req, reply) => {
    const key = req.headers['x-api-key']
    try {
      req.user = await authenticateChiefToken(bearerToken(req.headers.authorization) ?? (typeof key === 'string' ? key : ''))
    } catch (err) {
      if (err instanceof SsoAuthError && err.code === 'INVALID_TOKEN') return refuse(reply, 401, 'authentication_error', 'Sign in to Harness again.')
      return refuse(reply, 503, 'api_error', 'Harness could not check your sign-in.')
    }
  })

  // What Claude Code may ask for beside the messages (counting tokens, a list of models): it does without each on a 404.
  app.route({ method: ['GET', 'POST'], url: '/api/chief/v1/*', handler: async (_req, reply) => refuse(reply, 404, 'not_found_error', 'Chief has no such request.') })

  const rooms = new WeakMap<FastifyRequest, Room>()
  // One word (for whom something was said, what a second reader takes an answer for, whether notes bear a sentence out) has its place, its
  // room and its share of the day among the answers.
  for (const path of Object.values(MODEL_PATHS)) app.post(`/api/chief${path}`, { bodyLimit: MODEL_MAX_BYTES, onRequest: place, preParsing: counted }, async (req, reply) => {
    const userId = req.user!.sub, what = whatOf(req), asked = written(req)
    if ('why' in asked) return refuse(reply, 400, 'invalid_request_error', asked.why)
    const { sent, stream, most } = asked
    if (!rooms.get(req)!.reach(sent.length)) return noRoom(req, reply)
    let settle
    try {
      settle = await takeToday('tokens', userId, most, TOKENS_A_DAY)
    } catch (err) {
      logger.error('chief: the day\'s count could not be read', undefined, { user: userId, what, error: err instanceof Error ? err.name : 'unknown' })
      return refuse(reply, 503, 'api_error', DID_NOT_ANSWER)
    }
    if (!settle) {
      return refuse(reply, 429, 'rate_limit_error', 'Chief has read all it can today. It starts again at midnight UTC.', { retryAfter: secondsLeftToday(), again: false })
    }
    const usage = usageReader(stream)
    const took = await relayed(req, reply, {
      what, waits: MODEL_WAITS, type: stream ? 'text/event-stream' : 'application/json',
      ask: (signal) => askModel(what, sent, formatHeaders(req.headers), signal),
      passing: stream ? eventsOf() : wholeOf(what), failed: stream ? FAILED : undefined,
      heard: (piece) => { usage.read(piece) },
      refused: async (answer) => { REFUSED[answer ? await refusalOf(answer) : 'down'](reply) },
      used: () => ({ ...usage.used() }),
    })
    const used = usage.used()
    if (!took) await settle(0)
    // An answer that did not say what it used, or was left before it did, stands at the most it may have come to.
    else if (used) await settle(tokensOf(used))
    return reply
  })

  /** A place for the request before a byte of it is read: among the person's at once, and one that is not to be had is said
   *  before they send it. */
  async function place(req: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    const userId = req.user!.sub
    if (!chiefRelayConfigured()) return refuse(reply, 503, 'api_error', `${NOT_SET_UP}.`, { again: false })
    if (!await asksAMinute.allows(userId)) return refuse(reply, 429, 'rate_limit_error', 'Too many requests.', { retryAfter: 30 })
    const release = await takeModelSlot(userId)
    if (!release) return refuse(reply, 429, 'rate_limit_error', 'Chief is already asking as much as it can at once.', { retryAfter: 1 })
    afterwards(reply, release)
    const room = openRoom(userId)
    if (!room.fits(Math.min(Number(req.headers['content-length']) || 0, MODEL_MAX_BYTES))) return noRoom(req, reply)
    rooms.set(req, room)
    afterwards(reply, () => { room.letGo() })
    const late = setTimeout(() => {
      logger.warn('chief: a request did not arrive in time', { user: userId })
      metrics.chief(whatOf(req), 'late_request', undefined, {})
      req.raw.destroy()
    }, MODEL_COMES_MS)
    req.raw.once('end', () => { clearTimeout(late) })
    afterwards(reply, () => { clearTimeout(late) })
  }

  /** The request as it comes, each piece taking its room: past the last of it the rest is let by unread. */
  async function counted(req: FastifyRequest, _reply: FastifyReply, payload: Readable): Promise<Readable> {
    const room = rooms.get(req)!
    const pieces = new Transform({
      transform(piece: Buffer, _encoding, next) {
        if (room.take(piece.length)) next(null, piece)
        else next(Object.assign(new Error('no room'), { statusCode: NO_ROOM }))
      },
    })
    payload.once('error', (error) => { pieces.destroy(error) })
    return payload.pipe(pieces)
  }
}

const NO_ROOM = 529
const noRoom = (req: FastifyRequest, reply: FastifyReply): FastifyReply => {
  metrics.chief(whatOf(req), 'no_room', undefined, {})
  return refuse(reply, NO_ROOM, 'overloaded_error', 'Harness is busy.', { retryAfter: 2 })
}

interface Relayed {
  what: 'model' | 'word' | 'speech'
  waits: Parameters<typeof openWait>[1]
  /** What a real answer says it is: a proxy's page, with its own 200, is none. */
  type: string
  ask(signal: AbortSignal): Promise<Response>
  /** What goes on of the answer: all of it unless this says less. */
  passing?: Passing
  /** What a caller that has some of an answer hears when the rest failed; without it the connection breaks off. */
  failed?: string
  /** Hears what goes on. */
  heard?(piece: Uint8Array): void
  /** Answers the caller when the relay did not: with its refusal, or without one when it was not reached. */
  refused(answer?: Response): void | Promise<void>
  used(bytes: number): Record<string, number>
}

/**
 * Asks the relay and sends its answer on as it comes, no faster than the caller takes it. False when the relay did not take
 * the request, so nothing was used. A caller that left, or a wait that ran out, after it was sent is not that: the relay
 * was at work on it.
 */
async function relayed(req: FastifyRequest, reply: FastifyReply, { what, waits, type, ask, passing, failed, heard, refused, used }: Relayed): Promise<boolean> {
  const wait = openWait(reply.raw, waits)
  const began = performance.now()
  const since = () => Math.round(performance.now() - began)
  let firstMs: number | undefined
  let bytes = 0
  const over = (outcome: string, status?: number): void => {
    wait.close()
    metrics.chief(what, outcome, firstMs, used(bytes))
    if (outcome !== 'ok' && outcome !== 'gone') {
      logger.error('chief: the relay did not answer', undefined, { user: req.user!.sub, what, outcome, ...(status ? { status } : {}), ms: since() })
    }
  }

  if (wait.signal.aborted) { over('gone'); return false }
  let pieces: AsyncIterator<Uint8Array>
  let piece: IteratorResult<Uint8Array>
  try {
    const answer = await ask(wait.signal)
    if (!answer.ok || !answer.body || !answer.headers.get('content-type')?.startsWith(type)) {
      const { status } = answer
      if (answer.ok) await drop(answer, undefined)
      await refused(answer.ok ? undefined : answer)
      over('refused', status)
      // A 200 of another kind may have cost as much as any answer: what was taken for it stands.
      return answer.ok
    }
    // The first of it before any status: an answer that breaks off with nothing said is still refused as one.
    pieces = answer.body[Symbol.asyncIterator]()
    piece = await pieces.next()
    if (piece.done) throw new Error('an answer with nothing in it')
  } catch {
    const ended = wait.ended()
    over(ended ?? 'unreachable')
    if (ended !== 'gone') await refused()
    return ended !== undefined
  }

  firstMs = since()
  // Begun with the first of the answer that goes on: until then what failed is still refused as such.
  let out: PassThrough | undefined
  const goOn = async (some: Uint8Array): Promise<void> => {
    if (!some.length) return
    heard?.(some)
    // `no-transform` and nginx's own header: an event is of use when it is made, not when a buffer is full.
    if (!out) reply.code(200).header('content-type', type).header('cache-control', 'no-store, no-transform').header('x-accel-buffering', 'no').send(out = new PassThrough())
    if (!out.write(some)) await once(out, 'drain', { signal: wait.signal })
  }
  let outcome = 'failed'
  try {
    for (; !piece.done; piece = await pieces.next()) {
      wait.heard()
      bytes += piece.value.length
      await goOn(passing ? passing.read(piece.value) : piece.value)
      // Not one piece more is waited for.
      if (passing?.failed) break
    }
    if (passing && !passing.failed) await goOn(passing.end())
    if (out && (!passing || passing.whole)) outcome = 'ok'
    else if (!passing?.failed) outcome = 'cut'
  } catch {
    outcome = passing?.whole ? 'ok' : wait.ended() ?? 'cut'
  }
  over(outcome)
  // It may still be at work on what nobody reads.
  if (outcome === 'failed') void pieces.return?.()?.catch(() => { /* it was gone already */ })
  if (outcome === 'ok') out!.end()
  else if (!out) { if (outcome !== 'gone') await refused() }
  else if (outcome === 'failed' && failed) out.end(failed)
  // Broken off, as it was: an end would say that this is all of it. Claude Code then asks for the answer again; the
  // format's own error event makes it give up the stream instead (measured on 2.1.358).
  else out.destroy()
  return true
}
