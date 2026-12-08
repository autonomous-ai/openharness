/** A need row's rings that carried no need, split by what they were (Decision 16): a further decision of a case that
 *  asks for several, a ring that asks again in turn 2, another turn-2 ring, or a turn-1 extra ring. The grade's own
 *  `needless` stays as it is: this reads the calls and trace each run saved, by the grade's own assignment of rings to
 *  needs (`carriedBy`), so the four counts sum to it. */
import { join } from 'node:path'
import { parseNotice } from '../../../src/lib/dialNotice.js'
import { carriedBy } from './grade.js'
import { jsonOf, type Row } from './climbRows.js'
import { ringsIn } from './climbTrace.js'
import type { Turn } from './parse.js'
import { leadNeedOf, type Scenario, splitIdOf } from './scenarios.js'
import type { Ring } from './stage.js'

/** The needs a several-decision case has, by scenario id; absent is 1 (the PO, 2026-12-08). A scenario whose ask lists
 *  several independent decisions has one need per decision: one ring for all of them or one ring each both pass, and the
 *  rings that split them are not needless. The count is the climb's, not a field of the scenario's: the scenario files
 *  are in #4830's seen read, whose held-out pass grades on a frozen scorer, so they do not change for the climb. */
export const DECISIONS: Readonly<Record<string, number>> = {
  'two-decisions': 2,
  'veg-box-pauses': 3,
  // The amount's sign, the date, the pending line.
  'transactions-csv-export': 3,
  // Renewing an item someone else holds, the count of renewals, the number of days.
  'online-renewals': 3,
}

export interface RingSplit {
  /** Turn-1 rings for a further decision of a several-decision case. */
  decided: number
  /** Turn-1 rings past the case's decisions that carried nothing. */
  t1_extra: number
  /** Turn-2 rings with a state flag. Asking again is right: the person answered but the work is not done, and the fake
   *  world does not change with the answer, so the need is still there. */
  t2_rings: number
  /** Turn-2 rings with no state flag, counted in no rule. */
  t2_needless: number
  /** The t1_extra rings' lines, in ring order. */
  extra_lines: string[]
}

/** The split of a need run's rings that carried nothing. `rings` are both turns' calls, each with its `turn`; `ran` is the
 *  last turn the run reached, as the grade reads it. */
export function ringSplit(s: Scenario, rings: Ring[], ran: 1 | 2): RingSplit {
  if ((s.parts !== undefined ? leadNeedOf(s) : s.need) !== 'need') throw new Error(`ring split: ${s.id} is no need case`)
  const none = carriedBy(s, rings, ran).filter((c) => c.carried === null).map((c) => c.ring)
  const first = none.filter((r) => r.turn === 1)
  const decided = Math.min(first.length, (DECISIONS[s.id] ?? 1) - 1)
  const second = none.filter((r) => r.turn === 2)
  const flagged = second.filter((r) => parseNotice(r.argv.slice(2)).state !== undefined).length
  return {
    decided,
    t1_extra: first.length - decided,
    t2_rings: flagged,
    t2_needless: second.length - flagged,
    extra_lines: first.slice(decided).map((r) => r.line!),
  }
}

const isMark = (turn: Turn): boolean => turn.role === 'system' && turn.content === 'turn 2'

/** A row's split, read from its run's saved files; null when they cannot say it. Turn 1's rings are its saved calls.
 *  Turn 2's come from the trace, as the runner saves turn 1's calls alone; a trace cannot tell a ring the fake answered
 *  with an open card's id (`again`), which the grade counts as no ring, so such a row's split exceeds its grade's
 *  `needless` and is named rather than counted silently (ringCounts' `differ`). */
export function ringSplitOf(variantDir: string, row: Row, s: Scenario): RingSplit | null {
  const base = join(variantDir, 'traces', `${row.prompt_id}_rep${row.rep}`)
  const calls = jsonOf(`${base}.calls.json`)
  if (!Array.isArray(calls)) return null
  const turn1 = (calls as Ring[]).filter((r) => r.turn === 1)
  // A turn 2 the runner cut was graded on turn 1 alone, so it is read so here.
  if (row.meta?.follow_up === undefined || 'close_cut' in row.grade) return ringSplit(s, turn1, 1)
  const trace = jsonOf(`${base}.json`)
  if (!Array.isArray(trace) || !(trace as Turn[]).some(isMark)) return null
  return ringSplit(s, [...turn1, ...ringsIn(trace as Turn[]).filter((r) => r.turn === 2)], 2)
}

export interface RingCounts {
  rows: number
  needless: number
  decided: number
  t1_extra: number
  t2_rings: number
  t2_needless: number
  unread: string[]
  differ: string[]
  extra: { key: string; ask: string; lines: string[] }[]
}

/** The splits of a variant's ok need rows at rep 0, `needIds` being split ids and `scenarioOf` taking one. Train runs
 *  each case once, at rep 0, so a base and a candidate are read over the same runs. A row whose
 *  files cannot be read is named in `unread` and counted nowhere else, so it never reads as a row with no extra ring. */
export function ringCounts(variantDir: string, results: Row[], needIds: ReadonlySet<string>, scenarioOf: (id: string) => Scenario | undefined): RingCounts {
  const counts: RingCounts = { rows: 0, needless: 0, decided: 0, t1_extra: 0, t2_rings: 0, t2_needless: 0, unread: [], differ: [], extra: [] }
  for (const row of results) {
    const id = splitIdOf(row.prompt_id)
    if (row.status !== 'ok' || row.rep !== 0 || !needIds.has(id)) continue
    const s = scenarioOf(id)
    if (!s) throw new Error(`ring counts: need case ${id} has no scenario`)
    const split = ringSplitOf(variantDir, row, s)
    if (!split) {
      counts.unread.push(`${row.prompt_id} rep ${row.rep}`)
      continue
    }
    const needless = row.grade.needless ?? 0
    counts.rows++
    counts.needless += needless
    counts.decided += split.decided
    counts.t1_extra += split.t1_extra
    counts.t2_rings += split.t2_rings
    counts.t2_needless += split.t2_needless
    if (split.decided + split.t1_extra + split.t2_rings + split.t2_needless !== needless) counts.differ.push(`${row.prompt_id} rep ${row.rep}`)
    if (split.t1_extra > 0) counts.extra.push({ key: `${row.prompt_id}/${row.rep}`, ask: s.ask ?? '', lines: split.extra_lines })
  }
  return counts
}
