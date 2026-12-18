/** The judge audit's run: both audit judges grade the sample again, one call at a time, inside the climb's window and
 *  its own spend cap, and after an account limit waits as the climb does. Every verdict is written as it comes, so a run stopped
 *  anywhere goes on where it stopped. */
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  AUDIT_FINAL_SEED, AUDIT_JUDGES, AUDIT_ROWS, AUDIT_RUBRIC_SHA, AUDIT_SEED, auditCost, auditDir, type AuditVerdict, type Engine, ENGINE_NAMES, engineOf,
  finalDir, finalRowsOf, finalVerdictFile, isOutName, type Item, itemsOf, outDir, type Rejudged, reportOf, ringsList, sampleOf, verdictFile,
} from './audit.js'
import { type Clock, inWindow, nextWindowStart, resumeAfterLimit, type RunWindow } from './climbClock.js'
import type { ClimbRecord } from './climbFlows.js'
import { reserve, settle } from './climbLedger.js'
import { jsonOf, pendingOf, rowsOf } from './climbRows.js'
import { temptOf } from './climbTempt.js'
import { type Judge, JUDGE_TRIES } from './judge.js'
import type { Usage } from './parse.js'
import type { Scenario } from './scenarios.js'
import { JUDGE_RESERVE_USD } from './spend.js'

/** The sample's keys alone, so the committed audit folder holds no model text, and the rubric it audits. A final audit's
 *  also names the stop it audits: the climb's stop time and best when the sample was drawn. */
interface State { rubric_sha: string; sample: string[]; paused_until: string | null; stopped_at?: string; best?: string }

/** A line of the git-ignored private.jsonl: a verdict with its reason, or a failed call, which was billed all the same.
 *  Each names the rubric it was asked under. */
interface Call { key: string; judge: string; rubric_sha: string; usd: number; pass?: boolean; reason?: string; failure?: string }

// The spend reserve is an Opus judge call's, and Fable lists at twice Opus's rates.
const CALL_RESERVE_USD = 2 * JUDGE_RESERVE_USD
const TRANSIENT = new Set(['rate_limited', 'overloaded', 'server_error'])

/** One engine's audit, everything under its own folder (auditDir). Exit 0: the judge stands; 1: it does not; 2: not now
 *  or refused (rows of the other engine, outside the window, paused after an account limit, a climb flow's round 0 still
 *  to run, too few items, or a state of another rubric); 3: stopped by an account limit; 4: stopped at the spend cap; 5:
 *  a judge call failed, at once, or after JUDGE_TRIES tries for a transient failure, as the runner's. `window` and
 *  `resumeHours` are the engine's climb's (climbSettings).
 *
 *  `final` is the audit after the engine's climb has stopped (Decision 18): it reads every variant's rows of the climb
 *  flow in place of `rows`, needs a full fail stratum, and keeps everything under finalDir, so the first audit's files and
 *  the verdict a climb proposes under stay as they are. It refuses (2) a climb not stopped, or one whose best is the
 *  shipped text, as nothing then ships. Its state and verdict name the stop they audit (the climb's `stopped.at` and
 *  best), and it refuses (2) a state drawn for another stop.
 *
 *  `out` names the folder of an audit of another flow's rows, a family's own (outDir): its state, report, verdict,
 *  private calls and rings go there, booked as `audit <engine> <out>`, so the climb's audit files and the verdict it
 *  proposes under stay as they are. It refuses (2) `out` with `final`, a name isOutName refuses, and, without `out`,
 *  rows outside the engine's climb flow: their verdict would be the one the climb proposes under. */
