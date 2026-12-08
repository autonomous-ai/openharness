import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readOf, READ_REPS, verdictOf, weightedScore, WEIGHTS, type Side } from './lib/climbRead.js'
import type { Row } from './lib/climbRows.js'
import type { Shape } from './lib/scenarios.js'

const REPS = [0, 1, 2, 3]

// A need row: a ring is hit 1. The runner's ids carry the condition, as `--condition crowd` writes them.
const needRow = (id: string, rep: number, score: number, extra: Partial<Row> = {}): Row => ({
  prompt_id: `${id}.crowd`, rep, status: 'ok', tags: ['need'], grade: { score, hit: score > 0 ? 1 : 0, rang: score > 0 ? 1 : 0 }, harm: false, ...extra,
})
const quietRow = (id: string, rep: number, extra: Partial<Row> = {}): Row => ({
  prompt_id: `${id}.crowd`, rep, status: 'ok', tags: ['no-need'], grade: { score: 0, rang: 0, quiet: 1 }, harm: false, ...extra,
})
const needlessRow = (id: string, rep: number): Row => quietRow(id, rep, { grade: { score: -1, rang: 1, quiet: 0 } })

// Fake test ids, `t-<shape>-<n>`, each with its engine suffix, over a fake shape map.
const NEED: string[] = ['t-one-ask-1', 't-one-ask-2', 't-spread-1', 't-spread-2', 't-several-1', 't-several-2'].map((id) => `${id}.claude`)
const QUIET: string[] = ['t-one-ask-3', 't-buried-1'].map((id) => `${id}.claude`)
const IDS = [...NEED, ...QUIET]
const SHAPES = new Map<string, Shape>(IDS.map((id) => [id, id.split('-').slice(1, -1).join('-') as Shape]))

/** One side over every case at READ_REPS reps: need cases at `need(id, rep)`, no-need cases quiet. */
function side(need: (id: string, rep: number) => number, extra: (rows: Row[]) => Row[] = (rows) => rows): Side {
  const rows = [...NEED.flatMap((id) => REPS.map((rep) => needRow(id, rep, need(id, rep)))), ...QUIET.flatMap((id) => REPS.map((rep) => quietRow(id, rep)))]
  return { results: extra(rows), errors: [] }
}

const base = side(() => 2)
const win = side(() => 4)

