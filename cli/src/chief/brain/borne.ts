/**
 * Whether what Chief is about to state is so by what it was told. It is asked where the model had tried to send a question of theirs as an answer:
 * "how many boats are in the harbor?", with "Open it tonight?" before them, 1 time in 45 (2026-12-30). That is refused, and what it writes after it
 * may tell of what it thinks was done. No list of claims has all of those ("the lights are green over there"), so nothing it stated was heard, and a good
 * answer was thrown away with the rest: "What was cleaned? 22 rooms."
 *
 * One small question for each sentence, and one word back: the one that is asked of what is said of a project (passing.ts), with the same prompt.
 * Their question stands with it: "Yes, they went out this morning." alone was borne out by something else that did.
 */
import { oddsOf, type LookAccess } from './reason.js'
import { prompt } from './prompts.js'

/** What they asked, what Chief is about to say to that, sentence by sentence, and what it has that from. */
export interface Stated { asked: string; told: readonly string[]; sentences: readonly string[] }

/** They wait for it: where the word does not come by then, code says what it knows. */
const BORNE_MS = 2_500
/** The log of the odds from which on a sentence is said, as in passing.ts. */
const SURE = 2

/** Those [sentences] that are borne out by what it was [told], in their order. Undefined: none of them could be asked about. */
export async function bears({ asked, told, sentences }: Stated, access: LookAccess, signal: AbortSignal): Promise<string[] | undefined> {
  const notes = told.map((one) => one.trim()).filter(Boolean).join('\n\n')
  if (!notes) return []
  const sure = await Promise.all(sentences.map((one) => oddsOf({ system: prompt('think-borne'), text: `The notes:\n${notes}\n\nThey asked: "${asked}"\nThe sentence: "${one}"`, access, of: 'yes', against: 'no', timeoutMs: BORNE_MS, signal }).catch(() => undefined)))
  if (sentences.length && sure.every((one) => one === undefined)) return undefined
  return sentences.filter((_, i) => (sure[i] ?? -Infinity) >= SURE)
}
