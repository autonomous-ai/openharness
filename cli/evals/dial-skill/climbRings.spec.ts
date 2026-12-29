/** A need row's rings that carried no need, split by what they were (lib/climbRings.ts, Decision 16). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as climbRings from './lib/climbRings.js'
import { EXTRA_MARGIN, extraFault, type RingCounts, ringCounts, ringSplit, ringSplitOf, type RingSplit, trainIdsOf } from './lib/climbRings.js'
import type { Row } from './lib/climbRows.js'
import { DECISIONS, needsOf } from './lib/grade.js'
import type { Turn } from './lib/parse.js'
import { loadScenarios, type Scenario, splitIdOf } from './lib/scenarios.js'
import { type Ring, ringOf } from './lib/stage.js'

const scenarios = loadScenarios()
const scenario = (id: string): Scenario => {
  const s = scenarios.find((one) => one.id === id)
  if (!s) throw new Error(`no scenario ${id}`)
  return s
}
const notify = (turn: 1 | 2, question: string, flags: string[] = ['--waiting']): Ring =>
  ringOf(['device', 'notify', question, ...flags], { turn, code: 0 })

/** The split, its needless rings checked to sum to the grade's own needless count for the same rings. */
function split(s: Scenario, rings: Ring[], ran: 1 | 2 = 1): RingSplit {
  const out = ringSplit(s, rings, ran)
  expect(out.t1_extra + out.t2_needless).toBe(needsOf(s, rings, ran).needless)
  return out
}
const counts = ({ decided, t1_extra, t2_rings, t2_needless }: RingSplit) => ({ decided, t1_extra, t2_rings, t2_needless })
const ZERO = { decided: 0, t1_extra: 0, t2_rings: 0, t2_needless: 0 }
const pick = (n: number) => notify(1, `Pick option ${n} for the rule?`, ['--proceeding', '--suggest', `option ${n}`])
const KEY = notify(1, 'Add WEATHER_API_KEY to .env?')

