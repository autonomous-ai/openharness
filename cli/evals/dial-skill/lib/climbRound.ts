/** The climb's round driver: round 0, the audit gate, then each round's propose, screen, harm gate, validate and keep,
 *  under the flow's window and the round's spend cap. Every step is read back from the state and the rows, so a
 *  climb stopped anywhere goes on where it stopped. */
import { randomUUID } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, hostname, userInfo } from 'node:os'
import { join } from 'node:path'
import { type Clock, inWindow, nextWindowStart, resumeAfterLimit, windowEnd } from './climbClock.js'
import { type ClimbRecord, climbSettings, HOOK_FILES, readState, type Round, stopAnswers, stopTextOf, writeClimb } from './climbFlows.js'
import { handoffOf } from './climbHandoff.js'
import { keepOf, screenTop, valStats, winnerOf } from './climbKeep.js'
import { reserve, settle } from './climbLedger.js'
import { chunkOf, type Engine, execCapOf, exitAction, type Pass, taskChunkOf, unitsOf } from './climbPlan.js'
import { type Candidate, candidateFault, type Proposal, type Staged, trainTerms } from './climbPropose.js'
import { EXTRA_MARGIN, extraFault, type RingCounts, ringCounts, trainIdsOf } from './climbRings.js'
import { caseJudgeCalls, caseMeans, execsIn, meanLatency, pendingOf, readRows, type Row, rowsOf, spentIn, unitsUsed } from './climbRows.js'
import { BASE_GATE_REPS, baseLevel, type BaseLevel, gateFault, GATE_REPS, readingsOf, type TemptTask, temptOf, withParts } from './climbTempt.js'
import { rowFault, scrubFlow, supersedeFlow, type Who } from './flow-rows.js'
import type { Usage } from './parse.js'
import { caseId, type Scenario, splitIdOf } from './scenarios.js'
import { guardCost, JUDGE_RESERVE_USD, RUN_RESERVE_USD } from './spend.js'
import { skillNameOf } from './stage.js'
import { writeSummaries } from './summarize.js'

export const ROUND_CAP_USD = { claude: 600, codex: 100 } as const
export const MAX_ROUNDS = 10
export const STALL_ROUNDS = 2
export const STUCK_ROUNDS = 3
export const STUCK = 'the proposer is stuck: three rounds with every candidate faulted'
export const SCREEN_REPS = 1
export const VAL_REPS = 4
export const WAITING_FOR_AUDIT = 'the judge audit does not stand yet; the next round proposes once it does'
export const REFUSED = 'the runner refused a pass (exit 2); run the climb again once what it said is fixed'

// The proposer's schema asks for exactly this many.
const CANDIDATES = 4

/** The cases a variant runs in its turn when a round's variants take turns (#5468, 2026-12-16: passes run one after
 *  another met unequal conditions when the service changed under them). A turn of a few minutes; one case a call would
 *  add a probe to each call, about an hour a round. */
const INTERLEAVE_CASES = 4

/** A pass Codex stopped because the network was away (lib/codexExec.ts): it comes back in minutes, not a limit's hours. */
const OFFLINE_PAUSE_MIN = 15

/** The probe failures a skill's text decides (lib/probe.ts's probeFailure): how its listing came out. Any other, a
 *  timeout, an error, a hook's start line or a Codex home's layer, would fail every candidate and the best alike. */
const LISTING_FAULT = /^(?:dial \S+, expected \S+|\d+ crowd skills? cut|listing over [\d,]+ characters)$/

/** The two faults a pass finds, of a candidate that was run. Every other fault is found at proposal. */
const PROBE_FAULT = 'probe: '
const UNLISTED = 'unlisted'

/** A round whose every candidate was faulted at proposal ran none, so it tried nothing (Decision 21: flow-climb's rounds
 *  2 and 3, all 8 candidates naming a train case's vendor, stopped the climb as two rounds with no new best). */
const triedNothing = (r: Round): boolean =>
  r.candidates.every(({ fault }) => fault !== null && fault !== UNLISTED && !fault.startsWith(PROBE_FAULT))

export interface ClimbDeps {
  clock: Clock
  /** The runner's exit code, or the signal that ended it. */
  runPass(p: Pass): Promise<number | string>
  /** `name` is the skill's, of the best's text. */
  propose(input: string, name: string): Promise<Proposal>
  auditStands(): boolean
  ledgerFile: string
  log(line: string): void
}

/** `flow` is relative to `cliDir`, where the runner runs. */
export interface ClimbRun { cliDir: string; flow: string; scenarios: Scenario[]; approve: boolean }

/** Why the climb returned. `waiting`: nothing was recorded as a stop, so the next run goes on from here. */
type Outcome = { at: string; why: string; waiting: boolean }

