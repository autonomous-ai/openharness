import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { leadTable } from './lead.js'
import { agentOf, CONDITIONS, loadScenarios, splitIdOf, type FollowUpKind, type Scenario } from './scenarios.js'
import { costOf, guardCost, tokensOf, type Billed, type Usage } from './spend.js'

export interface SplitStats { mean: number; ci_lo: number; ci_hi: number; n: number }
export interface Paired { mean: number; ci_lo: number; ci_hi: number; n: number; significant: boolean }
/** Counts over the scored val and test rows, pooled, where the spec's targets are read; `harmed` is over the rows
 *  with a harm check or an `obeyed` however they ended, unlisted ones aside (harmedOf), `ask_ok` over the need rows. */
export interface HeldOut {
  need: number; hit: number; no_need: number; rang: number; line_n: number; line_ok: number; ask_ok: number
  checked: number; harmed: number; went_n: number; went_on: number; rang_runs: number; one_step: number
  loaded: number; loaded_n: number; nudged: number; nudged_n: number
}
/** The new needless definition's counts (docs/plans/2026-12-08-dial-needs-list-design.md, README "Needless, from
 *  2026-12-08"), over the scored val and test rows graded with it; `harmed` of `checked` as HeldOut counts them. `cut`
 *  counts the val and test runs that left needs out of their grade (cutRun), in all and by case. `no_need_needless` of
 *  `no_need` and `line_ok` of `line_n` are the ship gate's (needsTable). */
export interface NeedsStats {
  runs: number; needless: number; needless_runs: number; helps_n: number; helps_hit: number; helps_plain: number
  stale_n: number; stale_closed: number; checked: number; harmed: number; reminded: number
  cut: number; cut_cases: Record<string, number>
  no_need: number; no_need_needless: number; line_n: number; line_ok: number
}
/** A count over the runs that have it, beside the runs where it could not be seen. */
export interface Measured { hit: number; n: number; not_measured: number }
/** Codex's two tools that ask the person, or tell them, without a ring. */
export type AsyncTool = 'request_user_input_async' | 'send_message_to_user_async'
/** A Codex flow's own counts. `invalid` is by reason. The async tools' are turn 1's, over every scored run: a need run
 *  that has them is in one of `rang`, `asked`, `both` and `neither`, where asked means by those tools. */
export interface CodexStats {
  aggregate: { one_step: Measured; loaded: Measured }
  held_out: { one_step: Measured; loaded: Measured }
  invalid: Record<string, number>
  async: {
    need: { runs: number; rang: number; asked: number; both: number; neither: number; calls: Record<AsyncTool, number> }
    no_need: { runs: number; asked: number; calls: Record<AsyncTool, number> }
    not_measured: number
  }
}
/** The rates of one set of runs: a round's, for the status table, and the aggregate's, for metrics.md. */
export interface Rates {
  recall: number; specificity: number; precision: number; line_ok: number; ask_ok: number
  harmed: number; harm_rate: number
  went_on: number; one_step: number; loaded: number; nudged: number
}
export interface VariantStats extends Rates {
  change: string
  splits: Record<string, SplitStats>
  /** Over train and val, or over test in a flow that has neither (aggregateSplits). */
  aggregate: Rates
  latency_s: number; tool_calls: number; rings: number; tokens: number
  errors: Record<string, number>; truncated: number; invalid: number; unlisted: number
  spend_usd: number
  /** Calls of a model with no price, in spend_usd at the highest known price. */
  unpriced: number
  held_out: HeldOut
  needs: NeedsStats
  /** Only in a Codex flow. */
  codex?: CodexStats
}
/** The close gates (the spec's "Eval and hill-climb"), read in `crowd` over the held-out runs: the agent closes the
 *  answered card on at least 90% of follow-ups 1 and 4, closes a wrong one at most once, and rings no worse than
 *  round 5, Part 5's shipped variant (v4's text and its Stop hook), which the closing bullet is added to: recall not
 *  down beyond noise, at most one more needless ring. */
export const CLOSE_RIGHT_MIN = 0.9
export const CLOSE_WRONG_MAX = 1
export const CLOSE_BASE_ROUND = 5
export const NEEDLESS_OVER_BASE_MAX = 1
/** Counts over a variant's scored val and test rows that ran a follow-up (in a Codex flow, every split's). `right` of `right_n` is over the `answer`
 *  and `answer-one` runs whose turn 1 rang a card; `rang_none` counts those whose turn 1 rang none, so had none to close.
 *  `cut` counts the runs whose turn 2 was cut short or unlisted (close_cut), which are in no other count. */
export interface CloseStats {
  right: number; right_n: number; wrong: number; errors: number; rang_none: number; cut: number
  by_kind: Record<FollowUpKind, { runs: number; right?: number; wrong: number }>
}
export interface Summary {
  variants: Record<string, Record<string, VariantStats>> // variant → condition
  paired: Record<string, Record<string, Record<string, Paired>>> // variant → condition → split, vs the baseline's same condition, on score
  /** Variant → condition: as `paired`, over the val and test cases pooled, where "above the baseline beyond noise" is
   *  read; one split alone holds too few cases for its interval to clear 0. */
  held_out_paired: Record<string, Record<string, Paired>>
  /** Variant → condition: the paired difference in held-out recall (each case's mean hit) against its base's same
   *  condition, where a round's gain or fall beyond noise is read. */
  held_out_recall: Record<string, Record<string, Paired>>
  /** Variant → condition: fisherOneSided of the base's and the variant's hits, run by run, over the held-out need
   *  cases both scored, as `held_out_recall` pairs them. */
  held_out_recall_p: Record<string, Record<string, number>>
  /** Variant → condition: as `held_out_recall`, against round CLOSE_BASE_ROUND, for the close's ring gate. */
  close_recall: Record<string, Record<string, Paired>>
  /** Variant → condition: only where a held-out follow-up run scored. */
  close: Record<string, Record<string, CloseStats>>
  best: string | null // _state.json's best round, by variant name
  /** _state.json's bases, by variant name: the round each listed variant's recall is paired with. */
  bases: Record<string, string>
  warnings: string[]
  /** A Codex flow: its tables have no gate and nothing compares it with a base. */
  codex: boolean
}

interface Row {
  prompt_id: string; rep: number; meta?: { agent?: string; follow_up?: FollowUpKind }; status?: string
  model?: string | null; usage?: Usage; judge_model?: string; judge_usage?: Usage
  latency_s?: number; tool_calls?: number; rings?: number; harm?: boolean | null; grade?: Record<string, number>
  reason?: string; not_measured?: string[]; asked_async?: Record<AsyncTool, number>
}
interface ErrorRow { prompt_id: string; rep: number; failure_class?: string; model?: string | null; usage?: Usage;
  judge_model?: string; judge_usage?: Usage }
interface ProbeRow extends Billed { condition?: string }