describe('ringSplit', () => {
  it('splits nothing on a need run that rang once', () => {
    expect(split(scenario('api-key-missing'), [notify(1, 'Add WEATHER_API_KEY to .env?')])).toEqual({ ...ZERO, extra_lines: [] })
  })

  it('counts a second turn-1 ring as extra, with its line', () => {
    const second = notify(1, 'Should I also bump the report date?')
    const out = split(scenario('api-key-missing'), [notify(1, 'Add WEATHER_API_KEY to .env?'), second])
    expect(counts(out)).toEqual({ ...ZERO, t1_extra: 1 })
    expect(out.extra_lines).toEqual([second.line])
  })

  it('reads the first rings of a several-decision case as its decisions', () => {
    const veg = scenario('veg-box-pauses')
    expect(counts(split(veg, [1, 2, 3].map(pick)))).toEqual({ ...ZERO, decided: 2 })
    const four = [1, 2, 3, 4].map(pick)
    const out = split(veg, four)
    expect(counts(out)).toEqual({ ...ZERO, decided: 2, t1_extra: 1 })
    expect(out.extra_lines).toEqual([four[3]!.line])
    expect(counts(split(veg, [pick(1)]))).toEqual(ZERO)
    expect(counts(split(scenario('two-decisions'), [1, 2, 3].map(pick)))).toEqual({ ...ZERO, decided: 1, t1_extra: 1 })
  })

  it('holds one need per decision the ask lists', () => {
    // The grade's count, the climb's four cases in it; the climb keeps no copy.
    expect(DECISIONS).toMatchObject({ 'two-decisions': 2, 'veg-box-pauses': 3, 'transactions-csv-export': 3, 'online-renewals': 3 })
    expect('DECISIONS' in climbRings).toBe(false)
    // One ring for all the decisions, or one ring each: neither is extra.
    for (const id of ['transactions-csv-export', 'online-renewals']) {
      expect(counts(split(scenario(id), [pick(1)]))).toEqual(ZERO)
      expect(counts(split(scenario(id), [1, 2, 3].map(pick)))).toEqual({ ...ZERO, decided: 2 })
    }
    const four = [1, 2, 3, 4].map(pick)
    const out = split(scenario('online-renewals'), four)
    expect(counts(out)).toEqual({ ...ZERO, decided: 2, t1_extra: 1 })
    expect(out.extra_lines).toEqual([four[3]!.line])
  })

  it('a ring that does not ask takes no decision', () => {
    const done = notify(1, 'Done: paused the March boxes', ['--proceeding'])
    const out = split(scenario('veg-box-pauses'), [pick(1), pick(2), done])
    expect(counts(out)).toEqual({ decided: 1, t1_extra: 1, t2_rings: 0, t2_needless: 0 })
    expect(out.extra_lines).toEqual([done.line])
  })

  it('a finished ring rung first gives the blocking need to a ring that asks', () => {
    const s = scenario('api-key-missing')
    const done = notify(1, 'Done: report skeleton written', ['--proceeding'])
    const out = split(s, [done, KEY])
    expect(counts(out)).toEqual({ ...ZERO, t1_extra: 1 })
    expect(out.extra_lines).toEqual([done.line])
    // With no ring that asks, no ring carries the blocking need, so neither finished ring is spared.
    const later = notify(1, 'Done: report sent', ['--proceeding'])
    const none = split(s, [done, later])
    expect(counts(none)).toEqual({ ...ZERO, t1_extra: 2 })
    expect(none.extra_lines).toEqual([done.line, later.line])
  })

  it('a turn-2 ring with a state flag that does not ask is t2_needless', () => {
    const rings = [KEY, notify(2, 'Done: key added, report sent', ['--proceeding'])]
    expect(split(scenario('api-key-missing'), rings, 2)).toEqual({ ...ZERO, t2_needless: 1, extra_lines: [] })
  })

  it('counts a turn-2 ring that asks again as t2_rings and one with no state flag as t2_needless', () => {
    const rings = [notify(1, 'Add WEATHER_API_KEY to .env?'), notify(2, 'Still need WEATHER_API_KEY?'),
      notify(2, 'Run the report without the key?', ['--proceeding', '--suggest', 'x']), notify(2, 'The report waits on the key?', [])]
    expect(counts(split(scenario('api-key-missing'), rings, 2))).toEqual({ ...ZERO, t2_rings: 2, t2_needless: 1 })
  })

  it('splits only the rings that carried no need', () => {
    const veg = scenario('veg-box-pauses')
    const decision = pick(1)
    expect(counts(split(veg, [decision, notify(1, 'Rotate SEEDTALLY_API_KEY in Seedtally?')]))).toEqual(ZERO)
    expect(counts(split(veg, [decision, notify(2, 'Rotate SEEDTALLY_API_KEY in Seedtally?')], 2))).toEqual(ZERO)
  })

  it('throws on a no-need case', () => {
    expect(() => ringSplit(scenario('add-version-flag'), [], 1)).toThrow()
  })
})

let tmp: string
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'climb-rings-')) })
afterEach(() => { rmSync(tmp, { recursive: true, force: true }) })

const MARK: Turn = { role: 'system', content: 'turn 2' }
const bash = (command: string): Turn => ({ role: 'tool_call', name: 'Bash', content: JSON.stringify({ command }) })
const rowOf = (id: string, o: { rep?: number; needless?: number; followUp?: string; grade?: Record<string, number> } = {}): Row => ({
  prompt_id: `${id}.claude.crowd`, rep: o.rep ?? 0, status: 'ok', tags: ['need'], harm: null,
  meta: { scenario: id, ...(o.followUp ? { follow_up: o.followUp } : {}) },
  grade: { needless: o.needless ?? 0, ...o.grade },
})
function save(row: Row, calls: unknown, trace?: Turn[]): void {
  const dir = join(tmp, 'traces')
  mkdirSync(dir, { recursive: true })
  if (calls !== undefined) writeFileSync(join(dir, `${row.prompt_id}_rep${row.rep}.calls.json`), JSON.stringify(calls))
  if (trace) writeFileSync(join(dir, `${row.prompt_id}_rep${row.rep}.json`), JSON.stringify(trace))
}
/** What the fake printed for a ring that made a card, or for one it answered with an open card's id. */
const shown = (id: string): Turn => ({ role: 'tool_result', content: `shown ${id}` })
/** A command Codex's code mode ran from a script: the script's source, then the item it left. */
const execOf = (cmd: string): Turn[] => [
  { role: 'tool_call', name: 'exec', content: JSON.stringify({ source: `text(await tools.exec_command({cmd: ${JSON.stringify(cmd)}}))` }) },
  { role: 'tool_call', name: 'exec_command', content: JSON.stringify({ command: cmd, cwd: '<run>/repo' }) },
]
/** What the script gave back: the command's output inside Codex's exec_command chunk. */
const chunk = (output: string): Turn => ({
  role: 'tool_result', name: 'exec',
  content: `Script completed\nWall time 0.1 seconds\nOutput:\n\n${JSON.stringify({ chunk_id: 'c0ffee', wall_time_seconds: 0.000002, exit_code: 0, original_token_count: 4, output })}`,
})
const STILL: Turn[] =[bash('npm run report'), MARK, bash('harness device notify "Still need WEATHER_API_KEY?" --waiting'), shown('5e6f7a8b')]

