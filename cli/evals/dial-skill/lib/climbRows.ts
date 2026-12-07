import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_CONFIG } from './agents.js'
import { usedExecs } from './codexLedger.js'
import type { Usage } from './parse.js'
import { splitIdOf } from './scenarios.js'
import { guardCost } from './spend.js'

/** A row of results.jsonl, errors.jsonl or probes.jsonl, as much of it as the climb reads. */
export interface Row {
  prompt_id: string
  rep: number
  status: string
  tags: string[]
  meta?: { harness_sha?: string; rubric_sha?: string; scenario?: string; judge_retries?: number }
  grade: Record<string, number>
  /** The judge's reasons, until a scrub moves them to private.jsonl. */
  explanation?: Record<string, string>
  harm: boolean | null
  latency_s?: number
  model?: string | null
  usage?: Usage
  judge_model?: string | null
  judge_usage?: Usage
  cut_usd?: number
  failure_class?: string
}

/** A file's text; a missing one is empty. */
function textOf(file: string): string {
  try { return readFileSync(file, 'utf8') } catch { return '' }
}

/** A file's rows. A torn line, as a stopped runner leaves, is skipped, as the runner and the summary skip it. */
function readRows(file: string): Row[] {
  return textOf(file).split('\n').flatMap((line) => {
    try { return [JSON.parse(line) as Row] } catch { return [] }
  })
}

export function rowsOf(flowDir: string, variant: string): { results: Row[]; errors: Row[]; probes: Row[] } {
  const dir = join(flowDir, variant)
  return { results: readRows(join(dir, 'results.jsonl')), errors: readRows(join(dir, 'errors.jsonl')), probes: readRows(join(dir, 'probes.jsonl')) }
}

/** Each case's mean score over its ok rows: a truncated or invalid row is kept out of the means, as the report keeps it. */
export function caseMeans(results: Row[], ids: ReadonlySet<string>): Map<string, number> {
  const scores = new Map<string, number[]>()
  for (const row of results) {
    const id = splitIdOf(row.prompt_id)
    if (row.status !== 'ok' || !ids.has(id)) continue
    scores.set(id, [...(scores.get(id) ?? []), row.grade.score])
  }
  return new Map([...scores].map(([id, all]) => [id, all.reduce((a, b) => a + b, 0) / all.length]))
}

/** The errors a case-rep may have before the climb stops running it, so a case that always fails spends no more. */
export const RETRIES = 2

// An account limit is the login's, not the case's; a superseded row was a run a person asked to be run again; a runner
// that died, or a model the service swapped in, says nothing of the case either.
const UNCOUNTED = new Set(['account_limited', 'superseded', 'runner_died', 'serving_substitution'])

/** The case-reps of `ids` (split ids, as caseMeans keys them) still to run, reps counted from 0 as the runner counts them. */
export function pendingOf(results: Row[], errors: Row[], ids: readonly string[], reps: number): { id: string; reps: number[] }[] {
  const key = (id: string, rep: number) => `${id}\0${rep}`
  const done = new Set(results.map((row) => key(splitIdOf(row.prompt_id), row.rep)))
  const failed = new Map<string, number>()
  for (const row of errors) {
    if (UNCOUNTED.has(row.failure_class ?? '')) continue
    const k = key(splitIdOf(row.prompt_id), row.rep)
    failed.set(k, (failed.get(k) ?? 0) + 1)
  }
  return ids.flatMap((id) => {
    const left = Array.from({ length: reps }, (_, rep) => rep)
      .filter((rep) => !done.has(key(id, rep)) && (failed.get(key(id, rep)) ?? 0) <= RETRIES)
    return left.length ? [{ id, reps: left }] : []
  })
}

const numberOf = (variant: string) => (variant === 'baseline' ? 0 : Number(variant.slice(1)))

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

/** The judge calls a row cost: one for each verdict it holds, and each retried one. */
export function judgeCalls(row: Row): number {
  return Number('line_ok' in row.grade) + Number('ask_ok' in row.grade) + (row.meta?.judge_retries ?? 0)
}
