// A person's own decision model behind their sign-in (routes/chiefDecide.ts, lib/decideServer.ts), over real connections: the routes on a port of their
// own, GPU servers that ask them for work as the real one does (devices/harness-pro/training/serve.py), and two pods between which only Redis stands.
//
// Everybody's words are marked. After each test none of them may be in anything that was logged, measured or kept.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from 'node:crypto'
import { connect, type AddressInfo } from 'node:net'
import { gunzipSync, gzipSync } from 'node:zlib'

const fakes = vi.hoisted(() => {
  const kept = new Map<string, string>(), sets = new Map<string, Set<string>>(), listens = new Map<string, Set<(msg: unknown) => void>>(), told: string[] = [], homes = new Map<string, string>()
  const state = { down: false }
  const subscribe = async (channel: string, cb: (msg: unknown) => void) => {
    const all = listens.get(channel) ?? new Set()
    listens.set(channel, all.add(cb))
    return () => { all.delete(cb); if (!all.size) listens.delete(channel) }
  }
  // As Redis hands it on: later, and parsed anew by each.
  const publish = async (channel: string, msg: unknown) => {
    if (state.down) return 0
    const text = JSON.stringify(msg), all = [...listens.get(channel) ?? []]
    told.push(channel)
    for (const cb of all) queueMicrotask(() => cb(JSON.parse(text)))
    return all.length
  }
  return {
    kept, sets, listens, told, homes, state,
    pub: {
      set: vi.fn(async (key: string, value: string, ...how: unknown[]) => {
        if (state.down) throw new Error('redis down')
        if (how.includes('NX') && kept.has(key)) return null
        kept.set(key, value)
        return 'OK'
      }),
      mget: vi.fn(async (keys: string[]) => {
        if (state.down) throw new Error('redis down')
        return keys.map((key) => kept.get(key) ?? null)
      }),
      // A place on the server with the most room (lib/decideServer.test.ts has the script itself, on a real Redis).
      eval: vi.fn(async (_script: string, count: number, ...args: Array<string | number>) => {
        if (state.down) throw new Error('redis down')
        let best = 0, most = 0
        args.slice(0, count).forEach((key, place) => {
          const [at = 0, room = 0] = (kept.get(String(key)) ?? '').split(' ').map(Number)
          if (at > Number(args[count]) && room > most) { best = place + 1; most = room }
        })
        if (best) kept.set(String(args[best - 1]), `${kept.get(String(args[best - 1]))!.split(' ')[0]} ${most - 1}`)
        return best
      }),
      sadd: vi.fn(async (key: string, member: string) => { sets.set(key, new Set([...sets.get(key) ?? [], member])) }),
      pexpire: vi.fn(async () => 1),
      srandmember: vi.fn(async (key: string, most: number) => [...sets.get(key) ?? []].slice(0, most)),
      srem: vi.fn(async (key: string, member: string) => (sets.get(key)?.delete(member) ? 1 : 0)),
    },
    subscribeDecideWork: (server: string, cb: (msg: unknown) => void) => subscribe(`work:${server}`, cb),
    publishDecideWork: (server: string, msg: unknown) => publish(`work:${server}`, msg),
    subscribeDecideAnswer: (id: string, cb: (msg: unknown) => void) => subscribe(id, cb),
    publishDecideAnswer: (id: string, msg: unknown) => publish(id, msg),
  }
})
vi.mock('../lib/bus.js', () => fakes)
vi.mock('../lib/prisma.js', () => ({ prisma: { user: {
  findUnique: vi.fn(async ({ where: { id } }: { where: { id: string } }) => ({ decideServer: fakes.homes.get(id) ?? null })),
  updateMany: vi.fn(async ({ where: { id }, data: { decideServer } }: { where: { id: string }; data: { decideServer: string } }) => { fakes.homes.set(id, decideServer); return { count: 1 } }),
} } }))

