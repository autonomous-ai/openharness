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
 * NOTHING IS LOST ON THE WAY. A request for work may end in the moment that work comes. So work is told again, under the same id, until it is
 * answered, and a server does what has one id once.
 *
 * WHO IT IS is proven by a signature over each request: the private half of its key is on that server alone. A person is an id there that says nothing of
 * them, made of their account's.
 *
 * WHAT IS NOT KEPT. What goes through is somebody's own words, packed by their Chief: it is not unpacked here, nor logged, measured or stored. Redis
 * passes it on and holds none of it.
 */
import { createHash, createPublicKey, randomUUID, verify, type KeyObject } from 'node:crypto'
import { z } from 'zod'
import { env } from '../config/env.js'
import { logger } from '../utils/logger.js'
import { publishDecideAnswer, publishDecideWork, pub, subscribeDecideAnswer, subscribeDecideWork } from './bus.js'
import { prisma } from './prisma.js'

/** One thing that is asked of a server. [body]: as it came, in base64. */
const workSchema = z.object({ id: z.uuid(), person: z.string(), what: z.enum(['state', 'calls', 'pick', 'forget']), body: z.string().optional() })
export type Work = z.infer<typeof workSchema>
/** What it says: the status and the JSON that the person's Chief is given. */
export const answerSchema = z.object({ status: z.number().int().min(200).max(599), said: z.record(z.string(), z.unknown()) })
export type Answer = z.infer<typeof answerSchema>
/** 'none': no such server asks for work now. 'late': it gave no answer in time. 'gone': whoever asked left. */
export type NoAnswer = 'none' | 'late' | 'gone'

/** So long a request for work waits for some: under what any proxy on the way allows a silence. */
export const WORK_WAIT_MS = 25_000
/** Work is told again after so long, then twice as long, and so on. */
const AGAIN_MS = 400
/** No request for work waited anywhere for so long: that server is not there. */
const NONE_MS = 3_000
/** Who is there asks at least every [WORK_WAIT_MS]. */
const THERE_MS = 2 * WORK_WAIT_MS
/** Not heard of for so long, a server is gone. */
const GONE_MS = 24 * 60 * 60_000
const FORGET_MS = 10_000

/** The account as the servers know it: always the same, and nobody can tell from it whose it is. */
export const personOf = (userId: string): string => createHash('sha256').update(`chief-decide ${userId}`).digest('hex').slice(0, 32)

let known: { text: string; keys: Map<string, KeyObject> } | undefined
/** The servers of the list, each with its key. */
function servers(): Map<string, KeyObject> {
  const text = env.CHIEF_DECIDE_SERVERS
  if (known?.text !== text) {
    known = { text, keys: new Map(text.split(',').filter(Boolean).map((one) => {
      const at = one.indexOf('=')
      return [one.slice(0, at), createPublicKey({ key: Buffer.from(one.slice(at + 1), 'base64'), format: 'der', type: 'spki' })]
    })) }
  }
  return known.keys
}

