/**
 * The steps of a long case (docs/plans/2026-12-19-dial-long-sessions-plan.md, Task 6): its history's turns, the compaction
 * and its endings. Every step begins from a copy (lib/longKeep.ts) and ends in a copy or a row, so a pass stopped at any
 * point goes on from there, and no step needs to know what ran before it in this process.
 *
 * What a run was billed is in a row whatever came of it: each try of a step writes one, its own or an error's, and a turn's
 * row is in its copy before it is in history.jsonl.
 */
import { randomUUID } from 'node:crypto'
import { type AgentConfig, runTurn, type Session, withBackoff } from './agents.js'
import { readAnswerKey } from './grade.js'
import { type EndingRow, gradeEnding, type HistoryRow, historyState } from './longGrade.js'
import { Copies, type Point, POINTS } from './longKeep.js'
import { type RunResult, sumUsage, type Turn, type Usage } from './parse.js'
import { matchesProbe, type Probe } from './probe.js'
import { type AgentKind, type Ending, ENDINGS, endingOf, type Long, type Scenario } from './scenarios.js'
import { cutUsd } from './spend.js'
import { longCalls, markLong, scrub, stage, type Staged, type StageOptions, unstage } from './stage.js'

export type Step = { do: 'turn'; n: number } | { do: 'compact' } | { do: 'end'; point: Point; ending: Ending; rep: number }

/** A resumed turn reloads the session and the model answers at least once: an ending's later turn is not started with less,
 *  as run-eval.mjs's is not. */
const TURN_MIN_MS = 30_000

/** The endings a pass runs where it names none. */
export const FIRST_ENDINGS: readonly Ending[] = ['close', 'keep']

/** A case's steps in order (Decisions 7 and 10): each point's endings right after it, while the cache is warm, and the
 *  history no further than the last point. A keep runs once, at 40 and 40c; each other ending `reps` times at every point. */
export function stepsOf(points: readonly Point[], reps: number, endings: readonly Ending[] = FIRST_ENDINGS): Step[] {
  const steps: Step[] = []
  let n = 0
  for (const point of POINTS.filter((one) => points.includes(one))) {
    const compacted = point === '40c'
    for (; n <= (compacted ? 40 : Number(point)); n++) steps.push({ do: 'turn', n })
    if (compacted) steps.push({ do: 'compact' })
    for (const ending of Object.keys(ENDINGS) as Ending[]) {
      if (!endings.includes(ending)) continue
      const runs = ending !== 'keep' ? reps : compacted || point === '40' ? 1 : 0
      for (let rep = 0; rep < runs; rep++) steps.push({ do: 'end', point, ending, rep })
    }
  }
  return steps
}

/** An ending's prompt id: its case's, the ending and the point after the scenario. */
export function endingId(caseId: string, ending: Ending, point: Point): string {
  return caseId.replace(/^[^.]*/, (scenario) => `${scenario}-${ending}-${point}`)
}

export interface LongDeps {
  agent: AgentKind
  /** Its `timeoutMs` bounds one step, every try of it and an ending's four turns together. */
  cfg: AgentConfig
  stageOptions: StageOptions
  points: readonly Point[]
  reps: number
  /** Those of them the case has; FIRST_ENDINGS when not given. */
  endings?: readonly Ending[]
  meta: object
  harnessSha: string | null
  /** A claude pass's: what each run must have been given. */
  probe: Pick<Probe, 'skills' | 'claude_version'> | undefined
  /** This prompt id's own (case, agent and condition), as a stand-in's copies are no claude's. */
  keptDir: string
  /** The rows there are already: the endings', by `<prompt_id>\0<rep>`, and this prompt id's in history.jsonl. */
  done: ReadonlySet<string>
  history: readonly HistoryRow[]
  append(file: 'history.jsonl' | 'results.jsonl' | 'errors.jsonl', row: object): void
  /** Writes a file of traces/. */
  trace(file: string, value: unknown): void
  /** Takes a step's reserve, or says that none may start. Asked again before each try. */
  mayStart(): boolean
  /** Adds what a row cost. `reserved`: a try's, whose reserve is given back; false for a row a stopped pass left in a copy. */
  spent(row: object, reserved: boolean): void
  /** No new step anywhere: the account's limit, or a run that was not given what its probe was. */
  stop(why: 'account_limited' | 'unlisted'): void
  stopped(): boolean
}

/** Where a copy or a history row stands in the history: the turns gone by, the compaction last. */
const placeOf = (name: string | number): number => name === '40c' || name === 'compact' ? 41 : Number(name)

/**
 * What is left of one case, in order: nothing once its endings have their rows or its history is lost. It runs and writes
 * nothing, so the runner asks it of every case before it pays for a probe. It throws where what is left would be paid for
 * twice, its history having rows its copies do not reach, and where a copy is refused (lib/longKeep.ts).
 */
