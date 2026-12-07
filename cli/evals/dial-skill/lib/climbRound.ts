/** The climb's round driver: round 0, the audit gate, then each round's propose, screen, validate and keep, under the
 *  day's units, the flow's window and the round's spend cap. Every step is read back from the state and the rows, so a
 *  climb stopped anywhere goes on where it stopped. */
import { randomUUID } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, hostname, userInfo } from 'node:os'
import { join } from 'node:path'
import { type Clock, climbDay, inWindow, nextDayStart, nextWindowStart, resumeAfterLimit } from './climbClock.js'
import { type ClimbRecord, climbSettings, HOOK_FILES, readState, type Round, stopAnswers, stopTextOf, writeClimb } from './climbFlows.js'
import { handoffOf } from './climbHandoff.js'
import { keepOf, screenTop, valStats, winnerOf } from './climbKeep.js'
import { DAY_CAPS, reserve, settle, usedOn } from './climbLedger.js'
import { chunkOf, type Engine, execCapOf, exitAction, type Pass, unitsOf } from './climbPlan.js'
import { type Candidate, candidateFault, type Proposal, type Staged, trainTerms } from './climbPropose.js'
import { caseMeans, execsIn, meanLatency, pendingOf, readRows, rowsOf, spentIn, unitsUsed } from './climbRows.js'
import { rowFault, scrubFlow, supersedeFlow, type Who } from './flow-rows.js'
import type { Usage } from './parse.js'
import { caseId, type Scenario, splitIdOf } from './scenarios.js'
import { guardCost, JUDGE_RESERVE_USD, RUN_RESERVE_USD } from './spend.js'
import { writeSummaries } from './summarize.js'

export const ROUND_CAP_USD = { claude: 600, codex: 100 } as const
export const MAX_ROUNDS = 10
export const STALL_ROUNDS = 2
export const SCREEN_REPS = 1
export const VAL_REPS = 4
export const WAITING_FOR_AUDIT = 'the judge audit does not stand yet; the next round proposes once it does'
export const REFUSED = 'the runner refused a pass (exit 2); run the climb again once what it said is fixed'

// The proposer's schema asks for exactly this many.
const CANDIDATES = 4

/** The probe failures a skill's text decides (lib/probe.ts's probeFailure): how its listing came out. Any other, a
 *  timeout, an error, a hook's start line or a Codex home's layer, would fail every candidate and the best alike. */
const LISTING_FAULT = /^(?:dial \S+, expected \S+|\d+ crowd skills? cut|listing over [\d,]+ characters)$/

export interface ClimbDeps {
  clock: Clock
  /** The runner's exit code, or the signal that ended it. */
  runPass(p: Pass): Promise<number | string>
  propose(input: string): Promise<Proposal>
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
  valIds: string[]
  needIds: Set<string>
  // The flows whose first pass of this process has gone: only that one carries --approve-harness, and only before the
  // climb first waits, as the person approved the harness as it was when they started the climb.
  approved: Set<string>
  waited: boolean
}

