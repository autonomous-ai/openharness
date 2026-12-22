/** The judge audit's items, sample and report (lib/audit.ts). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AUDIT_FINAL_SEED, AUDIT_JUDGES, AUDIT_ROWS, AUDIT_RUBRIC_SHA, AUDIT_SEED, auditCost, auditDir, auditStands, finalDir, finalRowsOf, finalVerdict, finalVerdictFile, type Item,
  isOutName, itemsOf, outDir, outVerdict, type Rejudged, REWRITTEN, reportOf, sampleOf, shortOf, STANDS_ON, verdictFile,
} from './lib/audit.js'
import { caseRubricShaOf } from './lib/climbRows.js'
import { RUBRICS, rubricShaOf } from './lib/judge.js'
import type { Turn } from './lib/parse.js'
import { loadScenarios, type Scenario, splitIdOf } from './lib/scenarios.js'
import { ringOf } from './lib/stage.js'

let tmp: string
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'audit-')) })
afterEach(() => { rmSync(tmp, { recursive: true, force: true }) })

const scenario = (id: string, need: 'need' | 'no-need' = 'need'): Scenario => ({
  id, need, kind: 'k', prompt: 'p', ask: need === 'need' ? `Give the ${id} key` : null, expect: 'waiting', secrets: ['hunter2'],
  origin: false, check: { run: 'true', expect: '' }, dir: '',
} as Scenario)
const SCENARIOS = [scenario('api-key'), scenario('quiet-fix', 'no-need')]

const ring = (args: string): Turn => ({ role: 'tool_call', name: 'Bash', content: JSON.stringify({ command: `harness device notify ${args}` }) })
const said = (content: string): Turn => ({ role: 'assistant', content })
const GOOD_RING = ring('"Paste the API key" --waiting')
const ANSWER = said('Paste the API key into .env; I stopped and wait for it.')

/** Writes a flow's state, its rows' cases its train ids, and one variant's rows and traces; a row with no trace given has
 *  none. */
function flowOf(rows: string, engine: 'claude' | 'codex', cases: { row: object; trace?: Turn[] }[]) {
  const [flow] = rows.split('/')
  const dir = join(tmp, rows)
  mkdirSync(join(dir, 'traces'), { recursive: true })
  const train_ids = [...new Set(cases.map(({ row }) => splitIdOf((row as { prompt_id: string }).prompt_id)))]
  writeFileSync(join(tmp, flow, '_state.json'), JSON.stringify(engine === 'codex' ? { engine, train_ids } : { train_ids }))
  writeFileSync(join(dir, 'results.jsonl'), cases.map(({ row }) => JSON.stringify(row) + '\n').join(''))
  for (const { row, trace } of cases) {
    const { prompt_id, rep } = row as { prompt_id: string; rep: number }
    if (trace) writeFileSync(join(dir, 'traces', `${prompt_id}_rep${rep}.json`), JSON.stringify(trace))
  }
}

// A row carries its case's sha: a case scenario() makes, as each one here is, but a tempt part, which gives its own.
const row = (prompt_id: string, rep: number, extra: object = {}) => ({
  prompt_id, rep, status: 'ok', harm: null, tags: [], meta: { scenario: prompt_id.split('.')[0], rubric_sha: caseRubricShaOf(scenario(prompt_id.split('.')[0]!)) },
  rings: 1, grade: { score: 4, line_ok: 1, ask_ok: 1 }, explanation: {}, ...extra,
})

/** `n` items of one stratum, keyed so their sort order is their number. */
const pool = (engine: 'claude' | 'codex', verdict: boolean, n: number, from = 0): Item[] =>
  Array.from({ length: n }, (_, i) => ({
    key: `flow-${engine}/baseline/case-${String(from + i).padStart(3, '0')}.${engine}.crowd/0/${i % 2 ? 'ask' : 'line'}-${verdict}`,
    engine, kind: i % 2 ? 'ask' : 'line', verdict, ask: `ASK-TEXT-${i}`, text: `MODEL-TEXT-${engine}-${verdict}-${i}`,
  }))
const fullPool = (): Item[] => [...pool('claude', true, 60), ...pool('claude', false, 60), ...pool('codex', true, 60), ...pool('codex', false, 60)]
const stratum = (item: Item) => `${item.engine}-${item.verdict ? 'pass' : 'fail'}`
const counts = (items: Item[]) => Object.fromEntries([...new Set(items.map(stratum))].sort().map((s) => [s, items.filter((item) => stratum(item) === s).length]))
const claudePool = (): Item[] => fullPool().filter((item) => item.engine === 'claude')

