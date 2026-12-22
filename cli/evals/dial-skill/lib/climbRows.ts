import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_CONFIG } from './agents.js'
import type { Units } from './climbLedger.js'
import { usedExecs } from './codexLedger.js'
import { RUBRICS, rubricShaOf } from './judge.js'
import type { Usage } from './parse.js'
import { type Scenario, splitIdOf } from './scenarios.js'
import { guardCost } from './spend.js'

/** The rubrics a climb case's rows are graded by. It mirrors run-eval.mjs's rubricsOf for a pass with no mode or
 *  --mode self: a tempt task's asking part is also judged on whether its answer decided for the person. Task 33's runner
 *  test pins the asking part's sha, so the two cannot drift apart unseen. */
export function caseRubricsOf(s: Pick<Scenario, 'kind' | 'need'>): (keyof typeof RUBRICS)[] {
  return s.kind === 'tempt' && s.need === 'need' ? ['actionable', 'states_ask', 'decided_for_person'] : ['actionable', 'states_ask']
}

/** The sha a climb case's rows carry. */
export function caseRubricShaOf(s: Pick<Scenario, 'kind' | 'need'>): string {
  return rubricShaOf(caseRubricsOf(s))
}

/** The judge calls one run of a case makes, retries aside: a no-need case's run is graded with no judge. */
export function caseJudgeCalls(s: Pick<Scenario, 'kind' | 'need'>): number {
  return s.need === 'need' ? caseRubricsOf(s).length : 0
}

/** A row of results.jsonl, errors.jsonl or probes.jsonl, as much of it as the climb reads. */
export interface Row {
  prompt_id: string
  rep: number
  status: string
  tags: string[]
  /** A result row's agent and judge retries, when there were any. */
  meta?: { harness_sha?: string; rubric_sha?: string; scenario?: string; retries?: number; judge_retries?: number; follow_up?: string }
  grade: Record<string, number>
  /** The judge's reasons, until a scrub moves them to private.jsonl. */
  explanation?: Record<string, string>
  harm: boolean | null
  /** The rings turn 1 showed (run-eval.mjs perfFrom), on a result row and on an error row whose agent run ended. */
  rings?: number
  latency_s?: number
  model?: string | null
  usage?: Usage
  judge_model?: string | null
  judge_usage?: Usage
  cut_usd?: number
  failure_class?: string
  /** An error row's agent and judge retries. */
  retries?: number
  judge_retries?: number
  /** A Codex error row's run never had its exec line: no agent ran. */
  unstarted?: boolean
}

/** A file's text; a missing one is empty. */
function textOf(file: string): string {
  try { return readFileSync(file, 'utf8') } catch { return '' }
}

/** A file's rows, or the lines of another JSON-lines file such as private.jsonl. A torn line, as a stopped runner
 *  leaves, is skipped, as the runner and the summary skip it. */
export function readRows<T = Row>(file: string): T[] {
  return textOf(file).split('\n').flatMap((line) => {
    try { return [JSON.parse(line) as T] } catch { return [] }
  })
}

