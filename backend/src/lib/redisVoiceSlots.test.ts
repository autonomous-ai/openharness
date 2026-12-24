import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Redis } from 'ioredis'
import { redisVoiceSlots, voiceSlotsKey } from './redisVoiceSlots.js'
import { SLOT_LEASE_MS, type VoiceSlotStore } from './voiceSlots.js'

// A real client: the shared setup's never connects (noRedis.test-support.ts).
vi.unmock('ioredis')

// Against a real Redis, so the script is what is tested: REDIS_TEST_URL, e.g. redis://127.0.0.1:6379/15 (CI's Redis
// service; skipped without one, which CI's redis-tests-ran step refuses). Every account is a new id, its key removed after.
const url = process.env.REDIS_TEST_URL

describe.skipIf(!url)('voice slots over a real Redis', () => {
  let redis: Redis
  let slots: VoiceSlotStore
  const users: string[] = []
  const account = () => { const user = `test-${randomUUID()}`; users.push(user); return user }
  let user: string
  /** Each id with how long its lease still runs on Redis's clock. */
  const leases = async (of = user) => {
    const [seconds, micros] = (await redis.time()).map(Number) as [number, number]
    const now = seconds * 1000 + Math.floor(micros / 1000)
    const flat = await redis.zrange(voiceSlotsKey(of), 0, -1, 'WITHSCORES')
    return new Map(flat.flatMap((id, i) => (i % 2 ? [] : [[id, Number(flat[i + 1]) - now] as const])))
  }
  /** Sets when [id]'s lease ends, [ms] from now. */
  const ends = async (id: string, ms: number) => {
    const [seconds] = (await redis.time()).map(Number) as [number, number]
    await redis.zadd(voiceSlotsKey(user), seconds * 1000 + ms, id)
  }
  const fill = async (n: number) => { for (let i = 0; i < n; i++) expect(await slots.hold(user, `id-${i}`, 10)).toBe(true) }

  beforeAll(async () => {
    redis = new Redis(url!, { lazyConnect: true })
    await redis.connect()
    slots = redisVoiceSlots(redis)
  })
  beforeEach(() => { user = account() })
  afterAll(async () => {
    if (users.length) await redis?.del(...users.map(voiceSlotsKey))
    redis?.disconnect()
  })

  it('gives 10 and refuses the next, each account its own', async () => {
    await fill(10)
    expect(await slots.hold(user, 'eleventh', 10)).toBe(false)
    expect((await leases()).size).toBe(10)
    const other = account()
    expect(await slots.hold(other, 'first', 10)).toBe(true)
    expect((await leases(other)).size).toBe(1)
  })

  it('gives the last one to only one of two connections asking at the same moment', async () => {
    await fill(9)
    const second = redis.duplicate()
    try {
      const both = await Promise.all([slots.hold(user, 'a', 10), redisVoiceSlots(second).hold(user, 'b', 10)])
      expect(both.sort()).toEqual([false, true])
    } finally {
      second.disconnect()
    }
    expect((await leases()).size).toBe(10)
  })

  it('frees one whose lease ended', async () => {
    await fill(10)
    await ends('id-3', -2_000)
    expect(await slots.hold(user, 'next', 10)).toBe(true)
    const held = await leases()
    expect(held.size).toBe(10)
    expect(held.has('id-3')).toBe(false)
  })

  it('renews one for a whole lease at the limit, and puts back one that expired', async () => {
    await fill(10)
    await ends('id-0', 5_000)
    expect(await slots.hold(user, 'id-0')).toBe(true)
    expect((await leases()).get('id-0')).toBeGreaterThan(SLOT_LEASE_MS - 5_000)
    expect((await leases()).size).toBe(10)

    await redis.zrem(voiceSlotsKey(user), 'id-0')
    expect(await slots.hold(user, 'id-0')).toBe(true)
    expect((await leases()).size).toBe(10)
    expect(await slots.hold(user, 'next', 10)).toBe(false)
  })

  it('releases only the one named, once', async () => {
    await fill(10)
    await slots.drop(user, 'id-4')
    await slots.drop(user, 'id-4')
    expect((await leases()).size).toBe(9)
    expect(await slots.hold(user, 'next', 10)).toBe(true)
    expect(await slots.hold(user, 'another', 10)).toBe(false)
  })

  it('leaves no key behind: it ends with its last lease, and with its last release', async () => {
    await fill(2)
    const ttl = await redis.pttl(voiceSlotsKey(user))
    expect(ttl).toBeGreaterThan(SLOT_LEASE_MS - 5_000)
    expect(ttl).toBeLessThanOrEqual(SLOT_LEASE_MS)
    await slots.drop(user, 'id-0')
    await slots.drop(user, 'id-1')
    expect(await redis.exists(voiceSlotsKey(user))).toBe(0)
  })
})
