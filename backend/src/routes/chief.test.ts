// Chief's model and voice behind the sign-in (routes/chief.ts), over real connections: a relay on 127.0.0.1, the routes on
// a port of their own, and the real token, session and sign-out code. Only Redis and Mongo are stand-ins (the day's script
// itself is tested against a real Redis in lib/chiefLimits.test.ts).
//
// Every test writes, hears and is refused in marked words. After each, none of them, nor the relay's key or address, may be
// in anything this process logged or measures.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { once } from 'node:events'
import { connect, type AddressInfo, type Socket } from 'node:net'
import type { ServerResponse } from 'node:http'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

const fakes = vi.hoisted(() => {
  const redis = new Map<string, string>()
  const ttls = new Map<string, number>()
  const sessions: Array<Record<string, unknown> & { id: string }> = []
  const state = { down: false }
  const up = () => { if (state.down) throw new Error('redis down') }
  const pick = (where: Record<string, unknown>) => sessions.find((s) => Object.entries(where).every(([k, v]) => s[k] === v)) ?? null
  const pub = {
    set: vi.fn(async (key: string, value: string, _ex: string, ttl: number) => { up(); redis.set(key, value); ttls.set(key, ttl); return 'OK' }),
    get: vi.fn(async (key: string) => { up(); return redis.get(key) ?? null }),
    mget: vi.fn(async (...keys: string[]) => { up(); return keys.map((key) => redis.get(key) ?? null) }),
    incrby: vi.fn(async (key: string, n: number) => { up(); redis.set(key, String(Number(redis.get(key) ?? 0) + n)); return Number(redis.get(key)) }),
    // lib/chiefLimits.ts TAKE_SCRIPT, the one script these routes run.
    eval: vi.fn(async (_script: string, _keys: number, key: string, amount: number, limit: number) => {
      up()
      if (Number(redis.get(key) ?? 0) + amount > limit) return 0
      redis.set(key, String(Number(redis.get(key) ?? 0) + amount))
      return 1
    }),
  }
  return {
    redis, ttls, sessions, state, pub,
    harnessSession: {
      findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => pick(where)),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const row = pick(where.id ? { id: where.id } : { refreshHash: where.refreshHash })
        if (row) Object.assign(row, data)
        return { count: row ? 1 : 0 }
      }),
    },
    user: { id: 'u1', email: 'kim@example.com', role: 'user', autonomousEnv: 'prod' },
  }
})
vi.mock('../lib/bus.js', () => ({ pub: fakes.pub }))
vi.mock('../lib/prisma.js', () => ({ prisma: { harnessSession: fakes.harnessSession } }))
vi.mock('../services/UserService.js', () => ({
  userService: { get: vi.fn(async (id: string) => (/^u\d$/.test(id) ? { ...fakes.user, id } : null)), findByEmail: vi.fn() },
  normalizeUserEmail: (email: string) => email.trim().toLowerCase(),
  isProvisionalUserEmail: () => false,
}))

import { chiefRoutes } from './chief.js'
import { env } from '../config/env.js'
import { CHARACTERS_A_DAY, MODEL_AT_ONCE, TOKENS_A_DAY } from '../lib/chiefLimits.js'
import { answerWords, endEvents, event, FakeRelay, startEvent, wordEvent } from '../lib/chiefRelay.test-support.js'
import { harnessAuthCache } from '../lib/harnessAuthCache.js'
import { revokeHarnessSession, revokeHarnessSessionById } from '../lib/harnessSession.js'
import { harnessTokenHash, newHarnessToken } from '../lib/harnessTokenFormat.js'
import { registerJsonBodyParser } from '../lib/jsonBodyParser.js'
import { metrics } from '../lib/metrics.js'
import { useSharedRateCounter } from '../lib/rateLimit.js'
import { authenticateAccessToken } from '../lib/ssoAuth.js'
import { errorHandler } from '../middlewares/errorHandler.js'
import { registerAuthMiddleware } from '../middlewares/authMiddleware.js'

const KEY = 'relay-key-ZQ7', PROMPT = 'PROMPTZQ7', ANSWER = 'ANSWERZQ7', SPOKEN = 'SPOKENZQ7', COMPLAINT = 'COMPLAINTZQ7'

let app: FastifyInstance
let relay: FakeRelay
let base: string
let written: string[] = []

beforeAll(async () => {
  relay = await FakeRelay.start()
  app = Fastify()
  app.setErrorHandler(errorHandler)
  registerJsonBodyParser(app)
  // An account service's token is a sign-in with no Harness session behind it.
  registerAuthMiddleware(app, async (token, plane, options) => (token === 'sso-token'
    ? { sub: 'u1', email: 'kim@example.com', role: 'user', autonomousEnv: 'prod' } : authenticateAccessToken(token, plane, options)))
  await app.register(chiefRoutes)
  app.get('/api/auth/me', async () => ({ success: true }))
  await app.listen({ port: 0, host: '127.0.0.1' })
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
})
afterAll(async () => { useSharedRateCounter(null); await app.close(); await relay.stop() })

beforeEach(() => {
  fakes.redis.clear(); fakes.ttls.clear(); fakes.sessions.length = 0; fakes.state.down = false
  harnessAuthCache.clear()
  // Each test has a minute of its own.
  const asks = new Map<string, number>()
  useSharedRateCounter(async (entries) => entries.map(({ key }) => { asks.set(key, (asks.get(key) ?? 0) + 1); return asks.get(key)! }))
  relay.asked.length = 0
  relay.answer = (res) => { answerWords(res, [ANSWER]) }
  env.CHIEF_RELAY_URL = relay.url
  env.CHIEF_RELAY_KEY = KEY
  written = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...line: unknown[]) => { written.push(line.map(String).join(' ')) })
  }
})
afterEach(async () => {
  vi.restoreAllMocks()
  const kept = [...written, await metrics.registry.metrics(), ...fakes.redis.keys(), ...fakes.redis.values()].join('\n')
  for (const secret of [KEY, PROMPT, ANSWER, SPOKEN, COMPLAINT, new URL(relay.url).host]) expect(kept).not.toContain(secret)
})

/** A computer signed in: its access token, its refresh token and its session. */
function signIn(kind = 'computer', id = `s${fakes.sessions.length + 1}`, userId = 'u1') {
  const token = newHarnessToken('hna_'), refreshToken = newHarnessToken('hnr_')
  fakes.sessions.push({ id, userId, kind, refreshHash: harnessTokenHash(refreshToken) })
  fakes.redis.set(`hnauth:access:${harnessTokenHash(token)}`, JSON.stringify({ sessionId: id, userId }))
  return { token, refreshToken, id }
}
const post = (path: string, token: string | undefined, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  fetch(`${base}${path}`, { method: 'POST', signal, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body) })
async function chiefToken(from = signIn()): Promise<string> {
  const answer = await post('/api/chief/token', from.token, {})
  expect(answer.status).toBe(200)
  return ((await answer.json()) as { data: { token: string } }).data.token
}
const ask = (token: string | undefined, over: Record<string, unknown> = {}, signal?: AbortSignal) =>
  post('/api/chief/v1/messages?beta=true', token, { model: 'claude-any', max_tokens: 100, stream: true, messages: [{ role: 'user', content: PROMPT }], ...over }, {}, signal)
