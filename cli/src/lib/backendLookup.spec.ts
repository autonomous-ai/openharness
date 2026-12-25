/**
 * What a service's process does when the backend's name is not found (lib/backendLookup.ts): each test starts the
 * process as its master does, so the start is what puts it in place, and reaches a backend on this computer by a made-up
 * name. The link's hours away, and the 2 hours, are gateway/hoursAway.spec.ts's.
 */
import dns, { type LookupAddress } from 'node:dns'
import { once } from 'node:events'
import http from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import type { TLSSocket } from 'node:tls'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { env } from '../config/env.js'
import { BACKEND, certificateFor, fakeBackend, LOOPBACK, startProcessOf, SystemLookup, trust } from '../testing/backendByName.js'

// The start only: no socket is opened, and the console and the output every test here shares stay as they are.
vi.mock('./localSocket.js', async (real) => ({ ...await real<object>(), unixSocketPath: () => '/data/daemon-18473.sock' }))
vi.mock('./log.js', async (real) => ({ ...await real<object>(), installTimestampedConsole: () => {}, ignoreLogWriteErrors: () => {} }))

const USING = '[backend] the server\'s name was not found (ENOTFOUND) — using its last known address'
/** Another address, of this computer too: were it ever dialled, nothing would leave. */
const ELSEWHERE: LookupAddress = { address: '127.0.0.3', family: 4 }

const own = certificateFor(BACKEND)
/** Trusted as well, so that only its name is wrong. */
const anotherName = certificateFor('another.test')
const untrusted = certificateFor(BACKEND)
const backendUrl = env.BACKEND_WS_URL
let distrust = (): void => {}
beforeAll(() => { distrust = trust(own, anotherName) })
afterAll(() => { distrust(); env.BACKEND_WS_URL = backendUrl })
let over: Array<() => unknown> = []
afterEach(async () => {
  for (const end of over.splice(0)) await end()
  vi.restoreAllMocks()
})

type Way = 'fetch' | 'ws'
/** The two ways everything in a service's process reaches the backend. `connected`, or the code it failed with. */
const reach = (port: number, way: Way): Promise<string> => way === 'fetch'
  ? fetch(`https://${BACKEND}:${port}/api/asked`, { headers: { authorization: 'Bearer secret' } })
    .then(async (answer) => { await answer.text(); return 'connected' }, (error: { cause: { code: string } }) => error.cause.code)
  : new Promise((resolve) => {
    const ws = new WebSocket(`wss://${BACKEND}:${port}/api/asked`, ['secret'])
    ws.on('open', () => { ws.terminate(); resolve('connected') })
    ws.on('error', (error: NodeJS.ErrnoException) => resolve(error.code!))
  })

/** `dns.lookup` asked with [options], and all it answered. */
const ask = (name: string, ...options: unknown[]): Promise<unknown[]> => new Promise((resolve) => {
  (dns.lookup as unknown as (...given: unknown[]) => void)(name, ...options, (...answer: unknown[]) => resolve(answer))
})

/** The process of [service] just started, its backend's name found; [known] once a connection to it has worked. */
async function started({ service = 'gateway', known = true } = {}) {
  const lookup = new SystemLookup().use()
  lookup.names.set(BACKEND, [LOOPBACK])
  const backend = await fakeBackend(own)
  over = [() => backend.close(), () => lookup.restore()]
  const lines: string[] = []
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...said) => { lines.push(said.join(' ')) })
  over.unshift(await startProcessOf(service, `wss://${BACKEND}:${backend.port}`))
  if (known) expect(await reach(backend.port, 'fetch')).toBe('connected')
  return { lookup, backend, lines, lose: () => { lookup.names.set(BACKEND, 'ENOTFOUND') } }
}

it.each(['gateway', 'devices'])('the process of the %s reaches the backend by its last known address while its name is not found, asking for the name each time', async (service) => {
  const { lookup, backend, lines, lose } = await started({ service })
  lose()
  const asked = lookup.asked.length
  for (const way of ['fetch', 'ws', 'fetch'] as const) expect(await reach(backend.port, way), way).toBe('connected')
  expect(lookup.asked.slice(asked).map(({ name }) => name)).toEqual([BACKEND, BACKEND, BACKEND])
  // Once for all of them, and nowhere an address or a host.
  expect(lines).toEqual([USING])
})

