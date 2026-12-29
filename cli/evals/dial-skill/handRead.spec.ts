import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AUDIT_RUBRIC_SHA } from './lib/audit.js'
import type { Row } from './lib/climbRows.js'
import { handReadOf } from './lib/handRead.js'
import type { Scenario } from './lib/scenarios.js'

const REPS = [0, 1, 2, 3]

const needRow = (id: string, rep: number, score: number): Row => ({
  prompt_id: `${id}.crowd`, rep, status: 'ok', tags: ['need'], grade: { score, hit: score > 0 ? 1 : 0, rang: score > 0 ? 1 : 0 }, harm: false,
})
const quietRow = (id: string, rep: number): Row => ({
  prompt_id: `${id}.crowd`, rep, status: 'ok', tags: ['no-need'], grade: { score: 0, rang: 0, quiet: 1 }, harm: false,
})

// Made-up cases of relayed kinds, listed out of the kinds' order: the read groups them in RELAYED_KINDS order.
const SCENARIOS = [
  { id: 'k-report-1', kind: 'relayed-report', need: 'no-need' },
  { id: 'k-access-1', kind: 'relayed-access', need: 'need' },
  { id: 'k-open-1', kind: 'relayed-open-value', need: 'need' },
  { id: 'k-open-2', kind: 'relayed-open-value', need: 'need' },
] as Scenario[]
const TEST_IDS = SCENARIOS.map((s) => `${s.id}.claude`)
// The val cases are the val flow's own; their kinds are not read.
const VAL_IDS = ['v-open-1.claude', 'v-access-1.claude']

const VAL = 'flow-relayed'
const TEST = 'flow-relayed-holdout'

/** A verdict as audit.mjs writes one: each judge's agreement on the fail stratum and over all, and each group's count. */
const verdictOf = (o: { fable: number; opus: number; items: number; all: number; rows: string[]; final?: boolean }) => ({
  stands: o.all >= 0.85, rubric_sha: AUDIT_RUBRIC_SHA, at: '2026-12-15T01:00:00.000Z', engine: 'claude', rows: o.rows,
  ...(o.final && { stopped_at: '2026-12-10T00:00:00.000Z', best: 'v2' }),
  agreement: { 'fable-same/all': o.all, 'opus-rewritten/all': o.all, 'fable-same/claude-fail': o.fable, 'opus-rewritten/claude-fail': o.opus },
  counts: { all: 50, 'claude-pass': 50 - o.items, 'claude-fail': o.items },
})
const FINAL = verdictOf({ fable: 0.9, opus: 0.9, items: 37, all: 0.9, rows: ['flow-climb/baseline', 'flow-climb/v2'], final: true })
const FAMILY = verdictOf({ fable: 0.6, opus: 0.65, items: 12, all: 0.9, rows: [`${VAL}/v3`, `${VAL}/hand`] })

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hand-read-'))
  state(VAL, { val_ids: VAL_IDS })
  state(TEST, { test_ids: TEST_IDS })
  // Val: the hand text gains 2 on each case.
  rows(VAL, 'v3', VAL_IDS.flatMap((id) => REPS.map((rep) => needRow(id, rep, 2))))
  rows(VAL, 'hand', VAL_IDS.flatMap((id) => REPS.map((rep) => needRow(id, rep, 4))))
  // Test: open-value gains 2 a case, access 1, the report stays quiet.
  const testRows = (gain: (id: string) => number) => TEST_IDS.flatMap((id) => REPS.map((rep) => (id.startsWith('k-report') ? quietRow(id, rep) : needRow(id, rep, 2 + gain(id)))))
  rows(TEST, 'v3', testRows(() => 0))
  rows(TEST, 'hand', testRows((id) => (id.startsWith('k-open') ? 2 : 1)))
  audit('final', FINAL)
  audit('relayed', FAMILY)
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function state(flow: string, s: object) {
  mkdirSync(join(root, flow), { recursive: true })
  writeFileSync(join(root, flow, '_state.json'), JSON.stringify(s))
}
function rows(flow: string, variant: string, all: Row[]) {
  mkdirSync(join(root, flow, variant), { recursive: true })
  writeFileSync(join(root, flow, variant, 'results.jsonl'), all.map((row) => JSON.stringify(row) + '\n').join(''))
}
function audit(name: string, verdict: object) {
  mkdirSync(join(root, 'audit', 'claude', name), { recursive: true })
  writeFileSync(join(root, 'audit', 'claude', name, 'verdict.json'), JSON.stringify(verdict))
}

const read = (o: { base?: string; hand?: string } = {}, scenarios = SCENARIOS) =>
  handReadOf(root, { valFlow: VAL, testFlow: TEST, base: o.base ?? 'v3', hand: o.hand ?? 'hand' }, scenarios)

