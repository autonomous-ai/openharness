import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openReach, type Reach } from './reach.js'
import { type Taken, untilFree } from './reason.js'

let reach: Reach, probes: number, roomy: number, answers: Taken, changes: boolean[], hours: Array<number | undefined>
beforeEach(() => {
  vi.useFakeTimers()
  probes = roomy = 0
  answers = 'refused'
  changes = []
  hours = []
  reach = openReach({ log: () => {}, trace: () => 's', changed: (isOut) => { changes.push(isOut); hours.push(reach.until()) }, probe: async (isUsedUp) => { probes++; if (isUsedUp) roomy++; return answers } })
})
afterEach(() => { reach.close(); vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

it('is out with the first refusal, and nothing begins until the model answers again', async () => {
  reach.took(true)
  expect([reach.isOut(), untilFree(), changes]).toEqual([false, undefined, []])
  reach.took(false)
  reach.took(false)
  expect(await reach.check()).toBe(true)
  expect([reach.isOut(), changes, probes]).toEqual([true, [true], 1])
  probes = 0
  expect(untilFree()).toBeInstanceOf(Promise)
  // After 5, 10 and 20 s, then every 30: ten tries in four minutes, where the looks had asked 246 times in fifteen.
  const at: number[] = []
  for (let s = 1; s <= 125; s++) { const before = probes; await pass(1_000); if (probes > before) at.push(s) }
  expect(at).toEqual([5, 15, 35, 65, 95, 125])
  answers = 'took'
  await pass(30_000)
  expect([reach.isOut(), changes, untilFree()]).toEqual([false, [true, false], undefined])
  await pass(120_000)
  expect(probes).toBe(7)
})

it('is tried at once at a touch, once for more of them, and stays out where it was not reached', async () => {
  reach.took(false)
  await reach.check()
  answers = 'none'
  expect(await Promise.all([reach.tryNow(), reach.tryNow()])).toEqual([false, false])
  expect(probes).toBe(2)
  answers = 'took'
  expect(await reach.tryNow()).toBe(true)
  // While it answers, a try is only that.
  expect(await reach.tryNow()).toBe(true)
  expect(changes).toEqual([true, false])
})

it('is not out for one text that is refused, where a plain word is answered, nor where nobody knows', async () => {
  for (const said of ['took', 'none'] as const) {
    answers = said
    for (let i = 0; i < 3; i++) { reach.took(false); expect(await reach.check()).toBe(false) }
  }
  await pass(60_000)
  expect([changes, probes, untilFree()]).toEqual([[], 6, undefined])
})

it('holds nothing once it is closed', async () => {
  reach.took(false)
  await reach.check()
  reach.close()
  expect(untilFree()).toBeUndefined()
})

it('is not asked by itself before its day is over, and then at once', async () => {
  const until = Date.now() + 13 * 3_600_000
  answers = { until }
  reach.took(false)
  expect(await reach.check()).toBe(true)
  expect([changes, probes, reach.until()]).toEqual([[true], 1, until])
  for (let hour = 0; hour < 12; hour++) { await pass(3_600_000); reach.took(false); expect(await reach.check()).toBe(true) }
  expect(probes).toBe(1)
  answers = 'took'
  await pass(3_600_000)
  expect([changes, probes, reach.isOut(), reach.until()]).toEqual([[true, false], 2, false, undefined])
})

// On 2026-12-31 the day's allowance was raised two minutes after it was used up.
it('is asked at a touch while its day is used up, once a minute at most, and is back at once where it answers', async () => {
  answers = { until: Date.now() + 13 * 3_600_000 }
  reach.took(false)
  await reach.check()
  expect([await reach.tryNow(), probes]).toEqual([false, 1])
  await pass(61_000)
  expect(await Promise.all([reach.tryNow(), reach.tryNow()])).toEqual([false, false])
  expect([await reach.tryNow(), probes]).toEqual([false, 2])
  await pass(61_000)
  answers = 'took'
  expect([await reach.tryNow(), probes, changes, reach.until()]).toEqual([true, 3, [true, false], undefined])
})

it('is asked as soon as a computer that slept past that hour is awake', async () => {
  answers = { until: Date.now() + 13 * 3_600_000 }
  reach.took(false)
  await reach.check()
  // Its timers stood still meanwhile.
  vi.setSystemTime(Date.now() + 14 * 3_600_000)
  answers = 'took'
  await pass(60_000)
  expect([changes, probes]).toEqual([[true, false], 2])
})

// The server refuses only what is more than is left: each question was refused, and the plain word was answered each time.
it('believes the hour that a refused call names, and no small answer after it', async () => {
  answers = 'took'
  const until = Date.now() + 13 * 3_600_000
  reach.took(false, until)
  expect([reach.isOut(), reach.until(), probes]).toEqual([true, until, 0])
  reach.took(true)
  reach.took(false, until + 200)
  expect([reach.isOut(), changes]).toEqual([true, [true]])
  // At a touch it is asked with room for a whole turn.
  await pass(61_000)
  expect([await reach.tryNow(), probes, roomy, changes]).toEqual([true, 1, 1, [true, false]])
})

it('says no hour that is past, where it fails otherwise by then', async () => {
  const until = Date.now() + 13 * 3_600_000
  reach.took(false, until)
  answers = 'none'
  await pass(12 * 3_600_000)
  expect(await reach.tryNow()).toBe(false)
  expect([hours, reach.until()]).toEqual([[until], until])
  await pass(3_600_000)
  expect([reach.isOut(), changes, hours]).toEqual([true, [true, true], [until, undefined]])
  // And is tried as any that refuses.
  answers = 'took'
  await pass(5_000)
  expect(reach.isOut()).toBe(false)
})