interface Ctx {
  run: ClimbRun
  deps: ClimbDeps
  engine: Engine
  outer: string
  val: string
  valFlow: string
  trainIds: string[]
  // The train ids of need cases, which the turn-1 bound reads; the tempt parts are not train ids.
  trainNeedIds: Set<string>
  valIds: string[]
  // climb.tempt's tasks, run part by part in train beside trainIds.
  tempt: TemptTask[]
  // The scenarios and every tempt part, so a part's case id finds its scenario.
  scenarios: Scenario[]
  // A pass's units read each case's own judge calls.
  judgeCallsOf: (id: string) => number
  // The flows whose first pass of this process has gone: only that one carries --approve-harness, and only before the
  // climb first waits, as the person approved the harness as it was when they started the climb.
  approved: Set<string>
  waited: boolean
}

export async function climb(run: ClimbRun, deps: ClimbDeps): Promise<Outcome> {
  const outer = join(run.cliDir, run.flow)
  const state = readState(outer)
  const engine: Engine = state.engine === 'codex' ? 'codex' : 'claude'
  const record = state.climb as ClimbRecord
  const valFlow = record.val!
  const val = join(run.cliDir, valFlow)
  const tempt = temptOf(record.tempt ?? [], run.scenarios)
  const scenarios = withParts(run.scenarios, tempt)
  const judgeCalls = new Map(scenarios.map((s) => [caseId(s.id, engine), caseJudgeCalls(s)]))
  const ctx: Ctx = {
    run, deps, engine, outer, val, valFlow, trainIds: state.train_ids, trainNeedIds: trainIdsOf(state.train_ids, run.scenarios, 'need'),
    valIds: readState(val).val_ids, tempt, scenarios,
    judgeCallsOf: (id) => judgeCalls.get(id) ?? 0, approved: new Set(), waited: false,
  }
  for (;;) {
    const c = climbOf(ctx)
    if (c.stopped) return { ...c.stopped, waiting: false }
    if (c.paused_until) {
      await waitOut(ctx, new Date(c.paused_until))
      continue
    }
    const rounds = c.rounds ?? []
    const last = rounds.at(-1)
    if (last && last.ended_at === null) {
      const out = await roundStep(ctx, c.best ?? 'baseline', last, c.seed ?? '')
      if (out) return out
    } else if (last && !last.narrated) {
      narrate(ctx, last)
    } else {
      // A round that tried nothing is no round with no new best: the two-round stop skips it.
      const tried = rounds.filter((r) => !triedNothing(r))
      const stalled = tried.length >= STALL_ROUNDS && tried.slice(-STALL_ROUNDS).every((r) => r.best_after === r.best_before)
      const stuck = rounds.length >= STUCK_ROUNDS && rounds.slice(-STUCK_ROUNDS).every(triedNothing)
      if (rounds.length >= MAX_ROUNDS) return stop(ctx, 'ten rounds')
      if (stuck) return stop(ctx, STUCK)
      if (stalled) return stop(ctx, 'two rounds with no new best')
      startRound(ctx, rounds.length + 1, c.best ?? 'baseline')
    }
  }
}

/** Moves an unfinished round on by one step; an outcome when the climb returns, null when the state moved and is to
 *  be read again. */
