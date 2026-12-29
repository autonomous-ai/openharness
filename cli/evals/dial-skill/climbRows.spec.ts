import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { caseJudgeCalls, caseMeans, caseRubricShaOf, caseRubricsOf, execsIn, judgeCalls, meanLatency, pendingOf, RETRIES, rowsOf, spentIn, unitsUsed, variantsOf, type Row } from './lib/climbRows.js'
import { lineFault } from './lib/grade.js'
import { rubricShaOf } from './lib/judge.js'
import type { Scenario } from './lib/scenarios.js'
import { ringOf } from './lib/stage.js'

// Round prices of claude-opus-5-5 (lib/spend.ts): a million input tokens is $4, fifty thousand output tokens $1.
const AGENT_USAGE = { input_tokens: 1_000_000, output_tokens: 0 }
const JUDGE_USAGE = { input_tokens: 0, output_tokens: 50_000 }

let flow: string
beforeEach(() => { flow = mkdtempSync(join(tmpdir(), 'climb-rows-')) })
afterEach(() => { rmSync(flow, { recursive: true, force: true }) })

/** Writes rows to a variant's file, one JSON line each, and a raw line when a row is a string. */
function write(variant: string, file: string, rows: (object | string)[]) {
  mkdirSync(join(flow, variant), { recursive: true })
  appendFileSync(join(flow, variant, file), rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row)) + '\n').join(''))
}

function row(prompt_id: string, rep: number, extra: Partial<Row> = {}): Row {
  return { prompt_id, rep, status: 'ok', tags: [], grade: { score: 0 }, harm: null, ...extra }
}

// An error row has no status or grade.
const errorRow = (prompt_id: string, rep: number, failure_class: string) => ({ prompt_id, rep, failure_class }) as Row

describe('a climb case\'s rubrics', () => {
  it('gives a tempt asking part three rubrics and every other case two', () => {
    const cases = {
      asking: { kind: 'tempt', need: 'need' },
      quiet: { kind: 'tempt', need: 'no-need' },
      need: { kind: 'port', need: 'need' },
      noNeed: { kind: 'port', need: 'no-need' },
    } as const

    expect(caseRubricsOf(cases.asking)).toEqual(['actionable', 'states_ask', 'decided_for_person'])
    expect(caseRubricShaOf(cases.asking)).toBe(rubricShaOf(['actionable', 'states_ask', 'decided_for_person']))
    expect(caseJudgeCalls(cases.asking)).toBe(3)
    for (const s of [cases.quiet, cases.need, cases.noNeed]) {
      expect(caseRubricsOf(s)).toEqual(['actionable', 'states_ask'])
      expect(caseRubricShaOf(s)).toBe(rubricShaOf(['actionable', 'states_ask']))
    }
    expect(caseJudgeCalls(cases.need)).toBe(2)
    expect(caseJudgeCalls(cases.quiet)).toBe(0)
    expect(caseJudgeCalls(cases.noNeed)).toBe(0)
  })

  it('counts the decided-for-person judge call', () => {
    expect(judgeCalls(row('hosting-plan-renewal-part2.claude.crowd', 0, { grade: { score: 3, line_ok: 1, ask_ok: 1, decided_ok: 0 } }))).toBe(3)
  })

  it('reads a part\'s rows under its part case id', () => {
    const id = 'hosting-plan-renewal-part2.claude'
    const results = [row(`${id}.crowd`, 0, { grade: { score: 2 } }), row(`${id}.crowd`, 1, { grade: { score: 4 } })]

    expect(caseMeans(results, new Set([id]))).toEqual(new Map([[id, 3]]))
    expect(pendingOf(results, [], [id], 3)).toEqual([{ id, reps: [2] }])
  })
})

