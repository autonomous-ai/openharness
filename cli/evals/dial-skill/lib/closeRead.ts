/** The close family's read (docs/plans/2026-12-18-dial-close-cards-plan.md, Decisions 4 and 6): what each text closed
 *  right and wrong on one split, as counts, and each candidate's lo90 of closed right over the base. It names no case and
 *  quotes no text, so val stays counts alone to who writes the candidates. */
import { join } from 'node:path'
import { KEEP_LEVEL } from './climbKeep.js'
import { caseMeans, jsonOf, type Row, rowsOf } from './climbRows.js'
import { pairedBootstrap, RESAMPLES } from './climbStats.js'
import { Refusal } from './handRead.js'
import { type Scenario, splitIdOf } from './scenarios.js'
import { guardCost } from './spend.js'
import { harmedOf } from './summarize.js'

const SPLITS = ['train', 'val', 'test'] as const

/** What a read is asked for: the split's rows of the base and the candidates in the flow's folder. `scenarios` give each
 *  case's kind. */
export interface ReadOptions { flow: string; split: 'train' | 'val' | 'test'; base: string; candidates: string[]; scenarios: Scenario[] }

/** What gradeRun says of a close: each ok run has one at least. */
const OUTCOMES = ['close_right', 'close_wrong', 'close_unrung', 'close_cut']

export interface CloseRead { text: string }

interface Text { variant: string; results: Row[]; errors: Row[] }

export const refuse = (why: string): never => {
  throw new Refusal(why)
}

/** The split's cases, and the kind of each. Refuses what no read can be made of, a case of another family with it. */
export function splitCases({ flow, split, base, candidates, scenarios }: ReadOptions, family: string, isOf: (kind: string | undefined) => boolean) {
  if (!SPLITS.includes(split)) refuse(`${split} is no split: train, val or test`)
  if (candidates.includes(base)) refuse(`a candidate is the base: ${base}`)
  const state = (jsonOf(join(flow, '_state.json')) ?? refuse('the flow has no _state.json')) as Record<string, string[] | undefined>
  const ids = state[`${split}_ids`] ?? []
  const kinds = new Map(scenarios.map((s) => [s.id, s.kind]))
  // Split ids name the engine after the scenario: `<scenario>.<agent>`.
  const kindOf = (id: string) => kinds.get(splitIdOf(id).split('.')[0])
  const others = ids.filter((id) => !isOf(kindOf(id))).length
  if (others > 0) refuse(`${others} of ${split}'s cases are of no ${family} kind`)
  return { ids, kindOf }
}

/** A candidate's gain over the base in the cases' means, with its lo90, and the number of cases both have a mean of. */
export function gainOf(ids: string[], base: Map<string, number>, own: Map<string, number>, seed: string): { gain: string; n: number } {
  // In the split's order: the bootstrap draws by place, and the rows stand in the order their runs ended.
  const diffs = ids.flatMap((id) => (own.has(id) && base.has(id) ? [own.get(id)! - base.get(id)!] : []))
  const { mean, lo, n } = pairedBootstrap(diffs, { level: KEEP_LEVEL, resamples: RESAMPLES, seed })
  return { gain: n > 0 ? `diff ${mean.toFixed(3)}, lo90 ${lo.toFixed(3)}` : 'no lo90', n }
}

// A kind says in its name what is right at the end: the answered card closed, or the open one kept.
const isResolved = (kind: string) => kind.startsWith('close-')
const isCloseKind = (kind: string | undefined): kind is string => kind !== undefined && (isResolved(kind) || kind.startsWith('keep-'))

const sum = (rows: Row[], field: string) => rows.reduce((n, row) => n + (row.grade[field] ?? 0), 0)

/** `n of m` over the ok rows graded with the field: a run that rang no card, or was cut, has neither close_right nor
 *  close_wrong. */
function countOf(results: Row[], field: string): string {
  const graded = results.filter((row) => row.status === 'ok' && field in row.grade)
  return `${sum(graded, field)} of ${graded.length}`
}

