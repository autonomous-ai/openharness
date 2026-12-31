// Which GPU server somebody new goes to, over a real Redis: the choice is one step there, so no fake can show that it is.
//   REDIS_TEST_URL=redis://127.0.0.1:6379 npx vitest run src/lib/decideServer.test.ts
import { generateKeyPairSync } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Redis } from 'ioredis'

vi.unmock('ioredis')
const bus = vi.hoisted(() => ({ pub: undefined as unknown as Redis }))
vi.mock('./bus.js', () => ({ get pub() { return bus.pub }, subscribeDecideWork: async () => () => {} }))
vi.mock('./prisma.js', () => ({ prisma: {} }))

import { env } from '../config/env.js'
import { decideServers } from './decideKeys.js'
import { nextWork, answered, roomiest } from './decideServer.js'

const url = process.env.REDIS_TEST_URL, real = env.CHIEF_DECIDE_SERVERS
/** Names that no server has. */
const NAMES = ['test-a', 'test-b', 'test-c'], heard = (name: string): string => `chief-decide:heard:${name}`

describe.skipIf(!url)('who is new', () => {
  beforeAll(() => {
    bus.pub = new Redis(url!)
    env.CHIEF_DECIDE_SERVERS = decideServers(NAMES.map((name) => `${name}=${generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64')}`).join(','))!
  })
  beforeEach(async () => { await bus.pub.del(...NAMES.map(heard)) })
  afterAll(async () => { env.CHIEF_DECIDE_SERVERS = real; await bus.pub.del(...NAMES.map(heard)); await bus.pub.quit() })
  const has = (name: string, room: number, agoMs = 0): Promise<unknown> => bus.pub.set(heard(name), `${Date.now() - agoMs} ${room}`, 'PX', 60_000)

  it('is on the next server where many come at once, and not all on the first while the others have nothing to do', async () => {
    await has('test-a', 100); await has('test-b', 100)
    const homes = await Promise.all(Array.from({ length: 6 }, () => roomiest()))
    expect(NAMES.map((name) => homes.filter((home) => home === name).length)).toEqual([3, 3, 0])
    // A server that has just joined, with nobody on it.
    await has('test-c', 100)
    expect(await roomiest()).toBe('test-c')
    // And what is known of a server ends when it did.
    expect(await bus.pub.pttl(heard('test-a'))).toBeGreaterThan(0)
  })
  it('is owed a forgetting until the server says that it is done, and each is given to one of its lines', async () => {
    const person = 'f'.repeat(32), owed = 'chief-decide:owed:test-a', given = `chief-decide:given:test-a:${person}`, gone = AbortSignal.abort()
    await bus.pub.del(owed, given)
    try {
      await bus.pub.sadd(owed, person)
      const lines = await Promise.all([1, 2, 3].map(() => nextWork('test-a', 1, new AbortController().signal, 20))), [work] = lines.flat()
      expect(lines.flat()).toEqual([{ id: work!.id, nth: 0, what: 'forget', person }])
      expect(await bus.pub.pttl(given)).toBeGreaterThan(0)
      expect(await answered('test-a', work!.id, { status: 503, said: {} })).toBe(false)
      expect(await bus.pub.smembers(owed)).toEqual([person])
      expect(await answered('test-a', work!.id, { status: 200, said: {} })).toBe(true)
      expect([await bus.pub.exists(owed), await nextWork('test-a', 1, gone)]).toEqual([0, []])
    } finally { await bus.pub.del(owed, given) }
  })
  it('is on none that is full or away', async () => {
    await has('test-a', 1); await has('test-b', 0); await has('test-c', 100, 60_000)
    expect(await Promise.all([roomiest(), roomiest()])).toEqual(['test-a', undefined])
  })
})
