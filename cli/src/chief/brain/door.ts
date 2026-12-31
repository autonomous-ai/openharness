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
import { BESIDE_MS, openAway } from './away.js'
import { sawLine, type LookAccess } from './reason.js'
import type { Heard } from '../shared/ownModel.js'
import { usedUntil } from '../usedUp.js'
import { strays, wholeSoFar } from './speech.js'

/** [pass]: its own key, which only the Claude Code started for it is given, in its environment (session.ts). */
export interface Door { url: string; pass: string; close(): Promise<void> }
/** The header its key comes in: the model's own key has its place in the others, and goes on as it is. */
export const PASS = 'x-chief-way'
const digest = (text: string): Buffer => createHash('sha256').update(text).digest()

/** A conversation of 150,000 tokens, and then some. */
const BODY_BYTES = 8 * 1024 * 1024
/** What belongs to one connection alone, and what fetch says itself. */
const OWN = new Set([PASS, 'host', 'connection', 'keep-alive', 'transfer-encoding', 'content-length', 'accept-encoding', 'content-encoding', 'expect', 'upgrade', 'te', 'trailer', 'proxy-connection'])
const passed = (all: Iterable<[string, string | string[] | undefined]>): Record<string, string> =>
  Object.fromEntries([...all].flatMap(([name, value]) => (value === undefined || OWN.has(name.toLowerCase()) ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]])))

/** What names a thing in the request, and has to stay as it is. */
const NAMES = new Set(['id', 'tool_use_id', 'user_id', 'signature', 'model', 'type', 'role'])
/** What was masked once is the same the next time: a conversation is sent whole with every turn. */
const MASKED = 4_000

/** The first piece of an answer is there after one second or two, and each next one of its first sentence at once. */
const LATE_MS = 5_000

/**
 * An answer that has begun, whole. Their service takes a request at once and then holds it open, a comment now and then, until it has its turn: the
 * status alone says nothing, and the person sat before a silence of 25 s. And it may break off in the middle of a sentence. So it is read up to the end
 * of its first sentence, and thrown away without one: nothing of it is said before that, so nobody waits longer. One that begins with a question is said
 * only when all of it is there (talk/byModel.ts, `mayBegin`), and is read so far. A tool that it calls, or what it thinks aloud where it should not, is
 * given on as it comes. [goesOn]: told of each piece of an answer, and [writes] of each of its words.
 */
async function begun(answer: Response, goesOn: () => void, writes?: () => void): Promise<Response> {
  if (!answer.body || !answer.headers.get('content-type')?.startsWith('text/event-stream')) return answer
  const reader = answer.body.getReader(), decoder = new TextDecoder(), parts: Uint8Array[] = []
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
    if (isOver && !isThere) { void reader.cancel(); throw new Error('it was over before its first sentence') }
  }
  return new Response(new ReadableStream<Uint8Array>({
    start: (all) => { for (const part of parts) all.enqueue(part) },
    pull: async (all) => { const { done, value } = await reader.read(); if (done) all.close(); else all.enqueue(value) },
    cancel: (why) => reader.cancel(why),
  }), { status: answer.status, headers: answer.headers })
}

/** [isPlain]: whether what is asked now is to be answered with no tool. [writes]: its answer is being written, though none of it is given on yet.
 *  [instead]: who answers where the model at [baseUrl] does not. [heard]: told how each call to it went (the person's own model, part 9). [usedUp]: told that nobody
 *  answers for the rest of the day. */