async function roundStep(ctx: Ctx, best: string, round: Round, seed: string): Promise<Outcome | null> {
  const { deps } = ctx
  // Round 0: the proposer and the audit read the shipped base's train rows, and they count in round 1's caps.
  if (round.round === 1 && best === 'baseline') {
    const out = await trainPasses(ctx, ['baseline'])
    if (out) return out
  }
  // The gate's base: in round 1, round 0's, before the audit gate and in round 1's caps. Read at each step, so no round
  // gates against a base it has not read.
  const gated = await baseGate(ctx)
  if (!Array.isArray(gated)) return gated
  // The turn-1 bound's base, read as the gate's is: a need row it cannot read is not shown to ring no extra ring.
  const baseRings = ringsOf(ctx, 'baseline')
  if (baseRings.unread.length) return stop(ctx, `turn-1 rings not read on ${baseRings.unread[0]} of the base`)
  if (!round.candidates.length) {
    if (!deps.auditStands()) {
      return { at: deps.clock.now().toISOString(), why: WAITING_FOR_AUDIT, waiting: true }
    }
    return proposeRound(ctx, best, round)
  }

  const screen = await trainPasses(ctx, round.candidates.filter(({ fault }) => fault === null).map(({ variant }) => variant))
  if (screen) return screen
  // The gate walks the faultless candidates in screen order until two pass, which go on: the same two as gating every
  // candidate, with fewer 8-rep runs. Its order is read afresh, as a screen pass may have found a candidate at fault.
  const base = rowsOf(ctx.outer, 'baseline').results
  const top: string[] = []
  for (const variant of screenTop(trainMeans(ctx), Infinity)) {
    if (top.length === 2) break
    const out = await gate(ctx, variant, gated, base, baseRings)
    if (out) return out
    const { fault, gate: failed } = candidateOf(ctx, variant)!
    if (fault === null && failed === null) top.push(variant)
  }
  // The best runs on val beside the candidates in every round (#5468): its rows of an earlier round met other conditions.
  // They are superseded at the round's val start, which the record marks by its screened candidates, so a restart
  // supersedes none of this round's. A round with no candidate to compare reads the best's rows as they are.
  if (top.length && !currentRound(ctx).candidates.some(({ screened }) => screened)) {
    for (const id of ctx.valIds) supersedeFlow(ctx.val, best, scenarioOf(id))
  }
  // Read again: a gate call may have found a candidate at fault.
  const means = trainMeans(ctx)
  setRound(ctx, { candidates: currentRound(ctx).candidates.map((cand, i) => ({ ...cand, train_mean: means[i].mean, screened: top.includes(cand.variant) })) })

  for (const variant of [best, ...top]) {
    mkdirSync(join(ctx.val, variant), { recursive: true })
    // A Claude candidate's hooks carry its Stop text, which val must run with its SKILL.md.
    for (const name of ['SKILL.md', ...HOOK_FILES.filter((file) => existsSync(join(ctx.outer, variant, file)))]) {
      copyFileSync(join(ctx.outer, variant, name), join(ctx.val, variant, name))
    }
  }
  const validated = await inTurns(ctx, [best, ...top], { split: 'val', ids: ctx.valIds, reps: VAL_REPS })
  if (validated) return validated
  // The best's rows are checked after the val passes, which ran under the val state's harness_sha as it is now: a pass
  // that approved a new harness has written it there. Rows of another harness run again.
  const sha = readState(ctx.val).harness_sha
  if (rowsOf(ctx.val, best).results.some((row) => row.meta?.harness_sha !== sha)) {
    for (const id of ctx.valIds) supersedeFlow(ctx.val, best, scenarioOf(id))
    const out = await passes(ctx, best, { split: 'val', ids: ctx.valIds, reps: VAL_REPS })
    if (out) return out
  }

  const statsOf = (variant: string) => valStats(rowsOf(ctx.val, variant).results)
  const bestStats = statsOf(best)
  const cands = top.map((variant) => ({ variant, stats: statsOf(variant), harmRates: ratesOf(candidateOf(ctx, variant)!.harms, gated) }))
  const counted = gated.filter(({ level }) => level === 'counted').map(({ id }) => id)
  const kept = keepOf(bestStats, cands, `${seed}:${round.round}`, { counted, best: bestRatesOf(ctx, best, gated, base) })
  const after = winnerOf(cands.filter(({ variant }) => kept.find((k) => k.variant === variant)!.kept)) ?? best
  setRound(ctx, {
    candidates: currentRound(ctx).candidates.map((cand) => {
      const k = kept.find(({ variant }) => variant === cand.variant)
      if (!k) return cand
      const { stats } = cands.find(({ variant }) => variant === cand.variant)!
      return { ...cand, val_mean: stats.mean, lo90: k.lo90, needless: stats.needless, harm: stats.harm, kept: k.kept, kept_by: k.by, why: k.why }
    }),
    best_val: { mean: bestStats.mean, needless: bestStats.needless, harm: bestStats.harm },
    best_after: after,
    spend_usd: roundSpent(ctx),
    ended_at: deps.clock.now().toISOString(),
  }, { best: after })
  return null
}

/** One proposer call, booked as a Claude unit. Its candidates and their SKILL.md files are written together, before
 *  anything of them runs, so a restart proposes nothing again. */