import { env } from '../config/env.js'
import { decideServers } from '../lib/decideKeys.js'
import { askDecide, forgetDecide, nextWork, personOf, roomiest, type Work } from '../lib/decideServer.js'
import { registerJsonBodyParser } from '../lib/jsonBodyParser.js'
import { metrics } from '../lib/metrics.js'
import { useSharedRateCounter } from '../lib/rateLimit.js'
import { useSharedVoiceSlots } from '../lib/voiceSlots.js'
import { FakeSlotStore } from '../lib/voiceSlots.test-support.js'
import { SsoAuthError } from '../lib/ssoAuth.js'
import { errorHandler } from '../middlewares/errorHandler.js'
import { registerAuthMiddleware } from '../middlewares/authMiddleware.js'
import { chiefDecideRoutes } from './chiefDecide.js'

const WORDS = 'WORDSZQ7', SAID = 'SAIDZQ7'
const real = env.CHIEF_DECIDE_SERVERS
const pair = () => generateKeyPairSync('ec', { namedCurve: 'P-256' })
const keys: Record<string, ReturnType<typeof pair>> = { 'gpu-1': pair(), 'gpu-2': pair(), 'gpu-3': pair() }
const entry = (name: string, { publicKey }: { publicKey: KeyObject }): string => `${name}=${publicKey.export({ format: 'der', type: 'spki' }).toString('base64')}`
const listed = (...names: string[]): ReadonlyMap<string, KeyObject> => decideServers(names.map((name) => entry(name, keys[name]!)).join(','))!
const packed = (what: object): Buffer => gzipSync(JSON.stringify(what))

let pods: Array<{ app: FastifyInstance; url: string }>
let written: string[]
/** The servers' requests that wait, ended with the test. */
let line: AbortController

async function pod(): Promise<{ app: FastifyInstance; url: string }> {
  const app = Fastify()
  app.setErrorHandler(errorHandler)
  registerJsonBodyParser(app)
  registerAuthMiddleware(app, async (token) => {
    if (!/^(kim|noa|lee|max|ann)$/.test(token)) throw new SsoAuthError('no', 'INVALID_TOKEN')
    return { sub: `account-${token}`, email: `${token}@example.com`, role: 'user', autonomousEnv: 'prod' }
  })
  await app.register(chiefDecideRoutes, { bodyMs: 1_000 })
  await app.listen({ port: 0, host: '127.0.0.1' })
  return { app, url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}` }
}

const signed = (path: string, { as = 'gpu-1', key = keys[as]!.privateKey, at = Date.now(), once = randomUUID() }: { as?: string; key?: KeyObject; at?: number; once?: string } = {}): Record<string, string> =>
  ({ 'x-harness-signed': `${as}.${at}.${once}.${sign('sha256', Buffer.from(`chief-decide ${as} ${at} ${once} ${path}`), key).toString('base64')}` })
const WORK = '/api/chief/decide/work'
const takes = async (on = 0, { as = 'gpu-1', room = 9 }: { as?: string; room?: number } = {}): Promise<Work[]> => {
  const answer = await fetch(`${pods[on]!.url}${WORK}`, { method: 'POST', headers: { 'content-type': 'application/json', ...signed(WORK, { as }) }, body: JSON.stringify({ room }), signal: line.signal })
  expect(answer.status).toBe(200)
  return ((await answer.json()) as { data: { work: Work[] } }).data.work
}
/** A server that waits for work, and is known to: whoever asks now finds it. */
const isThere = async (as = 'gpu-1', room = 9, on = 0): Promise<{ work: Promise<Work[]> }> => {
  const before = fakes.kept.get(`chief-decide:heard:${as}`), work = takes(on, { as, room })
  await waits(() => fakes.kept.get(`chief-decide:heard:${as}`) !== before)
  return { work }
}
const lives = (who: string, on: string): void => { fakes.homes.set(`account-${who}`, on) }
const says = async (id: string, status: number, said: object, on = 0, as = 'gpu-1'): Promise<Response> => {
  const path = `${WORK}/${id}`
  return fetch(`${pods[on]!.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...signed(path, { as }) }, body: JSON.stringify({ status, said }) })
}
const asks = (what: string, { who = 'kim', on = 0, method = 'GET', body, signal }: { who?: string; on?: number; method?: string; body?: Buffer | string; signal?: AbortSignal } = {}): Promise<Response> =>
  fetch(`${pods[on]!.url}/api/chief/decide/${what}`, { method, signal, headers: { authorization: `Bearer ${who}`, ...(body && { 'content-type': 'application/gzip' }) }, ...(body && { body: new Uint8Array(Buffer.from(body as Buffer)) }) })
