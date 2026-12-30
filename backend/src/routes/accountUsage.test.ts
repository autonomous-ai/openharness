import Fastify, { type FastifyRequest } from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const methods = vi.hoisted(() => ({ acceptAccountDays: vi.fn(), accountUsageOf: vi.fn() }))
const settings = vi.hoisted(() => ({ ACCOUNT_USAGE_ON: true }))
vi.mock('../lib/accountUsage.js', () => methods)
vi.mock('../lib/productUsage.js', () => ({ productUsageChoice: async () => ({ enabled: true, revision: 3 }), setProductUsageChoice: async () => ({ enabled: false, revision: 4 }) }))
vi.mock('../config/env.js', () => ({ env: settings }))
import { VOICE_LANGS } from '../lib/deepgram.js'
import { ACCOUNT_DIAL_COUNTS, ACCOUNT_VOICE_LANGS, DIAL_OTHER_APPS, DIAL_USAGE_ENGINES, DIAL_USAGE_HOSTS } from '../types/dialUsage.js'
import { accountDaysLimiter, ownDaysLimiter, productUsageRoutes } from './productUsage.js'

let app: ReturnType<typeof Fastify>
beforeEach(async () => {
  vi.resetAllMocks()
  settings.ACCOUNT_USAGE_ON = true
  accountDaysLimiter.reset(); ownDaysLimiter.reset()
  app = Fastify({ logger: false })
  app.addHook('onRequest', async (req: FastifyRequest) => { if (req.headers.authorization === 'fixture') req.user = { sub: 'account' } as typeof req.user })
  await app.register(productUsageRoutes)
  methods.acceptAccountDays.mockResolvedValue({ accepted: true, from: '2026-12-01', taken: ['2026-12-20'] })
})
afterEach(() => app.close())

const ID = '00aa11bb22cc33dd'
const dial = { board: 'pro', firmware: '0.1.61', counts: { connected: 1, voice_delivered: 2, voice_lang_vi: 2 } }
const day = { day: '2026-12-20', system: 'macos', cli: '0.9.0', turns: 2, dials: { [ID]: dial }, agents: { claude: { iterm: 2 } } }
const good = { schemaVersion: 1, revision: 0, machineId: 'a'.repeat(32), days: [day] }
const submit = (payload: unknown, authorization = 'fixture') => app.inject({ method: 'POST', url: '/api/product-usage/days', headers: { authorization }, payload: payload as object })
const taken = () => methods.acceptAccountDays.mock.calls.at(-1)![1].days[0]
const withDay = (change: object) => ({ ...good, days: [{ ...day, ...change }] })
const withDial = (change: object) => withDay({ dials: { [ID]: { ...dial, ...change } } })

it('takes days for the signed-in account alone', async () => {
  expect((await submit(good, 'nobody')).statusCode).toBe(401)
  const answer = await submit(good)
  expect(answer.statusCode).toBe(200)
  expect(answer.json().data).toEqual({ accepted: true, from: '2026-12-01', taken: ['2026-12-20'] })
  expect(methods.acceptAccountDays).toHaveBeenCalledExactlyOnceWith('account', { revision: 0, machineId: good.machineId, days: [day] })
})

it('takes no days too: a computer\'s first word that it has the new words', async () => {
  expect((await submit({ ...good, days: [] })).statusCode).toBe(200)
})

it.each([
  ['a field of its own', { ...good, email: 'CANARY' }], ['another in a day', withDay({ folder: 'CANARY' })], ['another in a dial', withDial({ serial: 'CANARY' })],
  ['an address for an id', withDay({ dials: { 'AA:BB:CC:CANARY': dial } })], ['a text for a number', withDial({ counts: { connected: 1, rings: 'CANARY' } })],
  ['a negative number', withDial({ counts: { rings: -1 } })], ['a part', withDial({ counts: { rings: 1.5 } })], ['too large', withDial({ counts: { rings: 100_001 } })],
  ['a flag over 1', withDial({ counts: { connected: 2 } })], ['a text for a name behind Other', withDay({ others: { ssh: 'CANARY' } })], ['turns past the ranges', withDay({ turns: 4 })], ['a day that is none', withDay({ day: '2026-02-30' })],
  ['five dials', withDay({ dials: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`${i}`.padStart(16, '0'), dial])) })],
  ['fifteen days', { ...good, days: Array.from({ length: 15 }, () => day) }], ['one day twice', { ...good, days: [day, day] }],
  ['no computer', { ...good, machineId: '' }], ['no body', 'CANARY'],
])('refuses %s, and says nothing of it', async (_, payload) => {
  const answer = await submit(payload)
  expect(answer.statusCode).toBeGreaterThanOrEqual(400)
  expect(answer.statusCode).toBeLessThan(500)
  expect(answer.body).not.toContain('CANARY')
  expect(methods.acceptAccountDays).not.toHaveBeenCalled()
})

it('drops a name it does not know and keeps the rest', async () => {
  const answer = await submit(withDay({ agents: { claude: { iterm: 2, CANARY: 1 }, CANARY: { iterm: 1 } }, dials: { [ID]: { ...dial, counts: { ...dial.counts, CANARY: 4 } } } }))
  expect(answer.statusCode).toBe(200)
  expect(taken()).toEqual(day)
})

// #6454: the backend takes the names before any CLI sends them.
it.each(['crash', 'sleep', 'power', 'restart', 'link'])('takes disconnects by the cause %s', async (cause) => {
  const counts = { disconnects: 3, [`disconnected_${cause}`]: 2 }
  expect((await submit(withDay({ dials: { [ID]: { ...dial, counts } } }))).statusCode).toBe(200)
  expect(taken()).toEqual({ ...day, dials: { [ID]: { ...dial, counts } } })
})

