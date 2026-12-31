/**
 * Whether what Chief says would have them think that something went, where nothing was sent. The talk's model says now and then that it asked an agent, and called no tool: "I've asked
 * Stock.", and nobody was (3 of 340 orders, 2026-12-30). An order lost that they were told was done is the worst there is. A list of the ways to say it keeps the wrong ones: "Tom's getting
 * it" and "Blue it is" are on none, and it threw away what an agent had done by itself.
 *
 * The model that holds the talk is asked for one word for each sentence. Of 442 made-up ones (testing/claimsScore.ts) it found 71 of 73 that claim it, and let 366 of 369 others through, in
 * 0.42 s, 0.69 at nine in ten. Of 100 that must never be heard it found 100 behind "Yes, do that.", 89 behind "What's going on?", 86 behind "How is Docs doing?" and 87 behind a thank-you,
 * where the wording before had found 99, 37, 38 and 15; of 70 that may be it let 63, 67 and 62 through behind the last three.
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { oddsOf, type LookAccess } from './reason.js'

/** What they said, and what Chief is about to say to it, sentence by sentence. */
export interface Claimed { said: string; sentences: readonly string[] }

/** They wait for it: where the word does not come by then, code says what it knows. */
const CLAIMS_MS = 2_500
/** The log of the odds from which on it does: as likely as not. */
export const CLAIMS_FROM = 0

/** The log of the odds that [sentence] has them think so. Rejects where nobody could say. Asked for the other word, as what cannot be read counts against that (reason.ts). */
export const claimOdds = async (said: string, sentence: string, access: LookAccess, signal: AbortSignal): Promise<number> => -await oddsOf({
  system: prompt('claims'), text: redact(`They said: "${said}"\nChief wants to say: "${sentence}"`), access, of: 'open', against: 'sent', timeoutMs: CLAIMS_MS, signal,
})

/** Those [sentences] that have nobody think that something went, in their order. None where nobody could say. */
export async function unclaimed({ said, sentences }: Claimed, access: LookAccess, signal: AbortSignal): Promise<string[]> {
  const sent = await Promise.all(sentences.map((one) => claimOdds(said, one, access, signal).catch(() => CLAIMS_FROM)))
  return sentences.filter((_, i) => sent[i]! < CLAIMS_FROM)
}
