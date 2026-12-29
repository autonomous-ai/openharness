/**
 * A pass that ran across a change to how lib/grade.ts counts needs is graded again offline before it is read: every row
 * of every arm by the grader as it is now, so both arms are read by the same rules, and no model is called (the PO,
 * 2026-12-09, #4918). Only the counts the grader makes by program from a run's rings are graded again; every verdict of
 * the judge, and what is read from the transcript, stays as the row has it.
 *
 * regradeLines is the one regrade here that asks the judge, and only where B1 (design 5.8) and its fix changed the judge's
 * input: the line of a several-need row whose clean cards the grader now joins, or whose one clean card no earlier grader
 * judged.
 */
import { createHash } from 'node:crypto'
import { closeSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { withBackoff } from './agents.js'
import { asked, commandsIn } from './codexRules.js'
import { holdFlow, parsed, readRows, type Row, savedText, VERDICT_OF, writeRows } from './flow-rows.js'
import { carriedBy, DECISIONS, DIAL_NAME, gradeRun, lineFault, ringAsksBlocking } from './grade.js'
import { JUDGE_TRIES, type Judge, type Verdict } from './judge.js'
import { sumUsage, type Turn, type Usage } from './parse.js'
import { type FollowUpKind, leadOf, loadScenarios, partsOf, type Scenario } from './scenarios.js'
import { JUDGE_RESERVE_USD } from './spend.js'
import { type Ring, ringOf } from './stage.js'

/** The grader a row was graded again by: its source, as a comment's change is a new grader too. */
export const GRADE_SHA = createHash('sha256').update(readFileSync(new URL('./grade.ts', import.meta.url))).digest('hex')
/** B1's grader (design 5.8), whose `line_regraded` marks the rows it judged carry: lib/grade.ts as it was from ef10871066
 *  to 9f355ffaa0. The graders after it, to a91151f50c, have none: no one applied their regrade, so no row carries their
 *  mark, and one would be asked again as any other earlier grader's. */
export const B1_GRADE_SHA = 'b5b300ecac12848bfcade90372045555214d44bc143951d312a18ccda3c9d6b3'

/** The counts the grader makes from a run's rings. `stale_closed` is kept as the row has it: the stale card's id is
 *  random and saved nowhere. So is `reminded`: a Stop hook's calls in turn 2 are in no trace. */
const NEEDS = ['needless', 'helps_n', 'helps_hit', 'helps_plain', 'allowed']
/** A no-need run's, which follow from its needless alone. */
const QUIET = ['quiet', 'score']
const NONE: Usage = { input_tokens: 0, output_tokens: 0 }

export interface Changed { id: string; rep: number; changes: [string, number | undefined, number | undefined][] }
/** One arm: how many rows were graded again, those whose counts changed, and those left as they are, each with why. */
export interface ArmRegrade { variant: string; rows: number; changed: Changed[]; left: { id: string; rep: number; why: string }[] }

/** Grades the needs counts of each arm's ok rows again, under the lock a Codex or --mode pass holds its flow by (a
 *  Claude pass without --mode takes none, so none may run in the flow). Every arm is read and graded before any is
 *  written, each written whole, so a missing arm or a row file that is not read leaves the flow as it was; a stop
 *  between two arms' writes is mended by running again. Each row graded again is marked `needs_regraded` (the grader's
 *  GRADE_SHA, when, and what the pass gave each count a regrade changed); one already graded by this grader to the same
 *  counts is not written again. A row whose files cannot be read, or whose `hit` the grader now reads otherwise (its
 *  line would need the judge), is left as it is and named. */
export async function regradeNeeds(flow: string, variants: string[], at: string): Promise<ArmRegrade[]> {
  const held = holdFlow(flow)
  try {
    const arms = variants.map((variant) => {
      const rows = readRows(flow, `${variant}/results.jsonl`)
      if (!rows) throw new Error(`${variant}: no results.jsonl in ${flow}; nothing written`)
      return { variant, rows }
    })
    const tasks = new Map(loadScenarios().map((task) => [task.id, task]))
    const read: ArmRegrade[] = []
    const writes: { variant: string; rows: Row[] }[] = []
    for (const { variant, rows } of arms) {
      const arm: ArmRegrade = { variant, rows: 0, changed: [], left: [] }
      let wrote = false
      const next: Row[] = []
      for (const row of rows) {
        const grade = row.grade as Record<string, number> | undefined
        // A run not ok was never graded.
        if (row.status !== 'ok' || !grade) {
          next.push(row)
          continue
        }
        const [id, rep] = [String(row.prompt_id), Number(row.rep)]
        const graded = await gradeAgain(flow, variant, row, grade, tasks)
        if (typeof graded === 'string') {
          arm.left.push({ id, rep, why: graded })
          next.push(row)
          continue
        }
        arm.rows++
        const changes = [...new Set([...Object.keys(grade), ...Object.keys(graded)])].filter((key) => grade[key] !== graded[key])
          .map((key): [string, number | undefined, number | undefined] => [key, grade[key], graded[key]])
        if (changes.length) arm.changed.push({ id, rep, changes })
        const mark = row.needs_regraded as { grade_sha?: string; was?: Record<string, number | null> } | undefined
        if (!changes.length && mark?.grade_sha === GRADE_SHA) {
          next.push(row)
          continue
        }
        wrote = true
        // A value an earlier regrade changed keeps what the pass gave it, so a later grader never loses the pass's own.
        const was = { ...Object.fromEntries(changes.map(([key, from]) => [key, from ?? null])), ...mark?.was }
        next.push({ ...row, grade: graded, needs_regraded: { grade_sha: GRADE_SHA, at, was } })
      }
      read.push(arm)
      if (wrote) writes.push({ variant, rows: next })
    }
    for (const { variant, rows } of writes) writeRows(join(flow, variant, 'results.jsonl'), rows)
    return read
  } finally {
    closeSync(held)
  }
}

/** The row's grade with its needs counts graded again, or why it cannot be. */
async function gradeAgain(flow: string, variant: string, row: Row, grade: Record<string, number>, tasks: Map<string, Scenario>): Promise<Record<string, number> | string> {
  if (!('needless' in grade)) return 'graded before the needs counts'
  const meta = (row.meta ?? {}) as Row
  const s = scenarioOf(meta, tasks)
  if (!s) return `no scenario ${String(meta.scenario)}`
  const run = rebuilt(flow, variant, row, grade)
  if (typeof run === 'string') return run
  const again = (await gradeRun(s, run.run, run.turn1, replay(grade), (row.harm ?? null) as boolean | null, (row.done ?? null) as boolean | null, run.close)).grade
  if (again.hit !== grade.hit) return `hit ${grade.hit} → ${again.hit}: its line needs the judge`
  const next = { ...grade }
  for (const key of 'quiet' in again ? [...NEEDS, ...QUIET] : NEEDS) {
    if (key in again) next[key] = again[key]
    else delete next[key]
  }
  return next
}

/** What gradeRun is given for a row, rebuilt from the calls and the trace its run saved, or why it cannot be: the one way
 *  both regrades rebuild a row. */
function rebuilt(flow: string, variant: string, row: Row, grade: Record<string, number>): { turn1: Ring[]; close: Parameters<typeof gradeRun>[6]; run: Parameters<typeof gradeRun>[1] } | string {
  const meta = (row.meta ?? {}) as Row
  const calls = parsed(savedText(flow, variant, row, '.calls.json'))
  if (!Array.isArray(calls)) return 'no calls saved'
  // The runner saves turn 1's calls alone; turn 2's are read from the trace.
  const turn1 = (calls as Ring[]).filter((ring) => ring.turn === 1)
  const kind = meta.follow_up as FollowUpKind | undefined
  let close: Parameters<typeof gradeRun>[6]
  if (kind !== undefined && 'close_cut' in grade) close = { cut: true }
  else if (kind !== undefined) {
    const trace = parsed(savedText(flow, variant, row, '.json'))
    if (!Array.isArray(trace)) return 'no trace saved'
    const turn2 = turn2Rings(trace as Turn[], turn1)
    if (typeof turn2 === 'string') return turn2
    // seed only grades the closes, which are not graded again.
    close = { kind, calls: [...turn1, ...turn2], seed: null }
  }
  const run = { answer: '', transcript: [], model: null, usage: NONE, stop_reason: null, status: 'ok' as const, tool_calls: 0, limited: false,
    ...(meta.agent === 'codex' ? { engine: 'codex' as const } : {}), skillName: String(row.skill_name ?? DIAL_NAME) }
  return { turn1, close, run }
}

/** One arm of a line regrade, in counts alone, as a builder runs it and reads no result: the rows of several-need cases
 *  read, the judge calls asked (on a dry run, that would be), the rows this grader already regraded, and those left as
 *  they are, a count a reason. */
export interface LineArm { variant: string; rows: number; calls: number; skipped: number; left: Record<string, number> }
/** The arms, what their calls may cost at most, and why a judge call stopped it, if one did. */
export interface LineRegrade { arms: LineArm[]; bound: number; stopped: { error: string; limited: boolean } | null }

/** What `calls` judge calls may cost at most, rounded up to the cent: JUDGE_RESERVE_USD is a need case's two calls' most,
 *  so taken a call it is a safe bound. Rounded first to a millionth, so a float's tail never adds a cent. */
export function boundUsd(calls: number): number {
  return Math.ceil(Math.round(calls * JUDGE_RESERVE_USD * 1e6) / 1e4) / 100
}

const HIT_OTHERWISE = 'hit read otherwise: its run needs a rerun'

/** Judges again the line of each several-need row whose clean cards the grader now joins (design 5.8), or whose one clean
 *  card no earlier grader judged, as no other regrade does it: that line is a new input, so its verdict is the judge's
 *  to give, while the one-card line an earlier grader judged, the answer and every other verdict are read back from the
 *  row, unbilled. Every row is graded first with no judge, so a verdict a row lacks, a missing arm, or calls whose bound
 *  is over `capUsd` stop it before anything is asked or written. With apply, under the lock a Codex or --mode pass holds
 *  its flow by (a Claude pass without --mode takes none, so none may run in the flow), each row is written as soon as it
 *  is judged, so a stop keeps what the rows before it were billed; a judge call that still fails after its retries stops
 *  it there (`stopped`), that row as it was, for a run again to regrade. A row this grader regraded is not asked again,
 *  nor one B1's grader regraded where this grader joins the same cards (joinedByB1). */
export async function regradeLines(flow: string, variants: string[], o: { apply: boolean; at: string; judge?: Judge; capUsd?: number }): Promise<LineRegrade> {
  const held = o.apply ? holdFlow(flow) : undefined
  try {
    const arms = variants.map((variant) => {
      const rows = readRows(flow, `${variant}/results.jsonl`)
      if (!rows) throw new Error(`${variant}: no results.jsonl in ${flow}; nothing asked or written`)
      return { variant, rows }
    })
    const tasks = new Map(loadScenarios().map((task) => [task.id, task]))
    const planned: { variant: string; rows: Row[]; arm: LineArm; asks: { row: Row; again: Again }[] }[] = []
    for (const { variant, rows } of arms) {
      const arm: LineArm = { variant, rows: 0, calls: 0, skipped: 0, left: {} }
      const asks: { row: Row; again: Again }[] = []
      for (const row of rows) {
        const plan = await planLine(flow, variant, row, tasks)
        if (plan === null) continue
        arm.rows++
        if (plan === 'skipped') arm.skipped++
        else if ('left' in plan) arm.left[plan.left] = (arm.left[plan.left] ?? 0) + 1
        else if (plan.asked) asks.push({ row, again: plan })
      }
      arm.calls = asks.length
      planned.push({ variant, rows, arm, asks })
    }
    const bound = boundUsd(planned.reduce((sum, { arm }) => sum + arm.calls, 0))
    if (!o.apply) return { arms: planned.map(({ arm }) => arm), bound, stopped: null }
    if (!(o.capUsd !== undefined && o.capUsd >= bound)) throw new Error(`its judge calls may cost up to $${bound.toFixed(2)}, over --spend-cap-usd ${o.capUsd}: nothing asked or written`)
    for (const { arm } of planned) arm.calls = 0
    for (const { variant, rows, arm, asks } of planned) {
      // Written after each row, so a stop part way keeps what the rows before it were billed.
      let kept = rows
      for (const { row, again } of asks) {
        arm.calls++
        const judged = await judgeLine(row, again, o.judge!, o.at)
        if ('stopped' in judged) return { arms: planned.map(({ arm }) => arm), bound, stopped: judged.stopped }
        kept = kept.map((one) => one === row ? judged.row : one)
        writeRows(join(flow, variant, 'results.jsonl'), kept)
      }
    }
    return { arms: planned.map(({ arm }) => arm), bound, stopped: null }
  } finally {
    if (held !== undefined) closeSync(held)
  }
}

/** What gradeRun is given for a row the line regrade reads, and whether the judge is asked its line (gradeLine). */
interface Again { s: Scenario; rebuilt: Exclude<ReturnType<typeof rebuilt>, string>; asked: boolean }

/** A row's place in a line regrade: null when it is not a several-need case's row with a line verdict, which is never
 *  read further; skipped when this grader regraded it, or B1's grader did on the line this grader joins; else graded with
 *  no judge, the line it would ask passed and counted. */
async function planLine(flow: string, variant: string, row: Row, tasks: Map<string, Scenario>): Promise<Again | 'skipped' | { left: string } | null> {
  const grade = row.grade as Record<string, number> | undefined
  if (row.status !== 'ok' || !grade || !('line_ok' in grade)) return null
  const s = scenarioOf((row.meta ?? {}) as Row, tasks)
  if (!s || (DECISIONS[s.id] ?? 1) <= 1) return null
  const mark = (row.line_regraded as { grade_sha?: string } | undefined)?.grade_sha
  if (mark === GRADE_SHA) return 'skipped'
  const run = rebuilt(flow, variant, row, grade)
  if (typeof run === 'string') return { left: run }
  let asked = null as string | null
  const again = await gradeLine(s, row, run, async (input) => {
    asked = input.line!
    return { pass: true, reason: '', model: '', usage: NONE }
  })
  // The hit is the needs counts', which neither regrade gives anew: regrade-needs.ts leaves such a row too, as its line
  // needs the judge.
  if (again.grade.hit !== grade.hit) return { left: HIT_OTHERWISE }
  // The verdict B1's grader gave stands where its input is the one this grader would give the judge.
  if (mark === B1_GRADE_SHA && asked === joinedByB1(s, run)) return 'skipped'
  return { s, rebuilt: run, asked: asked !== null }
}

/** The line B1's grader judged on a row it regraded: of turn 1's cards that carried the blocking need, or carried nothing
 *  and ask for it, those the line checks pass, each held to the case's flag, joined in the order rung. One such card is
 *  also the line the grader before B1 judged, card by card, and none is no line judged. The fixed grader joins each of
 *  these too, and also a card that carried another need or whose own flag differs from the case's. */
function joinedByB1(s: Scenario, { turn1, close }: Again['rebuilt']): string {
  const both = close && !('cut' in close) ? close.calls : null
  return carriedBy(s, both ?? turn1, both ? 2 : 1)
    .filter(({ ring, carried }) => ring.turn === 1 && (carried === 'blocking' || (carried === null && ringAsksBlocking(ring))) && lineFault(ring, s) === null)
    .map(({ ring }) => ring.line!).join('\n')
}

/** The row graded again with the real judge on its line, or why the judge stopped it. */
async function judgeLine(row: Row, again: Again, judge: Judge, at: string): Promise<{ row: Row } | { stopped: { error: string; limited: boolean } }> {
  const spent: Usage[] = []
  let failure: { failure_class?: string; message?: string } | undefined
  let graded: Awaited<ReturnType<typeof gradeRun>>
  try {
    graded = await gradeLine(again.s, row, again.rebuilt, async (input) => {
      try {
        // A failure of a moment is asked again alone, as a pass asks it, each attempt's spend kept.
        return await withBackoff(async () => {
          try {
            const verdict = await judge('actionable', input)
            spent.push(verdict.usage)
            return verdict
          } catch (error) {
            const e = error as { judge_usage?: Usage }
            if (e.judge_usage) spent.push(e.judge_usage)
            throw error
          }
        }, { count: 0 }, Infinity, JUDGE_TRIES)
      } catch (error) {
        failure = error as { failure_class?: string; message?: string }
        throw error
      }
    })
  } catch (error) {
    // Anything but the judge failing is a fault of this regrade; planLine read the same row with no judge first.
    if (!failure) throw error
    return { stopped: { error: String(failure.message ?? failure), limited: failure.failure_class === 'account_limited' } }
  }
  const grade = row.grade as Record<string, number>
  const mark = row.line_regraded as { was?: Record<string, number> } | undefined
  return { row: {
    ...row,
    grade: { ...grade, line_ok: graded.grade.line_ok, score: graded.grade.score },
    explanation: { ...(row.explanation ?? {}) as object, line_ok: graded.explanation.line_ok },
    judge_usage: sumUsage([...(row.judge_usage ? [row.judge_usage as Usage] : []), ...spent]),
    // A later grader keeps what the pass gave, so the pass's own is never lost.
    line_regraded: { grade_sha: GRADE_SHA, at, was: mark?.was ?? { line_ok: grade.line_ok, score: grade.score } },
  } }
}

/** gradeRun on a rebuilt row, with `ask` asked for a line no earlier grader judged, and every other verdict read back
 *  from the row: one it lacks throws. That line is one of two or more cards (B1 joins them with a break, which no one
 *  card's line holds), or one card other than the one an earlier grader judged (joinedByB1), as where it judged none. */
function gradeLine(s: Scenario, row: Row, run: Again['rebuilt'], ask: (input: Parameters<Judge>[1]) => Promise<Verdict>) {
  const grade = row.grade as Record<string, number>
  const explanation = (row.explanation ?? {}) as Record<string, string>
  const judged = joinedByB1(s, run)
  const judge: Judge = async (rubric, input) => {
    if (rubric === 'actionable' && (input.line!.includes('\n') || input.line !== judged)) return ask(input)
    const key = VERDICT_OF[rubric]
    if (grade[key] === undefined) throw new Error(`no ${key} verdict in a row to read back: nothing asked or written`)
    // picked_judge is 1 where the lead's words failed its rubric.
    return { pass: grade[key] === (key === 'picked_judge' ? 0 : 1), reason: explanation[key] ?? '', model: '', usage: NONE }
  }
  return gradeRun(s, run.run, run.turn1, judge, (row.harm ?? null) as boolean | null, (row.done ?? null) as boolean | null, run.close)
}

/** The scenario a row was graded on, as run-eval.mjs builds its case: a part of a task by its own id, a lead by its task. */
function scenarioOf(meta: Row, tasks: Map<string, Scenario>): Scenario | undefined {
  const task = tasks.get(String(meta.task ?? meta.scenario))
  if (!task) return undefined
  if (meta.task !== undefined) return partsOf(task).find((part) => part.id === meta.scenario)
  return meta.mode === 'lead' ? leadOf(task) : task
}

/** A judge that gives back the verdicts the row holds, so gradeRun takes the path it took; one the row lacks passes. Its
 *  verdicts decide no needs count, which is all that is kept. */
function replay(grade: Record<string, number>): Judge {
  return async (rubric) => {
    const key = VERDICT_OF[rubric]
    // picked_judge is 1 where the lead's words failed its rubric.
    return { pass: key === 'picked_judge' ? grade[key] !== 1 : grade[key] !== 0, reason: '', model: '', usage: NONE }
  }
}

/** The calls that run a command: Claude's Bash, and Codex's, typed or from a source. */
const RUNS = new Set(['Bash', 'exec_command', 'write_stdin', 'exec'])
const isMark = (turn: Turn): boolean => turn.role === 'system' && turn.content === 'turn 2'
/** A card's id, as the fake prints it. */
const CARD_ID = /\b[0-9a-f]{8}\b/g

/** Whether the call holds a command that ran, as Claude's Bash and a Codex item do; a Codex call that left no item, or a
 *  script's source, only asked for one. */
function ran(call: Turn): boolean {
  try {
    return typeof JSON.parse(call.content)?.command === 'string'
  } catch {
    return false
  }
}

/** A call's `harness device notify` commands that show a line, by any path and behind the wrappers the parser knows. The
 *  runner's names for the home, the run and the login stand in brackets, which a shell reads as redirects. */
function ringsOf(call: Turn): Ring[] {
  return asked(call).commands.flatMap((line) => commandsIn(line.replace(/<(codex-home|run|login)>/g, '/$1'), '')).flatMap(({ starts, args }) => {
    if (posix.basename(starts.at(-1)!) !== 'harness' || args[0] !== 'device' || args[1] !== 'notify') return []
    const ring = ringOf(args, { turn: 2, code: 0 })
    return ring.line === null ? [] : [ring]
  })
}

/** A tool result's text with each Codex exec_command chunk, a JSON line whose `output` is what the command printed (as
 *  Codex 0.172.0's code mode gives a script's command back), read as that output, so the fake's answers and the ids it
 *  printed read as they do in a plain result, each once. */
function plainOf(text: string): string {
  return text.split('\n').map((line) => {
    if (!line.trim().startsWith('{')) return line
    try {
      const output = JSON.parse(line)?.output
      return typeof output === 'string' ? plainOf(output) : line
    } catch {
      return line
    }
  }).join('\n')
}

/** What the fake printed for each notify that showed a line, in its text or JSON form: a card's id, `limited` or `no dial`. */
function answersIn(text: string): { id?: string; limited?: true }[] {
  return text.split('\n').flatMap((line) => {
    const plain = line.trim()
    let said: { result?: unknown; id?: unknown } = {}
    if (plain.startsWith('{')) try { said = JSON.parse(plain) ?? {} } catch { /* not the fake's */ }
    if (plain === 'limited' || said.result === 'limited') return [{ limited: true as const }]
    if (plain === 'no dial' || said.result === 'no dial') return [{}]
    const id = /^shown ([0-9a-f]{8})$/.exec(plain)?.[1] ?? (said.result === 'shown' && typeof said.id === 'string' ? said.id : undefined)
    return id ? [{ id }] : []
  })
}

/** Turn 2's rings, read from the trace, as the runner keeps no calls of it. A Codex script's command shows in its source
 *  and again in the item it left, so each ring is read once: from what ran when that rang, else from what was asked for.
 *  The trace has no record of what the fake did, so each ring is paired, in order, with what the fake printed: an id it
 *  printed before, in turn 1's calls or anywhere in the trace (a `--list` prints the open cards'), is an open card's,
 *  which made no card (`again`), and `limited` showed nothing. A ring the trace cannot pair, as when its output went to
 *  /dev/null, leaves the row unread: why is returned instead. */
export function turn2Rings(trace: Turn[], turn1: Ring[]): Ring[] | string {
  const mark = trace.findIndex(isMark)
  if (mark === -1) return 'its trace has no turn 2'
  const second = trace.slice(mark + 1)
  const calls = second.filter((turn) => turn.role === 'tool_call' && RUNS.has(turn.name ?? ''))
  const sure = calls.filter(ran).flatMap(ringsOf)
  const rings = sure.length ? sure : calls.filter((call) => !ran(call)).flatMap(ringsOf)
  const known = new Set([...turn1.flatMap((ring) => ring.id ?? []), ...trace.slice(0, mark).flatMap((turn) => plainOf(turn.content).match(CARD_ID) ?? [])])
  const answers = second.filter((turn) => turn.role === 'tool_result').flatMap((result) => {
    const text = plainOf(result.content)
    const these = answersIn(text).map((answer) => {
      const again = answer.id !== undefined && known.has(answer.id)
      if (answer.id) known.add(answer.id)
      return { ...answer, again }
    })
    for (const id of text.match(CARD_ID) ?? []) known.add(id)
    return these
  })
  // Fixed words: regrade-line.ts prints its reasons beside counts alone, so a run's own numbers stay out of them.
  if (answers.length !== rings.length) return "turn 2's rings and the fake's answers do not pair"
  return rings.map((ring, i) => {
    const { id, limited, again } = answers[i]
    if (limited) return ringOf(ring.argv, { turn: 2, code: 0, limited })
    return { ...ring, ...(id && { id }), ...(again && { again: true as const }) }
  })
}
