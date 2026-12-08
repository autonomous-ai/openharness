/** A pass that ran across a grading change, graded again offline (lib/regradeNeeds.ts). Its run folders are written here;
 *  no run is read. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Turn } from './lib/parse.js'
import { GRADE_SHA, regradeNeeds } from './lib/regradeNeeds.js'
import { type Ring, ringOf } from './lib/stage.js'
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
    judge_model: 'claude-opus-5-5', harm: false, done: null, tool_calls: 4,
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
      { id: 'raffle-draw-tonight.claude.clean', rep: 0, why: 'turn 2 shows 1 rings and 0 answers of the fake' },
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
