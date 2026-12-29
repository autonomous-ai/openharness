/**
 * The page of `harness chief watch`: this command's own server on 127.0.0.1, behind an address only it knows
 * (devices/harness-pro/docs/chief.md, "Watching it"). What agents wrote is read here, so a request is answered only when
 * it has the secret, names this very host and comes from this page or from the address bar; the page may load nothing
 * and reach nothing but this server.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { PAGE_FILES, pageBuild, pageFile, type PageFile } from './page.js'
import { askIn, type Ask, type Watched } from './protocol.js'

const BODY_BYTES = 64 * 1024
const STREAMS = 16
/** A line now and then, so a browser that went away without a word is noticed. */
const BEAT_MS = 25_000
const HERE_MS = 1_500
const DOOR_MS = 60_000
/** What one that reads too slowly may hold here. It asks for all of it again when it is back. */
const BEHIND_BYTES = 8 * 1024 * 1024

export const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
  'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin',
}

const same = (a: string, b: string): boolean => Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))

async function body(request: IncomingMessage): Promise<string | null> {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of request) {
    size += (part as Buffer).length
    if (size > BODY_BYTES) return null
    parts.push(part as Buffer)
  }
  return Buffer.concat(parts).toString('utf8')
}

export interface Address { port: number; secret: string }
export interface Served extends Address { url: string; close(): Promise<void> }

export const urlOf = ({ port, secret }: Address): string => `http://127.0.0.1:${port}/${secret}/`

const proofOf = (secret: string, of: string): string => createHmac('sha256', secret).update(of).digest('hex')

/** Whether a page is served at [address] now. It is not sent the secret: it shows that it has it, as another program may
 *  have taken the port. The page asks the same before it goes on (page.js `isOurs`). */
export async function isServed({ port, secret }: Address): Promise<boolean> {
  const nonce = randomBytes(16).toString('hex')
  try {
    const response = await fetch(`http://127.0.0.1:${port}/here?${nonce}`, { signal: AbortSignal.timeout(HERE_MS), redirect: 'error' })
    return response.ok && same((await response.text()).slice(0, 64), proofOf(secret, `here ${nonce}`))
  } catch { return false }
}

/** What the browser is started with: good once, for a minute. Any account of this computer can read a process's arguments. */
export function doorOf({ port, secret }: Address): string {
  const pass = `${Date.now()}-${randomBytes(8).toString('hex')}`
  return `http://127.0.0.1:${port}/open?${pass}-${proofOf(secret, `open ${pass}`)}`
}

/** [at]: where it was served before. Rejects when that port is another's. */
export async function serve(watched: Watched, at?: Address): Promise<Served> {
  const secret = at?.secret ?? randomBytes(24).toString('base64url')
  const build = pageBuild()
  /** The doors gone through, with when. */
  const used = new Map<string, number>()
  const isDoor = (query: string): boolean => {
    const [, pass = '', at = '', proof = ''] = /^((\d{13})-[0-9a-f]{16})-([0-9a-f]{64})$/.exec(query) ?? []
    for (const [one, when] of used) if (Date.now() - when > DOOR_MS) used.delete(one)
    if (!pass || Math.abs(Date.now() - Number(at)) > DOOR_MS || used.has(pass) || !same(proof, proofOf(secret, `open ${pass}`))) return false
    used.set(pass, Number(at))
    return true
  }
  let host = ''
  const streams = new Set<ServerResponse>()

  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const end = (status: number, type = 'text/plain; charset=utf-8', text = ''): void => { response.writeHead(status, { ...HEADERS, 'content-type': type }).end(text) }
    // A page of another site that found the port, by its own name or by one that points here (DNS rebinding).
    const { origin } = request.headers
    const site = request.headers['sec-fetch-site']
    if (request.headers.host !== host || (origin !== undefined && origin !== `http://${host}`) || (site !== undefined && site !== 'same-origin' && site !== 'none')) return end(403)
    const [path = '', query = ''] = (request.url ?? '').split('?')
    if (request.method === 'GET' && path === '/here' && /^[0-9a-f]{32}$/.test(query)) return end(200, undefined, proofOf(secret, `here ${query}`))
    if (request.method === 'GET' && path === '/open') {
      if (!isDoor(query)) return end(404)
      response.setHeader('location', `/${secret}/`)
      return end(303)
    }
    const [, key = '', name = '', ...more] = path.split('/')
    if (!same(key, secret) || more.length) return end(404)
    if (request.method === 'GET') {
      const file = (name || 'index.html') as PageFile
      if (Object.hasOwn(PAGE_FILES, file)) return end(200, PAGE_FILES[file], pageFile(file))
      if (name === 'events') {
        if (streams.size >= STREAMS) return end(503)
        response.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream; charset=utf-8' })
        const send = (news: unknown): void => { if (response.writableLength > BEHIND_BYTES) response.destroy(); else response.write(`data: ${JSON.stringify(news)}\n\n`) }
        const unfollow = watched.follow(send)
        const beat = setInterval(() => response.write(':\n\n'), BEAT_MS)
        streams.add(response)
        response.on('close', () => { clearInterval(beat); unfollow(); streams.delete(response) })
        response.write(`data: ${JSON.stringify({ build })}\n\n`)
        return
      }
      if (name === 'marks.jsonl') {
        const cases = await watched.ask({ get: 'cases' })
        if (!Array.isArray(cases)) return end(502)
        response.setHeader('content-disposition', 'attachment; filename="chief-marks.jsonl"')
        return end(200, 'application/x-ndjson', cases.map((one) => `${JSON.stringify(one)}\n`).join(''))
      }
      return end(404)
    }
    if (request.method !== 'POST' || name !== 'ask') return end(405)
    if (origin === undefined || !request.headers['content-type']?.startsWith('application/json')) return end(403)
    const text = await body(request)
    if (text === null) return end(413)
    let ask: Ask | null = null
    try { ask = askIn(JSON.parse(text)) } catch { /* not even JSON */ }
    if (!ask) return end(400)
    end(200, 'application/json', JSON.stringify(await watched.ask(ask)))
  }

  const server = createServer((request, response) => {
    answer(request, response).catch(() => { if (response.headersSent) response.destroy(); else response.writeHead(500, HEADERS).end() })
  })
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(at?.port ?? 0, '127.0.0.1', done) })
  const { port } = server.address() as AddressInfo
  host = `127.0.0.1:${port}`
  return {
    port, secret, url: urlOf({ port, secret }),
    close: () => new Promise((done) => { for (const stream of streams) stream.end(); server.close(() => done()); server.closeAllConnections() }),
  }
}
