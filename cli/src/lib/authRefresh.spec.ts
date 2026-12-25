/**
 * Why a renewal failed, carried as the error's cause so a log can say it by its kind (gateway/upstream.ts). Against a
 * server of the test's own on loopback; no name is asked of the network.
 */
import dns from 'node:dns'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorKind } from './log.js'

const authDir = mkdtempSync(join(tmpdir(), 'harness-auth-refresh-'))
process.env.HARNESS_AUTH_DIR = authDir
const { AuthSessionError, clearAuthSession, writeAuthSession } = await import('./authSession.js')
const { AuthSessionManager } = await import('./authRefresh.js')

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
    version: 1, accessToken: 'old', refreshToken: 'refresh-1', expiresAt: 1, autonomousEnv: 'prod', computerId: 'computer-1', updatedAt: 1,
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

describe('a renewal that could not be made carries its cause', () => {
  const expectUnavailable = (error: Error, cause: string, said?: string): void => {
    expect(error).toBeInstanceOf(AuthSessionError)
    expect(error).toMatchObject({ code: 'UNAVAILABLE', message: message(said) })
    // Every other line that names this error says what it said before.
    expect(errorKind(error)).toBe('AuthSessionError UNAVAILABLE')
    expect(errorKind(error.cause)).toBe(cause)
  }

  it('a name that is not found', async () => {
    vi.spyOn(dns, 'lookup').mockImplementation(((host: string, _options: object, done: (error: Error) => void) => {
      setImmediate(done, Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }))
    }) as unknown as typeof dns.lookup)
    expectUnavailable(await failure(address('backend.test')), 'TypeError ENOTFOUND')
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
    answer = (_request, response) => { response.writeHead(200).end('<html>Sign in to this network</html>') }
    expectUnavailable(await failure(), 'SyntaxError')
  })

  it.each([
    ['the server\'s own refusal', json(503, { error: { code: 'AUTH_SERVICE_UNAVAILABLE', message: 'Try later' } }), 'HTTP_503', ' (Try later)'],
    ['a proxy\'s page with an error status', ((_request, response) => { response.writeHead(502).end('<html>') }) as RequestListener, 'HTTP_502', ''],
    ['a success with no token', json(200, { success: true, data: {} }), 'HTTP_200', ''],
  ])('%s, by its status', async (_name, given, cause, said) => {
    answer = given
    expectUnavailable(await failure(), cause, said)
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
    expect(error.cause).toBeUndefined()
  })

  it('MISSING', async () => {
    clearAuthSession()
    const error = await failure()
    expect(errorKind(error)).toBe('AuthSessionError MISSING')
    expect(error.cause).toBeUndefined()
  })
})
