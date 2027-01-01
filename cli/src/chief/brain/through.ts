/**
 * Whether they are through, as they pause. A second of silence ended whatever they were saying ("Did the garden team push the latest map onto the branch
 * so", 2026-12-30), and no other length is right: who looks for a word is silent for longer than who is done. Their words tell. The model that holds the talk
 * is asked for one word, and how likely it holds that word says how long the microphone waits (pause.ts, cable/chiefPro.ts).
 *
 * A third word is for who only tells something: each sentence is whole, and nothing is asked, ordered or answered with it. What they want comes behind it.
 *
 * Of what only tells something it is asked besides whether that is small talk, with all of it there (`prompts/small-talk.md`): nothing comes behind "It is raining again outside.", while "I talked to my
 * sister about the summer." begins a story. Read three times each, it held 81 of 84 such, and none of 201 that tell of work, begin a story or lead on (2027-01-01).
 *
 * It is asked again as the silence grows (pause.ts). On 2026-12-31, held to be through after 0.5, 1.5 and 3 s: of 420 places in long dictations where they went on behind a whole sentence 35, 38 and
 * 48 % (70, 74 and 87 % while it had only two words to choose from); of 79 whole sentences 79, 79, 79; of 83 that had stopped in the middle one by 3 s and one by 8 s. It takes 0.35 s, 0.62 at nine
 * in ten: nobody waits for it (testing/throughScore.ts).
 */
import { redact } from '../listen/redact.js'
import type { Paused, Chances } from './pause.js'
import { prompt } from './prompts.js'
import { chancesOf, type LookAccess } from './reason.js'

/** After that nobody waits any more. */
const THROUGH_MS = 2_500

/** Each from 0 to 1. Rejects with LookFailed where the model tells nothing. */
export async function through({ said, silentMs, talk: { before, open } }: Paused, access: LookAccess, signal: AbortSignal): Promise<Chances> {
  const last = before ? `Chief said last: "${before.text.replace(/\[\w+\]\s*/g, '')}"` : 'Chief has said nothing yet.'
  const waits = open ? `\n\nStill open, and theirs to answer: "${open.question}" One of: ${open.options.join('; ')}.` : ''
  const [is, telling] = await chancesOf({ system: prompt('through'), text: redact(`${last}${waits}\n\nThe person, since they began: "${said}"\n\nThey have been silent for ${silentMs < 1_000 ? 'half a second' : `${silentMs / 1_000} seconds`}.`), access, words: ['through', 'telling', 'on'], timeoutMs: THROUGH_MS, signal })
  // A model of theirs says one word, and not how sure it is.
  const small = access.isTheirs ? undefined : async (): Promise<number> => (await chancesOf({ system: prompt('small-talk'), text: redact(`${last}\n\nThe person: "${said}"`), access, words: ['answer', 'wait'], timeoutMs: THROUGH_MS, signal }))[0]!
  return { through: is!, telling: telling!, ...(small && { small }) }
}
