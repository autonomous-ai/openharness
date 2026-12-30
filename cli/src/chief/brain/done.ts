/**
 * Whether what the person asked an agent for is done, by the agent's own last words. Code knows only that its turn is over, and as they came back "Docs is done." would have been said of
 * one that wrote "I did not touch the photo." (2026-12-31). One word is asked of Harness's own model as they come back, beside the wait there is before the welcome anyway.
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { oddsOf, type LookAccess } from './reason.js'

/** What they asked for, and what its agent wrote last. */
export interface Ending { asked: string; said: string }

/** The welcome waits for it no longer than this once it could be said (talk.ts): with the 2 s before it, that is all the time there is. */
export const DONE_HOLDS_MS = 1_000
const DONE_MS = 3_000
/** The log of the odds from which on it is clearly done. */
const SURE = 2
const ASKED_LETTERS = 1_200, SAID_LETTERS = 3_000

/** False where it is not clear, or nobody could say. */
export async function isDone({ asked, said }: Ending, access: LookAccess, signal: AbortSignal): Promise<boolean> {
  const text = redact(`They asked: "${asked.slice(0, ASKED_LETTERS)}"\n\nThe agent wrote last:\n"${said.slice(-SAID_LETTERS)}"`)
  return await oddsOf({ system: prompt('done'), text, access, of: 'done', against: 'open', timeoutMs: DONE_MS, signal }).then((odds) => odds >= SURE, () => false)
}