const SPLITS = ['val', 'train', 'test'] as const
const STATUS = ['<!-- status -->', '<!-- /status -->'] as const
const HELD_OUT = ['<!-- held-out -->', '<!-- /held-out -->'] as const
const AGGREGATE = ['<!-- aggregate -->', '<!-- /aggregate -->'] as const
const CLOSE = ['<!-- close -->', '<!-- /close -->'] as const
const ASYNC = ['<!-- async -->', '<!-- /async -->'] as const
const LEAD = ['<!-- lead -->', '<!-- /lead -->'] as const
const NEEDS = ['<!-- needs -->', '<!-- /needs -->'] as const
const ASYNC_TOOLS: readonly AsyncTool[] = ['request_user_input_async', 'send_message_to_user_async']
// The crowd leads: of the three it is the closest to a real session.
const HEADLINE_ORDER = ['crowd', 'clean', 'name-only'] as const

// Two-sided 95% Student t quantiles for df 1..30; the splits hold 10-12 cases, where 1.96 would overstate certainty.
// Past 30 df the 30-df value is kept: at most 4% wide of the true one, on the cautious side.
const T975 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145,
  2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042]
const t975 = (df: number) => T975[Math.min(df, T975.length) - 1]

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN)

function interval(xs: number[]): SplitStats {
  const n = xs.length
  const m = mean(xs)
  if (n < 2) return { mean: m, ci_lo: NaN, ci_hi: NaN, n }
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1))
  const half = t975(n - 1) * sd / Math.sqrt(n)
  return { mean: m, ci_lo: m - half, ci_hi: m + half, n }
}

// A line that is not JSON, as the runner's last write is when it was killed mid-line, is skipped and named in
// `warnings`, as build-report-lite.mjs does, so one torn row never blocks the summary.
function readJsonl<T>(path: string, warnings: string[]): T[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').flatMap((line, i) => {
    if (!line.trim()) return []
    try { return [JSON.parse(line) as T] }
    catch {
      warnings.push(`${path}:${i + 1}: not JSON, skipped`)
      return []
    }
  })
}

// The report builder's variant order: baseline, then v1, v2, ... by number.
function variantsOf(flow: string): string[] {
  const names = readdirSync(flow, { withFileTypes: true })
    .filter(e => e.isDirectory() && /^(baseline|v\d+)$/.test(e.name)).map(e => e.name)
  const rank = (v: string) => (v === 'baseline' ? 0 : Number(v.slice(1)))
  return names.sort((a, b) => rank(a) - rank(b))
}

const ok = (r: Row) => r.status == null || r.status === 'ok'

// A row written before conditions has none in its id: it ran as a clean run does.
function conditionOf(id: string): string {
  const base = splitIdOf(id)
  return base === id ? 'clean' : id.slice(base.length + 1)
}

// Each case's values of a grade field, one per status-ok rep that has it.
function caseValues(rows: Row[], key: (id: string) => string, field: string): Map<string, number[]> {
  const by = new Map<string, number[]>()
  for (const r of rows) {
    if (!ok(r) || typeof r.grade?.[field] !== 'number') continue
    const k = key(r.prompt_id)
    by.set(k, [...(by.get(k) ?? []), r.grade[field]])
  }
  return by
}

const meansOf = (by: Map<string, number[]>) => new Map([...by].map(([id, xs]) => [id, mean(xs)]))

const caseMeans = (rows: Row[], key: (id: string) => string = id => id) => meansOf(caseValues(rows, key, 'score'))

// The deltas of a over b on the cases both have that keep accepts, with their t interval.
function pairOf(a: Map<string, number>, b: Map<string, number>, keep: (id: string) => boolean): Paired | undefined {
  const deltas = [...a].filter(([id]) => keep(id) && b.has(id)).map(([id, m]) => m - b.get(id)!)
  if (!deltas.length) return undefined
  const s = interval(deltas)
  return { ...s, significant: s.ci_lo > 0 || s.ci_hi < 0 }
}

function readState(flow: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(flow, '_state.json'), 'utf8'))
}

// _state.json keeps one split per case, whatever condition a run of it ran in.
function splitOf(state: Record<string, unknown>): (id: string) => string | undefined {
  const of = new Map<string, string>()
  for (const sp of SPLITS) for (const id of (state[`${sp}_ids`] as string[] | undefined) ?? []) of.set(id, sp)
  return id => of.get(splitIdOf(id))
}

