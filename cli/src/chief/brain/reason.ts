/**
 * One call to the model with room to think, and no session: a look at an agent (look.ts), and what came of an order
 * (report.ts). At most [AT_ONCE] at a time, and those of an agent that asks before the others.
 *
 * The person comes before all of them. With looks on the same model the first word of an answer took 4.7 s, and 0.5 s
 * without (their first try, 2026-12-29). So while Talk holds them no look begins, and one that had is stopped and begins again.
 */
import { errorKind } from '../../lib/log.js'
import { setTimeout as sleep } from 'node:timers/promises'
import { redact } from '../listen/redact.js'
import type { ModelAccess } from '../types.js'
import { kindSaid, limitOf, refusedAs, usedUntil } from '../usedUp.js'
import type { Heard } from '../shared/ownModel.js'
import { type Away, BACK_MS, BESIDE_MS } from './away.js'

/** Where the model is, and the key that is good now. [refused]: one that no longer is. [isTheirs]: a model the person chose ("Your own model",
 *  model.ts), which gives no odds and is told no key of an agent's. */
/** [isTheirs]: the person's own model (part 9). [heard]: told how each call to it went; what watches ours (whenAsked) is not.
 *  [instead]: who answers a question of one word where that one is slow or away (away.ts), with the same key. */
export type LookAccess = Pick<ModelAccess, 'baseUrl' | 'model' | 'key'> & { isTheirs?: true; heard?: (how: Heard) => void; instead?: { baseUrl: string; model: string; away: Away; /** That one refuses whatever it is asked: it is not asked for a minute, and the first has all the time there is. */ rests?: Away } }

/** Calls at once, over all that make one. */
export const AT_ONCE = 24

/** A server of this format refuses a call that may think less (400). Three kinds of call asked for 1,000, and got no answer all
 *  morning (2026-12-29). */
const LEAST_THINKING = 1_024

/** Why a call gave no answer, in fixed words that are safe to log. */
export class LookFailed extends Error {
  constructor(readonly kind: 'cancelled' | 'timeout' | 'refused' | 'used up' | 'model' | 'unreachable' | 'unreadable', /** [used up]: when that is over, where the server says so. */ readonly until?: number, /** Of a refusal, for a log (`refusedAs`). */ readonly as?: string, /** That server refuses whatever it is asked. */ readonly isDown?: true) { super(`no answer from a look: ${kind}`) }
}

export interface Reasoned {
  system: string
  text: string
  access: LookAccess
  /** Tokens it may think, of [maxTokens] in all: [LEAST_THINKING] when it is less, and as many more in all. 0: none, for a
   *  sentence that needs none. */
  thinking: number
  maxTokens: number
  /** From when its turn comes. */
  timeoutMs: number
  signal?: AbortSignal
  /** Before those that wait and are not. */
  first?: boolean
  /** After all the others: nobody waits for it. */
  last?: boolean
  /** The person waits for it: it begins at once, whoever is in the line. */
  theirs?: boolean
  /** Told all it has thought and written so far, for someone who watches: the answer is asked for in pieces then. */
  onWords?: (soFar: string) => void
}

/** What it wrote, and what it thought before that, whole. */
export interface Reasoning { text: string; thought?: string; ms: number; tokens?: number }

interface Call extends Reasoned {
  resolve(found: Reasoning): void
  reject(error: Error): void
  /** Stops it while it runs. */
  stop?: AbortController
  /** It was stopped to give way, and begins again. */
  isBack?: boolean
}

/** One call to the model, with room to think. */
export type Reason = (options: { system: string; text: string; signal: AbortSignal; onWords?: (soFar: string) => void }) => Promise<Reasoning>
const waiting: Call[] = []
const running = new Set<Call>()
/** Whoever holds the looks back, and of those the ones that hold back all of them. */
let holds = 0, whole = 0
let whenFree: Array<() => void> = []

