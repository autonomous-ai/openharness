import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RENEWALS, REQUEST_LIMITS, renewingClient, startRenewing } from './renewingClient.js'

// The cases with real connections: integration/hungConnections.test.ts.
beforeEach(() => { vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

it('a query that fails while the others hang is no sign that the database answers', async () => {
  const made = vi.fn()
  const db = renewingClient('test', (send) => { made(); return {
    hang: () => send(() => new Promise(() => {})),
    // As a transaction does that Prisma ends after its 5 s, with no connection having answered.
    timeOut: () => send(() => new Promise((_resolve, reject) => { setTimeout(() => reject(new Error('expired')), 5_000) })),
    $disconnect: async () => {},
  } as never }, { queries: 5, hungMs: 60_000, floorMs: 300_000, laterFloorMs: null, checkMs: 5_000 }) as unknown as { hang(): Promise<void>; timeOut(): Promise<void> }
  const stop = startRenewing()
  for (let i = 0; i < 5; i++) db.hang().catch(() => {})
  await vi.advanceTimersByTimeAsync(40_000)
  db.timeOut().catch(() => {})
  await vi.advanceTimersByTimeAsync(30_000)
  expect(made).toHaveBeenCalledTimes(2)
  stop()
})

it('hung queries are not failed while a new client would hang as well: what holds their place would let more in', async () => {
  let answers = false
  const db = renewingClient('test', (send) => ({ hang: () => send(() => new Promise(() => {})), $disconnect: async () => {} }) as never,
    { queries: 5, hungMs: 60_000, floorMs: 300_000, laterFloorMs: null, checkMs: 5_000 }, async () => { if (!answers) throw new Error('members are behind') }) as unknown as { hang(): Promise<void> }
  const stop = startRenewing()
  const failed = vi.fn()
  for (let i = 0; i < 4; i++) db.hang().catch(failed)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(failed).not.toHaveBeenCalled()
  answers = true
  await vi.advanceTimersByTimeAsync(10_000)
  expect(failed).toHaveBeenCalledTimes(4)
  stop()
})

it('a transaction whose end is never answered fails for its caller too', async () => {
  const db = renewingClient('test', () => ({ $transaction: () => new Promise(() => {}), $disconnect: async () => {} }) as never,
    { queries: 5, hungMs: 60_000, floorMs: 300_000, laterFloorMs: null, checkMs: 5_000 })
  const stop = startRenewing()
  const failed = vi.fn()
  db.$transaction([]).catch(failed)
  await vi.advanceTimersByTimeAsync(70_000)
  expect(failed).toHaveBeenCalledTimes(1)
  stop()
})

/** A client of which every query hangs, with the limits of the requests' one. */
const hanging = (limits = {}, answers?: () => Promise<unknown>) => {
  const made = vi.fn()
  const db = renewingClient('test', (send) => { made(); return { hang: () => send(() => new Promise(() => {})), $disconnect: async () => {} } as never },
    { ...REQUEST_LIMITS, ...limits }, answers) as unknown as { hang(): Promise<void> }
  return { made, hang: (n: number) => { for (let i = 0; i < n; i++) db.hang().catch(() => {}) } }
}

it('no new client is made while the database does not answer: it would hang as well', async () => {
  let answers = false
  const { made, hang } = hanging({}, async () => { if (!answers) throw new Error('no answer') })
  const stop = startRenewing()
  hang(5)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(made).toHaveBeenCalledTimes(1)
  answers = true
  await vi.advanceTimersByTimeAsync(10_000)
  expect(made).toHaveBeenCalledTimes(2)
  stop()
})

it('a client that keeps hanging is replaced a few times an hour, and no more', async () => {
  const { made, hang } = hanging()
  const stop = startRenewing()
  for (let minute = 0; minute < 55; minute++) { hang(5); await vi.advanceTimersByTimeAsync(60_000) }
  expect(made).toHaveBeenCalledTimes(1 + RENEWALS)
  for (let minute = 0; minute < 15; minute++) { hang(5); await vi.advanceTimersByTimeAsync(60_000) }
  expect(made.mock.calls.length).toBeGreaterThan(1 + RENEWALS)
  stop()
})

it('a process that never starts it keeps its client, however long its queries', async () => {
  const { made, hang } = hanging()
  hang(10)
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(made).toHaveBeenCalledTimes(1)
})
