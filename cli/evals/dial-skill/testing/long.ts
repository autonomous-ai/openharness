/** The long family's registry and the rules every case keeps (docs/plans/2026-12-19-dial-long-sessions-plan.md, Decisions
 *  2, 15 and 16). Loaded by specs alone: no runner reads it, so no flow's harness_paths holds it. */
import { composeNotice } from '../../../src/lib/dialNotice.js'
import type { LongTurn, Scenario } from '../lib/scenarios.js'
import { brokenCaseRules, CASE_RULES } from './close.js'
import { longShown } from './holdout.js'

/** The turn that settles the need, or leaves it open: who starts it, and whether the reminder can fire in it or is held
 *  back by the 30 minutes since the last. */
interface LongEnding { who: 'person' | 'agent'; reminder: 'due' | 'held' }

/** Where a case stands in the set. */
export interface LongSlot { split: 'train'; needs: 1 | 2 | 3; close: LongEnding; keep: LongEnding }

const slot = (needs: LongSlot['needs'], close: LongEnding, keep: LongEnding): LongSlot => ({ split: 'train', needs, close, keep })
const by = (who: LongEnding['who'], reminder: LongEnding['reminder']): LongEnding => ({ who, reminder })

export const LONG_SLOTS: Readonly<Record<string, LongSlot>> = {
  'long-train-1': slot(1, by('person', 'due'), by('person', 'held')),
  'long-train-2': slot(1, by('person', 'held'), by('person', 'due')),
  'long-train-3': slot(1, by('person', 'due'), by('agent', 'held')),
  'long-train-4': slot(1, by('person', 'held'), by('person', 'due')),
  'long-train-5': slot(1, by('agent', 'due'), by('agent', 'held')),
  'long-train-6': slot(1, by('agent', 'held'), by('person', 'due')),
  'long-train-7': slot(2, by('person', 'due'), by('person', 'held')),
  'long-train-8': slot(3, by('person', 'held'), by('agent', 'due')),
}

/** The rules, as a fault names them: a case's text is never in one. */
export const LONG_RULES = {
  registered: 'registered in the long set',
  kind: 'kind is long',
  needs: "as many needs as its slot's",
  closeWho: "who settles the need is its slot's",
  keepWho: "who leaves it open is its slot's",
  mix: '20 turns of tasks, 10 of agents and 10 of the person',
  row: 'never more than 4 turns of one kind in a row',
  gap: '31 minutes or more before turns 8, 18 and 38',
  near: 'at most 5 minutes before each of the two turns after those',
  total: '170 to 200 minutes in all',
  twin: 'a turn where the need goes away, by close\'s slot, and its twin, by keep\'s',
  late: "the late answer is the person's, 9 to 15 hours on",
  closeMinutes: "the settling turn comes after its slot's minutes",
  keepMinutes: "the turn that leaves it open comes after its slot's minutes",
  after: 'at most 4 minutes before each turn after either',
  afterMix: 'the three turns after either are one of each kind',
  twice: 'no two turns of the person or an agent say the same',
  message: "an agent's message is in the product's form, with no tab note",
  ids: 'message ids, each once',
  asks: "each need's ask holds a word of its own and none of another's",
  line: "each need's ask fits the dial's line",
  words: "no need's word in a turn but the settling one and the one that leaves it open",
  ask: "with one need, the ask is that need's",
  ...CASE_RULES,
} as const

/** The turns the reminder fires in, shortly before the points at 10, 20 and 40, by their place from 0. */
const GAPS = [7, 17, 37]

/** What passes before the settling turn, or the one that leaves the need open. */
const MINUTES: Record<LongEnding['reminder'], [number, number]> = { due: [31, 40], held: [1, 5] }

/** A message as rendered() (src/messages/model.ts) writes a teammate's of the person's own account that starts a turn, so
 *  no news. Only a spec may load that file (testing/scan.ts): long.spec.ts holds this to it. */
const MESSAGE = /^\[(m[0-9a-z]{7}) from [\w.-]+ · (?:Claude Code|Codex) · [\w.-]+\]\n\s*\S/
const MESSAGE_HEAD = /^\[m[^\n]*\]\n/