/** The status of a request that says how long its body is and has sent none of it yet. */
const begins = (what: string, method: string, size: number, who = 'kim'): Promise<number> => new Promise((done, fail) => {
  const to = connect(Number(new URL(pods[0]!.url).port), '127.0.0.1', () => {
    to.write(`${method} /api/chief/decide/${what} HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${who}\r\ncontent-type: application/gzip\r\ncontent-length: ${size}\r\n\r\n`)
  })
  to.once('data', (head) => { done(Number(/^HTTP\/1\.1 (\d+)/.exec(head.toString())?.[1])); to.destroy() })
  to.once('error', fail)
  to.setTimeout(3_000, () => { fail(new Error('no answer before its body came')); to.destroy() })
})
const waits = async (what: () => boolean): Promise<void> => { await vi.waitFor(() => { expect(what()).toBe(true) }, { timeout: 2_000, interval: 5 }) }

beforeAll(async () => { pods = [await pod(), await pod()] })
afterAll(async () => { useSharedRateCounter(null); env.CHIEF_DECIDE_SERVERS = real; for (const { app } of pods) await app.close() })
beforeEach(() => {
  fakes.kept.clear(); fakes.sets.clear(); fakes.homes.clear(); fakes.told.length = 0; fakes.state.down = false
  env.CHIEF_DECIDE_SERVERS = listed('gpu-1', 'gpu-2')
  // Both were heard of an hour ago, and one of them has these two.
  for (const server of ['gpu-1', 'gpu-2']) fakes.kept.set(`chief-decide:heard:${server}`, `${Date.now() - 3_600_000} 9`)
  for (const who of ['kim', 'noa']) lives(who, 'gpu-1')
  line = new AbortController()
  const counts = new Map<string, number>()
  useSharedRateCounter(async (entries) => entries.map(({ key }) => { counts.set(key, (counts.get(key) ?? 0) + 1); return counts.get(key)! }))
  written = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...words: unknown[]) => { written.push(words.map(String).join(' ')) })
  }
})
afterEach(async () => {
  line.abort()
  vi.restoreAllMocks()
  await waits(() => fakes.listens.size === 0)
  const all = [...written, await metrics.registry.metrics(), ...fakes.kept.keys(), ...fakes.kept.values()].join('\n')
  for (const word of [WORDS, SAID, 'account-kim@']) expect(all).not.toContain(word)
})

