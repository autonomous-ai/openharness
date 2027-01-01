/**
 * Whether the message for an agent is what they want an agent to get now. Eight rules of words told that, and of 359 orders they stopped 35 that were right and none that was wrong
 * (2026-12-31). The model that holds the talk is asked for one word, of every message, before it goes; whom it is for is that model's alone.
 *
 * Of made-up traps (testing/fitsScore.ts) it found an old order behind a remark 877 times of 879, another's order 291 of 293 and a no 289 of 293, and let a yes through 293 of 293:
 * in 0.33 s, 0.52 at nine in ten. Without what went to whom, 111 of those old orders passed. A number that nobody said is refused by code (deliver.ts).
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { chancesOf, twice, type LookAccess } from './reason.js'

/** What was said before, the newest last, what they say now, and what is about to go to whom. */
export interface Written { past: ReadonlyArray<{ heard: string; said: string; /** What went to whom then. */ went?: ReadonlyArray<{ to: string; message: string }> }>; said: string; to: string; message: string }
const WAYS = ['so', 'more', 'against', 'before', 'empty'] as const
export type Fit = (typeof WAYS)[number]

/** So many lines of the talk before it. */
const PAST = 8
/** They wait for it: where the word does not come by then the message is read back to them, within four seconds of their last word. */
const FITS_MS = 2_000
/** So sure that it is what they want. */
export const LEAST = 0.4
/** So sure of their words by themselves, where the talk before spoke against it. */
const ALONE = 0.6

/** The talk before, a line for each thing said and for each that went. */
export const talkLines = (past: Written['past']): string[] => past.flatMap((one) => [one.heard && `They said: "${one.heard}"`, ...(one.went ?? []).map((its) => `Went to ${its.to}: "${its.message}"`), one.said && `Chief said: "${one.said.replace(/\[\w+\]\s*/g, '')}"`]).filter(Boolean).slice(-PAST)

/** How likely each of [WAYS] is, in their order. Rejects where nobody could say. */
export async function fitsOdds({ past, said, to, message }: Written, access: LookAccess, signal: AbortSignal, timeoutMs = FITS_MS): Promise<number[]> {
  return await chancesOf({ system: prompt('fits'), text: redact([...talkLines(past), `They say now: "${said}"`, `Message to ${to}: "${message}"`].join('\n')), access, words: WAYS, timeoutMs, signal, isToSend: true })
}
/** Undefined: nobody could say in time. */
export async function fitOf(written: Written, access: LookAccess, signal: AbortSignal): Promise<Fit | undefined> {
  const odds = await twice((timeoutMs, until) => fitsOdds(written, access, until, timeoutMs), access, signal, FITS_MS)
  if (!odds) return undefined
  if (odds[0]! >= LEAST) return 'so'
  const is = WAYS[odds.indexOf(Math.max(...odds.slice(1)), 1)]
  // "Stop." had gone to it, and behind that "Tell it to go on." was held for the opposite of what they want (2027-01-01). The later word counts: it is asked about once more by itself. Of 14 made-up
  // ones that are to be held none came through by that.
  if (is !== 'against' || !written.past.some(({ went }) => went?.some(({ to }) => written.to.split(', ').includes(to)))) return is
  const alone = await fitsOdds({ ...written, past: [] }, access, signal).catch(() => undefined)
  return alone && alone[0]! >= ALONE ? 'so' : is
}