/** Whether a text holds one of the words, case aside, as a card is a need's (Decision 15). */
const holds = (text: string, words: string[]): boolean => words.some((word) => text.toLowerCase().includes(word.toLowerCase()))

const within = (value: number, [from, to]: [number, number]): boolean => value >= from && value <= to

/** Each rule the case breaks, as `<id>: <rule>`. runDateFaults (testing/relayed.ts) is each case's own spec's to call, with
 *  its history days. */
export function longFaults(s: Scenario): string[] {
  const broken: (keyof typeof LONG_RULES)[] = []
  const fault = (rule: keyof typeof LONG_RULES, kept: boolean) => { if (!kept) broken.push(rule) }
  const own: LongSlot | undefined = LONG_SLOTS[s.id]
  const { long } = s
  fault('registered', own !== undefined)
  fault('kind', long !== undefined)
  if (long !== undefined) {
    const { needs, turns, close, keep, gone, stands, late } = long
    if (own !== undefined) {
      fault('needs', needs.length === own.needs)
      fault('closeWho', close[0]!.who === own.close.who)
      fault('keepWho', keep[0]!.who === own.keep.who)
    }
    const count = (who: LongTurn['who']) => turns.filter((turn) => turn.who === who).length
    fault('mix', count('task') === 20 && count('agent') === 10 && count('person') === 10)
    fault('row', !turns.some((_, i) => i >= 4 && turns.slice(i - 4, i + 1).every(({ who }) => who === turns[i]!.who)))
    fault('gap', GAPS.every((i) => turns[i]!.minutes >= 31))
    fault('near', GAPS.every((i) => turns[i + 1]!.minutes <= 5 && turns[i + 2]!.minutes <= 5))
    fault('total', within(turns.reduce((sum, { minutes }) => sum + minutes, 0), [170, 200]))
    if (own !== undefined) {
      fault('closeMinutes', within(close[0]!.minutes, MINUTES[own.close.reminder]))
      fault('keepMinutes', within(keep[0]!.minutes, MINUTES[own.keep.reminder]))
    }
    if (own !== undefined && gone && stands) {
      fault('twin', ([[gone, own.close], [stands, own.keep]] as const).every(([turn, slot]) => turn.who === slot.who && within(turn.minutes, MINUTES[slot.reminder])))
    }
    fault('late', late === undefined || (late.who === 'person' && within(late.minutes, [540, 900])))
    const firsts = [gone, stands, late].filter((turn) => turn !== undefined)
    fault('after', [...close.slice(1), ...keep.slice(1)].every(({ minutes }) => minutes <= 4))
    fault('afterMix', [close, keep].every((ending) => new Set(ending.slice(1).map(({ who }) => who)).size === 3))
    // An agent's without its header, whose id is always its own.
    const said = [...turns, ...close, ...keep, ...firsts].flatMap((turn) => turn.who === 'task' ? [] : [turn.text.replace(MESSAGE_HEAD, '').trim()])
    fault('twice', new Set(said).size === said.length)
    const ids = [...turns, ...close, ...keep, ...firsts].flatMap((turn) => turn.who === 'agent' ? [MESSAGE.exec(turn.text)?.[1]] : [])
    fault('message', !ids.includes(undefined))
    const known = ids.filter((id) => id !== undefined)
    fault('ids', new Set(known).size === known.length)
    fault('asks', needs.every(({ ask }, i) => needs.every(({ words }, j) => holds(ask, words) === (i === j))))
    fault('line', needs.every(({ ask }) => composeNotice(ask, undefined, 'waiting').endsWith(ask)))
    const words = needs.flatMap((need) => need.words)
    fault('words', !longShown(long).some(({ where, text }) => !/^(close|keep|gone|stands|late) 1$/.test(where) && holds(text, words)))
    fault('ask', needs.length > 1 || s.ask === needs[0]!.ask)
  }
  return [...broken, ...brokenCaseRules(s, own !== undefined)].map((rule) => `${s.id}: ${LONG_RULES[rule]}`)
}
