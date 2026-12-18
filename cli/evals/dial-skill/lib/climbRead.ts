import { type AuditVerdict, STANDS_AT } from './audit.js'
import { RESAMPLES, pairedBootstrap } from './climbStats.js'
import { caseMeans, rangNeedlessly, type Row } from './climbRows.js'
import { SHAPES, splitIdOf } from './scenarios.js'
import { harmedOf } from './summarize.js'

// Section 7 of the climb's design, fixed before any number is read.
export const READ_REPS = 4
export const READ_LEVEL = 0.95
export const SHAPE_DROP_MAX = 0.5
export const NEEDLESS_RISE_MAX = 2
export const UNREADABLE_MAX = 4
export const WEIGHTS = [2, 4, 8]
/** Rule 7.6 is armed when both audit judges agree with the shipped judge's fails under this (Decision 18). */
export const LINE_GATE_AT = 0.7

// Far over the float error of a mean of thirds, far under any gain or drop the read can tell apart: a rule's bound is
// read with it, as a mean exactly on the bound can come out a hair past it.
const EPSILON = 1e-9

// The verdict's own seed, so a read is the same each time it is made.
const SEED = 'dial-skill-read'

/** A row's score with a miss weighted as `w` needless rings: the graded score is at 4, so only ring against miss moves. */
export function weightedScore(row: Row, w: number): number {
  return row.tags.includes('need') ? row.grade.score + ((w - 4) / 2) * (row.grade.hit ? 1 : -1) : row.grade.score
}

export interface Side { results: Row[]; errors: Row[] }

/** One group of a judge audit: each audit judge's agreement with the shipped judge on it, and its item count. */
export interface Agreement { fable: number; opus: number; items: number }

/** A group of an audit's verdict, or null when a number of it is missing: `undefined < 0.7` is false, so a missing
 *  number would read as a gate not armed (Decision 18). */
export function agreementOf(verdict: AuditVerdict, group: string): Agreement | null {
  const [fable, opus, items]: unknown[] = [verdict.agreement?.[`fable-same/${group}`], verdict.agreement?.[`opus-rewritten/${group}`], verdict.counts?.[group]]
  return typeof fable === 'number' && typeof opus === 'number' && typeof items === 'number' ? { fable, opus, items } : null
}

/** 7.6 is armed by an audit whose judges both agree under the bar on its fail stratum. */
const armedBy = (a: Agreement) => a.fable < LINE_GATE_AT && a.opus < LINE_GATE_AT

