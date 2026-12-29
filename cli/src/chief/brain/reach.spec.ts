import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openReach, type Reach } from './reach.js'
import { untilFree } from './reason.js'

let reach: Reach, probes: number, answers: 'took' | 'refused' | 'none', changes: boolean[]
beforeEach(() => {
  vi.useFakeTimers()
  probes = 0
  answers = 'refused'
  changes = []
  reach = openReach({ log: () => {}, trace: () => 's', changed: (isOut) => changes.push(isOut), probe: async () => { probes++; return answers } })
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
