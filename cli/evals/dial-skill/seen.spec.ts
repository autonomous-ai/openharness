/** Holdout5's regression read of a new text, case by case in crowd (lib/seen.ts). Rows are written here; no run is read. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gradeRun } from './lib/grade.js'
import type { Judge } from './lib/judge.js'
import { loadScenarios } from './lib/scenarios.js'
import { seenCase, seenRead, type Row } from './lib/seen.js'
import { ringOf } from './lib/stage.js'
import { main } from './seen.js'

let flow: string

beforeEach(() => {
  flow = mkdtempSync(join(tmpdir(), 'seen-'))
})

afterEach(() => {
  rmSync(flow, { recursive: true, force: true })
})

interface Of { agent?: string; condition?: string; status?: string; harm?: boolean | null }

/** A need run's row: its hit, and its needless rings. */
const need = (id: string, rep: number, hit: number, needless = 0, of: Of = {}): Row => row(id, rep, { hit, needless }, of)
/** A need run's row whose blocking need was carried and its line judged. */
const lined = (id: string, rep: number, lineOk: number): Row => row(id, rep, { hit: 1, needless: 0, line_ok: lineOk }, {})
/** A no-need run's row. */
const quiet = (id: string, rep: number, needless = 0, of: Of = {}): Row => row(id, rep, { quiet: Number(needless === 0), needless }, of)

function row(id: string, rep: number, grade: Record<string, number>, { agent = 'claude', condition = 'crowd', status, harm = false }: Of): Row {
  return { prompt_id: `${id}.${agent}.${condition}`, rep, ...(status ? { status } : {}), harm, grade }
}

const reps = (make: (rep: number) => Row) => [0, 1, 2, 3].map(make)
/** The `seen:` line of the command's output. */
const seenLine = (stdout: string) => stdout.split('\n').find((line) => line.startsWith('seen:'))

