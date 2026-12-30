/**
 * Whether what is about to go to an agent can be taken back, where the words of it say nothing (lasting.ts): "Clear out the attic list?" "Go ahead." One small question to Harness's
 * own model, one word back. It is asked only of what would be sent now, and only stops it: with no answer in time it is read back to them, as what cannot be taken back is.
 */
import type { Decision } from '../types.js'
import { prompt } from './prompts.js'
import { type LookAccess, oddsOf } from './reason.js'

/** What is to go: [chosen] of what an agent asked, or an order. */
export interface Going { d?: Pick<Decision, 'question' | 'spoken' | 'options'>; chosen: string }
/** Whether it cannot be taken back. Undefined: nobody could say in time. */
export type Lasts = (going: Going, signal: AbortSignal) => Promise<boolean | undefined>

/** They wait for it: longer than this is a question to them. Nearly every answer is there in 0.4 s; at 1.2 s four of a hundred were not (2026-12-30). */
export const EFFECT_MS = 2_000

/** The log of the odds that it cannot be taken back. Undefined: no answer. */
export const effectOf = ({ d, chosen }: Going, access: LookAccess, signal: AbortSignal, timeoutMs = EFFECT_MS): Promise<number | undefined> => oddsOf({
  system: prompt('lasting'), access, of: 'never', against: 'undo', timeoutMs, signal,
  text: d ? `The agent asked: "${d.spoken}"\n${d.spoken.includes(d.question) ? '' : `In short: "${d.question}"\n`}It offered: ${d.options.map((one) => `"${one}"`).join(' or ')}.\nIt is told: "${chosen}"` : `The agent is told to do this: "${chosen}"`,
}).catch(() => undefined)
export const lastsBy = (access: LookAccess): Lasts => async (going, signal) => { const odds = await effectOf(going, access, signal); return odds === undefined ? undefined : odds > 0 }
