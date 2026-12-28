import { createServer, type IncomingMessage, type Server } from 'node:http'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { accountUsageCommand } from './accountUsageCommand.js'

const WHO = 'c'.repeat(24), WHY = 'Why do new dials stop?'
let server: Server, url: string, calls: Array<{ path: string; authorization?: string; body: Record<string, unknown> }>
let answers: Record<string, (body: Record<string, unknown>) => { status?: number; body: object }>
let out: string[], said: string[]
const ok = (data: object) => ({ body: { success: true, data } })

beforeEach(async () => {
  calls = []; out = []; said = []
  answers = {
    '/api/auth/authorize-native': body => ok({ authorizeUrl: `${body.redirectUri as string}?code=one&state=two`, tx: 'three' }),
    '/api/auth/exchange': () => ok({ token: 'SECRET-access', refreshToken: 'SECRET-refresh', harnessSession: true }),
    '/api/auth/revoke': () => ok({ revoked: true }),
    '/api/product-usage/accounts': body => ok(body.account ? { days: [], dials: [], more: false } : { accounts: [{ account: WHO, daysUsed: 3 }, { account: WHO, daysUsed: 1 }], next: `2026-12-01:${WHO}` }),
  }
  server = createServer((req: IncomingMessage, res) => {
    let text = ''
    req.on('data', chunk => { text += chunk })
    req.on('end', () => {
      const path = req.url!, body = JSON.parse(text) as Record<string, unknown>
      calls.push({ path, authorization: req.headers.authorization, body })
      const answer = answers[path]!(body)
      res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body))
    })
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterEach(async () => { server.closeAllConnections(); await new Promise(done => server.close(done)) })
/** The browser: it follows the sign-in page back to the command. */
const run = (args: string[], open: (address: string) => void = address => void fetch(address).then(page => page.text())) =>
  accountUsageCommand(args, { backend: url, open, print: line => out.push(line), say: line => said.push(line), waitMs: 5_000 })

it('signs in as the reader, reads the list a line for each account, and signs out', async () => {
  expect(await run(['--reason', WHY, '--stopped'])).toBe(0)
  expect(calls.map(call => call.path)).toEqual(['/api/auth/authorize-native', '/api/auth/exchange', '/api/product-usage/accounts', '/api/auth/revoke'])
  expect(calls[1]!.body).toMatchObject({ code: 'one', state: 'two', tx: 'three', harnessSession: { kind: 'viewer' } })
  expect(calls[2]).toMatchObject({ authorization: 'Bearer SECRET-access', body: { reason: WHY, order: 'stopped' } })
  expect(calls[3]!.body).toEqual({ refreshToken: 'SECRET-refresh' })
  expect(out.map(line => JSON.parse(line))).toEqual([{ account: WHO, daysUsed: 3 }, { account: WHO, daysUsed: 1 }])
  expect(said.join('\n')).toContain(`--after 2026-12-01:${WHO}`)
  expect([...out, ...said].join('\n')).not.toContain('SECRET')
})

it('reads one account, and the list from where it ended', async () => {
  expect(await run(['--reason', WHY, '--account', WHO])).toBe(0)
  expect(calls[2]!.body).toEqual({ reason: WHY, account: WHO })
  expect(JSON.parse(out.join('\n'))).toEqual({ days: [], dials: [], more: false })
  calls = []
  await run(['--reason', WHY, '--after', `2026-12-01:${WHO}`])
  expect(calls[2]!.body).toEqual({ reason: WHY, order: 'recent', after: `2026-12-01:${WHO}` })
})

it('says why it read nothing, and still signs out', async () => {
  answers['/api/product-usage/accounts'] = () => ({ status: 403, body: { success: false, error: { code: 'NOT_A_READER', message: 'This account may not read counts by account' } } })
  expect(await run(['--reason', WHY])).toBe(1)
  expect(out).toEqual([])
  expect(said.join('\n')).toContain('This account may not read counts by account')
  expect(calls.at(-1)!.path).toBe('/api/auth/revoke')
})

it.each([[['--account', WHO]], [['--reason', WHY, '--email', 'x@example.com']], [['--reason', WHY, '--account', WHO, '--stopped']], [['--reason', WHY, 'more']]])('asks nothing for %j', async args => {
  expect(await run(args)).toBe(2)
  expect(calls).toEqual([])
  expect(said.join('\n')).toContain('usage:accounts')
})

it('sends no sign-in to a backend over plain http, but for this computer\'s own', async () => {
  expect(await accountUsageCommand(['--reason', WHY], { backend: 'http://example.com', open: () => {}, print: line => out.push(line), say: line => said.push(line), waitMs: 50 })).toBe(2)
  expect(said.join('\n')).toContain('https')
})

it('ends when nobody signs in', async () => {
  answers['/api/auth/authorize-native'] = () => ok({ authorizeUrl: 'https://example.com/sign-in', tx: 'three' })
  expect(await accountUsageCommand(['--reason', WHY], { backend: url, open: () => {}, print: line => out.push(line), say: line => said.push(line), waitMs: 50 })).toBe(1)
  expect(calls.map(call => call.path)).toEqual(['/api/auth/authorize-native'])
})

it('opens no page that is not https or this computer\'s', async () => {
  answers['/api/auth/authorize-native'] = () => ok({ authorizeUrl: 'file:///etc/hosts', tx: 'three' })
  const opened: string[] = []
  expect(await run(['--reason', WHY], address => opened.push(address))).toBe(1)
  expect(opened).toEqual([])
})
