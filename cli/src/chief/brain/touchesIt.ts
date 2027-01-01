/**
 * Whether what they said beside a question that is open bears on it. "Sam is still using the boat pictures." and "I took the last bus." are the same to code, and a yes to "delete the nine folders?" had gone
 * without the first (2027-01-01). Asked only as something that cannot be taken back is about to be read back, of what no rule knows for a limit. Only what it is sure of is left out: anything else is heard.
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { chancesOf, type LookAccess } from './reason.js'

/** What is asked, what they said beside it, and what Chief said to that. */
export interface MaybeTouches { question: string; options: readonly string[]; heard: string; said: string }
/** They wait for it: what nobody could judge by then is read back. */
const TOUCHES_MS = 1_000
/** The chance it has to give "no", that it is of something else. What is neither word is no such answer. */
export const SURE = 0.88

/** The chance that it is of something else. */
export const elseChance = ({ question, options, heard, said }: MaybeTouches, access: LookAccess, signal: AbortSignal, timeoutMs = TOUCHES_MS): Promise<number> =>
  chancesOf({ system: prompt('touches-it'), text: redact(`The question: "${question}"\nThe ways: ${options.map((one) => `"${one}"`).join(', ')}\nThey said: "${heard}"\nThe assistant said to that: "${said}"`), access, words: ['no', 'yes'], timeoutMs, signal }).then(([no]) => no ?? 0)

/** False only where it is sure that it is of something else. */
export const touchesIt = (asked: MaybeTouches, access: LookAccess, signal: AbortSignal): Promise<boolean> => elseChance(asked, access, signal).then((chance) => chance < SURE, () => true)
