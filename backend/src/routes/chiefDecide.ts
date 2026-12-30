/**
 * A person's own decision model, behind their Harness sign-in (devices/harness-pro/docs/decision-model.md, "Their model").
 *
 *   GET  /api/chief/decide/state      a sign-in → where their model stands
 *   PUT  /api/chief/decide/calls      a sign-in, what they decided → it learns from that
 *   POST /api/chief/decide/pick       a sign-in, a question → how likely each option is to be their answer
 *   DELETE /api/chief/decide/forget   a sign-in → nothing is known of them any more
 *
 *   POST /api/chief/decide/work       a GPU server, for what is asked of it next
 *   POST /api/chief/decide/work/:id   a GPU server, with an answer
 *
 * The account that signed in is the one whose model it is: a request names nobody. Which server that is on, the way there and back, and what is not kept on
 * it, are in lib/decideServer.ts. A log line is a failure's, with the account, the server, a status and a time.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { answered, answerSchema, askDecide, forgetDecide, nextWork, personOf, roomiest, serverOf, settle, signedBy, type Answer } from '../lib/decideServer.js'
import { GZIP_JSON_TYPE } from '../lib/gzipJson.js'
import { metrics } from '../lib/metrics.js'
import { createRateLimiter } from '../lib/rateLimit.js'
import { takeSlot } from '../lib/voiceSlots.js'
import { whenOver } from '../lib/whenOver.js'
import { validateBody } from '../middlewares/validation.js'
import { logger } from '../utils/logger.js'
import { sendError, sendSuccess } from '../utils/response.js'

const HOUR_MS = 60 * 60_000
type Asked = 'state' | 'calls' | 'pick' | 'forget'
const NOTHING: Answer = { status: 200, said: { ready: false, learning: false } }
/**
 * How each is asked, how long it is waited for, how often one account may, how many of one account ([mine]) and of all ([all]) on this pod, or on every pod
 * together ([everywhere]), may be on their way at once, and what it hears that no server knows: only its calls find it one. Chief gives up a pick after 5 s
 * and asks for one after the other, and one card answers everybody's. One person's 2,592 calls are 0.8 MB packed, and all of them count, so 8 MB is seven
 * years of the most that anybody we know decides: it is there against a Chief that is broken. A question has all its options in a few thousand letters. What
 * is on its way is held here, and goes over Redis, so two people's calls at once are enough, over all pods, as each hears what came to any: 8 MB are 11 in a
 * message, across in 0.2 s (2026-12-30), and Redis cuts off a pod that has 32 MB still to read, with all else that is on that connection. Whoever comes then
 * hears 429 and sends them again within minutes (cli/src/chief/decide/trainer.ts).
 */
const ASKS: Record<Asked, { method: 'GET' | 'PUT' | 'POST' | 'DELETE'; most: number; waitMs: number; perHour: number; mine: number; all: number; everywhere?: true; unknown?: Answer }> = {
  state: { method: 'GET', most: 0, waitMs: 10_000, perHour: 600, mine: 4, all: 1_000, unknown: NOTHING },
  calls: { method: 'PUT', most: 8 * 1024 * 1024, waitMs: 30_000, perHour: 12, mine: 1, all: 2, everywhere: true },
  pick: { method: 'POST', most: 256 * 1024, waitMs: 8_000, perHour: 300, mine: 2, all: 100, unknown: { status: 409, said: { error: 'no model is used for them' } } },
  forget: { method: 'DELETE', most: 0, waitMs: 10_000, perHour: 12, mine: 1, all: 100, unknown: NOTHING },
}
/** Whoever is slower with a body gives its place to the next: 8 MB in it are 2.2 Mbit/s, and the most that anybody sends now 0.2. Chief waits a minute for the whole of it. */
const BODY_MS = 30_000
const ANSWER_MAX_BYTES = 64 * 1024
const workBody = z.object({ room: z.number().int().min(0).max(1_000_000) })

