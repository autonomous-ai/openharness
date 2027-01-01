/**
 * Between Talk's Claude Code and the model: each request goes on as it came, but one that is to be answered from what it was given goes
 * with no tool to choose. With tools to choose from this model writes what it thinks first, in 29 of 45 answers, and its first whole
 * sentence is there after four to six seconds; with none it began with the answer in 45 of 45, whole after 0.9 s (2026-12-30). Claude Code
 * has no word for that.
 *
 * And no key goes through it: what was kept before the mask knew a key's form still has it, and this model may not be on our own servers
 * (model.ts).
 *
 * Where that one does not answer, or breaks off in its first sentence, ours does ([instead]) where that one is ours too, and the person hears nothing of it: a talk that hangs on
 * a service of others would be silent whenever that is.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { errorKind } from '../../lib/log.js'
import { redact } from '../listen/redact.js'
import type { Log, ModelAccess } from '../types.js'
import { openAway } from './away.js'
import { holdLooks, isCutOff, sawLimit, sawLine, type LookAccess } from './reason.js'
import type { Heard } from '../shared/ownModel.js'
import { kindSaid, type Limit, limitOf, refusedAs } from '../usedUp.js'
import { strays, wholeSoFar } from './speech.js'

/** [pass]: its own key, which only the Claude Code started for it is given, in its environment (session.ts). */
export interface Door { url: string; pass: string; close(): Promise<void> }
/** The header its key comes in: the model's own key has its place in the others, and goes on as it is. */
export const PASS = 'x-chief-way'
/** In place of a server's own words. */
const NO_ANSWER = '{"type":"error","error":{"type":"api_error","message":"no answer"}}'
const digest = (text: string): Buffer => createHash('sha256').update(text).digest()

/** A conversation of 150,000 tokens, and then some. */
const BODY_BYTES = 8 * 1024 * 1024
/** What belongs to one connection alone, and what fetch says itself. */
const OWN = new Set([PASS, 'host', 'connection', 'keep-alive', 'transfer-encoding', 'content-length', 'accept-encoding', 'content-encoding', 'expect', 'upgrade', 'te', 'trailer', 'proxy-connection'])
const passed = (all: Iterable<[string, string | string[] | undefined]>): Record<string, string> =>
  Object.fromEntries([...all].flatMap(([name, value]) => (value === undefined || OWN.has(name.toLowerCase()) ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]])))

/** What names a thing in the request, and has to stay as it is. */
const NAMES = new Set(['id', 'tool_use_id', 'user_id', 'signature', 'model', 'type', 'role'])
/** What a server still sends behind the last event of an answer is waited for so long. */
const DRAIN_MS = 5_000
/** What was masked once is the same the next time: a conversation is sent whole with every turn. */
const MASKED = 4_000

/** The first piece of an answer is there after one second or two, and each next one of its first sentence at once. */
const LATE_MS = 5_000
/** Ours counts from here on. Of 36 requests of a talk the first had its first word within 0.8 s for half, 1.2 for three in four, 1.7 for nine in ten (2026-12-31): it answers better, so
 *  who is only a little later still does. */
const TALK_BESIDE_MS = 1_300
/** Nobody has had a word for so long: the first is asked beside them, once more or though it is left alone, and ours anew behind as long again. It is one call that hangs, and seldom the server: of 2,882 calls to ours
 *  half had their first word after 0.9 s and nine in ten after 2.4, and single ones after 13 to 19, with good ones before and behind them (2027-01-01). */
const HUNG_MS = 2_000
/** Claude Code asks again after half a second and after one (measured with 2.1.358). */
const AGAIN_MS = 3_000

/**
 * An answer that has begun, whole. Their service takes a request at once and then holds it open, a comment now and then, until it has its turn: the
 * status alone says nothing, and the person sat before a silence of 25 s. And it may break off in the middle of a sentence. So it is read up to the end
 * of its first sentence, and thrown away without one: nothing of it is said before that, so nobody waits longer. One that begins with a question is said
 * only when all of it is there (talk/byModel.ts, `mayBegin`), and is read so far. A tool that it calls, or what it thinks aloud where it should not, is
 * given on as it comes. [goesOn]: told of each piece of an answer, and [writes] of each of its words.
 * [none]: given all of one that has no sentence.
 */
