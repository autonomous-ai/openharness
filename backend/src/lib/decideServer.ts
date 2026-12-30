/**
 * The way to the GPU servers that learn how each person decides (devices/harness-pro/training/serve.py), for their Chief (routes/chiefDecide.ts).
 *
 * THERE CAN BE ANY NUMBER, each with a name and a key in CHIEF_DECIDE_SERVERS. A person's model is on one of them: on the one that had room for the most
 * people as their first calls came, kept with their account. Nothing else is: what it learned from is on the person's own computers. So where a server is
 * not heard of for a day, or taken out of the list, their Chief hears that nothing is known of them, sends all of it again, and another one learns it.
 *
 * NONE HAS AN ADDRESS. They stand behind no public one, so each asks this server for work, a request at a time that waits here for some, on whichever pod
 * it reaches. What a person's Chief asks is told to every pod over Redis, and the one where such a request waits answers it with that. The answer comes
 * back in a request of its own, over whichever pod, to the one that asked.
 *
 * NOTHING IS LOST ON THE WAY. Work is given to one of the requests that wait, and the others wait on for what comes next. Where none waits it is told
 * again soon; and since one may end in the moment that it is given work, that is told again as well, some seconds later, under the same id, until it is
 * answered. A server does what has one id once. Is whoever asked gone, or answered, nothing of it is told or held any more.
 *
 * WHO IT IS is proven by a signature over each request: the private half of its key is on that server alone. A person is an id there that says nothing of
 * them, made of their account's.
 *
 * WHAT IS NOT KEPT. What goes through is somebody's own words, packed by their Chief: it is not unpacked here, nor logged, measured or stored. Redis
 * passes it on and holds none of it.
 */
import { createHash, randomUUID, verify } from 'node:crypto'
import { z } from 'zod'
import { env } from '../config/env.js'
import { logger } from '../utils/logger.js'
import { publishDecideAnswer, publishDecideWork, pub, subscribeDecideAnswer, subscribeDecideWork } from './bus.js'
import { prisma } from './prisma.js'

/** One thing that is asked of a server. [body]: as it came, in base64. [nth]: how often it was told before. */
const workSchema = z.object({ id: z.uuid(), nth: z.number().int(), person: z.string(), what: z.enum(['state', 'calls', 'pick', 'forget']), body: z.string().optional() })
export type Work = z.infer<typeof workSchema>
/** What it says: the status and the JSON that the person's Chief is given. These, and no other: a 401 would have their computer renew its sign-in. */
export const answerSchema = z.object({ status: z.literal([200, 202, 400, 404, 409, 503, 507]), said: z.record(z.string(), z.unknown()) })
export type Answer = z.infer<typeof answerSchema>
/** 'none': no such server asks for work now. 'late': it gave no answer in time. 'gone': whoever asked left. */
export type NoAnswer = 'none' | 'late' | 'gone'

/** So long a request for work waits for some: under what any proxy on the way allows a silence. */
export const WORK_WAIT_MS = 25_000
/** Work that no request waited for is told again after so long, then twice as long, and so on; and what one took and has not answered after [LOST_MS]. */
const AGAIN_MS = 400, LOST_MS = 3_000
/** So long it is known which request took it. */
const TAKEN_MS = 60_000
/** No request for work waited anywhere for so long: that server is not there. */
const NONE_MS = 3_000
/** Who is there asks at least every [WORK_WAIT_MS]. */
const THERE_MS = 2 * WORK_WAIT_MS
/** Not heard of for so long, a server is gone. */
const GONE_MS = 24 * 60 * 60_000
const FORGET_MS = 10_000
/** After so long it has forgotten by itself whom it did not hear of (training/serve.py `GONE_AFTER`). */
const OWED_MS = 30 * 24 * 60 * 60_000, OWED_AT_ONCE = 100

/** The account as the servers know it: always the same, and nobody can tell from it whose it is. */
export const personOf = (userId: string): string => createHash('sha256').update(`chief-decide ${userId}`).digest('hex').slice(0, 32)

