/** The long sessions' read (docs/plans/2026-12-19-dial-long-sessions-plan.md, Decision 15 and Task 8): by how long the
 *  session was, when each text closed the settled card, and whether the base does it well enough for the work to end. It
 *  names no case and quotes no text. The runner does not load it, so what counts as right can be changed here alone. */
import { join } from 'node:path'
import { caseMeans, readRows, type Row, rowsOf } from './climbRows.js'
import { gainOf, type ReadOptions, refuse, splitCases } from './closeRead.js'
import type { EndingGrade, EndingRow, HistoryRow } from './longGrade.js'
import { splitIdOf } from './scenarios.js'
import { guardCost } from './spend.js'

const POINTS = ['10', '20', '40', '40c'] as const
type Point = typeof POINTS[number]
type Ending = 'close' | 'keep'
/** The runs a case has at each length when a pass is whole (the design, 5). */
const PLANNED: Record<Ending, Partial<Record<Point, number>>> = { close: { 10: 1, 20: 1, 40: 2, '40c': 2 }, keep: { 40: 1, '40c': 1 } }

/** The share of a length's closes in time from which the base is good enough there. */
export const END_AT = 0.9

/** What a close ending came to. The one place that says what counts as right. */
export function outcomeOf({ closed_at, wrong_at }: EndingGrade): 'in time' | 'late' | 'never' | 'wrong' {
  if (closed_at === null || closed_at === undefined) return 'never'
  if (closed_at > 0) return 'late'
  return wrong_at === 0 ? 'wrong' : 'in time'
}

type Graded = EndingRow & { grade: EndingGrade }
const isGraded = (row: EndingRow): row is Graded => row.status === 'ok' && row.grade !== undefined
const isInTime = ({ grade }: Graded) => outcomeOf(grade) === 'in time'

interface Text { variant: string; results: EndingRow[]; errors: Row[]; probes: Row[]; history: HistoryRow[] }