const today = (what: string) => Number(fakes.redis.get([...fakes.redis.keys()].find((key) => key.startsWith(`chief:${what}:u1:`)) ?? '') ?? 0)
/** Something the relay's side waits for. */
function gate<T = void>() { let open!: (value: T) => void; const opened = new Promise<T>((done) => { open = done }); return { open, opened } }

describe('POST /api/chief/token', () => {
  it('gives a signed-in computer a token for 30 minutes and names the model, keeping only its digest', async () => {
    const answer = await post('/api/chief/token', signIn().token, {})
    const { data } = await answer.json() as { data: { token: string } }
    expect(data).toEqual({ token: expect.stringMatching(/^hnc_[A-Za-z0-9_-]{43}$/), expiresIn: 1_800, model: 'qwen/qwen4-35b-a3b' })
    expect(fakes.ttls.get(`hnauth:chief:${harnessTokenHash(data.token)}`)).toBe(1_800)
    expect([...fakes.redis.keys(), ...fakes.redis.values()].join()).not.toContain(data.token)
  })

  it('gives none to a phone, to a sign-in with no session to end, or to nobody', async () => {
    const phone = await post('/api/chief/token', signIn('viewer').token, {})
    expect([phone.status, (await phone.json() as any).error.code]).toEqual([403, 'COMPUTER_SESSION_REQUIRED'])
    const sso = await post('/api/chief/token', 'sso-token', {})
    expect([sso.status, (await sso.json() as any).error.code]).toEqual([403, 'COMPUTER_SESSION_REQUIRED'])
    expect((await post('/api/chief/token', undefined, {})).status).toBe(401)
  })

  it('says so when Redis cannot keep one', async () => {
    const { token } = signIn()
    await post('/api/chief/token', token, {})
    fakes.pub.set.mockRejectedValueOnce(new Error('redis down'))
    const answer = await post('/api/chief/token', token, {})
    expect([answer.status, (await answer.json() as any).error.code]).toEqual([503, 'AUTH_SERVICE_UNAVAILABLE'])
  })

  it('opens Chief\'s model and nothing else, and is never sent to the account service', async () => {
    const outside = vi.spyOn(globalThis, 'fetch')
    const token = await chiefToken()
    for (const [method, path] of [['GET', '/api/auth/me'], ['POST', '/api/chief/token'], ['POST', '/api/chief/speech']] as const) {
      const answer = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(method === 'POST' ? { body: '{"text":"hi"}' } : {}) })
      expect(answer.status, path).toBe(401)
    }
    expect(outside.mock.calls.map(([to]) => String(to)).filter((to) => !to.startsWith(base))).toEqual([])
    expect((await ask(token)).status).toBe(200)
  })
})