const heardKey = (server: string): string => `chief-decide:heard:${server}`
/** When each was last heard of, and for how many more people it has room: none of those that are gone. */
async function heardOf(): Promise<Map<string, { at: number; room: number }>> {
  const names = [...servers().keys()]
  if (!names.length) return new Map()
  const said = await pub.mget(names.map(heardKey))
  return new Map(names.flatMap((name, place) => {
    const [at = 0, room = 0] = (said[place] ?? '').split(' ').map(Number)
    return at ? [[name, { at, room }] as const] : []
  }))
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
/** The one with room for the most people, of those that are there now. */
export async function roomiest(now = Date.now()): Promise<string | undefined> {
  const there = [...await heardOf()].filter(([, { at, room }]) => room > 0 && now - at < THERE_MS)
  return there.sort(([, a], [, b]) => b.room - a.room)[0]?.[0]
}

/** What [server] answers to [asked]. */
export async function askDecide(server: string, asked: Omit<Work, 'id'>, waitMs: number, signal?: AbortSignal): Promise<Answer | NoAnswer> {
  const id = randomUUID()
  let over!: (how: Answer | NoAnswer) => void
  const answer = new Promise<Answer | NoAnswer>((resolve) => { over = resolve })
  let isTaken = false, again: NodeJS.Timeout | undefined
  const left = (): void => over('gone')
  const letGo = await subscribeDecideAnswer(id, (said) => { over(answerSchema.safeParse(said).data ?? 'late') })
  const late = setTimeout(() => over('late'), waitMs), none = setTimeout(() => { if (!isTaken) over('none') }, NONE_MS)
  signal?.addEventListener('abort', left, { once: true })
  const tell = async (afterMs: number): Promise<void> => {
    if (await publishDecideWork(server, { id, ...asked }) > 0) isTaken = true
    again = setTimeout(() => { void tell(2 * afterMs) }, afterMs)
  }
  try {
    if (signal?.aborted) return 'gone'
    void tell(AGAIN_MS)
    return await answer
  } finally {
    for (const timer of [late, none, again]) clearTimeout(timer)
    signal?.removeEventListener('abort', left)
    letGo()
  }
}

/** An account is gone, and so is what [server] learned of it. One that is not there now forgets by itself whom it does not hear of for sixty days. */
export async function forgetDecide(userId: string, server: string): Promise<void> {
  const answer = await askDecide(server, { person: personOf(userId), what: 'forget' }, FORGET_MS).catch((): NoAnswer => 'none')
  if (typeof answer === 'string' || answer.status !== 200) logger.error('chief decide: what was learned of a deleted account is there for up to sixty days', undefined, { server })
}

/** What is asked of [server] next, as soon as there is something, or nothing after [waitMs]. It has [room] for so many more people. */
export async function nextWork(server: string, room: number, signal: AbortSignal, waitMs = WORK_WAIT_MS): Promise<Work[]> {
  const some: Work[] = []
  let over!: () => void
  const came = new Promise<void>((resolve) => { over = resolve })
  const letGo = await subscribeDecideWork(server, (one) => {
    const work = workSchema.safeParse(one).data
    if (work) some.push(work)
    if (work) over()
  })
  const late = setTimeout(over, waitMs)
  signal.addEventListener('abort', over, { once: true })
  try {
    // Only now is it there for whoever asks.
    await pub.set(heardKey(server), `${Date.now()} ${room}`, 'PX', GONE_MS)
    if (signal.aborted) over()
    await came
    return some
  } finally {
    clearTimeout(late)
    signal.removeEventListener('abort', over)
    letGo()
  }
}

export const answered = (id: string, answer: Answer): Promise<number> => publishDecideAnswer(id, answer)

/** `x-harness-signed`: the server's name, when it signed, a word that is used once, and the signature over these and the path. */
const SIGNED = /^([a-z0-9-]{1,32})\.(\d{13})\.([\w-]{16,64})\.([A-Za-z0-9+/]{64,128}={0,2})$/
/** Its clock and ours may be so far apart, and no signature is good for longer. */
const GOOD_MS = 60_000

/** The server that signed [signed], over [path], now and for the first time. */
export async function signedBy(signed: unknown, path: string, now = Date.now()): Promise<string | undefined> {
  const [, server, at, once, signature] = (typeof signed === 'string' && SIGNED.exec(signed)) || [], key = server && servers().get(server)
  if (!key || !signature || Math.abs(now - Number(at)) > GOOD_MS) return undefined
  if (!verify('sha256', Buffer.from(`chief-decide ${server} ${at} ${once} ${path}`), key, Buffer.from(signature, 'base64'))) return undefined
  return await pub.set(`chief-decide:once:${once}`, '1', 'PX', 2 * GOOD_MS + 1_000, 'NX') === 'OK' ? server : undefined
}