const heardKey = (server: string): string => `chief-decide:heard:${server}`
/** How the id of a forgetting begins that nobody waits for: who it is of comes next, as its answer may come to any pod. */
const OWED = 'owed.'
/** Whom it has still to forget. */
const owedKey = (server: string): string => `chief-decide:owed:${server}`
/** Those that were heard of and are not gone. */
async function heardOf(): Promise<Set<string>> {
  const names = [...env.CHIEF_DECIDE_SERVERS.keys()]
  if (!names.length) return new Set()
  const said = await pub.mget(names.map(heardKey))
  return new Set(names.filter((_, place) => said[place]))
}

/** The server that a person's model is on. Undefined where there is none, or that one is gone. */
export async function serverOf(userId: string): Promise<string | undefined> {
  const name = (await prisma.user.findUnique({ where: { id: userId }, select: { decideServer: true } }))?.decideServer
  return name && (await heardOf()).has(name) ? name : undefined
}
/** Their calls are taken there, so it is theirs from now on. */
export async function settle(userId: string, server: string): Promise<void> {
  await prisma.user.updateMany({ where: { id: userId }, data: { decideServer: server } })
}
/** Of the servers [KEYS] that were heard of since [ARGV 1] the one with the most room, by its place, and one place less there. */
const TAKE_ROOM_SCRIPT = `
local best, most, heard = 0, 0, ''
for place, key in ipairs(KEYS) do
  local at, room = string.match(redis.call('GET', key) or '', '^(%d+) (%d+)$')
  if at and tonumber(at) > tonumber(ARGV[1]) and tonumber(room) > most then best, most, heard = place, tonumber(room), at end
end
if best > 0 then redis.call('SET', KEYS[best], heard .. ' ' .. (most - 1), 'KEEPTTL') end
return best`
/** A place on the one with room for the most people, of those that are there now. It is taken in the same step: until that server next says how much room it has,
 *  whoever came in the same second went to the same one, and waited there for four others' nights while the next server had none (2026-12-30). */
export async function roomiest(now = Date.now()): Promise<string | undefined> {
  const names = [...env.CHIEF_DECIDE_SERVERS.keys()]
  return names.length ? names[await pub.eval(TAKE_ROOM_SCRIPT, names.length, ...names.map(heardKey), now - THERE_MS) as number - 1] : undefined
}

/** What [server] answers to [asked]. */
export async function askDecide(server: string, asked: Omit<Work, 'id' | 'nth'>, waitMs: number, signal?: AbortSignal): Promise<Answer | NoAnswer> {
  const id = randomUUID()
  let over!: (how: Answer | NoAnswer) => void
  const answer = new Promise<Answer | NoAnswer>((resolve) => { over = resolve })
  let isTaken = false, isOver = false, again: NodeJS.Timeout | undefined
  const left = (): void => over('gone')
  const letGo = await subscribeDecideAnswer(id, (said) => { over(answerSchema.safeParse(said).data ?? 'late') })
  const late = setTimeout(() => over('late'), waitMs), none = setTimeout(() => { if (!isTaken) over('none') }, NONE_MS)
  signal?.addEventListener('abort', left, { once: true })
  const tell = async (nth: number, afterMs: number): Promise<void> => {
    const isThere = await publishDecideWork(server, { ...asked, id, nth }) > 0
    // It may have ended while it was told: what is set from here on nobody would clear, and their words were told for ever.
    if (isOver) return
    isTaken ||= isThere
    again = setTimeout(() => { void tell(nth + 1, 2 * afterMs) }, isThere ? Math.max(afterMs, LOST_MS) : afterMs)
  }
  try {
    if (signal?.aborted) return 'gone'
    void tell(0, AGAIN_MS)
    return await answer
  } finally {
    isOver = true
    for (const timer of [late, none, again]) clearTimeout(timer)
    signal?.removeEventListener('abort', left)
    letGo()
  }
}

/** What was learned of them goes, from every server: they may have been on another one before. One that is away, or does not say that it is gone, is told as it
 *  next asks for work. False where that could not be kept either: then whoever asked asks again. */
