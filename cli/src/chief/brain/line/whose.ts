/**
 * Whose words an open line of LIVE has heard. Its microphone opens by itself after what the agent says, in an open office, beside a lamp that talks: on the afternoon of 2026-12-30
 * a colleague's "Yes." and what the lamp answered went to an agent. No rule of names or phrases tells them apart, their meaning does: the model of the talk is asked for one word,
 * and how sure it is of that, in the same moment in which it is asked whether they are through (through.ts). So nobody waits for it (testing/lineWhomScore.ts).
 */
import { redact } from '../../listen/redact.js'
import { isYesOrNo } from '../heard.js'
import { prompt } from '../prompts.js'
import { oddsOf, type LookAccess } from '../reason.js'

export interface HeardThere {
  heard: string
  /** What the agent said last on its line. */
  last?: string
  /** What they said to it before, the newest last. */
  before: readonly string[]
}

/** After that nobody waits any more: the words go. */
const WHOSE_MS = 2_500
const BEFORE = 3

/** The log of the odds that it was for the agent: under 0, it more likely was for somebody else. Rejects with LookFailed where the model tells nothing. */
export async function whose({ heard, last, before }: HeardThere, access: LookAccess, signal: AbortSignal): Promise<number> {
  const said = before.slice(-BEFORE).map((one) => `"${one}"`).join(' ')
  const text = `${said ? `The person said to the agent before: ${said}` : 'The person has said nothing to the agent before.'}\n${last ? `The agent said last: "${last}"` : 'The agent has said nothing yet.'}\n\nHeard now: "${heard}"`
  return await oddsOf({ system: prompt('line-whom'), text: redact(text), access, of: 'agent', against: 'room', timeoutMs: WHOSE_MS, signal })
}

/** Under this it was for somebody else, one in eight. What they told an agent and it never got is worse than a colleague's sentence that it did get. */
const LEAST = -2
/** Whether [words] go to the agent, by the model's [odds], none where it told nothing, and by how [near] the voice was against theirs (toWhom.ts `nearer`). A bare yes or no
 *  tells nothing of whom it is to, and is what is said most at the next table: from farther away than they are it goes to nobody. */
export const isForAgent = (words: string, odds: number | undefined, near: number): boolean => !(isYesOrNo(words) && near < 0) && (odds === undefined || odds + near >= LEAST)