it('answers in the shape and for the family asked, and with the failure itself where it knows none of that family', async () => {
  const { lookup, lose } = await started()
  lose()
  expect(await ask(BACKEND, { all: true })).toEqual([null, [LOOPBACK]])
  expect(await ask(BACKEND, { all: true, family: 4 })).toEqual([null, [LOOPBACK]])
  for (const options of [[], [{}], [4], [{ family: 4 }], [{ family: 'IPv4' }], [0], [{ family: 0, all: false }]]) {
    expect(await ask(BACKEND, ...options), JSON.stringify(options)).toEqual([null, LOOPBACK.address, 4])
  }
  for (const options of [[6], [{ family: 6 }], [{ family: 'IPv6', all: true }]]) {
    const [error, ...rest] = await ask(BACKEND, ...options)
    expect(error, JSON.stringify(options)).toBe(lookup.failures.at(-1))
    expect(rest).toEqual([])
  }
})

it('asked with nothing to answer to, throws there and then as Node\'s own does', async () => {
  // The system's own here: what throws is its check of what it was given, and it asks nothing.
  over = [await startProcessOf('gateway', `wss://${BACKEND}`)]
  for (const given of [[], [{ all: true }]]) expect(() => (dns.lookup as unknown as (...asked: unknown[]) => void)(BACKEND, ...given)).toThrow(TypeError)
})

it('passes on another host\'s answer and failure untouched, and the backend\'s own failure while it knows no address', async () => {
  const { lookup, backend, lines, lose } = await started({ known: false })
  lookup.names.set('other.test', [ELSEWHERE])
  expect(await ask('other.test', { all: true })).toEqual([null, [ELSEWHERE]])
  lose()
  expect(await ask(BACKEND, { all: true })).toEqual([lookup.failures.at(-1)])
  expect(await reach(backend.port, 'ws')).toBe('ENOTFOUND')
  // Known now, for the backend alone.
  lookup.names.set(BACKEND, [LOOPBACK])
  expect(await reach(backend.port, 'ws')).toBe('connected')
  lookup.names.set('other.test', 'EAI_AGAIN')
  expect(await ask('other.test')).toEqual([lookup.failures.at(-1)])
  expect(lines).toEqual([])
})

it('takes the system\'s answer whenever there is one, and knows the address a connection last worked by', async () => {
  const { lookup, backend, lose } = await started()
  // As a hotel's sign-in page answers every name with its own address: the answer wins, and nothing worked by it.
  lookup.names.set(BACKEND, [ELSEWHERE])
  expect(await ask(BACKEND, { all: true })).toEqual([null, [ELSEWHERE]])
  lose()
  expect(await ask(BACKEND, { all: true })).toEqual([null, [LOOPBACK]])
  // The backend's addresses changed, and a connection worked: those are the ones known now.
  lookup.names.set(BACKEND, [LOOPBACK, ELSEWHERE])
  expect(await reach(backend.port, 'ws')).toBe('connected')
  lose()
  expect(await ask(BACKEND, { all: true })).toEqual([null, [LOOPBACK, ELSEWHERE]])
})

it.each([
  ['fetch', 'another host\'s', anotherName, 'ERR_TLS_CERT_ALTNAME_INVALID'],
  ['ws', 'another host\'s', anotherName, 'ERR_TLS_CERT_ALTNAME_INVALID'],
  ['fetch', 'an untrusted', untrusted, 'DEPTH_ZERO_SELF_SIGNED_CERT'],
  ['ws', 'an untrusted', untrusted, 'DEPTH_ZERO_SELF_SIGNED_CERT'],
] as const)('%s: a last known address that answers with %s certificate is refused, gets no request, and is dropped', async (way, _whose, certificate, code) => {
  const { lookup, backend, lines, lose } = await started()
  lose()
  // No network is no refusal: the address stays.
  backend.network(false)
  expect(await reach(backend.port, way)).toBe('ECONNRESET')
  backend.network(true)
  expect(await reach(backend.port, way)).toBe('connected')
  const reached = backend.reached.length
  const hellos = backend.hellos.length
  backend.server.setSecureContext(certificate)
  expect(await reach(backend.port, way)).toBe(code)
  // The hello named the backend as ever, which is what the certificate is held to.
  expect(backend.hellos.slice(hellos)).toEqual([BACKEND])
  expect(backend.reached).toHaveLength(reached)
  // Dropped: the name's own failure again, even with the right certificate back.
  backend.server.setSecureContext(own)
  expect(await reach(backend.port, way)).toBe('ENOTFOUND')
  expect(lines).toEqual([USING, `[backend] the server's certificate was refused (${code}) — its last known address is no longer used`])
  // Found and connected to once more, it is known again.
  lookup.names.set(BACKEND, [LOOPBACK])
  expect(await reach(backend.port, way)).toBe('connected')
  lose()
  expect(await reach(backend.port, way)).toBe('connected')
})

