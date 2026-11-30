import { describe, expect, it } from 'vitest'
import { chargeOf, costOf, cutUsd, guardCost, RUN_RESERVE_USD, SpendGuard, toReserve } from './lib/spend.js'

const USAGE = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 2000 }
const JUDGE_USAGE = { input_tokens: 500, output_tokens: 50 }

describe('guardCost', () => {
  it('prices agent and judge calls as the summary does', () => {
    const billed = { model: 'claude-opus-5-5', usage: USAGE, judge_model: 'claude-opus-5-5', judge_usage: JUDGE_USAGE }
    expect(guardCost(billed)).toBeCloseTo(costOf('claude-opus-5-5', USAGE)! + costOf('claude-opus-5-5', JUDGE_USAGE)!, 12)
    // $0.024 for the run, $0.003 for its judge.
    expect(guardCost(billed)).toBeCloseTo(0.027, 12)
  })

  it('prices a call whose model has no price at the highest known price', () => {
    const usage = { input_tokens: 1000, output_tokens: 100 }
    expect(costOf('claude-sonnet-5', usage)).toBeNull()
    // claude-opus-5-5's $4 in and $20 out are the highest known: $0.006 for each unpriced call.
    expect(guardCost({ model: 'claude-sonnet-5', usage, judge_model: null, judge_usage: usage })).toBeCloseTo(0.012, 12)
  })

  it('adds what a row charges its cut runs beyond their printed usage', () => {
    expect(guardCost({ model: 'claude-opus-5-5', usage: USAGE, cut_usd: 1.2 })).toBeCloseTo(0.024 + 1.2, 12)
  })
})

describe('cutUsd', () => {
  it("charges a run cut before its result event up to its reserve, as its output is a floor", () => {
    // $0.024 printed: the rest of the $1.50 reserve is charged beside it.
    expect(cutUsd({ model: 'claude-opus-5-5', usage: USAGE, cut: true })).toBeCloseTo(RUN_RESERVE_USD - 0.024, 12)
    // $2 printed already passes the reserve: nothing beside it.
    expect(cutUsd({ model: 'claude-opus-5-5', usage: { input_tokens: 500_000, output_tokens: 0 }, cut: true })).toBe(0)
  })

  it('charges nothing beside a run that printed its result event', () => {
    expect(cutUsd({ model: 'claude-opus-5-5', usage: USAGE })).toBe(0)
  })
})

describe('chargeOf', () => {
  const ENDED = { model: 'claude-opus-5-5', usage: USAGE }
  const usd = (charge: ReturnType<typeof chargeOf>) => guardCost(charge) + cutUsd(charge)

  it("is what a failed run's error says it spent", () => {
    expect(chargeOf({ model: 'claude-opus-5-5', usage: USAGE })).toEqual(ENDED)
    expect(usd(chargeOf({ model: 'claude-opus-5-5', usage: USAGE }))).toBeCloseTo(0.024, 12)
  })

  it('adds what the turn before it spent, as both were billed', () => {
    const charge = chargeOf({ model: 'claude-opus-5-5', usage: JUDGE_USAGE }, ENDED)

    expect(charge).toEqual({ model: 'claude-opus-5-5', usage: { ...USAGE, input_tokens: 1500, output_tokens: 150 } })
    expect(usd(charge)).toBeCloseTo(0.027, 12)
  })

  // Claude had started: a stream that cannot be read, or a sweep that failed, was billed as any run is.
  it('charges an error that says nothing of its spend as a run cut short, so the cap never counts it free', () => {
    expect(chargeOf({})).toEqual({ cut: true })
    expect(usd(chargeOf({}))).toBe(RUN_RESERVE_USD)
    expect(chargeOf({}, ENDED)).toEqual({ ...ENDED, cut: true })
    expect(usd(chargeOf({}, ENDED))).toBeCloseTo(RUN_RESERVE_USD, 12)
  })

  it('keeps that either turn was cut', () => {
    expect(chargeOf({ ...ENDED, cut: true })).toEqual({ ...ENDED, cut: true })
    expect(chargeOf(ENDED, { ...ENDED, cut: true })).toMatchObject({ cut: true })
  })
})

// A case stopped at its ceiling, or a judge call that gave nothing to read, was billed for more than the row can say.
describe('toReserve', () => {
  const ROW = { model: 'claude-opus-5-5', usage: USAGE, judge_model: 'claude-opus-5-5', judge_usage: JUDGE_USAGE, rep: 1 }

  it('charges a row that says less than its reserve the reserve, what is there kept', () => {
    expect(toReserve(ROW)).toMatchObject(ROW)
    expect(guardCost(toReserve(ROW))).toBeCloseTo(RUN_RESERVE_USD, 12)
    expect(guardCost(toReserve({ ...ROW, cut_usd: 0.5 }))).toBeCloseTo(RUN_RESERVE_USD, 12)
    expect(guardCost(toReserve({}))).toBe(RUN_RESERVE_USD)
  })

  it('leaves a row charged the reserve or more as it is', () => {
    const charged = { ...ROW, cut_usd: RUN_RESERVE_USD }
    expect(toReserve(charged)).toBe(charged)
  })
})

describe('SpendGuard', () => {
  it('lets a case start while the spend, a reserve for it and one for each case in flight stay within the cap', () => {
    expect(RUN_RESERVE_USD).toBe(1.5)
    const guard = new SpendGuard(10, 5.5)
    expect(guard.mayStart(0)).toBe(true)
    // $5.50 + 3 × $1.50 is the cap exactly.
    expect(guard.mayStart(2)).toBe(true)
  })

  it('refuses the case that would pass the cap', () => {
    const guard = new SpendGuard(10, 5.5)
    expect(guard.mayStart(3)).toBe(false)
    expect(new SpendGuard(10, 9).mayStart(0)).toBe(false)
  })

  it('adds what each finished case or probe cost', () => {
    const guard = new SpendGuard(9.5, 8)
    expect(guard.mayStart(0)).toBe(true)
    guard.add({ model: 'claude-opus-5-5', usage: USAGE, judge_model: 'claude-opus-5-5', judge_usage: JUDGE_USAGE })
    // A probe row carries no judge.
    guard.add({ model: 'claude-opus-5-5', usage: JUDGE_USAGE })
    expect(guard.spentUsd).toBeCloseTo(8.03, 12)
    expect(guard.mayStart(0)).toBe(false)
  })

  it("adds a case's row less the dollars of it already added, as its failed attempts are when they happen", () => {
    const guard = new SpendGuard(10, 0)
    const attempt = { model: 'claude-opus-5-5', usage: { input_tokens: 250_000, output_tokens: 0 } }

    // $1 at $4 a million input tokens.
    const counted = guard.add(attempt)
    expect(counted).toBeCloseTo(1, 12)
    // The row holds the failed attempt and the one that scored, $1 each.
    guard.add({ ...attempt, usage: { input_tokens: 500_000, output_tokens: 0 } }, counted)

    expect(guard.spentUsd).toBeCloseTo(2, 12)
  })
})