/** Told of each call whether the model took our key, and [until] when its day is used up, where it is (reach.ts). */
const asked = new Set<(took: boolean, until?: number) => void>()
export function whenAsked(told: (took: boolean, until?: number) => void): () => void {
  asked.add(told)
  return () => { asked.delete(told) }
}

/** Told of each refusal for now what it was, in words for a log. */
const limited = new Set<(said: string) => void>()
export function whenLimited(told: (said: string) => void): () => void {
  limited.add(told)
  return () => { limited.delete(told) }
}
/** One that names a longer wait than this is not asked again: whoever waits is gone by then. */
const WORTH_MS = 30_000
/** When nobody of those who speak with them could answer, for a limit, and none has answered since. */
let limitedAt = -Infinity
export const sawLimit = (is: boolean): void => { limitedAt = is ? Date.now() : -Infinity }

/** Nobody was reached: no name, no way there, nobody who listens. One that is slow, or breaks off what it says, is there. */
const isUnreached = (error: unknown): boolean => /(?:^| )(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EHOSTDOWN|ECONNREFUSED|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT)$/u.test(errorKind(error))
/** When a call last came to nobody, and none has come through since. */
let cutAt = -Infinity
/** What became of a call to our server: [error], or it was answered, whatever the answer. */
export const sawLine = (error?: unknown): void => { if (error === undefined) cutAt = -Infinity; else if (isUnreached(error)) cutAt = Date.now() }
/** As long as a turn asks: what came to nobody before that says nothing of now. */
const CUT_MS = 30_000
/** Whether our server could not be reached a moment ago, and has not been since. */
export const isCutOff = (): boolean => Date.now() - cutAt < CUT_MS
/** Whether all who speak with them refused a moment ago, as too much was asked of them (door.ts). */
export const isLimited = (): boolean => Date.now() - limitedAt < CUT_MS

/** One call. Rejects with LookFailed. */
const PROBE_MS = 10_000
/** What a plain word tells of the model: it took our key, refused it, or has given all of its day, until when. 'none': nobody knows, it was not reached. */
export type Taken = 'took' | 'refused' | 'none' | { until: number }
/** What a turn of the talk may come to. The server refuses only what is more than is left of the day: a plain word was answered while each question was refused, so where
 *  that is asked it is by a word that has room for so much. */
const TURN_TOKENS = 32_000
export const takesKey = (access: Reasoned['access'], hasRoom = false): Promise<Taken> =>
  reason({ system: 'Answer in one word.', text: 'Are you there?', access, thinking: 0, maxTokens: hasRoom ? TURN_TOKENS : 8, timeoutMs: PROBE_MS, theirs: true })
    .then(() => 'took' as const, (error: unknown) => !(error instanceof LookFailed) ? 'none' as const : error.until !== undefined ? { until: error.until } : error.kind === 'refused' ? 'refused' as const : 'none' as const)

export function reason(asked: Reasoned): Promise<Reasoning> {
  return new Promise((resolve, reject) => {
    if (asked.signal?.aborted) return reject(new LookFailed('cancelled'))
    const cancel = (): void => {
      const at = waiting.indexOf(call)
      if (at < 0) return
      waiting.splice(at, 1)
      reject(new LookFailed('cancelled'))
    }
    // Some signals live as long as Chief: what is left on one keeps all that the call was told.
    const over = (): void => asked.signal?.removeEventListener('abort', cancel)
    const call: Call = { ...asked, resolve: (found) => { over(); resolve(found) }, reject: (error) => { over(); reject(error) } }
    asked.signal?.addEventListener('abort', cancel, { once: true })
    line(call)
    begin()
  })
}

/** Not now: a talk is on, and it is on the same model, or nobody waits for this one. */
const isHeld = (call: Call): boolean => !call.theirs && (whole > 0 || (holds > 0 && call.last === true))
/**
 * The person speaks, or waits for an answer: no look begins until what this returns is called, and those that run are stopped
 * and go back to the front of the line. Counted: two holds need two releases. [isApart]: their talk is on another model than the
 * looks, so only what nobody waits for is held, and Think's session. A question asked while they talked was looked at once the
 * talk was over, up to 412 s later, and one answered at the keyboard was read out to them (2026-12-31).
 */