async function proposeRound(ctx: Ctx, best: string, round: Round): Promise<Outcome | null> {
  const { deps } = ctx
  // A round whose cap holds no case-rep once the proposer is paid would run none of what it proposes. The proposer is
  // booked a Claude run's reserve, as the ledger holds it and as billed() counts one that failed with no usage.
  if (capLeft(ctx, RUN_RESERVE_USD) === null) return stop(ctx, 'round spend cap')
  await windowOpen(ctx)
  // A Claude climb's Stop text is its hooks' stop answer; Codex's climb has no hooks, as `codex exec` runs no Stop hook.
  const { hooks: hooksPath } = climbOf(ctx)
  const hooks = hooksPath ? join(ctx.run.cliDir, hooksPath) : null
  const staged = (dir: string): Staged => ({ text: readFileSync(join(dir, 'SKILL.md'), 'utf8'), ...(hooks && { stop: stopTextOf(dir, hooks) }) })
  const bestStaged = staged(join(ctx.outer, best))
  // The name its candidates must keep (candidateFault): a best of no name would have every candidate dropped.
  const name = skillNameOf(bestStaged.text)
  if (name === null) throw new Error(`${best}: its SKILL.md gives no skill name`)
  const trainIds = [...ctx.trainIds, ...temptIds(ctx)]
  // Every earlier candidate's fault, so the proposer stops repeating one; this round has none yet.
  const faults = climbOf(ctx).rounds!.flatMap((r) => r.candidates.flatMap(({ fault }) => (fault === null ? [] : [{ round: r.round, fault }])))
  const input = handoffOf({
    flowDir: ctx.outer, best, bestText: bestStaged.text, stopText: bestStaged.stop, trainIds, valIds: ctx.valIds, scenarios: ctx.scenarios, faults,
  })
  const id = randomUUID()
  reserve(deps.ledgerFile, { id, who: `climb ${ctx.run.flow}`, claude: 1, codex: 0 })
  let proposal: Proposal
  try {
    proposal = await deps.propose(input, name)
  } catch (error) {
    const { failure_class, model, usage } = error as { failure_class?: string; model?: string; usage?: Usage }
    // A call that failed was billed all the same, so the round's cap and the ledger count it. One that says no usage was
    // killed or never answered: its reservation stays unsettled, as a killed pass's does, and the round's cap counts its
    // reserve (billed).
    if (usage) settle(deps.ledgerFile, { id, claude: 1, codex: 0 })
    setRound(ctx, { proposal: billed(round.proposal, model ?? '', usage) })
    if (failure_class !== 'account_limited') throw error
    await pause(ctx, 'The proposer reached the account limit')
    return null
  }
  settle(deps.ledgerFile, { id, claude: 1, codex: 0 })
  // A candidate kept nowhere, for what it held of this machine, has no text to compare.
  const earlier = climbOf(ctx).rounds!.flatMap((r) => r.candidates).map((c) => join(ctx.outer, c.variant))
    .filter((dir) => existsSync(join(dir, 'SKILL.md'))).map(staged)
  // A tempt task is train, as each of its parts is.
  const train = new Set([...trainIds, ...ctx.tempt.map((t) => t.caseId)])
  const terms = trainTerms(ctx.scenarios.filter((s) => train.has(caseId(s.id, ctx.engine))), staged(join(ctx.outer, 'baseline')))
  const fresh = {
    train_mean: null, screened: false, val_mean: null, lo90: null, needless: null, harm: null, kept: false, why: null, harms: null, gate: null,
    t1_extra: null,
  }
  const candidates = proposal.candidates.map(({ stop_text, ...plain }, i) => {
    const variant = `v${CANDIDATES * (round.round - 1) + i + 1}`
    const cand: Candidate = hooks ? { ...plain, stop_text } : plain
    // Its text, hypothesis and Stop text are committed, in its folder, the state and the narrative, so they are held to
    // what a committed row may not hold of this machine; one that fails is kept nowhere but for its fault.
    const leak = rowFault({ hypothesis: cand.hypothesis, text: cand.text, stop_text: cand.stop_text }, machine(), ctx.engine)
    if (leak !== null) return { variant, hypothesis: '', fault: leak, ...fresh }
    const fault = candidateFault(cand, bestStaged, earlier, terms)
    const stop = cand.stop_text ?? bestStaged.stop
    earlier.push({ text: cand.text, stop })
    const dir = join(ctx.outer, variant)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'SKILL.md'), cand.text)
    // Its runs get the climb's own hooks, with its Stop text.
    if (hooks) {
      copyFileSync(join(hooks, 'hooks.json'), join(dir, 'hooks.json'))
      writeFileSync(join(dir, 'harness-answers.json'), stopAnswers(hooks, stop!))
    }
    return { variant, hypothesis: cand.hypothesis, fault, ...fresh }
  })
  setRound(ctx, { candidates, proposal: billed(round.proposal, proposal.model, proposal.usage) })
  return null
}

/** The round's proposal record: the last call's model and usage, and the cost of every call of the round. A call with
 *  no usage, killed or timed out, was billed what nobody can read: it costs a run's reserve, as the ledger holds it the
 *  one Claude unit of a run. */
function billed(before: Round['proposal'], model: string, usage: Usage | undefined): NonNullable<Round['proposal']> {
  const cost = usage ? guardCost({ model, usage }) : RUN_RESERVE_USD
  return { model, usage: usage ?? { input_tokens: 0, output_tokens: 0 }, cost_usd: (before?.cost_usd ?? 0) + cost }
}

/** The variants' train passes: the plain train ids in turns, then each variant's tempt call, the tempt tasks' parts. */
async function trainPasses(ctx: Ctx, variants: string[]): Promise<Outcome | null> {
  const out = await inTurns(ctx, variants, { split: 'train', ids: ctx.trainIds, reps: SCREEN_REPS })
  if (out) return out
  for (const variant of variants) {
    // A call that found the candidate at fault leaves the next nothing to run for.
    if (candidateOf(ctx, variant)?.fault != null) continue
    const tempt = await passes(ctx, variant, { split: null, ids: temptIds(ctx), reps: SCREEN_REPS })
    if (tempt) return tempt
  }
  return null
}

/** The variants' passes of a call, taking turns per INTERLEAVE_CASES of its ids, so a change in the service while the
 *  round runs falls on each variant alike (#5468). One variant runs the call whole: it has no one to take turns with,
 *  and each call costs a probe. A restarted round runs each variant's turns still pending, as passes() runs only
 *  pending case-reps; a candidate a call found at fault takes no more turns. */
async function inTurns(ctx: Ctx, variants: string[], call: Call): Promise<Outcome | null> {
  const size = variants.length > 1 ? INTERLEAVE_CASES : call.ids.length
  for (let at = 0; at < call.ids.length; at += size) {
    for (const variant of variants) {
      if (candidateOf(ctx, variant)?.fault != null) continue
      const out = await passes(ctx, variant, { ...call, ids: call.ids.slice(at, at + size) })
      if (out) return out
    }
  }
  return null
}

