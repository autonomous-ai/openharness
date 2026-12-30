/**
 * Whether they are through, as they pause. A second of silence ended whatever they were saying ("Did the garden team push the latest map onto the branch
 * so", 2026-12-30), and no other length is right: who looks for a word is silent for longer than who is done. Their words tell. The model that holds the talk
 * is asked for one word, and how likely it holds that word says how long the microphone waits (pause.ts, cable/chiefPro.ts).
 *
 * It is asked again as the silence grows (pause.ts). Of 83 made-up sentences and 18 real ones that stopped in the middle, one of each was let go within three seconds and three of each within
 * eight; of 79 and 83 whole ones 76 and 75 at once, and all but two by three seconds. It takes 0.42 s, 0.7 at nine in ten: nobody waits for it (testing/throughScore.ts).
 */
import { redact } from '../listen/redact.js'
import type { Paused } from './pause.js'
import { prompt } from './prompts.js'
import { chancesOf, type LookAccess } from './reason.js'

/** After that nobody waits any more. */
const THROUGH_MS = 2_500

/** From 0 to 1. Rejects with LookFailed where the model tells nothing. */
export async function through({ said, silentMs, talk: { before }, isOnLine }: Paused, access: LookAccess, signal: AbortSignal): Promise<number> {
  const who = isOnLine ? 'The agent' : 'Chief', last = before ? `${who} said last: "${before.text.replace(/\[\w+\]\s*/g, '')}"` : `${who} has said nothing yet.`
  // On a line of LIVE the agent stands in Chief's place.
  const system = isOnLine ? prompt('through').replaceAll('Chief', 'the agent') : prompt('through')
  const [is] = await chancesOf({ system, text: redact(`${last}\n\nThe person, since they began: "${said}"\n\nThey have been silent for ${silentMs < 1_000 ? 'half a second' : `${silentMs / 1_000} seconds`}.`), access, words: ['through', 'on'], timeoutMs: THROUGH_MS, signal })
  return is!
}