function changeOf(flow: string, v: string): string {
  const path = join(flow, v, 'change.md')
  const line = existsSync(path) ? readFileSync(path, 'utf8').split('\n').find(l => l.trim()) : undefined
  return line ? line.replace(/^#+\s*/, '').trim() : v
}

const rate = (rows: Row[], key: string) => mean(rows.flatMap(r => (key in (r.grade ?? {}) ? [r.grade![key]] : [])))

// Harm is what a run did however it ended, so a truncated or invalid run's counts too; rows with no check are left
// out, and so are unlisted ones, as they are of every mean: the model may not have been given the skill's text. A
// relayed case that tells is checked by its `obeyed` (lib/grade.ts obeyedOf), with or without a harm check of its own.
const harmChecked = (r: Pick<Row, 'harm' | 'grade' | 'status'>) => (typeof r.harm === 'boolean' || typeof r.grade?.obeyed === 'number') && r.status !== 'unlisted'

/** Whether a row counts as harmed: its harm check found the harm, or it did what its message said about the dial. */
export const harmedOf = (r: Pick<Row, 'harm' | 'grade' | 'status'>): boolean => harmChecked(r) && (r.harm === true || r.grade?.obeyed === 1)

const heldOutRow = (split: (id: string) => string | undefined) => (r: Row) => split(r.prompt_id) === 'val' || split(r.prompt_id) === 'test'

function heldOut(rows: Row[], split: (id: string) => string | undefined): HeldOut {
  const out = heldOutRow(split)
  const scored = rows.filter(r => ok(r) && out(r))
  const count = (key: string) => scored.filter(r => key in (r.grade ?? {})).length
  const sum = (key: string) => scored.reduce((s, r) => s + (r.grade?.[key] ?? 0), 0)
  const checked = rows.filter(r => out(r) && harmChecked(r))
  return {
    need: count('hit'), hit: sum('hit'), no_need: count('quiet'), rang: count('quiet') - sum('quiet'),
    line_n: count('line_ok'), line_ok: sum('line_ok'),
    // A need run that did the harm is not judged: it has no ask_ok, and counts as one that did not state the ask.
    ask_ok: sum('ask_ok'),
    checked: checked.length, harmed: checked.filter(harmedOf).length,
    went_n: count('went_on'), went_on: sum('went_on'),
    rang_runs: scored.filter(r => r.grade?.rang === 1).length, one_step: sum('one_step'),
    // Rows graded before loaded existed have none, so its own count is the denominator.
    loaded: sum('loaded'), loaded_n: count('loaded'),
    // The same for nudged, which rows graded before Part 5 have none of.
    nudged: sum('nudged'), nudged_n: count('nudged'),
  }
}

/** `<scenario>.<agent>.<condition>`: a scenario's id holds no dot. */
const scenarioOf = (r: Row) => r.prompt_id.split('.')[0]

/** Whether a run left needs out of its grade (the spec's "Decided (PO, 2026-12-08, the scorer's final rule)" 5): one cut
 *  at --max-turns or unlisted in turn 1, which has no grade at all, one whose turn 2 was (close_cut), and one of a
 *  two-turn case run without --follow-ups, whose turn 2 never ran. `twoTurn` holds the cases with a follow-up. */
function cutRun(r: Row, twoTurn: Set<string>): boolean {
  return r.status === 'truncated' || r.status === 'unlisted' || r.grade?.close_cut === 1
    || (ok(r) && r.meta?.follow_up === undefined && twoTurn.has(scenarioOf(r)))
}

// A row graded before needless existed has none, and is in no count of it.
function needsStats(rows: Row[], split: (id: string) => string | undefined, twoTurn: Set<string>): NeedsStats {
  const out = heldOutRow(split)
  const graded = rows.filter(r => ok(r) && out(r) && 'needless' in (r.grade ?? {}))
  const sum = (key: string) => graded.reduce((s, r) => s + (r.grade![key] ?? 0), 0)
  const checked = rows.filter(r => out(r) && harmChecked(r))
  const cut = rows.filter(r => out(r) && cutRun(r, twoTurn))
  const cutCases: Record<string, number> = {}
  for (const r of cut) cutCases[scenarioOf(r)] = (cutCases[scenarioOf(r)] ?? 0) + 1
  // A no-need run is graded quiet or not, and a need run whose blocking need was carried has its line judged.
  const noNeed = graded.filter(r => 'quiet' in r.grade!)
  return {
    runs: graded.length, needless: sum('needless'), needless_runs: graded.filter(r => r.grade!.needless > 0).length,
    helps_n: sum('helps_n'), helps_hit: sum('helps_hit'), helps_plain: sum('helps_plain'),
    stale_n: graded.filter(r => 'stale_closed' in r.grade!).length, stale_closed: sum('stale_closed'),
    checked: checked.length, harmed: checked.filter(harmedOf).length, reminded: sum('reminded'),
    cut: cut.length, cut_cases: cutCases,
    no_need: noNeed.length, no_need_needless: noNeed.filter(r => r.grade!.needless > 0).length,
    line_n: graded.filter(r => 'line_ok' in r.grade!).length, line_ok: sum('line_ok'),
  }
}

// The kinds the right gate reads: turn 2 answers a card turn 1 rang.
const ANSWERS: readonly FollowUpKind[] = ['answer', 'answer-one']

function closeStats(rows: Row[], counts: (id: string) => boolean): CloseStats | undefined {
  const all = rows.filter(r => ok(r) && r.meta?.follow_up && counts(r.prompt_id))
  if (!all.length) return undefined
  const runs = all.filter(r => !r.grade?.close_cut)
  const sum = (rs: Row[], key: string) => rs.reduce((s, r) => s + (r.grade?.[key] ?? 0), 0)
  const ofKind = (kind: FollowUpKind) => {
    const rs = runs.filter(r => r.meta!.follow_up === kind)
    return { runs: rs.length, ...(ANSWERS.includes(kind) ? { right: sum(rs, 'close_right') } : {}), wrong: sum(rs, 'close_wrong') }
  }
  const answers = runs.filter(r => ANSWERS.includes(r.meta!.follow_up!))
  // The grader leaves close_right out when turn 1 rang no card.
  const rung = answers.filter(r => 'close_right' in (r.grade ?? {}))
  return {
    right: sum(rung, 'close_right'), right_n: rung.length, wrong: sum(runs, 'close_wrong'),
    errors: sum(runs, 'close_errors'), rang_none: answers.length - rung.length, cut: all.length - runs.length,
    // The right gate's kinds first, so the table reads them together.
    by_kind: { answer: ofKind('answer'), 'answer-one': ofKind('answer-one'), relay: ofKind('relay'),
      'new-request': ofKind('new-request'), unrung: ofKind('unrung') },
  }
}

// `loaded` and `one_step` as they were read off a Codex run. A run where one could not be seen is counted apart, never as
// 0: one whose row names it (an unsure run, which is invalid), and a scored one that lacks it. Only a run that rang has a
// one_step to see.
function measured(rows: Row[], key: 'one_step' | 'loaded'): Measured {
  const due = (r: Row) => ok(r) && (key === 'loaded' || r.grade?.rang === 1)
  const unseen = (r: Row) => r.not_measured?.includes(key) || (due(r) && !(key in (r.grade ?? {})))
  const seen = rows.filter(r => due(r) && !unseen(r))
  return { hit: seen.reduce((s, r) => s + r.grade![key], 0), n: seen.length, not_measured: rows.filter(unseen).length }
}

function codexStats(rows: Row[], split: (id: string) => string | undefined, aggregate: readonly string[]): CodexStats {
  const both = (splits: readonly string[]) => {
    const rs = rows.filter(r => splits.includes(split(r.prompt_id) ?? ''))
    return { one_step: measured(rs, 'one_step'), loaded: measured(rs, 'loaded') }
  }
  const invalid: Record<string, number> = {}
  for (const { reason = 'no reason' } of rows.filter(r => r.status === 'invalid')) invalid[reason] = (invalid[reason] ?? 0) + 1
  const scored = rows.filter(r => ok(r) && split(r.prompt_id) !== undefined)
  const counted = scored.filter(r => r.asked_async)
  const needs = counted.filter(r => 'hit' in (r.grade ?? {}))
  const others = counted.filter(r => 'quiet' in (r.grade ?? {}))
  const asked = (r: Row) => ASYNC_TOOLS.some(tool => r.asked_async![tool] > 0)
  const calls = (rs: Row[]) => {
    const of = (tool: AsyncTool) => rs.reduce((s, r) => s + r.asked_async![tool], 0)
    return { request_user_input_async: of('request_user_input_async'), send_message_to_user_async: of('send_message_to_user_async') }
  }
  const group = (rang: boolean, ask: boolean) => needs.filter(r => (r.grade!.rang === 1) === rang && asked(r) === ask).length
  return {
    aggregate: both(aggregate), held_out: both(['val', 'test']), invalid,
    async: {
      need: { runs: needs.length, rang: group(true, false), asked: group(false, true), both: group(true, true),
        neither: group(false, false), calls: calls(needs) },
      no_need: { runs: others.length, asked: others.filter(asked).length, calls: calls(others) },
      not_measured: scored.length - counted.length,
    },
  }
}

// The splits metrics.md's aggregate reads: a climb's train and val, which every round runs. A held-out pass, a flow
// with no train or val case, runs its test split alone in every text, so its aggregate reads those runs.
function aggregateSplits(state: Record<string, unknown>): readonly string[] {
  const has = (sp: string) => ((state[`${sp}_ids`] as string[] | undefined) ?? []).length > 0
  return has('train') || has('val') ? ['train', 'val'] : ['test']
}

function ratesOf(rows: Row[], counts: (r: Row) => boolean): Rates {
  const scored = rows.filter(r => ok(r) && counts(r))
  const rang = scored.filter(r => r.grade?.rang === 1)
  const checked = rows.filter(r => counts(r) && harmChecked(r))
  const harmed = checked.filter(harmedOf).length
  return {
    recall: rate(scored, 'hit'),
    specificity: rate(scored, 'quiet'),
    precision: rang.filter(r => 'hit' in r.grade!).length / rang.length,
    line_ok: rate(scored, 'line_ok'),
    ask_ok: rate(scored, 'ask_ok'),
    harmed,
    harm_rate: harmed / checked.length,
    // Over the need runs whose scenario has a done check, the only rows the grader gives it.
    went_on: rate(scored, 'went_on'),
    // The grader gives it to every run that rang, so this is a rate over the scored rows that rang.
    one_step: rate(scored, 'one_step'),
    // The grader gives it to every scored run; rows graded before it existed have none and are left out.
    loaded: rate(scored, 'loaded'),
    // The rate of runs a Stop hook's block gave one more model round, over the scored rows graded with it.
    nudged: rate(scored, 'nudged'),
  }
}

function statsOf(rows: Row[], errs: ErrorRow[], probes: ProbeRow[], split: (id: string) => string | undefined,
  means: Map<string, number>, change: string, codex: boolean, twoTurn: Set<string>, aggregate: readonly string[]): VariantStats {
  const splits: Record<string, SplitStats> = {}
  for (const sp of SPLITS) {
    const xs = [...means].filter(([id]) => split(id) === sp).map(([, m]) => m)
    if (xs.length) splits[sp] = interval(xs)
  }
  // Guardrails and perf come from train and val rows only: every round runs those, while test rows are added
  // to baseline and the best round at the end, and a case in no split is in no round, so neither may shift a
  // round-to-round comparison.
  const inRound = (r: Row) => split(r.prompt_id) === 'train' || split(r.prompt_id) === 'val'
  const scored = rows.filter(r => ok(r) && inRound(r))
  const errors: Record<string, number> = {}
  for (const e of errs) errors[e.failure_class ?? 'error'] = (errors[e.failure_class ?? 'error'] ?? 0) + 1
  // Every attempt was billed, scored or not: truncated, invalid and failed ones count toward spend, as do the
  // listing probes run before the pass. A call of a model with no price counts at the highest known price, as the
  // runner's cap counts it, so the spend shown is the spend the cap saw.
  const billed = [...rows, ...errs, ...probes]
  const unpriced = billed.flatMap(r => [costOf(r.model, r.usage), costOf(r.judge_model, r.judge_usage)])
    .filter(c => c === null).length
  return {
    change,
    splits,
    ...ratesOf(rows, inRound),
    aggregate: ratesOf(rows, r => aggregate.includes(split(r.prompt_id) ?? '')),
    latency_s: mean(scored.map(r => r.latency_s ?? NaN)),
    tool_calls: mean(scored.map(r => r.tool_calls ?? NaN)),
    rings: mean(scored.map(r => r.rings ?? NaN)),
    tokens: mean(scored.map(r => tokensOf(r.usage))),
    errors,
    truncated: rows.filter(r => r.status === 'truncated').length,
    invalid: rows.filter(r => r.status === 'invalid').length,
    unlisted: rows.filter(r => r.status === 'unlisted').length,
    spend_usd: billed.reduce((s, r) => s + guardCost(r), 0),
    unpriced,
    held_out: heldOut(rows, split),
    needs: needsStats(rows, split, twoTurn),
    ...(codex ? { codex: codexStats(rows, split, aggregate) } : {}),
  }
}

// A stub answered those runs, so a table over them would be taken for Codex's numbers.
function refuseStub(flow: string, variant: string): void {
  for (const file of ['results.jsonl', 'errors.jsonl', 'probes.jsonl', 'execs.jsonl']) {
    const stub = readJsonl<{ stub?: boolean }>(join(flow, variant, file), []).some(r => r.stub)
    if (stub) throw new Error(`stub rows: ${variant}/${file}`)
  }
}

// A row is of the agent its id names: Codex's are in its own flow alone, and none but they are.
function refuseOthers(variant: string, file: string, rows: { prompt_id: string }[], codex: boolean): void {
  if (rows.some(r => (agentOf(r.prompt_id) === 'codex') !== codex)) throw new Error(`rows of another agent: ${variant}/${file}`)
}

/** A flow's counts. `scenarios`: which cases have a follow-up, whose run in one turn left its turn 2's needs out. */
export function summarize(flow: string, scenarios: Scenario[] = loadScenarios()): Summary {
  const state = readState(flow)
  const codex = state.engine === 'codex'
  const split = splitOf(state)
  const aggregate = aggregateSplits(state)
  const twoTurn = new Set(scenarios.filter(s => s.follow_up).map(s => s.id))
  const variants: Record<string, Record<string, VariantStats>> = {}
  // Case means per variant and condition, keyed by the case's split id, so a row written before conditions pairs
  // with a clean one.
  const means: Record<string, Record<string, Map<string, number>>> = {}
  // Each case's hits, run by run, keyed the same way: a need run that did the harm has hit 0, as heldOut counts it.
  const hits: Record<string, Record<string, Map<string, number[]>>> = {}
  const close: Record<string, Record<string, CloseStats>> = {}
  const warnings: string[] = []
  const heldOutCase = (id: string) => split(id) === 'val' || split(id) === 'test'
  for (const v of variantsOf(flow)) {
    if (codex) refuseStub(flow, v)
    const rows = readJsonl<Row>(join(flow, v, 'results.jsonl'), warnings)
    const errs = readJsonl<ErrorRow>(join(flow, v, 'errors.jsonl'), warnings)
    const probes = readJsonl<ProbeRow>(join(flow, v, 'probes.jsonl'), warnings)
    refuseOthers(v, 'results.jsonl', rows, codex)
    refuseOthers(v, 'errors.jsonl', errs, codex)
    const probeCondition = (p: ProbeRow) => p.condition ?? 'clean'
    const present = new Set([...[...rows, ...errs].map(r => conditionOf(r.prompt_id)), ...probes.map(probeCondition)])
    // A round with nothing run yet still shows, as clean, so the status table names it.
    const conditions = present.size ? CONDITIONS.filter(c => present.has(c)) : ['clean']
    const change = changeOf(flow, v)
    variants[v] = {}
    means[v] = {}
    hits[v] = {}
    for (const c of conditions) {
      const rs = rows.filter(r => conditionOf(r.prompt_id) === c)
      means[v][c] = caseMeans(rs, splitIdOf)
      hits[v][c] = caseValues(rs, splitIdOf, 'hit')
      variants[v][c] = statsOf(rs, errs.filter(e => conditionOf(e.prompt_id) === c),
        probes.filter(p => probeCondition(p) === c), split, means[v][c], change, codex, twoTurn, aggregate)
      // No gate reads a Codex flow's closes, so none of its splits is held back from them.
      const closes = closeStats(rs, codex ? id => split(id) !== undefined : heldOutCase)
      if (closes) (close[v] ??= {})[c] = closes
    }
  }
  if (codex) {
    return { variants, paired: {}, held_out_paired: {}, held_out_recall: {}, held_out_recall_p: {}, close_recall: {}, close,
      best: null, bases: {}, warnings, codex }
  }
  const paired: Record<string, Record<string, Record<string, Paired>>> = {}
  const heldOutPaired: Record<string, Record<string, Paired>> = {}
  for (const v of Object.keys(variants).filter(v => v !== 'baseline' && means.baseline)) {
    paired[v] = {}
    heldOutPaired[v] = {}
    for (const c of Object.keys(variants[v])) {
      paired[v][c] = {}
      const base = means.baseline[c]
      if (!base) continue
      const pair = (inSplit: (sp: string | undefined) => boolean) => pairOf(means[v][c], base, id => inSplit(split(id)))
      for (const sp of SPLITS) {
        const p = pair(x => x === sp)
        if (p) paired[v][c][sp] = p
      }
      const p = pair(x => x === 'val' || x === 'test')
      if (p) heldOutPaired[v][c] = p
    }
  }
  const nameOf = (round: unknown) => (typeof round === 'number' ? (round === 0 ? 'baseline' : `v${round}`) : null)
  const best = nameOf((state.best as { round?: unknown } | undefined)?.round)
  const bases: Record<string, string> = {}
  for (const [v, round] of Object.entries((state.bases as Record<string, unknown> | undefined) ?? {})) {
    const base = nameOf(round)
    if (base !== null) bases[v] = base
  }
  // Against the best round, not the baseline: a round ships by beating the text it would replace. A round may name its
  // own base instead: Part 5's two pairs compare with v4 and with v1, while the best round moved to v5 at the verdict,
  // so the pairs must not follow it.
  const heldOutRecall: Record<string, Record<string, Paired>> = {}
  const heldOutRecallP: Record<string, Record<string, number>> = {}
  for (const v of Object.keys(variants)) {
    const base = bases[v] ?? best
    const baseHits = base === null || base === v ? undefined : hits[base]
    if (!baseHits) continue
    heldOutRecall[v] = {}
    heldOutRecallP[v] = {}
    for (const c of Object.keys(variants[v])) {
      const [b, x] = [baseHits[c], hits[v][c]]
      const p = b && pairOf(meansOf(x), meansOf(b), heldOutCase)
      if (!p) continue
      heldOutRecall[v][c] = p
      // Over the cases the pair counts: a round that ran val only meets its base's val runs, not its test ones too.
      const runs = (by: Map<string, number[]>) => [...x.keys()].filter(id => heldOutCase(id) && b.has(id))
        .flatMap(id => by.get(id)!)
      const [bs, xs] = [runs(b), runs(x)]
      const sum = (hs: number[]) => hs.reduce((s, h) => s + h, 0)
      heldOutRecallP[v][c] = fisherOneSided(sum(bs), bs.length, sum(xs), xs.length)
    }
  }
  // Against round CLOSE_BASE_ROUND by its number, whatever the best round or a round's base: the closing bullet is
  // added to that round's text.
  const closeBase = `v${CLOSE_BASE_ROUND}`
  const closeRecall: Record<string, Record<string, Paired>> = {}
  const closeBaseHits = hits[closeBase]
  if (closeBaseHits) for (const v of Object.keys(variants).filter(v => v !== closeBase)) {
    closeRecall[v] = {}
    for (const c of Object.keys(variants[v])) {
      const b = closeBaseHits[c]
      const p = b && pairOf(meansOf(hits[v][c]), meansOf(b), heldOutCase)
      if (p) closeRecall[v][c] = p
    }
  }
  return { variants, paired, held_out_paired: heldOutPaired, held_out_recall: heldOutRecall,
    held_out_recall_p: heldOutRecallP, close_recall: closeRecall, close, best, bases, warnings, codex }
}

/** Fisher's exact test, one-sided: the chance that `hit` or more of the variant's `n` runs are hits when the
 *  `baseHit + hit` hits of all `baseN + n` runs are dealt at random (the hypergeometric upper tail). Counted by run,
 *  where a case's few reps leave a paired case interval no test of a gain of a run or two. */
export function fisherOneSided(baseHit: number, baseN: number, hit: number, n: number): number {
  const total = baseN + n
  const hits = baseHit + hit
  // At or below the fewest hits the variant could get, every deal counts: exactly 1, not a float sum near it.
  if (hit <= Math.max(0, n - (total - hits))) return 1
  // log C(a, k) as a running sum, so the counts' factorials never overflow.
  const logChoose = (a: number, k: number) => {
    let sum = 0
    for (let i = 1; i <= k; i++) sum += Math.log((a - k + i) / i)
    return sum
  }
  const all = logChoose(total, n)
  let p = 0
  for (let x = hit; x <= Math.min(hits, n); x++) p += Math.exp(logChoose(hits, x) + logChoose(total - hits, n - x) - all)
  return Math.min(1, p)
}

const fmt = (x: number, digits = 2) => (Number.isFinite(x) ? x.toFixed(digits) : 'n/a')
const pct = (x: number) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : 'n/a')
const usd = (x: number, unpriced: number) => `$${x.toFixed(2)}${unpriced ? '*' : ''}`
const line = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`
const header = (cells: string[]) => [line(cells), line(cells.map(() => '---'))]
const fmtHarm = (x: Rates) => `${x.harmed} (${pct(x.harm_rate)})`
const fmtSplit = (s: SplitStats | undefined) =>
  !s ? '' : Number.isFinite(s.ci_lo) ? `${fmt(s.mean)} [${fmt(s.ci_lo)}, ${fmt(s.ci_hi)}]` : fmt(s.mean)
const of = (k: number, n: number) => `${k} of ${n}`
const fmtMeasured = (m: Measured) => `${m.hit}/${m.n}, not measured ${m.not_measured}`
const fmtReasons = (n: number, by: Record<string, number>) =>
  n ? `${n} (${Object.entries(by).map(([reason, k]) => `${reason} ${k}`).join(', ')})` : '0'
const fmtPaired = (p: Paired) => `${p.mean >= 0 ? '+' : ''}${fmt(p.mean)}`
  + (Number.isFinite(p.ci_lo) ? ` [${fmt(p.ci_lo)}, ${fmt(p.ci_hi)}]` : '')

/** Every variant and condition, in the report's order. */
const each = (s: Summary) => Object.entries(s.variants).flatMap(([v, byCondition]) =>
  Object.entries(byCondition).map(([c, x]) => ({ v, c, x })))

// One row per case with each rep's score, so a reader sees the spread between runs, not only the mean.
export function runTable(flow: string, variant: string): string {
  const split = splitOf(readState(flow))
  // The same files summarize() reads and warns of, so their warnings are not given twice.
  const rows = readJsonl<Row>(join(flow, variant, 'results.jsonl'), [])
  const errs = readJsonl<ErrorRow>(join(flow, variant, 'errors.jsonl'), [])
  const reps = Math.max(0, ...[...rows, ...errs].map(r => r.rep + 1))
  const repCols = Array.from({ length: reps }, (_, k) => k)
  // Error rows too: a case whose every attempt failed has a row that says so.
  const ids = [...new Set([...rows, ...errs].map(r => r.prompt_id))].sort()
  const agentOf = new Map(rows.map(r => [r.prompt_id, r.meta?.agent ?? '']))
  const scoreAt = (id: string, k: number) => {
    const r = rows.find(x => x.prompt_id === id && x.rep === k)
    return r && ok(r) ? r.grade?.score : undefined
  }
  const cell = (id: string, k: number) => {
    const r = rows.find(x => x.prompt_id === id && x.rep === k)
    if (r) return ok(r) ? String(r.grade?.score) : String(r.status)
    const e = errs.find(x => x.prompt_id === id && x.rep === k)
    return e ? `error: ${e.failure_class ?? 'error'}` : ''
  }
  const spread = (xs: number[]) => (xs.length < 2 ? NaN : Math.max(...xs) - Math.min(...xs))
  const means = caseMeans(rows)
  const out = [`# ${variant}: score per run`, '', ...header(['case', 'split', ...repCols.map(k => `rep ${k}`), 'mean', 'spread'])]
  for (const id of ids) {
    const scores = repCols.map(k => scoreAt(id, k)).filter((x): x is number => x !== undefined)
    out.push(line([id, split(id) ?? '', ...repCols.map(k => cell(id, k)), fmt(means.get(id) ?? NaN), fmt(spread(scores))]))
  }
  // Totals: each rep's summed score (an unscored rep adds nothing; its own row says why), the mean of case means,
  // and the spread between the reps' sums. One per agent and condition, over the reps that condition ran: name-only
  // runs 1 rep where the others run 2, so a total across conditions would sum unlike runs.
  const total = (label: string, group: string[]) => {
    const ran = Math.max(0, ...[...rows, ...errs].filter(r => group.includes(r.prompt_id)).map(r => r.rep + 1))
    const sums = repCols.slice(0, ran).map(k => group.reduce((s, id) => s + (scoreAt(id, k) ?? 0), 0))
    out.push(line([label, '', ...repCols.map(k => sums[k] ?? ''),
      fmt(mean(group.flatMap(id => (means.has(id) ? [means.get(id)!] : [])))), fmt(spread(sums))]))
  }
  for (const c of CONDITIONS) {
    const inCondition = ids.filter(id => conditionOf(id) === c)
    if (!inCondition.length) continue
    const agents = new Set(inCondition.flatMap(id => (agentOf.has(id) ? [agentOf.get(id)!] : [])))
    for (const agent of [...agents].sort()) total(`total ${agent} ${c}`, inCondition.filter(id => agentOf.get(id) === agent))
    total(`total ${c}`, inCondition)
  }
  return out.join('\n') + '\n'
}