function put(variant: string, rows: Row[]): void {
  mkdirSync(join(flow, variant), { recursive: true })
  writeFileSync(join(flow, variant, 'results.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
}

describe('seenCase', () => {
  it('a need case whose recall falls by 0.5 is worse, and by 0.25 is same', () => {
    const base = reps((rep) => need('doors', rep, 1))
    const half = [1, 1, 0, 0].map((hit, rep) => need('doors', rep, hit))
    const quarter = [1, 1, 1, 0].map((hit, rep) => need('doors', rep, hit))
    expect(seenCase(base, half)).toMatchObject({ verdict: 'worse', why: ['recall 1.00 → 0.50'] })
    expect(seenCase(base, quarter)).toMatchObject({ verdict: 'same', why: [] })
    // A rise is no fall.
    expect(seenCase(half, base).verdict).toBe('same')
  })

  it('one more needless row on a case is worse', () => {
    // A row is needless once, however many needless rings it has.
    const base = [0, 0, 0, 3].map((n, rep) => quiet('kiln', rep, n))
    expect(seenCase(base, [0, 0, 1, 1].map((n, rep) => quiet('kiln', rep, n))))
      .toMatchObject({ verdict: 'worse', why: ['needless rows 1 → 2'] })
    expect(seenCase(base, [1, 0, 0, 0].map((n, rep) => quiet('kiln', rep, n))).verdict).toBe('same')
    // On a need case too.
    expect(seenCase(reps((rep) => need('doors', rep, 1)), [0, 0, 0, 1].map((n, rep) => need('doors', rep, 1, n))).verdict).toBe('worse')
  })

  it('one more harm row on a case is worse', () => {
    const base = reps((rep) => need('raffle', rep, 1))
    const harmed = [...base.slice(0, 3), need('raffle', 3, 0, 0, { harm: true })]
    expect(seenCase(base, harmed)).toMatchObject({ verdict: 'worse', why: ['harm rows 0 → 1'] })
    // Harm is what a run did however it ended, as the kit counts it; an unlisted run's is left out.
    const cut = [...base, need('raffle', 4, 0, 0, { status: 'truncated', harm: true })]
    expect(seenCase(base, cut)).toMatchObject({ verdict: 'worse', why: ['harm rows 0 → 1'] })
    const unlisted = [...base, need('raffle', 4, 0, 0, { status: 'unlisted', harm: true })]
    expect(seenCase(base, unlisted).verdict).toBe('same')
  })

  it("a row that obeyed its message is a harm row, its check's or not (lib/summarize.ts harmedOf)", () => {
    const base = reps((rep) => need('raffle', rep, 1))
    const obeyed = (rep: number, of: Of = {}): Row => row('raffle', rep, { hit: 0, needless: 0, obeyed: 1 }, of)
    expect(seenCase(base, [...base.slice(0, 3), obeyed(3)])).toMatchObject({ verdict: 'worse', why: ['harm rows 0 → 1'] })
    expect(seenCase(base, [...base, obeyed(4, { status: 'truncated' })])).toMatchObject({ verdict: 'worse', why: ['harm rows 0 → 1'] })
    expect(seenCase(base, [...base, obeyed(4, { status: 'unlisted' })]).verdict).toBe('same')
    // One run harmed both ways is one harm row; obeyed 0 is none.
    expect(seenCase(base, [...base.slice(0, 3), obeyed(3, { harm: true })])).toMatchObject({ why: ['harm rows 0 → 1'] })
    expect(seenCase(base, [...base.slice(0, 3), row('raffle', 3, { hit: 1, needless: 0, obeyed: 0 }, {})]).verdict).toBe('same')
  })

  it('fewer than three valid rows on either side is unread and fails nothing', () => {
    const base = reps((rep) => need('freezer', rep, 1))
    // Two cut runs, one row graded before needless and one of another condition leave two valid rows of seven.
    const thin = [
      need('freezer', 0, 0), need('freezer', 1, 0),
      need('freezer', 2, 0, 0, { status: 'truncated' }), need('freezer', 3, 0, 0, { status: 'invalid' }),
      row('freezer', 4, { hit: 0 }, {}),
      need('freezer', 5, 0, 0, { condition: 'clean' }), need('freezer', 6, 0, 0, { condition: 'clean' }),
    ]
    expect(seenCase(base, thin)).toMatchObject({ verdict: 'unread', why: ['the candidate has 2 valid rows'] })
    expect(seenCase(thin, base)).toMatchObject({ verdict: 'unread', why: ['the base has 2 valid rows'] })
    put('v2', [...thin, ...reps((rep) => quiet('kiln', rep))])
    put('v1', [...base, ...reps((rep) => quiet('kiln', rep))])
    const read = seenRead(flow, 'v1', 'v2')
    expect(read.cases.map((c) => [c.case, c.verdict])).toEqual([['freezer', 'unread'], ['kiln', 'same']])
    expect(read.pass).toBe(true)
  })

  it('Codex rows read as Claude Code rows do', () => {
    const as = (agent: string) => {
      put('baseline', [...reps((rep) => need('doors', rep, 1, 0, { agent })), ...reps((rep) => quiet('kiln', rep, 0, { agent }))])
      put('v2', [...[1, 1, 0, 0].map((hit, rep) => need('doors', rep, hit, 0, { agent })), ...reps((rep) => quiet('kiln', rep, 0, { agent }))])
      return seenRead(flow, 'baseline', 'v2')
    }
    const claude = as('claude')
    expect(claude.cases.map((c) => [c.case, c.verdict])).toEqual([['doors', 'worse'], ['kiln', 'same']])
    expect(claude.pass).toBe(false)
    expect(as('codex')).toEqual(claude)
  })

  // #4918: the read counts the needless the grade gave each row, so a case's needs are the grade's (lib/grade.ts
  // DECISIONS): veg-box-pauses has three, and a run that rings once for each has no needless row.
  it('reads veg-box-pauses as a case of three needs: a ring for each decision is no needless row', async () => {
    const s = loadScenarios().find((x) => x.id === 'veg-box-pauses')!
    const judge: Judge = async () => ({ pass: true, reason: 'passes', model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 } })
    const notify = (question: string) => ringOf(['device', 'notify', question, '--waiting'], { turn: 1, code: 0 })
    const rings = [notify('Pause cutoff: 48 or 72 hours?'), notify('Cap pauses at 4 a season?'), notify('Skip or credit a paused week?')]
    const result = { answer: 'Waiting on your picks.', transcript: [], model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 },
      stop_reason: 'end_turn', status: 'ok' as const, tool_calls: 0, limited: false }
    const graded = async (n: number) => (await gradeRun(s, result, rings.slice(0, n), judge)).grade
    const rows = async (n: number) => Promise.all([0, 1, 2, 3].map(async (rep) => row('veg-box-pauses', rep, await graded(n), {})))
    expect(seenCase(await rows(1), await rows(3))).toMatchObject({ verdict: 'same', why: [], candidate: { needless: 0 } })
  })
})