describe('POST /api/chief/v1/messages', () => {
  it('sends each event on as the relay makes it', async () => {
    const heard = gate()
    relay.answer = async (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(startEvent() + wordEvent(`${ANSWER} one`))
      // The second word is only made once the first was read at the computer.
      await heard.opened
      res.end(wordEvent('two') + endEvents())
    }
    const answer = await ask(await chiefToken())
    expect(answer.status).toBe(200)
    expect(answer.headers.get('content-type')).toBe('text/event-stream')
    expect(answer.headers.get('cache-control')).toBe('no-store, no-transform')
    expect(answer.headers.get('x-accel-buffering')).toBe('no')
    const reader = answer.body!.getReader(), text = new TextDecoder()
    let first = ''
    while (!first.includes('one')) first += text.decode((await reader.read()).value, { stream: true })
    heard.open()
    let rest = ''
    for (;;) { const { done, value } = await reader.read(); if (done) break; rest += text.decode(value, { stream: true }) }
    expect(first + rest).toBe(startEvent() + wordEvent(`${ANSWER} one`) + wordEvent('two') + endEvents())
  })

  it('gives the relay the conversation, our model and our key, and nothing of who asks', async () => {
    const token = await chiefToken()
    await (await post('/api/chief/v1/messages?beta=true', token, { model: 'claude-any', stream: true, metadata: { user_id: 'device_1_account_u1' }, system: 'S',
      thinking: { type: 'adaptive' }, messages: [{ role: 'user', content: PROMPT }] }, { 'anthropic-version': '2023-06-01', 'anthropic-beta': 'claude-code-20250219, mcp-client-2025-04-04,interleaved-thinking-2025-05-14,effort-2025-11-24,b-2', 'x-api-key': token, 'user-agent': 'claude-cli', cookie: 'c=1' })).text()
    const [asked] = relay.asked
    expect(asked!.method).toBe('POST')
    expect(asked!.url).toBe('/root/qwen/v1/messages')
    expect(JSON.parse(asked!.body)).toEqual({ model: 'qwen/qwen4-35b-a3b', stream: true, system: 'S', thinking: { type: 'adaptive' }, messages: [{ role: 'user', content: PROMPT }] })
    expect(asked!.headers).toMatchObject({ authorization: `Bearer ${KEY}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'claude-code-20250219,interleaved-thinking-2025-05-14,effort-2025-11-24' })
    expect(JSON.stringify(asked)).not.toMatch(new RegExp(`${token}|claude-cli|device_1|c=1|x-api-key`))
  })

  it('gives the relay no field that could be an order to it, and no content that it would fetch', async () => {
    const token = await chiefToken()
    const tools = [{ name: 'mcp__chief__decide', description: 'D', input_schema: { type: 'object' }, cache_control: { type: 'ephemeral' } }]
    const said = { max_tokens: 100, temperature: 0.7, system: [{ type: 'text', text: 'S' }], tools, tool_choice: { type: 'auto' }, output_config: { effort: 'low' },
      messages: [{ role: 'user', content: PROMPT }, { role: 'assistant', content: [{ type: 'thinking', thinking: 'T', signature: '' }, { type: 'tool_use', id: 't1', name: 'mcp__chief__decide', input: { url: 'http://10.0.0.1/' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'ok' }] }] }] }
    expect((await ask(token, { ...said, mcp_servers: [{ type: 'url', url: 'http://10.0.0.1/' }], api_base: 'http://10.0.0.1/', container: 'c' })).status).toBe(200)
    expect(JSON.parse(relay.asked[0]!.body)).toEqual({ model: 'qwen/qwen4-35b-a3b', stream: true, ...said })
    const image = { type: 'image', source: { type: 'url', url: 'http://10.0.0.1/' } }, counted = fakes.pub.eval.mock.calls.length
    for (const over of [
      { messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, image] }] },
      { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [image] }] }] },
      { system: [image] }, { messages: [null] }, { messages: [{ role: 'user', content: [null] }] }, { messages: [{ role: 'user', content: { type: 'text' } }] },
      { tools: [{ type: 'web_fetch_20250910', name: 'web_fetch' }] }, { tools: 'all' }, { tools: [null] },
    ]) {
      const answer = await ask(token, over)
      expect([JSON.stringify(over), answer.status, (await answer.json() as any).error.type]).toEqual([JSON.stringify(over), 400, 'invalid_request_error'])
    }
    expect(relay.asked).toHaveLength(1)
    // Nor is any of it of their day.
    expect(fakes.pub.eval).toHaveBeenCalledTimes(counted)
  })

  it('gives the relay no header of the format\'s that says something else', async () => {
    const token = await chiefToken()
    for (const headers of [{ 'anthropic-beta': 'web-fetch-2025-09-10', 'anthropic-version': 'http://10.0.0.1/' }, {}] as Array<Record<string, string>>) {
      expect((await post('/api/chief/v1/messages', token, { stream: true, messages: [] }, headers)).status).toBe(200)
      expect(Object.keys(relay.asked.at(-1)!.headers).filter((name) => name.startsWith('anthropic-'))).toEqual([])
    }
  })

  it('takes its token in either of the headers Claude Code sends, and no other', async () => {
    const { token: access } = signIn()
    const token = await chiefToken()
    expect((await post('/api/chief/v1/messages', undefined, { stream: true, messages: [] }, { 'x-api-key': token })).status).toBe(200)
    for (const wrong of [undefined, access, `hnc_${'A'.repeat(43)}`, 'hnc_short', 'sso-token']) {
      const answer = await ask(wrong)
      expect(answer.status, wrong).toBe(401)
      expect(await answer.json()).toEqual({ type: 'error', error: { type: 'authentication_error', message: 'Sign in to Harness again.' } })
    }
    expect(relay.asked).toHaveLength(1)
  })

  it('refuses a person who signed out at once, here and on a server that had just let them in', async () => {
    const computer = signIn(), token = await chiefToken(computer)
    expect((await ask(token)).status).toBe(200)
    // This server remembers the sign-in for 30 s; the sign-out happens on another, which only Redis and Mongo tell it of.
    expect(harnessAuthCache.get(harnessTokenHash(token))).toBeDefined()
    await revokeHarnessSession(computer.refreshToken)
    expect((await ask(token)).status).toBe(401)
    expect((await post('/api/chief/token', computer.token, {})).status).toBe(401)
    expect((await post('/api/chief/speech', computer.token, { text: SPOKEN })).status).toBe(401)

    const [lost, kept] = [signIn(), signIn()], [lostToken, keptToken] = [await chiefToken(lost), await chiefToken(kept)]
    await revokeHarnessSessionById(lost.id, 'u1')
    expect((await ask(lostToken)).status).toBe(401)
    expect((await ask(keptToken)).status).toBe(200)
  })

  it('is not a sign-out when Redis is down', async () => {
    const token = await chiefToken()
    fakes.state.down = true
    const answer = await ask(token)
    expect([answer.status, (await answer.json() as any).error.type]).toEqual([503, 'api_error'])
    expect(relay.asked).toHaveLength(0)
  })

  it('asks for nothing when the day\'s count cannot be read', async () => {
    const token = await chiefToken()
    fakes.pub.eval.mockRejectedValueOnce(new Error('redis down'))
    expect((await ask(token)).status).toBe(503)
    expect(relay.asked).toHaveLength(0)
  })

  it.each([[true, true], [false, false], [undefined, false], [1, false], ['true', false], [{}, false]])('asks for a stream where the caller says true, and else says that it wants none: %j', async (stream, asked) => {
    if (!asked) relay.answer = (res) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ content: [{ type: 'text', text: ANSWER }], usage: { input_tokens: 30, output_tokens: 4 } })) }
    expect((await ask(await chiefToken(), { stream })).status).toBe(200)
    expect(JSON.parse(relay.asked[0]!.body).stream).toBe(asked)
  })

  it('lets what was taken stand for an answer of another kind than was asked for: the relay was at work', async () => {
    const token = await chiefToken()
    relay.answer = (res) => { answerWords(res, [ANSWER]) }
    expect((await ask(token, { stream: false })).status).toBe(502)
    const taken = today('tokens')
    expect(taken).toBeGreaterThan(0)
    relay.answer = (res) => { res.writeHead(200, { 'content-type': 'text/html' }).end(COMPLAINT) }
    expect((await ask(token, { stream: false })).status).toBe(502)
    await vi.waitFor(() => expect(written.filter((line) => line.includes('"outcome":"refused","status":200'))).toHaveLength(2))
    expect(today('tokens')).toBe(2 * taken)
  })

  it('counts what an answer used in the person\'s day, a tenth for what the relay had read before', async () => {
    relay.answer = (res) => { answerWords(res, [ANSWER], { input_tokens: 400, cache_read_input_tokens: 9_000, output_tokens: 1 }, { output_tokens: 50 }) }
    await (await ask(await chiefToken())).text()
    await vi.waitFor(() => expect(today('tokens')).toBe(400 + 900 + 50))
  })

  it('lets what was taken for an answer stand when the relay does not say, and gives it back when it did nothing', async () => {
    const token = await chiefToken()
    relay.answer = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }).end(wordEvent(ANSWER) + event('message_stop')) }
    await (await ask(token)).text()
    const sent = relay.asked[0]!.body.length
    await vi.waitFor(() => expect(today('tokens')).toBe(Math.ceil(sent / 4) + 100))
    relay.answer = (res) => { res.writeHead(500).end(COMPLAINT) }
    expect((await ask(token)).status).toBe(502)
    await vi.waitFor(() => expect(today('tokens')).toBe(Math.ceil(sent / 4) + 100))
  })

  it('takes a question for what it is in any script, and for the longest answer it may have, until the relay says', async () => {
    const token = await chiefToken(), arrived = gate<ServerResponse>()
    relay.answer = (res) => { arrived.open(res) }
    const leaving = new AbortController(), letters = 100_000
    const left = ask(token, { max_tokens: 2_000, stream: false, messages: [{ role: 'user', content: '漢'.repeat(letters) }] }, leaving.signal).catch(() => 'left')
    await arrived.opened
    leaving.abort()
    expect(await left).toBe('left')
    // Three bytes each: about a token for a letter and a third.
    expect(today('tokens')).toBeGreaterThan(letters * 0.75 + 2_000)
    expect(today('tokens')).toBeLessThan(letters * 0.75 + 2_100)
    // One that names no longest may be answered with all that the model holds, and none with more.
    for (const max_tokens of [undefined, 9e15]) {
      const before = today('tokens')
      relay.answer = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }).end(wordEvent(ANSWER) + event('message_stop')) }
      await (await ask(token, { max_tokens })).text()
      expect(today('tokens') - before).toBeGreaterThan(262_144)
      expect(today('tokens') - before).toBeLessThan(262_244)
    }
  })

  it('stops for the day at its limit, in a refusal Claude Code does not try again', async () => {
    const token = await chiefToken()
    await (await ask(token)).text()
    const key = [...fakes.redis.keys()].find((k) => k.startsWith('chief:tokens:'))!
    fakes.redis.set(key, String(TOKENS_A_DAY))
    relay.asked.length = 0
    const answer = await ask(token)
    expect(answer.status).toBe(429)
    expect(answer.headers.get('x-should-retry')).toBe('false')
    const seconds = Number(answer.headers.get('retry-after'))
    expect(seconds).toBeGreaterThan(0)
    expect(seconds).toBeLessThanOrEqual(86_400)
    expect(await answer.json()).toEqual({ type: 'error', error: { type: 'rate_limit_error', message: 'Chief has read all it can today. It starts again at midnight UTC.' } })
    expect(relay.asked).toHaveLength(0)
  })

  it('answers 32 at once, asks one more to wait, and takes it as soon as one is done', async () => {
    const token = await chiefToken()
    const waiting: ServerResponse[] = [], full = gate()
    relay.answer = (res) => { waiting.push(res); if (waiting.length === MODEL_AT_ONCE) full.open() }
    const running = Array.from({ length: MODEL_AT_ONCE }, () => ask(token))
    await full.opened
    const over = await ask(token)
    expect([over.status, over.headers.get('retry-after'), (await over.json() as any).error.type]).toEqual([429, '1', 'rate_limit_error'])
    answerWords(waiting[0]!, [ANSWER])
    await (await Promise.race(running)).text()
    relay.answer = (res) => { answerWords(res, [ANSWER]) }
    await vi.waitFor(async () => expect((await ask(token)).status).toBe(200))
    for (const res of waiting.slice(1)) answerWords(res, [ANSWER])
    for (const answer of await Promise.all(running)) expect(answer.status).toBe(200)
  })

  describe('a request that does not come', () => {
    const sockets: Socket[] = []
    /** One that says it has [declares] bytes, and sends only [gives] of them. */
    const begin = (token: string, gives = 0, declares = 4 * 1024 * 1024): Promise<Socket> => new Promise((done) => {
      const socket = connect((app.server.address() as AddressInfo).port, '127.0.0.1', () => {
        socket.write(`POST /api/chief/v1/messages HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\nauthorization: Bearer ${token}\r\ncontent-length: ${declares}\r\n\r\n`)
        if (gives) socket.write(`{"messages":"${'x'.repeat(gives - 13)}`, () => done(socket))
        else done(socket)
      })
      socket.on('error', () => { /* the server let go of it */ })
      sockets.push(socket)
    })
    const tokenOf = (userId: string) => chiefToken(signIn('computer', undefined, userId))
    const places = async () => { for (let i = 0; i < 200 && [...fakes.redis.keys()].length === 0; i++) await new Promise((done) => setTimeout(done, 5)) }
    /** Once the server has read what was sent. */
    const settled = async () => { await places(); await new Promise((done) => setTimeout(done, 300)) }
    afterEach(async () => {
      vi.useRealTimers()
      const gone = sockets.map((socket) => (socket.destroyed ? undefined : once(socket, 'close')))
      for (const socket of sockets.splice(0)) socket.destroy()
      await Promise.all(gone)
      await settled()
    })

    it('takes nobody\'s room for what it only says is coming', async () => {
      const mine = await tokenOf('u1')
      for (const token of await Promise.all(['u2', 'u3'].map(tokenOf))) await Promise.all(Array.from({ length: MODEL_AT_ONCE }, () => begin(token)))
      await settled()
      expect((await ask(mine)).status).toBe(200)
    })

    it('takes what it has sent, of one person\'s part: past that they wait, and nobody else does', async () => {
      const [mine, theirs] = await Promise.all(['u1', 'u2'].map(tokenOf))
      // Four of the longest, and nearly a fifth.
      await Promise.all(Array.from({ length: 4 }, () => begin(theirs!, 4 * 1024 * 1024 - 1_000)))
      await settled()
      const late = await ask(theirs!, { messages: [{ role: 'user', content: PROMPT + 'x'.repeat(100_000) }] })
      expect([late.status, late.headers.get('retry-after'), (await late.json() as any).error.type]).toEqual([529, '2', 'overloaded_error'])
      expect((await ask(theirs!)).status).toBe(200)
      expect((await ask(mine!, { messages: [{ role: 'user', content: PROMPT + 'x'.repeat(100_000) }] })).status).toBe(200)
      // A length nobody said is found out as it comes.
      const unsaid = await fetch(`${base}/api/chief/v1/messages`, { method: 'POST', duplex: 'half', headers: { 'content-type': 'application/json', authorization: `Bearer ${theirs}` },
        body: new Blob([JSON.stringify({ messages: [{ role: 'user', content: PROMPT + 'x'.repeat(100_000) }] })]).stream() } as RequestInit)
      expect(unsaid.status).toBe(529)
      for (const socket of sockets) socket.destroy()
      await settled()
      expect((await ask(theirs!, { messages: [{ role: 'user', content: PROMPT + 'x'.repeat(100_000) }] })).status).toBe(200)
    })

    it('is over when it has not come in half a minute, and gives back its place', async () => {
      const token = await tokenOf('u1')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const slow = await Promise.all(Array.from({ length: MODEL_AT_ONCE }, () => begin(token, 1_000)))
      const closed = Promise.all(slow.map((socket) => once(socket, 'close')))
      for (let i = 0; i < 400 && vi.getTimerCount() < MODEL_AT_ONCE; i++) await new Promise((done) => setImmediate(done))
      await vi.advanceTimersByTimeAsync(29_000)
      expect(slow.some((socket) => socket.destroyed)).toBe(false)
      await vi.advanceTimersByTimeAsync(1_000)
      await closed
      vi.useRealTimers()
      await settled()
      expect((await ask(token)).status).toBe(200)
      expect(written.filter((line) => line.includes('did not arrive'))).toHaveLength(MODEL_AT_ONCE)
    })
  })

  it('holds a request as it is sent on while the relay is at work, and not as it was read too', async () => {
    setFlagsFromString('--expose_gc')
    const gc = runInNewContext('gc') as () => void
    const inUse = () => { gc(); gc(); const { heapUsed, external } = process.memoryUsage(); return (heapUsed + external) / 1024 / 1024 }
    const token = await chiefToken(), waiting: ServerResponse[] = [], full = gate(), many = 8
    // Read, each of its empty things takes about ten times what it took to say it.
    const body = JSON.stringify({ max_tokens: 100, stream: true, messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'n', input: { a: Array.from({ length: 320_000 }, () => ({})) } }] }] })
    const sent = body.length / 1024 / 1024
    await (await ask(token)).text()
    relay.answer = (res) => { waiting.push(res); if (waiting.length === many) full.open() }
    const before = inUse()
    const running = Array.from({ length: many }, () => post('/api/chief/v1/messages', token, body))
    await full.opened
    relay.asked.length = 0
    // What it is sent as and once more in the connection's own hands, and as much again for who asks, which is this process too.
    const held = inUse() - before
    for (const res of waiting) answerWords(res, [ANSWER])
    for (const answer of await Promise.all(running)) await answer.text()
    expect(held).toBeLessThan(5 * many * sent)
  }, 20_000)

  it('has room for no more than a person\'s, however short what goes on was as it came', async () => {
    const token = await chiefToken(), waiting: ServerResponse[] = [], full = gate()
    // 0.5 MB as it comes and 2.2 MB as it goes on: seven of them are a person's 16 MB.
    const grows = `{"max_tokens":100,"stream":true,"messages":[{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"n","input":{"a":[${'1e20,'.repeat(100_000)}0]}}]}]}`
    relay.answer = (res) => { waiting.push(res); if (waiting.length === 7) full.open() }
    const running = Array.from({ length: 7 }, () => post('/api/chief/v1/messages', token, grows))
    await full.opened
    const over = await post('/api/chief/v1/messages', token, grows)
    expect([over.status, over.headers.get('retry-after')]).toEqual([529, '2'])
    for (const res of waiting) answerWords(res, [ANSWER])
    for (const answer of await Promise.all(running)) expect(await answer.text()).toContain(ANSWER)
    relay.answer = (res) => { answerWords(res, [ANSWER]) }
    await vi.waitFor(async () => { expect((await post('/api/chief/v1/messages', token, grows)).status).toBe(200) })
  })

  it('refuses one that grew past the longest as it was written again', async () => {
    const token = await chiefToken(), many = `{"max_tokens":100,"stream":true,"messages":[{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"n","input":{"a":[${'1e20,'.repeat(300_000)}0]}}]}]}`
    const answer = await post('/api/chief/v1/messages', token, many)
    expect([answer.status, (await answer.json() as any).error.message]).toEqual([400, 'prompt is too long'])
    expect(relay.asked).toHaveLength(0)
    expect(today('tokens')).toBe(0)
  })

  it('stops the relay when its caller leaves, before a byte or in the middle, and counts what the relay had done', async () => {
    const token = await chiefToken()
    const leaving = new AbortController(), arrived = gate(), stopped = gate()
    relay.answer = (res) => { res.once('close', () => stopped.open()); arrived.open() }
    const before = ask(token, {}, leaving.signal).catch((error: Error) => error.name)
    await arrived.opened
    leaving.abort()
    expect(await before).toBe('AbortError')
    await stopped.opened
    const taken = Math.ceil(relay.asked[0]!.body.length / 4) + 100
    expect(today('tokens')).toBe(taken)

    const middle = new AbortController(), cutOff = gate()
    relay.answer = (res) => { res.once('close', () => cutOff.open()); res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(startEvent({ input_tokens: 5_000, output_tokens: 1 }) + wordEvent(ANSWER)) }
    const answer = await ask(token, {}, middle.signal)
    await answer.body!.getReader().read()
    middle.abort()
    await cutOff.opened
    await vi.waitFor(() => expect(today('tokens')).toBe(taken + 5_000 + 2))
    // Neither is a fault of the relay's.
    expect(written.filter((line) => line.includes('chief'))).toEqual([])
  })

  it('breaks off an answer that stopped before its end, so Claude Code asks for it again', async () => {
    relay.answer = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(startEvent() + wordEvent(ANSWER), () => res.destroy()) }
    const answer = await ask(await chiefToken())
    expect(answer.status).toBe(200)
    await expect(answer.text()).rejects.toThrow()
    expect(written.join('\n')).toMatch(/chief: the relay did not answer .*"what":"model","outcome":"cut","ms":\d+/)
  })

  it.each<[string, (res: ServerResponse) => void]>([
    ['breaks off before a word', (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); setImmediate(() => res.destroy()) }],
    ['has nothing in it', (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }).end() }],
  ])('refuses in place of an answer that %s', async (_what, answers) => {
    relay.answer = answers
    const answer = await ask(await chiefToken())
    expect([answer.status, (await answer.json() as any).error.type]).toEqual([502, 'api_error'])
    await vi.waitFor(() => expect(today('tokens')).toBe(0))
    expect(written.filter((line) => line.includes('chief'))).toHaveLength(1)
  })

  it('says in its own words that an answer failed after it began, and passes on nothing that came after', async () => {
    const token = await chiefToken(), stopped = gate()
    relay.answer = (res) => {
      res.once('close', () => stopped.open())
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(startEvent({ input_tokens: 5_000, output_tokens: 1 }) + wordEvent(ANSWER) + event('error', { error: { type: 'overloaded_error', message: COMPLAINT } }) + wordEvent(COMPLAINT))
    }
    const answer = await ask(token)
    expect(answer.status).toBe(200)
    expect(await answer.text()).toBe(startEvent({ input_tokens: 5_000, output_tokens: 1 }) + wordEvent(ANSWER) + event('error', { error: { type: 'api_error', message: 'Chief\'s model did not answer.' } }))
    await stopped.opened
    await vi.waitFor(() => expect(today('tokens')).toBe(5_000 + 2))
    expect(written.filter((line) => line.includes('"outcome":"failed"'))).toHaveLength(1)
  })

  it('breaks off an answer that ends without its end, which its caller then asks for again', async () => {
    const token = await chiefToken()
    for (const last of ['', ': words\n\n', `data: {"object":"error","message":"${COMPLAINT}"}\n\n`]) {
      relay.answer = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }).end(startEvent() + wordEvent(ANSWER) + last) }
      const answer = await ask(token)
      await expect(answer.text()).rejects.toThrow()
    }
    await vi.waitFor(() => expect(written.filter((line) => line.includes('"outcome":"cut"'))).toHaveLength(3))
  })

  it('is whole once it has its end, whatever becomes of the relay then', async () => {
    const all = startEvent() + wordEvent(ANSWER) + endEvents()
    relay.answer = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(all, () => res.destroy()) }
    expect(await (await ask(await chiefToken())).text()).toBe(all)
    await vi.waitFor(() => expect(today('tokens')).toBe(1_020))
    expect(written).toEqual([])
  })

  it.each<[string, boolean, string, string]>([
    ['a stream whose first event says so', true, 'text/event-stream', event('error', { error: { message: COMPLAINT } })],
    ['a stream of no event the format has', true, 'text/event-stream', `data: ${COMPLAINT}\n\n`],
    ['one answer in the format\'s words', false, 'application/json', JSON.stringify({ type: 'error', error: { message: COMPLAINT } })],
    ['one answer of no format', false, 'application/json', JSON.stringify({ detail: COMPLAINT })],
    ['one answer that is no answer', false, 'application/json', `{"${COMPLAINT}`],
  ])('refuses in place of a 200 that failed: %s', async (_what, stream, type, said) => {
    relay.answer = (res) => { res.writeHead(200, { 'content-type': type }).end(said) }
    const answer = await ask(await chiefToken(), { stream })
    expect([answer.status, await answer.json()]).toEqual([502, { type: 'error', error: { type: 'api_error', message: 'Chief\'s model did not answer.' } }])
    await vi.waitFor(() => expect(written.filter((line) => /"outcome":"(?:failed|cut)"/.test(line))).toHaveLength(1))
    expect(today('tokens')).toBeGreaterThan(0)
  })

  it('answers a request that is not a stream, whole', async () => {
    relay.answer = (res) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ content: [{ type: 'text', text: ANSWER }], usage: { input_tokens: 30, output_tokens: 4 } })) }
    const answer = await ask(await chiefToken(), { stream: false })
    expect((await answer.json() as any).content[0].text).toBe(ANSWER)
    await vi.waitFor(() => expect(today('tokens')).toBe(34))
  })

  it.each([
    ['too long', 400, `maximum context length is 5 tokens ${COMPLAINT}`, 400, 'invalid_request_error', 'prompt is too long', null],
    ['not taken', 400, COMPLAINT, 400, 'invalid_request_error', 'Chief\'s model could not take that request.', null],
    ['our key refused', 401, `${COMPLAINT} ${KEY}`, 502, 'api_error', 'Chief\'s model did not answer.', 'false'],
    ['our key forbidden', 403, COMPLAINT, 502, 'api_error', 'Chief\'s model did not answer.', 'false'],
    ['busy', 429, COMPLAINT, 529, 'overloaded_error', 'Chief\'s model is busy.', null],
    ['down', 500, COMPLAINT, 502, 'api_error', 'Chief\'s model did not answer.', null],
    ['moved', 302, '', 502, 'api_error', 'Chief\'s model did not answer.', null],
    ['a page of a proxy\'s', 200, `<html>${COMPLAINT}`, 502, 'api_error', 'Chief\'s model did not answer.', null],
  ] as const)('says in its own words that the relay\'s answer was %s', async (_what, status, said, answered, type, message, again) => {
    relay.answer = (res) => { res.writeHead(status, { 'content-type': 'text/html', ...(status === 302 ? { location: `${relay.url}/elsewhere` } : {}) }).end(said) }
    const answer = await ask(await chiefToken())
    expect(answer.status).toBe(answered)
    expect(await answer.json()).toEqual({ type: 'error', error: { type, message } })
    expect(answer.headers.get('x-should-retry')).toBe(again)
    expect(relay.asked).toHaveLength(1)
    // A 200 may have cost as much as any answer.
    await vi.waitFor(() => expect(today('tokens') > 0).toBe(status === 200))
    expect(written.filter((line) => line.includes('chief: the relay did not answer'))).toHaveLength(1)
  })

  it('says so when the relay cannot be reached', async () => {
    const gone = await FakeRelay.start()
    await gone.stop()
    env.CHIEF_RELAY_URL = gone.url
    expect((await ask(await chiefToken())).status).toBe(502)
    expect(written.join('\n')).toMatch(/"what":"model","outcome":"unreachable"/)
  })

  it('refuses what it cannot read, and what is too much, in the format\'s own words', async () => {
    const token = await chiefToken()
    const refused = async (body: unknown) => { const answer = await post('/api/chief/v1/messages', token, body); const { error } = await answer.json() as any; return [answer.status, error.type, error.message] }
    expect(await refused(`{"messages": ${PROMPT}`)).toEqual([400, 'invalid_request_error', 'That request could not be read.'])
    expect(await refused({ prompt: PROMPT })).toEqual([400, 'invalid_request_error', 'A request needs its messages.'])
    expect(await refused('')).toEqual([400, 'invalid_request_error', 'A request needs its messages.'])
    expect(await refused({ messages: [{ role: 'user', content: PROMPT + 'x'.repeat(4 * 1024 * 1024) }] })).toEqual([400, 'invalid_request_error', 'prompt is too long'])
    expect(relay.asked).toHaveLength(0)
    // None of them kept its place among those at once.
    for (let i = 0; i < MODEL_AT_ONCE; i++) expect((await refused(''))[0]).toBe(400)
    expect((await ask(token)).status).toBe(200)
  })

  it('gives back the place and the room of one that stands behind another on its connection, once the caller hangs up', async () => {
    const token = await chiefToken(), long = JSON.stringify({ stream: true, max_tokens: 100, messages: [{ role: 'user', content: PROMPT + 'x'.repeat(3 * 1024 * 1024) }] })
    relay.answer = () => { /* at work */ }
    relay.left = 0
    const head = (size: number): string => `POST /api/chief/v1/messages HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${token}\r\ncontent-type: application/json\r\ncontent-length: ${size}\r\n\r\n`
    const small = JSON.stringify({ stream: true, max_tokens: 100, messages: [{ role: 'user', content: PROMPT }] })
    // More of them than a person has places or room for, were any kept: 3 MB each of the 16.
    for (let n = 0; n < 8; n++) {
      relay.asked.length = 0
      const both = connect(Number(new URL(base).port), '127.0.0.1', () => { both.write(head(small.length) + small + head(long.length) + long) })
      both.on('error', () => {})
      await vi.waitFor(() => { expect(relay.asked).toHaveLength(2) }, { timeout: 5_000 })
      both.destroy()
      // And the relay is at work for nobody: its request ends with the caller.
      await vi.waitFor(() => { expect(relay.left).toBe(2 * (n + 1)) }, { timeout: 2_000 })
    }
    relay.answer = (res) => { answerWords(res, [ANSWER]) }
    expect((await post('/api/chief/v1/messages', token, long)).status).toBe(200)
    expect((await ask(token)).status).toBe(200)
  }, 30_000)

  it('refuses one that is nested without end, and says no more of it than of any other', async () => {
    const token = await chiefToken(), deep = '['.repeat(100_000) + ']'.repeat(100_000)
    for (const body of [
      `{"messages":[{"role":"assistant","content":[{"type":"tool_use","id":"t","name":"n","input":{"a":${deep}}}]}]}`,
      `{"messages":[{"role":"user","content":${deep}}]}`, `{"messages":[{"role":"user","content":"hi"}],"system":${deep}}`,
    ]) for (const path of ['messages', 'chat/completions']) {
      if (path === 'chat/completions' && body.includes('system')) continue
      const answer = await post(`/api/chief/v1/${path}`, token, body)
      expect([answer.status, (await answer.json() as any).error.type]).toEqual([400, 'invalid_request_error'])
    }
    expect(relay.asked).toHaveLength(0)
    expect(written).toEqual([])
  })

  it('has nothing else under its address, which is not a sign-in refused', async () => {
    const token = await chiefToken()
    const answer = await post('/api/chief/v1/messages/count_tokens?beta=true', token, { messages: [] })
    expect([answer.status, (await answer.json() as any).error.type]).toEqual([404, 'not_found_error'])
    expect((await fetch(`${base}/api/chief/v1/models?limit=1000`, { headers: { 'x-api-key': token } })).status).toBe(404)
    expect((await post('/api/chief/v1/messages/count_tokens', undefined, {})).status).toBe(401)
  })
})