async function begun(answer: Response, goesOn: () => void, writes?: () => void, none?: (all: Response) => void): Promise<Response> {
  if (!answer.body || !answer.headers.get('content-type')?.startsWith('text/event-stream')) return answer
  const reader = answer.body.getReader(), decoder = new TextDecoder(), parts: Uint8Array[] = []
  const all = (): Response => new Response(new ReadableStream<Uint8Array>({
    start: (all) => { for (const part of parts) all.enqueue(part) },
    pull: async (all) => { const { done, value } = await reader.read(); if (done) all.close(); else all.enqueue(value) },
    cancel: (why) => reader.cancel(why),
  }), { status: answer.status, headers: answer.headers })
  for (let rest = '', said = '', hasWords = false, isThere = false; !isThere;) {
    const { done, value } = await reader.read()
    const events = done ? [] : (rest + decoder.decode(value, { stream: true })).split(/\r?\n\r?\n/)
    rest = events.pop() ?? ''
    if (value) parts.push(value)
    let isOver = done
    for (const event of events) {
      const name = /^event: ?(\S+)/m.exec(event)?.[1]
      if (name === 'error') isOver = true
      if (name === 'message_delta' || name === 'message_stop') { if (hasWords) isThere = true; else isOver = true }
      if (!name?.startsWith('content_block_')) continue
      hasWords = true
      goesOn()
      const { content_block: block, delta } = JSON.parse(/^data: ?([^\r\n]*)/m.exec(event)?.[1] ?? '{}') as { content_block?: { type?: string }; delta?: { text?: string } }
      if (delta?.text) { said += delta.text; writes?.() }
      const [first] = wholeSoFar(said)
      if (block?.type === 'tool_use' || (first && !first.endsWith('?')) || strays(said)) isThere = true
    }
    if (isOver && !isThere) { if (none) none(all()); else void reader.cancel(); throw new Error('it was over before its first sentence') }
  }
  return all()
}

/** An answer that has begun (`begun`), or why there is none. */
async function sentenceOf(answer: Response, goesOn: () => void, writes: () => void, none?: (all: Response) => void): Promise<Response> {
  if (answer.ok) return await begun(answer, goesOn, writes, none)
  if (none) none(answer)
  else void answer.body?.cancel()
  throw new Error(String(answer.status))
}

/** The same, over with its last event. The model's server holds the line open 0.2 to 0.3 s behind that, and Claude Code tells that an answer is over only once it is closed (measured with
 *  2.1.358, 2027-01-01): each answer came so much later. What is left of it is read to its end, as the next request goes by the same connection. [isOver]: told at that event. */
function endsItself(body: ReadableStream<Uint8Array>, isOver: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader(), decoder = new TextDecoder()
  let rest = ''
  const drain = async (): Promise<void> => { while (!(await reader.read()).done); }
  return new ReadableStream<Uint8Array>({
    pull: async (all) => {
      const { done, value } = await reader.read()
      if (done) return all.close()
      const events = (rest + decoder.decode(value, { stream: true })).split(/\r?\n\r?\n/)
      rest = events.pop() ?? ''
      all.enqueue(value)
      if (!events.some((event) => /^event: ?message_stop\s*$/m.test(event))) return
      isOver()
      const late = setTimeout(() => { void reader.cancel().catch(() => {}) }, DRAIN_MS).unref()
      drain().catch(() => {}).finally(() => clearTimeout(late))
      all.close()
    },
    cancel: (why) => reader.cancel(why),
  }, { highWaterMark: 0 })
}

/** Why a call is stopped whose time is up. */
const LATE = new DOMException('no word in time', 'AbortError')

/** One line for each call of a talk, also for the one whose answer nobody hears: which of the two it went to, when its answer began, how many tokens of the
 *  talk that server had kept and how many it read anew, and how it ended: of one that failed in which way, and of one that was stopped whether its time was up. Numbers alone, and no word of theirs. What it is not told stays unknown (`-`): the tokens count only
 *  once the model tells them at its end, so not for a call that is stopped before that. */