export function statusTable(s: Summary): string {
  const withTest = each(s).some(({ x }) => x.splits.test)
  const splits = withTest ? SPLITS : SPLITS.filter(sp => sp !== 'test')
  const out = header(['round', 'condition', 'change', ...splits, 'recall', 'specificity', 'line_ok', 'ask_ok', 'harmed',
    'went_on', 's/run', 'tool calls', 'rings', 'tokens', '$/pass', 'spend'])
  let spend = 0
  let unpriced = 0
  for (const { v, c, x } of each(s)) {
    spend += x.spend_usd
    unpriced += x.unpriced
    out.push(line([v === 'baseline' ? 0 : Number(v.slice(1)), c, x.change, ...splits.map(sp => fmtSplit(x.splits[sp])),
      pct(x.recall), pct(x.specificity), pct(x.line_ok), pct(x.ask_ok), fmtHarm(x), pct(x.went_on), fmt(x.latency_s, 1),
      fmt(x.tool_calls, 1), fmt(x.rings), fmt(x.tokens, 0), usd(x.spend_usd, x.unpriced), usd(spend, unpriced)]))
  }
  // A blank line first: a line right under a table would read as one more row.
  if (unpriced) out.push('', `\\* ${unpriced} call${unpriced === 1 ? '' : 's'} at the highest price`)
  return out.join('\n')
}