// #6463: before any CLI sends them, and an older one never does.
it('takes the names behind the Other page, drops one it does not know, and leaves out what was not sent', async () => {
  const others = { program: 3, ssh: 1, background: 2 }
  expect((await submit(withDay({ others: { ...others, 'com.example.CANARY': 1 } }))).statusCode).toBe(200)
  expect(taken()).toEqual({ ...day, others })
  expect((await submit(good)).statusCode).toBe(200)
  expect(taken()).not.toHaveProperty('others')
})

it('keeps a board, system or release outside the lists as other or unknown, never as it came', async () => {
  await submit(withDay({ system: 'CANARY', cli: '0.9.0-CANARY', dials: { [ID]: { ...dial, board: 'CANARY', firmware: 'CANARY' } } }))
  expect(taken()).toEqual({ ...day, system: 'other', cli: 'unknown', dials: { [ID]: { ...dial, board: 'other', firmware: 'unknown' } } })
})

it('takes the fullest day there can be', async () => {
  const counts = Object.fromEntries(ACCOUNT_DIAL_COUNTS.map(name => [name, 1]))
  const full = withDay({ dials: Object.fromEntries([0, 1, 2, 3].map(i => [`${i}`.padStart(16, '0'), { ...dial, earlier: true, counts }])),
    agents: Object.fromEntries(DIAL_USAGE_ENGINES.map(engine => [engine, Object.fromEntries(DIAL_USAGE_HOSTS.map(host => [host, 1]))])),
    others: Object.fromEntries(DIAL_OTHER_APPS.map(name => [name, 100_000])) })
  expect((await submit(full)).statusCode).toBe(200)
})

it('sends a computer back later when busy, and names no error', async () => {
  let go = () => {}
  methods.acceptAccountDays.mockImplementation(() => new Promise(resolve => { const before = go; go = () => { before(); resolve({ accepted: false, reason: 'OFF' }) } }))
  const held = Array.from({ length: 8 }, () => submit(good))
  await vi.waitFor(() => expect(methods.acceptAccountDays).toHaveBeenCalledTimes(8))
  const busy = await submit(good)
  expect(busy.statusCode).toBe(429)
  expect(Number(busy.headers['retry-after'])).toBeGreaterThanOrEqual(30)
  go(); await Promise.all(held)
  methods.acceptAccountDays.mockRejectedValueOnce(Object.assign(new Error('CANARY'), { code: 'P2034' }))
  expect((await submit(good)).statusCode).toBe(429)
  methods.acceptAccountDays.mockRejectedValueOnce(new Error('CANARY'))
  const down = await submit(good)
  expect(down.statusCode).toBe(503)
  expect(down.body).not.toContain('CANARY')
})

it('one account asking too often is sent back alone', async () => {
  const from = (sub: string) => { app.addHook('preHandler', async (req: FastifyRequest) => { if (req.headers['x-as'] === sub) req.user = { sub } as typeof req.user }) }
  await app.close(); app = Fastify({ logger: false }); from('one'); from('two'); await app.register(productUsageRoutes)
  const ask = async (sub: string, method: 'POST' | 'GET') => (await app.inject({ method, url: '/api/product-usage/days', headers: { 'x-as': sub }, ...method === 'POST' ? { payload: good } : {} })).statusCode
  methods.accountUsageOf.mockResolvedValue({ days: [], dials: [], more: false })
  for (const [method, allowed] of [['POST', 60], ['GET', 20]] as const) {
    for (let i = 0; i < allowed; i++) expect(await ask('one', method)).toBe(200)
    expect(await ask('one', method)).toBe(429)
    expect(await ask('two', method)).toBe(200)
  }
})

it('answers few people their rows at the same moment, and the others a little later', async () => {
  const ends: Array<() => void> = []
  methods.accountUsageOf.mockImplementation(() => new Promise(resolve => ends.push(() => resolve({ days: [], dials: [], more: false }))))
  const ask = () => app.inject({ method: 'GET', url: '/api/product-usage/days', headers: { authorization: 'fixture' } })
  const waiting = Array.from({ length: 4 }, ask)
  await vi.waitFor(() => expect(ends).toHaveLength(4))
  const late = await ask()
  expect([late.statusCode, Number(late.headers['retry-after']) > 0]).toEqual([429, true])
  for (const end of ends) end()
  expect((await Promise.all(waiting)).map(({ statusCode }) => statusCode)).toEqual([200, 200, 200, 200])
})

it('answers a person their own rows alone', async () => {
  methods.accountUsageOf.mockResolvedValue({ days: [], dials: [] })
  expect((await app.inject({ url: '/api/product-usage/days' })).statusCode).toBe(401)
  const own = await app.inject({ url: '/api/product-usage/days?userId=other', headers: { authorization: 'fixture' } })
  expect(own.json().data).toEqual({ days: [], dials: [] })
  expect(methods.accountUsageOf).toHaveBeenCalledExactlyOnceWith('account')
})

it('says in the settings that counts by account are on, and nothing of them when off', async () => {
  const read = async () => (await app.inject({ url: '/api/product-usage/settings', headers: { authorization: 'fixture' } })).json().data
  expect(await read()).toEqual({ enabled: true, revision: 3, accountUsage: true })
  settings.ACCOUNT_USAGE_ON = false
  expect(await read()).toEqual({ enabled: true, revision: 3 })
})

it('has a name for every language the dial\'s voice is heard in', () => {
  expect(ACCOUNT_VOICE_LANGS).toEqual([...VOICE_LANGS, 'other', 'unknown'])
})
