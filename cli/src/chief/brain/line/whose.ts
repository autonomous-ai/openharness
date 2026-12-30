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
  /** They had said that, and stopped; [heard] came right behind it, softer. */
  behind?: string
  /** They said that right behind [heard], which was softer: a colleague's end, or their own beginning. */
  ahead?: string
  /** What the agent said last on its line. */
  last?: string
  /** What they said to it before, the newest last. */
  before: readonly string[]
}

/** After that nobody waits any more: the words go. */
const WHOSE_MS = 2_500
const BEFORE = 3

/** The log of the odds that it was for the agent: under 0, it more likely was for somebody else. Rejects with LookFailed where the model tells nothing. */
export async function whose({ heard, last, before, behind, ahead }: HeardThere, access: LookAccess, signal: AbortSignal): Promise<number> {
  const said = before.slice(-BEFORE).map((one) => `"${one}"`).join(' ')
  const text = `${said ? `The person said to the agent before: ${said}` : 'The person has said nothing to the agent before.'}\n${last ? `The agent said last: "${last}"` : 'The agent has said nothing yet.'}\n\n${behind === undefined ? '' : `The person has just said to the agent: "${behind}"\nThen they stopped, or went on more softly. Is what was heard now the same person going on with that?\n`}${ahead === undefined ? '' : `Right after what was heard now, and louder, the person said to the agent: "${ahead}"\nIs what was heard now the same person beginning to say that?\n`}Heard now: "${heard}"`
  return await oddsOf({ system: prompt('line-whom'), text: redact(text), access, of: 'agent', against: 'room', timeoutMs: WHOSE_MS, signal })
}

/** Under this it was for somebody else, one in eight. What they told an agent and it never got is worse than a colleague's sentence that it did get. With this of 49 made-up
 *  sentences of theirs none was lost, and of 46 of the room's 5 to 7 went. */
const LEAST = -2
/** A voice so much farther off than theirs mostly is. Of 58 sentences of theirs from a real Pro 16 were under 0 and 6 under this, of the room's 12 of 25. */
const FAR = -1
/** Whether [words] go to the agent, by the model's [odds], even where it told nothing, and by how [near] the voice was against theirs (toWhom.ts `nearer`). A bare yes or no
 *  tells nothing of whom it is to, and is what is said most at the next table: from plainly farther away it goes to nobody. */
export const isForAgent = (words: string, odds: number | undefined, near: number): boolean => !(isYesOrNo(words) && near < FAR) && (odds ?? 0) + near >= LEAST

/** An aside is theirs from here on. Somebody who trails off loses no word, and what a colleague says far off stays out of what they said (testing/asideScore.ts). */
const ASIDE = 0
export const isTheirAside = (odds: number): boolean => odds >= ASIDE
