/**
 * Whose words a microphone heard where no press tells it: a softer word in a pause on the light (pause.ts), and a note for an agent that nobody ended (line.ts). On the afternoon of
 * 2026-12-30 a colleague's "Yes." and what a lamp answered went to an agent. No rule of names or phrases tells them apart, their meaning does: the model of the talk is asked for
 * one word, and how sure it is of that.
 */
import { redact } from '../../listen/redact.js'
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

/** As likely as not they are theirs. Somebody who trails off loses no word, and what a colleague says far off stays out of what they said (testing/asideScore.ts). */
const EVEN = 0
export const isTheirs = (odds: number): boolean => odds >= EVEN