export function holdLooks(isApart = false): () => void {
  if (!isApart) whole++
  if (++holds === 1) for (const stop of [...heldUp]) stop()
  for (const call of running) if (isHeld(call)) { call.isBack = true; call.stop!.abort() }
  begin()
  let held = true
  return () => {
    if (!held) return
    held = false
    if (!isApart) whole--
    if (--holds === 0) for (const go of whenFree.splice(0)) go()
    begin()
  }
}
const heldUp = new Set<() => void>()
/** [stop] is called each time the person comes first, until what this returns is called. For Think's session, which is not in
 *  the line: it stops the turn it is in. */
export function whenHeld(stop: () => void): () => void {
  heldUp.add(stop)
  return () => { heldUp.delete(stop) }
}
/** Resolves once nobody holds the looks; undefined when nobody does. For Think's session, which is not in the line. */
export const untilFree = (): Promise<void> | undefined => (holds === 0 ? undefined : new Promise((go) => { whenFree.push(go) }))

const place = (call: Call): number => (call.isBack ? -1 : 0) + (call.first ? 0 : call.last ? 4 : 2)
/** By its place, and of one place in the order they came. One that gave way comes before those of its own. */
function line(call: Call): void {
  const at = waiting.findIndex((one) => place(one) > place(call))
  waiting.splice(at < 0 ? waiting.length : at, 0, call)
}

function begin(): void {
  for (;;) {
    // Theirs runs beside the looks, and takes no place of one.
    const looks = [...running].filter((call) => !call.theirs).length
    const at = waiting.findIndex((call) => call.theirs || (!isHeld(call) && looks < AT_ONCE))
    if (at < 0) return
    void run(waiting.splice(at, 1)[0])
  }
}

async function run(call: Call): Promise<void> {
  running.add(call)
  call.isBack = false
  const stop = call.stop = new AbortController()
  try {
    call.resolve(await once(call, AbortSignal.any([stop.signal, AbortSignal.timeout(call.timeoutMs), ...(call.signal ? [call.signal] : [])])))
  } catch (error) {
    if (call.isBack && !call.signal?.aborted) line(call)
    else call.reject(error as Error)
  } finally {
    running.delete(call)
    begin()
  }
}

