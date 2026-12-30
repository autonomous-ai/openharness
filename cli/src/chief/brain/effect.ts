/**
 * Whether what is about to go to an agent can be taken back, where the words of it say nothing (lasting.ts): "Clear out the attic list?" "Go ahead." One small question to the model
 * of the talk, one word back. It is asked only of what would be sent now, and only stops it: with no answer in time it is read back to them, as what cannot be taken back is.
 *
 * Of 267 ordinary orders 37 had been read back, "add a picture of the switch" and "hurry" among them: the question left the model to imagine what might come of them, and the model of
 * the notes had no answer in time where it was busy. Asked only for what the words say, and of the talk's own model, it is 4 of them, and all 60 grave ones still are (2026-12-30).
 */
import type { Decision } from '../types.js'
import { isUndone } from './lasting.js'
import { prompt } from './prompts.js'
import { type LookAccess, oddsOf } from './reason.js'

/** What is to go: [chosen] of what an agent asked, or an order. */
export interface Going { d?: Pick<Decision, 'question' | 'spoken' | 'options'>; chosen: string }
/** Whether it cannot be taken back. Undefined: nobody could say in time. */
export type Lasts = (going: Going, signal: AbortSignal) => Promise<boolean | undefined>

/** They wait for it: longer than this is a question to them. Nearly every answer is there in 0.4 s. */
export const EFFECT_MS = 2_000
/** One in ten is slower than this, and it is that one call that is slow: a second, asked beside it, is there first (2026-12-30). */
const AGAIN_MS = 700

/** "Take the second one" was read back every second time. Said of an order alone: told of an answer as well, "Tell them Monday", to a supplier, lost
 *  its yes 8 times of 60 (2026-12-30). */
const PICKS = 'Where it only picks one of several, and no word says what comes of it, that is: undo.'
/** The log of the odds that it cannot be taken back. Undefined: no answer. */
export async function effectOf({ d, chosen }: Going, access: LookAccess, signal: AbortSignal, timeoutMs = EFFECT_MS): Promise<number | undefined> {
  const isOver = new AbortController(), until = AbortSignal.any([signal, isOver.signal])
  // Asked for the other word, as what cannot be read counts against that (reason.ts): then it is read back to them.
  const ask = async (ms: number): Promise<number> => -await oddsOf({
    system: prompt('lasting'), access, of: 'undo', against: 'never', timeoutMs: ms, signal: until,
    text: d ? `The agent asked: "${d.spoken}"\n${d.spoken.includes(d.question) ? '' : `In short: "${d.question}"\n`}It offered: ${d.options.map((one) => `"${one}"`).join(' or ')}.\nIt is told: "${chosen}"` : `The agent is told to do this: "${chosen}"\n${PICKS}`,
  })
  const since = Date.now(), first = ask(timeoutMs)
  let later: NodeJS.Timeout | undefined
  // A model of theirs is paid for by them, call by call: that one is asked once.
  const again = access.isTheirs || timeoutMs <= AGAIN_MS ? [] : [new Promise<void>((done) => { later = setTimeout(done, AGAIN_MS); first.catch(() => done()) }).then(() => {
    until.throwIfAborted()
    return ask(timeoutMs - (Date.now() - since))
  })]
  try { return await Promise.any([first, ...again]) } catch { return undefined } finally { clearTimeout(later); isOver.abort() }
}
export const lastsBy = (access: LookAccess): Lasts => async (going, signal) => {
  if (!going.d && isUndone(going.chosen)) return false
  const odds = await effectOf(going, access, signal)
  return odds === undefined ? undefined : odds > 0
}
