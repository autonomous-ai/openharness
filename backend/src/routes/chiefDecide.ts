/**
 * A person's own decision model, behind their Harness sign-in (devices/harness-pro/docs/decision-model.md, "Their model").
 *
 *   GET  /api/chief/decide/state      a sign-in → where their model stands
 *   PUT  /api/chief/decide/calls      a sign-in, what they decided → it learns from that
 *   POST /api/chief/decide/pick       a sign-in, a question → how likely each option is to be their answer
 *
 *   POST /api/chief/decide/work       a GPU server, for what is asked of it next
 *   POST /api/chief/decide/work/:id   a GPU server, with an answer
 *
 * The account that signed in is the one whose model it is: a request names nobody. Which server that is on, the way there and back, and what is not kept on
 * it, are in lib/decideServer.ts. A log line is a failure's, with the account, the server, a status and a time.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { answered, answerSchema, askDecide, nextWork, personOf, roomiest, serverOf, settle, signedBy, type Answer } from '../lib/decideServer.js'
import { GZIP_JSON_TYPE } from '../lib/gzipJson.js'
import { metrics } from '../lib/metrics.js'
import { createRateLimiter } from '../lib/rateLimit.js'
import { validateBody } from '../middlewares/validation.js'
import { logger } from '../utils/logger.js'
import { sendError, sendSuccess } from '../utils/response.js'

const HOUR_MS = 60 * 60_000
type Asked = 'state' | 'calls' | 'pick'
/**
 * How each is asked, how long it is waited for, how often one account may, and what it hears that no server knows: only its calls find it one. Chief gives
 * up a pick after 5 s; one person's 2,439 calls are 0.9 MB packed, and they are sent once a night. A question has all its options in a few thousand letters.
 */
const ASKS: Record<Asked, { method: 'GET' | 'PUT' | 'POST'; most: number; waitMs: number; perHour: number; unknown?: Answer }> = {
  state: { method: 'GET', most: 0, waitMs: 10_000, perHour: 600, unknown: { status: 200, said: { ready: false, learning: false } } },
  calls: { method: 'PUT', most: 3 * 1024 * 1024, waitMs: 30_000, perHour: 12 },
  pick: { method: 'POST', most: 256 * 1024, waitMs: 8_000, perHour: 1_200, unknown: { status: 409, said: { error: 'no model is used for them' } } },
}
const ANSWER_MAX_BYTES = 64 * 1024
const workBody = z.object({ room: z.number().int().min(0).max(1_000_000) })

/** Aborted when the caller's connection is over. */
function whileThere(reply: FastifyReply): AbortSignal {
  const left = new AbortController()
  if (reply.raw.destroyed) left.abort()
  else reply.raw.once('close', () => left.abort())
  return left.signal
}

export async function chiefDecideRoutes(app: FastifyInstance): Promise<void> {
  // As it came: this server passes it on and does not look into it.
  app.addContentTypeParser(GZIP_JSON_TYPE, { parseAs: 'buffer' }, (_req, body, done) => { done(null, body) })

  for (const [what, { method, most, waitMs, perHour, unknown }] of Object.entries(ASKS) as Array<[Asked, typeof ASKS[Asked]]>) {
    const asksAnHour = createRateLimiter(`chief-decide-${what}`, HOUR_MS, perHour)
    app.route({
      method, url: `/api/chief/decide/${what}`, ...(most && { bodyLimit: most }),
      async handler(req, reply) {
        const userId = req.user!.sub, began = performance.now(), body = req.body as unknown
        if (most && !Buffer.isBuffer(body)) return sendError(reply, 'This takes a packed body', 'PACKED_BODY_REQUIRED', 400)
        if (!await asksAnHour.allows(userId)) return sendError(reply, 'Too many requests. Try again later.', 'RATE_LIMITED', 429)
        const theirs = await serverOf(userId), server = theirs ?? (unknown ? undefined : await roomiest())
        const answer = server ? await askDecide(server, { person: personOf(userId), what, ...(most && { body: (body as Buffer).toString('base64') }) }, waitMs, whileThere(reply)) : unknown ?? 'none'
        const ms = Math.round(performance.now() - began), outcome = typeof answer === 'string' ? answer : !server ? 'unknown' : answer.status < 300 ? 'ok' : 'refused'
        if (!theirs && server && outcome === 'ok') await settle(userId, server)
        metrics.decide(what, outcome, ms)
        if (typeof answer === 'string') {
          if (answer === 'gone') return reply
          logger.error(server ? 'chief decide: a server did not answer' : 'chief decide: no server is there that has room for one more person', undefined, { user: userId, server, what, outcome, ms })
          return sendError(reply, 'The model server did not answer', 'DECIDE_UNAVAILABLE', 503)
        }
        if (outcome === 'refused') logger.warn('chief decide: a server refused', { user: userId, server, what, status: answer.status, ms })
        return reply.header('cache-control', 'no-store').code(answer.status).send(answer.said)
      },
    })
  }

  const from = new WeakMap<FastifyRequest, string>()
  const isServer = async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    try {
      const server = await signedBy(req.headers['x-harness-signed'], req.url)
      if (server) return void from.set(req, server)
    } catch (err) {
      logger.error('chief decide: a signature could not be checked', undefined, { error: err instanceof Error ? err.name : 'unknown' })
      return sendError(reply, 'Try again', 'UNAVAILABLE', 503)
    }
    return sendError(reply, 'Not a server of the list', 'NOT_SIGNED', 401)
  }

  app.post<{ Body: z.infer<typeof workBody> }>('/api/chief/decide/work', { onRequest: isServer, preHandler: [validateBody(workBody)] }, async (req, reply) => {
    const server = from.get(req)!, { room } = req.body
    metrics.decideRoom(server, room)
    const work = await nextWork(server, room, whileThere(reply))
    reply.header('cache-control', 'no-store')
    return sendSuccess(reply, { work })
  })

  app.post<{ Params: { id: string }; Body: Answer }>('/api/chief/decide/work/:id', {
    onRequest: isServer, bodyLimit: ANSWER_MAX_BYTES, preHandler: [validateBody(answerSchema)],
  }, async (req, reply) => sendSuccess(reply, { taken: await answered(req.params.id, req.body) > 0 }))
}