function watched(server: 'first' | 'second', signal: AbortSignal, log: Log): { of(answer: Response, as?: string): Response; failed(why: string): void } {
  const since = performance.now(), usage: Record<string, number> = {}
  let first: number | undefined, isCounted = false, isTold = false
  const count = (field: string, more?: string): number | string => (isCounted && usage[field] !== undefined ? usage[field] + (more ? usage[more] ?? 0 : 0) : '-')
  const over = (how: 'done' | 'stopped' | 'failed', why?: string): void => {
    if (isTold) return
    isTold = true
    log(`door: call server=${server} first=${first ?? '-'} kept=${count('cache_read_input_tokens')} anew=${count('input_tokens', 'cache_creation_input_tokens')} written=${count('output_tokens')} ms=${Math.round(performance.now() - since)} ${how}${why ? ` why=${why.replaceAll(' ', '-')}` : ''}`)
  }
  const stopped = (): void => over('stopped', signal.reason === LATE ? 'late' : undefined), failed = (why: string): void => { if (signal.aborted) stopped(); else over('failed', why) }
  // Nobody may be reading it by then.
  signal.addEventListener('abort', stopped, { once: true })
  const heard = (event: string): void => {
    const name = /^event: ?(\S+)/m.exec(event)?.[1]
    if (name?.startsWith('content_block_')) first ??= Math.round(performance.now() - since)
    if (name === 'message_stop') return over('done')
    if (name === 'error') return over('failed', 'error-in-it')
    if (name !== 'message_start' && name !== 'message_delta') return
    try {
      const its = JSON.parse(/^data: ?([^\r\n]*)/m.exec(event)?.[1] ?? '{}') as { usage?: object; message?: { usage?: object } }
      for (const [field, n] of Object.entries(its.message?.usage ?? its.usage ?? {})) if (typeof n === 'number') usage[field] = n
      isCounted ||= name === 'message_delta' && !!its.usage
    } catch { /* A line for the log stops no answer. */ }
  }
  return {
    failed,
    of(answer, as = String(answer.status)) {
      if (!answer.ok) failed(as)
      if (!answer.body || !answer.headers.get('content-type')?.startsWith('text/event-stream')) { over('done'); return answer }
      const reader = answer.body.getReader(), decoder = new TextDecoder()
      let rest = ''
      return new Response(new ReadableStream<Uint8Array>({
        pull: async (all) => {
          try {
            const { done, value } = await reader.read()
            if (done) { failed('broke-off'); return all.close() }
            const events = (rest + decoder.decode(value, { stream: true })).split(/\r?\n\r?\n/)
            rest = events.pop() ?? ''
            events.forEach(heard)
            all.enqueue(value)
          } catch (error) { failed(errorKind(error)); throw error }
        },
        cancel: (why) => { stopped(); return reader.cancel(why) },
      }, { highWaterMark: 0 }), { status: answer.status, headers: answer.headers })
    },
  }
}

/** [isPlain]: whether what is asked now is to be answered with no tool. [writes]: its answer is being written, though none of it is given on yet.
 *  [instead]: who answers where the model at [baseUrl] does not. [heard]: told how each call to it went (the person's own model, part 9). [usedUp]: told that nobody
 *  answers for the rest of the day, or with no hour that the credit is gone. [patientMs]: a refusal that names a longer wait ends the turn, which Claude Code would hold up for it: they
 *  hear at once how it is (the talk). [calls]: has a line of each call (`watched`). */
