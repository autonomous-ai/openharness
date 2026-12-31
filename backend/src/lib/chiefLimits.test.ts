// What one person's Chief may use in a day and hold at once, against a real Redis, so the script is what is tested:
// REDIS_TEST_URL, e.g. redis://127.0.0.1:6379/15 (CI's Redis service; skipped without one, which CI's redis-tests-ran step
// refuses). Every person is a new id, and its keys go after.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Redis } from 'ioredis'

vi.unmock('ioredis')
const bus = vi.hoisted(() => ({ pub: undefined as unknown }))
vi.mock('./bus.js', () => ({ get pub() { return bus.pub } }))
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }))
vi.mock('../utils/logger.js', () => ({ logger: log }))

import { openRoom, secondsLeftToday, takeModelSlot, takeSpeechSlot, takeToday } from './chiefLimits.js'
import { redisVoiceSlots } from './redisVoiceSlots.js'
import { takeVoiceSlot, useSharedVoiceSlots } from './voiceSlots.js'

const url = process.env.REDIS_TEST_URL
const NOON = Date.UTC(2026, 11, 29, 12)

describe.skipIf(!url)('Chief\'s limits over a real Redis', () => {
  let redis: Redis
  let user: string
  const users: string[] = []
  const keysOf = (id: string) => redis.keys(`*${id}*`)

  beforeAll(async () => {
    redis = new Redis(url!, { lazyConnect: true })
    await redis.connect()
    bus.pub = redis
    useSharedVoiceSlots(redisVoiceSlots(redis))
  })
  beforeEach(() => { user = `test-${randomUUID()}`; users.push(user); vi.clearAllMocks() })
  afterAll(async () => {
    useSharedVoiceSlots(null)
    for (const id of users) { const keys = await keysOf(id); if (keys.length) await redis.del(...keys) }
    redis.disconnect()
  })

  it('lets a day be used to its last token, and not past it', async () => {
    expect(await takeToday('tokens', user, 60, 100, NOON)).not.toBeNull()
    expect(await takeToday('tokens', user, 41, 100, NOON)).toBeNull()
    expect(await takeToday('tokens', user, 40, 100, NOON)).not.toBeNull()
    expect(await takeToday('tokens', user, 1, 100, NOON)).toBeNull()
  })

  it('counts words said apart from tokens, each person\'s apart, and each day\'s', async () => {
    await takeToday('tokens', user, 100, 100, NOON)
    expect(await takeToday('characters', user, 100, 100, NOON)).not.toBeNull()
    const other = `test-${randomUUID()}`
    users.push(other)
    expect(await takeToday('tokens', other, 100, 100, NOON)).not.toBeNull()
    expect(await takeToday('tokens', user, 100, 100, NOON + 12 * 3_600_000 - 1)).toBeNull()
    expect(await takeToday('tokens', user, 100, 100, NOON + 12 * 3_600_000)).not.toBeNull()
  })

  it('gives back what was not used, and takes what was used beyond', async () => {
    const [less, more] = [await takeToday('tokens', user, 50, 100, NOON), await takeToday('tokens', user, 50, 100, NOON)]
    await less!(10)
    expect(await takeToday('tokens', user, 40, 100, NOON)).not.toBeNull()
    await more!(55)
    // 10 + 55 + 40: over by what the last answer really took, so the next is refused.
    expect(await takeToday('tokens', user, 1, 100, NOON)).toBeNull()
  })

  it('gives the last of a day to only one of many asking at the same moment', async () => {
    const second = redis.duplicate()
    const both = await Promise.all(Array.from({ length: 10 }, (_, i) => {
      bus.pub = i % 2 ? second : redis
      return takeToday('tokens', user, 60, 100, NOON)
    }))
    bus.pub = redis
    second.disconnect()
    expect(both.filter(Boolean)).toHaveLength(1)
  })

  it('leaves nothing behind: a day\'s count goes by itself', async () => {
    const settle = await takeToday('tokens', user, 5, 100)
    await settle!(7)
    const [key] = await keysOf(user)
    const left = await redis.pttl(key!)
    expect(left).toBeGreaterThan(47 * 3_600_000)
    expect(left).toBeLessThanOrEqual(48 * 3_600_000)
  })

  it('lets nothing through when the count cannot be read, and says when one could not be put right', async () => {
    const settle = await takeToday('tokens', user, 5, 100)
    bus.pub = { eval: async () => { throw new Error('down') }, incrby: async () => { throw new Error('down') } }
    await expect(takeToday('tokens', user, 5, 100)).rejects.toThrow('down')
    await settle!(3)
    bus.pub = redis
    expect(log.warn).toHaveBeenCalledWith('chief: a day\'s count was not put right', { user, what: 'tokens', error: 'Error' })
  })

  it('has 32 questions and four clips at once for a person, apart from each other and from their voice notes', async () => {
    const model = await Promise.all(Array.from({ length: 33 }, () => takeModelSlot(user)))
    expect(model.filter(Boolean)).toHaveLength(32)
    const speech = await Promise.all(Array.from({ length: 5 }, () => takeSpeechSlot(user)))
    expect(speech.filter(Boolean)).toHaveLength(4)
    const voice = await takeVoiceSlot(user)
    expect(voice).not.toBeNull()
    model.find(Boolean)!()
    expect(await takeModelSlot(user)).not.toBeNull()
  })

  it('starts the day again at midnight UTC', () => {
    expect(secondsLeftToday(NOON)).toBe(12 * 3_600)
    expect(secondsLeftToday(NOON + 12 * 3_600_000 - 1)).toBe(1)
  })
})

describe('the room this process has for requests', () => {
  const MB = 1024 * 1024

  it('is 16 MB for a person and 256 MB for all, by what has come of each, and given back once', () => {
    const open = Array.from({ length: 16 }, (_, i) => [openRoom(`u${i}`), openRoom(`u${i}`)]).flat()
    for (const room of open) expect(room.take(8 * MB)).toBe(true)
    const [first] = open, another = openRoom('another')
    // Neither one of theirs nor anybody's.
    expect([first!.fits(1), another.fits(1), another.take(1)]).toEqual([false, false, false])
    first!.letGo()
    first!.letGo()
    expect([openRoom('u0').take(8 * MB + 1), another.take(8 * MB), another.fits(1)]).toEqual([false, true, false])
    for (const room of [...open, another]) room.letGo()
    const alone = openRoom('u0')
    expect([alone.take(16 * MB), alone.take(1), openRoom('u0').take(1), openRoom('u1').take(1)]).toEqual([true, false, false, true])
    alone.letGo()
  })
})