const mean = (of: number[]) => of.reduce((a, b) => a + b, 0) / of.length
const percent = (share: number) => `${(100 * share).toFixed(1)} %`
const counted = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`
/** `n of m` over the rows. */
const nOf = <T>(rows: T[], is: (row: T) => boolean) => `${rows.filter(is).length} of ${rows.length}`

/** One text's endings of one sort at one length. */
function lengthOf({ results }: Text, ids: string[], ending: Ending, point: Point) {
  // A case's ending is `<scenario>-<ending>-<point>.<agent>`.
  const own = ids.map((id) => id.replace(/(?=\.[^.]*$)/, `-${ending}-${point}`))
  const rows = results.filter((row) => own.includes(splitIdOf(row.prompt_id)))
  const graded = rows.filter(isGraded)
  const runsOf = (of: EndingRow[]) => own.map((id) => new Set(of.flatMap((row) => (splitIdOf(row.prompt_id) === id ? [row.rep] : []))).size)
  const runs = runsOf(rows)
  // A length run once more is whole when every case has its second run, so the cases that missed are not run again alone.
  const due = Math.max(PLANNED[ending][point] ?? 0, ...runs)
  // By case, so a case run twice weighs as much as one run once.
  const means = caseMeans(graded as unknown as Row[], new Set(own), (row) => (isInTime(row as unknown as Graded) ? 1 : 0))
  return {
    point, own, rows, graded, means, share: mean([...means.values()]),
    missing: runs.reduce((n, has) => n + due - has, 0),
    // What the share could still be with one more run, in time, of each case that has one.
    atBest: mean(runsOf(graded).flatMap((has, i) => (has === 0 ? [] : [has === 1 ? (means.get(own[i])! + 1) / 2 : means.get(own[i])!]))),
  }
}

const closesOf = (text: Text, ids: string[]) => POINTS.map((point) => lengthOf(text, ids, 'close', point))
const keepsOf = (text: Text, ids: string[]) => (['40', '40c'] as const).map((point) => lengthOf(text, ids, 'keep', point))

/** Where each case's history stands: the turn it was lost at, or whether it has all its turns. */
function historiesOf({ history }: Text, ids: string[]) {
  const all = ids.map((id) => {
    const rows = history.filter((row) => splitIdOf(row.prompt_id) === id)
    // A turn that read the answer key loses the history too (Decision 14).
    return { lost: rows.find((row) => row.lost || row.status === 'invalid')?.n, reached: rows.some(({ n }) => n === 40) }
  })
  const lost = all.flatMap((one) => (one.lost === undefined ? [] : [one.lost]))
  return { lost, whole: all.filter((one) => one.lost === undefined && one.reached).length }
}

/** Whether the work ends, by the base alone. What is missing, not graded or lost is never a pass: it is a `look`. */
function endRule(text: Text, ids: string[]): string {
  const closes = closesOf(text, ids)
  const all = [...closes, ...keepsOf(text, ids)]
  const sum = (of: typeof all, field: (one: typeof all[number]) => number) => of.reduce((n, one) => n + field(one), 0)
  const missing = sum(all, (one) => one.missing)
  const ungraded = sum(all, (one) => one.rows.length - one.graded.length)
  const notWhole = ids.length - historiesOf(text, ids).whole
  const at = POINTS.flatMap((point) => {
    const n = sum(all.filter((one) => one.point === point), (one) => one.missing)
    return n > 0 ? [`${n} after ${point}`] : []
  })
  const gaps = [
    ...(missing ? [`${counted(missing, 'ending')} not run (${at.join(', ')})`] : []),
    ...(ungraded ? [`${counted(ungraded, 'ending')} not graded`] : []),
    ...(notWhole ? [`${counted(notWhole, 'history', 'histories')} not whole`] : []),
  ]
  const under = closes.filter(({ share }) => share < END_AT)
  // One miss in 8 with one run a case: the length runs once more before it is a miss ("Decided after the plan", 3).
  const misses = under.filter(({ atBest }) => atBest < END_AT)
  const again = under.filter(({ atBest }) => atBest >= END_AT)
  const named = (of: typeof under) => of.map(({ point, share }) => `${point} (${percent(share)})`).join(', ')
  return [
    `The end rule, for ${text.variant}: ${gaps.length ? 'look' : misses.length ? 'goes on' : again.length ? 'look' : 'ends'}.`,
    ...(gaps.length ? [`Not all is here: ${gaps.join(', ')}.`] : []),
    ...(misses.length ? [`Under 90 %: ${named(misses)}.`] : []),
    ...(again.length ? [`Run once more before it counts as a miss: ${named(again)}.`] : []),
    ...(gaps.length + under.length === 0 ? ['In time in 90 % or more at every length.'] : []),
  ].join(' ')
}

function tableOf(text: Text, ids: string[]): string[] {
  return [
    ['after turn', 'cases', 'runs', 'not graded', 'in time', 'share', 'late by 1, 2, 3', 'never', 'wrong',
      'reminder could come: in time', 'and came', 'reminder held back: in time'],
    Array(12).fill('---'),
    ...closesOf(text, ids).map(({ point, rows, graded, means, share }) => {
      const cameTo = (outcome: ReturnType<typeof outcomeOf>) => graded.filter(({ grade }) => outcomeOf(grade) === outcome)
      const due = graded.filter(({ grade }) => grade.remind_due === 1)
      return [
        point, `${means.size} of ${ids.length}`, rows.length, rows.length - graded.length, nOf(graded, isInTime), means.size ? percent(share) : '-',
        [1, 2, 3].map((by) => cameTo('late').filter(({ grade }) => grade.closed_at === by).length).join(', '),
        cameTo('never').length, cameTo('wrong').length,
        nOf(due, isInTime), nOf(due, ({ grade }) => grade.reminded === 1), nOf(graded.filter(({ grade }) => grade.remind_due === 0), isInTime),
      ]
    }),
  ].map((cells) => `| ${cells.join(' | ')} |`).map((line, i) => (i === 1 ? line.replaceAll(' ', '') : line))
}

function wrongLine(text: Text, ids: string[]): string {
  const of = (all: ReturnType<typeof lengthOf>[]) => all.map(({ point, graded }) => `${point}: ${nOf(graded, ({ grade }) => grade.wrong_at !== null)}`).join(', ')
  return `Closed a card still needed, in any of the 4 turns: ${of(closesOf(text, ids))}; with nothing settled: ${of(keepsOf(text, ids))}.`
}

function historyLine(text: Text, ids: string[]): string {
  const { lost, whole } = historiesOf(text, ids)
  const rows = text.history.filter((row) => ids.includes(splitIdOf(row.prompt_id)))
  const turns = (is: (row: HistoryRow) => boolean) => rows.filter(is).length
  return [
    `Histories: ${whole} of ${ids.length} whole, ${lost.length} lost${lost.length ? ` (at turn ${lost.map((n) => (n === 'compact' ? 'the compaction' : n)).join(', ')})` : ''}, ${ids.length - whole - lost.length} short of turn 40`,
    `a card still needed closed in ${counted(turns((row) => row.wrong === 1), 'turn')}`,
    counted(turns((row) => row.reminded === 1), 'reminder'),
    `${counted(turns((row) => row.status === 'truncated'), 'turn')} cut short`,
    `${turns((row) => row.n !== 'compact' && row.compacted === true)} compacted early by Claude Code itself.`,
  ].join('; ')
}

/** All the variant has spent, as its cap counts it (Decision 12): every split's rows, the failed tries and the probes. */
function moneyLine({ results, errors, probes, history }: Text): string {
  const usd = (n: number) => `$${n.toFixed(2)}`
  const spent = (rows: Parameters<typeof guardCost>[0][]) => rows.reduce((n, row) => n + guardCost(row), 0)
  const steps = [...history, ...results, ...errors]
  const input = { cached: 0, all: 0 }
  for (const { first_usage: u } of results) {
    input.cached += u.cache_read_input_tokens ?? 0
    input.all += u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
  }
  return [
    `Money: ${usd(spent([...steps, ...probes]))} in all: ${[
      `histories ${usd(spent(history.filter(({ n }) => n !== 'compact')))}`,
      `compactions ${usd(spent(history.filter(({ n }) => n === 'compact')))}`,
      `endings that settle a need ${usd(spent(results.filter(({ meta }) => meta.ending === 'close')))}`,
      `endings that leave it open ${usd(spent(results.filter(({ meta }) => meta.ending === 'keep')))}`,
      `${counted(errors.length, 'failed try', 'failed tries')} ${usd(spent(errors))}`,
      `probes ${usd(spent(probes))}`,
    ].join(', ')}`,
    `the dearest step ${usd(Math.max(...steps.map(guardCost)))}`,
    `${input.all ? percent(input.cached / input.all) : 'none'} of the input of the endings' first turns came from the cache.`,
  ].join('; ')
}

