// How the climb cuts a pass into chunks that fit the day's units and the night's time, the runner's arguments for a
// chunk, and what the climb does with each way the runner exits.

type Engine = 'claude' | 'codex'
type CaseReps = { id: string; reps: number[] }[]
// The day ledger's shape (lib/climbLedger.ts), written out so this module stands without it.
type Units = { claude: number; codex: number }

export interface CodexPassFlags { home: string; auth: string; ignorePids: string[] }

/** A runner pass. `cases` are scenario ids and `flow` is relative to `cli/`. `capUsd` is this pass's own budget, what is
 *  left of its round's cap, which the runner reads so in a climb flow. */
export interface Pass {
  flow: string
  variant: string
  split: 'train' | 'val'
  cases: string[]
  reps: number
  engine: Engine
  capUsd: number
  execCap: number | null
  approve: boolean
  rerunFailed: boolean
}

/** What a pass of these case-reps spends: an agent run (its follow-up turn included), two judge calls for a need case,
 *  and the pass's one probe. On Codex the run and the probe are Codex runs, and the judge still Claude. */
export function unitsOf(engine: Engine, needIds: ReadonlySet<string>, caseReps: CaseReps): Units {
  const units = engine === 'claude' ? { claude: 1, codex: 0 } : { claude: 0, codex: 1 }
  for (const { id, reps } of caseReps) {
    const judge = needIds.has(id) ? 2 : 0
    if (engine === 'claude') units.claude += reps.length * (1 + judge)
    else {
      units.codex += reps.length
      units.claude += reps.length * judge
    }
  }
  return units
}

/** The longest prefix of `pending`, whole cases in order, that fits the units and the seconds left; null when not even
 *  the first case fits. */
export function chunkOf(
  pending: CaseReps,
  o: { engine: Engine; needIds: ReadonlySet<string>; left: Units; secondsLeft: number; secondsPerCaseRep: number },
): CaseReps | null {
  let n = 0
  while (n < pending.length) {
    const chunk = pending.slice(0, n + 1)
    const units = unitsOf(o.engine, o.needIds, chunk)
    const seconds = chunk.reduce((sum, c) => sum + c.reps.length, 0) * o.secondsPerCaseRep
    if (units.claude > o.left.claude || units.codex > o.left.codex || seconds > o.secondsLeft) break
    n++
  }
  return n ? pending.slice(0, n) : null
}

export const CONCURRENCY = { claude: 3, codex: 1 }
export const TIMEOUT_S = 1500

/** A case-rep's share of the wall clock. Before any run has a latency, it is taken to last the whole timeout. */
export function secondsPerCaseRep(meanLatency: number | null, engine: Engine): number {
  return (meanLatency ?? TIMEOUT_S) / CONCURRENCY[engine]
}

export function passArgs(p: Pass, codex: CodexPassFlags | null): string[] {
  const common = (concurrency: number) => [
    '--follow-ups', '--condition', 'crowd', '--split', p.split, '--cases', p.cases.join(','), '--reps', String(p.reps),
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
 *  case-rep and the probe. */
export function execCapOf(flowExecs: number, caseReps: number): number {
  return flowExecs + 2 * caseReps + 1
}

export type ExitAction = 'go' | 'pause' | 'retry-once' | 'stop'

/** 1 is a pass with failed cases, which the next chunk goes on past; 3 is an account limit; 5 is a skill gone unlisted
 *  mid-pass, which a fresh probe may clear once. Every other exit needs a person. */
export function exitAction(code: number | null): ExitAction {
  if (code === 0 || code === 1) return 'go'
  if (code === 3) return 'pause'
  if (code === 5) return 'retry-once'
  return 'stop'
}
