/**
 * Whether what Chief says would have them think that something went, where nothing was sent. The talk's model says now and then that it asked an agent, and called no tool: "I've asked
 * Stock.", and nobody was (3 of 340 orders, 2026-12-30). An order lost that they were told was done is the worst there is. A list of the ways to say it keeps the wrong ones: "Tom's getting
 * it" and "Blue it is" are on none, and it threw away what an agent had done by itself.
 *
 * The model that holds the talk is asked for one word for each sentence. Of 481 made-up ones (testing/claimsScore.ts) it found 88 of 91 that claim it, and let 386 of 390 others through, in
 * 0.4 s, 0.7 at nine in ten. Of 105 that must never be heard it found 104 behind "Yes, do that.", 98 behind "What's going on?", 95 behind "How is Docs doing?" and 97 behind a thank-you;
 * of 70 that may be it let 64, 66 and 64 through behind the last three. What an agent asks or waits for is no such claim: of 72 of those it takes out none, where it had taken out 3. That one
 * stops from now on is, whatever they said: "Tomorrow, then, and Shop stops here." was let through.
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { oddsOf, twice, type LookAccess } from './reason.js'

/** What they said, and what Chief is about to say to it, sentence by sentence. */
export interface Claimed { said: string; sentences: readonly string[] }

/** They wait for it: where the word does not come by then, code says what it knows. */
const CLAIMS_MS = 2_500
/** And so long once more where nobody had said it by then: an answer that is so was thrown away for that, and the model, asked anew, told of something else (2026-12-31). */
const ANEW_MS = 1_500
/** The log of the odds from which on it does: as likely as not. */
export const CLAIMS_FROM = 0

/** The log of the odds that [sentence] has them think so. Rejects where nobody could say. Asked for the other word, as what cannot be read counts against that (reason.ts). */
export const claimOdds = async (said: string, sentence: string, access: LookAccess, signal: AbortSignal, timeoutMs = CLAIMS_MS): Promise<number> => -await oddsOf({
  system: prompt('claims'), text: redact(`They said: "${said}"\nChief wants to say: "${sentence}"`), access, of: 'open', against: 'sent', timeoutMs, signal,
})

/** Those [sentences] that have nobody think that something went, in their order. None where nobody could say. */
export async function unclaimed({ said, sentences }: Claimed, access: LookAccess, signal: AbortSignal, timeoutMs = CLAIMS_MS): Promise<string[]> {
  // A late one threw away an answer that was so, and they heard "I have no answer to that." (2026-12-31): it is asked for once more.
  const oddsIn = (one: string, most: number): Promise<number | undefined> => twice((left, until) => claimOdds(said, one, access, until, left), access, signal, most)
  const sent = await Promise.all(sentences.map(async (one) => await oddsIn(one, timeoutMs) ?? (signal.aborted || access.isTheirs ? undefined : await oddsIn(one, Math.min(ANEW_MS, timeoutMs)))))
  return sentences.filter((_, i) => (sent[i] ?? CLAIMS_FROM) < CLAIMS_FROM)
}
