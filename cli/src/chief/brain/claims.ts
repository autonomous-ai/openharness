/**
 * Whether what Chief says to an order would have them think that it went, where nothing was sent. Of an answer that called no tool only its questions were heard: "Harbor map already put the
 * pier on the map at ten to eight." was thrown away, and they heard "That is not sent yet. Say it once more?" of a job that was done (2026-12-30). A list of the ways to say "sent" keeps the
 * wrong ones: "Tom's getting it" and "Blue it is" are on none.
 *
 * The model that holds the talk is asked for one word for each sentence. Of 34 made-up claims it found 32, where the lists found 9, and it took none of 30 true sentences for one. 0.4 s.
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { oddsOf, type LookAccess } from './reason.js'

/** What they ordered, and what Chief is about to say to it, sentence by sentence. */
export interface Claimed { ordered: string; sentences: readonly string[] }

/** They wait for it: where the word does not come by then, code says what it knows. */
const CLAIMS_MS = 2_500

/** Those [sentences] that have nobody think that the order went, in their order. None where nobody could say. */
export async function unclaimed({ ordered, sentences }: Claimed, access: LookAccess, signal: AbortSignal): Promise<string[]> {
  const sent = await Promise.all(sentences.map((one) => oddsOf({
    system: prompt('claims'), text: redact(`They ordered: "${ordered}"\nChief wants to say: "${one}"`), access, of: 'sent', against: 'open', timeoutMs: CLAIMS_MS, signal,
  }).catch(() => undefined)))
  return sentences.filter((_, i) => (sent[i] ?? 0) < 0)
}