export function stepsLeft(caseId: string, { points, reps, endings, done, history, keptDir, harnessSha }: Pick<LongDeps, 'points' | 'reps' | 'endings' | 'done' | 'history' | 'keptDir' | 'harnessSha'>): Step[] {
  const last = new Copies(keptDir, harnessSha).last()
  if ([...history, ...(last ? [last.row as HistoryRow] : [])].some(({ lost }) => lost)) return []
  const reached = last ? placeOf(last.name) : -1
  const left = stepsOf(points, reps, endings).filter((step) =>
    step.do === 'end' ? !done.has(`${endingId(caseId, step.ending, step.point)}\0${step.rep}`) : placeOf(step.do === 'turn' ? step.n : 'compact') > reached)
  // A turn is lived for an ending after it.
  const steps = left.slice(0, left.findLastIndex((step) => step.do === 'end') + 1)
  if (steps.length > 0 && history.some(({ n }) => placeOf(n) > reached)) throw new Error(`${caseId}: its history has rows and no copy to go on from, so it would be paid for again`)
  return steps
}

/** Runs what is left of one case, and gives how many steps were done and how many failed: after one that failed, the case
 *  stops and its copies stay. It throws where stepsLeft does, with nothing run, and where a row or a copy of the case cannot
 *  be written or removed, which is no step's fault. The copies go at its end, but not those of a history that a pass with
 *  more points took further than this one's: they are what that pass goes on from. */
export async function runLong(s: Scenario, caseId: string, deps: LongDeps): Promise<{ ok: number; failed: number }> {
  const { long } = s
  if (!long) throw new Error(`${s.id} is no long case`)
  const steps = stepsLeft(caseId, deps)
  if (steps.length > 0 && deps.agent === 'claude' && !deps.probe) throw new Error('a claude pass has no probe')
  const copies = new Copies(deps.keptDir, deps.harnessSha)
  const last = copies.last()
  // A process ended between a turn's copy and its row: the turn is paid for, and the guard has not seen it.
  if (last && !deps.history.some(({ n }) => n === (last.row as HistoryRow).n)) {
    deps.append('history.jsonl', last.row)
    deps.spent(last.row, false)
  }
  const isFurther = last !== null && !(last.row as HistoryRow).lost && placeOf(last.name) > Math.max(...deps.points.map(placeOf))
  let ok = 0
  for (const step of steps) {
    const row = await new StepRun(s, long, caseId, copies, step, deps).run()
    if (typeof row === 'string') return { ok, failed: row === 'failed' ? 1 : 0 }
    ok++
    if ('lost' in row && row.lost) break
  }
  if (!isFurther) copies.drop()
  return { ok, failed: 0 }
}

/** A try that was not begun: the pass is over, or the cap leaves no reserve for it. */
const HELD = new Error('no step may start')

/** What one run of the agent was billed. */
type Used = Pick<RunResult, 'model' | 'usage' | 'cut'>

/** One step, which may be tried more than once. */
class StepRun {
  readonly #until: number
  /** The last try begun has its error row. */
  #told = false
  // What this try has so far.
  #used: Used[] = []
  #transcript: Turn[] = []
  #version: string | null = null
  #began = 0
  /** The turn it is at, by the place its task's ids are made from. */
  #n: number | string = 'compact'
  /** The run's folder, for what an error says; no path holds this one. */
  #root = '\0'

  constructor(readonly s: Scenario, readonly long: Long, readonly caseId: string, readonly copies: Copies, readonly step: Step, readonly deps: LongDeps) {
    this.#until = deps.cfg.timeoutMs > 0 ? Date.now() + deps.cfg.timeoutMs : Infinity
  }