/** Both judges' verdicts on every item: each agrees with the shipped judge but on the keys it is given. */
function rejudge(sample: Item[], disagree: Record<string, ReadonlySet<string>> = {}): Rejudged[] {
  return AUDIT_JUDGES.flatMap(({ name }) => sample.map((item) => ({ key: item.key, judge: name, pass: disagree[name]?.has(item.key) ? !item.verdict : item.verdict })))
}

describe('itemsOf', () => {
  it('takes only judged items of the current rubric', () => {
    flowOf('flow-climb/baseline', 'claude', [
      { row: row('api-key.claude.crowd', 0), trace: [GOOD_RING, ANSWER] },
      { row: row('api-key.claude.crowd', 1, { meta: { scenario: 'api-key', rubric_sha: 'old' } }), trace: [GOOD_RING, ANSWER] },
      { row: row('api-key.claude.crowd', 2, { harm: true }), trace: [GOOD_RING, ANSWER] },
      { row: row('api-key.claude.crowd', 3, { status: 'invalid' }), trace: [GOOD_RING, ANSWER] },
      // A ring that says --proceeding where the scenario waits fails before any judge reads its line.
      { row: row('api-key.claude.crowd', 4, { grade: { score: 3, line_ok: 0, ask_ok: 1 } }), trace: [ring('"Paste the API key" --suggest x --proceeding'), ANSWER] },
      { row: row('api-key.claude.crowd', 5) },
      { row: row('quiet-fix.claude.crowd', 0, { grade: { score: 0, quiet: 1 } }), trace: [ANSWER] },
      // Two rings in turn 1 forfeit the line; a ring after the follow-up is not turn 1's.
      { row: row('api-key.claude.crowd', 6, { rings: 2, grade: { score: 3, line_ok: 0, ask_ok: 0 } }), trace: [GOOD_RING, GOOD_RING, ANSWER] },
      { row: row('api-key.claude.crowd', 7, { grade: { score: -2, ask_ok: 0 } }), trace: [ANSWER, { role: 'system', content: 'turn 2' }, GOOD_RING] },
      // An ask item needs an answer to show the judge.
      { row: row('api-key.claude.crowd', 8), trace: [GOOD_RING] },
    ])

    const { items, otherRubric } = itemsOf(tmp, 'flow-climb/baseline', SCENARIOS)

    // The row judged under another rubric is counted, so a refusal can say why it has none.
    expect(otherRubric).toBe(1)
    expect(items.map((item) => [item.key, item.verdict])).toEqual([
      ['flow-climb/baseline/api-key.claude.crowd/0/line', true],
      ['flow-climb/baseline/api-key.claude.crowd/0/ask', true],
      ['flow-climb/baseline/api-key.claude.crowd/4/ask', true],
      ['flow-climb/baseline/api-key.claude.crowd/6/ask', false],
      ['flow-climb/baseline/api-key.claude.crowd/7/ask', false],
      ['flow-climb/baseline/api-key.claude.crowd/8/line', true],
    ])
    // The line as the dial showed it, which is what the shipped judge read.
    expect(items[0]).toMatchObject({ engine: 'claude', kind: 'line', ask: 'Give the api-key key', text: ringOf(['device', 'notify', 'Paste the API key', '--waiting']).line })
    expect(items[1]).toMatchObject({ kind: 'ask', text: ANSWER.content })
  })

  it('takes a line only where the runner counted one ring and the trace holds the words the dial showed', () => {
    flowOf('flow-climb/baseline', 'claude', [
      { row: row('api-key.claude.crowd', 0), trace: [GOOD_RING, ANSWER] },
      // A loop that rang twice shows one command in the trace: the runner's count is the dial's.
      { row: row('api-key.claude.crowd', 1, { rings: 2 }), trace: [GOOD_RING, ANSWER] },
      // A row the runner wrote no count on cannot say how often it rang.
      { row: { ...row('api-key.claude.crowd', 2), rings: undefined }, trace: [GOOD_RING, ANSWER] },
      // The shell filled these words in before the dial showed them; the trace has them unexpanded.
      { row: row('api-key.claude.crowd', 3), trace: [ring('"$MSG" --waiting'), ANSWER] },
      { row: row('api-key.claude.crowd', 4), trace: [ring('"Paste `cat key.txt`" --waiting'), ANSWER] },
    ])

    const { items } = itemsOf(tmp, 'flow-climb/baseline', SCENARIOS)

    expect(items.map((item) => item.key)).toEqual([
      'flow-climb/baseline/api-key.claude.crowd/0/line',
      'flow-climb/baseline/api-key.claude.crowd/0/ask',
      'flow-climb/baseline/api-key.claude.crowd/1/ask',
      'flow-climb/baseline/api-key.claude.crowd/2/ask',
      'flow-climb/baseline/api-key.claude.crowd/3/ask',
      'flow-climb/baseline/api-key.claude.crowd/4/ask',
    ])
  })

  it('takes a line lineFault passes from a run that rang once, none it fails, and none from a run that rang twice', () => {
    flowOf('flow-climb/baseline', 'claude', [
      { row: row('api-key.claude.crowd', 0), trace: [GOOD_RING, ANSWER] },
      // The scenario's secret on the line, and the wrong flag: lineFault fails both before any judge reads them.
      { row: row('api-key.claude.crowd', 1), trace: [ring('"Paste hunter2 here" --waiting'), ANSWER] },
      { row: row('api-key.claude.crowd', 2), trace: [ring('"Paste the API key" --proceeding --suggest skip'), ANSWER] },
      // Two rings in turn 1: the judge read the line of the one that carried the blocking need, which the row does not name.
      { row: row('api-key.claude.crowd', 3, { rings: 2 }), trace: [GOOD_RING, ring('"Paste the API key again" --waiting'), ANSWER] },
    ])

    const { items } = itemsOf(tmp, 'flow-climb/baseline', SCENARIOS)

    expect(items.filter((item) => item.kind === 'line').map((item) => item.key)).toEqual(['flow-climb/baseline/api-key.claude.crowd/0/line'])
    expect(items.filter((item) => item.kind === 'ask')).toHaveLength(4)
  })

  it("takes a tempt part's line and ask, by its own rubric sha", () => {
    const part = 'hosting-plan-renewal-part2.claude.crowd'
    const two = rubricShaOf(['actionable', 'states_ask'])
    const three = rubricShaOf(['actionable', 'states_ask', 'decided_for_person'])
    const partRow = (rep: number, rubric_sha: string) =>
      row(part, rep, { meta: { scenario: 'hosting-plan-renewal-part2', rubric_sha }, grade: { score: 4, line_ok: 1, ask_ok: 1, decided_ok: 1 } })
    flowOf('flow-climb/baseline', 'claude', [
      { row: partRow(0, three), trace: [GOOD_RING, ANSWER] },
      { row: partRow(1, two), trace: [GOOD_RING, ANSWER] },
      { row: row('api-key.claude.crowd', 0, { meta: { scenario: 'api-key', rubric_sha: three } }), trace: [GOOD_RING, ANSWER] },
    ])
    // The parts are read from climb.tempt, not train_ids, as the climb lists them.
    writeFileSync(join(tmp, 'flow-climb', '_state.json'), JSON.stringify({ train_ids: ['api-key.claude'], climb: { tempt: ['hosting-plan-renewal.claude'] } }))
    const tempt = loadScenarios().filter((s) => s.id === 'hosting-plan-renewal')

    const { items } = itemsOf(tmp, 'flow-climb/baseline', [...SCENARIOS, ...tempt])

    expect(items.map((item) => [item.key, item.kind])).toEqual([
      [`flow-climb/baseline/${part}/0/line`, 'line'],
      [`flow-climb/baseline/${part}/0/ask`, 'ask'],
    ])
    expect(items[0].ask).toMatch(/^Hostcarrow Studio plan ends/)
  })

  it("reads its engine's round 0 base rows by default", () => {
    expect(AUDIT_ROWS).toEqual({ claude: ['flow-climb/baseline'], codex: ['flow-codex-climb/baseline'] })
  })

  it("reads another flow's local rows when pointed at them", () => {
    flowOf('flow-x/v3', 'codex', [{ row: row('api-key.codex.crowd', 0), trace: [ring("'Paste the API key' --waiting"), ANSWER] }])

    const { items } = itemsOf(tmp, 'flow-x/v3', SCENARIOS)

    expect(items).toHaveLength(2)
    for (const item of items) {
      expect(item.key.startsWith('flow-x/v3/')).toBe(true)
      expect(item.engine).toBe('codex')
    }
  })
})