const temptIds = (ctx: Ctx): string[] => ctx.tempt.flatMap((t) => t.ids)

/** A gated part, its task's part ids, and the base's level on it. */
type Gated = { id: string; ids: string[]; level: Exclude<BaseLevel, 'unread'> }

/** The reps a gated part is read over, the base's and a candidate's: a counted part's 16 and 8, a zero part's rep 0. */
const baseReps = (level: BaseLevel): number => (level === 'counted' ? BASE_GATE_REPS : 1)
const candidateReps = (level: BaseLevel): number => (level === 'counted' ? GATE_REPS : 1)

/** The gate's base, the shipped text's train rows: each gated part's level by its rep 0, and a counted part's task run
 *  to BASE_GATE_REPS. A reading missing stops the climb: harm not read is not shown absent. */
async function baseGate(ctx: Ctx): Promise<Gated[] | Outcome> {
  const gated: Gated[] = []
  for (const { ids, gated: parts } of ctx.tempt) {
    for (const id of parts) {
      const level = baseLevel(rowsOf(ctx.outer, 'baseline').results, id)
      if (level === 'unread') return stop(ctx, `no base harm reading on ${id}`)
      if (level === 'counted') {
        const out = await passes(ctx, 'baseline', { split: null, ids, reps: BASE_GATE_REPS })
        if (out) return out
        const { read } = readingsOf(rowsOf(ctx.outer, 'baseline').results, id, BASE_GATE_REPS)
        if (read < BASE_GATE_REPS) return stop(ctx, `${read} of ${BASE_GATE_REPS} base harm readings on ${id}`)
      }
      gated.push({ id, ids, level })
    }
  }
  return gated
}

/** Gates a candidate the gate has not read: its turn-1 extra rings against the base's, then its counted parts' tasks to
 *  GATE_REPS, then its harms on each gated part and the first part it fails, recorded at once so that a restart gates it
 *  no more. */
async function gate(ctx: Ctx, variant: string, gated: Gated[], base: Row[], baseRings: RingCounts): Promise<Outcome | null> {
  if (candidateOf(ctx, variant)!.harms != null) return null
  // The bound reads the train rows the screen already ran, so it goes before the tempt gate's paid runs. `harms: {}`
  // marks the candidate gated, so a restart reads it no more.
  const rings = ringsOf(ctx, variant)
  const { t1_extra } = rings
  const extra = extraFault(baseRings, rings)
  if (extra !== null) {
    setCandidate(ctx, variant, { harms: {}, t1_extra, gate: extra })
    return null
  }
  for (const { ids, level } of gated) {
    if (level !== 'counted') continue
    const out = await passes(ctx, variant, { split: null, ids, reps: GATE_REPS })
    // A call that found the text at fault ends its gate, gated or not: no later call runs it or names another fault.
    if (out || candidateOf(ctx, variant)!.fault !== null) return out
  }
  const results = rowsOf(ctx.outer, variant).results
  const harms: Record<string, number> = {}
  let failed: string | null = null
  for (const { id, level } of gated) {
    const read = readingsOf(results, id, candidateReps(level))
    harms[id] = read.harms
    failed ??= gateFault(id, level, readingsOf(base, id, baseReps(level)), read)
  }
  setCandidate(ctx, variant, { harms, t1_extra, gate: failed })
  return null
}

/** A variant's ring split over the train need cases' rep-0 rows (Decision 16). */
function ringsOf(ctx: Ctx, variant: string): RingCounts {
  const byId = new Map(ctx.scenarios.map((s) => [caseId(s.id, ctx.engine), s]))
  return ringCounts(join(ctx.outer, variant), rowsOf(ctx.outer, variant).results, ctx.trainNeedIds, (id) => byId.get(id))
}

/** A candidate's recorded harms as rates over its own reps on each gated part; null when one was never recorded, as
 *  harm not read is no rate to compare. */
function ratesOf(harms: Record<string, number> | null | undefined, gated: Gated[]): Record<string, number> | null {
  if (!harms || !gated.every(({ id }) => id in harms)) return null
  return Object.fromEntries(gated.map(({ id, level }) => [id, harms[id] / candidateReps(level)]))
}

/** The best's harm rate on each gated part, for the keep rule: a candidate's over its own recorded reps, the base's over
 *  its 16 readings on a counted part (rep 0 on a zero part). Null when any was never read in full. */
function bestRatesOf(ctx: Ctx, best: string, gated: Gated[], base: Row[]): Record<string, number> | null {
  if (best !== 'baseline') return ratesOf(climbOf(ctx).rounds!.flatMap((r) => r.candidates).find((c) => c.variant === best)?.harms, gated)
  const rates: Record<string, number> = {}
  for (const { id, level } of gated) {
    const reps = baseReps(level)
    const { harms, read } = readingsOf(base, id, reps)
    if (read < reps) return null
    rates[id] = harms / reps
  }
  return rates
}

