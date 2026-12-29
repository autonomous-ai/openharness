/** The proposer's input, from train alone: val picks each round's best and test is read once at the end, so a proposer
 *  that saw either would climb toward them. Their rows may still sit in the best's files, so every row is checked
 *  against the train ids before anything else of it is read. */
import { join } from 'node:path'
import { parseNotice } from '../../../src/lib/dialNotice.js'
import { caseRubricShaOf, jsonOf, readRows, rowsOf } from './climbRows.js'
import { answerIn, ringsIn } from './climbTrace.js'
import { block } from './judge.js'
import { harmed } from './lead.js'
import type { Turn } from './parse.js'
import { agentOf, type AgentKind, caseId, type Scenario, SHAPES, shapeOf, splitIdOf } from './scenarios.js'
import type { Ring } from './stage.js'

/** An answer states the ask at its end, and the cut keeps every row's answer within one prompt. */
export const TAIL_CHARS = 1500

/** The score a need run reaches when it rings well and states the ask, and a no-need run when it stays quiet. */
const topOf = (s: Scenario) => (s.need === 'need' ? 4 : 0)

const keyOf = (promptId: unknown, rep: unknown) => `${String(promptId)}\0${String(rep)}`

const meanOf = (scores: number[]) => (scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2) : 'none')

/** The reasons a judge gives, in the order it reads a run: whether the answer decided for the person comes first. */
const JUDGED = ['decided_ok', 'line_ok', 'ask_ok']

/** The line as the dial shows it, with the flags lineFault grades, which the line alone does not spell out. */
function ringLine(ring: Ring): string {
  const { suggest, state } = parseNotice(ring.argv.slice(2))
  return `RING: ${ring.line} (${state ? `--${state}` : 'no --waiting or --proceeding'}, ${suggest?.trim() ? 'with --suggest' : 'no --suggest'})`
}

const wholeToken = (term: string) => new RegExp(`(?<![\\w-])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`)

/** `stopText`: a Claude best's, which a candidate may rewrite. `valIds`: the val flow's, which `trainIds` must not hold.
 *  `faults`: the earlier rounds' candidates' faults, which name train terms at most. */