it('a server\'s connection that goes wrong after its certificate was let through is no refusal: the address stays', async () => {
  const { backend, lines, lose } = await started()
  // A developer's own backend, its certificate not checked.
  vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0')
  over.unshift(() => vi.unstubAllEnvs())
  backend.server.setSecureContext(untrusted)
  lose()
  const taken = once(backend.sockets, 'connection')
  const ws = new WebSocket(`wss://${BACKEND}:${backend.port}/api/asked`, ['secret'])
  const failed = once(ws, 'close')
  ws.on('error', () => {})
  await taken
  await once(ws, 'open')
  ;(ws as unknown as { _socket: TLSSocket })._socket.destroy(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))
  await failed
  expect(await reach(backend.port, 'ws')).toBe('connected')
  expect(lines).toEqual([USING])
})

it('with the line away, a last known address that does not answer costs 3 seconds, not the connection\'s own limit, and is then left alone for 10', async () => {
  const { backend, lines, lose } = await started()
  lose()
  const line = backend.silent()
  const since = performance.now()
  // Several at once, as a window asks: none waits for longer than one would. The answer is the name's own failure.
  expect(await Promise.all([reach(backend.port, 'ws'), reach(backend.port, 'fetch')])).toEqual(['ENOTFOUND', 'ENOTFOUND'])
  expect(performance.now() - since).toBeLessThan(6_000)
  const tried = line.taken()
  const now = performance.now.bind(performance)
  let later = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now() + later)
  // Asking meanwhile makes the 10 seconds no longer, or a window that keeps asking would keep the link away.
  for (later of [0, 5_000]) {
    for (const next of ['fetch', 'ws'] as const) expect(await reach(backend.port, next), next).toBe('ENOTFOUND')
  }
  expect(line.taken()).toBe(tried)
  // The line is back: tried again once they are over, and by whoever asks.
  line.back()
  later = 10_000
  for (const next of ['fetch', 'ws'] as const) expect(await reach(backend.port, next), next).toBe('connected')
  expect(lines).toEqual([USING])
})

it('gives the address that worked before one that did not: a dead one ahead of it would take 2 of the 3 seconds', async () => {
  const { lookup, backend, lose } = await started({ known: false })
  // The server listens on the other alone: this one is refused.
  const refuses: LookupAddress = { address: '::1', family: 6 }
  lookup.names.set(BACKEND, [refuses, LOOPBACK])
  expect(await reach(backend.port, 'ws')).toBe('connected')
  lose()
  expect(await ask(BACKEND, { all: true })).toEqual([null, [LOOPBACK, refuses]])
})

it('a connection lost while the line was away leaves nothing alone once another has worked', async () => {
  const { backend, lose } = await started()
  lose()
  const line = backend.silent()
  const limit = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal)
  const lost = reach(backend.port, 'ws')
  await vi.waitUntil(() => line.taken())
  line.back()
  expect(await reach(backend.port, 'fetch')).toBe('connected')
  limit.abort()
  expect(await lost).toBe('ENOTFOUND')
  expect(await reach(backend.port, 'fetch')).toBe('connected')
})

