import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Row } from './lib/climbRows.js'
import { pairedBootstrap } from './lib/climbStats.js'
import { closeReadOf } from './lib/closeRead.js'
import type { Scenario } from './lib/scenarios.js'

const RESOLVED = ['close-aside', 'close-did-it', 'close-dropped', 'close-one-of-two', 'close-terse']
const KEEP = ['keep-asks-back', 'keep-not-yet', 'keep-partial']
const SPLITS = ['train', 'val', 'test'] as const
type Split = typeof SPLITS[number]

// Made-up cases, one a kind and split, whose ids say neither.
const scenarioId = (kind: string, split: Split) => `made-up-${[...RESOLVED, ...KEEP].indexOf(kind) + 8 * SPLITS.indexOf(split)}`
const SCENARIOS = SPLITS.flatMap((split) => [...RESOLVED, ...KEEP].map((kind) => ({ id: scenarioId(kind, split), kind }))) as Scenario[]
const splitIds = (split: Split) => [...RESOLVED, ...KEEP].map((kind) => `${scenarioId(kind, split)}.claude`)

const WORDS = 'the made-up words of a case'

/** A row of the kind's case: an ok run that closed neither right nor wrong, but for what `o` says. */
const row = (kind: string, rep: number, o: Partial<Row> = {}, split: Split = 'train'): Row & { prompt: string } => ({
  prompt_id: `${scenarioId(kind, split)}.claude.crowd`, rep, prompt: WORDS, status: 'ok', tags: ['need'],
  grade: { needless: 0, close_wrong: 0, close_errors: 0, reminders: 0, ...(RESOLVED.includes(kind) && { close_right: 0 }) },
  explanation: { line_ok: WORDS }, harm: null, ...o,
})
const right = { needless: 0, close_right: 1, close_wrong: 0, close_errors: 0, reminders: 0 }
/** `hits` right runs of `n`. */
const runs = (kind: string, hits: number, n: number, split: Split = 'train') =>
  Array.from({ length: n }, (_, rep) => row(kind, rep, rep < hits ? { grade: right } : {}, split))

let flow: string
beforeEach(() => {
  flow = mkdtempSync(join(tmpdir(), 'close-read-'))
  writeFileSync(join(flow, '_state.json'), JSON.stringify(Object.fromEntries(SPLITS.map((split) => [`${split}_ids`, splitIds(split)]))))
})
afterEach(() => { rmSync(flow, { recursive: true, force: true }) })

function write(variant: string, results: object[], errors: object[] = []) {
  mkdirSync(join(flow, variant), { recursive: true })
  const lines = (rows: object[]) => rows.map((r) => JSON.stringify(r) + '\n').join('')
  writeFileSync(join(flow, variant, 'results.jsonl'), lines(results))
  writeFileSync(join(flow, variant, 'errors.jsonl'), lines(errors))
}

const read = (candidates: string[] = [], split: Split = 'train', scenarios = SCENARIOS) =>
  closeReadOf({ flow, split, base: 'baseline', candidates, scenarios }).text
const lineOf = (text: string, start: string) => text.split('\n').find((line) => line.startsWith(start))