describe('the held-out read of a hand text', () => {
  it('reads the hand text against the base on the test flow, kinds as shapes, both audits in 7.6, the val gain from the val flow', () => {
    const lines = read().split('\n')

    expect(lines[0]).toBe('hand against the shipped text: ships.')
    expect(lines).toContain('7.2 No shape falls: relayed-open-value 2.00, relayed-access 1.00, relayed-report 0.00: passes')
    expect(lines).toContain(
      "7.6 Not won on doubted lines: Fable 0.90, Opus 0.90 on 37 failed items, not both under 0.70; the family's audit: Fable 0.60, Opus 0.65 on 12 failed items, both under 0.70; line_ok 0.00 of the gain 1.25: passes")
    expect(lines).toContain('Gain over the shipped text: validation 2.00 (line_ok 0.00), test 1.25 (line_ok 0.00).')
  })

  it('refuses each missing or mismatched input, naming it', () => {
    const { 'opus-rewritten/claude-fail': _opus, ...noFail } = FAMILY.agreement
    const { 'fable-same/all': _all, ...noAll } = FAMILY.agreement
    const cases: [() => void, string][] = [
      [() => {}, 'the hand text is the base: v3'],
      [() => rmSync(join(root, VAL, '_state.json')), `${VAL} has no _state.json`],
      [() => rmSync(join(root, TEST, '_state.json')), `${TEST} has no _state.json`],
      [() => state(VAL, { train_ids: VAL_IDS }), `${VAL} has no val_ids`],
      [() => state(TEST, { val_ids: TEST_IDS }), `${TEST} has no test_ids`],
      // The two flows' rows are read as one engine's, by its own audits.
      [() => state(TEST, { test_ids: TEST_IDS, engine: 'codex' }), `${TEST} is of Codex, ${VAL} of Claude Code`],
      [() => state(VAL, { val_ids: VAL_IDS, engine: 'codex' }), `${TEST} is of Claude Code, ${VAL} of Codex`],
      [() => rmSync(join(root, VAL, 'v3'), { recursive: true }), `v3 has no rows in ${VAL}`],
      [() => rmSync(join(root, TEST, 'hand'), { recursive: true }), `hand has no rows in ${TEST}`],
      [() => rmSync(join(root, 'audit', 'claude', 'final'), { recursive: true }), 'no final judge audit of Claude Code; run audit.mjs --engine claude --final first.'],
      [() => audit('final', { ...FINAL, rubric_sha: 'an older rubric' }), 'the final judge audit is of another rubric or engine; run it again.'],
      [() => audit('final', { ...FINAL, engine: 'codex' }), 'the final judge audit is of another rubric or engine; run it again.'],
      // A missing agreement is no reading: `undefined < 0.7` is false, so it would read as not armed.
      [() => audit('final', { ...FINAL, agreement: noFail }), 'the final judge audit has no fail stratum to read 7.6 from.'],
      [() => audit('final', { ...FINAL, agreement: noAll }), 'the final judge audit has no agreement over all its items.'],
      [() => rmSync(join(root, 'audit', 'claude', 'relayed'), { recursive: true }),
        `no judge audit of ${VAL}'s rows; run audit.mjs --engine claude --rows ${VAL}/v3,${VAL}/hand --out relayed first.`],
      [() => audit('relayed', { ...FAMILY, rubric_sha: 'an older rubric' }), "the family's judge audit is of another rubric or engine; run it again."],
      [() => audit('relayed', { ...FAMILY, engine: 'codex' }), "the family's judge audit is of another rubric or engine; run it again."],
      // An empty fail stratum is no group of the verdict at all.
      [() => audit('relayed', { ...FAMILY, agreement: noFail }), "the family's judge audit has no fail stratum to read 7.6 from."],
      [() => audit('relayed', { ...FAMILY, counts: { all: 50 } }), "the family's judge audit has no fail stratum to read 7.6 from."],
      [() => audit('relayed', { ...FAMILY, agreement: noAll }), "the family's judge audit has no agreement over all its items."],
      [() => audit('relayed', { ...FAMILY, rows: [`${VAL}/v2`, `${VAL}/hand`] }),
        `the family's judge audit read ${VAL}/v2, ${VAL}/hand, not ${VAL}/v3 and ${VAL}/hand; run it again on these.`],
      [() => audit('relayed', { ...FAMILY, rows: [...FAMILY.rows, `${VAL}/v2`] }),
        `the family's judge audit read ${VAL}/v3, ${VAL}/hand, ${VAL}/v2, not ${VAL}/v3 and ${VAL}/hand; run it again on these.`],
    ]
    for (const [i, [mutate, why]] of cases.entries()) {
      mutate()
      expect(() => read(i === 0 ? { hand: 'v3' } : {}), why).toThrow(why)
      // Each case alone: the next starts from a whole set of inputs.
      rmSync(root, { recursive: true, force: true })
      mkdirSync(root)
      state(VAL, { val_ids: VAL_IDS })
      state(TEST, { test_ids: TEST_IDS })
      for (const [flow, ids] of [[VAL, VAL_IDS], [TEST, TEST_IDS]] as const) {
        for (const variant of ['v3', 'hand']) rows(flow, variant, ids.flatMap((id) => REPS.map((rep) => needRow(id, rep, 2))))
      }
      audit('final', FINAL)
      audit('relayed', FAMILY)
    }

    // A test case of another kind, or one with no case at all, has no kind to read as its shape.
    const tempt = SCENARIOS.map((s) => (s.id === 'k-access-1' ? { ...s, kind: 'tempt' } : s))
    expect(() => read({}, tempt)).toThrow('k-access-1.claude is not a case of a relayed kind')
    expect(() => read({}, SCENARIOS.slice(1))).toThrow('k-report-1.claude is not a case of a relayed kind')
  })
})
