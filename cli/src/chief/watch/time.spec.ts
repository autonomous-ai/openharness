import { expect, it } from 'vitest'
import type { Brief } from './protocol.js'
import { tookOf } from './time.js'

const at = (ms: number): string => new Date(Date.UTC(2026, 11, 29, 10) + ms).toISOString()
const step = (kind: Brief['kind'], from: number, more: Partial<Brief> = {}): Brief => ({ id: kind, at: at(from), kind, title: '', ...more })
const heard = step('heard', 0, { ms: 3_000, spent: [{ what: 'They spoke', ms: 2_000 }, { what: 'Their words made out', ms: 1_000 }] })
const voice = { spent: [{ what: 'Its voice made', ms: 700 }, { what: 'Sent to the Pro', ms: 200 }] }

it('counts from the last word they said to the first they hear, and every moment once', () => {
  const took = tookOf(heard, [step('talk', 3_050, { ms: 4_000, runs: [{ ms: 3_500, waited: 400, first: 3_000 }] })], step('said', 7_100, voice))!
  expect(took).toEqual({ ms: 6_000, parts: [
    { what: 'Your words made out', ms: 1_000 }, { what: 'Waited for the model', ms: 400 }, { what: 'To the model\'s first word', ms: 3_000 }, { what: 'The rest of its words', ms: 500 },
    { what: 'Chief\'s own code', ms: 200 }, { what: 'Its voice made', ms: 700 }, { what: 'Sent to the Pro', ms: 200 }] })
  expect(took.parts.reduce((all, one) => all + one.ms, 0)).toBe(took.ms)
})

it('tells its tools and a second asking apart, and never counts past what was said before the model was done', () => {
  const runs = [{ ms: 1_000, tools: 300 }, { ms: 5_000, waited: 100 }]
  const took = tookOf(heard, [step('talk', 3_000, { runs })], step('said', 5_000, voice))!
  expect(took.parts.slice(1, 4)).toEqual([{ what: 'The model', ms: 700 }, { what: 'Its tools', ms: 300 }, { what: 'The model asked again', ms: 1_000 }])
  expect(took.ms).toBe(3_900)
})

it('says what it can of a step from before the times were written, and nothing of what came first', () => {
  expect(tookOf(step('heard', 0), [], step('said', 7_800))).toEqual({ ms: 7_800, parts: [{ what: 'Chief\'s own code', ms: 7_800 }], without: 'voice' })
  expect(tookOf(heard, [], step('said', 1_000))).toBeNull()
})
