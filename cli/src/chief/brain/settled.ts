/**
 * Whether they want an agent to be told now. "I'm leaning towards circles, but don't tell Shop yet." had gone to Shop, all of it: each reader before this one asks what they choose,
 * and none whether it is to be sent (2026-12-31). No rule of words tells "Tell Shop not to use circles." from "Circles, but don't tell Shop.", their meaning does: the small judge is
 * asked for one word, of every answer and every order that says more than an option or a yes, beside what else is asked of it, at the one door that all of them leave by (deliver.ts).
 */
import { redact } from '../listen/redact.js'
import { talkLines, type Written } from './fits.js'
import { prompt } from './prompts.js'
import { chancesOf, type LookAccess } from './reason.js'

/** [asks]: the question of that agent, with its options. [message]: what Chief wrote for it, where it is an order. */
export interface Wanting { past: Written['past']; said: string; to: string; asks?: { question: string; options: readonly string[] }; message?: string }
const WAYS = ['send', 'hold', 'later', 'open'] as const
/** `hold`: not to be told now. `later`: another time, or on a word of theirs, which Chief cannot keep. `open`: nothing is decided. `unsure`: nobody could say, or not surely enough. */
export type Settled = (typeof WAYS)[number] | 'unsure'

/** They wait for it as for the others. */
const SETTLED_MS = 2_000
/** So sure that it is to go; from [NOT] on that it is not. */
export const SENDS = 0.6, NOT = 0.6

/** How likely each of [WAYS] is, in their order. Rejects where nobody could say. */
export async function settledOdds({ past, said, to, asks, message }: Wanting, access: LookAccess, signal: AbortSignal): Promise<number[]> {
  const text = [...talkLines(past), ...(asks ? [`${to} asked them: "${asks.question}" (${asks.options.join(' / ')})`] : []), `They say now: "${said}"`, message === undefined ? `Is ${to} to be told that now?` : `Is ${to} to be told now: "${message}"?`].join('\n')
  // An answer for another time is that answer: "Not tonight, on Friday."
  const words: ReadonlyArray<(typeof WAYS)[number]> = message === undefined ? WAYS.filter((one) => one !== 'later') : WAYS, odds = await chancesOf({ system: prompt('settled'), text: redact(text), access, words, timeoutMs: SETTLED_MS, signal, isToSend: true })
  return WAYS.map((one) => odds[words.indexOf(one)] ?? 0)
}
export const settledBy = (odds: readonly number[]): Settled => {
  const [send, hold, later, open] = odds as [number, number, number, number]
  if (send >= SENDS) return 'send'
  // What is not to go now, for the one reason or the other, is no doubt.
  if (hold + later >= NOT) return hold >= later ? 'hold' : 'later'
  return open >= NOT ? 'open' : 'unsure'
}
/** Undecided where nobody could say in time: never sent blindly. */
export const settledOf = async (wanting: Wanting, access: LookAccess, signal: AbortSignal): Promise<Settled> => settledBy(await settledOdds(wanting, access, signal).catch(() => [0, 0, 0, 0]))
