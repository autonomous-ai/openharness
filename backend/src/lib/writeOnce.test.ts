import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const bus = vi.hoisted(() => ({ takeWriteKey: vi.fn(), keepWriteKey: vi.fn(), dropWriteKey: vi.fn() }))
vi.mock('./bus.js', () => bus)
import { firstToWrite, forgetWritesForTests, forgotten, written } from './writeOnce.js'

beforeEach(() => { vi.resetAllMocks(); vi.useFakeTimers(); forgetWritesForTests(); bus.takeWriteKey.mockResolvedValue(true) })
afterEach(() => { vi.useRealTimers() })

it('lets one of several callers write, asks Redis once, and again only when the time is over', async () => {
  expect(await Promise.all([firstToWrite('a', 300), firstToWrite('a', 300), firstToWrite('b', 300)])).toEqual([true, false, true])
  expect(bus.takeWriteKey.mock.calls).toEqual([['a', 300], ['b', 300]])
  vi.advanceTimersByTime(299_000)
  expect(await firstToWrite('a', 300)).toBe(false)
  vi.advanceTimersByTime(1_000)
  expect(await firstToWrite('a', 300)).toBe(true)
})

it('writes nothing while another process holds the key, and asks again the next time', async () => {
  bus.takeWriteKey.mockResolvedValueOnce(false)
  expect(await firstToWrite('a', 300)).toBe(false)
  expect(await firstToWrite('a', 300)).toBe(true)
})

it('decides alone, once per process, when Redis is away or does not answer within 250 ms', async () => {
  bus.takeWriteKey.mockRejectedValueOnce(new Error('away'))
  expect(await firstToWrite('a', 300)).toBe(true)
  bus.takeWriteKey.mockReturnValueOnce(new Promise(() => {}))
  const slow = firstToWrite('b', 300)
  await vi.advanceTimersByTimeAsync(250)
  expect(await slow).toBe(true)
  expect([await firstToWrite('a', 300), await firstToWrite('b', 300)]).toEqual([false, false])
})

it('keeps a fact that was written for its longer time, and lets go of one that was deleted', async () => {
  await firstToWrite('a', 300)
  await written('a', 3_600)
  expect(bus.keepWriteKey).toHaveBeenCalledWith('a', 3_600)
  vi.advanceTimersByTime(3_000_000)
  expect(await firstToWrite('a', 300)).toBe(false)
  await forgotten(['a', 'z'])
  expect(bus.dropWriteKey).toHaveBeenCalledWith(['a', 'z'])
  expect(await firstToWrite('a', 300)).toBe(true)
})

it('remembers the last 10,000 facts, and still asks Redis for the rest', async () => {
  for (let i = 0; i <= 10_000; i++) await firstToWrite(`f${i}`, 300)
  bus.takeWriteKey.mockResolvedValue(false)
  bus.takeWriteKey.mockClear()
  expect([await firstToWrite('f0', 300), await firstToWrite('f10000', 300)]).toEqual([false, false])
  expect(bus.takeWriteKey).toHaveBeenCalledTimes(1)
})