describe('what a person\'s Chief asks', () => {
  it('goes to their server as it was packed, and its answer comes back, over whichever pods the two are on', async () => {
    const work = takes(1), asked = asks('pick', { method: 'POST', body: packed({ asked: WORDS }) })
    const [one] = await work
    expect(one).toMatchObject({ what: 'pick', person: personOf('account-kim') })
    expect(JSON.parse(gunzipSync(Buffer.from(one!.body!, 'base64')).toString())).toEqual({ asked: WORDS })
    expect(await (await says(one!.id, 200, { letters: SAID }, 1)).json()).toMatchObject({ data: { taken: true } })
    const answer = await asked
    expect(answer.status).toBe(200)
    expect(answer.headers.get('cache-control')).toBe('no-store')
    expect(await answer.json()).toEqual({ letters: SAID })
  })

  it('is told with the account that signed in and nothing else of it, whatever a request says of who it is', async () => {
    const people: string[] = []
    for (const who of ['kim', 'noa', 'kim']) {
      const work = takes(), asked = asks('state?person=account-noa', { who })
      const [one] = await work
      people.push(one!.person)
      expect(one).toEqual({ id: one!.id, nth: one!.nth, what: 'state', person: one!.person })
      await says(one!.id, 200, { ready: false })
      await asked
    }
    expect(people[0]).toMatch(/^[0-9a-f]{32}$/)
    expect(people[2]).toBe(people[0])
    expect(people[1]).not.toBe(people[0])
  })

  it('is refused without a sign-in, and is not told to anybody', async () => {
    expect((await asks('state', { who: 'nobody' })).status).toBe(401)
    expect((await fetch(`${pods[0]!.url}/api/chief/decide/calls`, { method: 'PUT', body: 'x' })).status).toBe(401)
    expect(fakes.told).toEqual([])
  })

  it('is told again where no request for work waited just then', async () => {
    const asked = asks('state')
    await waits(() => fakes.told.length > 0)
    const [one] = await takes()
    await says(one!.id, 200, { ready: true })
    expect(await (await asked).json()).toEqual({ ready: true })
  })

  it('is told again, under the same id, where a request for work took it and was gone', async () => {
    const asked = asks('state')
    const lost = await nextWork('gpu-1', 9, AbortSignal.timeout(2_000)), [one] = await takes()
    expect(one!.id).toBe(lost[0]!.id)
    await says(one!.id, 200, { ready: true })
    expect((await asked).status).toBe(200)
  })

  it('is given to one of the requests that wait, over all pods, and the others wait on for what comes next', async () => {
    const all = await Promise.all([isThere('gpu-1'), isThere('gpu-1', 9, 1), isThere('gpu-1')]), given: Work[] = []
    let requests = 0
    for (const { work } of all) void work.then((some) => { requests++; given.push(...some) }, () => {})
    const asked = [asks('state'), asks('state', { who: 'noa' })]
    await waits(() => given.length === 2)
    expect([new Set(given.map((one) => one.id)).size, requests]).toEqual([2, 2])
    for (const one of given) await says(one.id, 200, { ready: true })
    expect((await Promise.all(asked)).map((answer) => answer.status)).toEqual([200, 200])
  })

  it('is told no more once it is over, however slow Redis is with the last time', async () => {
    const left = new AbortController()
    let told = 0, goesOn = (): void => {}
    const slow = vi.spyOn(fakes, 'publishDecideWork').mockImplementation(async () => { told++; await new Promise<void>((done) => { goesOn = done }); return 0 })
    const asked = askDecide('gpu-1', { person: personOf('account-kim'), what: 'calls', body: WORDS }, 30_000, left.signal)
    await waits(() => told === 1)
    left.abort()
    expect(await asked).toBe('gone')
    vi.useFakeTimers()
    try {
      goesOn()
      await vi.advanceTimersByTimeAsync(60_000)
    } finally { vi.useRealTimers() }
    expect(told).toBe(1)
    slow.mockRestore()
  })

  it('has the status that the server gave it, and a refusal is logged without a word of it', async () => {
    const work = takes(), asked = asks('calls', { method: 'PUT', body: packed({ calls: WORDS }) })
    await says((await work)[0]!.id, 507, { error: SAID })
    const answer = await asked
    expect(answer.status).toBe(507)
    expect(await answer.json()).toEqual({ error: SAID })
    expect(written.join('\n')).toMatch(/refused.*507/s)
  })

  it('hears within seconds that their server is not there', async () => {
    const began = Date.now(), answer = await asks('state')
    expect(answer.status).toBe(503)
    expect(((await answer.json()) as { error: { code: string } }).error.code).toBe('DECIDE_UNAVAILABLE')
    expect(Date.now() - began).toBeLessThan(5_000)
    expect(written.join('\n')).toMatch(/did not answer/)
  })

  it('is over where whoever asked has left', async () => {
    const left = new AbortController(), work = takes(), asked = asks('state', { signal: left.signal }).catch(() => 'left')
    const [one] = await work
    left.abort()
    expect(await asked).toBe('left')
    await waits(() => fakes.listens.size === 0)
    expect(await (await says(one!.id, 200, { ready: true })).json()).toMatchObject({ data: { taken: false } })
  })

  it('has to be packed, and has a size', async () => {
    const plain = await fetch(`${pods[0]!.url}/api/chief/decide/pick`, { method: 'POST', headers: { authorization: 'Bearer kim', 'content-type': 'application/json' }, body: '{}' })
    expect(plain.status).toBe(400)
    // Refused by the size that it says it has, before a byte of it comes.
    for (const [what, method, most] of [['pick', 'POST', 256 * 1024], ['calls', 'PUT', 8 * 1024 * 1024]] as const) expect(await begins(what, method, most + 1)).toBe(413)
    expect(fakes.told).toEqual([])
  })

  it('may be as long as many years of anybody\'s calls are', async () => {
    expect(await begins('calls', 'PUT', 8 * 1024 * 1024 + 1)).toBe(413)
    const work = takes(), body = randomBytes(8 * 1024 * 1024 - 1), asked = asks('calls', { method: 'PUT', body }), [one] = await work
    expect(Buffer.from(one!.body!, 'base64').equals(body)).toBe(true)
    await says(one!.id, 202, { learning: true })
    expect((await asked).status).toBe(202)
  })

  it('is one at a time where it is their calls, and what is too much is refused before it is read', async () => {
    const work = takes(), first = asks('calls', { method: 'PUT', body: packed({ calls: WORDS }) }), [one] = await work
    expect(await begins('calls', 'PUT', 8 * 1024 * 1024)).toBe(429)
    await says(one!.id, 202, { learning: true })
    expect((await first).status).toBe(202)
    // Its place is free again, also where one was refused or left.
    const again = takes(), next = asks('calls', { method: 'PUT', body: packed({}) })
    await says((await again)[0]!.id, 202, { learning: true })
    expect((await next).status).toBe(202)
  })

  it('has no place where so many people\'s calls are on their way already, which is logged', async () => {
    const people = ['kim', 'noa']
    for (const who of people) lives(who, 'gpu-1')
    const left = new AbortController(), both = people.map((who) => asks('calls', { who, method: 'PUT', body: packed({ calls: WORDS }), signal: left.signal }).catch(() => 'left'))
    await waits(() => new Set(fakes.told).size > 0 && fakes.listens.size === 2)
    lives('ann', 'gpu-1')
    expect((await asks('calls', { who: 'ann', method: 'PUT', body: packed({ calls: WORDS }) })).status).toBe(429)
    expect(written.join('\n')).toMatch(/too many at once/)
    left.abort()
    await Promise.all(both)
    await waits(() => fakes.listens.size === 0)
    const work = takes(), asked = asks('calls', { who: 'ann', method: 'PUT', body: packed({}) })
    await says((await work)[0]!.id, 202, { learning: true })
    expect((await asked).status).toBe(202)
  })

  it('has no place where two people\'s calls are on their way on other pods, and has one as soon as either of them is through', async () => {
    const shared = new FakeSlotStore()
    // What the first pod holds, another one wrote there: it counts none of it itself.
    await shared.hold('chief-decide-calls', 'one', 2); await shared.hold('chief-decide-calls', 'two', 2)
    useSharedVoiceSlots(shared)
    try {
      expect((await asks('calls', { method: 'PUT', body: packed({ calls: WORDS }) })).status).toBe(429)
      expect(written.join('\n')).toMatch(/too many at once/)
      await shared.drop('chief-decide-calls', 'one')
      const work = takes(), asked = asks('calls', { method: 'PUT', body: packed({ calls: WORDS }) })
      await says((await work)[0]!.id, 202, { learning: true })
      expect((await asked).status).toBe(202)
      // It gives back its own, and no other's.
      await waits(() => shared.held('chief-decide-calls') === 1)
    } finally { useSharedVoiceSlots(null) }
  })

  it('gives its place back however its connection ends: behind another on the same one, and where its body does not come', async () => {
    // Nobody works, so the first stays open. The second stands behind it on the connection, and no close of its own is ever told of.
    const both = connect(Number(new URL(pods[0]!.url).port), '127.0.0.1', () => {
      const head = (what: string, method: string, more = ''): string => `${method} /api/chief/decide/${what} HTTP/1.1\r\nhost: x\r\nauthorization: Bearer kim\r\n${more}\r\n`
      both.write(head('state', 'GET') + head('calls', 'PUT', 'content-type: application/gzip\r\ncontent-length: 1000000\r\n'))
    })
    both.on('error', () => {})
    await vi.waitFor(async () => { expect(await begins('calls', 'PUT', 1_000_000)).toBe(429) }, { timeout: 2_000, interval: 50 })
    both.destroy()
    const isFree = async (who: string): Promise<void> => { await vi.waitFor(async () => { expect(await begins('calls', 'PUT', 8 * 1024 * 1024 + 1, who)).toBe(413) }, { timeout: 2_000, interval: 50 }) }
    await isFree('kim')
    // A body that never ends: as long as it is waited for, and no longer.
    const from = Date.now(), slow = connect(Number(new URL(pods[0]!.url).port), '127.0.0.1', () => {
      slow.write('PUT /api/chief/decide/calls HTTP/1.1\r\nhost: x\r\nauthorization: Bearer noa\r\ncontent-type: application/gzip\r\ncontent-length: 1000000\r\n\r\nx')
    })
    slow.on('error', () => {})
    await new Promise((done) => slow.once('close', done))
    expect(Date.now() - from).toBeLessThan(4_000)
    await isFree('noa')
  }, 15_000)

  it('may be asked so often and no more, by each account', async () => {
    const answers = (async () => { for (let n = 0; n < 13; n++) for (const one of await takes()) await says(one.id, 202, { learning: true }) })()
    for (let n = 0; n < 12; n++) expect((await asks('calls', { method: 'PUT', body: packed({}) })).status).toBe(202)
    expect((await asks('calls', { method: 'PUT', body: packed({}) })).status).toBe(429)
    expect((await asks('calls', { method: 'PUT', body: packed({}), who: 'noa' })).status).toBe(202)
    await answers
  })
})