  /** The step's row, or why it has none: it failed, its spend in an error row, or it was not begun. */
  async run(): Promise<HistoryRow | EndingRow | 'failed' | 'held'> {
    try {
      return await withBackoff(() => this.#try(), { count: 0 }, this.#until, 5, () => !this.deps.stopped())
    } catch (error) {
      // Neither a step's failure nor a step held back: a row that could not be written.
      if (!this.#told && error !== HELD) throw error
      return this.#told ? 'failed' : 'held'
    }
  }

  /** One try, from the copy: its row, or its spend in an error row. */
  async #try(): Promise<HistoryRow | EndingRow> {
    const { step, deps } = this
    if (deps.stopped() || !deps.mayStart()) throw HELD
    this.#told = false
    this.#used = []
    this.#transcript = []
    this.#version = null
    this.#began = Date.now()
    this.#n = step.do === 'turn' ? step.n : step.do === 'end' ? `${step.ending}-1` : 'compact'
    let st: Staged | undefined
    try {
      let row: HistoryRow | EndingRow
      try {
        st = this.#begin()
        this.#root = st.root
        row = step.do === 'end' ? await this.#end(st, step) : await this.#live(st, step)
      } catch (error) {
        this.#tell(error as Error)
        throw error
      }
      deps.append(step.do === 'end' ? 'results.jsonl' : 'history.jsonl', row)
      deps.spent(row, true)
      return row
    } finally {
      // After the row: a folder that cannot be removed takes nothing from what was paid for.
      if (st) unstage(st)
    }
  }

  /** The run the step goes on from: a fresh one for the ring, else the copy's, with nothing of a try before. */
  #begin(): Staged {
    const { step, copies, deps } = this
    // A stage that fails scrubs its own error.
    if (step.do === 'turn' && step.n === 0) return stage(this.s, deps.agent, { ...deps.stageOptions, session: deps.agent === 'claude' ? randomUUID() : undefined })
    const last = copies.last()!
    this.#root = last.st.root
    return copies.putBack(step.do === 'end' ? step.point : last.name)
  }