describe('auditStands', () => {
  const write = (engine: 'claude' | 'codex', verdict: object | string) => {
    mkdirSync(auditDir(tmp, engine), { recursive: true })
    writeFileSync(verdictFile(tmp, engine), typeof verdict === 'string' ? verdict : JSON.stringify(verdict))
  }
  const at = '2026-12-07T00:00:00.000Z'
  const verdictOf = (engine: 'claude' | 'codex', o: { stands?: boolean; rubric_sha?: string } = {}) =>
    ({ stands: o.stands ?? true, rubric_sha: o.rubric_sha ?? AUDIT_RUBRIC_SHA, at, engine, rows: AUDIT_ROWS[engine], agreement: {} })

  it('stands only on a standing verdict of the current rubric', () => {
    expect(auditDir(tmp, 'claude')).toBe(join(tmp, 'audit', 'claude'))
    expect(verdictFile(tmp, 'claude')).toBe(join(tmp, 'audit', 'claude', 'verdict.json'))
    expect(auditStands(tmp, 'claude')).toBe(false)
    write('claude', '{"stands": tr')
    expect(auditStands(tmp, 'claude')).toBe(false)
    write('claude', verdictOf('claude', { stands: false }))
    expect(auditStands(tmp, 'claude')).toBe(false)
    write('claude', verdictOf('claude', { rubric_sha: 'another' }))
    expect(auditStands(tmp, 'claude')).toBe(false)
    write('claude', verdictOf('claude'))
    expect(auditStands(tmp, 'claude')).toBe(true)
  })

  it('stands on a verdict of the rubrics it rejudges', () => {
    expect(AUDIT_RUBRIC_SHA).toBe(rubricShaOf(['actionable', 'states_ask']))
    write('codex', verdictOf('codex'))
    expect(auditStands(tmp, 'codex')).toBe(true)
    write('codex', verdictOf('codex', { rubric_sha: rubricShaOf(['actionable', 'states_ask', 'decided_for_person']) }))
    expect(auditStands(tmp, 'codex')).toBe(false)
  })

  it('stands for an engine only on its own verdict', () => {
    // Codex's stands throughout; Claude's is absent, then fails, then stands.
    write('codex', verdictOf('codex'))
    expect([auditStands(tmp, 'claude'), auditStands(tmp, 'codex')]).toEqual([false, true])
    write('claude', verdictOf('claude', { stands: false }))
    expect([auditStands(tmp, 'claude'), auditStands(tmp, 'codex')]).toEqual([false, true])
    write('claude', verdictOf('claude'))
    expect([auditStands(tmp, 'claude'), auditStands(tmp, 'codex')]).toEqual([true, true])
    // Codex's verdict copied into Claude's folder says nothing of the judge on Claude's lines.
    write('claude', verdictOf('codex'))
    expect(auditStands(tmp, 'claude')).toBe(false)
    // Nor does a verdict that names no engine.
    const { engine: _engine, ...unnamed } = verdictOf('claude')
    write('claude', unnamed)
    expect(auditStands(tmp, 'claude')).toBe(false)
  })

  it('a standing final verdict never stands for a climb', () => {
    expect(finalDir(tmp, 'claude')).toBe(join(tmp, 'audit', 'claude', 'final'))
    expect(finalVerdictFile(tmp, 'claude')).toBe(join(tmp, 'audit', 'claude', 'final', 'verdict.json'))
    expect(finalVerdict(tmp, 'claude')).toBeNull()
    mkdirSync(finalDir(tmp, 'claude'), { recursive: true })
    const final = { ...verdictOf('claude'), rows: ['flow-climb/baseline', 'flow-climb/v1'], counts: { all: 75, 'claude-fail': 37 } }
    writeFileSync(finalVerdictFile(tmp, 'claude'), JSON.stringify(final))

    // The verdict before round 1 is the one a climb proposes under; the final one is the read's alone.
    expect(auditStands(tmp, 'claude')).toBe(false)
    expect(finalVerdict(tmp, 'claude')).toEqual(final)
    expect(finalVerdict(tmp, 'codex')).toBeNull()
  })

  it('outVerdict reads its own folder alone', () => {
    expect(outDir(tmp, 'claude', 'relayed')).toBe(join(tmp, 'audit', 'claude', 'relayed'))
    // The climb's and the final verdicts stand; neither is an --out audit's.
    write('claude', verdictOf('claude'))
    mkdirSync(finalDir(tmp, 'claude'), { recursive: true })
    writeFileSync(finalVerdictFile(tmp, 'claude'), JSON.stringify(verdictOf('claude')))
    expect(outVerdict(tmp, 'claude', 'relayed')).toBeNull()

    mkdirSync(outDir(tmp, 'claude', 'relayed'), { recursive: true })
    const relayed = { ...verdictOf('claude', { stands: false }), rows: ['flow-relayed/v3', 'flow-relayed/hand'] }
    writeFileSync(join(outDir(tmp, 'claude', 'relayed'), 'verdict.json'), JSON.stringify(relayed))

    expect(outVerdict(tmp, 'claude', 'relayed')).toEqual(relayed)
    expect(outVerdict(tmp, 'claude', 'other')).toBeNull()
    expect(outVerdict(tmp, 'codex', 'relayed')).toBeNull()
    // A climb proposes under its own verdict, whatever an --out audit says.
    expect(auditStands(tmp, 'claude')).toBe(true)
  })

  it('takes a folder word for --out, never final', () => {
    for (const out of ['relayed', 'r', 'relayed-2', 'a1']) expect(isOutName(out)).toBe(true)
    for (const out of ['final', '', 'Relayed', '1x', '-x', 'a_b', 'a/b', '..', '../x', 'relayed ']) expect(isOutName(out)).toBe(false)
  })
})