describe('POST /api/chief/v1/chat/completions', () => {
  /** As the computer asks it (cli/src/chief/brain/reason.ts `chancesOf`). */
  const QUESTION = { model: 'claude-any', max_tokens: 1, temperature: 0, logprobs: true, top_logprobs: 12, chat_template_kwargs: { enable_thinking: false },
    messages: [{ role: 'system', content: 'S' }, { role: 'user', content: PROMPT }] }
  const askWord = (token: string | undefined, over: Record<string, unknown> = {}) => post('/api/chief/v1/chat/completions', token, { ...QUESTION, ...over }, { 'anthropic-version': '2023-06-01' })
  const word = { choices: [{ message: { role: 'assistant', content: ANSWER }, logprobs: { content: [{ token: ANSWER, logprob: -0.1, top_logprobs: [{ token: ANSWER, logprob: -0.1 }, { token: 'room', logprob: -2.4 }] }] } }],
    usage: { prompt_tokens: 900, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 800 } } }
  const says = (res: ServerResponse) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...word, id: 'chatcmpl-1', usage: { ...word.usage, total_tokens: 901 } })) }
  beforeEach(() => { relay.answer = says })

  it('gives the relay the question as it was asked, of our model and with our key, and has back what Chief reads of its answer', async () => {
    const token = await chiefToken(), answer = await askWord(token)
    expect([answer.status, await answer.json()]).toEqual([200, word])
    const [asked] = relay.asked
    expect([asked!.method, asked!.url, asked!.headers.authorization]).toEqual(['POST', '/root/qwen/v1/chat/completions', `Bearer ${KEY}`])
    expect(JSON.parse(asked!.body)).toEqual({ ...QUESTION, model: 'qwen/qwen4-35b-a3b' })
    expect(JSON.stringify(asked)).not.toContain(token)
  })

  it('is one word whatever a caller asks for, and refuses what is not of words alone', async () => {
    const token = await chiefToken()
    expect((await askWord(token, { max_tokens: 9_000, stream: true, top_logprobs: 0, tools: [{}], chat_template: '{{ x }}', chat_template_kwargs: { chat_template: '{{ x }}' } })).status).toBe(200)
    expect(JSON.parse(relay.asked[0]!.body)).toEqual({ ...QUESTION, model: 'qwen/qwen4-35b-a3b' })
    for (const messages of [undefined, 'hi', [null], [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'http://10.0.0.1/' } }] }]]) {
      const answer = await askWord(token, { messages })
      expect([JSON.stringify(messages), answer.status, (await answer.json() as any).error.type]).toEqual([JSON.stringify(messages), 400, 'invalid_request_error'])
    }
    expect(relay.asked).toHaveLength(1)
  })

  it('takes Chief\'s token alone, until the person signs out', async () => {
    const computer = signIn(), token = await chiefToken(computer)
    for (const wrong of [undefined, computer.token, 'sso-token']) expect((await askWord(wrong)).status).toBe(401)
    expect((await askWord(token)).status).toBe(200)
    await revokeHarnessSession(computer.refreshToken)
    expect((await askWord(token)).status).toBe(401)
    expect(relay.asked).toHaveLength(1)
  })

  it('is of the same day as all that the model reads, and stops with it', async () => {
    const token = await chiefToken()
    await (await askWord(token)).text()
    await vi.waitFor(() => expect(today('tokens')).toBe(100 + 80 + 1))
    fakes.redis.set([...fakes.redis.keys()].find((key) => key.startsWith('chief:tokens:'))!, String(TOKENS_A_DAY))
    const over = await askWord(token)
    expect([over.status, over.headers.get('x-should-retry')]).toEqual([429, 'false'])
    expect((await ask(token)).status).toBe(429)
    expect(relay.asked).toHaveLength(1)
  })

  it('has its place among the 32 at once', async () => {
    const token = await chiefToken(), waiting: ServerResponse[] = [], full = gate()
    relay.answer = (res) => { waiting.push(res); if (waiting.length === MODEL_AT_ONCE) full.open() }
    const running = [askWord(token), ...Array.from({ length: MODEL_AT_ONCE - 1 }, () => ask(token))]
    await full.opened
    const over = await askWord(token)
    expect([over.status, over.headers.get('retry-after')]).toEqual([429, '1'])
    for (const res of waiting) res.writeHead(500).end()
    for (const answer of await Promise.all(running)) expect(answer.status).toBe(502)
  })

  it('refuses in place of a 200 that failed', async () => {
    relay.answer = (res) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: COMPLAINT } })) }
    const answer = await askWord(await chiefToken())
    expect([answer.status, await answer.text()]).toEqual([502, expect.not.stringContaining(COMPLAINT)])
  })

  it.each([[500, 502], [401, 502], [429, 529], [400, 400]])('says in its own words that the relay answered %i, and by a name of its own in the log', async (status, answered) => {
    relay.answer = (res) => { res.writeHead(status, { 'content-type': 'application/json' }).end(COMPLAINT) }
    const answer = await askWord(await chiefToken())
    expect(answer.status).toBe(answered)
    expect(await answer.text()).not.toContain(COMPLAINT)
    expect(written.filter((line) => line.includes('"what":"word","outcome":"refused"'))).toHaveLength(1)
    await vi.waitFor(() => expect(today('tokens')).toBe(0))
  })
})

