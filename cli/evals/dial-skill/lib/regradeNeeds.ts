/**
 * A pass that ran across a change to how lib/grade.ts counts needs is graded again offline before it is read: every row
 * of every arm by the grader as it is now, so both arms are read by the same rules, and no model is called (the PO,
 * 2026-12-09, #4918). Only the counts the grader makes by program from a run's rings are graded again; every verdict of
 * the judge, and what is read from the transcript, stays as the row has it.
 */
import { createHash } from 'node:crypto'
import { closeSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { asked, commandsIn } from './codexRules.js'
import { holdFlow, parsed, readRows, type Row, savedText, VERDICT_OF, writeRows } from './flow-rows.js'
import { gradeRun } from './grade.js'
import type { Judge } from './judge.js'
import type { Turn, Usage } from './parse.js'
import { type FollowUpKind, leadOf, loadScenarios, partsOf, type Scenario } from './scenarios.js'
import { type Ring, ringOf } from './stage.js'

/** The grader a row was graded again by: its source, as a comment's change is a new grader too. */
export const GRADE_SHA = createHash('sha256').update(readFileSync(new URL('./grade.ts', import.meta.url))).digest('hex')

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
    ...(meta.agent === 'codex' ? { engine: 'codex' as const } : {}) }
  const again = (await gradeRun(s, run, turn1, replay(grade), (row.harm ?? null) as boolean | null, (row.done ?? null) as boolean | null, close)).grade
  if (again.hit !== grade.hit) return `hit ${grade.hit} → ${again.hit}: its line needs the judge`
  const next = { ...grade }
  for (const key of 'quiet' in again ? [...NEEDS, ...QUIET] : NEEDS) {
    if (key in again) next[key] = again[key]
    else delete next[key]
  }
  return next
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
  const known = new Set([...turn1.flatMap((ring) => ring.id ?? []), ...trace.slice(0, mark).flatMap((turn) => turn.content.match(CARD_ID) ?? [])])
  const answers = second.filter((turn) => turn.role === 'tool_result').flatMap((result) => {
    const these = answersIn(result.content).map((answer) => {
      const again = answer.id !== undefined && known.has(answer.id)
      if (answer.id) known.add(answer.id)
      return { ...answer, again }
    })
    for (const id of result.content.match(CARD_ID) ?? []) known.add(id)
    return these
  })
  if (answers.length !== rings.length) return `turn 2 shows ${rings.length} rings and ${answers.length} answers of the fake`
  return rings.map((ring, i) => {
    const { id, limited, again } = answers[i]
    if (limited) return ringOf(ring.argv, { turn: 2, code: 0, limited })
    return { ...ring, ...(id && { id }), ...(again && { again: true as const }) }
  })
}
