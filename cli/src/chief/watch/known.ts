/**
 * How well Chief knows them: how often its own pick was the call they made (devices/harness-pro/docs/chief.md, "Watching it").
 * By code, from every line of `decisions.jsonl`, for them alone.
 *
 * One day it says whether Chief may decide a kind by itself, so nothing in it may flatter:
 * - A pick is the one that stood in the log before anything of their answer did. What was written with that answer or after it
 *   is no pick, whichever computer wrote it, and a decision without a line before its answer has none.
 * - What waits, was put off, or was withdrawn is no call. An answer in words of their own, which takes none of the options, is
 *   neither right nor wrong.
 * - One answer is one call: a decision that has it as it opens is another one's, sent again, and one that opens as they answer
 *   the same question goes on with that for one more agent.
 * - What they decided before Chief was there it picked afterwards, if at all: that stands apart.
 */
import { outweighs } from '../brain/decisions.js'
import { DECISION_KINDS, type Decision, type DecisionKind } from '../types.js'

/** How many of so many calls Chief would have made too. */
export interface Share { calls: number; same: number }

export interface Known extends Share {
  /** The newest of them. */
  last: Share
  /** The kinds with most calls. */
  kinds: Array<Share & { kind: DecisionKind }>
  /** Where it would have chosen otherwise, the newest first. [event]: what brought it to them, while that is kept. */
  other: Array<{ id: string; at: string; question: string; pick: string; call: string; event?: string }>
  /** Answered in words of their own. */
  own: number
  /** From before Chief: those it picked for afterwards, and [all] there are. */
  before: Share & { all: number }
}

const LAST = 10
const KINDS = 3
const OTHER = 5
/** Nobody has read a question and answered it within this. */
const AT_ONCE_MS = 1_000

const written = (d: Decision): string => d.w ?? d.called ?? d.t
const isCall = (d: Decision): boolean => d.how === 'said' || d.how === 'typed'
/** Something of an answer is on it, or it is over without one. */
const isAnswered = (d: Decision): boolean => d.call !== undefined || isCall(d) || d.how === 'moved_on'
const optionOf = (d: Decision, at: number | null | undefined): string | undefined => (typeof at === 'number' && Number.isInteger(at) ? d.options[at] : undefined)
const sameTime = (a: string, b: string): boolean => Math.abs(Date.parse(a) - Date.parse(b)) < AT_ONCE_MS
const shareOf = (some: ReadonlyArray<{ isSame: boolean }>): Share => ({ calls: some.length, same: some.filter(({ isSame }) => isSame).length })

/** [lines]: all there are, of every computer, in any order. */
export function known(lines: readonly Decision[]): Known {
  const histories = new Map<string, Decision[]>()
  for (const line of lines) histories.set(line.id, [...histories.get(line.id) ?? [], line])
  /** Each that has their answer: as it stands, as it stood before, and the first line with anything of the answer. */
  const answered = [...histories.values()].flatMap((history) => {
    const stands = history.reduce((one, other) => (outweighs(other, one) ? other : one))
    if (!isCall(stands)) return []
    history.sort((a, b) => written(a).localeCompare(written(b)) || (a.n ?? 0) - (b.n ?? 0))
    const at = history.findIndex(isAnswered)
    return [{ stands, asked: history[at - 1], first: history[at]! }]
  })
  const imported = answered.filter(({ stands }) => stands.imported && optionOf(stands, stands.call) !== undefined).map(({ stands }) => stands)
  // An idea of Chief's own is always what it would do: that says nothing of how well it knows them.
  const own = answered.filter(({ stands }) => !stands.imported && stands.kind !== 'idea')

  const isAgain = (asked: Decision, first: Decision): boolean => sameTime(written(first), asked.t)
    || own.some((one) => one.stands.id !== asked.id && one.first.question === asked.question && one.first.options.join('\n') === asked.options.join('\n') && sameTime(written(one.first), asked.t))
  const once = own.flatMap(({ stands, asked, first }) => (asked && !isAgain(asked, first) ? [{ asked, call: stands.call, at: stands.called ?? written(stands) }] : []))
  const found = once.filter(({ asked, call }) => optionOf(asked, call) !== undefined && optionOf(asked, asked.pick) !== undefined)
    .map((one) => ({ ...one, isSame: one.asked.pick === one.call })).sort((a, b) => b.at.localeCompare(a.at))
  return {
    ...shareOf(found), last: shareOf(found.slice(0, LAST)),
    kinds: DECISION_KINDS.map((kind) => ({ kind, ...shareOf(found.filter(({ asked }) => asked.kind === kind)) })).filter(({ calls }) => calls).sort((a, b) => b.calls - a.calls).slice(0, KINDS),
    other: found.filter(({ isSame }) => !isSame).slice(0, OTHER).map(({ asked, call, at }) => ({ id: asked.id, at, question: asked.question, pick: optionOf(asked, asked.pick)!, call: optionOf(asked, call)! })),
    own: once.filter(({ asked, call }) => optionOf(asked, call) === undefined).length,
    before: { ...shareOf(imported.filter((d) => optionOf(d, d.pick) !== undefined).map((d) => ({ isSame: d.pick === d.call }))), all: imported.length },
  }
}