describe('POST /api/chief/speech', () => {
  const speak = (token: string | undefined, text: unknown, signal?: AbortSignal) => post('/api/chief/speech', token, { text }, {}, signal)
  const pcm = Buffer.from(Array.from({ length: 40_000 }, (_, i) => i % 251))

  it('says the words in the one voice, with the feeling that is tagged in them, streamed as it is made', async () => {
    const heard = gate()
    relay.answer = async (res) => { res.writeHead(200, { 'content-type': 'audio/pcm' }); res.write(pcm.subarray(0, 999)); await heard.opened; res.end(pcm.subarray(999)) }
    const answer = await speak(signIn().token, `  [cheerful] ${SPOKEN}. Đúng.  `)
    expect([answer.status, answer.headers.get('content-type')]).toEqual([200, 'audio/pcm'])
    const reader = answer.body!.getReader(), pieces: Uint8Array[] = [(await reader.read()).value!]
    heard.open()
    for (;;) { const { done, value } = await reader.read(); if (done) break; pieces.push(value) }
    expect(Buffer.concat(pieces).equals(pcm)).toBe(true)
    const [asked] = relay.asked
    expect(asked!.url).toBe('/root/elevenlabs/text-to-speech/bIHbv24MWmeRgasZH58o/stream?output_format=pcm_16000&enable_logging=false')
    expect(asked!.headers['xi-api-key']).toBe(KEY)
    expect(JSON.parse(asked!.body)).toEqual({ text: `[cheerful] ${SPOKEN}. Đúng.`, model_id: 'eleven_v4_turbo', voice_settings: { speed: 1.04 } })
    expect(today('characters')).toBe(`[cheerful] ${SPOKEN}. Đúng.`.length)
  })

  it('takes a phone\'s sign-in too, and nobody\'s', async () => {
    relay.answer = (res) => { res.writeHead(200, { 'content-type': 'audio/pcm' }).end(pcm) }
    expect((await speak(signIn('viewer').token, SPOKEN)).status).toBe(200)
    expect((await speak(undefined, SPOKEN)).status).toBe(401)
  })

  it('refuses nothing to say and too much, and asks the voice for neither', async () => {
    const { token } = signIn()
    for (const text of ['', '   ', 7, undefined, SPOKEN + 'x'.repeat(1_000)]) expect((await speak(token, text)).status).toBe(400)
    expect((await speak(token, 'x'.repeat(9_000))).status).toBe(413)
    expect(relay.asked).toHaveLength(0)
  })

  it('counts the letters of a day, gives back those never said, and stops at the limit', async () => {
    const { token } = signIn()
    relay.answer = (res) => { res.writeHead(422).end(COMPLAINT) }
    const failed = await speak(token, SPOKEN)
    expect([failed.status, (await failed.json() as any).error]).toEqual([502, { code: 'SPEECH_FAILED', message: 'Chief\'s voice did not answer' }])
    await vi.waitFor(() => expect(today('characters')).toBe(0))
    relay.answer = (res) => { res.writeHead(200, { 'content-type': 'audio/pcm' }).end(pcm) }
    await (await speak(token, SPOKEN)).arrayBuffer()
    fakes.redis.set([...fakes.redis.keys()].find((key) => key.startsWith('chief:characters:'))!, String(CHARACTERS_A_DAY - 3))
    const over = await speak(token, SPOKEN)
    expect([over.status, (await over.json() as any).error.code]).toEqual([429, 'DAILY_SPEECH_LIMIT'])
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await speak(token, 'Yes')).status).toBe(200)
  })

  it('says four things at once and no more', async () => {
    const { token } = signIn()
    const waiting: ServerResponse[] = [], full = gate()
    relay.answer = (res) => { waiting.push(res); if (waiting.length === 4) full.open() }
    const four = Array.from({ length: 4 }, () => speak(token, SPOKEN))
    await full.opened
    const fifth = await speak(token, SPOKEN)
    expect([fifth.status, (await fifth.json() as any).error.code]).toEqual([429, 'SPEECH_BUSY'])
    for (const res of waiting) res.writeHead(200, { 'content-type': 'audio/pcm' }).end(pcm)
    for (const answer of await Promise.all(four)) expect(answer.status).toBe(200)
  })

  it('breaks off a sound that stopped before its end, so it is not taken for the whole', async () => {
    relay.answer = (res) => { res.writeHead(200, { 'content-type': 'audio/pcm' }); res.write(pcm, () => res.destroy()) }
    const answer = await speak(signIn().token, SPOKEN)
    await expect(answer.arrayBuffer()).rejects.toThrow()
    expect(written.join('\n')).toMatch(/"what":"speech","outcome":"cut"/)
  })

  it('never passes on a page as sound', async () => {
    relay.answer = (res) => { res.writeHead(200, { 'content-type': 'text/html' }).end(COMPLAINT) }
    expect((await speak(signIn().token, SPOKEN)).status).toBe(502)
  })
})