export async function openDoor({ baseUrl, instead, isPlain, writes, heard, usedUp, patientMs, log, now = Date.now, calls, lateMs = LATE_MS, besideMs = TALK_BESIDE_MS, hungMs = HUNG_MS }: { baseUrl: string; instead?: { baseUrl: string; model: string }; isPlain: () => boolean; heard?: (how: Heard) => void; usedUp?: (until?: number) => void; patientMs?: number; writes?: () => void; log: Log; calls?: Log; now?: () => number; lateMs?: number; besideMs?: number; hungMs?: number }): Promise<Door> {
  const pass = randomBytes(32).toString('base64url'), right = digest(pass)
  const away = openAway({ now }), limits = new WeakMap<Response, Limit & { by: string }>()
  /** Ours, where it refuses whatever it is asked, and the refusals by which a server does. Claude Code is told none of those: by their words it may take the conversation for too long, and begin a new one. */
  const rests = openAway({ now, gone: (why) => log(`door: ours refuses whatever it is asked (${why}): it is not asked for a minute`) }), down = new WeakSet<Response>()
  /** Nobody had an answer, and Claude Code asks that question again by itself: when it was first asked, and when it was refused. */
  let unanswered: { since: number; at: number } | undefined
  const masked = new Map<string, string>()
  const mask = (text: string): string => {
    const known = masked.get(text) ?? redact(text)
    if (masked.size >= MASKED) masked.clear()
    masked.set(text, known)
    return known
  }
  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    // A page in a browser may reach 127.0.0.1 under a name of its own: only this address is answered.
    if (request.headers.host !== host) return void response.writeHead(403).end()
    // Before anything is read, asked or told of the model.
    if (!timingSafeEqual(digest(String(request.headers[PASS] ?? '')), right)) return void response.writeHead(401).end()
    const over = new AbortController(), began = performance.now(), since = unanswered && began - unanswered.at < AGAIN_MS ? unanswered.since : began
    /** A turn of the talk, which two servers may answer. */
    const isTurn = patientMs !== undefined && !!instead && /^\/v1\/messages(?:\?|$)/.test(request.url ?? '')
    // Stopped by Claude Code, it is stopped at the model too.
    let isWhole = false
    response.once('close', () => { if (!isWhole) over.abort() })
    const parts: Buffer[] = []
    let size = 0
    for await (const part of request as AsyncIterable<Buffer>) {
      size += part.length
      if (size > BODY_BYTES) return void response.writeHead(413).end()
      parts.push(part)
    }
    let body = Buffer.concat(parts)
    if (/^\/v1\/messages\b/.test(request.url ?? '')) {
      const asked = JSON.parse(body.toString('utf8'), (name, value: unknown) => (typeof value === 'string' && !NAMES.has(name) ? mask(value) : value)) as object
      body = Buffer.from(JSON.stringify({ ...asked, ...(isPlain() && /^\/v1\/messages(?:\?|$)/.test(request.url!) && { tool_choice: { type: 'none' } }) }))
    }
    const ask = async (server: 'first' | 'second', base: string, sent: Buffer, signal: AbortSignal): Promise<Response> => {
      const call = calls && /^\/v1\/messages(?:\?|$)/.test(request.url ?? '') ? watched(server, signal, calls) : undefined
      try {
        const answer = await fetch(`${base}${request.url}`, { method: request.method, headers: passed(Object.entries(request.headers)), signal, redirect: 'error', ...(sent.length && { body: sent }) })
        // What the server of a model of theirs means by its words nobody here knows.
        const { response: its, limit, isDown }: Awaited<ReturnType<typeof limitOf>> = heard ? { response: answer } : await limitOf(answer, now())
        const as = refusedAs(its.status, { limit, isDown }), given = call?.of(its, as) ?? its
        if (isDown) { down.add(given); if (server === 'second') rests.failed(as) }
        if (limit) limits.set(given, { ...limit, by: server === 'second' ? 'ours' : instead ? 'the model of the talk' : 'the model' })
        return given
      } catch (error) { call?.failed(errorKind(error)); throw error }
    }
    const other = instead && body.length ? async (signal: AbortSignal) => { if (rests.is()) throw new Error('ours refuses'); return ask('second', instead.baseUrl, Buffer.from(JSON.stringify({ ...JSON.parse(body.toString('utf8')), model: instead.model })), signal) } : undefined
    /** Ours looks at what the agents ask, too: where it is to answer them, that waits. */
    let free: (() => void) | undefined
    const oursAnswers = (): void => { if (!over.signal.aborted && !rests.is()) free ??= holdLooks() }
    response.once('close', () => free?.())
    const first = async (): Promise<Response> => {
      if (!other) return ask('first', baseUrl, body, over.signal)
      over.signal.throwIfAborted()
      let isOver = false, isMore = false, hung: NodeJS.Timeout | undefined, last: Response | undefined
      const words = (): void => { if (!isOver) writes?.() }, hasWord = (): void => { if (!isMore && !isOver) hung?.refresh() }
      const extras: Array<{ server: 'first' | 'second'; stop: AbortController; answer?: Response }> = []
      /** One more call, which is ended where nothing comes of it in its time, ours twice as long. [isLast]: what it says without a sentence, a refusal or nothing, is kept ([last]). */
      const extra = async (server: 'first' | 'second', isLast?: true): Promise<Response> => {
        if (isOver || over.signal.aborted) throw new Error('nobody waits for it')
        if (server === 'second') oursAnswers()
        const its: (typeof extras)[number] = { server, stop: new AbortController() }, time = setTimeout(() => its.stop.abort(LATE), server === 'first' ? lateMs : 2 * lateMs)
        extras.push(its)
        try {
          const answer = await (server === 'first' ? ask('first', baseUrl, body, its.stop.signal) : other(its.stop.signal))
          return its.answer = await sentenceOf(answer, () => { time.refresh(); hasWord() }, words, isLast && !down.has(answer) ? (all) => { last = its.answer = all } : undefined)
        } finally { clearTimeout(time) }
      }
      /** Once for a request: the first, and behind it ours anew, as soon as that one fails or has no word either. */
      const askMore = async (): Promise<Response> => {
        isMore = true
        if (!over.signal.aborted) log('door: no word yet: the model of the talk is asked beside')
        let soon: NodeJS.Timeout | undefined
        // Where ours refuses whatever it is asked nothing of it is given on: what counts is what the first says.
        const again = extra('first', rests.is() || undefined), anew = new Promise<void>((go) => { soon = setTimeout(go, hungMs); again.catch(() => go()) }).then(() => extra('second', true))
        try { return await Promise.any([again, anew]) } catch { return await (rests.is() ? again : anew) } finally { clearTimeout(soon) }
      }
      /** The first sentence to come, of [asked] or of those who are asked beside them. Only where nobody has one the last of all is given on as it is, or why it failed is told: there may be no line. */
      const soonest = async (asked: Array<Promise<Response>>): Promise<Response> => {
        const more = new Promise<void>((go) => { hung = setTimeout(go, hungMs); Promise.any(asked).catch(() => go()) }).then(askMore)
        try { return await Promise.any([...asked, more]) } catch { return last ?? await more } finally { clearTimeout(hung) }
      }
      over.signal.addEventListener('abort', () => { if (!isOver) for (const { stop } of extras) stop.abort() }, { once: true })
      /** Somebody answers: the extra calls are ended, but for the one whose answer it is. */
      const ends = (answer: Response): (typeof extras)[number] | undefined => {
        isOver = true
        for (const its of extras) if (its.answer !== answer) its.stop.abort()
        return extras.find((its) => its.answer === answer)
      }
      if (away.is() && !rests.is()) {
        const answer = await soonest([extra('second')])
        ends(answer)
        return answer
      }
      const nth = away.asked()
      /** Each of the two has its own time for its first words, ours twice as long, as it is there where the other one is not, and is stopped with the turn only while nobody is answered yet: behind that it is let to them. */
      const theirsOver = new AbortController(), oursOver = new AbortController(), theirTime = setTimeout(() => theirsOver.abort(LATE), lateMs)
      let theirs: Response | undefined, isStopped = false, hasWords = false, isCounted = false, oursWrites = false
      let ourTime = setTimeout(() => oursOver.abort(LATE), 2 * lateMs)
      over.signal.addEventListener('abort', () => { if (isOver) return; isStopped = true; theirsOver.abort(); oursOver.abort() }, { once: true })
      // Ours is asked at once, though it counts only from [besideMs] on: asked only then it had the whole talk before it for the first time, 26,000 to 34,000 tokens, and its
      // first word took 2 to 3.8 s more (2026-12-31). So it has heard each turn, whoever answers it.
      const beside = other(oursOver.signal).then((answer) => sentenceOf(answer, () => { hasWord(); if (!isOver) ourTime.refresh() }, () => { oursWrites = true; if (isCounted) words() }))
      beside.catch(() => {})
      const counts = async (): Promise<Response> => {
        if (isOver) throw new Error('nobody waits for it')
        isCounted = true
        oursAnswers()
        if (oursWrites) writes?.()
        const its = await beside
        // It may have had its sentence long ago, and its time since.
        oursOver.signal.throwIfAborted()
        return its
      }
      let soon: NodeJS.Timeout | undefined
      const asks = async (): Promise<Response> => {
        let why: string
        try {
          const its = await ask('first', baseUrl, body, theirsOver.signal)
          // 400: the request itself is wrong, and as wrong for the other one, or that server refuses them all.
          if (its.status === 400 && !down.has(its)) return theirs = its
          if (its.ok) {
            return theirs = await begun(its, () => {
              // It was only slow: it is there, and nobody waits for it any more.
              if (isOver) { if (!hasWords) away.answered(); hasWords = true; return theirsOver.abort() }
              hasWords = true
              hasWord()
              clearTimeout(soon)
              theirTime.refresh()
            }, words)
          }
          const limit = limits.get(its)
          why = limit ? `${its.status}: ${kindSaid(limit)}` : down.has(its) ? `${its.status}, whatever it is asked` : String(its.status)
          void its.body?.cancel()
        } catch (error) {
          if (isStopped || (isOver && hasWords)) throw error
          why = theirsOver.signal.aborted ? 'no word in time' : errorKind(error)
        } finally { clearTimeout(theirTime); if (!isOver) clearTimeout(soon) }
        const isSilent = isOver && theirsOver.signal.aborted
        if (!isSilent) away.failed()
        if (!isSilent || away.silent(nth)) log(`door: the model of the talk does not answer (${why}): ${rests.is() ? 'nor does ours' : 'ours does for a minute'}`)
        throw new Error(why)
      }
      const asked = asks(), ours = new Promise<void>((go) => { soon = setTimeout(go, besideMs); asked.catch(() => go()) }).then(counts)
      const answer = await soonest([asked, ours]), its = ends(answer)
      clearTimeout(soon)
      if (answer === theirs) {
        free?.()
        // Ours has read all of it once its first sentence is there, and is stopped then.
        clearTimeout(ourTime)
        ourTime = setTimeout(() => oursOver.abort(), 2 * lateMs)
        beside.then((its) => its.body?.cancel()).catch(() => {}).finally(() => clearTimeout(ourTime))
      } else {
        clearTimeout(ourTime)
        if (its) oursOver.abort()
        if (hasWords || its?.server === 'first') away.answered()
        if (hasWords) theirsOver.abort()
        if (!its && !away.is()) log('door: the model of the talk was slow to its first word: ours was sooner')
      }
      return answer
    }
    let answer: Response
    /** Nobody answers this turn. True: they have waited long enough, and Claude Code is not to ask it all again. */
    const isLate = (): boolean => {
      const at = performance.now(), is = at - since > hungMs
      unanswered = is ? undefined : { since, at }
      return is
    }
    try {
      answer = await first()
    } catch (error) {
      if (over.signal.aborted) throw error
      heard?.('down')
      if (!heard) sawLine(error)
      if (isTurn && !isCutOff()) sawLimit(true)
      if (!isTurn || !isLate()) throw error
      log(`door: nobody answers (${errorKind(error)})`)
      return void response.writeHead(502, { 'x-should-retry': 'false', 'content-type': 'application/json' }).end(NO_ANSWER)
    }
    // [heard] is of a model of their own, which says nothing of ours.
    if (!heard) sawLine()
    // All of its day is given: Claude Code leaves it at once by itself (measured with 2.1.358, 2026-12-31).
    const limit = limits.get(answer), isOver = limit !== undefined && (limit.until !== undefined || limit.kind === 'credit')
    if (limit) log(`door: ${limit.by} refuses (${answer.status}: ${kindSaid(limit)})`)
    if (isOver) usedUp?.(limit.until)
    // A key that is refused, and a request that is wrong in itself, are told of in other ways.
    const isDown = down.has(answer), isNobodys = isTurn && !answer.ok && (isDown || ![400, 401, 403, 413].includes(answer.status)), isOut = isNobodys && isLate()
    if (isTurn && !isNobodys) unanswered = undefined
    if (patientMs !== undefined && (limit || answer.ok || isNobodys)) sawLimit(!answer.ok)
    // 400: the request itself is wrong, which says nothing of the model.
    if (answer.status !== 400 || isDown) heard?.(answer.ok ? 'took' : answer.status === 401 || answer.status === 403 ? 'key' : 'down')
    if (isDown) { void answer.body?.cancel().catch(() => {}); return void response.writeHead(502, { ...(isOut && { 'x-should-retry': 'false' }), 'content-type': 'application/json' }).end(NO_ANSWER) }
    response.writeHead(answer.status, { ...passed(answer.headers), ...(isOut && { 'x-should-retry': 'false' }), ...(limit && (isOver || (limit.waitMs ?? 0) > (patientMs ?? Infinity)) && { 'x-should-retry': 'false' }) })
    const its = answer.body && answer.headers.get('content-type')?.startsWith('text/event-stream') ? endsItself(answer.body, () => { isWhole = true }) : answer.body
    if (its) await pipeline(Readable.fromWeb(its as Parameters<typeof Readable.fromWeb>[0]), response)
    else response.end()
  }
  const server = createServer((request, response) => {
    void serve(request, response).catch((error: unknown) => {
      if (!response.destroyed) log(`door: a request failed: ${errorKind(error)}`)
      if (response.headersSent) response.destroy()
      else response.writeHead(502).end()
    })
  })
  // As with the tools: an answer takes its time, and a quiet connection that is closed loses the next one.
  server.requestTimeout = 0
  server.keepAliveTimeout = 0
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    url: `http://${host}`, pass,
    close: () => new Promise<void>((done) => {
      server.close(() => done())
      server.closeAllConnections()
    }),
  }
}

