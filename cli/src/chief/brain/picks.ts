/**
 * Whether an agent that they name in answer to "Which one?" is the one they pick, or one they rule out: "Docs is busy" had sent the order to Docs, in 19 of 100 plays of ten such
 * answers (2026-12-31). What they say of it tells that, and no list of words does. It is asked for one word, and only where they say more than the name: right on 44 made-up answers,
 * twice each, in 0.3 s.
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { oddsOf, type LookAccess } from './reason.js'

export interface MaybePick { /** The order they gave before. */ order: string; /** What Chief asked. */ asked: string; heard: string; /** The agent they name. */ name: string }
/** Undefined: nobody could say, or it may be either. */
export type Picks = (asked: MaybePick, signal: AbortSignal) => Promise<boolean | undefined>

const PICKS_MS = 1_500
/** So sure it is of either: 0.88. */
const SURE = 2

export const picksBy = (access: LookAccess): Picks => async ({ order, asked, heard, name }, signal) => {
  const odds = await oddsOf({
    system: prompt('picks'), text: redact(`The order: "${order}"\nChief asked: "${asked}"\nThey said: "${heard}"\nThe agent is ${name}.`), access, of: 'yes', against: 'no', timeoutMs: PICKS_MS, signal, isToSend: true,
  }).catch(() => undefined)
  return odds === undefined || Math.abs(odds) < SURE ? undefined : odds > 0
}