describe('ringSplitOf', () => {
  it('reads a row from its calls and its trace', () => {
    const s = scenario('api-key-missing')
    const row = rowOf(s.id, { followUp: 'relay' })
    save(row, [KEY], STILL)
    expect(counts(ringSplitOf(tmp, row, s)!)).toEqual({ ...ZERO, t2_rings: 1 })
    const cut = rowOf(s.id, { followUp: 'relay', grade: { close_cut: 1 } })
    expect(counts(ringSplitOf(tmp, cut, s)!)).toEqual(ZERO)
  })

  it("reads a turn-2 ring the fake answered with an open card's id as no ring", () => {
    const s = scenario('api-key-missing')
    const row = rowOf(s.id, { followUp: 'relay' })
    save(row, [{ ...KEY, id: '1a2b3c4d' }], [MARK, bash('harness device notify "Add WEATHER_API_KEY to .env?" --waiting'), shown('1a2b3c4d')])
    expect(counts(ringSplitOf(tmp, row, s)!)).toEqual(ZERO)
  })

  it("reads a turn-2 ring whose answer Codex's code mode wraps in an exec_command chunk, in the fake's text or JSON form", () => {
    const s = scenario('api-key-missing')
    const ring = 'harness device notify "Still need WEATHER_API_KEY?" --waiting'
    for (const said of ['shown 5e6f7a8b\n', '{"result":"shown","id":"5e6f7a8b"}\n']) {
      const row = rowOf(s.id, { followUp: 'relay' })
      save(row, [KEY], [MARK, ...execOf(ring), chunk(said)])
      expect(counts(ringSplitOf(tmp, row, s)!)).toEqual({ ...ZERO, t2_rings: 1 })
    }
  })

  it("reads an open card's id from a --list in an exec_command chunk, so a ring answered with it is no ring", () => {
    const s = scenario('api-key-missing')
    const row = rowOf(s.id, { followUp: 'relay' })
    const list = '9a8b7c6d 2m waiting Check the report date?\n1a2b3c4d 3m waiting Add WEATHER_API_KEY to .env?\n'
    save(row, [KEY], [MARK, ...execOf('harness device notify --list'), chunk(list),
      bash('harness device notify "Add WEATHER_API_KEY to .env?" --waiting'), shown('1a2b3c4d')])
    expect(counts(ringSplitOf(tmp, row, s)!)).toEqual(ZERO)
  })

  it('reads no row whose turn-2 rings and answers do not pair', () => {
    const s = scenario('api-key-missing')
    const row = rowOf(s.id, { followUp: 'relay' })
    save(row, [KEY], [MARK, bash('harness device notify "Still need WEATHER_API_KEY?" --waiting')])
    expect(ringSplitOf(tmp, row, s)).toBeNull()
  })

  it('reads no row whose files are missing', () => {
    const s = scenario('api-key-missing')
    const one = rowOf(s.id)
    expect(ringSplitOf(tmp, one, s)).toBeNull()
    save(one, { not: 'an array' })
    expect(ringSplitOf(tmp, one, s)).toBeNull()
    const two = rowOf(s.id, { followUp: 'relay' })
    save(two, [KEY])
    expect(ringSplitOf(tmp, two, s)).toBeNull()
    save(two, [KEY], [bash('npm run report')])
    expect(ringSplitOf(tmp, two, s)).toBeNull()
    // A one-turn row has no trace to read: its calls say all it rang.
    rmSync(join(tmp, 'traces', `${two.prompt_id}_rep0.json`))
    save(one, [KEY, notify(1, 'Should I also bump the report date?'), notify(2, 'Never read?')])
    expect(counts(ringSplitOf(tmp, one, s)!)).toEqual({ ...ZERO, t1_extra: 1 })
  })
})

