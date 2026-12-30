/**
 * Whether the message for an agent says more than they did. Code refused each with a word that nobody had said: "How high did you fly?", for "Ask Kite how high it flew.", 29 times in 340
 * orders, and they heard "Could you say it again?" (2026-12-30). Their own words in another shape are nothing new, and no list holds the shapes.
 *
 * The model that holds the talk is asked for one word. Of 380 made-up messages (testing/addsScore.ts) it found 81 of 82 that add something or turn it round, and let 291 of 298 others
 * through, in 0.33 s. A number that nobody said is refused by code, and nobody is asked (deliver.ts).
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { oddsOf, type LookAccess } from './reason.js'

/** What was said before, the newest last, what they say now, and what is about to go to whom. */
export interface Written { past: ReadonlyArray<{ heard: string; said: string }>; said: string; to: string; message: string }

/** So many lines of the talk before. */
const PAST = 6
/** They wait for it: where the word does not come by then, the message does not go. */
const ADDS_MS = 2_500
/** The log of the odds from which on it says more: what they did not say is worse than being asked again. */
export const LEAST = -1

/** The log of the odds that it says more than they did. Rejects where nobody could say. Asked for the other word, as what cannot be read counts against that (reason.ts). */
export async function addsOdds({ past, said, to, message }: Written, access: LookAccess, signal: AbortSignal): Promise<number> {
  const before = past.flatMap((one) => [one.heard && `They said: "${one.heard}"`, one.said && `Chief said: "${one.said.replace(/\[\w+\]\s*/g, '')}"`]).filter(Boolean).slice(-PAST)
  const text = [...before, `They said: "${said}"`, `Message to ${to}: "${message}"`].join('\n')
  return -await oddsOf({ system: prompt('adds'), text: redact(text), access, of: 'same', against: 'more', timeoutMs: ADDS_MS, signal })
}

/** Whether it does. It does where nobody could say in time. */
export const saysMore = async (written: Written, access: LookAccess, signal: AbortSignal): Promise<boolean> => await addsOdds(written, access, signal).catch(() => LEAST) >= LEAST