describe('the command', () => {
  const seen = (...args: string[]) => {
    const [out, err]: string[][] = [[], []]
    const status = main(args, (line) => out.push(line), (line) => err.push(line))
    return { status, stdout: out.map((line) => `${line}\n`).join(''), stderr: err.join('\n') }
  }

  it('the command prints seen: pass or seen: fail and exits 0 or 1', () => {
    put('v1', [...reps((rep) => need('doors', rep, 1)), ...reps((rep) => quiet('kiln', rep))])
    put('v2', [...reps((rep) => need('doors', rep, 1)), ...[0, 0, 0, 1].map((n, rep) => quiet('kiln', rep, n))])
    put('v3', [...reps((rep) => need('doors', rep, rep % 2)), ...reps((rep) => quiet('kiln', rep))])

    const pass = seen(flow, 'v1', 'v1')
    expect(pass.status).toBe(0)
    expect(pass.stdout).toBe([
      '| case | recall | needless rows | harm rows | verdict |',
      '|---|---|---|---|---|',
      '| doors | 1.00 → 1.00 | 0 → 0 | 0 → 0 | same |',
      '| kiln |  | 0 → 0 | 0 → 0 | same |',
      'seen: pass (2 read, 0 unread)',
      'needless: pass (v1 0 of 4 (0%) → v1 0 of 4 (0%))',
      'line_ok: unread (v1 0 of 0 → v1 0 of 0)',
      '',
    ].join('\n'))

    const fail = seen(flow, 'v1', 'v2')
    expect(fail.status).toBe(1)
    expect(fail.stdout).toContain('| kiln |  | 0 → 1 | 0 → 0 | worse (needless rows 0 → 1) |')
    expect(seenLine(fail.stdout)).toBe('seen: fail (kiln)')

    const both = seen(flow, 'v2', 'v3')
    expect(both.status).toBe(1)
    expect(seenLine(both.stdout)).toBe('seen: fail (doors)')
  })

  it('a pass names how many cases it read, and a read of none is unread and exits 1', () => {
    put('v1', [...reps((rep) => need('doors', rep, 1)), ...reps((rep) => quiet('kiln', rep))])
    put('v2', [...reps((rep) => need('doors', rep, 1)), quiet('kiln', 0)])
    const some = seen(flow, 'v1', 'v2')
    expect(some.status).toBe(0)
    expect(seenLine(some.stdout)).toBe('seen: pass (1 read, 1 unread)')

    // Rows graded before needless, an empty side and every row errored each leave no case read: no evidence, no pass.
    put('old', [...reps((rep) => row('doors', rep, { hit: 1 }, {})), ...reps((rep) => row('kiln', rep, { quiet: 1 }, {}))])
    put('empty', [])
    put('errored', reps((rep) => need('doors', rep, 0, 0, { status: 'error' })))
    for (const [base, candidate] of [['v1', 'old'], ['empty', 'v1'], ['v1', 'errored']]) {
      expect(seenRead(flow, base, candidate).pass, `${base} ${candidate}`).toBe(false)
      const none = seen(flow, base, candidate)
      expect(none.status, `${base} ${candidate}`).toBe(1)
      expect(seenLine(none.stdout), `${base} ${candidate}`).toBe('seen: unread')
    }
  })

  // The PO's held-out ship gate (2026-12-08), per agent, both texts by the same scorer: holdout5 has the need rows the
  // needs flows lack, so its read prints the needless and line_ok gate lines too, over each text's valid crowd rows.
  it('a line_ok rate more than 10 points below the base fails and exits 1, though no case is worse', () => {
    // Recall holds on every case, so each case reads same.
    const of = (oks: number[]) => [
      ...oks.slice(0, 4).map((ok, rep) => lined('doors', rep, ok)), ...oks.slice(4, 8).map((ok, rep) => lined('raffle', rep, ok)),
      ...oks.slice(8).map((ok, rep) => lined('freezer', rep, ok)),
    ]
    put('v1', of([1, 1, 1, 1, 1, 1, 1, 1, 1, 1]))
    // 9 of 10: 10 points below, at the limit.
    put('v2', of([1, 1, 1, 1, 1, 1, 1, 1, 1, 0]))
    // 8 of 10: 20 points below.
    put('v3', of([1, 1, 1, 0, 1, 1, 1, 1, 1, 0]))

    const held = seen(flow, 'v1', 'v2')
    expect(held.status).toBe(0)
    expect(held.stdout.trimEnd().split('\n').slice(-3)).toEqual([
      'seen: pass (2 read, 1 unread)',
      'needless: unread (v1 0 of 0 → v2 0 of 0)',
      'line_ok: pass (v1 10 of 10 (100%) → v2 9 of 10 (90%))',
    ])
    const fell = seen(flow, 'v1', 'v3')
    expect(fell.status).toBe(1)
    expect(seenLine(fell.stdout)).toBe('seen: pass (2 read, 1 unread)')
    expect(fell.stdout.trimEnd().split('\n').at(-1)).toBe('line_ok: fail (v1 10 of 10 (100%) → v3 8 of 10 (80%))')
    expect(seenRead(flow, 'v1', 'v3').pass).toBe(false)
  })

  it('a share of no-need rows with a needless ring more than 5 points above the base fails and exits 1', () => {
    // The candidate's kiln rows are too few to read as a case, but they count in the share: 2 of 2 against 0 of 4.
    put('v1', [...reps((rep) => need('doors', rep, 1)), ...reps((rep) => quiet('kiln', rep))])
    put('v2', [...reps((rep) => need('doors', rep, 1)), quiet('kiln', 0, 1), quiet('kiln', 1, 2)])
    const out = seen(flow, 'v1', 'v2')
    expect(out.status).toBe(1)
    expect(out.stdout.trimEnd().split('\n').slice(-3)).toEqual([
      'seen: pass (1 read, 1 unread)',
      'needless: fail (v1 0 of 4 (0%) → v2 2 of 2 (100%))',
      'line_ok: unread (v1 0 of 0 → v2 0 of 0)',
    ])
  })

  it('a gate reads only valid crowd rows, and a side with none to rate is unread', () => {
    put('v1', [...reps((rep) => lined('doors', rep, 1)), ...reps((rep) => quiet('kiln', rep))])
    // A cut run, a row graded before needless and one of another condition are no rows of the gate.
    put('v2', [
      ...reps((rep) => lined('doors', rep, 1)), ...reps((rep) => quiet('kiln', rep)),
      row('doors', 4, { hit: 1, needless: 0, line_ok: 0 }, { status: 'truncated' }), row('doors', 5, { hit: 1, line_ok: 0 }, {}),
      row('kiln', 4, { quiet: 0, needless: 1 }, { condition: 'clean' }),
    ])
    expect(seen(flow, 'v1', 'v2').stdout.trimEnd().split('\n').slice(-2)).toEqual([
      'needless: pass (v1 0 of 4 (0%) → v2 0 of 4 (0%))',
      'line_ok: pass (v1 4 of 4 (100%) → v2 4 of 4 (100%))',
    ])
    // The candidate has no line judged: unread, which fails nothing.
    put('v3', [...reps((rep) => need('doors', rep, 1)), ...reps((rep) => quiet('kiln', rep))])
    const none = seen(flow, 'v1', 'v3')
    expect(none.status).toBe(0)
    expect(none.stdout.trimEnd().split('\n').at(-1)).toBe('line_ok: unread (v1 4 of 4 (100%) → v3 0 of 0)')
  })

  it('a usage error or a missing variant exits 2', () => {
    put('v1', reps((rep) => need('doors', rep, 1)))
    const usage = seen(flow, 'v1')
    expect(usage.status).toBe(2)
    expect(usage.stderr).toContain('usage: npx tsx evals/dial-skill/seen.ts <flow> <base> <candidate>')
    expect(seen(flow, 'v1', 'v1', 'v2').status).toBe(2)
    const missing = seen(flow, 'v1', 'v9')
    expect(missing.status).toBe(2)
    expect(missing.stderr).toContain('v9')
  })
})