/** Aborted when the answer is over, or its caller gone. */
function whileThere(reply: FastifyReply): AbortSignal {
  const left = new AbortController()
  whenOver(reply.raw, () => left.abort())
  return left.signal
}

/** How many are on their way now, by [key]. */
const onTheWay = new Map<string, number>()
const enters = (key: string, most: number): boolean => {
  const now = onTheWay.get(key) ?? 0
  if (now < most) onTheWay.set(key, now + 1)
  return now < most
}
const leaves = (key: string): void => {
  const now = onTheWay.get(key)! - 1
  if (now) onTheWay.set(key, now)
  else onTheWay.delete(key)
}

export async function chiefDecideRoutes(app: FastifyInstance, { bodyMs = BODY_MS }: { bodyMs?: number } = {}): Promise<void> {
  // As it came: this server passes it on and does not look into it.
  app.addContentTypeParser(GZIP_JSON_TYPE, { parseAs: 'buffer' }, (_req, body, done) => { done(null, body) })

  for (const [what, { method, most, waitMs, perHour, mine, all, everywhere, unknown }] of Object.entries(ASKS) as Array<[Asked, typeof ASKS[Asked]]>) {
    const asksAnHour = createRateLimiter(`chief-decide-${what}`, HOUR_MS, perHour)
    app.route({
      method, url: `/api/chief/decide/${what}`, ...(most && { bodyLimit: most }),
      /** Before its body is read: what is too much costs no more than its first line. */
      async onRequest(req, reply) {
        const userId = req.user!.sub, theirs = `${what} ${userId}`
        if (!await asksAnHour.allows(userId) || !enters(theirs, mine)) return sendError(reply, 'Too many requests. Try again later.', 'RATE_LIMITED', 429)
        const release = everywhere ? await takeSlot(`chief-decide-${what}`, all) : enters(what, all) ? () => leaves(what) : null
        const over = (): void => { leaves(theirs); release?.() }, left = whileThere(reply)
        if (left.aborted) over()
        else left.addEventListener('abort', over, { once: true })
        if (!release) {
          logger.error('chief decide: too many at once', undefined, { what })
          return sendError(reply, 'Too many people at once. Try again later.', 'RATE_LIMITED', 429)
        }
        if (!most) return
        const late = setTimeout(() => { req.raw.destroy() }, bodyMs), isHere = (): void => clearTimeout(late)
        req.raw.once('end', isHere)
        left.addEventListener('abort', isHere, { once: true })
      },
      async handler(req, reply) {
        const userId = req.user!.sub, began = performance.now(), body = req.body as unknown
        if (most && !Buffer.isBuffer(body)) return sendError(reply, 'This takes a packed body', 'PACKED_BODY_REQUIRED', 400)
        const theirs = what === 'forget' ? undefined : await serverOf(userId), server = theirs ?? (unknown ? undefined : await roomiest())
        const answer = what === 'forget' && !await forgetDecide(userId) ? 'none'
          : server ? await askDecide(server, { person: personOf(userId), what, ...(most && { body: (body as Buffer).toString('base64') }) }, waitMs, whileThere(reply)) : unknown ?? 'none'
        const ms = Math.round(performance.now() - began), outcome = typeof answer === 'string' ? answer : !server && what !== 'forget' ? 'unknown' : answer.status < 300 ? 'ok' : 'refused'
        if (!theirs && server && outcome === 'ok') await settle(userId, server)
        metrics.decide(what, outcome, ms)
        if (typeof answer === 'string') {
          if (answer === 'gone') return reply
          // Which of them did not forget somebody is logged where they were asked.
          if (what !== 'forget') logger.error(server ? 'chief decide: a server did not answer' : 'chief decide: no server is there that has room for one more person', undefined, { user: userId, server, what, outcome, ms })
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
  }, async (req, reply) => sendSuccess(reply, { taken: await answered(from.get(req)!, req.params.id, req.body) }))
}
