import Fastify, { type FastifyRequest } from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const methods = vi.hoisted(() => ({ readAccount: vi.fn(), readAccountList: vi.fn() }))
const settings = vi.hoisted(() => ({ ACCOUNT_USAGE_ON: true, ACCOUNT_USAGE_READERS: new Set<string>() }))
vi.mock('../lib/accountUsageReads.js', () => methods)
vi.mock('../lib/accountUsage.js', () => ({}))
vi.mock('../lib/productUsage.js', () => ({}))
vi.mock('../config/env.js', () => ({ env: settings }))
import { accountReadLimiter, productUsageRoutes } from './productUsage.js'

const READER = 'a'.repeat(24), OTHER = 'b'.repeat(24), WHO = 'c'.repeat(24)
const reason = 'Why do new dials stop?'
let app: ReturnType<typeof Fastify>
beforeEach(async () => {
  vi.resetAllMocks()
  settings.ACCOUNT_USAGE_READERS = new Set([READER])
  accountReadLimiter.reset()
  app = Fastify({ logger: false })
  // Everybody here is an admin: that alone reads nothing.
  app.addHook('onRequest', async (req: FastifyRequest) => { if (req.headers.authorization) req.user = { sub: req.headers.authorization, role: 'admin', harnessSessionKind: req.headers['x-kind'] ?? 'viewer' } as typeof req.user })
  await app.register(productUsageRoutes)
  methods.readAccount.mockResolvedValue({ days: [], dials: [], more: false })
  methods.readAccountList.mockResolvedValue({ accounts: [], next: null })
})
afterEach(() => app.close())
const ask = (payload: unknown, authorization?: string) => app.inject({ method: 'POST', url: '/api/product-usage/accounts', headers: authorization ? { authorization } : {}, payload: payload as object })
const untouched = () => { expect(methods.readAccount).not.toHaveBeenCalled(); expect(methods.readAccountList).not.toHaveBeenCalled() }

it('answers a named reader alone: not signed in, an admin off the list and an empty list read nothing', async () => {
  expect((await ask({ reason, account: WHO })).statusCode).toBe(401)
  expect((await ask({ reason, account: WHO }, OTHER)).statusCode).toBe(403)
  settings.ACCOUNT_USAGE_READERS = new Set()
  expect((await ask({ reason, account: WHO }, READER)).statusCode).toBe(403)
  expect((await ask({ reason, order: 'recent' }, READER)).statusCode).toBe(403)
  untouched()
})

it('refuses the sign-in a reader\'s computer keeps: a reading needs one of its own', async () => {
  const kept = await app.inject({ method: 'POST', url: '/api/product-usage/accounts', headers: { authorization: READER, 'x-kind': 'computer' }, payload: { reason, account: WHO } })
  expect([kept.statusCode, kept.json().error.code]).toEqual([403, 'SIGN_IN_TO_READ'])
  untouched()
})

it('reads one account or the list, as the signed-in reader', async () => {
  expect((await ask({ reason: ` ${reason} `, account: WHO }, READER)).json().data).toEqual({ days: [], dials: [], more: false })
  expect(methods.readAccount).toHaveBeenCalledExactlyOnceWith(READER, { reason, account: WHO })
  const after = `2026-12-01:${WHO}`
  expect((await ask({ reason, order: 'stopped', after }, READER)).json().data).toEqual({ accounts: [], next: null })
  expect(methods.readAccountList).toHaveBeenCalledExactlyOnceWith(READER, { reason, order: 'stopped', after })
})

it.each([
  ['no reason', { account: WHO }], ['an empty one', { account: WHO, reason: '          ' }], ['a word', { account: WHO, reason: 'because' }], ['a long one', { account: WHO, reason: 'x'.repeat(201) }],
  ['an email in it', { account: WHO, reason: 'CANARY person@example.com stopped' }], ['a line break in it', { account: WHO, reason: 'CANARY stopped\nsecond line' }],
  ['an email for an account', { reason, account: 'CANARY@example.com' }], ['a filter for an account', { reason, account: { $ne: 'CANARY' } }], ['both', { reason, account: WHO, order: 'recent' }], ['neither', { reason }],
  ['another order', { reason, order: 'CANARY' }], ['a place that is none', { reason, order: 'recent', after: 'CANARY' }], ['a day that is none', { reason, order: 'recent', after: `2026-02-30:${WHO}` }],
  ['another reader named', { reason, account: WHO, reader: OTHER }],
])('refuses %s, and says nothing of it', async (_, payload) => {
  const answer = await ask(payload, READER)
  expect(answer.statusCode).toBe(400)
  expect(answer.body).not.toContain('CANARY')
  untouched()
})

it('sends a reader who asks too often back, and names no error', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  methods.readAccount.mockRejectedValueOnce(new Error('CANARY'))
  const down = await ask({ reason, account: WHO }, READER)
  expect([down.statusCode, down.body.includes('CANARY')]).toEqual([503, false])
  expect(said.mock.calls.flat().join()).toMatch(/\[account-usage\] a reading by account failed/)
  expect(said.mock.calls.flat().join()).not.toContain('CANARY')
  said.mockRestore()
  for (let i = 1; i < 30; i++) expect((await ask({ reason, account: WHO }, READER)).statusCode).toBe(200)
  expect((await ask({ reason, account: WHO }, READER)).statusCode).toBe(429)
})

it('has no way to change or delete by account', async () => {
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE'] as const) expect((await app.inject({ method, url: '/api/product-usage/accounts', headers: { authorization: READER } })).statusCode).toBe(404)
})