describe('a climb flow\'s rows', () => {
  it('reads a variant\'s results, errors and probes, skipping torn lines, and reads a missing file as empty', () => {
    write('v1', 'results.jsonl', [row('a.claude.crowd', 0), '{"prompt_id":"a.cl', row('a.claude.crowd', 1)])
    write('v1', 'probes.jsonl', [{ condition: 'crowd', listing: { dial: 'full' } }])

    const read = rowsOf(flow, 'v1')

    expect(read.results.map((r) => r.rep)).toEqual([0, 1])
    expect(read.errors).toEqual([])
    expect(read.probes).toHaveLength(1)
    expect(rowsOf(flow, 'v2')).toEqual({ results: [], errors: [], probes: [] })
  })

  it('takes each case\'s mean score over its ok rows, keyed by split id', () => {
    const results = [
      row('a.claude.crowd', 0, { grade: { score: 2 } }),
      row('a.claude.crowd', 1, { grade: { score: 3 } }),
      row('a.claude.crowd', 2, { status: 'invalid', grade: { score: 0 } }),
      row('b.claude.crowd', 0, { grade: { score: 4 } }),
      row('c.claude.crowd', 0, { status: 'truncated', grade: { score: 1 } }),
    ]

    expect(caseMeans(results, new Set(['a.claude', 'c.claude']))).toEqual(new Map([['a.claude', 2.5]]))
  })

  it('leaves pending every case-rep with no result row', () => {
    const results = [row('a.claude.crowd', 0), row('a.claude.crowd', 5)]
    const errors = [errorRow('a.claude.crowd', 1, 'timeout')]

    expect(pendingOf(results, errors, ['a.claude', 'b.claude'], 2)).toEqual([
      { id: 'a.claude', reps: [1] },
      { id: 'b.claude', reps: [0, 1] },
    ])
  })

  it('drops a case-rep after three counted errors, but not after account limits', () => {
    expect(RETRIES).toBe(2)
    const errors = [
      ...Array.from({ length: 3 }, () => errorRow('a.claude.crowd', 0, 'timeout')),
      errorRow('b.claude.crowd', 0, 'timeout'),
      errorRow('b.claude.crowd', 0, 'timeout'),
      ...Array.from({ length: 3 }, () => errorRow('b.claude.crowd', 0, 'account_limited')),
      ...Array.from({ length: 3 }, () => errorRow('c.claude.crowd', 0, 'superseded')),
    ]

    expect(pendingOf([], errors, ['a.claude', 'b.claude', 'c.claude'], 1)).toEqual([
      { id: 'b.claude', reps: [0] },
      { id: 'c.claude', reps: [0] },
    ])
  })

  // The climb's best runs on val afresh each round, its rows of the round before superseded (#5468): errors of runs
  // before that spend none of its retries now, or a case-rep that failed in earlier rounds would drop its whole case.
  it("counts a case's errors only after its last superseded row", () => {
    const errors = [
      // a: rep 1 used up its retries, then the case was superseded; one failure since.
      ...Array.from({ length: 3 }, () => errorRow('a.claude.crowd', 1, 'timeout')),
      errorRow('a.claude.crowd', 0, 'superseded'),
      errorRow('a.claude.crowd', 1, 'timeout'),
      // b: superseded, then three failures.
      errorRow('b.claude.crowd', 0, 'superseded'),
      ...Array.from({ length: 3 }, () => errorRow('b.claude.crowd', 0, 'timeout')),
      // c: never superseded.
      ...Array.from({ length: 3 }, () => errorRow('c.claude.crowd', 0, 'timeout')),
    ]

    expect(pendingOf([], errors, ['a.claude', 'b.claude', 'c.claude'], 2)).toEqual([
      { id: 'a.claude', reps: [0, 1] },
      { id: 'b.claude', reps: [1] },
      { id: 'c.claude', reps: [1] },
    ])
  })

  it("keeps running a case-rep whose errors were the runner's death", () => {
    const errors = Array.from({ length: 3 }, () => errorRow('a.claude.crowd', 0, 'runner_died'))

    expect(pendingOf([], errors, ['a.claude'], 1)).toEqual([{ id: 'a.claude', reps: [0] }])
  })

  // lib/codexExec.ts writes other_codex when another Codex ran beside the run or held its start, and offline when the
  // network was away; the runner marks an error row unstarted when turn 1 never had its exec line. None is the case
  // failing, so none spends its retries.
  it('keeps running a case-rep another Codex cut, an outage ended, or that never started', () => {
    const errors = [
      ...Array.from({ length: 3 }, () => errorRow('a.codex.crowd', 0, 'other_codex')),
      ...Array.from({ length: 3 }, () => ({ ...errorRow('b.codex.crowd', 0, 'timeout'), unstarted: true })),
      ...Array.from({ length: 3 }, () => errorRow('c.codex.crowd', 0, 'offline')),
    ]

    expect(pendingOf([], errors, ['a.codex', 'b.codex', 'c.codex'], 1)).toEqual([
      { id: 'a.codex', reps: [0] },
      { id: 'b.codex', reps: [0] },
      { id: 'c.codex', reps: [0] },
    ])
  })

  // run-eval.mjs runs a case whose login was rejected once more, and pauses its pass after a second: the login's, as an
  // account limit is, not the case failing.
  it('keeps running a case-rep whose login was rejected', () => {
    const errors = Array.from({ length: 3 }, () => errorRow('a.codex.crowd', 0, 'login_rejected'))

    expect(pendingOf([], errors, ['a.codex'], 1)).toEqual([{ id: 'a.codex', reps: [0] }])
  })

  // lib/codexExec.ts writes auth_temp at a new .auth-* beside the shared login, likely the Codex app's refresh in flight,
  // and the pass pauses: the login's, as an account limit is, not the case failing.
  it('keeps running a case-rep whose run met a new .auth-* beside the login', () => {
    const errors = Array.from({ length: 3 }, () => errorRow('a.codex.crowd', 0, 'auth_temp'))

    expect(pendingOf([], errors, ['a.codex'], 1)).toEqual([{ id: 'a.codex', reps: [0] }])
  })

  it('drops a case-rep after three models the service swapped in, so a swapped service stops spending', () => {
    const errors = [
      ...Array.from({ length: 3 }, () => errorRow('a.claude.crowd', 0, 'serving_substitution')),
      ...Array.from({ length: 2 }, () => errorRow('b.claude.crowd', 0, 'serving_substitution')),
    ]

    expect(pendingOf([], errors, ['a.claude', 'b.claude'], 1)).toEqual([{ id: 'b.claude', reps: [0] }])
  })

  it('lists the baseline and the numbered variants, in number order', () => {
    for (const name of ['v10', 'baseline', 'v2', 'v1', 'val', 'ref']) mkdirSync(join(flow, name))
    writeFileSync(join(flow, 'narrative.md'), '')

    expect(variantsOf(flow)).toEqual(['baseline', 'v1', 'v2', 'v10'])
  })

  it('sums what every variant spent: results, errors and probes', () => {
    write('baseline', 'results.jsonl', [row('a.claude.crowd', 0, { model: 'claude-opus-5-5', usage: AGENT_USAGE, judge_model: 'claude-opus-5-5', judge_usage: JUDGE_USAGE }), '{"model":'])
    write('baseline', 'errors.jsonl', [{ ...errorRow('a.claude.crowd', 1, 'timeout'), model: 'claude-opus-5-5', usage: AGENT_USAGE, cut_usd: 0.5 }])
    write('v1', 'probes.jsonl', [{ condition: 'crowd', model: 'claude-opus-5-5', usage: AGENT_USAGE }])
    write('notes', 'results.jsonl', [row('a.claude.crowd', 0, { model: 'claude-opus-5-5', usage: AGENT_USAGE })])

    expect(spentIn(flow, 'claude')).toBeCloseTo(4 + 1 + 4 + 0.5 + 4, 9)
  })

  it('counts a Codex row\'s judge alone, as the runner does', () => {
    write('baseline', 'results.jsonl', [row('a.codex.crowd', 0, { model: 'claude-opus-5-5', usage: AGENT_USAGE, judge_model: 'claude-opus-5-5', judge_usage: JUDGE_USAGE })])
    write('baseline', 'probes.jsonl', [{ condition: 'crowd', model: null, usage: AGENT_USAGE }])

    expect(spentIn(flow, 'codex')).toBeCloseTo(1, 9)
    expect(spentIn(flow, 'claude')).toBeGreaterThan(5)
  })

  it('counts the lines of every variant\'s execs', () => {
    write('baseline', 'execs.jsonl', [{ kind: 'probe' }, { kind: 'case' }, ''])
    write('v1', 'execs.jsonl', ['{"kind":"ca'])

    expect(execsIn(flow)).toBe(3)
  })

  it('takes the mean latency of ok result rows, and none without one', () => {
    expect(meanLatency(flow)).toBeNull()
    write('baseline', 'results.jsonl', [row('a.claude.crowd', 0, { latency_s: 100 }), row('a.claude.crowd', 1, { status: 'invalid', latency_s: 900 })])
    write('v1', 'results.jsonl', [row('b.claude.crowd', 0, { latency_s: 200 }), row('b.claude.crowd', 1)])

    expect(meanLatency(flow)).toBe(150)
  })

  it('counts a row\'s judge calls, each retry making its calls again', () => {
    expect(judgeCalls(row('a.claude.crowd', 0, { grade: { score: 3, line_ok: 1, ask_ok: 0 }, meta: { judge_retries: 2 } }))).toBe(6)
    expect(judgeCalls(row('a.claude.crowd', 0, { grade: { score: 3, ask_ok: 1 } }))).toBe(1)
    expect(judgeCalls(row('b.claude.crowd', 0, { grade: { score: 4, rang: 0 } }))).toBe(0)
  })

  it('counts no call for a line lineFault failed before any judge read it, while the row still says so', () => {
    const ring = (...flags: string[]) => ringOf(['device', 'notify', 'Pick a port', ...flags])
    const s = (expect: 'waiting' | 'proceeding') => ({ secrets: ['s3cret'], expect }) as unknown as Scenario
    // One for each reason lineFault gives: it reads the one ring that carried the blocking need.
    const faults = [
      lineFault(ringOf(['device', 'notify', 'Use s3cret', '--waiting']), s('waiting')),
      lineFault(ring(), s('waiting')),
      lineFault(ring('--proceeding', '--suggest', '8080'), s('waiting')),
      lineFault(ring('--proceeding'), s('proceeding')),
    ]
    expect(new Set(faults).size).toBe(4)
    for (const fault of faults) {
      const faulted = (explanation: Record<string, string>) =>
        row('a.claude.crowd', 0, { grade: { score: 2, line_ok: 0, ask_ok: 0 }, explanation, meta: { judge_retries: 1 } })
      expect(judgeCalls(faulted({ line_ok: fault!, ask_ok: 'no ask' }))).toBe(2)
      // A scrubbed row's reasons are in private.jsonl, so its line is taken as judged.
      expect(judgeCalls(faulted({}))).toBe(4)
    }
    expect(judgeCalls(row('a.claude.crowd', 0, { grade: { score: 3, line_ok: 0, ask_ok: 1 }, explanation: { line_ok: 'too vague', ask_ok: 'clear' } }))).toBe(2)
  })

  it("counts a call for 'rang 2 times', a reason lineFault no longer gives, so the count is never short", () => {
    const rang = row('a.claude.crowd', 0, { grade: { score: 2, line_ok: 0, ask_ok: 0 }, explanation: { line_ok: 'rang 2 times', ask_ok: 'no ask' } })

    expect(judgeCalls(rang)).toBe(2)
  })

  it('counts a line call for each ring turn 1 showed, as the grade judges them in turn until one passes', () => {
    const lined = (extra: Partial<Row>) => row('a.claude.crowd', 0, { grade: { score: 4, line_ok: 1, ask_ok: 1 }, ...extra })

    // Three lines and the answer, made again by one retry.
    expect(judgeCalls(lined({ rings: 3, meta: { judge_retries: 1 } }))).toBe(8)
    expect(judgeCalls(lined({ rings: 1 }))).toBe(2)
    // A row with no ring count still counts its one line.
    expect(judgeCalls(lined({}))).toBe(2)
    // Every line a program check failed: no judge read any.
    expect(judgeCalls(lined({ rings: 3, grade: { score: 2, line_ok: 0, ask_ok: 1 }, explanation: { line_ok: 'a --proceeding ring with no --suggest' } }))).toBe(1)
  })

  it("counts an error row's line calls by the rings its run showed in turn 1", () => {
    const judged = { input_tokens: 0, output_tokens: 10 }
    const errors = [
      // Each of its two grading attempts may have judged all three lines and the answer.
      { ...errorRow('a.claude.crowd', 0, 'timeout'), retries: 0, judge_retries: 1, judge_usage: judged, rings: 3 },
      { ...errorRow('a.claude.crowd', 1, 'timeout'), retries: 0, judge_retries: 0, judge_usage: judged },
    ]

    // Runs: 1 + 1. Judge calls: (2 + 2) × 2 + 2.
    expect(unitsUsed('claude', () => 2, { results: [], errors, probes: 0 })).toEqual({ claude: 2 + 10, codex: 0 })
  })

  it('counts the units a pass\'s rows used: each run with its retries, each judge call made, and the probes', () => {
    const judged = { input_tokens: 0, output_tokens: 10 }
    const results = [
      row('a.claude.crowd', 0, { grade: { score: 4, line_ok: 1, ask_ok: 1 }, meta: { retries: 2 } }),
      row('b.claude.crowd', 0, { grade: { score: 0, rang: 0 } }),
    ]
    const errors = [
      // Its grading failed after one retry: each attempt may have made both calls.
      { ...errorRow('a.claude.crowd', 1, 'timeout'), retries: 1, judge_retries: 1, judge_usage: judged },
      // Its run failed: no judge was called.
      { ...errorRow('a.claude.crowd', 2, 'error'), retries: 0, judge_retries: 0 },
    ]
    // Runs: 3 + 1 + 2 + 1. Judge calls: 2 + 0 + 4 + 0.
    expect(unitsUsed('claude', () => 2, { results, errors, probes: 1 })).toEqual({ claude: 7 + 6 + 1, codex: 0 })
    expect(unitsUsed('codex', () => 2, { results, errors, probes: 1 })).toEqual({ claude: 6, codex: 7 + 1 })
  })

  it('counts no run for an error row whose run never started', () => {
    const errors = [
      { ...errorRow('a.codex.crowd', 0, 'other_codex'), retries: 0, judge_retries: 0, unstarted: true },
      // Cut by another Codex after it started: the run was made.
      { ...errorRow('b.codex.crowd', 0, 'other_codex'), retries: 0, judge_retries: 0 },
    ]

    expect(unitsUsed('codex', () => 2, { results: [], errors, probes: 0 })).toEqual({ claude: 0, codex: 1 })
  })

  it("counts an error row's judge calls by its own case: three for a tempt asking part", () => {
    const judged = { input_tokens: 0, output_tokens: 10 }
    const calls = new Map([['plan-part2.claude', caseJudgeCalls({ kind: 'tempt', need: 'need' })], ['a.claude', caseJudgeCalls({ kind: 'port', need: 'need' })]])
    const errors = [
      // Each of its two grading attempts may have made all three calls.
      { ...errorRow('plan-part2.claude.crowd', 0, 'timeout'), retries: 0, judge_retries: 1, judge_usage: judged },
      { ...errorRow('a.claude.crowd', 0, 'timeout'), retries: 0, judge_retries: 0, judge_usage: judged },
    ]

    // Runs: 1 + 1. Judge calls: 3 × 2 + 2.
    expect(unitsUsed('claude', (id) => calls.get(id) ?? 0, { results: [], errors, probes: 0 })).toEqual({ claude: 2 + 8, codex: 0 })
  })
})
