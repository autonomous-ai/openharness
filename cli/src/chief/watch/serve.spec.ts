import { createServer, request } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ask, News, Watched } from './protocol.js'
import { doorOf, isServed, serve } from './serve.js'

let server: Awaited<ReturnType<typeof serve>>
let asked: Ask[]
let tell: Set<(news: News) => void>
const watched: Watched = {
  async ask(ask) { asked.push(ask); return 'get' in ask && ask.get === 'cases' ? [] : { ok: true } },
  follow(told) { tell.add(told); return () => { tell.delete(told) } },
  close() {},
}
beforeEach(async () => { asked = []; tell = new Set(); server = await serve(watched) })
afterEach(() => server.close())

/** As any program may: fetch sets Host and Origin by itself. */
const send = (path: string, { method = 'GET', headers = {}, body = '' }: { method?: string; headers?: Record<string, string>; body?: string } = {}) => new Promise<{ status: number; headers: Record<string, unknown>; text: string }>((done, fail) => {
  const { hostname, port } = new URL(server.url)
  const one = request({ hostname, port, path, method, headers }, (response) => { let text = ''; response.on('data', (part) => { text += part }).on('end', () => done({ status: response.statusCode!, headers: response.headers, text })) })
  one.on('error', fail).end(body)
})
const path = (name = '') => new URL(server.url).pathname + name
const origin = () => new URL(server.url).origin
const json = () => ({ origin: origin(), 'content-type': 'application/json' })

describe('what it refuses', () => {
  it('listens on this computer alone, behind an address nobody can guess', async () => {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}\/$/)
    for (const wrong of ['/', '/page.js', `/${'x'.repeat(32)}/`, `${path()}../page.js`, path('page.ts'), path('constructor'), path('a/b')]) expect((await send(wrong)).status).toBe(404)
    expect((await send(path())).status).toBe(200)
  })
  it('answers no other host or site, also with the secret', async () => {
    const { port } = new URL(server.url)
    for (const headers of [{ host: `evil.example:${port}` }, { host: `localhost:${port}` }, { origin: 'https://evil.example' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }] as Array<Record<string, string>>) {
      expect((await send(path(), { headers })).status).toBe(403)
      expect((await send(path('ask'), { method: 'POST', headers: { ...json(), ...headers }, body: '{"get":"marks"}' })).status).toBe(403)
    }
    expect(asked).toEqual([])
  })
  it('takes a question only from its page, in JSON, short, and of those it knows', async () => {
    const post = async (headers: Record<string, string>, body: string) => (await send(path('ask'), { method: 'POST', headers, body })).status
    expect(await post({ 'content-type': 'application/json' }, '{"get":"marks"}')).toBe(403)
    expect(await post({ origin: origin(), 'content-type': 'text/plain' }, '{"get":"marks"}')).toBe(403)
    for (const body of ['', '[]', 'null', '{"get":"file"}', '{"get":"step"}', '{"get":"step","id":7}', '{"mark":{"step":"a"}}', '{"get":"steps"}', '{"get":"events","only":"me"}', '{"get":"events","words":7}']) expect(await post(json(), body)).toBe(400)
    expect(await post(json(), `{"get":"marks","x":"${'x'.repeat(70_000)}"}`)).toBe(413)
    expect((await send(path('ask'))).status).toBe(404)
    expect(asked).toEqual([])
    expect(await post(json(), '{"get":"events","only":"you","other":1}')).toBe(200)
    expect(await post(json(), '{"get":"known","other":1}')).toBe(200)
    expect(asked).toEqual([{ get: 'events', only: 'you' }, { get: 'known' }])
  })
  it('lets the page load and reach nothing else', async () => {
    const { headers, text } = await send(path())
    expect(headers['content-security-policy']).toMatch(/default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'/)
    expect(headers).toMatchObject({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' })
    for (const file of [text, (await send(path('page.js'))).text, (await send(path('page.css'))).text]) expect(file.replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:\/\/|innerHTML|insertAdjacentHTML|document\.write|\beval\(/)
  })
})

it('is known by its address and secret together, and serves there again', async () => {
  const { port, secret, url } = server
  expect([await isServed({ port, secret }), await isServed({ port, secret: 'x'.repeat(32) })]).toEqual([true, false])
  await expect(serve(watched, { port, secret })).rejects.toMatchObject({ code: 'EADDRINUSE' })
  await server.close()
  expect(await isServed({ port, secret })).toBe(false)
  // Another program that has the port answers yes to all, and is told nothing of the secret.
  const told: string[] = []
  const other = createServer((request, response) => { told.push(`${request.url} ${JSON.stringify(request.headers)}`); response.writeHead(200).end('yes') })
  await new Promise<void>((done) => other.listen(port, '127.0.0.1', done))
  expect(await isServed({ port, secret })).toBe(false)
  expect(told.join()).not.toContain(secret)
  other.closeAllConnections()
  await new Promise((done) => other.close(done))
  server = await serve(watched, { port, secret })
  expect(server.url).toBe(url)
})

it('is opened by a door that is good once, and shows no secret', async () => {
  const door = doorOf(server), { pathname, search } = new URL(door)
  expect(door).not.toContain(server.secret)
  expect((await send(`${pathname}${search.slice(0, -1)}0`.replace(/.$/, search.endsWith('0') ? '1' : '0'))).status).toBe(404)
  expect((await send(pathname + search, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
  expect(await send(pathname + search)).toMatchObject({ status: 303, headers: { location: `/${server.secret}/` } })
  expect((await send(pathname + search)).status).toBe(404)
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 120_000 })
  const old = new URL(doorOf(server))
  vi.useRealTimers()
  expect((await send(old.pathname + old.search)).status).toBe(404)
  expect((await send('/here')).status).toBe(404)
})

it('pushes what is new, and lets go of one that left', async () => {
  const over = new AbortController()
  const response = await fetch(new URL('events', server.url), { signal: over.signal })
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  await vi.waitFor(() => expect(tell.size).toBe(1))
  for (const told of tell) told({ steps: [{ id: 'a', at: '', kind: 'said', title: 'two\nlines' }] })
  let text = ''
  while (!text.includes('two')) text += (await reader.read()).value
  expect(JSON.parse(text.slice(text.lastIndexOf('data:') + 5))).toEqual({ steps: [{ id: 'a', at: '', kind: 'said', title: 'two\nlines' }] })
  over.abort()
  await vi.waitFor(() => expect(tell.size).toBe(0))
})