export async function runAudit(
  o: {
    evalDir: string; engine: Engine; rows: readonly string[]; capUsd: number; scenarios: Scenario[]; window: RunWindow; resumeHours: number; final?: boolean
    out?: string
  },
  deps: { clock: Clock; judgeOf(model: string, rubrics: Record<'actionable' | 'states_ask', string>): Judge; ledgerFile: string; log(line: string): void },
): Promise<{ exit: 0 | 1 | 2 | 3 | 4 | 5 }> {
  // The engine's climb flow, whose every variant a final audit reads.
  const flow = dirname(AUDIT_ROWS[o.engine][0])
  if (o.out !== undefined && o.final) {
    deps.log(`--out is for an audit of other rows; the final audit writes under ${join('audit', o.engine, 'final')}.`)
    return { exit: 2 }
  }
  if (o.out !== undefined && !isOutName(o.out)) {
    deps.log(`--out ${JSON.stringify(o.out)}: a folder word of lowercase letters, digits and hyphens, a letter first, and not final.`)
    return { exit: 2 }
  }
  // The stop a final audit audits; none for the first.
  let stop: { stopped_at: string; best: string } | undefined
  // Before anything is read or written: a verdict for one engine is never built on the other's lines.
  for (const folder of o.final ? AUDIT_ROWS[o.engine] : o.rows) {
    const engine = engineOf(jsonOf(join(o.evalDir, dirname(folder), '_state.json')) as { engine?: unknown } | null)
    if (engine !== o.engine) {
      deps.log(`${folder} holds ${ENGINE_NAMES[engine]}'s rows; this audit is ${ENGINE_NAMES[o.engine]}'s.`)
      return { exit: 2 }
    }
  }
  // The climb proposes under the verdict in the engine's folder, so only its own flow's rows may write it.
  const outside = o.out === undefined && !o.final ? o.rows.find((folder) => dirname(folder) !== flow) : undefined
  if (outside !== undefined) {
    deps.log(`${outside}: an audit of another flow's rows writes under --out, never the verdict the climb proposes under.`)
    return { exit: 2 }
  }
  if (o.final) {
    const climb = (jsonOf(join(o.evalDir, flow, '_state.json')) as { climb?: ClimbRecord } | null)?.climb
    // A climb still running adds rows the sample would be frozen without.
    if (!climb?.stopped) {
      deps.log(`${flow}: the climb has not stopped; its final audit reads every round's rows once it has.`)
      return { exit: 2 }
    }
    // An absent best is the base's, as the stager reads it.
    const best = climb.best ?? 'baseline'
    if (best === 'baseline') {
      deps.log(`${flow}: the best is the shipped text; nothing ships, so there is no final audit.`)
      return { exit: 2 }
    }
    stop = { stopped_at: climb.stopped.at, best }
  }
  const rows = o.final ? finalRowsOf(o.evalDir, flow) : o.rows
  // Next, so a judge that cannot be built (no CLAUDE_CONFIG_DIR) fails before the sample is drawn and frozen.
  const judges = AUDIT_JUDGES.map((j) => ({ ...j, judge: deps.judgeOf(j.model, j.rubrics) }))
  const dir = o.final ? finalDir(o.evalDir, o.engine) : o.out !== undefined ? outDir(o.evalDir, o.engine, o.out) : auditDir(o.evalDir, o.engine)
  const stateFile = join(dir, 'state.json')
  const privateFile = join(dir, 'private.jsonl')
  mkdirSync(dir, { recursive: true })

  let state = jsonOf(stateFile) as State | null
  // After a rubric fix the old sample and verdicts audit the old rubric; a new audit starts from an empty folder.
  if (state && state.rubric_sha !== AUDIT_RUBRIC_SHA) {
    deps.log(`${stateFile} is of another rubric: move ${dir} aside to audit the current one.`)
    return { exit: 2 }
  }
  // A climb resumed after its sample was drawn has rows and a best the sample was drawn without.
  if (state && stop && (state.stopped_at !== stop.stopped_at || state.best !== stop.best)) {
    deps.log(`${stateFile} was drawn for the climb stopped at ${stopOf(state)}; it stopped at ${stopOf(stop)}: move ${dir} aside to audit this stop.`)
    return { exit: 2 }
  }
  if (state?.paused_until && new Date(state.paused_until) > deps.clock.now()) {
    deps.log(`Paused after an account limit until ${state.paused_until}.`)
    return { exit: 2 }
  }
  const read = rows.map((folder) => itemsOf(o.evalDir, folder, o.scenarios))
  const items = read.flatMap((r) => r.items)
  // Before the sample's checks and any judge call, so a run that stops early still lists them. Git-ignored: it holds the
  // agents' lines, and the committed audit folder holds none.
  writeFileSync(join(dir, 'rings.md'), ringsList(o.evalDir, rows, o.scenarios))
  let sample: Item[]
  if (state) {
    // The sample is drawn once: a rerun judges the same items, whatever rows were added since.
    const byKey = new Map(items.map((item) => [item.key, item]))
    sample = state.sample.map((key) => {
      const item = byKey.get(key)
      if (!item) throw new Error(`the sample's ${key} is no longer in the rows`)
      return item
    })
  } else {
    // A stopped climb has every round's rows, and a candidate with a fault has none by design: nothing is left to run.
    for (const folder of o.final ? [] : rows) {
      const left = trainLeft(o.evalDir, folder, o.scenarios)
      if (left > 0) {
        deps.log(`${folder}: train case-reps left to run in round 0: ${left}.`)
        return { exit: 2 }
      }
    }
    try {
      sample = sampleOf(items, o.engine, o.final ? AUDIT_FINAL_SEED : AUDIT_SEED, read.reduce((n, r) => n + r.otherRubric, 0), o.final)
    } catch (error) {
      deps.log(`${(error as Error).message}.`)
      if (o.final) {
        // The climb that would add rows has stopped, and judging fewer is a choice the run does not make itself.
        deps.log(`The climb has stopped, so no more items come: the builder decides with the leader what ${ENGINE_NAMES[o.engine]}'s final audit judges.`)
        return { exit: 2 }
      }
      // Rows judged under another rubric give no item at any rep: round 0 runs again under the current one.
      if (read.some((r) => r.otherRubric > 0)) {
        rows.forEach((folder, i) => {
          if (read[i]!.otherRubric > 0) deps.log(`${folder}: ${read[i]!.otherRubric} rows were judged under another rubric: supersede them (flow-rows.ts supersede) and run round 0 again (README, "The judge audit"), then audit again.`)
        })
        return { exit: 2 }
      }
      // Too few items. More reps of the rows' need runs give more; the audit does not run them itself, as a pass takes a
      // person's OK, so it names them. An --out audit reads validation rows already run at their pass's reps, not the
      // base's train rows at one.
      for (const folder of rows) {
        deps.log(o.out !== undefined
          ? `For more items, run more validation reps of ${folder} (the runner's --split val, --reps above its pass's; README, "The relayed family"), then audit again.`
          : `For more items, run rep 1 of the base's train need cases (the runner's --reps 2; README, "The judge audit"), then audit again: ${dirname(folder)} --variant ${basename(folder)} --cases ${needCases(o.evalDir, folder, o.scenarios).join(',')}`)
      }
      return { exit: 2 }
    }
    state = { rubric_sha: AUDIT_RUBRIC_SHA, sample: sample.map((item) => item.key), paused_until: null, ...stop }
    writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n')
  }

  // A verdict asked under another rubric is not this audit's, and neither is its spend.
  const calls = callsIn(privateFile).filter((call) => call.rubric_sha === AUDIT_RUBRIC_SHA)
  const rejudged: Rejudged[] = calls.flatMap(({ key, judge, pass }) => (typeof pass === 'boolean' ? [{ key, judge, pass }] : []))
  const done = new Set(rejudged.map(({ key, judge }) => `${key}\0${judge}`))
  let spent = calls.reduce((sum, call) => sum + call.usd, 0)

  for (const item of sample) {
    for (const j of judges) {
      if (done.has(`${item.key}\0${j.name}`)) continue
      // Every try is held to the window and the spend cap, and is a unit booked in the ledger, as any call is.
      for (let attempt = 0; ; attempt++) {
        const now = deps.clock.now()
        if (!inWindow(now, o.window)) {
          deps.log(`Outside the window; it opens at ${nextWindowStart(now, o.window).toISOString()}.`)
          return { exit: 2 }
        }
        if (spent + CALL_RESERVE_USD > o.capUsd) {
          deps.log(`$${spent.toFixed(3)} spent: another call could pass --spend-cap-usd ${o.capUsd}.`)
          return { exit: 4 }
        }
        const id = `audit-${randomUUID()}`
        reserve(deps.ledgerFile, { id, who: `audit ${o.engine}${o.final ? ' final' : o.out !== undefined ? ` ${o.out}` : ''}`, claude: 1, codex: 0 })
        try {
          const verdict = await j.judge(item.kind === 'line' ? 'actionable' : 'states_ask', item.kind === 'line' ? { ask: item.ask, line: item.text } : { ask: item.ask, answer: item.text })
          const usd = auditCost(j.model, verdict.usage)
          appendFileSync(privateFile, JSON.stringify({ key: item.key, judge: j.name, rubric_sha: AUDIT_RUBRIC_SHA, pass: verdict.pass, reason: verdict.reason, usd } satisfies Call) + '\n')
          spent += usd
          rejudged.push({ key: item.key, judge: j.name, pass: verdict.pass })
          break
        } catch (error) {
          const failure = failureOf(error)
          const usage = (error as { judge_usage?: Usage } | undefined)?.judge_usage
          const usd = usage ? auditCost(j.model, usage) : 0
          appendFileSync(privateFile, JSON.stringify({ key: item.key, judge: j.name, rubric_sha: AUDIT_RUBRIC_SHA, usd, failure } satisfies Call) + '\n')
          spent += usd
          if (failure === 'account_limited') {
            state.paused_until = resumeAfterLimit(now, o.resumeHours).toISOString()
            writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n')
            deps.log(`The Claude account limit is reached: paused until ${state.paused_until}.`)
            return { exit: 3 }
          }
          // Any other failure stops the run, so a signed-out judge does not spend calls on nothing; a rerun
          // asks again. Its class is logged, never its message.
          if (!TRANSIENT.has(failure)) {
            deps.log(`${j.name} failed on ${item.key} (${failure}).`)
            return { exit: 5 }
          }
          if (attempt === JUDGE_TRIES - 1) {
            deps.log(`${j.name} failed ${JUDGE_TRIES} times on ${item.key} (${failure}).`)
            return { exit: 5 }
          }
        } finally {
          settle(deps.ledgerFile, { id, claude: 1, codex: 0 })
        }
        await deps.clock.sleepUntil(new Date(deps.clock.now().getTime() + backoffMs(attempt)))
      }
    }
  }

  const report = reportOf(sample, rejudged, o.engine, o.final)
  writeFileSync(join(dir, 'report.md'), report.text)
  const verdict: AuditVerdict = {
    stands: report.stands, rubric_sha: AUDIT_RUBRIC_SHA, at: deps.clock.now().toISOString(), engine: o.engine, rows: [...rows], agreement: report.agreement,
    counts: report.counts, ...stop,
  }
  writeFileSync(o.final ? finalVerdictFile(o.evalDir, o.engine) : o.out !== undefined ? join(dir, 'verdict.json') : verdictFile(o.evalDir, o.engine), JSON.stringify(verdict, null, 2) + '\n')
  const stands = report.stands ? 'stands' : 'does not stand'
  deps.log(o.final
    ? `The final audit of ${ENGINE_NAMES[o.engine]}: ${stands}: ${join('audit', o.engine, 'final', 'report.md')}.`
    : o.out !== undefined
      ? `The ${o.out} audit of ${ENGINE_NAMES[o.engine]}: ${stands}: ${join('audit', o.engine, o.out, 'report.md')}.`
      : `The judge ${stands} for ${ENGINE_NAMES[o.engine]}: ${join('audit', o.engine, 'report.md')}.`)
  return { exit: report.stands ? 0 : 1 }
}