describe('a person\'s model', () => {
  it('is asked two questions at once and no more, as one card answers everybody\'s', async () => {
    const left = new AbortController(), two = [0, 1].map(() => asks('pick', { method: 'POST', body: packed({}), signal: left.signal }).catch(() => 'left'))
    await waits(() => fakes.listens.size === 2)
    expect((await asks('pick', { method: 'POST', body: packed({}) })).status).toBe(429)
    left.abort()
    await Promise.all(two)
  })

  const learns = async (who: string): Promise<number> => (await asks('calls', { who, method: 'PUT', body: packed({ calls: WORDS }) })).status

  it('is on the server with the most room, and all of theirs goes there from then on', async () => {
    fakes.homes.clear()
    const one = await isThere('gpu-1', 3), two = await isThere('gpu-2', 40, 1), taught = learns('kim'), [calls] = await two.work
    expect(calls).toMatchObject({ what: 'calls', person: personOf('account-kim') })
    await says(calls!.id, 202, { ready: false, learning: true }, 1, 'gpu-2')
    expect(await taught).toBe(202)
    expect(fakes.homes.get('account-kim')).toBe('gpu-2')
    // The other one has more room now, and still nothing of theirs comes to it.
    const again = await isThere('gpu-2', 1), asked = asks('state'), [state] = await again.work
    await says(state!.id, 200, { ready: true, learning: false }, 0, 'gpu-2')
    expect(await (await asked).json()).toEqual({ ready: true, learning: false })
    line.abort()
    await expect(one.work).rejects.toThrow()
  })

  it('is nowhere before their first calls: then nobody is asked, and Chief hears that nothing is known', async () => {
    fakes.homes.clear()
    expect(await (await asks('state')).json()).toEqual({ ready: false, learning: false })
    expect((await asks('pick', { method: 'POST', body: packed({ asked: WORDS }) })).status).toBe(409)
    expect(fakes.told).toEqual([])
  })

  it('is learned again on another server where its own is gone for a day or taken out of the list, and is where it was if that comes back sooner', async () => {
    for (const gone of [() => { fakes.kept.delete('chief-decide:heard:gpu-1') }, () => { env.CHIEF_DECIDE_SERVERS = listed('gpu-2') }]) {
      lives('kim', 'gpu-1')
      gone()
      expect(await (await asks('state')).json()).toEqual({ ready: false, learning: false })
      const { work } = await isThere('gpu-2'), taught = learns('kim')
      await says((await work)[0]!.id, 202, { learning: true }, 0, 'gpu-2')
      expect(await taught).toBe(202)
      expect(fakes.homes.get('account-kim')).toBe('gpu-2')
    }
    // Away for an hour: another one with room is there, and is not asked.
    lives('noa', 'gpu-1')
    env.CHIEF_DECIDE_SERVERS = listed('gpu-1', 'gpu-2')
    fakes.kept.set('chief-decide:heard:gpu-1', `${Date.now() - 3_600_000} 9`)
    const other = await isThere('gpu-2')
    expect(await learns('noa')).toBe(503)
    expect(fakes.homes.get('account-noa')).toBe('gpu-1')
    line.abort()
    await expect(other.work).rejects.toThrow()
  })

  it('has no place where every server is full or away, which is logged, and none that did not take their calls', async () => {
    fakes.homes.clear()
    expect(await learns('kim')).toBe(503)
    const full = await isThere('gpu-1', 0)
    expect(await learns('kim')).toBe(503)
    expect(written.join('\n')).toMatch(/no server is there that has room/)
    const { work } = await isThere('gpu-2', 1), taught = learns('kim')
    await says((await work)[0]!.id, 507, { error: 'no room' }, 0, 'gpu-2')
    expect(await taught).toBe(507)
    expect(fakes.homes.size).toBe(0)
    line.abort()
    await expect(full.work).rejects.toThrow()
  })

  it('is gone from every server once their Chief says so, or their account is deleted, and from one that is away as soon as it is back', async () => {
    const both = async (): Promise<void> => {
      await Promise.all((['gpu-1', 'gpu-2'] as const).map(async (as) => {
        const { work } = await isThere(as), [one] = await work
        expect(one).toEqual({ id: one!.id, nth: one!.nth, what: 'forget', person: personOf('account-kim') })
        await says(one!.id, 200, { ready: false, learning: false }, 0, as)
      }))
    }
    const forgets = both(), answer = await asks('forget', { method: 'DELETE' })
    await forgets
    expect([answer.status, await answer.json()]).toEqual([200, { ready: false, learning: false }])
    expect(await metrics.registry.metrics()).toMatch(/chief_decide_seconds_count\{what="forget",outcome="ok"\}/)
    const again = both()
    expect(await forgetDecide('account-kim')).toBe(true)
    await again
    expect(written).toEqual([])
    // One is away, and one has not been heard of for a day: nobody has to ask again for these.
    env.CHIEF_DECIDE_SERVERS = listed('gpu-1', 'gpu-2', 'gpu-3')
    const { work } = await isThere('gpu-1'), asked = asks('forget', { method: 'DELETE' }), [one] = await work
    await says(one!.id, 200, { ready: false, learning: false })
    expect((await asked).status).toBe(200)
    for (const as of ['gpu-2', 'gpu-3']) {
      const owed = await takes(0, { as })
      expect(owed).toEqual([{ id: expect.any(String) as string, nth: 0, what: 'forget', person: personOf('account-kim') }])
      // Over the other pod, as it may be.
      expect((await says(owed[0]!.id, 200, { ready: false, learning: false }, 1, as)).status).toBe(200)
    }
    expect([...fakes.sets.values()].map(({ size }) => size)).toEqual([0, 0])
    // It is told that once.
    const { work: next } = await isThere('gpu-2')
    lives('noa', 'gpu-2')
    const state = asks('state', { who: 'noa' }), [then] = await next
    expect(then).toMatchObject({ what: 'state', person: personOf('account-noa') })
    await says(then!.id, 200, { ready: false, learning: false }, 0, 'gpu-2')
    expect((await state).status).toBe(200)
  })

  it('is told again to a server that was away, until it says that they are gone', async () => {
    env.CHIEF_DECIDE_SERVERS = listed('gpu-1')
    expect(await forgetDecide('account-kim')).toBe(true)
    // What it was given never came to it, or it could not do it. For a minute its other work goes on, and nobody is told of it by another server's word.
    const told = async (): Promise<Work> => { const [one] = await takes(); expect(one).toMatchObject({ what: 'forget', person: personOf('account-kim') }); return one! }
    const minute = (): void => { for (const key of fakes.kept.keys()) if (key.startsWith('chief-decide:given:')) fakes.kept.delete(key) }
    const lost = await told()
    const { work } = await isThere(), state = asks('state', { who: 'noa' }), [other] = await work
    expect(other).toMatchObject({ what: 'state', person: personOf('account-noa') })
    await says(other!.id, 200, { ready: false, learning: false })
    expect((await state).status).toBe(200)
    await says(lost.id, 200, {}, 0, 'gpu-2')
    minute()
    await says((await told()).id, 503, { error: 'not now' })
    minute()
    await says((await told()).id, 200, { ready: false, learning: false })
    minute()
    const next = await isThere()
    line.abort()
    await expect(next.work).rejects.toThrow()
  })

  it('is asked for again by their Chief where nothing could be kept of it', async () => {
    fakes.state.down = true
    expect(await forgetDecide('account-kim')).toBe(false)
    expect(written.join('\n')).toMatch(/could not be forgotten/)
  })
})