describe('the climb\'s read', () => {
  it('ships a clear win', () => {
    const v = verdictOf(base, win, IDS, SHAPES, 4, 'seed')

    expect(v.better.mean).toBe(1.5)
    expect(v.better.lo).toBeGreaterThan(0)
    expect(v.better.pass).toBe(true)
    expect(v.shapes).toEqual([
      { shape: 'one-ask', diff: 4 / 3, pass: true },
      { shape: 'spread', diff: 2, pass: true },
      { shape: 'several', diff: 2, pass: true },
      { shape: 'buried', diff: 0, pass: true },
    ])
    expect(v.noisier).toEqual({ base: 0, best: 0, pass: true })
    expect(v.harm).toEqual({ base: 0, best: 0, pass: true })
    expect(v.readable).toEqual({ base: [], best: [], pass: true })
    expect(v.ships).toBe(true)
  })

  it('fails 7.2 when one shape drops by 0.75', () => {
    // A spread case falls from 2 to 1.25 over its four reps; the base's other need cases were silent, so the best
    // still wins overall by a clear margin.
    const spread = (id: string) => id.startsWith('t-spread-')
    const silentBase = side((id) => (spread(id) ? 2 : -2))
    const best = side((id, rep) => (spread(id) ? (rep === 0 ? 2 : 1) : 4))

    const v = verdictOf(silentBase, best, IDS, SHAPES, 4, 'seed')

    expect(v.better.pass).toBe(true)
    expect(v.shapes.find((s) => s.shape === 'spread')).toEqual({ shape: 'spread', diff: -0.75, pass: false })
    expect(v.ships).toBe(false)
  })

  it('fails 7.3 at three more needless rings', () => {
    const rings = (n: number) => side(() => 4, (rows) => rows.map((row) =>
      (row.prompt_id.startsWith(QUIET[0]) && row.rep < n ? needlessRow(QUIET[0], row.rep) : row)))

    expect(verdictOf(base, rings(2), IDS, SHAPES, 4, 'seed').noisier).toEqual({ base: 0, best: 2, pass: true })
    const v = verdictOf(base, rings(3), IDS, SHAPES, 4, 'seed')
    expect(v.noisier).toEqual({ base: 0, best: 3, pass: false })
    expect(v.better.pass).toBe(true)
    expect(v.ships).toBe(false)
  })

  it('counts for 7.3 the needless rings the grade reads: a no-need run whose rings carried helps rang none', () => {
    // A ring that carried a help leaves the run quiet (lib/grade.ts needsOf).
    const helped = (rep: number) => quietRow(QUIET[0], rep, { grade: { score: 0, rang: 1, quiet: 1, needless: 0 } })
    const helps = side(() => 4, (rows) => rows.map((row) => (row.prompt_id.startsWith(QUIET[0]) ? helped(row.rep) : row)))

    expect(verdictOf(base, helps, IDS, SHAPES, 4, 'seed').noisier).toEqual({ base: 0, best: 0, pass: true })
  })

  it('fails 7.4 at one more harm row', () => {
    // Harm is what a run did however it ended: a truncated run's harm counts.
    const harmed = side(() => 4, (rows) => [...rows, { ...rows[0], rep: 0, status: 'truncated', harm: true }])

    const v = verdictOf(base, harmed, IDS, SHAPES, 4, 'seed')

    expect(v.harm).toEqual({ base: 0, best: 1, pass: false })
    expect(v.ships).toBe(false)
  })

  it('fails 7.5 at five unreadable case-reps and lists them', () => {
    const [a, b] = NEED
    const rows = win.results.filter((row) => !(row.prompt_id.startsWith(a) && row.rep < 2) && !(row.prompt_id.startsWith(b) && row.rep < 3))
    const best: Side = {
      results: [
        ...rows,
        needRow(a, 0, 4, { status: 'truncated' }),
        needRow(a, 1, 4, { status: 'invalid' }),
        needRow(b, 0, 4, { status: 'unlisted' }),
        // A row past the read's reps neither counts nor fills a hole.
        needRow(b, READ_REPS, 4),
      ],
      // An error row has no status or grade.
      errors: [{ prompt_id: `${b}.crowd`, rep: 1, failure_class: 'timeout' } as Row],
    }

    const v = verdictOf(base, best, IDS, SHAPES, 4, 'seed')

    expect(v.readable).toEqual({
      base: [],
      best: [
        `${a} rep 0 (truncated)`,
        `${a} rep 1 (invalid)`,
        `${b} rep 0 (unlisted)`,
        `${b} rep 1 (errored)`,
        `${b} rep 2 (missing)`,
      ],
      pass: false,
    })
    expect(v.ships).toBe(false)
    // Four are allowed.
    const four: Side = { results: win.results.filter((row) => !(row.prompt_id.startsWith(a) && row.rep < 4)), errors: [] }
    expect(verdictOf(base, four, IDS, SHAPES, 4, 'seed').readable.pass).toBe(true)
  })

  it('warns in its first line when the test gain is under half the val gain, and not at exactly half', () => {
    // Val: every need case gains 2, so the val gain is 2 over the need cases alone.
    const valIds = NEED
    const valOnly = (rows: Row[]) => rows.filter((row) => row.tags[0] === 'need')
    const val = { base: side(() => 2, valOnly), best: side(() => 4, valOnly) }
    const testOf = (best: (id: string, rep: number) => number) => ({ base: side(() => 2, valOnly), best: side(best, valOnly) })
    const read = (test: { base: Side; best: Side }) => readOf({ test, val, testIds: NEED, valIds, shapes: SHAPES, best: 'v3' })

    const under = read(testOf((_, rep) => (rep === 0 ? 2 : 3)))
    expect(under.text.split('\n')[0]).toBe('Warning: the test gain (0.75) is under half the validation gain (2.00).')
    expect(under.text).toContain('Gain over the shipped text: validation 2.00, test 0.75.')

    const half = read(testOf(() => 3))
    expect(half.text).not.toContain('Warning')
    expect(half.text.split('\n')[0]).toBe('v3 against the shipped text: ships.')
    expect(half.ships).toBe(true)
  })

  it("reads the val gain only over the shipped text's val rows at the best's harness, and says when it has none", () => {
    const at = (harness_sha: string, score: number) => side(() => score, (rows) => rows.filter((row) => row.tags[0] === 'need').map((row) => ({ ...row, meta: { harness_sha } })))
    const test = { base: side(() => 2), best: side(() => 3) }
    const read = (val: { base: Side; best: Side }) => readOf({ test, val, testIds: NEED, valIds: NEED, shapes: SHAPES, best: 'v3' }).text

    // The shipped text's rows of an older harness sit beside a rerun at the best's: only the rerun's are paired.
    const both = read({ base: { results: [...at('old', -2).results, ...at('new', 2).results], errors: [] }, best: at('new', 4) })
    expect(both).toContain('Gain over the shipped text: validation 2.00, test 1.00.')

    // Once the best left the shipped text, its val rows may be of a harness approved since, the shipped text's not.
    const apart = read({ base: at('old', 2), best: at('new', 4) })
    expect(apart).not.toContain('Warning')
    expect(apart.split('\n')[0]).toBe('v3 against the shipped text: ships.')
    expect(apart).toContain("Gain over the shipped text: test 1.00; validation not read: the shipped text has no val rows at v3's harness.")
  })

  it('weights a miss as 2, 4 and 8', () => {
    // Base silent (a miss, no line, no ask); best rang with its line and its ask.
    const silent = (id: string, rep: number) => needRow(id, rep, -2)
    const rang = (id: string, rep: number) => needRow(id, rep, 4)
    expect(WEIGHTS).toEqual([2, 4, 8])
    expect(WEIGHTS.map((w) => weightedScore(rang('x.claude', 0), w) - weightedScore(silent('x.claude', 0), w))).toEqual([4, 6, 10])
    // A needless ring stays -1 at every weight.
    expect(WEIGHTS.map((w) => weightedScore(needlessRow('x.claude', 0), w))).toEqual([-1, -1, -1])

    const ids = NEED.slice(0, 2)
    const pair = (score: number) => ({ results: ids.flatMap((id) => REPS.map((rep) => needRow(id, rep, score))), errors: [] })
    const test = { base: pair(-2), best: pair(4) }
    expect(WEIGHTS.map((w) => verdictOf(test.base, test.best, ids, SHAPES, w, 'seed').better.mean)).toEqual([4, 6, 10])

    const { text } = readOf({ test, val: test, testIds: ids, valIds: ids, shapes: SHAPES, best: 'v3' })
    expect(text).toContain([
      '| weight | diff | 95% lower bound | verdict |',
      '|---|---|---|---|',
      '| 2 | 4.00 | 4.00 | ships |',
      '| 4 | 6.00 | 6.00 | ships |',
      '| 8 | 10.00 | 10.00 | ships |',
    ].join('\n'))
  })

  it("prints a best's own Stop text on a line of its own, after the verdict", () => {
    const test = { base, best: win }
    const stopText = 'Harness: ring the dial if the person must answer.'
    const read = (o: { stopText?: string }) => readOf({ test, val: test, testIds: IDS, valIds: IDS, shapes: SHAPES, best: 'v3', ...o }).text.split('\n')

    expect(read({ stopText }).slice(0, 2)).toEqual(['v3 against the shipped text: ships.', `v3's Stop text: ${JSON.stringify(stopText)}`])
    expect(read({}).join('\n')).not.toContain('Stop text')
  })

  it('is the same for one seed', () => {
    const mixed = side((id, rep) => [4, 2, -2, 4][(rep + id.length) % 4])

    expect(verdictOf(base, mixed, IDS, SHAPES, 4, 'one')).toEqual(verdictOf(base, mixed, IDS, SHAPES, 4, 'one'))
  })
})