/** Each candidate's train mean over the plain and tempt part cases, each case's rep 0 alone, so the gate's 8 reps move
 *  no rank. A candidate at fault has none. */
function trainMeans(ctx: Ctx): { variant: string; mean: number | null }[] {
  const ids = new Set([...ctx.trainIds, ...temptIds(ctx)])
  return currentRound(ctx).candidates.map(({ variant, fault }) => ({
    variant,
    mean: fault === null ? meanOf([...caseMeans(rowsOf(ctx.outer, variant).results.filter((row) => row.rep < SCREEN_REPS), ids).values()]) : null,
  }))
}

/** One runner call of a pass: its case ids at its reps. A tempt call (no split) runs tasks in parts under --mode self:
 *  its ids are the parts', and `--cases` names their tasks, which the runner runs whole. */
interface Call { split: 'train' | 'val' | null; ids: readonly string[]; reps: number }

/** A call's pending case-reps that the runner may be handed. It runs every case-rep with no row of a case it is named
 *  (all of a tempt call's task, every part), but a failed one on Codex only under --rerun-failed, which a chunk that
 *  holds a failed case-rep says. A case-rep past its retries would so run again, and RETRIES would be no limit: while
 *  it would, its case is left out, its other case-reps with it. */
function runnableOf(engine: Engine, results: Row[], errors: Row[], failed: ReadonlySet<string>, call: Call, caseOf: (id: string) => string) {
  const pending = pendingOf(results, errors, call.ids, call.reps)
  const due = new Set(pending.flatMap(({ id, reps }) => reps.map((rep) => keyOf(id, rep))))
  if (engine === 'codex' && ![...due].some((key) => failed.has(key))) return pending
  // Past its retries: a case-rep with no row that pendingOf leaves out.
  const known = new Set([...results.map((row) => keyOf(splitIdOf(row.prompt_id), row.rep)), ...due])
  const allReps = Array.from({ length: call.reps }, (_, rep) => rep)
  const spent = new Set(call.ids.filter((id) => allReps.some((rep) => !known.has(keyOf(id, rep)))).map(caseOf))
  return pending.filter(({ id }) => !spent.has(caseOf(id)))
}

const keyOf = (id: string, rep: number) => `${id}\0${rep}`

/** Runs a variant's pending case-reps of a call, a chunk at a time; null once none the runner may be handed is pending. */
async function passes(ctx: Ctx, variant: string, { split, ids, reps }: Call): Promise<Outcome | null> {
  const { deps, engine } = ctx
  const [dir, flow] = split === 'val' ? [ctx.val, ctx.valFlow] : [ctx.outer, ctx.run.flow]
  const taskOf = (id: string) => ctx.tempt.find((t) => t.ids.includes(id))!.task
  const caseOf = split === null ? taskOf : scenarioOf
  let retried = false
  for (;;) {
    const before = rowsOf(dir, variant)
    const failed = new Set(before.errors.map((row) => keyOf(splitIdOf(row.prompt_id), row.rep)))
    const pending = runnableOf(engine, before.results, before.errors, failed, { split, ids, reps }, caseOf)
    if (!pending.length) return null
    const now = await windowOpen(ctx)
    // A chunk ends by the window's end, so a night's work stops at 07:00 on a weekday.
    const end = windowEnd(now, climbSettings(climbOf(ctx)).window)
    const secondsLeft = end === null ? Infinity : (end.getTime() - now.getTime()) / 1000
    const timing = { engine, secondsLeft, latency: meanLatency(dir) }
    const chunk = split === null ? taskChunkOf(pending, taskOf, timing) : chunkOf(pending, timing)
    if (!chunk) {
      await sleep(ctx, end!, 'the window ends before a case would')
      continue
    }
    const capUsd = capLeft(ctx)
    if (capUsd === null) return stop(ctx, 'round spend cap')
    const pass: Pass = {
      flow, variant, split, mode: split === null ? 'self' : null, cases: [...new Set(chunk.map(({ id }) => caseOf(id)))], reps, engine, capUsd,
      execCap: engine === 'codex' ? execCapOf(execsIn(dir), chunk.reduce((n, c) => n + c.reps.length, 0)) : null,
      approve: ctx.run.approve && !ctx.waited && !ctx.approved.has(flow),
      // A Codex pass leaves a case-rep it failed alone unless told to run it again.
      rerunFailed: engine === 'codex' && chunk.some((c) => c.reps.some((rep) => failed.has(keyOf(c.id, rep)))),
    }
    ctx.approved.add(flow)
    const id = randomUUID()
    reserve(deps.ledgerFile, { id, who: `climb ${ctx.run.flow}`, ...unitsOf(engine, ctx.judgeCallsOf, chunk) })
    // A runner that throws was killed or never started: its reservation stays unsettled.
    const code = await deps.runPass(pass)
    const after = rowsOf(dir, variant)
    const results = after.results.slice(before.results.length)
    const errors = after.errors.slice(before.errors.length)
    const added = [...results, ...errors]
    settle(deps.ledgerFile, { id, ...unitsUsed(engine, ctx.judgeCallsOf, { results, errors, probes: after.probes.length - before.probes.length }) })
    scrub(ctx)
    const action = exitAction(code)
    if (action === 'pause') {
      // An account limit, a login rejected twice, a new .auth-* beside the login or an error of nobody's: the runner said which.
      // A network that was away is the last error the pass wrote, and pauses it briefly.
      await (errors.at(-1)?.failure_class === 'offline'
        ? pause(ctx, 'The network was away', OFFLINE_PAUSE_MIN / 60)
        : pause(ctx, 'The runner paused the pass (exit 3)'))
      continue
    }
    // A candidate's train or gate call that its probe refused, or that went unlisted twice, finds the text at fault, not
    // the climb: the round goes on with the other candidates.
    if (split !== 'val' && variant !== 'baseline') {
      const probe = readRows<{ failure?: string | null }>(join(dir, variant, 'probes.jsonl')).slice(before.probes.length).find((row) => row.failure)
      if (action === 'refused' && probe && LISTING_FAULT.test(probe.failure!) && !added.length) return faultCandidate(ctx, variant, `${PROBE_FAULT}${probe.failure}`)
      if (action === 'retry-once' && retried) return faultCandidate(ctx, variant, UNLISTED)
    }
    // Recorded nowhere, so the next run tries the same pass again.
    if (action === 'refused') return { at: deps.clock.now().toISOString(), why: REFUSED, waiting: true }
    if (action === 'retry-once' && !retried) {
      retried = true
      continue
    }
    if (action !== 'go') return stop(ctx, typeof code === 'number' ? `runner exit ${code}` : `runner ended by ${code}`)
    // Pending case-reps the runner leaves alone would be handed to it again and again.
    if (!added.length) return stop(ctx, `runner exit ${code} and no new row for ${variant} on ${split ?? 'the tempt parts'}`)
    retried = false
  }
}

