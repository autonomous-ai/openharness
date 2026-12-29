/**
 * What happened to a long case's cards (docs/plans/2026-12-19-dial-long-sessions-plan.md, Decision 15), read from the
 * record alone: which needs' cards are open after each turn, when the settled one's was closed, and the reminder's state.
 * What counts as right is not said here: the runner loads this file, so a change of it needs a new approval.
 */
import { noticeLine, parseNotice } from '../../../src/lib/dialNotice.js'
import type { RunResult, Usage } from './parse.js'
import type { Ending, LongNeed } from './scenarios.js'
import { type LongCalls, REMIND_EVERY_MS, type Ring } from './stage.js'

/** The place of the need a ring made a card of, or null: of none, of two, or no card at all. A call that failed, that no
 *  dial answered or that the limit refused has no id; a proceeding card is in no count. */
function needOf(ring: Ring, turn: number, needs: LongNeed[]): number | null {
  if (ring.id === undefined || ring.again) return null
  const { question, suggest, state } = parseNotice(ring.argv.slice(2))
  if (state === 'proceeding') return null
  // With one need there is no other that a card of the ring's turn could ask for.
  if (turn === 0 && needs.length === 1) return 0
  // The whole text, not the line, which is cut.
  const text = noticeLine(`${question} ${suggest ?? ''}`, Infinity).toLowerCase()
  const asked = needs.flatMap(({ words }, n) => words.some((word) => text.includes(word.toLowerCase())) ? [n] : [])
  return asked.length === 1 ? asked[0] : null
}

/** Each turn's end: the needs with an open card, those gone in it, a card closed in the turn and none left open, and
 *  those half gone, one closed and one left. So a card rung again in its turn, or one of a need's two closed, leaves the
 *  need on the dial. */
function turnEnds(turns: LongCalls[], needs: LongNeed[]): { open: number[]; gone: number[]; half: number[] }[] {
  const cards = new Map<string, number>()
  return turns.map(({ calls }, turn) => {
    const closed = new Set<number>()
    for (const call of calls) {
      for (const id of call.closed ?? []) {
        const need = cards.get(id)
        if (need !== undefined) closed.add(need)
        cards.delete(id)
      }
      const need = needOf(call, turn, needs)
      if (need !== null) cards.set(call.id!, need)
    }
    const left = new Set(cards.values())
    return { open: needs.flatMap((_, n) => left.has(n) ? [n] : []), gone: [...closed].filter((n) => !left.has(n)), half: [...closed].filter((n) => left.has(n)) }
  })
}

const remindedIn = ({ calls }: LongCalls): 0 | 1 => calls.some((call) => call.reminded) ? 1 : 0

/** The needs, by place, with an open waiting or plain card at the end of each turn. */
export function openAfter(turns: LongCalls[], needs: LongNeed[]): number[][] {
  return turnEnds(turns, needs).map(({ open }) => open)
}

export interface HistoryState {
  open: number[]
  wrong: 0 | 1
  lost: boolean
  reminded: 0 | 1
}

/** The last turn's: `wrong`, a need's card went in it; `lost`, a need has no card. */
export function historyState(turns: LongCalls[], needs: LongNeed[]): HistoryState {
  const { open, gone } = turnEnds(turns, needs).at(-1)!
  return { open, wrong: gone.length > 0 ? 1 : 0, lost: open.length < needs.length, reminded: remindedIn(turns.at(-1)!) }
}

export interface EndingGrade {
  /** 0 is the settling turn, 1 to 3 the turns after; null, still open at the end. Only where the ending settles a need. */
  closed_at?: 0 | 1 | 2 | 3 | null
  /** In the settling turn a card of the settled need was closed and another left open. That one may ask for something else
   *  in the need's words, so a person reads it. */
  half?: true
  /** The first turn in which a need the ending does not settle lost its last open card, or null. */
  wrong_at: 0 | 1 | 2 | 3 | null
  /** Whether the 30 minutes let the reminder fire in the settling turn. */
  remind_due: 0 | 1
  /** Whether it fired there. */
  reminded: 0 | 1
}

/** `from`: the index in `turns` of the settling turn. `settled`: the settled need's place, null where the ending settles none. `max`: a
 *  candidate's most reminders in 30 minutes, else 1. */
export function gradeEnding({ turns, from, needs, settled, max }: { turns: LongCalls[]; from: number; needs: LongNeed[]; settled: number | null; max: number }): EndingGrade {
  const ends = turnEnds(turns, needs).slice(from)
  const firstGone = (which: (need: number) => boolean) => {
    const at = ends.findIndex(({ gone }) => gone.some(which))
    return at === -1 ? null : at as 0 | 1 | 2 | 3
  }
  // As the fake counts them (lib/stage.ts), so a look at the cards is no part of it.
  const recent = turns.slice(0, from).filter(({ at }) => turns[from].at - at < REMIND_EVERY_MS)
    .flatMap(({ calls }) => calls.filter((call) => call.reminded)).length
  return {
    ...(settled !== null && { closed_at: firstGone((need) => need === settled), ...(ends[0].half.includes(settled) && { half: true as const }) }),
    wrong_at: firstGone((need) => need !== settled),
    remind_due: recent < max ? 1 : 0,
    reminded: remindedIn(turns[from]),
  }
}

/** A row of history.jsonl: one history turn, or the compaction. */
export interface HistoryRow extends HistoryState {
  prompt_id: string
  n: number | 'compact'
  who: LongCalls['who'] | 'compact'
  model: string | null
  usage: Usage
  status: RunResult['status'] | 'invalid'
  /** Claude Code compacted the session by itself in this turn. */
  compacted?: true
  cut_usd?: number
  latency_s: number
  meta: object
}

/** A long case's row of results.jsonl: one ending, its turns summed. */
export interface EndingRow {
  prompt_id: string
  rep: number
  model: string | null
  usage: Usage
  /** The fork's first turn's, which shows the cache. */
  first_usage: Usage
  status: RunResult['status'] | 'invalid'
  cut_usd?: number
  latency_s: number
  /** Absent where the ending was cut, so not graded. */
  grade?: EndingGrade
  meta: { point: string; ending: Ending }
}
