/**
 * Between Talk's Claude Code and the model: each request goes on as it came, but one that is to be answered from what it was given goes
 * with no tool to choose. With tools to choose from this model writes what it thinks first, in 29 of 45 answers, and its first whole
 * sentence is there after four to six seconds; with none it began with the answer in 45 of 45, whole after 0.9 s (2026-12-30). Claude Code
 * has no word for that.
 *
 * And no key goes through it: what was kept before the mask knew a key's form still has it, and this model may not be on our own servers
 * (model.ts).
 *
 * Where that one does not answer, ours does ([instead]), and the person hears nothing of it: a talk that hangs on a service of others would
 * be silent whenever that is.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { errorKind } from '../../lib/log.js'
import { redact } from '../listen/redact.js'
import type { Log, ModelAccess } from '../types.js'

export interface Door { url: string; close(): Promise<void> }

/** A conversation of 150,000 tokens, and then some. */
const BODY_BYTES = 8 * 1024 * 1024
/** What belongs to one connection alone, and what fetch says itself. */
const OWN = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'content-length', 'accept-encoding', 'content-encoding', 'expect', 'upgrade', 'te', 'trailer', 'proxy-connection'])
const passed = (all: Iterable<[string, string | string[] | undefined]>): Record<string, string> =>
  Object.fromEntries([...all].flatMap(([name, value]) => (value === undefined || OWN.has(name.toLowerCase()) ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]])))

/** What names a thing in the request, and has to stay as it is. */
const NAMES = new Set(['id', 'tool_use_id', 'user_id', 'signature', 'model', 'type', 'role'])
/** What was masked once is the same the next time: a conversation is sent whole with every turn. */
const MASKED = 4_000

/** The first piece of an answer is there after one second or two. */
const LATE_MS = 5_000
/** One that did not answer is asked again after this: until then no turn waits for it. */
const REST_MS = 60_000

/**
 * An answer that has begun, whole. Their service takes a request at once and then holds it open, a comment now and then, until it has its turn: the
 * status alone says nothing, and the person sat before a silence of 25 s. So it is read up to its first words, and thrown away without any.
 */
async function begun(answer: Response): Promise<Response> {
  if (!answer.body || !answer.headers.get('content-type')?.startsWith('text/event-stream')) return answer
  const reader = answer.body.getReader(), decoder = new TextDecoder(), parts: Uint8Array[] = []
  for (let text = ''; !/^event: ?content_block_/m.test(text);) {
    const { done, value } = await reader.read()
    if (done || /^event: ?error/m.test(text += decoder.decode(value, { stream: true }))) { void reader.cancel(); throw new Error('it ended before a word') }
    parts.push(value)
  }
  return new Response(new ReadableStream<Uint8Array>({
    start: (all) => { for (const part of parts) all.enqueue(part) },
    pull: async (all) => { const { done, value } = await reader.read(); if (done) all.close(); else all.enqueue(value) },
    cancel: (why) => reader.cancel(why),
  }), { status: answer.status, headers: answer.headers })
}

/** [isPlain]: whether what is asked now is to be answered with no tool. [instead]: who answers where the model at [baseUrl] does not. */
export async function openDoor({ baseUrl, instead, isPlain, log, now = Date.now, lateMs = LATE_MS }: { baseUrl: string; instead?: { baseUrl: string; model: string }; isPlain: () => boolean; log: Log; now?: () => number; lateMs?: number }): Promise<Door> {
  /** Since when it does not answer. */
  let downAt = -Infinity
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
    const ask = (base: string, sent: Buffer, signal: AbortSignal): Promise<Response> => fetch(`${base}${request.url}`, { method: request.method, headers: passed(Object.entries(request.headers)), signal, ...(sent.length && { body: sent }) })
    const other = instead && body.length ? () => ask(instead.baseUrl, Buffer.from(JSON.stringify({ ...JSON.parse(body.toString('utf8')), model: instead.model })), over.signal) : undefined
    const first = async (): Promise<Response> => {
      if (!other) return ask(baseUrl, body, over.signal)
      if (now() - downAt < REST_MS) return other()
      const late = new AbortController(), timer = setTimeout(() => late.abort(), lateMs)
      let why: string
      try {
        const its = await ask(baseUrl, body, AbortSignal.any([over.signal, late.signal]))
        // 400: the request itself is wrong, and as wrong for the other one.
        if (its.status === 400) return its
        if (its.ok) return await begun(its)
        why = String(its.status)
        void its.body?.cancel()
      } catch (error) {
        if (over.signal.aborted) throw error
        why = late.signal.aborted ? 'no word in time' : errorKind(error)
      } finally { clearTimeout(timer) }
      downAt = now()
      log(`door: the model of the talk does not answer (${why}): ours does for a minute`)
      return other()
    }
    const answer = await first()
    response.writeHead(answer.status, passed(answer.headers))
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
    url: `http://${host}`,
    close: () => new Promise<void>((done) => {
      server.close(() => done())
      server.closeAllConnections()
    }),
  }
}

/** The door to the model that speaks with them: the one for the talk where there is one, and then ours in its place. [model]: as Talk's session has it. */
export async function openTalkDoor(ours: ModelAccess, how: { isPlain: () => boolean; log: Log }): Promise<{ model: ModelAccess; close(): Promise<void> }> {
  const model = { ...ours, ...ours.minds?.talk }, door = await openDoor({ ...how, baseUrl: model.baseUrl, ...(ours.minds?.talk && { instead: { baseUrl: ours.baseUrl, model: ours.model } }) })
  return { model: { ...model, baseUrl: door.url }, close: door.close }
}