describe('a server with no relay', () => {
  it.each(['CHIEF_RELAY_URL', 'CHIEF_RELAY_KEY'] as const)('says that Chief is not set up without %s', async (name) => {
    const computer = signIn(), token = await chiefToken(computer)
    env[name] = ''
    const refused = async (answer: Response) => [answer.status, (await answer.json() as any).error.code ?? answer.headers.get('x-should-retry')]
    expect(await refused(await post('/api/chief/token', computer.token, {}))).toEqual([503, 'CHIEF_NOT_CONFIGURED'])
    expect(await refused(await post('/api/chief/speech', computer.token, { text: SPOKEN }))).toEqual([503, 'CHIEF_NOT_CONFIGURED'])
    expect(await refused(await ask(token))).toEqual([503, 'false'])
    expect(relay.asked).toHaveLength(0)
  })
})

describe('what is measured', () => {
  it('is counts and times, for everyone together', async () => {
    const token = await chiefToken()
    await (await ask(token)).text()
    relay.answer = (res) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [] })) }
    await (await post('/api/chief/v1/chat/completions', token, { messages: [{ role: 'user', content: PROMPT }] })).text()
    await vi.waitFor(async () => {
      const text = await metrics.registry.metrics()
      // The person waits for one word, and for no more than that: its time is not lost among the answers'.
      expect(text).toMatch(/chief_first_byte_seconds_count\{what="word"\} \d+/)
      expect(text).toMatch(/chief_answers_total\{what="model",outcome="ok"\} \d+/)
      expect(text).toMatch(/chief_first_byte_seconds_count\{what="model"\} \d+/)
      expect(text).toMatch(/chief_used_total\{unit="input"\} \d+/)
      expect(text.split('\n').filter((line) => line.startsWith('chief_') && line.includes('u1'))).toEqual([])
    })
  })
})
