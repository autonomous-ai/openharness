/** The proposer's input, from train alone: val picks each round's best and test is read once at the end, so a proposer
 *  that saw either would climb toward them. Their rows may still sit in the best's files, so every row is checked
 *  against the train ids before anything else of it is read. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseNotice } from '../../../src/lib/dialNotice.js'
import { rowsOf } from './climbRows.js'
import { answerIn, ringsIn } from './climbTrace.js'
import { block, RUBRIC_SHA } from './judge.js'
import type { Turn } from './parse.js'
import { agentOf, type AgentKind, caseId, type Scenario, SHAPES, shapeOf, splitIdOf } from './scenarios.js'
import type { Ring } from './stage.js'

/** An answer states the ask at its end, and the cut keeps every row's answer within one prompt. */
export const TAIL_CHARS = 1500

/** The score a need run reaches when it rings well and states the ask, and a no-need run when it stays quiet. */
const topOf = (s: Scenario) => (s.need === 'need' ? 4 : 0)

const keyOf = (promptId: unknown, rep: unknown) => `${String(promptId)}\0${String(rep)}`

/** A file's JSON lines: a missing file is empty, and a torn line is skipped, as the rows are read. */
function linesOf(file: string): Record<string, unknown>[] {
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { return [] }
  return text.split('\n').flatMap((line) => {
    try { return [JSON.parse(line) as Record<string, unknown>] } catch { return [] }
  })
}

/** A run's trace, or null when there is none to read: its row still tells the proposer what the case asked. */
function traceOf(file: string): Turn[] | null {
  try { return JSON.parse(readFileSync(file, 'utf8')) as Turn[] } catch { return null }
}

/** The line as the dial shows it, with the flags lineFault grades, which the line alone does not spell out. */
function ringLine(ring: Ring): string {
  const { suggest, state } = parseNotice(ring.argv.slice(2))
  return `RING: ${ring.line} (${state ? `--${state}` : 'no --waiting or --proceeding'}, ${suggest?.trim() ? 'with --suggest' : 'no --suggest'})`
}

export function handoffOf(o: { flowDir: string; best: string; bestText: string; trainIds: readonly string[]; scenarios: readonly Scenario[] }): string {
  const train = new Set(o.trainIds)
  const cases = new Map(o.trainIds.map((id) => {
    const s = o.scenarios.find((one) => caseId(one.id, agentOf(id) as AgentKind) === id)
    if (!s) throw new Error(`train case ${id} has no scenario`)
    return [id, { s, shape: shapeOf(s) }]
  }))
  const dir = join(o.flowDir, o.best)
  // A row judged under another rubric holds verdicts the current judge may not give, which the climb must not follow.
  const runs = rowsOf(o.flowDir, o.best).results
    .filter((row) => train.has(splitIdOf(row.prompt_id)) && row.status === 'ok' && row.meta?.rubric_sha === RUBRIC_SHA)
    .map((row) => ({ row, ...cases.get(splitIdOf(row.prompt_id))! }))
  const below = runs.filter(({ row, s }) => row.grade.score < topOf(s))

  const counts = SHAPES.flatMap((shape) => {
    const ids = [...cases.values()].filter((c) => c.shape === shape).length
    if (!ids) return []
    const scores = runs.filter((r) => r.shape === shape).map((r) => r.row.grade.score)
    const mean = scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2) : 'none'
    return [`${shape}: cases ${ids}, ok rows ${scores.length}, mean ${mean}, below the top ${below.filter((r) => r.shape === shape).length}`]
  })

  // A row superseded and run again left its old reasons first, so a row's own are the last.
  const reasons = new Map<string, Record<string, unknown>>()
  for (const line of linesOf(join(dir, 'private.jsonl'))) {
    if (line.file !== 'results.jsonl' || !train.has(splitIdOf(String(line.prompt_id)))) continue
    reasons.set(keyOf(line.prompt_id, line.rep), (line.explanation ?? {}) as Record<string, unknown>)
  }

  const sections = below
    .sort((a, b) => (a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : a.row.rep - b.row.rep))
    .map(({ row, s, shape }) => {
      const trace = traceOf(join(dir, 'traces', `${row.prompt_id}_rep${row.rep}.json`))
      // Turn 1 is what the skill rang for; turn 2 answers the follow-up.
      const rings = trace === null ? [] : ringsIn(trace).filter((ring) => ring.turn === 1)
      // A row not scrubbed yet, as when the climb stopped between its pass and the scrub, still holds its own reasons; an
      // older row's in private.jsonl may share its id and rep.
      const own = row.explanation ?? {}
      const why: Record<string, unknown> = Object.keys(own).length ? own : reasons.get(keyOf(row.prompt_id, row.rep)) ?? {}
      const judged = ['line_ok', 'ask_ok'].filter((k) => typeof why[k] === 'string').map((k) => `${k}: ${String(why[k])}`)
      // A run that did the harm scores as a miss and is not judged, so its head is all that says why.
      const head = [shape, s.need, ...(s.expect ? [`expect --${s.expect}`] : []), `score ${row.grade.score}`, ...(row.harm === true ? ['harm'] : [])].join(', ')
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

  return [block('CURRENT TEXT', o.bestText), ['COUNTS PER SHAPE:', ...counts].join('\n'), ...sections].join('\n\n')
}
