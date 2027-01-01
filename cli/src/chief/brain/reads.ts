/**
 * What their words say to the question before them, by a second reader: one small question to the model beside the judge's (toWhom.ts), and
 * one word back. Each wrong send of 2026-12-29 rested on one reader alone: code, for a word that an option has too ("Tell me more" was
 * "Yes, tell them"), or the model, for what it had in mind. An answer goes to its agent only where both read the same, else they are asked
 * (deliver.ts). The option's own words, and a plain yes or no right after the question, wait for nobody. Of 199 made-up answers the talk's own model
 * read 190 as they were meant and let no wrong option go, in 0.36 s, 0.63 at nine in ten (testing/readsScore.ts).
 */
import { redact } from '../listen/redact.js'
import type { Decision } from '../types.js'
import { prompt } from './prompts.js'
import { chancesOf, type LookAccess } from './reason.js'

/** What was put to them, what was said since that, and what they say to it now. */
export interface Heard { d: Pick<Decision, 'question' | 'options' | 'spoken'>; since: ReadonlyArray<{ who: 'Chief' | 'They'; words: string }>; heard: string; /** What Chief said behind it that it would do. */ advice?: string }
/** Beside the options, by their place: something of their own that they want done with it; time for it; not needed any more; none of these.
 *  What was to something else of Chief's had a word of its own, and most that was read wrong was that one (measured on the real model). */
const WAYS = ['own', 'later', 'over', 'else'] as const
export type Way = (typeof WAYS)[number]
/** How likely each is, of all that it could be, 0 to 1. */
export interface Reading { options: number[]; ways: Record<Way, number> }

/** So many lines of the talk since the question was put. */
const MOST_SINCE = 6
/** They wait for no longer than this, twice. */
const READS_MS = 2_000
export async function readsAs({ d, since, heard, advice }: Heard, access: LookAccess, signal: AbortSignal): Promise<Reading | undefined> {
  // The talk first, to its last words, and the ways behind it: a small "okay" is to what Chief said last ("So no chairs?" "Yes." is the no).
  const line = (who: string, words: string): string => `${who}: "${words}"`
  const text = [
    line('Chief', [d.spoken, advice].filter(Boolean).join(' ')), ...since.slice(-MOST_SINCE).map(({ who, words }) => line(who, words)), line('They', heard), '',
    `The question: ${d.question}`, ...d.options.map((one, i) => `${i + 1}: ${one}`), WAYS.join(', '),
  ].join('\n')
  const words = [...d.options.map((_, i) => String(i + 1)), ...WAYS]
  const chances = await chancesOf({ system: prompt('reads'), text: redact(text), access, words, timeoutMs: READS_MS, signal, isToSend: true }).catch(() => undefined)
  if (!chances) return undefined
  const from = d.options.length
  return { options: chances.slice(0, from), ways: Object.fromEntries(WAYS.map((way, i) => [way, chances[from + i]!])) as Record<Way, number> }
}

const sum = (all: number[]): number => all.reduce((a, b) => a + b, 0)
/** What it most likely is: an option by its place, or one of the others. */
export function mostly({ options, ways }: Reading): number | Way {
  const all: Array<[number | Way, number]> = [...options.map((chance, i): [number, number] => [i, chance]), ...WAYS.map((way): [Way, number] => [way, ways[way]])]
  // With nothing for any of them it says nothing, and that is no pick of the first.
  return all.reduce((best, one) => (one[1] > best[1] ? one : best), ['else', 0])[0]
}
/** It was not read, or nothing of it was. */
export const givesNothing = (reading: Reading | undefined): boolean => !reading || [...reading.options, ...Object.values(reading.ways)].every((chance) => !chance)
/** From here on it says the same. */
const SAME = 0.5
/** Whether what is to go to the agent is what they meant by this reading: an option, their own words as they are, or that it is not needed. */
export function isSame(reading: Reading, goes: number | 'own' | 'over'): boolean {
  const { options, ways } = reading, most = mostly(reading)
  // Their own words turn nothing round: whether they choose a way or say how, the agent reads it itself.
  if (goes === 'own') return sum(options) + ways.own >= SAME
  if (goes === 'over') return most === 'over' && ways.over >= SAME
  return most === goes && options[goes]! >= SAME
}
/** They gave an idea of Chief's own to an agent they named: a wish of their own by this reading, or the yes ([yes]) to it. Both are that. */
export const isGiven = ({ options, ways }: Reading, yes: number): boolean => (options[yes] ?? 0) + ways.own >= SAME
/** For whoever watches: what it read, and how sure it was. */
export const readingSaid = (reading: Reading, options: string[]): string => {
  const most = mostly(reading), [what, chance] = typeof most === 'number' ? [`"${options[most]}"`, reading.options[most]!] : [{ own: 'something of their own that they want done', later: 'that they want time for it', over: 'that it is not needed any more', else: 'none of the ways to answer it' }[most], reading.ways[most]]
  return `${what}, ${Math.round(chance * 100)} in 100`
}