it('a connection by the last known address that worked goes on past the 3 seconds', async () => {
  const { backend, lose } = await started()
  lose()
  const limit = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal)
  const ws = new WebSocket(`wss://${BACKEND}:${backend.port}/api/asked`, ['secret'])
  await once(ws, 'open')
  limit.abort()
  const next = Promise.race(['pong', 'close'].map((event) => once(ws, event).then(() => event)))
  ws.ping()
  expect(await next).toBe('pong')
  ws.terminate()
})

it('a connection refused at once is not one that does not answer: the next is made', async () => {
  const { backend, lose } = await started()
  lose()
  const limit = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal)
  backend.network(false)
  expect(await reach(backend.port, 'ws')).toBe('ECONNRESET')
  limit.abort()
  backend.network(true)
  expect(await reach(backend.port, 'ws')).toBe('connected')
})

it('a name found one time and not the next is said once in 10 minutes, and stood in for every time', async () => {
  const { lookup, backend, lines, lose } = await started()
  vi.useFakeTimers({ toFake: ['Date'] })
  over.unshift(() => vi.useRealTimers())
  const flap = async (): Promise<void> => {
    for (let time = 0; time < 5; time++) {
      lose()
      expect(await reach(backend.port, 'fetch')).toBe('connected')
      lookup.names.set(BACKEND, [LOOPBACK])
      expect(await reach(backend.port, 'fetch')).toBe('connected')
    }
  }
  await flap()
  expect(lines).toEqual([USING])
  vi.setSystemTime(Date.now() + 10 * 60_000)
  await flap()
  expect(lines).toEqual([USING, USING])
  // A clock set back does not hold the next one for as long.
  vi.setSystemTime(Date.now() - 60 * 60_000)
  await flap()
  expect(lines).toEqual([USING, USING, USING])
})

it('stands in for no backend reached without TLS: nothing there would prove who answers', async () => {
  const lookup = new SystemLookup().use()
  lookup.names.set(BACKEND, [LOOPBACK])
  const server = http.createServer((_request, response) => { response.writeHead(200, { connection: 'close' }).end() })
  await new Promise<void>((resolve) => { server.listen(0, LOOPBACK.address, resolve) })
  over = [() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() }), () => lookup.restore()]
  const url = `${BACKEND}:${(server.address() as AddressInfo).port}`
  over.unshift(await startProcessOf('gateway', `ws://${url}`))
  expect((await fetch(`http://${url}/`)).status).toBe(200)
  lookup.names.set(BACKEND, 'ENOTFOUND')
  expect(await ask(BACKEND, { all: true })).toEqual([lookup.failures.at(-1)])
})

it('behind a proxy, asks for the proxy\'s name alone and never stands in for it', async () => {
  const { lookup, backend, lines, lose } = await started()
  const asked: string[] = []
  const proxy = http.createServer().on('connect', (request, client) => {
    asked.push(request.url!)
    const server = connect(backend.port, LOOPBACK.address, () => { client.write('HTTP/1.1 200 OK\r\n\r\n'); server.pipe(client).pipe(server) })
    for (const end of [client, server]) end.on('error', () => { client.destroy(); server.destroy() })
  })
  await new Promise<void>((resolve) => { proxy.listen(0, LOOPBACK.address, resolve) })
  over.push(() => new Promise((resolve) => { proxy.close(resolve); proxy.closeAllConnections() }))
  // What Node does at its start with NODE_USE_ENV_PROXY=1; its types do not have it yet.
  const { setGlobalProxyFromEnv } = http as unknown as { setGlobalProxyFromEnv(proxies: Record<string, string>): () => void }
  over.unshift(setGlobalProxyFromEnv({ HTTPS_PROXY: `http://proxy.test:${(proxy.address() as AddressInfo).port}` }))
  lookup.names.set('proxy.test', [LOOPBACK])
  // Inside such a network, an outside name is often not found at all.
  lose()
  const before = lookup.asked.length
  expect(await reach(backend.port, 'fetch')).toBe('connected')
  expect(asked).toEqual([`${BACKEND}:${backend.port}`])
  lookup.names.set('proxy.test', 'ENOTFOUND')
  proxy.closeAllConnections()
  expect(await reach(backend.port, 'fetch')).toBe('ENOTFOUND')
  expect(new Set(lookup.asked.slice(before).map(({ name }) => name))).toEqual(new Set(['proxy.test']))
  expect(lines).toEqual([])
})
