// How the climb cuts a pass into chunks that fit the time left of the window, the runner's arguments for a chunk, and
// what the climb does with each way the runner exits.
import type { Units } from './climbLedger.js'
import { PROBE_TIMEOUT_MS } from './probe.js'

export type Engine = 'claude' | 'codex'
type CaseReps = { id: string; reps: number[] }[]

export interface CodexPassFlags { home: string; auth: string; ignorePids: string[] }

/** A runner pass. `cases` are scenario ids and `flow` is relative to `cli/`. `capUsd` is this pass's own budget, what is
 *  left of its round's cap, which the runner reads so in a climb flow. A tempt pass has no split and runs in `self`
 *  mode, its `cases` the ids of tasks in parts. */
export interface Pass {
  flow: string
  variant: string
  split: 'train' | 'val' | null
  mode: 'self' | null
  cases: string[]
  reps: number
  engine: Engine
  capUsd: number
  execCap: number | null
  approve: boolean
  rerunFailed: boolean
}

/** What a pass of these case-reps spends: an agent run (its follow-up turn included), the judge calls its case makes,
 *  and the pass's one probe. On Codex the run and the probe are Codex runs, and the judge still Claude. */
export function unitsOf(engine: Engine, judgeCallsOf: (id: string) => number, caseReps: CaseReps): Units {
  const units = engine === 'claude' ? { claude: 1, codex: 0 } : { claude: 0, codex: 1 }
  for (const { id, reps } of caseReps) {
    const judge = judgeCallsOf(id)
    if (engine === 'claude') units.claude += reps.length * (1 + judge)
    else {
      units.codex += reps.length
      units.claude += reps.length * judge
    }
  }
  return units
}

/** The longest prefix of `pending`, whole cases in order, that fits the seconds left; null when not even the first case
 *  fits. `latency` is the flow's mean, null before any run has one. */
export function chunkOf(
  pending: CaseReps,
  o: { engine: Engine; secondsLeft: number; latency: number | null },
): CaseReps | null {
  let n = 0
  while (n < pending.length) {
    const chunk = pending.slice(0, n + 1)
    const seconds = chunkSeconds(chunk.reduce((sum, c) => sum + c.reps.length, 0), o.latency, o.engine)
    if (seconds > o.secondsLeft) break
    n++
  }
  return n ? pending.slice(0, n) : null
}

/** As `chunkOf`, but whole tasks: `--cases` names a task and the runner then runs every part of it, so a chunk holds
 *  all of a task's pending parts or none. Tasks go in the order their first part comes in `pending`. */
export function taskChunkOf(
  pending: CaseReps,
  taskOf: (id: string) => string,
  o: { engine: Engine; secondsLeft: number; latency: number | null },
): CaseReps | null {
  const tasks = [...new Set(pending.map(({ id }) => taskOf(id)))]
  let chunk: CaseReps | null = null
  for (let n = 1; n <= tasks.length; n++) {
    const taken = new Set(tasks.slice(0, n))
    const parts = pending.filter(({ id }) => taken.has(taskOf(id)))
    if (chunkSeconds(parts.reduce((sum, c) => sum + c.reps.length, 0), o.latency, o.engine) > o.secondsLeft) break
    chunk = parts
  }
  return chunk
}

const CONCURRENCY = { claude: 3, codex: 1 }
const TIMEOUT_S = 1500
// A mean over a few quick rows would plan a chunk the slower cases do not fit.
const LATENCY_FLOOR_S = 300
// A row's latency is its agent's alone: a need case's two judge calls come after it.
const JUDGE_MARGIN_S = 120

/** A chunk's wall clock: its probe, then its case-reps in waves of the engine's concurrency, each wave as long as one
 *  case-rep and its judge. Before any run has a latency, a case-rep takes its whole timeout, which holds its judge. */
function chunkSeconds(caseReps: number, latency: number | null, engine: Engine): number {
  const wave = latency === null ? TIMEOUT_S : Math.max(latency, LATENCY_FLOOR_S) + JUDGE_MARGIN_S
  return PROBE_TIMEOUT_MS / 1000 + Math.ceil(caseReps / CONCURRENCY[engine]) * wave
}

export function passArgs(p: Pass, codex: CodexPassFlags | null): string[] {
  const common = (concurrency: number) => [
    '--follow-ups', '--condition', 'crowd', ...(p.split ? ['--split', p.split] : []), '--cases', p.cases.join(','),
    ...(p.mode ? ['--mode', p.mode] : []), '--reps', String(p.reps),
    '--concurrency', String(concurrency), '--timeout-s', String(TIMEOUT_S), '--spend-cap-usd', p.capUsd.toFixed(2),
    ...(p.approve ? ['--approve-harness'] : []),
  ]
  if (p.engine === 'claude') return ['--flow', p.flow, '--variant', p.variant, ...common(CONCURRENCY.claude)]
  if (!codex) throw new Error(`a Codex pass of ${p.flow} needs its Codex home and login`)
  return [
    '--flow', p.flow, '--variant', p.variant, '--agents', 'codex', ...common(CONCURRENCY.codex),
    '--codex-exec-cap', String(p.execCap), '--codex-home', codex.home, '--codex-auth', codex.auth,
    ...codex.ignorePids.flatMap((pid) => ['--codex-ignore-pid', pid]),
    ...(p.rerunFailed ? ['--rerun-failed'] : []),
  ]
}

/** The runner's exec cap counts every exec the flow ever made, so a chunk's cap is those plus its own: two turns a
 *  case-rep and the probe. A run once more after a rejected login is in none of them: it has room of its own beyond the cap
 *  (lib/codexLedger.ts), which `execsIn` does not count either. */
export function execCapOf(flowExecs: number, caseReps: number): number {
  return flowExecs + 2 * caseReps + 1
}

export type ExitAction = 'go' | 'pause' | 'retry-once' | 'refused' | 'stop'

/** 1 is a pass with failed cases, which the next chunk goes on past; 2 is a refusal before anything ran (no session
 *  profile, a harness to approve), which a person sets right and a rerun tries again; 3 is an account limit; 5 is a
 *  skill gone unlisted mid-pass, which a fresh probe may clear once. Every other exit needs a person. */
export function exitAction(code: number | string): ExitAction {
  if (code === 0 || code === 1) return 'go'
  if (code === 2) return 'refused'
  if (code === 3) return 'pause'
  if (code === 5) return 'retry-once'
  return 'stop'
}