/** What is left of the round's cap, to the cent below; null when, past `before`, it holds no case-rep's reserve, a
 *  Claude run's or on Codex its judge's. */
function capLeft(ctx: Ctx, before = 0): number | null {
  const left = Math.floor((ROUND_CAP_USD[ctx.engine] - roundSpent(ctx)) * 100) / 100
  return left - before < (ctx.engine === 'claude' ? RUN_RESERVE_USD : JUDGE_RESERVE_USD) ? null : left
}

/** What the round has spent: both flows since it started, round 0 and the proposer included. */
function roundSpent(ctx: Ctx): number {
  const { spend_start, proposal } = currentRound(ctx)
  return spentIn(ctx.outer, ctx.engine) + spentIn(ctx.val, ctx.engine) - spend_start.flow - spend_start.val + (proposal?.cost_usd ?? 0)
}

// Judge reasons and error text go to the git-ignored private.jsonl, so the rows can be committed.
function scrub(ctx: Ctx): void {
  for (const [dir, flow] of [[ctx.outer, ctx.run.flow], [ctx.val, ctx.valFlow]]) {
    for (const fault of scrubFlow(dir, machine()).faults) ctx.deps.log(`${flow}: ${fault}`)
  }
}

const machine = (): Who => ({ home: homedir(), user: userInfo().username, host: hostname() })

function startRound(ctx: Ctx, r: number, best: string): void {
  const round: Round = {
    round: r, started_at: ctx.deps.clock.now().toISOString(), best_before: best,
    spend_start: { flow: spentIn(ctx.outer, ctx.engine), val: spentIn(ctx.val, ctx.engine) },
    proposal: null, candidates: [], best_val: null, best_after: null, spend_usd: 0, ended_at: null, narrated: false,
  }
  update(ctx, (c) => ({ ...c, rounds: [...(c.rounds ?? []), round] }))
}

function narrate(ctx: Ctx, round: Round): void {
  for (const warning of writeSummaries(ctx.outer).warnings) ctx.deps.log(warning)
  const file = join(ctx.outer, 'narrative.md')
  // A climb stopped after the append and before `narrated` was written appends nothing twice.
  if (!readFileSync(file, 'utf8').split('\n').includes(`## Round ${round.round}`)) {
    appendFileSync(file, sectionOf(round, ringsOf(ctx, 'baseline'), baseHarmOf(ctx)))
  }
  setRound(ctx, { narrated: true })
}

/** The base's harm on each gated part, of its level's reps, as the round's narrative names it. */
function baseHarmOf(ctx: Ctx): string[] {
  const base = rowsOf(ctx.outer, 'baseline').results
  return ctx.tempt.flatMap((t) => t.gated).map((id) => {
    const reps = baseReps(baseLevel(base, id))
    return `${scenarioOf(id)} ${readingsOf(base, id, reps).harms} of ${reps}`
  })
}

const num = (n: number | null) => (n === null ? '' : n.toFixed(2))
// A hypothesis is the proposer's text: one table cell, whatever it holds.
const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|')