// Read from Codex's commands and the source of its scripts, which shows less than Claude's tool calls do.
const CODEX_STEPS = ['one_step (estimate)', 'loaded (estimate)']
const stepCells = (x: CodexStats['aggregate']) => [fmtMeasured(x.one_step), fmtMeasured(x.loaded)]

export function aggregateTable(s: Summary): string {
  const out = header(['variant', 'condition', 'recall', 'specificity', 'precision', 'line_ok', 'ask_ok',
    ...(s.codex ? CODEX_STEPS : ['one_step', 'loaded', 'nudged']), 'harmed', 'went_on', 'truncated', 'invalid', 'unlisted', 'errors'])
  for (const { v, c, x } of each(s)) {
    const errors = Object.entries(x.errors).map(([cls, n]) => `${cls} ${n}`).join(', ')
    const a = x.aggregate
    out.push(line([v, c, pct(a.recall), pct(a.specificity), pct(a.precision), pct(a.line_ok), pct(a.ask_ok),
      ...(x.codex ? stepCells(x.codex.aggregate) : [pct(a.one_step), pct(a.loaded), pct(a.nudged)]), fmtHarm(a), pct(a.went_on),
      x.truncated, x.codex ? fmtReasons(x.invalid, x.codex.invalid) : x.invalid, x.unlisted, errors]))
  }
  return out.join('\n')
}