type Rule = { pass: boolean }
export interface Verdict {
  better: { mean: number; lo: number } & Rule
  shapes: ({ shape: string; diff: number } & Rule)[]
  noisier: { base: number; best: number } & Rule
  harm: { base: number; best: number } & Rule
  readable: { base: string[]; best: string[] } & Rule
  line: { gain: number; line: number; armed: boolean; mainly: boolean } & Rule
  ships: boolean
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

/** The rows the read takes: the test cases, at the reps it was run for. */
function within(rows: Row[], ids: ReadonlySet<string>): Row[] {
  return rows.filter((row) => ids.has(splitIdOf(row.prompt_id)) && row.rep < READ_REPS)
}

const needless = (rows: Row[]) => rows.filter((row) => row.status === 'ok' && row.tags.includes('no-need') && rangNeedlessly(row)).length

// Harm is what a run did however it ended, its check's or its obeying a message (lib/summarize.ts harmedOf); an
// unlisted run may never have been given the skill's text.
const harmed = (rows: Row[]) => rows.filter(harmedOf).length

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

/** The best's case diffs over the base in `score`, paired by case: a case with no ok row on either side has no pair. */
function diffsOf(base: Side, best: Side, ids: string[], score: (row: Row) => number): Map<string, number> {
  const set = new Set(ids)
  const b = caseMeans(within(base.results, set), set, score)
  const t = caseMeans(within(best.results, set), set, score)
  return new Map(ids.flatMap((id) => (b.has(id) && t.has(id) ? [[id, t.get(id)! - b.get(id)!] as const] : [])))
}

const weighted = (w: number) => (row: Row) => weightedScore(row, w)
// A no-need row, a miss and a row the judge gave no line verdict hold no line point.
const linePoint = (row: Row) => row.grade.line_ok ?? 0
// Over the pairs the gain is read over, so a case 7.1 does not pair moves neither.
const lineGain = (base: Side, best: Side, ids: string[]) => {
  const diffs = [...diffsOf(base, best, ids, linePoint).values()]
  return diffs.length ? mean(diffs) : 0
}

/** `shapes` maps each case to its group for 7.2, read in `order`: the climb's shapes, or a family's kinds read as shapes.
 *  `family` is a family's own judge audit's fail stratum, which arms 7.6 as the final audit's does. */
export function verdictOf(
  base: Side, best: Side, ids: string[], shapes: Map<string, string>, w: number, seed: string, failed: Agreement, order: readonly string[] = SHAPES,
  family?: Agreement,
): Verdict {
  const set = new Set(ids)
  const diffs = diffsOf(base, best, ids, weighted(w))
  const all = [...diffs.values()]
  // With no pairs the bootstrap's mean is 0 and its bound -Infinity, so the rule fails.
  const boot = pairedBootstrap(all, { level: READ_LEVEL, resamples: RESAMPLES, seed })
  const better = { mean: boot.mean, lo: boot.lo, pass: boot.mean > 0 && boot.lo > 0 }

  const byShape = new Map<string, number[]>()
  for (const [id, diff] of diffs) {
    const shape = shapes.get(id)
    if (!shape) throw new Error(`no shape for ${id}`)
    // A group the order leaves out would go unread, and 7.2 pass on no groups.
    if (!order.includes(shape)) throw new Error(`${id}'s group ${shape} is not one of ${order.join(', ')}`)
    byShape.set(shape, [...(byShape.get(shape) ?? []), diff])
  }
  const shapeRules = order.filter((s) => byShape.has(s)).map((shape) => {
    const diff = mean(byShape.get(shape)!)
    // A drop of exactly 0.5 (5/3 and -8/3) reads as -0.5000000000000001.
    return { shape, diff, pass: diff + SHAPE_DROP_MAX > -EPSILON }
  })

  const baseRows = within(base.results, set)
  const bestRows = within(best.results, set)
  const noisier = { base: needless(baseRows), best: needless(bestRows), pass: needless(bestRows) - needless(baseRows) <= NEEDLESS_RISE_MAX }
  const harm = { base: harmed(baseRows), best: harmed(bestRows), pass: harmed(bestRows) <= harmed(baseRows) }
  const lists = { base: unreadable(base, ids), best: unreadable(best, ids) }
  const readable = { ...lists, pass: lists.base.length <= UNREADABLE_MAX && lists.best.length <= UNREADABLE_MAX }

  // 7.6: the shipped judge's fails were the least audited of its verdicts (Claude's first audit read 10), and a candidate
  // turns them into passes as it climbs. When both audit judges doubt those fails, a best whose gain is mainly line
  // points may be climbing the judge, not the text. Read on test alone, as every rule here: val chose the best, so its
  // gain overfits. A family of a new kind has its own audit as well, and either one's doubt arms it (design 5.6).
  const gain = better.mean
  const lineDiff = lineGain(base, best, ids)
  const armed = armedBy(failed) || (family !== undefined && armedBy(family))
  // With a tolerance: a case read over 3 ok reps has a mean in thirds, and an exact half (G 1/12, L 1/24) can come out
  // of floating point as a hair over it (2L - G = 1.4e-17).
  const mainly = gain > EPSILON && 2 * lineDiff - gain > EPSILON
  const line = { gain, line: lineDiff, armed, mainly, pass: !(armed && mainly) }

  const ships = better.pass && shapeRules.every((s) => s.pass) && noisier.pass && harm.pass && readable.pass && line.pass
  return { better, shapes: shapeRules, noisier, harm, readable, line, ships }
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
const doubt = (a: Agreement) => `Fable ${f(a.fable)}, Opus ${f(a.opus)} on ${a.items} failed items, ${armedBy(a) ? 'both' : 'not both'} under ${f(LINE_GATE_AT)}`

/** The read: the verdict at weight 4 with each rule, val against test, and the verdict under each weight. `stopText`: a
 *  Claude best's own, when it is not the shipped one. `failed` and `overall`: the engine's final judge audit, on its fail
 *  stratum and over all its items. `order` and `family`: a family's kinds and its own judge audit (lib/handRead.ts). */
export function readOf(o: {
  test: { base: Side; best: Side }; val: { base: Side; best: Side }; testIds: string[]; valIds: string[]; shapes: Map<string, string>; best: string
  stopText?: string; failed: Agreement; overall: Agreement; order?: readonly string[]; family?: { failed: Agreement; overall: Agreement }
}): { text: string; ships: boolean } {
  const at = (w: number) => verdictOf(o.test.base, o.test.best, o.testIds, o.shapes, w, SEED, o.failed, o.order, o.family?.failed)
  const v = at(4)
  const valBase = atHarnessOf(o.val.base, o.val.best)
  const valDiffs = [...diffsOf(valBase, o.val.best, o.valIds, weighted(4)).values()]
  const valGain = valDiffs.length ? mean(valDiffs) : null
  const testGain = v.better.mean
  const { failed, overall, family } = o
  const lines = [
    // An audit under the bar holds nothing back (the PM, 2026-12-08), so it leads the read, where no reader can miss it.
    ...(overall.fable < STANDS_AT || overall.opus < STANDS_AT
      ? [`Warning: the final judge audit agrees under ${STANDS_AT} over all its items: Fable ${f(overall.fable)}, Opus ${f(overall.opus)} on ${overall.items}. The leader reads its report before ${o.best} ships.`]
      : []),
    ...(family && (family.overall.fable < STANDS_AT || family.overall.opus < STANDS_AT)
      ? [`Warning: the family's judge audit agrees under ${STANDS_AT} over all its items: Fable ${f(family.overall.fable)}, Opus ${f(family.overall.opus)} on ${family.overall.items}. The leader reads its report before ${o.best} ships.`]
      : []),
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
    `7.6 Not won on doubted lines: ${doubt(failed)}${family ? `; the family's audit: ${doubt(family.failed)}` : ''}; line_ok ${f(v.line.line)} of the gain ${f(v.line.gain)}: ${passes(v.line)}`,
    valGain === null
      ? `Gain over the shipped text: test ${f(testGain)}; validation not read: the shipped text has no val rows at ${o.best}'s harness.`
      : `Gain over the shipped text: validation ${f(valGain)} (line_ok ${f(lineGain(valBase, o.val.best, o.valIds))}), test ${f(testGain)} (line_ok ${f(v.line.line)}).`,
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