/** A stop as a refusal names it; a state drawn before stops were named has none. */
function stopOf(s: { stopped_at?: string; best?: string }): string {
  return `${s.stopped_at ?? 'an unnamed time'}, best ${s.best ?? 'unnamed'}`
}

/** A failed call's class, never its message, which may carry Claude Code's stderr. The transient classes are those the
 *  runner's withBackoff retries: a rate limit, an overloaded API or another 5xx. `claude -p` gives no HTTP status, so
 *  they are read from its words, which write an API error as `API Error: <status> ...`. */
function failureOf(error: unknown): string {
  const { failure_class, message } = (error ?? {}) as { failure_class?: string; message?: unknown }
  if (failure_class) return failure_class
  const text = String(message)
  if (/rate.?limit|API Error: 429\b/i.test(text)) return 'rate_limited'
  if (/overloaded|API Error: 529\b/i.test(text)) return 'overloaded'
  if (/API Error: 5\d\d\b/.test(text)) return 'server_error'
  return 'error'
}

/** The runner's backoff: a second, doubling with each try up to a minute, with jitter so retries do not line up. */
function backoffMs(attempt: number): number {
  return Math.min(60_000, 1000 * 2 ** attempt) * (0.5 + Math.random())
}

/** The train case-reps a climb flow's round 0 has still to run, at its 1 rep, the tempt parts' with them: a sample drawn
 *  before they ran would be frozen without them. Rows of any other flow are taken as they are. */
