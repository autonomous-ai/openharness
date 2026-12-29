/**
 * Why a renewal failed, carried in fixed words for the log (gateway/upstream.ts), and never the error it came from, whose
 * words a command that fails would print. Against a server of the test's own on loopback; no name is asked of the network.
 */
import dns from 'node:dns'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { format } from 'node:util'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorKind } from './log.js'

const authDir = mkdtempSync(join(tmpdir(), 'harness-auth-refresh-'))
process.env.HARNESS_AUTH_DIR = authDir
const { AuthSessionError, clearAuthSession, writeAuthSession } = await import('./authSession.js')
const { AuthSessionManager } = await import('./authRefresh.js')

const HOST = 'planted-host.test'
const SERVER_SAYS = 'planted words of the server'

const message = (said = ''): string => `Could not renew this computer's sign-in${said}. `
  + 'That is usually the SSO service having a moment, but it is also what a lapsed sign-in looks '
  + 'like here — if it keeps happening, run `harness login` to sign in again.'

let server: Server
let answer: RequestListener

beforeEach(async () => {
  server = createServer((request, response) => { request.resume(); answer(request, response) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  writeAuthSession({
    version: 1, accessToken: 'planted-access-token', refreshToken: 'planted-refresh-token', expiresAt: 1, autonomousEnv: 'prod', computerId: 'computer-1', updatedAt: 1,
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  clearAuthSession()
  server.closeAllConnections()
  if (server.listening) await new Promise((resolve) => server.close(resolve))
})

afterAll(() => {
  delete process.env.HARNESS_AUTH_DIR
  rmSync(authDir, { recursive: true, force: true })
})

const address = (host = '127.0.0.1'): string => `http://${host}:${(server.address() as AddressInfo).port}`
const json = (status: number, body: unknown): RequestListener => (_request, response) => {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

/** The error a renewal against [url] fails with. */
async function failure(url = address(), refreshTimeoutMs?: number): Promise<Error> {
  return new AuthSessionManager(url, { refreshTimeoutMs }).accessToken().then(
    () => { throw new Error('the renewal worked') },
    (error: Error) => error,
  )
}

describe('a renewal that could not be made carries its reason', () => {
  const expectUnavailable = (error: Error, reason: string, said?: string): void => {
    expect(error).toBeInstanceOf(AuthSessionError)
    expect(error).toMatchObject({ code: 'UNAVAILABLE', message: message(said) })
    // Every other line that names this error says what it said before.
    expect(errorKind(error)).toBe('AuthSessionError UNAVAILABLE')
    // As a command that fails on it prints it (lib/commandFailure.ts): what today's message says, and no more.
    const printed = format('Failed to start adapter:', error).replace(message(said), '')
    for (const planted of [HOST, '127.0.0.1', 'planted-access-token', 'planted-refresh-token', SERVER_SAYS.slice(0, 7)]) {
      expect(printed).not.toContain(planted)
    }
    expect(error).toHaveProperty('reason', reason)
  }

  it('a name that is not found', async () => {
    vi.spyOn(dns, 'lookup').mockImplementation(((host: string, _options: object, done: (error: Error) => void) => {
      setImmediate(done, Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }))
    }) as unknown as typeof dns.lookup)
    expectUnavailable(await failure(address(HOST)), 'TypeError ENOTFOUND')
  })

  it('a connection refused', async () => {
    const url = address()
    await new Promise((resolve) => server.close(resolve))
    expectUnavailable(await failure(url), 'TypeError ECONNREFUSED')
  })

  it('no answer in time', async () => {
    answer = () => {}
    expectUnavailable(await failure(address(), 50), 'TimeoutError')
  })

  it('an answer whose body does not end in time', async () => {
    answer = (_request, response) => { response.writeHead(200).write('{"success"') }
    expectUnavailable(await failure(address(), 200), 'TimeoutError')
  })

  it('an answer cut off in its body', async () => {
    answer = (_request, response) => { response.writeHead(200).write('{"success"', () => response.destroy()) }
    expectUnavailable(await failure(), 'TypeError UND_ERR_SOCKET')
  })

  it('a page in place of the answer', async () => {
    answer = (_request, response) => { response.writeHead(200).end(`${SERVER_SAYS}: sign in to this network`) }
    expectUnavailable(await failure(), 'SyntaxError')
  })

  it.each([
    ['the server\'s own refusal', json(503, { error: { code: 'AUTH_SERVICE_UNAVAILABLE', message: SERVER_SAYS } }), 'HTTP_503', ` (${SERVER_SAYS})`],
    ['a proxy\'s page with an error status', ((_request, response) => { response.writeHead(502).end(SERVER_SAYS) }) as RequestListener, 'HTTP_502', ''],
    ['a success with no token', json(200, { success: true, data: {} }), 'HTTP_200', ''],
  ])('%s, by its status', async (_name, given, reason, said) => {
    answer = given
    expectUnavailable(await failure(), reason, said)
  })
})

describe('a sign-in that is over says so by its own code', () => {
  it.each([
    ['INVALID_REFRESH', json(401, {})],
    ['INVALID_REFRESH', json(400, { error: { code: 'REFRESH_TOKEN_INVALID' } })],
    ['SIGN_IN_AGAIN', json(403, { error: { code: 'SIGN_IN_AGAIN' } })],
  ])('%s', async (code, given) => {
    answer = given
    const error = await failure()
    expect(errorKind(error)).toBe(`AuthSessionError ${code}`)
    expect(error).not.toHaveProperty('reason')
  })

  it('MISSING', async () => {
    clearAuthSession()
    const error = await failure()
    expect(errorKind(error)).toBe('AuthSessionError MISSING')
    expect(error).not.toHaveProperty('reason')
  })
})
