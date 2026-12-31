/**
 * Whether the quiet that they asked for is over with what they say now: "You can talk again.", "My call is done, who is stuck?". One word is
 * asked of the model, before anything is made of their words: 0.3 s. Left to a tool in the conversation, the same model said "I'm back." and
 * called it in 4 of 11 at best (2026-12-31). Asked so it had 60 of 60 that end a quiet, and 80 of 80 that do not.
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { oddsOf, type LookAccess } from './reason.js'

/** What they say while it is quiet, and how they asked for the quiet, where that is known here. */
export interface OnQuiet { wish?: string; heard: string }

const OVER_MS = 2_500
const LETTERS = 400

/** False where it is not, or nobody could say: then it is quiet until its time. */
export async function isQuietOver({ wish, heard }: OnQuiet, access: LookAccess, signal: AbortSignal): Promise<boolean> {
  const text = `${wish ? `They asked for it: "${redact(wish).slice(0, LETTERS)}"\n` : ''}They say now: "${redact(heard).slice(0, LETTERS)}"`
  return await oddsOf({ system: prompt('quiet-over'), text, access, of: 'over', against: 'still', timeoutMs: OVER_MS, signal }).then((odds) => odds >= 0, () => false)
}