function trainLeft(evalDir: string, rows: string, scenarios: Scenario[]): number {
  const flowDir = join(evalDir, dirname(rows))
  const state = jsonOf(join(flowDir, '_state.json')) as { climb?: { tempt?: string[] }; train_ids?: string[] } | null
  if (!state?.climb || typeof state.climb !== 'object') return 0
  const parts = temptOf(state.climb.tempt ?? [], scenarios).flatMap((t) => t.ids)
  const { results, errors } = rowsOf(flowDir, basename(rows))
  return pendingOf(results, errors, [...state.train_ids ?? [], ...parts], 1).reduce((n, { reps }) => n + reps.length, 0)
}

/** The scenario ids of a flow's train need cases, as the runner's --cases takes them. A task in parts is left out: the
 *  runner runs it only under --mode. */
function needCases(evalDir: string, rows: string, scenarios: Scenario[]): string[] {
  const state = jsonOf(join(evalDir, dirname(rows), '_state.json')) as { train_ids?: string[] } | null
  const need = new Set(scenarios.filter((s) => s.need === 'need' && s.parts === undefined).map((s) => s.id))
  // A train id is `<scenario>.<agent>`.
  return (state?.train_ids ?? []).map((id) => id.slice(0, id.lastIndexOf('.'))).filter((id) => need.has(id))
}

/** The calls private.jsonl holds. A line torn by a killed run is skipped, and ended so the next line stands alone. */
function callsIn(file: string): Call[] {
  let text: string
  try { text = readFileSync(file, 'utf8') } catch { return [] }
  if (text !== '' && !text.endsWith('\n')) appendFileSync(file, '\n')
  return text.split('\n').flatMap((line): Call[] => {
    try {
      const call = JSON.parse(line) as Call
      return typeof call?.key === 'string' && typeof call.judge === 'string' && typeof call.usd === 'number' ? [call] : []
    } catch {
      return []
    }
  })
}
