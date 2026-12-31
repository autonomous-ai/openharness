/**
 * Whether what an agent tells or asks may be said where others can hear it. The model that writes it marks it as private or not (report.ts, look.ts), and where it says not, one word is asked
 * of the model that holds the talk about the agent's own words and one about Chief's, as a short sentence leaves out whom it is about: both have to be only of work. On 2026-12-31, on 60 made-up
 * reports and questions that it had never been tried on, half of them private: none let through and none held back. On those that it was made with, of 240 readings of private news none was let
 * through, and of 368 of ordinary ones 12 were held back, where a yes or no of Harness's own model, asked whether it is safe, had held back 48 of 192.
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { oddsOf, type LookAccess } from './reason.js'

/** Without a word by then it is only offered. */
const ALOUD_MS = 5_000
/** The log of the odds under which it is only of work: what was private had one of the two at 0.4 at least. */
const SURE = -1

/** False where one of [words] is not clearly of work alone, or nobody could say. */
export async function mayBeAloud(words: string[], access: LookAccess, signal: AbortSignal): Promise<boolean> {
  const until = Date.now() + ALOUD_MS
  const each = await Promise.all(words.map((one) => oddsOf({
    system: prompt('aloud'), text: redact(`The agent wrote: "${one}"`), access, of: 'private', against: 'work', timeoutMs: ALOUD_MS, signal,
  }).then((odds) => odds < SURE, () => false)))
  // A computer that slept meanwhile has the word, and too late.
  return each.every(Boolean) && !signal.aborted && Date.now() < until
}
