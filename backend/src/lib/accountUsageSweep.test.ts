import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('./accountUsage.js', () => ({ accountUsageFrom: vi.fn() }))
vi.mock('./accountUsageRows.js', () => ({ deleteAccountUsage: vi.fn() }))
import { startAccountUsageSweep, type SweepStep } from './accountUsageSweep.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const MINUTE = 60_000, HOUR = 60 * MINUTE
const NOON = Date.parse('2026-12-20T12:00:00Z')
const step = (change: Partial<SweepStep> = {}): SweepStep => ({ accounts: 20, removed: 0, done: false, ...change })

function sweeping(at: number, answer: () => Promise<SweepStep>) {
  vi.setSystemTime(at)
  const taken = vi.fn(answer), pass = vi.fn((_db: unknown, _accounts: number) => taken), log = { info: vi.fn(), error: vi.fn() }
  return { taken, pass, log, stop: startAccountUsageSweep({} as never, { pass, log }) }
}

it('takes one small step a minute until the walk ends, then waits for the next day', async () => {
  let n = 0
  const { taken, pass, log, stop } = sweeping(NOON, async () => step(++n % 3 ? { removed: 1 } : { removed: 1, done: true, rows: { account_usage_days: 7, account_usage_dials: 1 } }))
  expect(taken).not.toHaveBeenCalled() // never at the start: every release restarts the worker
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(taken).toHaveBeenCalledTimes(3)
  expect(pass).toHaveBeenCalledExactlyOnceWith({}, 40)
  expect(log.info).toHaveBeenCalledExactlyOnceWith(expect.any(String), { accounts: 60, removed: 3, account_usage_days: 7, account_usage_dials: 1 })
  await vi.advanceTimersByTimeAsync(13 * HOUR)
  expect(taken).toHaveBeenCalledTimes(6)
  stop()
  await vi.advanceTimersByTimeAsync(24 * HOUR)
  expect(taken).toHaveBeenCalledTimes(6)
})

it('takes no step within half an hour of the turn of the UTC day', async () => {
  const at: number[] = []
  const { stop } = sweeping(NOON, async () => { at.push(Date.now() % (24 * HOUR)); return step() })
  await vi.advanceTimersByTimeAsync(36 * HOUR)
  stop()
  expect(at.length).toBeGreaterThan(1000)
  expect(Math.min(...at)).toBeGreaterThanOrEqual(HOUR / 2)
  expect(Math.max(...at)).toBeLessThan(23.5 * HOUR)
})

it('skips a step while the last one still runs, and says so when a day was not enough', async () => {
  let end = (_: SweepStep) => {}
  const { taken, pass, log, stop } = sweeping(NOON, () => new Promise(resolve => { end = resolve }))
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  expect(taken).toHaveBeenCalledTimes(1)
  end(step())
  await vi.advanceTimersByTimeAsync(MINUTE)
  expect(taken).toHaveBeenCalledTimes(2)
  end(step())
  await vi.advanceTimersByTimeAsync(24 * HOUR)
  end(step())
  await vi.advanceTimersByTimeAsync(MINUTE)
  expect(log.error).toHaveBeenCalledWith(expect.stringContaining('did not end in a day'))
  expect(pass).toHaveBeenCalledTimes(1)
  stop()
})

it('says each day that a step never ended: until then the pass stands still', async () => {
  const { taken, log, stop } = sweeping(NOON, () => new Promise(() => {}))
  await vi.advanceTimersByTimeAsync(5 * 24 * HOUR)
  stop()
  expect(taken).toHaveBeenCalledTimes(1)
  expect(log.error).toHaveBeenCalledTimes(5)
  expect(log.error).toHaveBeenCalledWith(expect.stringContaining('still waits for the database'))
})

it('logs nothing on a day with no rows', async () => {
  const { log, stop } = sweeping(NOON, async () => step({ accounts: 0, done: true, rows: { account_usage_days: 0, account_usage_dials: 0 } }))
  await vi.advanceTimersByTimeAsync(3 * MINUTE)
  stop()
  expect(log.info).not.toHaveBeenCalled()
})

it('logs each failed step without its error, which may hold an account, and tries again', async () => {
  let n = 0
  const { log, stop } = sweeping(NOON, async () => { if (++n < 3) throw new Error('CANARY'); return step({ done: true }) })
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  stop()
  expect(n).toBe(3)
  expect(log.error).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(log.error.mock.calls)).not.toContain('CANARY')
})