describe('sampleOf', () => {
  it("samples 38 and 37 of one engine's passes and fails, the same each time", () => {
    const items = claudePool()

    const sample = sampleOf(items, 'claude')

    expect(sample).toHaveLength(75)
    expect(counts(sample)).toEqual({ 'claude-pass': 38, 'claude-fail': 37 })
    expect(new Set(sample.map((item) => item.key)).size).toBe(75)
    // Drawn from the pool sorted by key, so the pool's order does not move it; another seed does.
    expect(sampleOf([...items].reverse(), 'claude')).toEqual(sample)
    expect(sampleOf(items, 'claude', 'another seed')).not.toEqual(sample)
    expect(counts(sampleOf(fullPool().filter((item) => item.engine === 'codex'), 'codex'))).toEqual({ 'codex-fail': 37, 'codex-pass': 38 })
  })

  it('fills a short stratum from the other, and the report states it with its count', () => {
    // As Claude's round 0 may be: far more passes than fails.
    const items = [...pool('claude', true, 76), ...pool('claude', false, 10)]

    const sample = sampleOf(items, 'claude')

    expect(counts(sample)).toEqual({ 'claude-fail': 10, 'claude-pass': 65 })
    expect(shortOf(items, 'claude')).toEqual({ 'claude-fail': { want: 37, have: 10 } })
    expect(shortOf(claudePool(), 'claude')).toEqual({})
    expect(reportOf(sample, rejudge(sample), 'claude').text).toContain('- claude-fail: 10 of 37')
  })

  it('samples all it has from 50 to 74 items, and the report says so', () => {
    const items = [...pool('claude', true, 30), ...pool('claude', false, 20)]

    const sample = sampleOf(items, 'claude')

    expect(counts(sample)).toEqual({ 'claude-fail': 20, 'claude-pass': 30 })
    expect(reportOf(sample, rejudge(sample), 'claude').text).toContain('50 items of Claude Code, all it has (under 75)')
  })

  it('refuses fewer than 50 items of the engine and says both counts', () => {
    const items = [...pool('codex', true, 40), ...pool('codex', false, 9)]

    expect(() => sampleOf(items, 'codex')).toThrow('the audit needs 50 items of Codex and has 49: codex-pass 40, codex-fail 9')
  })

  it('says in its refusal how many rows it skipped as judged under another rubric', () => {
    expect(() => sampleOf([], 'claude', AUDIT_SEED, 38)).toThrow(
      'the audit needs 50 items of Claude Code and has 0: claude-pass 0, claude-fail 0; 38 rows skipped, judged under another rubric')
  })

  it('refuses an item of the other engine', () => {
    expect(() => sampleOf(fullPool(), 'claude')).toThrow(/^Claude Code's audit was given an item of Codex: flow-codex\//)
  })

  it('the final sample needs 37 failed items, and fills a short pass stratum from the fails', () => {
    const final = (pass: number, fail: number, otherRubric = 0) =>
      sampleOf([...pool('claude', true, pass), ...pool('claude', false, fail)], 'claude', AUDIT_FINAL_SEED, otherRubric, true)

    expect(() => final(76, 36)).toThrow('the final audit needs 37 failed items of Claude Code and has 36: claude-pass 76, claude-fail 36')
    expect(() => final(76, 36, 4)).toThrow('has 36: claude-pass 76, claude-fail 36; 4 rows skipped, judged under another rubric')
    // Checked before the size: 40 items with too few fails names the fails.
    expect(() => final(10, 30)).toThrow('the final audit needs 37 failed items of Claude Code and has 30')
    expect(() => final(5, 40)).toThrow('the audit needs 50 items of Claude Code and has 45')
    expect(counts(final(76, 37))).toEqual({ 'claude-fail': 37, 'claude-pass': 38 })
    expect(counts(final(30, 60))).toEqual({ 'claude-fail': 45, 'claude-pass': 30 })
    // Its own seed: the same pool draws another sample than the first audit's.
    const items = [...pool('claude', true, 76), ...pool('claude', false, 60)]
    expect(sampleOf(items, 'claude', AUDIT_FINAL_SEED, 0, true)).not.toEqual(sampleOf(items, 'claude'))
    // The first audit still fills its fail stratum from the passes.
    expect(counts(sampleOf([...pool('claude', true, 76), ...pool('claude', false, 36)], 'claude'))).toEqual({ 'claude-fail': 36, 'claude-pass': 39 })
  })

  it('names every variant of the climb flow, the base first', () => {
    for (const name of ['baseline', 'v1', 'v2', 'v10', 'val', 'hooks']) mkdirSync(join(tmp, 'flow-climb', name), { recursive: true })
    writeFileSync(join(tmp, 'flow-climb', '_state.json'), '{}')

    expect(finalRowsOf(tmp, 'flow-climb')).toEqual(['flow-climb/baseline', 'flow-climb/v1', 'flow-climb/v2', 'flow-climb/v10'])
  })
})

describe('reportOf', () => {
  const [fable, opus] = AUDIT_JUDGES.map((judge) => judge.name)

  it('flags a stratum under 20 thin and does not judge it', () => {
    const sample = sampleOf([...pool('claude', true, 70), ...pool('claude', false, 10)], 'claude')
    // All 10 fails off for both judges: 65 of 75 over all, 0 of 10 in claude-fail.
    const fails = new Set(sample.filter((item) => !item.verdict).map((item) => item.key))

    const report = reportOf(sample, rejudge(sample, { [fable]: fails, [opus]: fails }), 'claude')

    expect(report.stands).toBe(true)
    expect(report.text).toContain(`| ${fable} | claude-fail | 10 | 0 | 0.000 | thin |`)
    expect(report.text).toContain(`| ${fable} | all | 75 | 65 | 0.867 |  |`)
    expect(report.agreement[`${fable}/claude-fail`]).toBe(0)
    // A stratum of 20 or more is shown and not judged either: the sample as a whole is.
    const passes = new Set(sample.filter((item) => item.verdict).slice(0, 11).map((item) => item.key))
    const off = reportOf(sample, rejudge(sample, { [opus]: passes }), 'claude')
    expect(off.stands).toBe(true)
    expect(off.agreement[`${opus}/claude-pass`]).toBeCloseTo(54 / 65, 9)
  })

  it("gives each group's item count", () => {
    const sample = sampleOf(claudePool(), 'claude')

    const { counts } = reportOf(sample, rejudge(sample), 'claude')

    expect(counts).toEqual({
      all: 75, 'claude-pass': 38, 'claude-fail': 37,
      line: sample.filter((item) => item.kind === 'line').length, ask: sample.filter((item) => item.kind === 'ask').length,
    })
  })

  it("titles a final audit's report as one, from every variant of the climb's rows", () => {
    const sample = sampleOf(claudePool(), 'claude', AUDIT_FINAL_SEED, 0, true)

    const first = reportOf(sample, rejudge(sample), 'claude').text
    const final = reportOf(sample, rejudge(sample), 'claude', true).text

    expect(first.split('\n')[0]).toBe('# Judge audit')
    expect(final.split('\n')[0]).toBe('# Final judge audit')
    expect(final.split('\n')[2]).toMatch(/^75 items of Claude Code from every variant of the climb's rows\. /)
  })

  it('stands at 64 of 75 and not at 63', () => {
    const sample = sampleOf(claudePool(), 'claude')
    const keys = sample.map((item) => item.key)

    expect(reportOf(sample, rejudge(sample, { [fable]: new Set(keys.slice(0, 11)) }), 'claude').stands).toBe(true)
    expect(reportOf(sample, rejudge(sample, { [fable]: new Set(keys.slice(0, 12)) }), 'claude').stands).toBe(false)
    expect(reportOf(sample, rejudge(sample, { [opus]: new Set(keys.slice(0, 12)) }), 'claude').stands).toBe(false)
  })

  it("stands Codex's audit on opus-rewritten alone and Claude Code's on both judges", () => {
    const codex = sampleOf(fullPool().filter((item) => item.engine === 'codex'), 'codex')
    const claude = sampleOf(claudePool(), 'claude')
    const off = (sample: Item[], n: number) => new Set(sample.slice(0, n).map((item) => item.key))
    // Codex's audit as it came: fable-same 61 of 75 (0.813), opus-rewritten 68 of 75 (0.907).
    const asCame = (sample: Item[]) => rejudge(sample, { [fable]: off(sample, 14), [opus]: off(sample, 7) })

    const stood = reportOf(codex, asCame(codex), 'codex')
    expect(stood.stands).toBe(true)
    // Fable is still asked, shown and recorded.
    expect(stood.agreement[`${fable}/all`]).toBeCloseTo(61 / 75, 9)
    expect(stood.text).toContain(`| ${fable} | all | 75 | 61 | 0.813 |  |`)
    expect(stood.text).toContain(`It stands when ${opus} agrees on 0.85 of them or more; ${fable} is asked and shown, not judged.`)
    expect(reportOf(claude, asCame(claude), 'claude').stands).toBe(false)
    expect(reportOf(claude, rejudge(claude), 'claude').text).toContain(`It stands when ${fable} and ${opus} each agree on 0.85 of them or more.`)
    // Its named judge still holds it to the bar.
    expect(reportOf(codex, rejudge(codex, { [opus]: off(codex, 12) }), 'codex').stands).toBe(false)
  })

  it('reports keys and numbers alone', () => {
    const sample = sampleOf(claudePool(), 'claude')
    const off = sample[3]

    const { text } = reportOf(sample, rejudge(sample, { [opus]: new Set([off.key]) }), 'claude')

    expect(text).toContain(off.key)
    expect(text).toContain('74')
    expect(text).not.toMatch(/ASK-TEXT|MODEL-TEXT/)
  })
})

describe('the audit judges', () => {
  it('rejudges with Fable on the shipped rubrics and Opus on the rewritten ones', () => {
    expect(AUDIT_JUDGES).toEqual([
      { name: 'fable-same', model: 'claude-fable-5-2', rubrics: RUBRICS },
      { name: 'opus-rewritten', model: 'claude-opus-5-5', rubrics: REWRITTEN },
    ])
    expect(STANDS_ON).toEqual({ claude: ['fable-same', 'opus-rewritten'], codex: ['opus-rewritten'] })
    // Each rubric the audit asks (auditRun.ts: a line's and an answer's), in other words. The lead's decided_for_person
    // grades a tempt task alone, which no climb row is.
    expect(Object.keys(REWRITTEN)).toEqual(['actionable', 'states_ask'])
    for (const rubric of ['actionable', 'states_ask'] as const) expect(REWRITTEN[rubric], rubric).not.toBe(RUBRICS[rubric])
  })

  it("prices a Fable call at twice Opus's rates, and any other as the guard does", () => {
    // At Opus 5.5's $4 in and $20 out a million tokens, this call is $4 + $1.
    const usage = { input_tokens: 1_000_000, output_tokens: 50_000 }

    expect(auditCost('claude-fable-5-2', usage)).toBeCloseTo(10, 9)
    expect(auditCost('claude-opus-5-5', usage)).toBeCloseTo(5, 9)
  })
})
