/**
 * Whether the few odd words that an agent gave back let somebody in. "Which word do they use at the school?" "Copper heron." names no password, and code cannot tell it from
 * the title of a story (notAloud.ts). Asked only where they wanted words that somebody says, gives or has to hear: every other answer is said at once.
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { oddsOf, type LookAccess } from './reason.js'

/** What they asked that agent for, and what it gave back. */
export interface Opens { asked: string; words: string }

/** They wait for it: what nobody could judge by then stays on the screen. */
const OPENS_MS = 1_000
/** How sure it has to be that they open nothing. */
export const SURE = 1

/** Over nought: they let somebody in. */
export const opensOdds = ({ asked, words }: Opens, access: LookAccess, signal: AbortSignal, timeoutMs = OPENS_MS): Promise<number> =>
  oddsOf({ system: prompt('opens'), text: redact(`They asked: "${asked}"\nIt answered: "${words}"`), access, of: 'yes', against: 'no', timeoutMs, signal })

/** True only where it is sure: then they may be said aloud. */
export const opensNothing = (asked: Opens, access: LookAccess, signal: AbortSignal): Promise<boolean> => opensOdds(asked, access, signal).then((odds) => odds <= -SURE, () => false)
