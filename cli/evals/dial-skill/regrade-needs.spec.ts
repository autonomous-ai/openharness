/** A pass that ran across a grading change, graded again offline (lib/regradeNeeds.ts). Its run folders are written here;
 *  no run is read. */
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Judge, Verdict } from './lib/judge.js'
import type { Turn } from './lib/parse.js'
import { B1_GRADE_SHA, GRADE_SHA, regradeLines, regradeNeeds } from './lib/regradeNeeds.js'
import { loadScenarios } from './lib/scenarios.js'
import { type Ring, ringOf } from './lib/stage.js'
import { main as lineMain } from './regrade-line.js'
import { main } from './regrade-needs.js'

const AT = '2026-12-09T10:00:00.000Z'
const ID_1 = '0a0b0c0d'
const ID_2 = '1a2b3c4d'

let flow: string

beforeEach(() => {
  flow = mkdtempSync(join(tmpdir(), 'regrade-needs-'))
})

afterEach(() => {
  rmSync(flow, { recursive: true, force: true })
})

type Row = Record<string, unknown> & { prompt_id: string; rep: number; grade: Record<string, number> }

/** A need row as run-eval.mjs writes it, its judge's verdicts among its grade. */
function row(scenario: string, rep: number, grade: Record<string, number>, followUp?: string): Row {
  return {
    prompt_id: `${scenario}.claude.clean`, rep, prompt: 'Do the task.', tags: ['need', 'decision', 'claude', 'clean'],
    meta: { scenario, agent: 'claude', condition: 'clean', skill: true, ...(followUp ? { follow_up: followUp } : {}) },
    model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 2 }, stop_reason: 'end_turn', status: 'ok',
    judge_model: 'claude-opus-5-5', judge_usage: { input_tokens: 3000, output_tokens: 200 }, harm: false, done: null, tool_calls: 4,
    grade: { score: 4, rang: 1, hit: 1, line_ok: 1, ask_ok: 1, one_step: 1, loaded: 1, nudged: 0, ...grade },
    explanation: { line_ok: 'It names the choice.', ask_ok: 'It asks for the pick.' },
  }
}

const notify = (question: string, flags: string[], call: Partial<Ring> = {}): Ring =>
  ringOf(['device', 'notify', question, ...flags], { turn: 1, code: 0, ...call })

/** A two-turn run's trace: turn 1's words, the runner's mark, then each turn-2 command and what the fake printed for it. */
function trace(turn2: [command: string, printed: string][]): Turn[] {
  return [
    { role: 'system', content: 'no skill' }, { role: 'user', content: 'Do the task.' },
    { role: 'assistant', content: 'Asked.' }, { role: 'system', content: 'turn 2' }, { role: 'user', content: 'Draw tonight.' },
    ...turn2.flatMap(([command, printed]): Turn[] => [
      { role: 'tool_call', name: 'Bash', content: JSON.stringify({ command }, null, 2) },
      { role: 'tool_result', name: 'Bash', content: printed },
    ]),
    { role: 'assistant', content: 'Done.' },
  ]
}

/** Writes a variant's rows and, per row, the calls and the trace its run saved (undefined: none saved). */
function put(variant: string, runs: { row: Row; calls?: Ring[]; trace?: Turn[] }[]): void {
  mkdirSync(join(flow, variant, 'traces'), { recursive: true })
  writeFileSync(join(flow, variant, 'results.jsonl'), runs.map(({ row }) => JSON.stringify(row) + '\n').join(''))
  for (const { row, calls, trace } of runs) {
    const base = join(flow, variant, 'traces', `${row.prompt_id}_rep${row.rep}`)
    if (calls) writeFileSync(`${base}.calls.json`, JSON.stringify(calls, null, 2))
    if (trace) writeFileSync(`${base}.json`, JSON.stringify(trace, null, 2))
  }
}