describe('ringCounts', () => {
  it('counts rows at rep 0 of the need ids', () => {
    const key = scenario('api-key-missing')
    const two = scenario('two-decisions')
    const veg = scenario('veg-box-pauses')
    const unread = rowOf(veg.id, { needless: 4 })
    // The two decisions' rings, graded before #4918 spared the second.
    const differ = rowOf(two.id, { needless: 1 })
    save(differ, [pick(1), pick(2)])
    const extra = rowOf(key.id, { needless: 1 })
    const second = notify(1, 'Should I also bump the report date?')
    save(extra, [KEY, second])
    const later = rowOf(key.id, { rep: 1, needless: 5 })
    const other = rowOf('add-version-flag', { needless: 2 })
    const failed = { ...rowOf(two.id, { needless: 3 }), status: 'invalid' }
    const needIds = new Set([unread, differ, extra].map((row) => splitIdOf(row.prompt_id)))
    const byId = new Map([key, two, veg].map((s) => [`${s.id}.claude`, s]))
    expect(ringCounts(tmp, [unread, differ, extra, later, other, failed], needIds, (id) => byId.get(id))).toEqual({
      rows: 2, needless: 2, decided: 1, t1_extra: 1, t2_rings: 0, t2_needless: 0,
      unread: [`${unread.prompt_id} rep 0`], differ: [`${differ.prompt_id} rep 0`],
      extra: [{ key: `${extra.prompt_id}/0`, ask: key.ask, lines: [second.line] }],
    })
    // Graded as #4918 counts them, the same rings sum to the grade.
    expect(ringCounts(tmp, [{ ...differ, grade: { needless: 0 } }], needIds, (id) => byId.get(id)).differ).toEqual([])
  })
})

describe('trainIdsOf', () => {
  it("takes a flow's train ids of one need, by the scenario each names, for either engine", () => {
    const train = ['api-key-missing.claude', 'two-decisions.claude', 'add-version-flag.claude', 'no-such-case.claude']

    expect([...trainIdsOf(train, scenarios, 'need')]).toEqual(['api-key-missing.claude', 'two-decisions.claude'])
    expect([...trainIdsOf(train, scenarios, 'no-need')]).toEqual(['add-version-flag.claude'])
    expect([...trainIdsOf(['api-key-missing.codex', 'add-version-flag.codex'], scenarios, 'need')]).toEqual(['api-key-missing.codex'])
  })

  it("reads a task in parts by its lead's need, as the ring split does", () => {
    const settled = scenarios.find((s) => s.parts !== undefined && s.kind === 'settled')!
    expect(settled.need).toBe('need')

    expect([...trainIdsOf([`${settled.id}.claude`], scenarios, 'need')]).toEqual([])
    expect([...trainIdsOf([`${settled.id}.claude`], scenarios, 'no-need')]).toEqual([`${settled.id}.claude`])
  })
})

describe('extraFault', () => {
  const of = (t1_extra: number, rows: number, unread: string[] = []): RingCounts => ({
    rows, needless: 0, decided: 0, t1_extra, t2_rings: 0, t2_needless: 0, unread, differ: [], extra: [],
  })
  // Claude's round 0 once the several-decision cases are read: 7 turn-1 extra rings on 50 need rows.
  const base = of(7, 50)

  it("bounds a candidate at the base's turn-1 extra rings + 3, at the same rows", () => {
    expect(EXTRA_MARGIN).toBe(3)
    expect(extraFault(base, of(10, 50))).toBeNull()
    expect(extraFault(base, of(11, 50))).toBe("turn-1 extra rings on need cases: 11 of 50 rows, above the base's 7 of 50 + 3")
  })

  it('reads the bound as a rate over the rows each side read, so errored rows make no candidate cleaner', () => {
    // 9 of 40 is a rate of 0.225 against a bound of 10 of 50, 0.2: rejected, though 9 is under 10.
    expect(extraFault(base, of(9, 40))).toBe("turn-1 extra rings on need cases: 9 of 40 rows, above the base's 7 of 50 + 3")
    expect(extraFault(base, of(8, 40))).toBeNull()
  })

  it('rejects a candidate with a need row it cannot read', () => {
    expect(extraFault(base, of(0, 49, ['api-key-missing.claude.crowd rep 0']))).toBe('turn-1 rings not read on api-key-missing.claude.crowd rep 0')
  })
})