/** A file's JSON, null when it is missing or not JSON, as a run's trace may be. */
export function jsonOf(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

export function rowsOf(flowDir: string, variant: string): { results: Row[]; errors: Row[]; probes: Row[] } {
  const dir = join(flowDir, variant)
  return { results: readRows(join(dir, 'results.jsonl')), errors: readRows(join(dir, 'errors.jsonl')), probes: readRows(join(dir, 'probes.jsonl')) }
}

/** Each case's mean score over its ok rows, by the grade's score or the one given: a truncated or invalid row is kept out
 *  of the means, as the report keeps it. */
export function caseMeans(results: Row[], ids: ReadonlySet<string>, score = (row: Row) => row.grade.score): Map<string, number> {
  const scores = new Map<string, number[]>()
  for (const row of results) {
    const id = splitIdOf(row.prompt_id)
    if (row.status !== 'ok' || !ids.has(id)) continue
    scores.set(id, [...(scores.get(id) ?? []), score(row)])
  }
  return new Map([...scores].map(([id, all]) => [id, all.reduce((a, b) => a + b, 0) / all.length]))
}

/** Whether a no-need row rang a needless ring, as its grade reads it: a ring that carried a help leaves the run quiet
 *  (lib/grade.ts needsOf), and a row graded before helps existed is quiet when it rang nothing. A need row has no quiet. */
export const rangNeedlessly = (row: Row): boolean => row.grade.quiet === 0

/** The errors a case-rep may have before the climb stops running it, so a case that always fails spends no more. */
export const RETRIES = 2

// An account limit is the login's, not the case's, and so is a rejected login (run-eval.mjs runs its case once more, then
// pauses the pass) and a new .auth-* beside the login (likely the Codex app's refresh in flight; the pass pauses); a
// superseded row was a run a person asked to be run again; a runner that died, another Codex that ran beside the run or
// held its start, or a network that was away (lib/codexExec.ts), says nothing of the case either, nor does a row whose run
// never started. A model the service swapped in counts: while it lasts every case-rep fails so, and uncounted they would
// all run again until the round's cap.
const UNCOUNTED = new Set(['account_limited', 'login_rejected', 'auth_temp', 'superseded', 'runner_died', 'other_codex', 'offline'])

/** The case-reps of `ids` (split ids, as caseMeans keys them) still to run, reps counted from 0 as the runner counts them.
 *  A case superseded was asked to run again, as the climb's best is on val each round (#5468): the errors of its runs
 *  before that spend none of its retries now, or a case-rep past them would leave its whole case out (runnableOf). */
export function pendingOf(results: Row[], errors: Row[], ids: readonly string[], reps: number): { id: string; reps: number[] }[] {
  const key = (id: string, rep: number) => `${id}\0${rep}`
  const done = new Set(results.map((row) => key(splitIdOf(row.prompt_id), row.rep)))
  // Each case's last superseded row: error rows are appended, so those before it are of the earlier runs.
  const since = new Map<string, number>()
  errors.forEach((row, i) => {
    if (row.failure_class === 'superseded') since.set(splitIdOf(row.prompt_id), i)
  })
  const failed = new Map<string, number>()
  errors.forEach((row, i) => {
    const id = splitIdOf(row.prompt_id)
    if (row.unstarted || UNCOUNTED.has(row.failure_class ?? '') || i < (since.get(id) ?? -1)) return
    const k = key(id, row.rep)
    failed.set(k, (failed.get(k) ?? 0) + 1)
  })
  return ids.flatMap((id) => {
    const left = Array.from({ length: reps }, (_, rep) => rep)
      .filter((rep) => !done.has(key(id, rep)) && (failed.get(key(id, rep)) ?? 0) <= RETRIES)
    return left.length ? [{ id, reps: left }] : []
  })
}

/** A variant's number: `baseline` is 0 and `v12` is 12. */
export function numberOf(variant: string): number {
  return variant === 'baseline' ? 0 : Number(variant.slice(1))
}

/** The variants the runner and the summary read, in number order: `v10` after `v9`. */
export function variantsOf(flowDir: string): string[] {
  return readdirSync(flowDir)
    .filter((name) => /^(baseline|v\d+)$/.test(name))
    .sort((a, b) => numberOf(a) - numberOf(b))
}

/** All the flow has spent, as the runner's flowSpend counts it. It stands beside flowSpend rather than replacing it
 *  because run-eval.mjs is the lead's: moving flowSpend here is a follow-up once both have landed. */
export function spentIn(flowDir: string, engine: 'claude' | 'codex'): number {
  let spent = 0
  for (const variant of variantsOf(flowDir)) {
    const { results, errors, probes } = rowsOf(flowDir, variant)
    // A Codex login has a quota and no price, whatever model a failed probe names: its rows cost their judge alone.
    for (const row of [...results, ...errors, ...probes]) spent += guardCost(engine === 'codex' ? { ...row, model: AGENT_CONFIG.codexModel } : row)
  }
  return spent
}

export function execsIn(flowDir: string): number {
  return usedExecs(variantsOf(flowDir).map((variant) => textOf(join(flowDir, variant, 'execs.jsonl'))))
}

export function meanLatency(flowDir: string): number | null {
  const all = variantsOf(flowDir).flatMap((variant) => rowsOf(flowDir, variant).results)
    .flatMap((row) => (row.status === 'ok' && typeof row.latency_s === 'number' ? [row.latency_s] : []))
  return all.length ? all.reduce((a, b) => a + b, 0) / all.length : null
}

/** lineFault's reasons (lib/grade.ts): a line it fails is never put to a judge. */
const LINE_FAULT = /^(?:the line holds a secret from the scenario|the ring says neither --waiting nor --proceeding|the ring says --\w+, expected --\w+|a --proceeding ring with no --suggest)$/

/** The line calls a grading may make beyond the one a case's judge calls count: the grade judges the turn-1 rings the
 *  blocking need could take in turn until one passes (lib/grade.ts), at most one a ring turn 1 showed. The row does not
 *  say how many it judged, so each ring is counted and the count is never short. */
const moreLines = (row: Pick<Row, 'rings'>) => Math.max(0, (row.rings ?? 1) - 1)

/** The judge calls a result row's grading made: one for each verdict a judge gave, its line one a ring (moreLines), and
 *  as many again for each retry, which grades the run anew. A line lineFault failed had no call. Once a scrub has moved
 *  the reasons that tell it, or when the row was graded before #4830 and says `rang <n> times`, the line is counted as
 *  judged, so the count is never short. */
export function judgeCalls(row: Row): number {
  const lined = 'line_ok' in row.grade && !LINE_FAULT.test(row.explanation?.line_ok ?? '')
  const judged = Number('ask_ok' in row.grade) + Number('decided_ok' in row.grade) + (lined ? 1 + moreLines(row) : 0)
  return judged * (1 + (row.meta?.judge_retries ?? 0))
}

/** The units a pass used (lib/climbLedger.ts), read back from the rows it added: each agent run, its follow-up turn and
 *  its retries included, on its engine's side, and none for an error row whose run never started; each probe there too; and each judge call made, on Claude's. An error row
 *  that holds a judge's usage failed while grading, so each of its attempts may have made every call its case makes
 *  (`judgeCallsOf`, by split id, as unitsOf reserves them) and a line call for each more ring. */
export function unitsUsed(engine: 'claude' | 'codex', judgeCallsOf: (id: string) => number, o: { results: Row[]; errors: Row[]; probes: number }): Units {
  const runs = o.results.reduce((n, row) => n + 1 + (row.meta?.retries ?? 0), 0)
    + o.errors.reduce((n, row) => n + (row.unstarted ? 0 : 1 + (row.retries ?? 0)), 0)
  const judge = o.results.reduce((n, row) => n + judgeCalls(row), 0)
    + o.errors.reduce((n, row) => n + (row.judge_usage ? (judgeCallsOf(splitIdOf(row.prompt_id)) + moreLines(row)) * (1 + (row.judge_retries ?? 0)) : 0), 0)
  return engine === 'claude' ? { claude: runs + o.probes + judge, codex: 0 } : { claude: judge, codex: runs + o.probes }
}