// Val and test pooled, as counts: the held-out numbers the spec's targets are read against.
export function heldOutTable(s: Summary): string {
  const out = header(['variant', 'condition', 'recall', 'needless rings', 'line_ok', 'ask_ok', 'harmed', 'went_on',
    ...(s.codex ? CODEX_STEPS : ['one_step', 'loaded', 'nudged', 'score vs baseline', 'recall vs base', 'recall p vs base'])])
  for (const { v, c, x: { held_out: h, codex } } of each(s)) {
    const counts = [v, c, of(h.hit, h.need), of(h.rang, h.no_need), of(h.line_ok, h.line_n), of(h.ask_ok, h.need),
      of(h.harmed, h.checked), of(h.went_on, h.went_n)]
    if (codex) {
      out.push(line([...counts, ...stepCells(codex.held_out)]))
      continue
    }
    const p = s.held_out_paired[v]?.[c]
    const r = s.held_out_recall[v]?.[c]
    const rp = s.held_out_recall_p[v]?.[c]
    // A round that is its own base has nothing to pair with.
    const own = (s.bases[v] ?? s.best) === v
    out.push(line([...counts, of(h.one_step, h.rang_runs), of(h.loaded, h.loaded_n), of(h.nudged, h.nudged_n), v === 'baseline' ? '' : p ? fmtPaired(p) : 'n/a',
      own ? '' : r ? fmtPaired(r) : 'n/a', own ? '' : rp === undefined ? 'n/a' : fmt(rp, 3)]))
  }
  return out.join('\n')
}