describe('a server', () => {
  const comes = async (headers: Record<string, string>, path = WORK, body = '{"room":9}'): Promise<number> => {
    const answer = await fetch(`${pods[0]!.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body, signal: AbortSignal.timeout(300) }).catch(() => null)
    // One that is let in waits for work.
    return answer?.status ?? 200
  }

  it('is let in by its signature, and nobody by another key, for another path, too late, or twice', async () => {
    expect(await comes(signed(WORK))).toBe(200)
    expect(await comes({})).toBe(401)
    expect(await comes({ authorization: 'Bearer kim' })).toBe(401)
    expect(await comes({ 'x-harness-signed': 'x'.repeat(200) })).toBe(401)
    expect(await comes(signed(WORK, { key: pair().privateKey }))).toBe(401)
    expect(await comes(signed(WORK, { key: keys['gpu-2']!.privateKey }))).toBe(401)
    expect(await comes(signed(`${WORK}/${randomUUID()}`))).toBe(401)
    for (const at of [Date.now() - 61_000, Date.now() + 61_000]) expect(await comes(signed(WORK, { at }))).toBe(401)
    const once = signed(WORK)
    expect(await comes(once)).toBe(200)
    expect(await comes(once)).toBe(401)
  })

  it('is let in only where the list has it', async () => {
    for (const list of [listed(), listed('gpu-2')]) {
      env.CHIEF_DECIDE_SERVERS = list
      expect(await comes(signed(WORK))).toBe(401)
    }
  })

  it('has a key that can be read, and a list with another one is known before anybody asks anything', () => {
    const good = entry('gpu-1', keys['gpu-1']!), rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }), other = generateKeyPairSync('ec', { namedCurve: 'secp256k1' })
    for (const wrong of ['gpu-1', 'gpu-1=bm8ga2V5', good.slice(0, -8), `${good},${good}`, `${good} ,`, entry('GPU', keys['gpu-1']!), entry('gpu-1', rsa), entry('gpu-1', other), `${good},gpu-2=x`]) {
      expect(decideServers(wrong), wrong.slice(0, 20)).toBeUndefined()
    }
    expect([...decideServers(`${good},${entry('gpu-2', keys['gpu-2']!)}`)!.keys()]).toEqual(['gpu-1', 'gpu-2'])
    expect(decideServers('')!.size).toBe(0)
  })

  it('says for how many more people it has room, which is measured, and one that was not heard of for a minute gets nobody new', async () => {
    expect(await comes(signed(WORK), WORK, '{}')).toBe(400)
    expect(await comes(signed(WORK), WORK, '{"room":7}')).toBe(200)
    expect(await metrics.registry.metrics()).toMatch(/chief_decide_room\{server="gpu-1"\} 7/)
    expect(await roomiest()).toBe('gpu-1')
    expect(await roomiest(Date.now() + 60_000)).toBeUndefined()
  })

  it('waits while Redis cannot tell a signature that came before', async () => {
    fakes.state.down = true
    expect(await comes(signed(WORK))).toBe(503)
  })

  it('has nothing to do, and asks again', async () => {
    expect(await nextWork('gpu-1', 9, line.signal, 20)).toEqual([])
  })

  it('answers with a status and an object, and with nothing else', async () => {
    const path = `${WORK}/${randomUUID()}`
    // A 401 would have their computer renew its sign-in each time.
    for (const body of ['{"status":401,"said":{}}', '{"status":500,"said":{}}', '{"status":99,"said":{}}', '{"status":200,"said":"words"}', '{"said":{}}', '[]']) {
      expect((await fetch(`${pods[0]!.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...signed(path) }, body })).status).toBe(400)
    }
  })

  it('is one, where nothing else is said', () => { expect([...real.keys()]).toEqual(['gpu-1']) })
})
