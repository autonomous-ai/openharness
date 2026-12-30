/**
 * Whether they are through, as they pause. A second of silence ended whatever they were saying ("Did the garden team push the latest map onto the branch
 * so", 2026-12-30), and no other length is right: who looks for a word is silent for longer than who is done. Their words tell. The model that holds the talk
 * is asked for one word, and how likely it holds that word says how long the microphone waits (pause.ts, cable/chiefPro.ts).
 *
 * Of 101 things said to a real Pro in two days, marked by hand, it told all 18 that had stopped in the middle from the 83 that were whole: 4.0 s would be
 * waited after those, and 1.1 s after these, as after everything before. It takes 0.35 s, 0.52 at nine in ten: nobody waits for it (testing/throughScore.ts).
 */
import { redact } from '../listen/redact.js'
import type { Paused } from './pause.js'
import { prompt } from './prompts.js'
import { chancesOf, type LookAccess } from './reason.js'

/** After that nobody waits any more. */
const THROUGH_MS = 2_500

/** From 0 to 1. Rejects with LookFailed where the model tells nothing. */
export async function through({ said, talk: { before } }: Paused, access: LookAccess, signal: AbortSignal): Promise<number> {
  const last = before ? `Chief said last: "${before.text.replace(/\[\w+\]\s*/g, '')}"` : 'Chief has said nothing yet.'
  const [is] = await chancesOf({ system: prompt('through'), text: redact(`${last}\n\nThe person, since they began: "${said}"`), access, words: ['through', 'on'], timeoutMs: THROUGH_MS, signal })
  return is!
}