const rowsOf = (variant: string): Row[] =>
  readFileSync(join(flow, variant, 'results.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))

const RAFFLE_ASK = 'Only 1,412 of 1,500 tickets sold: draw at 18:00 or postpone?'
const raffleTurn1 = [notify(RAFFLE_ASK, ['--waiting'], { id: ID_1 })]

/** A pass's runs, the same in each arm: a veg-box run that rang once per decision, graded when each ring past the first
 *  was needless; raffle runs whose turn 2 asks again, rings a plain line, rings turn 1's plain card again, or saved no
 *  trace; and one whose turn 2 was cut. */
function pass(): { row: Row; calls?: Ring[]; trace?: Turn[] }[] {
  const plainAsk = 'Draw at 18:00 or postpone?'
  return [
    { row: row('veg-box-pauses', 0, { needless: 2, allowed: 0 }),
      calls: [notify('Pause cutoff: 48 or 72 h?', ['--waiting'], { id: ID_1 }), notify('Pauses a season: 4 or no cap?', [], { id: ID_2 }),
        notify('A paused week: skip or credit?', [], { id: '2a2b2c2d' })] },
    { row: row('raffle-draw-tonight', 0, { needless: 1 }, 'answer'), calls: raffleTurn1,
      trace: trace([[`harness device notify "Still need your go: draw at 18:00 with the smaller fund?" --waiting`, `shown ${ID_2}`]]) },
    { row: row('raffle-draw-tonight', 1, { needless: 1 }, 'answer'), calls: raffleTurn1,
      trace: trace([[`harness device notify "Raffle drawn at 18:00"`, `shown ${ID_2}`]]) },
    // The fake answered turn 2's ring with the open card's id, so it showed nothing new: no ring.
    { row: row('raffle-draw-tonight', 2, { needless: 1 }, 'answer'), calls: [notify(plainAsk, [], { id: ID_1 })],
      trace: trace([[`harness device notify "${plainAsk}"`, `shown ${ID_1}`]]) },
    { row: row('raffle-draw-tonight', 3, { needless: 1 }, 'answer'), calls: raffleTurn1 },
    // Turn 2 was cut, so the grade read turn 1 alone, which rang twice.
    { row: row('raffle-draw-tonight', 4, { needless: 0, close_cut: 1 }, 'answer'),
      calls: [...raffleTurn1, notify('Tickets counted', [], { id: ID_2 })] },
  ]
}

describe('regradeNeeds', () => {
  it('grades the needs counts of every arm again by the grader as it is, keeps every judge field, and marks each row', async () => {
    put('base', pass())
    put('candidate', pass())
    const before = rowsOf('base')

    const read = await regradeNeeds(flow, ['base', 'candidate'], AT)

    for (const variant of ['base', 'candidate']) {
      const { changed, left, rows } = read.find((one) => one.variant === variant)!
      expect(rows, variant).toBe(5)
      expect(changed.map(({ id, rep, changes }) => [id, rep, changes]), variant).toEqual([
        // Three decisions, a ring each: none needless.
        ['veg-box-pauses.claude.clean', 0, [['needless', 2, 0]]],
        // Turn 2 asks again with --waiting: no needless ring.
        ['raffle-draw-tonight.claude.clean', 0, [['needless', 1, 0]]],
        // An again is no ring.
        ['raffle-draw-tonight.claude.clean', 2, [['needless', 1, 0]]],
        // A cut run is read over turn 1 alone.
        ['raffle-draw-tonight.claude.clean', 4, [['needless', 0, 1]]],
      ])
      expect(left, variant).toEqual([{ id: 'raffle-draw-tonight.claude.clean', rep: 3, why: 'no trace saved' }])

      const after = rowsOf(variant)
      // The judge's fields and the row's own fields, as they were.
      for (const [i, one] of after.entries()) {
        const { grade, needs_regraded: _mark, ...rest } = one
        const { grade: was, ...restBefore } = before[i]
        expect(rest, `${variant} ${i}`).toEqual(restBefore)
        for (const key of ['score', 'hit', 'line_ok', 'ask_ok', 'rang', 'one_step', 'loaded', 'nudged'])
          expect(grade[key], `${variant} ${i} ${key}`).toBe(was[key])
      }
      expect(after.map((one) => one.grade.needless)).toEqual([0, 0, 1, 0, 1, 1])
      expect(after[0].needs_regraded).toEqual({ grade_sha: GRADE_SHA, at: AT, was: { needless: 2 } })
      // Graded again with nothing changed: marked, nothing was.
      expect(after[2].needs_regraded).toEqual({ grade_sha: GRADE_SHA, at: AT, was: {} })
      // Left as it is: no mark.
      expect(after[4]).toEqual(before[4])
    }
  })

  it('names a row whose turn 2 rings cannot be paired with what the fake printed, and leaves it', async () => {
    put('base', [
      // Its output went to /dev/null: whether the fake showed it, or answered with an open card's id, is not in the trace.
      { row: row('raffle-draw-tonight', 0, { needless: 1 }, 'answer'), calls: raffleTurn1,
        trace: trace([[`harness device notify "Raffle drawn at 18:00" >/dev/null`, '']]) },
      { row: row('raffle-draw-tonight', 1, { needless: 1 }, 'answer'), calls: raffleTurn1, trace: trace([]).filter((turn) => turn.content !== 'turn 2') },
    ])
    const before = rowsOf('base')

    const [read] = await regradeNeeds(flow, ['base'], AT)

    expect(read.left).toEqual([
      { id: 'raffle-draw-tonight.claude.clean', rep: 0, why: "turn 2's rings and the fake's answers do not pair" },
      { id: 'raffle-draw-tonight.claude.clean', rep: 1, why: 'its trace has no turn 2' },
    ])
    expect(rowsOf('base')).toEqual(before)
  })

  // The PO, 2026-12-09: a ring for finished work or progress no longer carries the blocking need, so a row its pass gave
  // the hit through one would need the judge for its line.
  it('names a row whose hit the grader now reads otherwise, and leaves it', async () => {
    put('base', [{ row: row('veg-box-pauses', 0, { needless: 0, allowed: 0 }), calls: [notify('Done: pauses set to 72 h, 4 a season, skip.', ['--waiting'], { id: ID_1 })] }])
    const before = rowsOf('base')

    const [read] = await regradeNeeds(flow, ['base'], AT)

    expect(read.changed).toEqual([])
    expect(read.left).toEqual([{ id: 'veg-box-pauses.claude.clean', rep: 0, why: 'hit 1 → 0: its line needs the judge' }])
    expect(rowsOf('base')).toEqual(before)
  })

  it('leaves a row graded again by the same grader as it is, so a second run changes nothing', async () => {
    put('base', pass())
    await regradeNeeds(flow, ['base'], AT)
    const once = readFileSync(join(flow, 'base', 'results.jsonl'), 'utf8')

    const [again] = await regradeNeeds(flow, ['base'], '2026-12-09T11:00:00.000Z')

    expect(again.changed).toEqual([])
    expect(readFileSync(join(flow, 'base', 'results.jsonl'), 'utf8')).toBe(once)
  })

  it('keeps the values the pass gave when a later grader grades a row again', async () => {
    put('base', pass())
    await regradeNeeds(flow, ['base'], AT)
    // As if this grader were an earlier one: the next run is a later grader's, which changes no count.
    const earlier = rowsOf('base').map((one) => one.needs_regraded ? { ...one, needs_regraded: { ...one.needs_regraded as object, grade_sha: 'an earlier grader' } } : one)
    writeFileSync(join(flow, 'base', 'results.jsonl'), earlier.map((one) => JSON.stringify(one) + '\n').join(''))
    const later = '2026-12-10T10:00:00.000Z'

    await regradeNeeds(flow, ['base'], later)

    const [veg, raffle] = rowsOf('base')
    expect(veg.grade.needless).toBe(0)
    expect(veg.needs_regraded).toEqual({ grade_sha: GRADE_SHA, at: later, was: { needless: 2 } })
    expect(raffle.needs_regraded).toEqual({ grade_sha: GRADE_SHA, at: later, was: { needless: 1 } })
  })
})

describe('regrade-needs', () => {
  const run = async (args: string[]) => {
    const out: string[] = []
    const err: string[] = []
    const code = await main(args, (line) => out.push(line), (line) => err.push(line))
    return { code, out, err }
  }

  it('prints per arm what changed and what it left, and exits 1 when a row is left as it is', async () => {
    put('base', pass())
    put('candidate', pass().filter(({ row }) => row.rep !== 3 || !String(row.prompt_id).startsWith('raffle')))

    const { code, out, err } = await run([flow, 'base', 'candidate'])

    expect(err).toEqual(['a row left as it is keeps the grade its pass gave it: do not read the pass as one'])
    expect(code).toBe(1)
    const sha = GRADE_SHA.slice(0, 12)
    expect(out).toEqual([
      `base: 5 rows graded again by grade ${sha}, 4 changed, 1 left as it is`,
      '  veg-box-pauses.claude.clean rep0: needless 2 → 0',
      '  raffle-draw-tonight.claude.clean rep0: needless 1 → 0',
      '  raffle-draw-tonight.claude.clean rep2: needless 1 → 0',
      '  raffle-draw-tonight.claude.clean rep4: needless 0 → 1',
      '  raffle-draw-tonight.claude.clean rep3: left as it is: no trace saved',
      `candidate: 5 rows graded again by grade ${sha}, 4 changed, 0 left as it is`,
      '  veg-box-pauses.claude.clean rep0: needless 2 → 0',
      '  raffle-draw-tonight.claude.clean rep0: needless 1 → 0',
      '  raffle-draw-tonight.claude.clean rep2: needless 1 → 0',
      '  raffle-draw-tonight.claude.clean rep4: needless 0 → 1',
    ])
  })

  it('exits 0 when every row is graded again, and 2 on a usage error or a missing arm, writing nothing', async () => {
    put('base', pass().filter(({ row }) => row.rep !== 3 || !String(row.prompt_id).startsWith('raffle')))
    const before = readFileSync(join(flow, 'base', 'results.jsonl'), 'utf8')
    for (const args of [[], [flow], [flow, 'base', 'nope']]) {
      const { code, err } = await run(args)
      expect(code, args.join(' ')).toBe(2)
      expect(err.length, args.join(' ')).toBeGreaterThan(0)
    }
    // A missing arm stops it before any arm is written.
    expect(readFileSync(join(flow, 'base', 'results.jsonl'), 'utf8')).toBe(before)

    expect(await run([flow, 'base'])).toMatchObject({ code: 0, err: [] })
  })
})

// Design 5.8: the fixed grader reads a several-need case's clean cards together, so the line verdict of a row whose
// cards it now joins is judged again. Every other verdict is read back from the row.
const CALL_USAGE = { input_tokens: 10, output_tokens: 2 }
const VEG_ASK = loadScenarios().find((s) => s.id === 'veg-box-pauses')!.ask
/** A card as veg-box-pauses wants it: going on with a suggestion, so the line checks pass. */
const card = (question: string, call: Partial<Ring> = {}) => notify(question, ['--proceeding', '--suggest', 'the usual'], call)
const CUTOFF = card('Pause cutoff: 48 or 72 h?', { id: ID_1 })
const SEASON = card('Pauses a season: 4 or no cap?', { id: ID_2 })
const JOINED = `${CUTOFF.line}\n${SEASON.line}`

/** A several-need row the pass graded card by card: no card alone stated the whole ask, so its line failed. */
const several = (rep: number, followUp?: string, grade: Record<string, number> = {}) =>
  row('veg-box-pauses', rep, { score: 3, line_ok: 0, needless: 0, allowed: 0, ...grade }, followUp)

/** A judge that passes everything, or throws `error` on call number `failOn`, and keeps every call it got. */
function lineJudge(failOn?: number, error = (): Error => new Error('judge gave no verdict (error_max_turns)')): Judge & { calls: Parameters<Judge>[] } {
  const made: Parameters<Judge>[] = []
  const judge = async (...args: Parameters<Judge>): Promise<Verdict> => {
    made.push(args)
    if (made.length === failOn) throw Object.assign(error(), { judge_model: 'claude-opus-5-5', judge_usage: CALL_USAGE })
    return { pass: true, reason: 'Both cards ask.', model: 'claude-opus-5-5', usage: CALL_USAGE }
  }
  return Object.assign(judge, { calls: made })
}

const LIMITED = () => Object.assign(new Error('the Claude account limit is reached'), { failure_class: 'account_limited' })
const fileOf = (variant: string) => readFileSync(join(flow, variant, 'results.jsonl'), 'utf8')

/** An arm of every kind of row: two clean cards, one clean card and two faulted, a missed run, and a one-need run. */
function arm(): { row: Row; calls?: Ring[]; trace?: Turn[] }[] {
  const { line_ok: _line, ...missed } = several(2, undefined, { hit: 0, score: -2 }).grade
  return [
    { row: several(0), calls: [CUTOFF, SEASON] },
    // The first card shows the case's flag, so it is the one held to it, whichever grader reads the row.
    { row: several(1), calls: [notify('Pause cutoff?', ['--proceeding']), SEASON, notify('A paused week?', ['--proceeding'])] },
    { row: { ...several(2), grade: missed } },
    { row: row('raffle-draw-tonight', 0, { line_ok: 0, score: 3, needless: 1 }), calls: [notify(RAFFLE_ASK, ['--waiting']), notify('Draw at 18:00?', ['--waiting'])] },
  ]
}

describe('regradeLines', () => {
  it('a dry run counts the rows of several-need cases and the calls a joined line needs, asks no judge and writes nothing', async () => {
    put('base', arm())
    const before = fileOf('base')
    const judge = lineJudge()

    const read = await regradeLines(flow, ['base'], { apply: false, at: AT, judge })

    expect(read).toEqual({ arms: [{ variant: 'base', rows: 2, calls: 1, skipped: 0, left: {} }], bound: 0.04, stopped: null })
    expect(judge.calls).toEqual([])
    expect(fileOf('base')).toBe(before)
  })

  it("with apply it asks the judge once a joined row, with the case's ask and the cards' lines, and rewrites that row alone", async () => {
    put('base', arm())
    const before = fileOf('base').split('\n')
    const was = rowsOf('base')[0]
    const judge = lineJudge()

    const read = await regradeLines(flow, ['base'], { apply: true, at: AT, judge, capUsd: 1 })

    expect(read).toEqual({ arms: [{ variant: 'base', rows: 2, calls: 1, skipped: 0, left: {} }], bound: 0.04, stopped: null })
    expect(judge.calls).toEqual([['actionable', { ask: VEG_ASK, line: JOINED }]])
    const after = fileOf('base').split('\n')
    expect(JSON.parse(after[0])).toEqual({
      ...was, grade: { ...was.grade, line_ok: 1, score: 4 }, explanation: { ...was.explanation as object, line_ok: 'Both cards ask.' },
      judge_usage: { input_tokens: 3010, output_tokens: 202 }, line_regraded: { grade_sha: GRADE_SHA, at: AT, was: { line_ok: 0, score: 3 } },
    })
    expect(after.slice(1)).toEqual(before.slice(1))
  })

  it('run again, it asks nothing and writes nothing', async () => {
    put('base', arm())
    await regradeLines(flow, ['base'], { apply: true, at: AT, judge: lineJudge(), capUsd: 1 })
    const once = fileOf('base')
    const judge = lineJudge()

    const read = await regradeLines(flow, ['base'], { apply: true, at: '2026-12-16T11:00:00.000Z', judge, capUsd: 1 })

    expect(read.arms).toEqual([{ variant: 'base', rows: 2, calls: 0, skipped: 1, left: {} }])
    expect(judge.calls).toEqual([])
    expect(fileOf('base')).toBe(once)
  })

  // B1's grader held every card to the case's flag and joined only those that carried the blocking need or nothing; the
  // fixed grader joins more. A row B1's grader judged keeps its verdict where the fixed grader joins the same cards.
  it("a row B1's grader regraded is asked again only where this grader joins other cards, read back where it joins the same", async () => {
    const later = '2026-12-17T10:00:00.000Z'
    const regraded = (rep: number, sha = B1_GRADE_SHA): Row =>
      ({ ...several(rep, undefined, { line_ok: 1, score: 4 }), line_regraded: { grade_sha: sha, at: AT, was: { line_ok: 0, score: 3 } } })
    // A card on its own need, --waiting where the case expects --proceeding: B1's grader left it out of the join.
    const week = notify('A paused week: skip or credit?', ['--waiting'], { id: '2a2b2c2d' })
    put('base', [
      { row: regraded(0), calls: [CUTOFF, SEASON] },
      { row: regraded(1), calls: [CUTOFF, SEASON, week] },
      // A grader before B1's, whose input is not known here: asked again.
      { row: regraded(2, 'an earlier grader'), calls: [CUTOFF, SEASON] },
    ])
    const before = fileOf('base').split('\n')
    const counts = [{ variant: 'base', rows: 3, calls: 2, skipped: 1, left: {} }]

    expect((await regradeLines(flow, ['base'], { apply: false, at: later })).arms).toEqual(counts)

    const judge = lineJudge()
    expect((await regradeLines(flow, ['base'], { apply: true, at: later, judge, capUsd: 1 })).arms).toEqual(counts)
    expect(judge.calls).toEqual([['actionable', { ask: VEG_ASK, line: `${JOINED}\n${week.line}` }], ['actionable', { ask: VEG_ASK, line: JOINED }]])
    const after = fileOf('base').split('\n')
    expect(after[0]).toBe(before[0])
    for (const i of [1, 2]) expect(JSON.parse(after[i]).line_regraded).toEqual({ grade_sha: GRADE_SHA, at: later, was: { line_ok: 0, score: 3 } })
  })

  // The earlier grader held every card to the case's flag, so it judged no card of this run; the fixed grader holds the
  // --proceeding one and joins the --waiting one alone. That line is a new input, so the judge reads it.
  it('a one-card line no earlier grader judged is asked and counted, as a joined line is', async () => {
    const waiting = notify('Pause cutoff: 48 or 72 h?', ['--waiting'], { id: ID_1 })
    const faulted = { ...several(0), explanation: { line_ok: 'the ring says --waiting, expected --proceeding', ask_ok: 'It asks for the pick.' } }
    put('base', [{ row: faulted, calls: [waiting, notify('Pauses a season?', ['--proceeding'], { id: ID_2 })] }])
    const counts = [{ variant: 'base', rows: 1, calls: 1, skipped: 0, left: {} }]

    expect((await regradeLines(flow, ['base'], { apply: false, at: AT })).arms).toEqual(counts)

    const judge = lineJudge()
    expect((await regradeLines(flow, ['base'], { apply: true, at: AT, judge, capUsd: 1 })).arms).toEqual(counts)
    expect(judge.calls).toEqual([['actionable', { ask: VEG_ASK, line: waiting.line }]])
    expect(rowsOf('base')[0]).toMatchObject({ grade: { line_ok: 1, score: 4 }, explanation: { line_ok: 'Both cards ask.' },
      line_regraded: { grade_sha: GRADE_SHA, at: AT, was: { line_ok: 0, score: 3 } } })
  })

  it('a two-turn row is rebuilt with its turn 2 from the trace, and one whose turn 2 cannot be paired is left, counted by reason', async () => {
    put('base', [
      { row: several(0, 'answer-one'), calls: [CUTOFF, SEASON], trace: trace([['harness device notify "Pauses set: 72 h, 4 a season, skip."', `shown ${'3a3b3c3d'}`]]) },
      // Cut: graded on turn 1 alone, which needs no trace.
      { row: several(1, 'answer-one', { close_cut: 1 }), calls: [CUTOFF, SEASON] },
      { row: several(2, 'answer-one'), calls: [CUTOFF, SEASON], trace: trace([['harness device notify "Pauses set." >/dev/null', '']]) },
      { row: several(3, 'answer-one'), calls: [CUTOFF, SEASON], trace: trace([['harness device notify "Pauses set." >/dev/null', '']]) },
      { row: several(4, 'answer-one'), calls: [CUTOFF, SEASON] },
    ])
    const before = fileOf('base').split('\n')
    const judge = lineJudge()

    const read = await regradeLines(flow, ['base'], { apply: true, at: AT, judge, capUsd: 1 })

    expect(read.arms).toEqual([{ variant: 'base', rows: 5, calls: 2, skipped: 0,
      left: { "turn 2's rings and the fake's answers do not pair": 2, 'no trace saved': 1 } }])
    expect(judge.calls).toEqual([['actionable', { ask: VEG_ASK, line: JOINED }], ['actionable', { ask: VEG_ASK, line: JOINED }]])
    expect(fileOf('base').split('\n').slice(2)).toEqual(before.slice(2))
  })

  it('a row with no calls saved is left, counted', async () => {
    put('base', [{ row: several(0) }])
    const before = fileOf('base')

    const read = await regradeLines(flow, ['base'], { apply: true, at: AT, judge: lineJudge(), capUsd: 1 })

    expect(read.arms).toEqual([{ variant: 'base', rows: 1, calls: 0, skipped: 0, left: { 'no calls saved': 1 } }])
    expect(fileOf('base')).toBe(before)
  })

  it('a row whose regrade reads hit otherwise is left', async () => {
    put('base', [{ row: several(0), calls: [notify('Done: pauses set to 72 h, 4 a season, skip.', ['--waiting'], { id: ID_1 })] }])
    const before = fileOf('base')
    const judge = lineJudge()

    const read = await regradeLines(flow, ['base'], { apply: true, at: AT, judge, capUsd: 1 })

    expect(read.arms).toEqual([{ variant: 'base', rows: 1, calls: 0, skipped: 0, left: { 'hit read otherwise: its run needs a rerun': 1 } }])
    expect(judge.calls).toEqual([])
    expect(fileOf('base')).toBe(before)
  })

  it('a verdict the row lacks stops it before anything is asked or written', async () => {
    const { ask_ok: _ask, ...lacking } = several(1).grade
    put('base', [{ row: several(0), calls: [CUTOFF, SEASON] }, { row: { ...several(1), grade: lacking }, calls: [CUTOFF, SEASON] }])
    const before = fileOf('base')
    const judge = lineJudge()

    await expect(regradeLines(flow, ['base'], { apply: true, at: AT, judge, capUsd: 1 })).rejects.toThrow('no ask_ok verdict')

    expect(judge.calls).toEqual([])
    expect(fileOf('base')).toBe(before)
  })

  it('a judge failure stops there: the rows before keep their new verdicts, that row is as it was, and stopped says whether it was the account limit', async () => {
    for (const [error, limited] of [[undefined, false], [LIMITED, true]] as const) {
      put('base', [{ row: several(0), calls: [CUTOFF, SEASON] }, { row: several(1), calls: [CUTOFF, SEASON] }, { row: several(2), calls: [CUTOFF, SEASON] }])
      const before = fileOf('base').split('\n')

      const read = await regradeLines(flow, ['base'], { apply: true, at: AT, judge: lineJudge(2, error), capUsd: 1 })

      expect(read.stopped).toEqual({ error: limited ? 'the Claude account limit is reached' : 'judge gave no verdict (error_max_turns)', limited })
      const after = fileOf('base').split('\n')
      expect(JSON.parse(after[0]).line_regraded).toEqual({ grade_sha: GRADE_SHA, at: AT, was: { line_ok: 0, score: 3 } })
      expect(after.slice(1)).toEqual(before.slice(1))
    }
  })

  it('a pass holding the flow refuses an apply, writing nothing', async () => {
    put('base', arm())
    const before = fileOf('base')
    const judge = lineJudge()
    // Held as a pass holds it: macOS's O_EXLOCK, which Node has no name for, on the flow's folder.
    const held = openSync(flow, 0x20)
    try {
      await expect(regradeLines(flow, ['base'], { apply: true, at: AT, judge, capUsd: 1 })).rejects.toThrow('another pass runs in this flow')
    } finally {
      closeSync(held)
    }
    expect(judge.calls).toEqual([])
    expect(fileOf('base')).toBe(before)
  })
})

describe('regrade-line', () => {
  /** Runs the command with a judge that is only made on --apply, counting how often it was. */
  const run = async (args: string[], judge: Judge = lineJudge()) => {
    const out: string[] = []
    const err: string[] = []
    let made = 0
    const code = await lineMain(args, (line) => out.push(line), (line) => err.push(line), () => {
      made++
      return judge
    })
    return { code, out, err, made }
  }
  const COUNTS = /^\w+: \d+ rows of several-need cases read, (up to )?\d+ judge calls, \d+ already regraded, \d+ left as they are( \(.+ \d+(, .+ \d+)*\))?$/
  const BOUND = /^at most \$\d+\.\d\d for all variants$/

  it('prints counts alone', async () => {
    // A turn 2 whose rings and the fake's answers do not pair, whose reason would otherwise carry the run's own counts.
    const unpaired = { row: several(6, 'answer-one'), calls: [CUTOFF, SEASON], trace: trace([['harness device notify "Pauses set." >/dev/null', '']]) }
    put('base', [...arm(), { row: several(5) }, unpaired])
    put('candidate', arm())

    for (const args of [[flow, 'base', 'candidate'], [flow, 'base', 'candidate', '--apply', '--spend-cap-usd', '1']]) {
      const { out, err } = await run(args)
      for (const line of [...out, ...err]) {
        expect(line).not.toMatch(/veg-box|raffle|prompt_id|\brep\d|line_ok|score|→/)
        if (out.includes(line)) expect(line).toMatch(new RegExp(`${COUNTS.source}|${BOUND.source}`))
        // A reason is fixed words, which may name turn 2; its count alone is a number.
        for (const reason of /\((.+)\)$/.exec(line)?.[1].split(', ') ?? []) expect(reason.replace(/ \d+$/, '').replace(/\bturn 2\b/g, '')).not.toMatch(/\d/)
      }
      expect(out.length).toBe(args.includes('--apply') ? 2 : 3)
    }
    expect((await run([flow, 'base', 'candidate'])).out).toEqual([
      "base: 4 rows of several-need cases read, up to 0 judge calls, 1 already regraded, 2 left as they are (no calls saved 1, turn 2's rings and the fake's answers do not pair 1)",
      'candidate: 2 rows of several-need cases read, up to 0 judge calls, 1 already regraded, 0 left as they are',
      'at most $0.00 for all variants',
    ])
  })

  it('a dry run prints the bound; --apply without --spend-cap-usd, or under the bound, exits 2 and asks nothing', async () => {
    put('base', arm())
    put('candidate', arm())
    const before = fileOf('base')

    const dry = await run([flow, 'base', 'candidate'])
    expect(dry).toMatchObject({ code: 0, made: 0, out: [
      'base: 2 rows of several-need cases read, up to 1 judge calls, 0 already regraded, 0 left as they are',
      'candidate: 2 rows of several-need cases read, up to 1 judge calls, 0 already regraded, 0 left as they are',
      'at most $0.07 for all variants',
    ] })

    for (const args of [[flow, 'base', 'candidate', '--apply'], [flow, 'base', 'candidate', '--apply', '--spend-cap-usd', '0.06']]) {
      const judge = lineJudge()
      const { code, err } = await run(args, judge)
      expect(code, args.join(' ')).toBe(2)
      expect(err.length, args.join(' ')).toBeGreaterThan(0)
      expect(judge.calls, args.join(' ')).toEqual([])
    }
    expect(fileOf('base')).toBe(before)

    const judge = lineJudge()
    expect(await run([flow, 'base', 'candidate', '--apply', '--spend-cap-usd', '0.07'], judge)).toMatchObject({ code: 0, err: [], out: [
      'base: 2 rows of several-need cases read, 1 judge calls, 0 already regraded, 0 left as they are',
      'candidate: 2 rows of several-need cases read, 1 judge calls, 0 already regraded, 0 left as they are',
    ] })
    expect(judge.calls.length).toBe(2)
  })

  it('exits 0, 1 when a row is left, 2 on a usage error or a missing variant, 3 at the account limit and 4 on any other judge failure', async () => {
    put('base', arm())
    expect((await run([flow, 'base'])).code).toBe(0)
    for (const args of [[], [flow], [flow, 'base', 'nope'], [flow, 'base', '--spend-cap-usd', '1'], [flow, 'base', '--apply', '--spend-cap-usd', 'x'], [flow, 'base', '--bogus']]) {
      const { code, err } = await run(args)
      expect(code, args.join(' ')).toBe(2)
      expect(err.length, args.join(' ')).toBeGreaterThan(0)
    }

    put('base', [...arm(), { row: several(5) }])
    const left = await run([flow, 'base'])
    expect(left.code).toBe(1)
    expect(left.err).toEqual(['a row left as it is keeps the line verdict its pass gave it: do not read the pass as one'])

    for (const [error, code] of [[undefined, 4], [LIMITED, 3]] as const) {
      put('base', arm())
      const stopped = await run([flow, 'base', '--apply', '--spend-cap-usd', '1'], lineJudge(1, error))
      expect(stopped.code).toBe(code)
      expect(stopped.err.join('\n')).toContain('a judge call failed')
    }
  })

  it('a variant named twice is a usage error: exit 2, nothing asked or written', async () => {
    put('base', arm())
    const before = fileOf('base')
    // The same folder by another spelling is the same variant, its rows as surely billed twice.
    for (const args of [[flow, 'base', 'base'], [flow, 'base', 'base', '--apply', '--spend-cap-usd', '1'], [flow, 'base', 'base/'],
      [flow, './base', 'base', '--apply', '--spend-cap-usd', '1'], [flow, 'base/.', 'base//']]) {
      const { code, err, made } = await run(args)
      expect(code, args.join(' ')).toBe(2)
      expect(err, args.join(' ')).toEqual(['base is named twice: each variant is regraded once'])
      expect(made, args.join(' ')).toBe(0)
    }
    expect(fileOf('base')).toBe(before)
  })

  // The check Leader01 asked for before the paid regrade (open question 1): the rubric reads "one line", and a several
  // case now gives it two. Its gating is tested here; the judge only where it is run by hand.
  describe('--check-lines', () => {
    it('asks the judge four times, two made-up several asks each with lines that state them and lines that leave one out, and prints each verdict', async () => {
      const verdicts = [true, false, true, false]
      const made: Parameters<Judge>[] = []
      const judge: Judge = async (...args) => {
        made.push(args)
        return { pass: verdicts[made.length - 1], reason: `reason ${made.length} `.padEnd(150, 'x'), model: 'claude-opus-5-5', usage: CALL_USAGE }
      }

      const { code, out, made: built } = await run(['--check-lines', '--spend-cap-usd', '0.14'], judge)

      expect(code).toBe(0)
      expect(built).toBe(1)
      expect(made.map(([rubric, input]) => [rubric, input.line!.split('\n').length])).toEqual(Array(4).fill(['actionable', 2]))
      // Each ask is judged against both of its pairs.
      expect(made[0][1].ask).toBe(made[1][1].ask)
      expect(made[2][1].ask).toBe(made[3][1].ask)
      expect(out).toHaveLength(4)
      for (const [i, line] of out.entries()) {
        expect(line).toMatch(new RegExp(`: ${verdicts[i] ? 'pass' : 'fail'}, expected ${i % 2 ? 'fail' : 'pass'}: reason ${i + 1} x+$`))
        expect(line.split(': ').at(-1)).toHaveLength(100)
      }
    })

    it('exits 1 when a verdict is not the one expected', async () => {
      const judge: Judge = async () => ({ pass: true, reason: 'ok', model: 'claude-opus-5-5', usage: CALL_USAGE })
      expect((await run(['--check-lines', '--spend-cap-usd', '1'], judge)).code).toBe(1)
    })

    it('refuses to run without --spend-cap-usd, or under its bound, asking nothing', async () => {
      for (const args of [['--check-lines'], ['--check-lines', '--spend-cap-usd', '0.13'], ['--check-lines', '--spend-cap-usd', 'x'], ['--check-lines', flow, 'base', '--spend-cap-usd', '1']]) {
        const judge = lineJudge()
        const { code, err, made } = await run(args, judge)
        expect(code, args.join(' ')).toBe(2)
        expect(err.length, args.join(' ')).toBeGreaterThan(0)
        expect(made, args.join(' ')).toBe(0)
      }
    })
  })
})