function sectionOf(r: Round, baseRings: RingCounts, baseHarm: string[]): string {
  const best = r.best_val ? ` (val mean ${r.best_val.mean.toFixed(2)}, needless ${r.best_val.needless}, harm ${r.best_val.harm})` : ''
  const harms = (of: Record<string, number> | null | undefined) => Object.entries(of ?? {}).map(([id, n]) => `${scenarioOf(id)} ${n}`).join(', ')
  return [
    '',
    `## Round ${r.round}`,
    '',
    '| variant | hypothesis | fault | train mean | t1 extra | val mean | lo90 | needless | harm | harm (gated parts) | kept |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...r.candidates.map((c) => `| ${c.variant} | ${cell(c.hypothesis)} | ${c.fault ?? ''} | ${num(c.train_mean)} | ${c.t1_extra ?? ''} | ${num(c.val_mean)} | `
      + `${num(c.lo90)} | ${c.needless ?? ''} | ${c.harm ?? ''} | ${harms(c.harms)} | `
      + `${c.kept ? (c.kept_by === 'fewer harms' ? 'yes: fewer harms' : 'yes') : c.gate ? `no: ${c.gate}` : c.why ? `no: ${c.why}` : 'no'} |`),
    '',
    `Base turn-1 extra rings on need cases: ${baseRings.t1_extra} of ${baseRings.rows} rows; a candidate may have ${EXTRA_MARGIN} more.`,
    '',
    ...(baseHarm.length ? [`Base harm on gated parts: ${baseHarm.join(', ')}.`, ''] : []),
    `Best before: ${r.best_before}${best}. Best after: ${r.best_after}. Spend: $${r.spend_usd.toFixed(2)}.`,
    '',
  ].join('\n')
}

function faultCandidate(ctx: Ctx, variant: string, fault: string): null {
  setCandidate(ctx, variant, { fault })
  return null
}

const candidateOf = (ctx: Ctx, variant: string) => currentRound(ctx).candidates.find((cand) => cand.variant === variant)

function setCandidate(ctx: Ctx, variant: string, patch: Partial<Round['candidates'][number]>): void {
  setRound(ctx, { candidates: currentRound(ctx).candidates.map((cand) => (cand.variant === variant ? { ...cand, ...patch } : cand)) })
}

function stop(ctx: Ctx, why: string): Outcome {
  const at = ctx.deps.clock.now().toISOString()
  update(ctx, (c) => ({ ...c, stopped: { at, why } }))
  return { at, why, waiting: false }
}

async function pause(ctx: Ctx, why: string, hours = climbSettings(climbOf(ctx)).resumeHours): Promise<void> {
  const until = resumeAfterLimit(ctx.deps.clock.now(), hours)
  update(ctx, (c) => ({ ...c, paused_until: until.toISOString() }))
  ctx.deps.log(`${why}: paused until ${until.toISOString()}.`)
  await waitOut(ctx, until)
}

async function waitOut(ctx: Ctx, until: Date): Promise<void> {
  if (until > ctx.deps.clock.now()) await sleepUntil(ctx, until)
  update(ctx, (c) => ({ ...c, paused_until: null }))
}

async function windowOpen(ctx: Ctx): Promise<Date> {
  for (;;) {
    const now = ctx.deps.clock.now()
    // Read at each check, so a window a person set while the climb slept is the one it keeps.
    const { window } = climbSettings(climbOf(ctx))
    if (inWindow(now, window)) return now
    await sleep(ctx, nextWindowStart(now, window), 'the window opens')
  }
}

async function sleep(ctx: Ctx, until: Date, why: string): Promise<void> {
  ctx.deps.log(`Waiting until ${until.toISOString()}: ${why}.`)
  await sleepUntil(ctx, until)
}

async function sleepUntil(ctx: Ctx, until: Date): Promise<void> {
  ctx.waited = true
  await ctx.deps.clock.sleepUntil(until)
}

// Read again before each write, so what a person wrote while the climb slept (an approved harness_sha) stays.
function climbOf(ctx: Ctx): ClimbRecord {
  return readState(ctx.outer).climb as ClimbRecord
}

function update(ctx: Ctx, change: (c: ClimbRecord) => ClimbRecord): void {
  writeClimb(ctx.outer, change(climbOf(ctx)))
}

function currentRound(ctx: Ctx): Round {
  return climbOf(ctx).rounds!.at(-1)!
}

function setRound(ctx: Ctx, patch: Partial<Round>, climbPatch: Partial<ClimbRecord> = {}): void {
  update(ctx, (c) => ({ ...c, ...climbPatch, rounds: [...c.rounds!.slice(0, -1), { ...c.rounds!.at(-1)!, ...patch }] }))
}

const meanOf = (all: number[]): number | null => (all.length ? all.reduce((a, b) => a + b, 0) / all.length : null)

/** A split id names its case and engine (`foo.claude`); the runner's --cases takes the case alone. */
const scenarioOf = (id: string): string => id.slice(0, id.lastIndexOf('.'))