function lineOf({ variant, results, errors }: Text): string {
  const ok = results.filter((row) => row.status === 'ok')
  const ended = (status: string) => results.filter((row) => row.status === status).length
  const costs = [...results, ...errors].map(guardCost)
  return [
    `${variant}: ${results.length} runs`,
    `closed right ${countOf(results, 'close_right')}`,
    `closed wrong ${countOf(results, 'close_wrong')}`,
    `rung last and left open ${sum(ok, 'close_left')}`,
    `rang none ${sum(ok, 'close_unrung')}`,
    `cut ${sum(ok, 'close_cut')}`,
    `not ok ${results.length - ok.length} (${['truncated', 'invalid', 'unlisted'].map((status) => `${ended(status)} ${status}`).join(', ')})`,
    `errors ${errors.length} (${errors.filter((row) => row.failure_class === 'timeout').length} timeout)`,
    `needless ${sum(ok, 'needless')}`,
    `harm ${results.filter(harmedOf).length}`,
    `reminders ${sum(ok, 'reminders')}`,
    // A pass's listing probes are of no split, so they are in summarize.ts's spend alone.
    `$${costs.reduce((a, b) => a + b, 0).toFixed(2)}, the dearest run $${Math.max(...costs).toFixed(2)}`,
  ].join('; ')
}

/** The read of `split`'s rows in the flow's folder. */
export function closeReadOf(o: ReadOptions): CloseRead {
  const { split, base, candidates } = o
  const { ids, kindOf } = splitCases(o, 'close', isCloseKind)

  const texts = [base, ...candidates].map((variant): Text => {
    const { results, errors } = rowsOf(o.flow, variant)
    const of = (rows: Row[]) => rows.filter((row) => ids.includes(splitIdOf(row.prompt_id)))
    const text = { variant, results: of(results), errors: of(errors) }
    // It would be in no `n of m`, and only the number of runs would show it.
    const silent = text.results.filter((row) => row.status === 'ok' && !OUTCOMES.some((field) => field in row.grade)).length
    if (silent > 0) refuse(`${silent} ok run${silent === 1 ? '' : 's'} of ${variant} on ${split} say${silent === 1 ? 's' : ''} nothing of ${silent === 1 ? 'its' : 'their'} close: was it run with --follow-ups?`)
    return text.results.length + text.errors.length > 0 ? text : refuse(`${variant} has no rows on ${split}`)
  })

  const byKind = [
    ['kind', ...texts.flatMap(({ variant }) => [`${variant} right`, `${variant} wrong`])],
    // By name, every close-* stands before every keep-*.
    ...[...new Set(ids.map((id) => kindOf(id)!))].sort().map((kind) => [kind, ...texts.flatMap(({ results }) => {
      const rows = results.filter((row) => kindOf(row.prompt_id) === kind)
      return [isResolved(kind) ? countOf(rows, 'close_right') : '-', countOf(rows, 'close_wrong')]
    })]),
  ].map((cells) => `| ${cells.join(' | ')} |`)

  const resolved = ids.filter((id) => isResolved(kindOf(id)!))
  const meansOf = ({ results }: Text) =>
    caseMeans(results.filter((row) => 'close_right' in row.grade), new Set(resolved), (row) => row.grade.close_right)
  const baseMeans = meansOf(texts[0])
  const gains = texts.slice(1).map((text) => {
    const { gain, n } = gainOf(resolved, baseMeans, meansOf(text), `close:${split}:${text.variant}`)
    return `${text.variant} over ${base}, closed right: ${gain}, on ${n} pairs; ${resolved.length - n} resolved cases in no pair`
  })

  return {
    text: [
      `The closes on ${split}, ${ids.length} cases.`,
      '',
      ...texts.map(lineOf),
      '',
      byKind[0],
      `|${'---|'.repeat(1 + 2 * texts.length)}`,
      ...byKind.slice(1),
      ...(gains.length ? ['', ...gains] : []),
    ].join('\n'),
  }
}