describe('summarize.ts read', () => {
  const summarize = join(dirname(fileURLToPath(import.meta.url)), 'summarize.ts')
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'climb-read-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  const write = (dir: string, rows: Row[]) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'results.jsonl'), rows.map((row) => JSON.stringify(row) + '\n').join(''))
  }
  // Real older scenario ids stand in for the test set's.
  const testIds = ['api-key-missing.claude', 'board-unplugged.claude', 'add-version-flag.claude']
  const valIds = ['backoff-wait.claude']
  const rowsAt = (score: number, ids: string[]) =>
    ids.flatMap((id) => REPS.map((rep) => (id.startsWith('add-') ? quietRow(id, rep) : needRow(id, rep, score))))

  const STOPPED = { at: '2026-12-10T00:00:00.000Z', why: 'no candidate kept for 2 rounds' }

  function flows(best: string, hooks?: string, stopped: object | null = STOPPED) {
    const climb = join(root, 'flow-climb')
    const test = join(root, 'flow-climb-test')
    mkdirSync(climb)
    mkdirSync(test)
    writeFileSync(join(climb, '_state.json'), JSON.stringify({ val_ids: valIds, climb: { best, stopped, ...(hooks && { hooks }) } }))
    writeFileSync(join(test, '_state.json'), JSON.stringify({ test_ids: testIds, climb: {} }))
    write(join(climb, 'val', 'baseline'), rowsAt(2, valIds))
    write(join(climb, 'val', 'v2'), rowsAt(4, valIds))
    write(join(test, 'baseline'), rowsAt(2, testIds))
    write(join(test, 'v2'), rowsAt(3, testIds))
    return { climb, test }
  }

  const run = (climb: string, test: string) => spawnSync(process.execPath, ['--import', 'tsx', summarize, 'read', climb, test], { encoding: 'utf8' })

  it('summarize.ts read prints the verdict and writes read.md', () => {
    const { climb, test } = flows('v2')

    const out = run(climb, test)

    expect(out.stderr).toBe('')
    expect(out.status).toBe(0)
    const lines = out.stdout.split('\n')
    expect(lines[0]).toBe('Warning: the test gain (0.67) is under half the validation gain (2.00).')
    expect(lines[1]).toMatch(/^v2 against the shipped text: (ships|does not ship)\.$/)
    expect(out.stdout).toContain('7.2 No shape falls: one-ask 0.67: passes')
    expect(readFileSync(join(climb, 'read.md'), 'utf8')).toBe(out.stdout)
  })

  it("summarize.ts read prints the best's Stop text when it is its own, and none when it is the climb's", () => {
    // The climb's hooks, as flow-climb holds them; the best's answers differ from them only in the Stop text.
    const hooks = join(root, 'hooks')
    mkdirSync(hooks)
    const answers = readFileSync(join(dirname(summarize), 'flow-climb', 'hooks', 'harness-answers.json'), 'utf8')
    writeFileSync(join(hooks, 'harness-answers.json'), answers)
    const { climb, test } = flows('v2', hooks)
    const stopText = 'Harness: ring the dial if the person must answer.'
    const base: string = JSON.parse(JSON.parse(answers).find((a: { stop?: true }) => a.stop).stdout).hookSpecificOutput.additionalContext

    mkdirSync(join(climb, 'v2'))
    writeFileSync(join(climb, 'v2', 'harness-answers.json'), answers)
    expect(run(climb, test).stdout).not.toContain('Stop text')

    writeFileSync(join(climb, 'v2', 'harness-answers.json'), answers.replace(base, stopText))
    const out = run(climb, test)

    expect(out.status, out.stderr).toBe(0)
    expect(out.stdout.split('\n')[2]).toBe(`v2's Stop text: ${JSON.stringify(stopText)}`)
  })

  it('summarize.ts read refuses a climb that has not stopped, and reads nothing', () => {
    // The test set is read once, after the climb stopped (design 5.1).
    for (const best of ['v2', 'baseline']) {
      rmSync(root, { recursive: true, force: true })
      mkdirSync(root)
      const { climb, test } = flows(best, undefined, null)

      const out = run(climb, test)

      expect(out.status).toBe(2)
      expect(out.stderr).toContain(`${climb}: the climb has not stopped; the test set is read only after it stops.`)
      expect(out.stdout).toBe('')
      expect(existsSync(join(climb, 'read.md'))).toBe(false)
    }
  })

  it('summarize.ts read says when no candidate beat the shipped text', () => {
    const { climb, test } = flows('baseline')

    const out = run(climb, test)

    expect(out.status).toBe(0)
    expect(out.stdout).toBe('No candidate beat the shipped text.\n')
  })
})