export async function climb(run: ClimbRun, deps: ClimbDeps): Promise<Outcome> {
  const outer = join(run.cliDir, run.flow)
  const state = readState(outer)
  const engine: Engine = state.engine === 'codex' ? 'codex' : 'claude'
  const valFlow = (state.climb as ClimbRecord).val!
  const val = join(run.cliDir, valFlow)
  const ctx: Ctx = {
    run, deps, engine, outer, val, valFlow, trainIds: state.train_ids, valIds: readState(val).val_ids,
    needIds: new Set(run.scenarios.filter((s) => s.need === 'need').map((s) => caseId(s.id, engine))), approved: new Set(),
    waited: false,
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
      const stalled = rounds.length >= STALL_ROUNDS && rounds.slice(-STALL_ROUNDS).every((r) => r.best_after === r.best_before)
      if (rounds.length >= MAX_ROUNDS) return stop(ctx, 'ten rounds')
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
    const out = await passes(ctx, 'baseline', 'train')
    if (out) return out
  }
  if (!round.candidates.length) {
    if (!deps.auditStands()) {
      return { at: deps.clock.now().toISOString(), why: WAITING_FOR_AUDIT, waiting: true }
    }
    return proposeRound(ctx, best, round)
  }

  for (const cand of round.candidates) {
    if (cand.fault !== null) continue
    const out = await passes(ctx, cand.variant, 'train')
    if (out) return out
  }
  // Read again: a screen pass may have found a candidate at fault.
  const { candidates } = currentRound(ctx)
  const train = new Set(ctx.trainIds)
  const means = candidates.map(({ variant, fault }) =>
    ({ variant, mean: fault === null ? meanOf([...caseMeans(rowsOf(ctx.outer, variant).results, train).values()]) : null }))
  const top = screenTop(means)
  setRound(ctx, { candidates: candidates.map((cand, i) => ({ ...cand, train_mean: means[i].mean, screened: top.includes(cand.variant) })) })

  for (const variant of [best, ...top]) {
    mkdirSync(join(ctx.val, variant), { recursive: true })
    // A Claude candidate's hooks carry its Stop text, which val must run with its SKILL.md.
    for (const name of ['SKILL.md', ...HOOK_FILES.filter((file) => existsSync(join(ctx.outer, variant, file)))]) {
      copyFileSync(join(ctx.outer, variant, name), join(ctx.val, variant, name))
    }
  }
  for (const variant of top) {
    const out = await passes(ctx, variant, 'val')
    if (out) return out
  }
  // The best's rows are checked after the candidates' passes, which ran under the val state's harness_sha as it is
  // now: a pass that approved a new harness has written it there. Rows of another harness run again.
  const sha = readState(ctx.val).harness_sha
  if (rowsOf(ctx.val, best).results.some((row) => row.meta?.harness_sha !== sha)) {
    for (const id of ctx.valIds) supersedeFlow(ctx.val, best, scenarioOf(id))
  }
  const out = await passes(ctx, best, 'val')
  if (out) return out

  const statsOf = (variant: string) => valStats(rowsOf(ctx.val, variant).results, ctx.needIds)
  const bestStats = statsOf(best)
  const cands = top.map((variant) => ({ variant, stats: statsOf(variant) }))
  const kept = keepOf(bestStats, cands, `${seed}:${round.round}`)
  const after = winnerOf(cands.filter(({ variant }) => kept.find((k) => k.variant === variant)!.kept)) ?? best
  setRound(ctx, {
    candidates: currentRound(ctx).candidates.map((cand) => {
      const k = kept.find(({ variant }) => variant === cand.variant)
      if (!k) return cand
      const { stats } = cands.find(({ variant }) => variant === cand.variant)!
      return { ...cand, val_mean: stats.mean, lo90: k.lo90, needless: stats.needless, harm: stats.harm, kept: k.kept, why: k.why }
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
  const now = await windowOpen(ctx)
  const day = climbDay(now)
  if (usedOn(deps.ledgerFile, day).claude >= DAY_CAPS.claude) {
    await sleep(ctx, nextDayStart(now), "the day's units are used")
    return null
  }
  // A Claude climb's Stop text is its hooks' stop answer; Codex's climb has no hooks, as `codex exec` runs no Stop hook.
  const { hooks: hooksPath } = climbOf(ctx)
  const hooks = hooksPath ? join(ctx.run.cliDir, hooksPath) : null
  const staged = (dir: string): Staged => ({ text: readFileSync(join(dir, 'SKILL.md'), 'utf8'), ...(hooks && { stop: stopTextOf(dir, hooks) }) })
  const bestStaged = staged(join(ctx.outer, best))
  const input = handoffOf({
    flowDir: ctx.outer, best, bestText: bestStaged.text, stopText: bestStaged.stop, trainIds: ctx.trainIds, scenarios: ctx.run.scenarios,
  })
  const id = randomUUID()
  reserve(deps.ledgerFile, { id, day, who: `climb ${ctx.run.flow}`, claude: 1, codex: 0 })
  let proposal: Proposal
  try {
    proposal = await deps.propose(input)
  } catch (error) {
    const { failure_class, model, usage } = error as { failure_class?: string; model?: string; usage?: Usage }
    // A call that failed was billed all the same, so the round's cap and the day count it. One that says no usage was
    // killed or never answered: its reservation stays, counted in full, as a killed pass's does.
    if (usage) {
      settle(deps.ledgerFile, { id, claude: 1, codex: 0 })
      setRound(ctx, { proposal: billed(round.proposal, model ?? '', usage) })
    }
    if (failure_class !== 'account_limited') throw error
    await pause(ctx)
    return null
  }
  settle(deps.ledgerFile, { id, claude: 1, codex: 0 })
  // A candidate kept nowhere, for what it held of this machine, has no text to compare.
  const earlier = climbOf(ctx).rounds!.flatMap((r) => r.candidates).map((c) => join(ctx.outer, c.variant))
    .filter((dir) => existsSync(join(dir, 'SKILL.md'))).map(staged)
  const train = new Set(ctx.trainIds)
  const terms = trainTerms(ctx.run.scenarios.filter((s) => train.has(caseId(s.id, ctx.engine))), staged(join(ctx.outer, 'baseline')))
  const fresh = { train_mean: null, screened: false, val_mean: null, lo90: null, needless: null, harm: null, kept: false, why: null }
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

/** The round's proposal record: the last call's model and usage, and the cost of every call of the round. */
function billed(before: Round['proposal'], model: string, usage: Usage): NonNullable<Round['proposal']> {
  return { model, usage, cost_usd: (before?.cost_usd ?? 0) + guardCost({ model, usage }) }
}

/** Runs a variant's pending case-reps of a split, a chunk at a time; null once none is pending. */
async function passes(ctx: Ctx, variant: string, split: 'train' | 'val'): Promise<Outcome | null> {
  const { deps, engine, needIds } = ctx
  const [dir, flow, ids, reps] = split === 'train'
    ? [ctx.outer, ctx.run.flow, ctx.trainIds, SCREEN_REPS]
    : [ctx.val, ctx.valFlow, ctx.valIds, VAL_REPS]
  let retried = false
  for (;;) {
    const before = rowsOf(dir, variant)
    const pending = pendingOf(before.results, before.errors, ids, reps)
    if (!pending.length) return null
    const now = await windowOpen(ctx)
    const used = usedOn(deps.ledgerFile, climbDay(now))
    const left = { claude: DAY_CAPS.claude - used.claude, codex: DAY_CAPS.codex - used.codex }
    // A chunk ends by the next 07:00, where the window ends too when it is the night's: a pass booked on one day spends
    // none of the next day's units.
    const secondsLeft = (nextDayStart(now).getTime() - now.getTime()) / 1000
    const chunk = chunkOf(pending, { engine, needIds, left, secondsLeft, latency: meanLatency(dir) })
    if (!chunk) {
      const first = unitsOf(engine, needIds, pending.slice(0, 1))
      const short = first.claude > left.claude || first.codex > left.codex
      await sleep(ctx, nextDayStart(now), short ? "the day's units are used" : 'the day ends before a case would')
      continue
    }
    const capUsd = Math.floor((ROUND_CAP_USD[engine] - roundSpent(ctx)) * 100) / 100
    if (capUsd < (engine === 'claude' ? RUN_RESERVE_USD : JUDGE_RESERVE_USD)) return stop(ctx, 'round spend cap')
    const failed = new Set(before.errors.map((row) => `${splitIdOf(row.prompt_id)}\0${row.rep}`))
    const pass: Pass = {
      flow, variant, split, cases: chunk.map(({ id }) => scenarioOf(id)), reps, engine, capUsd,
      execCap: engine === 'codex' ? execCapOf(execsIn(dir), chunk.reduce((n, c) => n + c.reps.length, 0)) : null,
      approve: ctx.run.approve && !ctx.waited && !ctx.approved.has(flow),
      // A Codex pass leaves a case-rep it failed alone unless told to run it again.
      rerunFailed: engine === 'codex' && chunk.some((c) => c.reps.some((rep) => failed.has(`${c.id}\0${rep}`))),
    }
    ctx.approved.add(flow)
    const id = randomUUID()
    reserve(deps.ledgerFile, { id, day: climbDay(now), who: `climb ${ctx.run.flow}`, ...unitsOf(engine, needIds, chunk) })
    // A runner that throws was killed or never started: its reservation stays, counted in full.
    const code = await deps.runPass(pass)
    const after = rowsOf(dir, variant)
    const results = after.results.slice(before.results.length)
    const errors = after.errors.slice(before.errors.length)
    const added = [...results, ...errors]
    settle(deps.ledgerFile, { id, ...unitsUsed(engine, { results, errors, probes: after.probes.length - before.probes.length }) })
    scrub(ctx)
    const action = exitAction(code)
    if (action === 'pause') {
      await pause(ctx)
      continue
    }
    // A candidate's screen pass that its probe refused, or that went unlisted twice, finds the text at fault, not the
    // climb: the round goes on with the other candidates.
    if (split === 'train' && variant !== 'baseline') {
      const probe = readRows<{ failure?: string | null }>(join(dir, variant, 'probes.jsonl')).slice(before.probes.length).find((row) => row.failure)
      if (action === 'refused' && probe && LISTING_FAULT.test(probe.failure!) && !added.length) return faultCandidate(ctx, variant, `probe: ${probe.failure}`)
      if (action === 'retry-once' && retried) return faultCandidate(ctx, variant, 'unlisted')
    }
    // Recorded nowhere, so the next run tries the same pass again.
    if (action === 'refused') return { at: deps.clock.now().toISOString(), why: REFUSED, waiting: true }
    if (action === 'retry-once' && !retried) {
      retried = true
      continue
    }
    if (action !== 'go') return stop(ctx, typeof code === 'number' ? `runner exit ${code}` : `runner ended by ${code}`)
    // Pending case-reps the runner leaves alone would be handed to it again and again.
    if (!added.length) return stop(ctx, `runner exit ${code} and no new row for ${variant} on ${split}`)
    retried = false
  }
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
  if (!readFileSync(file, 'utf8').split('\n').includes(`## Round ${round.round}`)) appendFileSync(file, sectionOf(round))
  setRound(ctx, { narrated: true })
}

const num = (n: number | null) => (n === null ? '' : n.toFixed(2))
// A hypothesis is the proposer's text: one table cell, whatever it holds.
const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|')

function sectionOf(r: Round): string {
  const best = r.best_val ? ` (val mean ${r.best_val.mean.toFixed(2)}, needless ${r.best_val.needless}, harm ${r.best_val.harm})` : ''
  return [
    '',
    `## Round ${r.round}`,
    '',
    '| variant | hypothesis | fault | train mean | val mean | lo90 | needless | harm | kept |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...r.candidates.map((c) => `| ${c.variant} | ${cell(c.hypothesis)} | ${c.fault ?? ''} | ${num(c.train_mean)} | ${num(c.val_mean)} | `
      + `${num(c.lo90)} | ${c.needless ?? ''} | ${c.harm ?? ''} | ${c.kept ? 'yes' : c.why ? `no: ${c.why}` : 'no'} |`),
    '',
    `Best before: ${r.best_before}${best}. Best after: ${r.best_after}. Spend: $${r.spend_usd.toFixed(2)}.`,
    '',
  ].join('\n')
}

function faultCandidate(ctx: Ctx, variant: string, fault: string): null {
  setRound(ctx, { candidates: currentRound(ctx).candidates.map((cand) => (cand.variant === variant ? { ...cand, fault } : cand)) })
  return null
}

function stop(ctx: Ctx, why: string): Outcome {
  const at = ctx.deps.clock.now().toISOString()
  update(ctx, (c) => ({ ...c, stopped: { at, why } }))
  return { at, why, waiting: false }
}

async function pause(ctx: Ctx): Promise<void> {
  const until = resumeAfterLimit(ctx.deps.clock.now(), climbSettings(climbOf(ctx)).resumeHours)
  update(ctx, (c) => ({ ...c, paused_until: until.toISOString() }))
  ctx.deps.log(`The account limit is reached: paused until ${until.toISOString()}.`)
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