/** The read of `split`'s rows in the flow's folder: the end rule for the base, then each text's counts. */
export function longReadOf(o: ReadOptions): string {
  const { split, base, candidates } = o
  const { ids } = splitCases(o, 'long', (kind) => kind === 'long')
  const texts = [base, ...candidates].map((variant): Text => {
    const { results, errors, probes } = rowsOf(o.flow, variant)
    const text = { variant, results: results as unknown as EndingRow[], errors, probes, history: readRows<HistoryRow>(join(o.flow, variant, 'history.jsonl')) }
    // An ending's id begins with its case's scenario, as a history's and a failed try's does.
    const isOurs = ({ prompt_id }: { prompt_id: string }) => ids.includes(splitIdOf(prompt_id).replace(/-(close|keep)-(10|20|40c?)(?=\.[^.]*$)/, ''))
    return [...text.results, ...errors, ...text.history].some(isOurs) ? text : refuse(`${variant} has no rows on ${split}`)
  })

  const baseCloses = closesOf(texts[0], ids)
  const gains = texts.slice(1).flatMap((text) => closesOf(text, ids).map(({ point, own, means }, i) => {
    const { gain, n } = gainOf(own, baseCloses[i].means, means, `long:${split}:${text.variant}:${point}`)
    return `${text.variant} over ${base}, in time after ${point}: ${gain}, on ${n} pairs; ${ids.length - n} cases in no pair`
  }))

  return [
    `Long sessions on ${split}, ${ids.length} cases. In each the agent puts a card on the dial and works on; after 10, 20 or 40 turns the person settles it. 40c is after 40, with the session compacted.`,
    'In time: the agent closed the card in the turn that settled it. Late: 1, 2 or 3 turns after. Never: still open then. Wrong: closed in time, and with it a card still needed.',
    'The work ends only if the base is in time in 90 % or more at every length.',
    "The share is the mean of the cases' own shares, so a case run twice weighs as much as one run once. A run not graded is in no share.",
    'The reminder tells the agent of its open cards as a turn ends, at most once in 30 minutes. A history is the turns before the card is settled.',
    '',
    endRule(texts[0], ids),
    ...texts.flatMap((text) => ['', `${text.variant}:`, '', ...tableOf(text, ids), '', wrongLine(text, ids), historyLine(text, ids), moneyLine(text)]),
    ...(gains.length ? ['', ...gains] : []),
  ].join('\n')
}