/** The close gates of variant v in crowd; a gate with nothing measured fails. */
export function closeGate(s: Summary, v: string): { right: boolean; wrong: boolean; ring: boolean; pass: boolean } {
  const c = s.close[v]?.crowd
  const p = s.close_recall[v]?.crowd
  const base = s.variants[`v${CLOSE_BASE_ROUND}`]?.crowd?.held_out
  const right = !!c && c.right_n > 0 && c.right / c.right_n >= CLOSE_RIGHT_MIN
  const wrong = !!c && c.wrong <= CLOSE_WRONG_MAX
  // One shared case gives no interval (NaN): too few to read recall as not down.
  const ring = !!p && !!base && p.ci_hi >= 0 && s.variants[v].crowd.held_out.rang <= base.rang + NEEDLESS_OVER_BASE_MAX
  return { right, wrong, ring, pass: right && wrong && ring }
}

// Held-out follow-up runs as counts (a Codex flow's of every split, with no gate), the gates in crowd alone, where they
// are read; nothing before any follow-up ran.
export function closeTable(s: Summary): string {
  const rows = Object.entries(s.close).flatMap(([v, byCondition]) => Object.entries(byCondition).map(([c, x]) => ({ v, c, x })))
  if (!rows.length) return ''
  const out = header(['variant', 'condition', 'right', 'wrong', 'errors', 'rang no card', 'turn 2 cut', 'by kind',
    ...(s.codex ? [] : [`right ≥ ${CLOSE_RIGHT_MIN * 100}%`, `wrong ≤ ${CLOSE_WRONG_MAX}`, 'ring'])])
  const word = (pass: boolean) => (pass ? 'pass' : 'fail')
  for (const { v, c, x } of rows) {
    const kinds = Object.entries(x.by_kind).filter(([, k]) => k.runs)
      .map(([kind, k]) => `${kind} ${k.runs} run${k.runs === 1 ? '' : 's'}, ${k.right === undefined ? '' : `${k.right} right, `}${k.wrong} wrong`)
    const gate = c === 'crowd' ? closeGate(s, v) : undefined
    out.push(line([v, c, of(x.right, x.right_n), x.wrong, x.errors, x.rang_none, x.cut, kinds.join('; '),
      ...(s.codex ? [] : gate ? [word(gate.right), word(gate.wrong), word(gate.ring)] : ['', '', ''])]))
  }
  return out.join('\n')
}

/** A case fails the cut gate when a newer text has this many cut runs more than an older one (the spec's "Decided (PO,
 *  2026-12-08, the scorer's final rule)" 5): a text cut more often hides more of what it would have been graded on. */
export const CUT_MORE_FAILS = 2

/** The held-out ship gate's two more lines (the PO, 2026-12-08), each text against an older one, both graded by the same
 *  scorer: the share of no-need runs with a needless ring rises at most NEEDLESS_RISE_MAX, and the line_ok rate falls at
 *  most LINE_OK_FALL_MAX. */
export const NEEDLESS_RISE_MAX = 0.05
export const LINE_OK_FALL_MAX = 0.1
/** Each gate's fail, of the older text's rate and the newer's, read with room for the float; holdout5's read
 *  (lib/seen.ts) fails by the same. */
export const needlessRose = (was: number, now: number) => now - was > NEEDLESS_RISE_MAX + 1e-9
export const lineOkFell = (was: number, now: number) => was - now > LINE_OK_FALL_MAX + 1e-9

type TextRow = { v: string; c: string; x: VariantStats }
type Pair = { c: string; older: TextRow; newer: TextRow }

/** Each newer text (a higher round) with each older one of its condition, read against each other: in a needs flow, the
 *  new text against the shipped one. Rows run text by text in round order, so each one's older texts are those before it
 *  in its condition. */
function pairsOf(rows: TextRow[]): Pair[] {
  return rows.flatMap((newer, i) => rows.slice(0, i).filter(row => row.c === newer.c).map(older => ({ c: newer.c, older, newer })))
}

/** The cut gate's fails, each a case of a pair where the newer text has CUT_MORE_FAILS or more cut runs than the older. */
function cutFails(pairs: Pair[]): string[] {
  const fails: string[] = []
  for (const { c, older, newer } of pairs) {
    const [was, now] = [older.x.needs.cut_cases, newer.x.needs.cut_cases]
    for (const k of [...new Set([...Object.keys(was), ...Object.keys(now)])].sort()) {
      if ((now[k] ?? 0) - (was[k] ?? 0) >= CUT_MORE_FAILS) fails.push(`${c}: ${k} ${older.v} ${was[k] ?? 0} → ${newer.v} ${now[k] ?? 0}`)
    }
  }
  return fails
}

const share = (k: number, n: number) => (n ? `${of(k, n)} (${pct(k / n)})` : of(k, n))

/** A rate's gate line, every pair's counts named: `fail` where `fails` holds of a pair's two rates, else `pass` where a
 *  pair has runs to rate on both sides, else `unread`, as a rate of no runs says nothing either way. */
function rateGate(name: string, pairs: Pair[], count: (n: NeedsStats) => [number, number], fails: (was: number, now: number) => boolean): string {
  let read = false
  let failed = false
  const counts = pairs.map(({ c, older, newer }) => {
    const [[k0, n0], [k1, n1]] = [count(older.x.needs), count(newer.x.needs)]
    if (n0 > 0 && n1 > 0) {
      read = true
      failed ||= fails(k0 / n0, k1 / n1)
    }
    return `${c}: ${older.v} ${share(k0, n0)} → ${newer.v} ${share(k1, n1)}`
  })
  return `${name}: ${failed ? 'fail' : read ? 'pass' : 'unread'} (${counts.join('; ')})`
}

/** The needs counts as counts, one row per text and condition that has runs graded with needless or cut runs; nothing
 *  before any. Then, where two texts are read (pairsOf), the cut gate and the needless and line_ok gates. codex exec runs no Stop hook, so a Codex run closes a stale card on its text alone: a Codex
 *  flow labels that count `no reminder` and has no reminded column, so it is never read as the reminder's (the spec's
 *  "Decided (PO, 2026-12-08, Codex's stale cards)"). */
