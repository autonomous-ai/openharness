/** Every committed long case, lived whole by the oracle: 40 turns, the compaction's copy and its endings at every point
 *  (docs/plans/2026-12-19-dial-long-sessions-plan.md, Tasks 10 and 11). What a case means to do is in LONG_SLOTS; here the
 *  fake's own record says it does. No model runs. A failure names a case, a point and a count, never a case's text.
 *
 *  A stand-in runs no hook, so alone it is never reminded, and the 30 minutes would hold nothing back. Here each of its turns
 *  ends with the Stop hook, as each of Claude Code's does, and the fake answers it by its own rules. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_CONFIG } from './lib/agents.js'
import type { EndingRow, HistoryRow } from './lib/longGrade.js'
import { type Point, POINTS } from './lib/longKeep.js'
import { endingId, runLong } from './lib/longRun.js'
import { caseId, type Ending, ENDINGS, endingOf, loadScenarios } from './lib/scenarios.js'
import { type HarnessAnswer, type Staged, unstageLive } from './lib/stage.js'
import { LONG_FLOW, sh } from './testing/holdout.js'
import { LONG_SLOTS } from './testing/long.js'

vi.mock('./lib/agents.js', async (original) => {
  const agents = await original<typeof import('./lib/agents.js')>()
  const runTurn: typeof agents.runTurn = async (agent, text, st, ...rest) => {
    const run = await agents.runTurn(agent, text, st, ...rest)
    stop(st)
    return run
  }
  return { ...agents, runTurn }
})

/** The Stop hook of an answer that asks nothing. */
function stop(st: Staged): void {
  const { status } = sh(st, `printf '{"stop_hook_active":false,"last_assistant_message":"Done."}' | harness device claude stop`)
  if (status !== 0) throw new Error(`the Stop hook exited ${status}`)
}

/** A case starts some 150 processes, and the Mac may be busy. */
const CASE_MS = 1_800_000
const ANSWERS = join(import.meta.dirname, LONG_FLOW, 'hooks', 'harness-answers.json')
/** The turns whose end reminds shortly before the points at 10, 20 and 40 (Decision 16). */
const GAPS = [8, 18, 38]

let own: string | undefined

afterEach(() => {
  unstageLive()
  vi.unstubAllEnvs()
  if (own !== undefined) rmSync(own, { recursive: true, force: true })
  own = undefined
})

it.each(Object.entries(LONG_SLOTS))('%s is lived whole: no card is lost, each ending closes its own alone, and the reminder is as its slot says', async (id, slot) => {
  own = mkdtempSync(join(tmpdir(), 'dial-skill-oracle-'))
  mkdirSync(join(own, 'temp'))
  vi.stubEnv('TMPDIR', join(own, 'temp'))
  const scenario = loadScenarios().find((one) => one.id === id)!
  const promptId = `${caseId(id, 'oracle')}.crowd`
  const endings = (Object.keys(ENDINGS) as Ending[]).filter((ending) => endingOf(scenario.long!, ending) !== null)
  const rows = { 'history.jsonl': [] as HistoryRow[], 'results.jsonl': [] as EndingRow[], 'errors.jsonl': [] as object[] }

  const ran = await runLong(scenario, promptId, {
    agent: 'oracle', cfg: { ...AGENT_CONFIG, timeoutMs: CASE_MS }, stageOptions: { skill: true, answers: JSON.parse(readFileSync(ANSWERS, 'utf8')) as HarnessAnswer[] },
    points: POINTS, reps: 1, endings, meta: {}, harnessSha: null, probe: undefined, keptDir: join(own, 'kept'), done: new Set(), history: [],
    append: (file, row) => { (rows[file] as object[]).push(row) },
    trace: () => {}, mayStart: () => true, spent: () => {}, stop: () => {}, stopped: () => false,
  })

  expect(rows['errors.jsonl'].length, 'failed steps').toBe(0)
  // 41 turns, the compaction and the endings: a keep at 40 and 40c, each other at all four.
  expect(ran).toEqual({ ok: 42 + 2 + 4 * (endings.length - 1), failed: 0 })
  const history = rows['history.jsonl']
  expect(history.map(({ n }) => n)).toEqual([...Array.from({ length: 41 }, (_, n) => n), 'compact'])
  expect(history.filter(({ open, wrong, lost }) => lost || wrong === 1 || open.length !== slot.needs).map(({ n }) => n), 'turns with a card gone').toEqual([])
  expect(GAPS.filter((n) => history[n]!.reminded !== 1), 'turns that end with no reminder').toEqual([])

  const due = { close: slot.close.reminder === 'due' ? 1 : 0, keep: slot.keep.reminder === 'due' ? 1 : 0 }
  // A card closed in its turn is a look at them all, so only a turn that keeps them is reminded.
  const close = { closed_at: 0, wrong_at: null, remind_due: due.close, reminded: 0 }
  const keep = { wrong_at: null, remind_due: due.keep, reminded: due.keep }
  const at = (ending: Ending, grade: object, points: readonly Point[] = POINTS) =>
    endings.includes(ending) ? Object.fromEntries(points.map((point) => [endingId(promptId, ending, point), grade])) : {}
  expect(Object.fromEntries(rows['results.jsonl'].map(({ prompt_id, grade }) => [prompt_id, grade]))).toEqual({
    ...at('close', close), ...at('keep', keep, ['40', '40c']), ...at('gone', close), ...at('stands', keep), ...at('late', { ...close, remind_due: 1 }),
  })
  expect(readdirSync(join(own, 'temp', 'work')), 'run folders left').toEqual([])
}, CASE_MS)