export async function openDoor({ baseUrl, instead, isPlain, writes, heard, usedUp, log, now = Date.now, lateMs = LATE_MS, besideMs = BESIDE_MS }: { baseUrl: string; instead?: { baseUrl: string; model: string }; isPlain: () => boolean; heard?: (how: Heard) => void; usedUp?: () => void; writes?: () => void; log: Log; now?: () => number; lateMs?: number; besideMs?: number }): Promise<Door> {
  const pass = randomBytes(32).toString('base64url'), right = digest(pass)
  const away = openAway({ now })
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
    const over = new AbortController()
    // Stopped by Claude Code, it is stopped at the model too.
    response.once('close', () => over.abort())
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
    const ask = (base: string, sent: Buffer, signal: AbortSignal): Promise<Response> => fetch(`${base}${request.url}`, { method: request.method, headers: passed(Object.entries(request.headers)), signal, redirect: 'error', ...(sent.length && { body: sent }) })
    const other = instead && body.length ? (signal: AbortSignal) => ask(instead.baseUrl, Buffer.from(JSON.stringify({ ...JSON.parse(body.toString('utf8')), model: instead.model })), signal) : undefined
    const first = async (): Promise<Response> => {
      if (!other) return ask(baseUrl, body, over.signal)
      if (away.is()) return other(over.signal)
      const nth = away.asked(), late = new AbortController(), timer = setTimeout(() => late.abort(), lateMs), needless = new AbortController()
      let theirs: Response | undefined, beside: Promise<Response> | undefined, soon: NodeJS.Timeout | undefined, isOver = false, hasWords = false
      // Nothing of what fails there is told: that one may still answer.
      const ours = new Promise<Response>((done) => {
        soon = setTimeout(() => {
          beside = other(AbortSignal.any([over.signal, needless.signal])).then(async (its) => {
            if (its.ok) return await begun(its, () => {}, writes)
            void its.body?.cancel()
            throw new Error(String(its.status))
          })
          beside.then(done, () => {})
        }, besideMs)
      })
      const asks = async (): Promise<Response> => {
        let why: string
        try {
          const its = await ask(baseUrl, body, AbortSignal.any([over.signal, late.signal]))
          // 400: the request itself is wrong, and as wrong for the other one.
          if (its.status === 400) return theirs = its
          if (its.ok) return theirs = await begun(its, () => { hasWords = true; clearTimeout(soon); timer.refresh() }, writes)
          why = String(its.status)
          void its.body?.cancel()
        } catch (error) {
          if (over.signal.aborted || isOver) throw error
          why = late.signal.aborted ? 'no word in time' : errorKind(error)
        } finally { clearTimeout(timer); clearTimeout(soon) }
        away.failed()
        log(`door: the model of the talk does not answer (${why}): ours does for a minute`)
        return beside ? beside.catch(() => other(over.signal)) : other(over.signal)
      }
      const answer = await Promise.race([asks(), ours])
      isOver = true
      // The other one is stopped.
      if (answer === theirs) { away.answered(); needless.abort() }
      else {
        late.abort()
        if (!away.is()) {
          if (hasWords) away.answered()
          const isAway = !hasWords && away.silent(nth)
          log(`door: the model of the talk was slow to its first word: ours was sooner${isAway ? ', and answers for a minute' : ''}`)
        }
      }
      return answer
    }
    let answer: Response
    try {
      answer = await first()
    } catch (error) {
      if (!over.signal.aborted) { heard?.('down'); if (!heard) sawLine(error) }
      throw error
    }
    // [heard] is of a model of their own, which says nothing of ours.
    if (!heard) sawLine()
    // All of its day is given. Claude Code would try that again and again, and it is told not to; what watches ours is told.
    const isUsedUp = usedUntil(answer.status, answer.headers.get('retry-after'), now()) !== undefined
    if (isUsedUp) usedUp?.()
    // 400: the request itself is wrong, which says nothing of the model.
    if (answer.status !== 400) heard?.(answer.ok ? 'took' : answer.status === 401 || answer.status === 403 ? 'key' : 'down')
    response.writeHead(answer.status, { ...passed(answer.headers), ...(isUsedUp && { 'x-should-retry': 'false' }) })
    if (answer.body) await pipeline(Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0]), response)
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
export async function openMindDoor(ours: ModelAccess, mind: 'ideas' | 'think', log: Log, { heard, usedUp }: { heard?: (how: Heard) => void; usedUp?: () => void } = {}): Promise<{ model: ModelAccess & { pass: string }; close(): Promise<void> }> {
  const { isOurs: _, isTheirs, ...its } = ours.minds?.[mind] ?? {}, model = { ...ours, ...its }
  const door = await openDoor({ baseUrl: model.baseUrl, isPlain: () => false, log, ...(isTheirs ? { heard } : { usedUp }) })
  return { model: { ...model, baseUrl: door.url, pass: door.pass }, close: door.close }
}

/** The door to the model that speaks with them: the one for the talk where there is one, and then ours in its place where that one is ours
 *  too (`isOurs`). [model]: as Talk's session has it. */
export async function openTalkDoor(ours: ModelAccess, { heard, usedUp, ...how }: { isPlain: () => boolean; writes?: () => void; heard?: (how: Heard) => void; usedUp?: () => void; log: Log }): Promise<{ model: ModelAccess & { pass: string }; close(): Promise<void> }> {
  const { isOurs, isTheirs, ...talk } = ours.minds?.talk ?? {}, model = { ...ours, ...talk }
  const door = await openDoor({ ...how, baseUrl: model.baseUrl, ...(isOurs && { instead: { baseUrl: ours.baseUrl, model: ours.model } }), ...(isTheirs ? { heard } : { usedUp }) })
  return { model: { ...model, baseUrl: door.url, pass: door.pass }, close: door.close }
}
