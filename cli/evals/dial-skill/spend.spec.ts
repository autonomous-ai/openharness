import { describe, expect, it } from 'vitest'
import { costOf, cutUsd, guardCost, JUDGE_RESERVE_USD, judgeReserveUsd, RUN_RESERVE_USD, SpendGuard } from './lib/spend.js'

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

describe('guardCost beside Codex', () => {
  it.each(['gpt-6.3-astra', 'gpt-6.2-sol'])("a Codex row of %s costs its judge's calls alone", (model) => {
    expect(costOf(model, USAGE)).toBe(0)
    expect(guardCost({ model, usage: USAGE, judge_model: 'claude-opus-5-5', judge_usage: JUDGE_USAGE })).toBeCloseTo(0.003, 12)
  })

  it('an unpriced Claude call is still priced at the highest known price', () => {
    expect(costOf('claude-sonnet-5', USAGE)).toBeNull()
    expect(guardCost({ model: 'claude-sonnet-5', usage: USAGE })).toBeCloseTo(costOf('claude-opus-5-5', USAGE)!, 12)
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

  it('lets 8 judged cases of $0.0343 fit in $0.30', () => {
    expect(JUDGE_RESERVE_USD).toBe(0.035)
    const guard = new SpendGuard(0.3, 0)
    const judged = { model: 'gpt-6.2-sol', usage: USAGE, judge_model: 'claude-opus-5-5', judge_usage: { input_tokens: 8575, output_tokens: 0 } }
    for (let n = 1; n <= 8; n++) {
      expect(guard.mayStart(0, JUDGE_RESERVE_USD), `case ${n}`).toBe(true)
      expect(guard.add(judged)).toBeCloseTo(0.0343, 12)
    }
    expect(guard.mayStart(0, JUDGE_RESERVE_USD)).toBe(false)
    // Nothing judges a no-need case, so it reserves nothing.
    for (let n = 1; n <= 5; n++) expect(guard.mayStart(0, 0), `no-need case ${n}`).toBe(true)
  })

  it("keeps for a case's judge the reserve of the calls it makes: none, a need case's two, a tempt task's three, or a tempt lead's four", () => {
    // A third call reads the answer again, and a lead's fourth its words to its workers: each is taken to cost as much as
    // the two did.
    expect([judgeReserveUsd(0), judgeReserveUsd(2), judgeReserveUsd(3), judgeReserveUsd(4)]).toEqual([0, JUDGE_RESERVE_USD, 2 * JUDGE_RESERVE_USD, 3 * JUDGE_RESERVE_USD])
  })

  it("keeps a run's reserve for each case in flight, whatever the next one reserves", () => {
    const guard = new SpendGuard(3, 0)
    expect(guard.mayStart(2, 0)).toBe(true)
    expect(guard.mayStart(2)).toBe(false)
    expect(guard.mayStart(3, 0)).toBe(false)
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