/** What [asked] tells, for as long as [signal] waits. */
const whileAsked = <T>(asked: Promise<T>, signal: AbortSignal): Promise<T> => new Promise((done, failed) => {
  const over = (): void => failed(signal.reason)
  if (signal.aborted) return over()
  signal.addEventListener('abort', over, { once: true })
  void asked.then(done, failed).finally(() => signal.removeEventListener('abort', over))
})
/** One request, with the key that is good now. Rejects with LookFailed where the model gives no answer; else with what fetch does. */
async function send(access: LookAccess, path: string, body: object, signal: AbortSignal): Promise<Response> {
  if (!access.isTheirs) {
    try {
      const response = await sent(access, path, body, signal)
      sawLine()
      return response
    } catch (error) {
      if (error instanceof LookFailed) sawLine()
      else if (!signal.aborted) sawLine(error)
      throw error
    }
  }
  try {
    const response = await sent(access, path, body, signal)
    access.heard?.('took')
    return response
  } catch (error) {
    // Stopped by whoever asked, or no key here yet: nothing of how the model does.
    const how = error instanceof LookFailed ? (error.kind === 'refused' ? 'key' : 'down')
      : signal.aborted ? (signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError' ? 'down' : undefined)
        : error instanceof TypeError ? 'down' : undefined
    if (how) access.heard?.(how)
    throw error
  }
}
async function sent(access: LookAccess, path: string, body: object, signal: AbortSignal): Promise<Response> {
  // A model of theirs is read by its status alone: what its server means by its words nobody here knows.
  const read = async (its: Response): ReturnType<typeof limitOf> => {
    if (!access.isTheirs) return await limitOf(its)
    const until = usedUntil(its.status, its.headers.get('retry-after'))
    return { response: its, ...(its.status === 429 && { limit: { ...(until !== undefined && { until }) } }) }
  }
  const ask = async (key: string) => read(await fetch(`${access.baseUrl}${path}`, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key, authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: access.model, ...masked(body) }),
  }))
  // A key may have to be fetched first, which waits for ten seconds by itself.
  let key = await whileAsked(access.key(), signal)
  let { response, limit, isDown } = await ask(key)
  if (response.status === 401) {
    await response.body?.cancel()
    ;({ response, limit, isDown } = await ask(key = await whileAsked(access.key(key), signal)))
  }
  // Busy for a moment: asked again until its time is up. A day that is used up stays so: it was asked every ten seconds, and they waited all that time (2026-12-31).
  const isBusy = (): boolean => response.status === 529 || (limit !== undefined && limit.until === undefined && limit.kind !== 'credit' && (limit.waitMs ?? 0) <= WORTH_MS)
  if (limit && !access.isTheirs) for (const told of limited) told(kindSaid(limit))
  while (isBusy() && response.headers.get('x-should-retry') !== 'false') {
    await response.body?.cancel()
    await sleep(Math.min(Math.max(Number(response.headers.get('retry-after')) || 1, 1), 10) * 1000, undefined, { signal })
    ;({ response, limit, isDown } = await ask(key))
  }
  // With no credit left nothing is answered, as where the key itself is refused: nobody knows until when.
  const isRefused = response.status === 401 || response.status === 403 || (limit?.kind === 'credit' && limit.until === undefined), until = limit?.until
  if (!response.ok) {
    await response.body?.cancel()
    if (!access.isTheirs && (isRefused || until !== undefined)) for (const told of asked) told(false, until)
    throw new LookFailed(isRefused ? 'refused' : response.status === 429 ? 'used up' : 'model', until, refusedAs(response.status, { limit, isDown }), isDown)
  }
  if (!access.isTheirs) for (const told of asked) told(true)
  return response
}
/** What leaves this computer, with no key in it: what the model is told, and how it is told to answer. Whoever asks need not think of it. */
function masked(body: object): object {
  const { system, messages } = body as { system?: unknown; messages?: Array<{ role: string; content: unknown }> }
  return {
    ...body,
    ...(typeof system === 'string' && { system: redact(system) }),
    ...(messages && { messages: messages.map((one) => typeof one.content === 'string' ? { ...one, content: redact(one.content) } : one) }),
  }
}