export async function forgetDecide(userId: string): Promise<boolean> {
  const person = personOf(userId)
  try {
    const there = await heardOf()
    await Promise.all([...env.CHIEF_DECIDE_SERVERS.keys()].map(async (server) => {
      const answer = there.has(server) ? await askDecide(server, { person, what: 'forget' }, FORGET_MS) : 'none'
      if (typeof answer !== 'string' && answer.status === 200) return
      await pub.sadd(owedKey(server), person)
      await pub.pexpire(owedKey(server), OWED_MS)
    }))
    return true
  } catch (err) {
    logger.error('chief decide: somebody could not be forgotten', undefined, { error: err instanceof Error ? err.name : 'unknown' })
    return false
  }
}

/** What is asked of [server] next, as soon as there is something, or nothing after [waitMs]. It has [room] for so many more people. */
export async function nextWork(server: string, room: number, signal: AbortSignal, waitMs = WORK_WAIT_MS): Promise<Work[]> {
  if (signal.aborted) return []
  // Before it is there for anybody: who is to be forgotten may be new to it a moment later.
  const owed = await pub.srandmember(owedKey(server), OWED_AT_ONCE)
  // Each stays owed until the server says that it is done ([answered]): what it is given may not come to it. Then it is given it again, after a while.
  const given = await Promise.all(owed.map((person) => pub.set(`chief-decide:given:${server}:${person}`, '1', 'PX', TAKEN_MS, 'NX')))
  const forgets = owed.filter((_person, n) => given[n] === 'OK')
  if (forgets.length) return forgets.map((person) => ({ id: `${OWED}${person}.${randomUUID()}`, nth: 0, person, what: 'forget' }))
  const some: Work[] = []
  let over!: () => void
  const came = new Promise<void>((resolve) => { over = resolve })
  /** One of the requests that wait has it, on whichever pod: with all of them at it, what came next found none that waited. */
  const take = async (told: unknown): Promise<void> => {
    const work = workSchema.safeParse(told).data
    if (!work || await pub.set(`chief-decide:taken:${work.id}:${work.nth}`, '1', 'PX', TAKEN_MS, 'NX').catch(() => null) !== 'OK') return
    some.push(work)
    over()
  }
  const taking: Array<Promise<void>> = []
  const letGo = await subscribeDecideWork(server, (told) => { taking.push(take(told)) })
  const late = setTimeout(over, waitMs)
  signal.addEventListener('abort', over, { once: true })
  try {
    // Only now is it there for whoever asks.
    await pub.set(heardKey(server), `${Date.now()} ${room}`, 'PX', GONE_MS)
    if (signal.aborted) over()
    await came
  } finally {
    clearTimeout(late)
    signal.removeEventListener('abort', over)
    letGo()
  }
  // What it took in its last moment is its own, and no other has it.
  await Promise.all(taking)
  return some
}

/** [server] has done what has that [id]. Whether anybody waited for it. */
export async function answered(server: string, id: string, answer: Answer): Promise<boolean> {
  if (!id.startsWith(OWED)) return await publishDecideAnswer(id, answer) > 0
  return answer.status === 200 && await pub.srem(owedKey(server), id.slice(OWED.length).split('.')[0]!) > 0
}

/** `x-harness-signed`: the server's name, when it signed, a word that is used once, and the signature over these and the path. */
const SIGNED = /^([a-z0-9-]{1,32})\.(\d{13})\.([\w-]{16,64})\.([A-Za-z0-9+/]{64,128}={0,2})$/
/** Its clock and ours may be so far apart, and no signature is good for longer. */
const GOOD_MS = 60_000

/** The server that signed [signed], over [path], now and for the first time. */
export async function signedBy(signed: unknown, path: string, now = Date.now()): Promise<string | undefined> {
  const [, server, at, once, signature] = (typeof signed === 'string' && SIGNED.exec(signed)) || [], key = server && env.CHIEF_DECIDE_SERVERS.get(server)
  if (!key || !signature || Math.abs(now - Number(at)) > GOOD_MS) return undefined
  if (!verify('sha256', Buffer.from(`chief-decide ${server} ${at} ${once} ${path}`), key, Buffer.from(signature, 'base64'))) return undefined
  return await pub.set(`chief-decide:once:${once}`, '1', 'PX', 2 * GOOD_MS + 1_000, 'NX') === 'OK' ? server : undefined
}