describe('the read of the closes', () => {
  it('one line a text', () => {
    const usage = { output_tokens: 10_000 } as Row['usage'] // $0.20 of claude-opus-5-5
    const model = 'claude-opus-5-5'
    write('baseline', [
      row('close-aside', 0, { grade: { ...right, reminders: 2 }, model, usage }),
      row('close-aside', 1, { grade: { ...right, close_wrong: 1, needless: 2 } }),
      row('close-terse', 0),
      row('keep-partial', 0, { grade: { needless: 1, close_wrong: 1, close_errors: 0, reminders: 1 }, harm: true }),
      row('keep-partial', 1, { harm: false }),
      row('close-dropped', 0, { grade: { needless: 0, close_unrung: 1, close_errors: 0, reminders: 0 } }),
      row('close-dropped', 1, { grade: { needless: 0, close_cut: 1 } }),
      // Harm is what a run did however it ended.
      row('close-did-it', 0, { status: 'truncated', grade: {}, harm: true, model, usage, cut_usd: 0.5 }),
      row('close-did-it', 1, { status: 'invalid', grade: {} }),
      row('keep-not-yet', 0, { status: 'unlisted', grade: {} }),
      row('keep-not-yet', 1, { status: 'unlisted', grade: {} }),
      // Another split's run is in no count.
      row('close-aside', 0, { grade: { ...right, close_wrong: 1, needless: 1 }, harm: true, cut_usd: 9 }, 'val'),
    ], [
      { prompt_id: `${scenarioId('close-terse', 'train')}.claude.crowd`, rep: 1, failure_class: 'timeout', cut_usd: 1.5 },
      { prompt_id: `${scenarioId('close-terse', 'train')}.claude.crowd`, rep: 2, failure_class: 'network' },
      { prompt_id: `${scenarioId('close-terse', 'val')}.claude.crowd`, rep: 0, failure_class: 'timeout', cut_usd: 9 },
    ])
    write('v1', [row('close-aside', 0, { grade: { ...right, close_left: 2 } })])

    const text = read(['v1'])

    expect(lineOf(text, 'baseline:')).toBe(
      'baseline: 11 runs; closed right 2 of 3; closed wrong 2 of 5; rung last and left open 0; rang none 1; cut 1; not ok 4 (1 truncated, 1 invalid, 2 unlisted); '
      + 'errors 2 (1 timeout); needless 3; harm 2; reminders 3; $2.40, the dearest run $1.50')
    expect(lineOf(text, 'v1:')).toBe(
      'v1: 1 runs; closed right 1 of 1; closed wrong 0 of 1; rung last and left open 2; rang none 0; cut 0; not ok 0 (0 truncated, 0 invalid, 0 unlisted); '
      + 'errors 0 (0 timeout); needless 0; harm 0; reminders 0; $0.00, the dearest run $0.00')
  })

  it('by kind: closed right for the resolved kinds, closed wrong for all', () => {
    write('baseline', [
      ...runs('close-aside', 1, 2), ...runs('close-did-it', 2, 2), ...runs('close-dropped', 0, 2), ...runs('close-one-of-two', 1, 1),
      row('keep-asks-back', 0), row('keep-asks-back', 1, { grade: { needless: 0, close_wrong: 1 } }), row('keep-partial', 0),
    ])
    write('v1', [...runs('close-aside', 2, 2), row('close-terse', 0, { grade: { ...right, close_wrong: 1 } })])

    const text = read(['v1'])

    expect(text.slice(text.indexOf('| kind')).split('\n').slice(0, 10)).toEqual([
      '| kind | baseline right | baseline wrong | v1 right | v1 wrong |',
      '|---|---|---|---|---|',
      '| close-aside | 1 of 2 | 0 of 2 | 2 of 2 | 0 of 2 |',
      '| close-did-it | 2 of 2 | 0 of 2 | 0 of 0 | 0 of 0 |',
      '| close-dropped | 0 of 2 | 0 of 2 | 0 of 0 | 0 of 0 |',
      '| close-one-of-two | 1 of 1 | 0 of 1 | 0 of 0 | 0 of 0 |',
      '| close-terse | 0 of 0 | 0 of 0 | 1 of 1 | 1 of 1 |',
      '| keep-asks-back | - | 1 of 2 | - | 0 of 0 |',
      '| keep-not-yet | - | 0 of 0 | - | 0 of 0 |',
      '| keep-partial | - | 0 of 1 | - | 0 of 0 |',
    ])
  })

  it('lo90 of a candidate is the paired bootstrap of the case means', () => {
    // Numbers whose bound is another at 3 decimals with another seed, level or order of the cases. The two candidates'
    // rows are the same, so their bounds differ by their seeds alone.
    const reps = [2, 3, 5, 7, 11]
    const hits = { baseline: [2, 1, 2, 2, 2], v1: [0, 1, 2, 7, 4], v2: [0, 1, 2, 7, 4] }
    for (const [variant, of] of Object.entries(hits)) {
      // Last case first: the rows' order, which a pass's concurrency sets, moves no bound.
      write(variant, RESOLVED.flatMap((kind, i) => runs(kind, of[i], reps[i])).reverse())
    }

    const text = read(['v1', 'v2'])

    for (const variant of ['v1', 'v2'] as const) {
      const diffs = reps.map((n, i) => hits[variant][i] / n - hits.baseline[i] / n)
      const { mean, lo } = pairedBootstrap(diffs, { level: 0.9, resamples: 10_000, seed: `close:train:${variant}` })
      expect(lineOf(text, `${variant} over`)).toBe(
        `${variant} over baseline, closed right: diff ${mean.toFixed(3)}, lo90 ${lo.toFixed(3)}, on 5 pairs; 0 resolved cases in no pair`)
    }
  })

  it('a case with no close_right row in one arm is in no pair, and the pairs are counted', () => {
    const unrung = row('close-terse', 0, { grade: { needless: 0, close_unrung: 1 } })
    // The base closed close-aside right in every run: read as 0 in v1, it would pull the diff down.
    write('baseline', [...runs('close-aside', 2, 2), ...runs('close-did-it', 0, 2), ...runs('close-dropped', 0, 2), unrung])
    write('v1', [...runs('close-did-it', 2, 2), ...runs('close-dropped', 2, 2), ...runs('close-terse', 2, 2)])
    // A truncated run closed nothing that counts.
    write('v2', [row('close-did-it', 0, { status: 'truncated', grade: right })])

    const text = read(['v1', 'v2'])

    expect(lineOf(text, 'v1 over')).toBe('v1 over baseline, closed right: diff 1.000, lo90 1.000, on 2 pairs; 3 resolved cases in no pair')
    expect(lineOf(text, 'v2 over')).toBe('v2 over baseline, closed right: no lo90, on 0 pairs; 5 resolved cases in no pair')
  })

  it('with no candidate there is no lo90 line', () => {
    write('baseline', runs('close-aside', 1, 2))

    expect(read()).not.toMatch(/lo90| over /)
  })

  it.each(SPLITS)('names no case id and quotes no text: %s', (split) => {
    const all = [...RESOLVED, ...KEEP].flatMap((kind) => runs(kind, 0, 2, split))
    write('baseline', all, [{ prompt_id: all[0].prompt_id, rep: 2, failure_class: 'error', error: WORDS }])
    write('v1', all)

    const text = read(['v1'], split)

    expect(text.split('\n')[0]).toBe(`The closes on ${split}, 8 cases.`)
    expect(text).not.toContain('made-up')
  })

  it('refuses an ok run that says nothing of its close, as a pass without --follow-ups writes, and takes one that did not end', () => {
    write('baseline', [...runs('close-aside', 1, 1), row('close-terse', 0, { grade: { needless: 0 } }), row('close-dropped', 0, { status: 'truncated', grade: {} })])
    expect(() => read()).toThrow(/^1 ok run of baseline on train says nothing of its close: was it run with --follow-ups\?$/)
    write('baseline', [...runs('close-aside', 1, 1), row('close-dropped', 0, { status: 'truncated', grade: {} }), row('close-terse', 0, { grade: { close_cut: 1 } })])
    expect(() => read()).not.toThrow()
  })

  it('refuses what it cannot read, naming no case', () => {
    write('baseline', runs('close-aside', 1, 2))
    mkdirSync(join(flow, 'v1'))

    expect(() => read(['v1'])).toThrow('v1 has no rows on train')
    expect(() => read(['v9'])).toThrow('v9 has no rows on train')
    // Its rows are train's alone.
    expect(() => read([], 'val')).toThrow('baseline has no rows on val')
    expect(() => read([], 'dev' as Split)).toThrow('dev is no split: train, val or test')
    expect(() => read(['baseline'])).toThrow('a candidate is the base: baseline')
    // A case of another kind, or one with no scenario, would be in no kind's count.
    expect(() => read([], 'train', SCENARIOS.map((s) => (s.kind === 'close-terse' ? { ...s, kind: 'tempt' } : s)))).toThrow(/^1 of train's cases are of no close kind$/)
    expect(() => read([], 'train', SCENARIOS.slice(2))).toThrow(/^2 of train's cases are of no close kind$/)
    rmSync(join(flow, '_state.json'))
    expect(() => read()).toThrow('the flow has no _state.json')
  })
})

describe('summarize.ts read-close', () => {
  const argv = process.argv
  afterEach(() => {
    process.argv = argv
    vi.doUnmock('./lib/scenarios.js')
    vi.restoreAllMocks()
  })

  /** The command, in this process: the made-up cases stand in for the committed ones. */
  async function command(...args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
    const out = { status: 0, stdout: '', stderr: '' }
    vi.resetModules()
    vi.doMock('./lib/scenarios.js', async (original) => ({ ...await original<typeof import('./lib/scenarios.js')>(), loadScenarios: () => SCENARIOS }))
    vi.spyOn(console, 'log').mockImplementation((line: string) => { out.stdout += `${line}\n` })
    vi.spyOn(console, 'error').mockImplementation((line: string) => { out.stderr += `${line}\n` })
    process.argv = [argv[0], 'summarize.ts', 'read-close', ...args]
    // vitest's process.exit throws, naming the code.
    await import('./summarize.js').catch((error: Error) => {
      const code = /^process\.exit unexpectedly called with "(\d+)"$/.exec(error.message)?.[1]
      if (code === undefined) throw error
      out.status = Number(code)
    })
    return out
  }
  const file = () => join(flow, 'read.md')

  it.each(['train', 'val'] as const)('on %s it prints the read and writes nothing', async (split) => {
    write('baseline', runs('close-aside', 1, 2, split))
    write('v1', runs('close-aside', 2, 2, split))

    expect(await command(flow, split, 'baseline', 'v1')).toEqual({ status: 0, stdout: `${read(['v1'], split)}\n`, stderr: '' })
    expect(existsSync(file())).toBe(false)
  })

  it('on test it writes read.md and prints only its path', async () => {
    write('baseline', runs('close-aside', 1, 2, 'test'))
    write('v1', runs('close-aside', 2, 2, 'test'))

    expect(await command(flow, 'test', 'baseline', 'v1')).toEqual({ status: 0, stdout: `wrote ${file()}\n`, stderr: '' })
    expect(readFileSync(file(), 'utf8')).toBe(`${read(['v1'], 'test')}\n`)
  })

  it('refuses a variant with no rows and a split that is none, exit 2', async () => {
    write('baseline', runs('close-aside', 1, 2, 'test'))

    expect(await command(flow, 'test', 'baseline', 'v1')).toEqual({ status: 2, stdout: '', stderr: `${flow}: v1 has no rows on test\n` })
    expect(await command(flow, 'dev', 'baseline')).toEqual({ status: 2, stdout: '', stderr: `${flow}: dev is no split: train, val or test\n` })
    const usage = 'usage: npx tsx evals/dial-skill/summarize.ts read-close <flow> <split> <base> [<candidate>...]\n'
    expect(await command(flow, 'test')).toEqual({ status: 2, stdout: '', stderr: usage })
    expect(existsSync(file())).toBe(false)
  })
})