/** Its time was up, and nobody stopped it. */
const isTimeUp = ({ reason: why }: AbortSignal): boolean => why instanceof DOMException && why.name === 'TimeoutError'
/** What became of a request that broke off. */
const failed = (error: unknown, signal: AbortSignal): LookFailed => error instanceof LookFailed ? error
  : new LookFailed(!signal.aborted ? 'unreachable' : signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError' ? 'timeout' : 'cancelled')

/** How likely each of [words] is, of these alone, where the model is asked for one of them: 0 to 1, in their order. For what the person
 *  waits for: it takes no place in the line. Ours and DeepSeek's are told in words of their own to think nothing, and each lets the other's be; at a
 *  temperature of 0 DeepSeek's tells no chances, only its word. Behind the sign-in the server takes the messages alone, and says the rest itself, as it is said
 *  here (backend/src/lib/chiefRelay.ts `ONE_WORD`). [isToSend]: something goes to an agent by this word, or goes without a second yes, so the second's (`instead`) counts only where it is [SURE]. Rejects with LookFailed. */
export async function chancesOf({ system, text, access, words, timeoutMs, signal, isToSend, bySecond }: Pick<Reasoned, 'system' | 'text' | 'access' | 'timeoutMs'> & { words: readonly string[]; signal: AbortSignal; isToSend?: true; /** The second's answer it was (`instead`). */ bySecond?: () => void }): Promise<number[]> {
  const until = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  if (access.isTheirs) return await wordOf({ system, text, access, words }, until)
  const ask = async (at: LookAccess, over: AbortSignal): Promise<{ at: LookAccess; each: number[] }> => {
    const response = await send(at, '/v1/chat/completions', {
      max_tokens: 1, temperature: 1, logprobs: true, top_logprobs: 12, chat_template_kwargs: { enable_thinking: false }, thinking: { type: 'disabled' }, messages: [{ role: 'system', content: system }, { role: 'user', content: text }],
    }, over)
    const { choices } = await response.json() as { choices?: Array<{ logprobs?: { content?: Array<{ top_logprobs?: Array<{ token: string; logprob: number }> }> } }> }
    // A word may be written in pieces: its first is enough.
    const first = choices?.[0]?.logprobs?.content?.[0]?.top_logprobs ?? []
    const each = words.map((word) => first.filter(({ token }) => { const piece = token.trim().toLowerCase(); return piece === word || (piece.length > 1 && word.startsWith(piece)) }).reduce((sum, { logprob }) => sum + Math.exp(logprob), 0)), all = each.reduce((a, b) => a + b, 0)
    if (!all || (isToSend && at !== access && Math.max(...each) / all < SURE)) throw new LookFailed('unreadable')
    return { at, each: each.map((one) => one / all) }
  }
  try {
    const { at, each } = await (access.instead ? eitherOf(ask, access, access.instead, until, Math.min(BESIDE_MS, timeoutMs / 2)) : ask(access, until))
    if (at !== access) bySecond?.()
    return each
  } catch (error) { throw failed(error, until) }
}
/** Ours judges worse than the first. Of 212 made-up messages that nobody wanted it held 63 to be right, and 2 when it was this sure, with 109 of 116 right ones still; of its 19 wrong
 *  readings of an answer 1 is left (2026-12-31). */
const SURE = 0.95
/** Why there is no answer, in one word for a log. */
const whyOf = (error: unknown): string => error instanceof LookFailed ? error.as ?? error.kind : errorKind(error)
/** The first answer to come: of [access], or of the one in its place, asked after [besideMs] or as soon as the first fails, and at once where that one is away. */
async function eitherOf<T>(ask: (at: LookAccess, over: AbortSignal) => Promise<T>, access: LookAccess, { away, rests, ...its }: NonNullable<LookAccess['instead']>, until: AbortSignal, besideMs: number): Promise<T> {
  const second = { ...access, ...its }, isUnread = (error: unknown): boolean => error instanceof LookFailed && error.kind === 'unreadable'
  // A key that has to be fetched is no silence of the server.
  await whileAsked(access.key(), until)
  const isAlone = rests?.is() === true, isAway = away.is() && !isAlone, nth = away.asked(), stop = new AbortController(), over = AbortSignal.any([until, stop.signal])
  // One that is away is asked to its own end, whoever answers: by its word it is back.
  const back = new AbortController(), own = isAway ? back.signal : over, answered = away.is() ? away.back : away.answered
  // But where nobody answers in its place it has all the time of the question.
  if (isAway) setTimeout(() => { if (rests?.is() && !over.aborted) over.addEventListener('abort', () => back.abort(), { once: true }); else back.abort() }, BACK_MS).unref()
  let timer: NodeJS.Timeout | undefined, isKnown = false, isThere = false
  const first = ask(access, own).then((found) => { isKnown = true; answered(); return found }, (error: unknown) => {
    // Stopped is neither, and what could not be read was an answer.
    if (!own.aborted) { isKnown = true; if (isUnread(error)) answered(); else away.failed(whyOf(error)) }
    // The other one was reached: what fails here is that server, and not the line.
    if (isThere) sawLine()
    throw error
  })
  const beside = new Promise<void>((go, not) => { timer = setTimeout(go, isAway ? 0 : besideMs); first.catch((error: unknown) => (isUnread(error) ? not(error) : go())) }).then(() => { over.throwIfAborted(); if (isAlone) throw new LookFailed('model'); return ask(second, over) })
    .then((found) => { isThere = true; return found }, (error: unknown) => { isThere = !isAlone && error instanceof LookFailed; if (error instanceof LookFailed && error.isDown) rests?.failed(error.as); throw error })
  try {
    return await Promise.any([isAway ? whileAsked(first, until) : first, beside])
  } catch (error) { throw (error as AggregateError).errors[isAway ? 1 : 0] } finally {
    clearTimeout(timer)
    // Ours came first, or both had their time and said nothing.
    if (!isAway && !isKnown && (!until.aborted || isTimeUp(until))) away.silent(nth)
    stop.abort()
  }
}
/**
 * A model of theirs gives no odds, and an address of theirs may not have `/v1/chat/completions` at all: the one word is asked as text, and
 * is that word or none (part 9). Each of [words] is then all of it, or nothing.
 */
async function wordOf({ system, text, access, words }: Pick<Reasoned, 'system' | 'text' | 'access'> & { words: readonly string[] }, until: AbortSignal): Promise<number[]> {
  try {
    const response = await send(access, '/v1/messages', {
      // No thinking first: with room for 8 tokens deepseek-flash wrote only a thinking block, all 205 times (2026-12-30).
      max_tokens: 8, temperature: 0, thinking: { type: 'disabled' }, system: `${system}\n\nAnswer with one word: ${words.join(' or ')}.`, messages: [{ role: 'user', content: text }],
    }, until)
    const said = ((await response.json() as Body).content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('').trim().toLowerCase()
    const word = /^[\p{L}\p{N}]+(?=[.!]?$)/u.exec(said)?.[0], at = words.indexOf(word ?? '')
    if (at < 0) throw new LookFailed('unreadable')
    return words.map((_, i) => (i === at ? 1 : 0))
  } catch (error) { throw failed(error, until) }
}

/** How sure it is that the one word is [of], and not [against]: the log of the odds. From a model of theirs, anything but [of] is [against]:
 *  the safe side, as nobody could say. */
export async function oddsOf({ of, against, ...asked }: Omit<Parameters<typeof chancesOf>[0], 'words'> & { of: string; against: string }): Promise<number> {
  if (asked.access.isTheirs) {
    return await chancesOf({ ...asked, words: [of, against] }).then(([yes]) => (yes ? ODDS_MAX : -ODDS_MAX), (error: unknown) => {
      if (error instanceof LookFailed && error.kind === 'unreadable') return -ODDS_MAX
      throw error
    })
  }
  const [yes, no] = await chancesOf({ ...asked, words: [of, against] })
  return Math.max(-ODDS_MAX, Math.min(ODDS_MAX, Math.log((yes || 1e-9) / (no || 1e-9))))
}
/** Nothing it is asked is surer than this. */
const ODDS_MAX = 6

async function once({ system, text, access, thinking, maxTokens, onWords }: Reasoned, signal: AbortSignal): Promise<Reasoning> {
  const since = Date.now(), room = thinking && Math.max(thinking, LEAST_THINKING)
  try {
    const response = await send(access, '/v1/messages', {
      max_tokens: maxTokens - thinking + room, temperature: room ? 0.7 : 0.3, thinking: room ? { type: 'enabled', budget_tokens: room } : { type: 'disabled' },
      system, messages: [{ role: 'user', content: text }], ...(onWords && { stream: true }),
    }, signal)
    const body: Body = onWords && response.body && /event-stream/.test(response.headers.get('content-type') ?? '') ? await inPieces(response.body, onWords) : await response.json() as Body
    const parts = body.content ?? []
    const thought = parts.filter((c) => c.type === 'thinking').map((c) => c.thinking ?? '').join('\n')
    const tokens = (body.usage?.input_tokens ?? 0) + (body.usage?.output_tokens ?? 0)
    return { text: parts.filter((c) => c.type === 'text').map((c) => c.text ?? '').join(''), ...(thought && { thought }), ms: Date.now() - since, ...(tokens && { tokens }) }
  } catch (error) { throw failed(error, signal) }
}

interface Body { content?: Array<{ type: string; text?: string; thinking?: string }>; usage?: { input_tokens?: number; output_tokens?: number } }

/** The same answer as it comes, piece by piece. Throws as a call does when it ends before its end. */
async function inPieces(stream: ReadableStream<Uint8Array>, onWords: (soFar: string) => void): Promise<Body> {
  const content: NonNullable<Body['content']> = [], usage: NonNullable<Body['usage']> = {}
  const utf8 = new TextDecoder()
  let rest = '', isOver = false
  for await (const bytes of stream) {
    rest += utf8.decode(bytes, { stream: true })
    const events = rest.split(/\r?\n/)
    rest = events.pop()!
    for (const line of events) {
      if (!line.startsWith('data:')) continue
      const said = JSON.parse(line.slice(5)) as { type?: string; index?: number; content_block?: { type: string; text?: string; thinking?: string }; delta?: { text?: string; thinking?: string }; message?: { usage?: Body['usage'] }; usage?: Body['usage'] }
      if (said.type === 'message_start') Object.assign(usage, said.message?.usage)
      else if (said.type === 'content_block_start' && said.content_block) content[said.index ?? content.length] = { ...said.content_block }
      else if (said.type === 'content_block_delta') {
        const block = content[said.index ?? content.length - 1]
        if (!block) continue
        if (said.delta?.thinking) block.thinking = (block.thinking ?? '') + said.delta.thinking
        if (said.delta?.text) block.text = (block.text ?? '') + said.delta.text
        onWords(content.map((one) => one?.thinking ?? one?.text ?? '').join('\n'))
      } else if (said.type === 'message_delta') Object.assign(usage, said.usage)
      else if (said.type === 'message_stop') isOver = true
      else if (said.type === 'error') throw new LookFailed('model')
    }
  }
  if (!isOver) throw new LookFailed('unreachable')
  return { content: content.filter(Boolean), usage }
}

/** What a model wrote as JSON, whatever stands around it. Undefined: nothing that can be read. */
export function jsonIn(written: string): Record<string, unknown> | undefined {
  try { return JSON.parse(written.slice(written.indexOf('{'), written.lastIndexOf('}') + 1)) as Record<string, unknown> } catch { return undefined }
}
/** Why a call gave nothing, in a word. */
export const failureOf = (error: unknown): string => (error instanceof Error && 'kind' in error ? String(error.kind) : errorKind(error))

/** One in ten is slower than this, and it is that one call that is slow: a second, asked beside it, is there first (2026-12-30). */
const AGAIN_MS = 700
/** The first answer to come: [ask] once, and once more where that one is slow or fails. Undefined: none in time. */
export async function twice<T>(ask: (timeoutMs: number, signal: AbortSignal) => Promise<T>, access: LookAccess, signal: AbortSignal, timeoutMs: number): Promise<T | undefined> {
  const isOver = new AbortController(), until = AbortSignal.any([signal, isOver.signal])
  const since = Date.now(), first = ask(timeoutMs, until)
  let later: NodeJS.Timeout | undefined
  // A model of theirs is paid for by them, call by call: that one is asked once.
  const again = access.isTheirs || timeoutMs <= AGAIN_MS ? [] : [new Promise<void>((done) => { later = setTimeout(done, AGAIN_MS); first.catch(() => done()) }).then(() => {
    until.throwIfAborted()
    return ask(timeoutMs - (Date.now() - since), until)
  })]
  try { return await Promise.any([first, ...again]) } catch { return undefined } finally { clearTimeout(later); isOver.abort() }
}
