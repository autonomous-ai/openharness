import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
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
  accountUsageCommand(args, { backend: url, open, print: line => out.push(line), say: line => said.push(line), waitMs: 5_000, stop: new AbortController().signal })

it('signs in as the reader, reads the list a line for each account, and signs out', async () => {
  expect(await run(['--reason', WHY, '--stopped'])).toBe(0)
  expect(calls.map(call => call.path)).toEqual(['/api/auth/authorize-native', '/api/auth/exchange', '/api/product-usage/accounts', '/api/auth/revoke'])
  expect(calls[1]!.body).toMatchObject({ code: 'one', state: 'two', tx: 'three', harnessSession: { kind: 'viewer' } })
  expect(calls[2]).toMatchObject({ authorization: 'Bearer SECRET-access', body: { reason: WHY, order: 'stopped' } })
  expect(calls[3]!.body).toEqual({ refreshToken: 'SECRET-refresh' })
  expect(out.map(line => JSON.parse(line))).toEqual([{ account: WHO, daysUsed: 3 }, { account: WHO, daysUsed: 1 }])
  expect(said.join('\n')).toContain(`--stopped --after 2026-12-01:${WHO}`)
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

it.each([[['--account', WHO]], [['--reason', WHY, '--account', '']], [['--reason', WHY, '--after', '']], [['--reason', 'because']], [['--reason', 'one@example.com stopped']], [['--reason', WHY, '--email', 'x@example.com']], [['--reason', WHY, '--account', WHO, '--stopped']], [['--reason', WHY, 'more']]])('asks nothing for %j', async args => {
  expect(await run(args)).toBe(2)
  expect(calls).toEqual([])
  expect(said.join('\n')).toContain('usage:accounts')
})

it('sends no sign-in to a backend over plain http, but for this computer\'s own', async () => {
  expect(await accountUsageCommand(['--reason', WHY], { backend: 'http://example.com', open: () => {}, print: line => out.push(line), say: line => said.push(line), waitMs: 50, stop: new AbortController().signal })).toBe(2)
  expect(said.join('\n')).toContain('https')
})

it('ends when nobody signs in', async () => {
  answers['/api/auth/authorize-native'] = () => ok({ authorizeUrl: 'https://example.com/sign-in', tx: 'three' })
  expect(await accountUsageCommand(['--reason', WHY], { backend: url, open: () => {}, print: line => out.push(line), say: line => said.push(line), waitMs: 50, stop: new AbortController().signal })).toBe(1)
  expect(calls.map(call => call.path)).toEqual(['/api/auth/authorize-native'])
})

it('opens no page that is not https or this computer\'s', async () => {
  answers['/api/auth/authorize-native'] = () => ok({ authorizeUrl: 'file:///etc/hosts', tx: 'three' })
  const opened: string[] = []
  expect(await run(['--reason', WHY], address => opened.push(address))).toBe(1)
  expect(opened).toEqual([])
})

it('ends at once when the sign-in is cancelled in the browser', async () => {
  const cancel = (address: string) => void fetch(address.replace('code=one', 'error=access_denied')).then(page => page.text())
  expect(await run(['--reason', WHY], cancel)).toBe(1)
  expect(said.join('\n')).toContain('cancelled')
  expect(calls).toHaveLength(1)
})

it('takes no one else\'s call for the browser\'s', async () => {
  const strangers = async (address: string) => {
    const { origin } = new URL(address)
    for (const path of ['//', '/callback', '/callback?code=other&state=other', '/?code=one&state=two']) expect((await fetch(origin + path)).status).toBe(400)
    await (await fetch(address)).text()
  }
  expect(await run(['--reason', WHY], address => void strangers(address))).toBe(0)
  expect(calls[1]!.body).toMatchObject({ code: 'one', state: 'two' })
})

it('reads nothing with a sign-in it could not end', async () => {
  answers['/api/auth/exchange'] = () => ok({ token: 'SECRET-sso', refreshToken: 'SECRET-sso-refresh' })
  expect(await run(['--reason', WHY])).toBe(1)
  expect(calls.map(call => call.path)).toEqual(['/api/auth/authorize-native', '/api/auth/exchange'])
  expect(said.join('\n')).not.toContain('SECRET')
})

it.each(['/api/auth/exchange', '/api/product-usage/accounts'])('stopped during %s, it still signs out', async path => {
  const stop = new AbortController(), real = answers[path]!
  answers[path] = body => { stop.abort(); return real(body) }
  expect(await accountUsageCommand(['--reason', WHY], { backend: url, open: address => void fetch(address).then(page => page.text()), print: line => out.push(line), say: line => said.push(line), waitMs: 5_000, stop: stop.signal })).toBe(1)
  expect(out).toEqual([])
  expect(calls.at(-1)).toMatchObject({ path: '/api/auth/revoke', body: { refreshToken: 'SECRET-refresh' } })
})

it('shows a backend\'s words without what a terminal would obey, and an answer that is none', async () => {
  answers['/api/product-usage/accounts'] = () => ({ status: 403, body: { success: false, error: { message: 'No\u001b[2J way' } } })
  await run(['--reason', WHY])
  expect(said.join('\n')).toContain('No')
  expect(said.join('\n')).not.toContain('\u001b')
  answers['/api/auth/authorize-native'] = () => ({ status: 502, body: [] })
  expect(await run(['--reason', WHY])).toBe(1)
  expect(said.at(-1)).toContain('502')
})

// npm passes a terminal's Ctrl-C on, so the command gets it twice.
it.skipIf(process.platform === 'win32')('Ctrl-C twice still signs out, as the command itself runs', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'usage-accounts-'))
  // A browser that opens nothing: this test is the browser.
  for (const name of ['open', 'xdg-open']) await writeFile(join(folder, name), '#!/bin/sh\n', { mode: 0o755 })
  const command = spawn(process.execPath, ['--import', 'tsx', 'src/accountUsageCommand.ts', '--reason', WHY], { cwd: fileURLToPath(new URL('../..', import.meta.url)),
    env: { ...process.env, PATH: folder, HARNESS_BACKEND_URL: url }, stdio: ['ignore', 'pipe', 'pipe'] })
  const ended = new Promise<number | null>(done => command.on('exit', done))
  answers['/api/product-usage/accounts'] = () => { command.kill('SIGINT'); return ok({ accounts: [], next: null }) }
  // The second comes while the sign-in is being ended.
  answers['/api/auth/revoke'] = () => { command.kill('SIGINT'); return ok({ revoked: true }) }
  let told = ''
  command.stderr.on('data', (chunk: Buffer) => {
    const before = told.includes('state=two')
    told += chunk.toString()
    if (!before && told.includes('state=two')) void fetch(/http:\S+/.exec(told)![0]).then(page => page.text())
  })
  expect(await ended).toBe(1)
  expect(calls.at(-1)!.path).toBe('/api/auth/revoke')
  await rm(folder, { recursive: true })
}, 30_000)
