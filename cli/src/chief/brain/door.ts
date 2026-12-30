/**
 * Between Talk's Claude Code and the model: each request goes on as it came, but one that is to be answered from what it was given goes
 * with no tool to choose. With tools to choose from this model writes what it thinks first, in 29 of 45 answers, and its first whole
 * sentence is there after four to six seconds; with none it began with the answer in 45 of 45, whole after 0.9 s (2026-12-30). Claude Code
 * has no word for that.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { errorKind } from '../../lib/log.js'
import type { Log } from '../types.js'

export interface Door { url: string; close(): Promise<void> }

/** A conversation of 150,000 tokens, and then some. */
const BODY_BYTES = 8 * 1024 * 1024
/** What belongs to one connection alone, and what fetch says itself. */
const OWN = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'content-length', 'accept-encoding', 'content-encoding', 'expect', 'upgrade', 'te', 'trailer', 'proxy-connection'])
const passed = (all: Iterable<[string, string | string[] | undefined]>): Record<string, string> =>
  Object.fromEntries([...all].flatMap(([name, value]) => (value === undefined || OWN.has(name.toLowerCase()) ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]])))

/** [isPlain]: whether what is asked now is to be answered with no tool. */
export async function openDoor({ baseUrl, isPlain, log }: { baseUrl: string; isPlain: () => boolean; log: Log }): Promise<Door> {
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
    if (isPlain() && /^\/v1\/messages(?:\?|$)/.test(request.url ?? '')) body = Buffer.from(JSON.stringify({ ...JSON.parse(body.toString('utf8')), tool_choice: { type: 'none' } }))
    const answer = await fetch(`${baseUrl}${request.url}`, { method: request.method, headers: passed(Object.entries(request.headers)), signal: over.signal, ...(body.length && { body }) })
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