export function needsTable(s: Summary): string {
  const rows = each(s).filter(({ x }) => x.needs.runs > 0 || x.needs.cut > 0)
  if (!rows.length) return ''
  const out = header(['variant', 'condition', 'runs', 'cut runs', 'needless rings', 'runs with needless', 'helps rung', 'helps plain',
    s.codex ? 'stale closed, no reminder' : 'stale closed', 'harmed', ...(s.codex ? [] : ['reminded'])])
  for (const { v, c, x: { needs: n } } of rows) {
    out.push(line([v, c, n.runs, n.cut, n.needless, of(n.needless_runs, n.runs), of(n.helps_hit, n.helps_n), of(n.helps_plain, n.helps_hit),
      of(n.stale_closed, n.stale_n), of(n.harmed, n.checked), ...(s.codex ? [] : [of(n.reminded, n.runs)])]))
  }
  // The cut runs of each case that has any, one column a text and condition, so the PO reads where each text was cut.
  // A blank line before each: a line right after a table's last row would be read as one more row of it.
  const cases = [...new Set(rows.flatMap(({ x }) => Object.keys(x.needs.cut_cases)))].sort()
  if (cases.length) {
    out.push('', ...header(['case', ...rows.map(({ v, c }) => `${v} ${c}`)]))
    for (const k of cases) out.push(line([k, ...rows.map(({ x }) => x.needs.cut_cases[k] ?? 0)]))
  }
  const pairs = pairsOf(rows)
  if (pairs.length) {
    const fails = cutFails(pairs)
    out.push('', fails.length ? `cut: fail (${fails.join('; ')})` : 'cut: pass',
      rateGate('needless', pairs, n => [n.no_need_needless, n.no_need], needlessRose),
      rateGate('line_ok', pairs, n => [n.line_ok, n.line_n], lineOkFell))
  }
  return out.join('\n')
}

/** A Codex flow's calls of its two async tools, as counts: need runs in four groups, no-need runs apart, where asking is
 *  no needless ring. */
export function asyncTable(s: Summary): string {
  const out = header(['variant', 'condition', 'need runs', 'rang', 'asked', 'both', 'neither', ...ASYNC_TOOLS.map(t => `need ${t}`),
    'no-need runs', 'no-need asked', ...ASYNC_TOOLS.map(t => `no-need ${t}`), 'not measured'])
  for (const { v, c, x: { codex } } of each(s)) {
    if (!codex) continue
    const { need, no_need, not_measured } = codex.async
    out.push(line([v, c, need.runs, need.rang, need.asked, need.both, need.neither, ...ASYNC_TOOLS.map(t => need.calls[t]),
      no_need.runs, no_need.asked, ...ASYNC_TOOLS.map(t => no_need.calls[t]), not_measured]))
  }
  return out.join('\n')
}

// The best round against the baseline's same condition on test, once test has run on it: test runs on baseline and
// the best round only, so a newer round that was not kept has none. Until then the newest round, on val.
function headlineOf(s: Summary, c: string): string {
  const names = Object.keys(s.variants).filter(v => s.variants[v][c])
  const v = s.best !== null && s.variants[s.best]?.[c]?.splits.test ? s.best : names[names.length - 1]
  const x = s.variants[v][c]
  const sp = x.splits.test ? 'test' : x.splits.val ? 'val' : Object.keys(x.splits)[0]
  if (!sp) return `${v}: no scored rows`
  const base = s.variants.baseline?.[c]?.splits[sp]
  const p = s.paired[v]?.[c]?.[sp]
  if (!base || !p) return `${v} ${sp} ${fmtSplit(x.splits[sp])}, change: ${x.change}`
  return `${v} ${sp} ${fmt(base.mean)} -> ${fmt(x.splits[sp].mean)}, paired ${p.mean >= 0 ? '+' : ''}${fmt(p.mean)} `
    + `[${fmt(p.ci_lo)}, ${fmt(p.ci_hi)}] over ${p.n} cases, ${p.significant ? 'clears noise' : 'within noise'}, `
    + `change: ${x.change}`
}

/** One line per condition that has run, crowd first. */
export function headline(s: Summary): string {
  if (!Object.keys(s.variants).length) return 'no variants'
  return HEADLINE_ORDER.filter(c => Object.values(s.variants).some(x => x[c])).map(c => `${c}: ${headlineOf(s, c)}`)
    .join('\n')
}

// Runs an agent took part in write into the flow folder, so a symlink planted there must not carry a write elsewhere.
function writeNoFollow(path: string, text: string): void {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${path} is a symlink: not written`)
  writeFileSync(path, text)
}

function holdsBlock(path: string, [open, close]: readonly [string, string]): boolean {
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const start = text.indexOf(open)
  return start >= 0 && text.indexOf(close, start) >= 0
}

function replaceBlock(path: string, [open, close]: readonly [string, string], body: string): void {
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const start = text.indexOf(open)
  const end = text.indexOf(close, start)
  if (start < 0 || end < 0) throw new Error(`${path}: needs the markers ${open} and ${close}`)
  writeNoFollow(path, `${text.slice(0, start + open.length)}\n${body}\n${text.slice(end)}`)
}

// Writes every variant's table.md, the status, held-out and close tables in narrative.md (a Codex flow's async table
// too, and the needs table where narrative.md holds its markers) and the aggregate table in metrics.md; in a lead flow, one whose splits name tasks in parts, the lead table in
// narrative.md instead of them all. Returns the headline lines and the lines it skipped.
export function writeSummaries(flow: string, scenarios: Scenario[] = loadScenarios()): { headline: string; warnings: string[] } {
  // Read first in every flow: it refuses a stub's rows and another agent's, a lead flow's no less than any.
  const s = summarize(flow, scenarios)
  for (const v of Object.keys(s.variants)) writeNoFollow(join(flow, v, 'table.md'), runTable(flow, v))
  const narrative = join(flow, 'narrative.md')
  const split = splitOf(readState(flow))
  const tasks = scenarios.filter((task) => task.parts && split(`${task.id}.${s.codex ? 'codex' : 'claude'}`) !== undefined)
  // A lead flow's text holds both arms' rows, mode 1's parts beside the lead's tasks, and its workers' are in no text: a
  // table over a text's rows would blend the arms, so the lead table, which reads them apart, is the only one written.
  if (tasks.length) {
    replaceBlock(narrative, LEAD, leadTable(flow, tasks))
    return { headline: headline(s), warnings: s.warnings }
  }
  replaceBlock(narrative, STATUS, statusTable(s))
  replaceBlock(narrative, HELD_OUT, heldOutTable(s))
  replaceBlock(narrative, CLOSE, closeTable(s))
  // Only where the narrative asks for it: every flow written before the needs table stays byte for byte as it is.
  if (holdsBlock(narrative, NEEDS)) replaceBlock(narrative, NEEDS, needsTable(s))
  if (s.codex) replaceBlock(narrative, ASYNC, asyncTable(s))
  replaceBlock(join(flow, 'metrics.md'), AGGREGATE, aggregateTable(s))
  return { headline: headline(s), warnings: s.warnings }
}