/** Where Chief's own calls for [mind] go: the person's own model where they set one, with its key and nothing of ours in its place; else ours
 *  (part 9). */
export function accessOf(ours: ModelAccess, mind: 'talk' | 'ideas' | 'think', heard?: (how: Heard) => void): LookAccess {
  const its = ours.minds?.[mind]
  return its?.isTheirs ? { baseUrl: its.baseUrl, model: its.model, key: its.key, isTheirs: true, ...(heard && { heard }) } : ours
}

/** The door to the model of Ideas, or of Think: what it is told goes through the same mask as Talk's, and nobody answers in its place. */
export async function openMindDoor(ours: ModelAccess, mind: 'ideas' | 'think', log: Log, { heard, usedUp }: { heard?: (how: Heard) => void; usedUp?: (until?: number) => void } = {}): Promise<{ model: ModelAccess & { pass: string }; close(): Promise<void> }> {
  const { isOurs: _, isTheirs, ...its } = ours.minds?.[mind] ?? {}, model = { ...ours, ...its }
  const door = await openDoor({ baseUrl: model.baseUrl, isPlain: () => false, log, ...(isTheirs ? { heard } : { usedUp }) })
  return { model: { ...model, baseUrl: door.url, pass: door.pass }, close: door.close }
}

/** They wait for so long. */
const PATIENT_MS = 5_000
/** The door to the model that speaks with them: the one for the talk where there is one, and then ours in its place where that one is ours
 *  too (`isOurs`). [model]: as Talk's session has it. */
export async function openTalkDoor(ours: ModelAccess, { heard, usedUp, ...how }: { isPlain: () => boolean; writes?: () => void; heard?: (how: Heard) => void; usedUp?: (until?: number) => void; log: Log }): Promise<{ model: ModelAccess & { pass: string }; close(): Promise<void> }> {
  const { isOurs, isTheirs, ...talk } = ours.minds?.talk ?? {}, model = { ...ours, ...talk }
  const door = await openDoor({ ...how, baseUrl: model.baseUrl, ...(isOurs && { instead: { baseUrl: ours.baseUrl, model: ours.model } }), ...(isTheirs ? { heard } : { usedUp, calls: how.log, patientMs: PATIENT_MS }) })
  return { model: { ...model, baseUrl: door.url, pass: door.pass }, close: door.close }
}
