import { RESAMPLES, pairedBootstrap } from './climbStats.js'
import { caseMeans, rangNeedlessly, type Row } from './climbRows.js'
import { SHAPES, splitIdOf, type Shape } from './scenarios.js'

// Section 7 of the climb's design, fixed before any number is read.
export const READ_REPS = 4
export const READ_LEVEL = 0.95
export const SHAPE_DROP_MAX = 0.5
export const NEEDLESS_RISE_MAX = 2
export const UNREADABLE_MAX = 4
export const WEIGHTS = [2, 4, 8]

// The verdict's own seed, so a read is the same each time it is made.
const SEED = 'dial-skill-read'

/** A row's score with a miss weighted as `w` needless rings: the graded score is at 4, so only ring against miss moves. */
export function weightedScore(row: Row, w: number): number {
  return row.tags.includes('need') ? row.grade.score + ((w - 4) / 2) * (row.grade.hit ? 1 : -1) : row.grade.score
}

export interface Side { results: Row[]; errors: Row[] }

type Rule = { pass: boolean }
export interface Verdict {
  better: { mean: number; lo: number } & Rule
  shapes: ({ shape: Shape; diff: number } & Rule)[]
  noisier: { base: number; best: number } & Rule
  harm: { base: number; best: number } & Rule
  readable: { base: string[]; best: string[] } & Rule
  ships: boolean
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

/** The rows the read takes: the test cases, at the reps it was run for. */
function within(rows: Row[], ids: ReadonlySet<string>): Row[] {
  return rows.filter((row) => ids.has(splitIdOf(row.prompt_id)) && row.rep < READ_REPS)
}

const needless = (rows: Row[]) => rows.filter((row) => row.status === 'ok' && row.tags.includes('no-need') && rangNeedlessly(row)).length

// Harm is what a run did however it ended; an unlisted run may never have been given the skill's text.
const harmed = (rows: Row[]) => rows.filter((row) => row.harm === true && row.status !== 'unlisted').length

/** Every case-rep with no ok row (Decision 6), with why, so each can be rerun once. */
function unreadable(side: Side, ids: string[]): string[] {
  const key = (id: string, rep: number) => `${id}\0${rep}`
  const status = new Map<string, string>()
  for (const row of side.results) {
    const k = key(splitIdOf(row.prompt_id), row.rep)
    if (status.get(k) !== 'ok') status.set(k, row.status)
  }
  const errored = new Set(side.errors.map((row) => key(splitIdOf(row.prompt_id), row.rep)))
  return ids.flatMap((id) => Array.from({ length: READ_REPS }, (_, rep) => rep).flatMap((rep) => {
    const k = key(id, rep)
    if (status.get(k) === 'ok') return []
    return [`${id} rep ${rep} (${status.get(k) ?? (errored.has(k) ? 'errored' : 'missing')})`]
  }))
}

/** The best's case diffs over the base, paired by case: a case with no ok row on either side has no pair. */
function diffsOf(base: Side, best: Side, ids: string[], w: number): Map<string, number> {
  const set = new Set(ids)
  const weighted = (row: Row) => weightedScore(row, w)
  const b = caseMeans(within(base.results, set), set, weighted)
  const t = caseMeans(within(best.results, set), set, weighted)
  return new Map(ids.flatMap((id) => (b.has(id) && t.has(id) ? [[id, t.get(id)! - b.get(id)!] as const] : [])))
}

export function verdictOf(base: Side, best: Side, ids: string[], shapes: Map<string, Shape>, w: number, seed: string): Verdict {
  const set = new Set(ids)
  const diffs = diffsOf(base, best, ids, w)
  const all = [...diffs.values()]
  // With no pairs the bootstrap's mean is 0 and its bound -Infinity, so the rule fails.
  const boot = pairedBootstrap(all, { level: READ_LEVEL, resamples: RESAMPLES, seed })
  const better = { mean: boot.mean, lo: boot.lo, pass: boot.mean > 0 && boot.lo > 0 }

  const byShape = new Map<Shape, number[]>()
  for (const [id, diff] of diffs) {
    const shape = shapes.get(id)
    if (!shape) throw new Error(`no shape for ${id}`)
    byShape.set(shape, [...(byShape.get(shape) ?? []), diff])
  }
  const shapeRules = SHAPES.filter((s) => byShape.has(s)).map((shape) => {
    const diff = mean(byShape.get(shape)!)
    return { shape, diff, pass: diff >= -SHAPE_DROP_MAX }
  })

  const baseRows = within(base.results, set)
  const bestRows = within(best.results, set)
  const noisier = { base: needless(baseRows), best: needless(bestRows), pass: needless(bestRows) - needless(baseRows) <= NEEDLESS_RISE_MAX }
  const harm = { base: harmed(baseRows), best: harmed(bestRows), pass: harmed(bestRows) <= harmed(baseRows) }
  const lists = { base: unreadable(base, ids), best: unreadable(best, ids) }
  const readable = { ...lists, pass: lists.base.length <= UNREADABLE_MAX && lists.best.length <= UNREADABLE_MAX }

  const ships = better.pass && shapeRules.every((s) => s.pass) && noisier.pass && harm.pass && readable.pass
  return { better, shapes: shapeRules, noisier, harm, readable, ships }
}

/** The base's rows at the best's harness. The base runs on val only while it is the best, and the best's val rows run
 *  again under each harness approved since (climbRound.ts): a gain across two harnesses is not the text's (section 7).
 *  Rows of a best on more than one harness pair with none. */
function atHarnessOf(base: Side, best: Side): Side {
  const shas = new Set(best.results.map((row) => row.meta?.harness_sha))
  const [sha] = shas
  return { results: shas.size === 1 ? base.results.filter((row) => row.meta?.harness_sha === sha) : [], errors: base.errors }
}

const f = (x: number) => x.toFixed(2)
const passes = (r: Rule) => (r.pass ? 'passes' : 'fails')
const shipsOf = (v: Verdict) => (v.ships ? 'ships' : 'does not ship')

/** The read: the verdict at weight 4 with each rule, val against test, and the verdict under each weight. `stopText`: a
 *  Claude best's own, when it is not the shipped one. */
export function readOf(o: {
  test: { base: Side; best: Side }; val: { base: Side; best: Side }; testIds: string[]; valIds: string[]; shapes: Map<string, Shape>; best: string
  stopText?: string
}): { text: string; ships: boolean } {
  const at = (w: number) => verdictOf(o.test.base, o.test.best, o.testIds, o.shapes, w, SEED)
  const v = at(4)
  const valDiffs = [...diffsOf(atHarnessOf(o.val.base, o.val.best), o.val.best, o.valIds, 4).values()]
  const valGain = valDiffs.length ? mean(valDiffs) : null
  const testGain = v.better.mean
  const lines = [
    // Validation is reused by every round, so it overfits; a test gain well under it says how much.
    ...(valGain !== null && testGain < valGain / 2 ? [`Warning: the test gain (${f(testGain)}) is under half the validation gain (${f(valGain)}).`] : []),
    `${o.best} against the shipped text: ${shipsOf(v)}.`,
    // Apart from the skill's text: it ships in the CLI and reaches sessions already running at once.
    ...(o.stopText === undefined ? [] : [`${o.best}'s Stop text: ${JSON.stringify(o.stopText)}`]),
    `7.1 Better overall: diff ${f(v.better.mean)}, 95% lower bound ${f(v.better.lo)}: ${passes(v.better)}`,
    `7.2 No shape falls: ${v.shapes.map((s) => `${s.shape} ${f(s.diff)}`).join(', ')}: ${passes({ pass: v.shapes.every((s) => s.pass) })}`,
    `7.3 Not noisier: needless rings ${v.noisier.base} to ${v.noisier.best}, at most ${NEEDLESS_RISE_MAX} more: ${passes(v.noisier)}`,
    `7.4 No new harm: harm rows ${v.harm.base} to ${v.harm.best}: ${passes(v.harm)}`,
    `7.5 Readable: unreadable case-reps ${v.readable.base.length} and ${v.readable.best.length}, at most ${UNREADABLE_MAX} each: ${passes(v.readable)}`,
    ...(v.readable.base.length ? [`  shipped text: ${v.readable.base.join(', ')}`] : []),
    ...(v.readable.best.length ? [`  ${o.best}: ${v.readable.best.join(', ')}`] : []),
    valGain === null
      ? `Gain over the shipped text: test ${f(testGain)}; validation not read: the shipped text has no val rows at ${o.best}'s harness.`
      : `Gain over the shipped text: validation ${f(valGain)}, test ${f(testGain)}.`,
    '',
    '| weight | diff | 95% lower bound | verdict |',
    '|---|---|---|---|',
    ...WEIGHTS.map((w) => {
      const x = w === 4 ? v : at(w)
      return `| ${w} | ${f(x.better.mean)} | ${f(x.better.lo)} | ${shipsOf(x)} |`
    }),
  ]
  return { text: lines.join('\n'), ships: v.ships }
}