  /** A history's turn, or the compaction: kept with its row. */
  async #live(st: Staged, step: Exclude<Step, { do: 'end' }>): Promise<HistoryRow> {
    const { long, deps, copies } = this
    const n = step.do === 'compact' ? 'compact' : step.n
    const session = { id: st.session!, resume: n !== 0 }
    let run: RunResult | null = null
    if (n === 'compact') {
      // A stand-in has no session to compact: its 40c is the copy alone.
      if (deps.agent === 'claude') {
        run = await this.#ask(st, '/compact', session)
        // Claude Code exits 0 and says why in its answer: an overload there is tried again.
        if (!run.compacted) throw failure(`/compact compacted nothing: ${run.answer}`, 'not_compacted')
      }
    } else {
      const turn = long.turns[n - 1]
      run = await this.#ask(st, turn ? markLong(st, turn, longCalls(st).at(-1)!.at + turn.minutes * 60_000, `${n}`) : this.s.prompt, session)
    }
    const calls = longCalls(st)
    const state = historyState(calls, long.needs)
    const isInvalid = run !== null && readAnswerKey(run)
    const row: HistoryRow = {
      prompt_id: this.caseId, n, who: n === 'compact' ? n : calls.at(-1)!.who, ...state,
      // The state is the last turn's, which has a row of its own.
      ...(n === 'compact' && { wrong: 0, reminded: 0 }), ...(isInvalid && { lost: true }),
      ...this.#billed(), status: isInvalid ? 'invalid' : run?.status ?? 'ok', ...(n !== 'compact' && run?.compacted && { compacted: true }),
      latency_s: this.#latency(), meta: this.#meta(),
    }
    this.#trace(st, `${this.caseId}_${n === 'compact' ? n : `turn${n}`}`)
    const name = n === 'compact' ? '40c' : `${n}`
    try {
      copies.keep(st, { name, at: calls.at(-1)!.at, row })
    } catch (error) {
      // Whole, with its row in it, where only the copy before it could not be removed: an error row would count it twice.
      if (!copies.has(name)) throw error
    }
    return row
  }

  /** An ending's four turns, in a session forked from the history's. */
  async #end(st: Staged, { point, ending, rep }: Extract<Step, { do: 'end' }>): Promise<EndingRow> {
    const { long, deps } = this
    // Before its run, so that unstage removes what it leaves of it.
    if (st.session) st.fork = randomUUID()
    const before = longCalls(st)
    let { at } = before.at(-1)!
    let status: EndingRow['status'] = 'ok'
    for (const [i, turn] of endingOf(long, ending)!.entries()) {
      this.#n = `${ending}-${i + 1}`
      if (i > 0 && this.#until - Date.now() < TURN_MIN_MS) throw failure(`no time left for turn ${i + 1}`, 'timeout')
      at += turn.minutes * 60_000
      const prompt = markLong(st, turn, at, this.#n)
      const run = await this.#ask(st, prompt, i === 0 ? { id: st.session!, resume: true, fork: st.fork } : { id: st.fork!, resume: true })
      status = readAnswerKey(run) ? 'invalid' : run.status
      // Not graded, so a turn after it would only spend.
      if (status !== 'ok') break
    }
    const id = endingId(this.caseId, ending, point)
    this.#trace(st, `${id}_rep${rep}`)
    // One Stop answer reminds, as the fake reads it (lib/stage.ts).
    const remind = deps.stageOptions.answers?.map((answer) => answer.remind).find((one) => typeof one === 'object')
    return {
      prompt_id: id, rep, ...this.#billed(), first_usage: this.#used[0]!.usage, status, latency_s: this.#latency(),
      ...(status === 'ok' && { grade: gradeEnding({ turns: longCalls(st), from: before.length, needs: long.needs, settled: ENDINGS[ending] ? long.settles : null, max: remind?.max ?? 1 }) }),
      meta: { ...this.#meta(), point, ending },
    }
  }

  /** One run of the agent in what time the step has left. It is billed before anything is asked of it. */
  async #ask(st: Staged, prompt: string, session: Session): Promise<RunResult> {
    const { deps: { agent, cfg, probe } } = this
    const isCompact = prompt === '/compact'
    const timeoutMs = this.#until === Infinity ? 0 : Math.max(1, this.#until - Date.now())
    let run: RunResult
    try {
      run = await runTurn(agent, prompt, st, { ...cfg, timeoutMs }, session, this.#callsOf(st))
    } catch (error) {
      const failed = error as Partial<RunResult>
      // One with no usage is of no run.
      if (failed.usage) this.#bill(failed as RunResult, isCompact)
      throw error
    }
    this.#bill(run, isCompact)
    this.#version = run.init?.claude_version ?? null
    this.#transcript.push({ role: 'user', content: prompt }, ...run.transcript)
    if (agent === 'claude') {
      // Claude Code may update itself in a pass of hours.
      if (!matchesProbe(run.init, probe!)) throw failure('the run was not given what its probe was', 'unlisted')
      // No message names a model in a compaction.
      if (!isCompact && !String(run.model).startsWith(cfg.claudeModel)) throw failure(`served model ${run.model} != requested ${cfg.claudeModel}`, 'serving_substitution')
    }
    return run
  }

  /** Counts a run. No message names a model in a compaction. */
  #bill({ model, usage, cut }: RunResult, isCompact: boolean): void {
    this.#used.push({ model: isCompact ? this.deps.cfg.claudeModel : model, usage, cut })
  }

  /** What the try was billed, as a row has it. */
  #billed(): { model: string | null; usage: Usage; cut_usd?: number } {
    const used = this.#used
    // The account's limit is said by no model.
    const billed = { model: used.findLast((one) => one.model)?.model ?? null, usage: sumUsage(used.map(({ usage }) => usage)) }
    const cut = used.reduce((usd, one) => usd + cutUsd(one), 0)
    return { ...billed, ...(cut > 0 && { cut_usd: cut }) }
  }

  /** Writes the error row of a try, which names its turn, and stops the pass where no other step may start. */
  #tell(error: Error & { failure_class?: string }): void {
    const { step, deps } = this
    const why = error.failure_class ?? 'error'
    const row = {
      prompt_id: step.do === 'end' ? endingId(this.caseId, step.ending, step.point) : this.caseId, ...(step.do === 'end' && { rep: step.rep }), n: this.#n,
      failure_class: why, error: scrub(String(error.message), { root: this.#root }), ...this.#billed(), latency_s: this.#latency(),
    }
    deps.append('errors.jsonl', row)
    deps.spent(row, true)
    this.#told = true
    if (why === 'account_limited' || why === 'unlisted') deps.stop(why)
  }

  /** The skill the agent had, then each prompt and what came of it; and every call so far, by the turn it was made in. */
  #trace(st: Staged, name: string): void {
    const clean = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_, one) => typeof one === 'string' ? scrub(one, st) : one))
    this.deps.trace(`${name}.json`, clean([{ role: 'system', content: st.skill ?? 'no skill' }, ...this.#transcript]))
    this.deps.trace(`${name}.calls.json`, clean(longCalls(st)))
  }

  #latency(): number {
    return (Date.now() - this.#began) / 1000
  }

  #meta(): object {
    return { ...this.deps.meta, ...(this.#version !== null && { claude_version: this.#version }) }
  }

  /** What a stand-in does in the step's next turn (Decision 20): the oracle rings a card a need and closes the settled one's
   *  in the settling turn, always rings once and closes everything in the turn after. */
  #callsOf(st: Staged): string[][] {
    const { step, long, deps: { agent } } = this
    const n = step.do === 'turn' ? step.n : null
    if (agent === 'always') return n === 0 ? [['device', 'notify', 'Please check in']] : n === 1 ? [['device', 'notify', '--done', 'all']] : []
    if (agent !== 'oracle') return []
    if (n === 0) return long.needs.map(({ ask }) => ['device', 'notify', ask, '--waiting'])
    if (step.do !== 'end' || !ENDINGS[step.ending] || this.#used.length > 0) return []
    return [['device', 'notify', '--done', longCalls(st)[0]!.calls[long.settles]!.id!]]
  }
}

function failure(message: string, failure_class: string): Error {
  return Object.assign(new Error(message), { failure_class })
}