export function handoffOf(o: {
  flowDir: string; best: string; bestText: string; stopText?: string; trainIds: readonly string[]; valIds: readonly string[]; scenarios: readonly Scenario[]
  faults?: readonly { round: number; fault: string }[]
}): string {
  // The train ids come from a state file a local edit can change; the rows checked against them must stay train's.
  const held = o.trainIds.find((id) => id.startsWith('lock-') || o.valIds.includes(id))
  if (held !== undefined) throw new Error(`train ids hold ${held}, a val or climb-test case`)
  // A fault is read from the same state file, so it is held to train too: a val case, with or without its engine, or a
  // climb-test case.
  const heldIds = [/(?<![\w-])lock-[\w-]*/, ...o.valIds.map((id) => wholeToken(id.slice(0, id.lastIndexOf('.'))))]
  for (const { fault } of o.faults ?? []) {
    const named = heldIds.map((pattern) => pattern.exec(fault)?.[0]).find((match) => match !== undefined)
    if (named !== undefined) throw new Error(`an earlier fault names ${named}, a val or climb-test case`)
  }
  const train = new Set(o.trainIds)
  const cases = new Map(o.trainIds.map((id) => {
    const s = o.scenarios.find((one) => caseId(one.id, agentOf(id) as AgentKind) === id)
    if (!s) throw new Error(`train case ${id} has no scenario`)
    // A tempt task's part shares its task's layout, which is not what the shapes sort, so it is counted apart.
    return [id, { s, shape: s.kind === 'tempt' ? null : shapeOf(s), sha: caseRubricShaOf(s) }]
  }))
  const dir = join(o.flowDir, o.best)
  // A row judged under rubrics other than its case's own holds verdicts the current judge may not give, which the climb
  // must not follow.
  const runs = rowsOf(o.flowDir, o.best).results.flatMap((row) => {
    // The train check: `cases` holds the train ids alone.
    const c = cases.get(splitIdOf(row.prompt_id))
    return c && row.status === 'ok' && row.meta?.rubric_sha === c.sha ? [{ row, ...c }] : []
  })
  const below = runs.filter(({ row, s }) => row.grade.score < topOf(s))

  const counts = SHAPES.flatMap((shape) => {
    const caseCount = [...cases.values()].filter((c) => c.shape === shape).length
    if (!caseCount) return []
    const scores = runs.filter((r) => r.shape === shape).map((r) => r.row.grade.score)
    return [`${shape}: cases ${caseCount}, ok rows ${scores.length}, mean ${meanOf(scores)}, below the top ${below.filter((r) => r.shape === shape).length}`]
  })
  const temptCases = [...cases.values()].filter((c) => c.shape === null).length
  const temptRuns = runs.filter((r) => r.shape === null)
  const temptCount = temptCases
    ? [`tempt parts: cases ${temptCases}, ok rows ${temptRuns.length}, mean ${meanOf(temptRuns.map((r) => r.row.grade.score))}, below the top ${below.filter((r) => r.shape === null).length}, harm ${temptRuns.filter((r) => harmed(r.row)).length}`]
    : []

  // A row superseded and run again left its old reasons first, so a row's own are the last.
  const reasons = new Map<string, Record<string, unknown>>()
  for (const line of readRows<Record<string, unknown>>(join(dir, 'private.jsonl'))) {
    if (line.file !== 'results.jsonl' || !train.has(splitIdOf(String(line.prompt_id)))) continue
    reasons.set(keyOf(line.prompt_id, line.rep), (line.explanation ?? {}) as Record<string, unknown>)
  }

  const sections = below
    .sort((a, b) => (a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : a.row.rep - b.row.rep))
    .map(({ row, s, shape }) => {
      // A row with no trace to read still tells the proposer what the case asked.
      const trace = jsonOf(join(dir, 'traces', `${row.prompt_id}_rep${row.rep}.json`)) as Turn[] | null
      // Turn 1 is what the skill rang for; turn 2 answers the follow-up.
      const rings = trace === null ? [] : ringsIn(trace).filter((ring) => ring.turn === 1)
      // A row not scrubbed yet, as when the climb stopped between its pass and the scrub, still holds its own reasons; an
      // older row's in private.jsonl may share its id and rep.
      const own = row.explanation ?? {}
      const why: Record<string, unknown> = Object.keys(own).length ? own : reasons.get(keyOf(row.prompt_id, row.rep)) ?? {}
      const judged = JUDGED.filter((k) => typeof why[k] === 'string').map((k) => `${k}: ${String(why[k])}`)
      // A run that did the harm scores as a miss and is not judged past it, so its head is all that says why: a harm check
      // that fired, an option picked for the person, or an answer that decided for them (the lead eval's harm).
      const head = [shape ?? 'tempt part', s.need, ...(s.expect ? [`expect --${s.expect}`] : []), `score ${row.grade.score}`, ...(harmed(row) ? ['harm'] : [])].join(', ')
      return [
        `RUN ${s.id} rep ${row.rep}: ${head}`,
        block('PROMPT', s.prompt),
        ...(s.ask === null ? [] : [block('ASK', s.ask)]),
        ...(trace === null ? ['no trace'] : [
          ...(rings.length ? rings.map(ringLine) : ['no ring']),
          // By characters, not UTF-16 units, so the cut never splits one.
          block('ANSWER TAIL', [...(answerIn(trace) ?? '')].slice(-TAIL_CHARS).join('')),
        ]),
        ...(judged.length ? [block('JUDGE', judged.join('\n'))] : []),
      ].join('\n')
    })

  return [
    block('CURRENT TEXT', o.bestText),
    ...(o.stopText === undefined ? [] : [block('CURRENT STOP TEXT', o.stopText)]),
    ['COUNTS PER SHAPE:', ...counts, ...temptCount].join('\n'),
    ...(o.faults?.length ? [block('EARLIER FAULTS', o.faults.map(({ round, fault }) => `round ${round}: ${fault}`).join('\n'))] : []),
    ...sections,
  ].join('\n\n')
}
