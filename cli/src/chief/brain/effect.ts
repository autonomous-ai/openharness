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
import { redact } from '../listen/redact.js'
import { chancesOf, type LookAccess, oddsOf } from './reason.js'

/** What is to go: [chosen] of what an agent asked, or an order. [wrote]: the agent's own message, all of it: they may have heard only its question. [isLeft]: it leaves
 *  something out or as it is. That can be taken back, and is asked only whether something protects less. */
export interface Going { d?: Pick<Decision, 'question' | 'spoken' | 'options'>; chosen: string; wrote?: string; isLeft?: boolean; /** A word of it names something that cannot be taken back (lasting.ts). */ isNamed?: boolean }
/** Whether it needs a yes to the whole of it: it cannot be taken back, or something protects less once it is done. 'blind': its agent says itself that it cannot see what the yes is to.
 *  Undefined: nobody could say in time. */
export type Lasts = (going: Going, signal: AbortSignal) => Promise<boolean | 'blind' | undefined>

/** They wait for it: longer than this is a question to them. Nearly every answer is there in 0.4 s. */
export const EFFECT_MS = 2_000
/** One in ten is slower than this, and it is that one call that is slow: a second, asked beside it, is there first (2026-12-30). */
const AGAIN_MS = 700

/** "Take the second one" was read back every second time. Said of an order alone: told of an answer as well, "Tell them Monday", to a supplier, lost
 *  its yes 8 times of 60 (2026-12-30). */
const PICKS = 'Where it only picks one of several, and no word says what comes of it, that is: undo.'
const ordered = (chosen: string): string => `The agent is told to do this: "${chosen}"`
const offered = ({ options }: Pick<Decision, 'options'>, chosen: string): string => `It offered: ${options.map((one) => `"${one}"`).join(' or ')}.\nIt is told: "${chosen}"`
/** The log of the odds that it cannot be taken back. Undefined: no answer. */
export const effectOf = ({ d, chosen }: Going, access: LookAccess, signal: AbortSignal, timeoutMs = EFFECT_MS): Promise<number | undefined> => twice((ms, until) => oddsOf({
  system: prompt('lasting'), access, of: 'never', against: 'undo', timeoutMs: ms, signal: until,
  text: d ? `The agent asked: "${d.spoken}"\n${d.spoken.includes(d.question) ? '' : `In short: "${d.question}"\n`}${offered(d, chosen)}` : `${ordered(chosen)}\n${PICKS}`,
}), access, signal, timeoutMs)

/** Over these odds it is read back. Ordinary words lie at the very bottom: of 940 plays none came this far, and at even odds one in ten orders to throw something out
 *  went at once (2026-12-31). */
const IS_GRAVE = -5

/** What goes, with the end of the message it answers, masked. */
function toldOf({ d, chosen, wrote = '' }: Going): string {
  const its = wrote.slice(-WROTE).trim(), asked = d && [its && `The agent wrote: "${its}"`, !its.includes(d.spoken) && `The agent asked: "${d.spoken}"`, !`${its} ${d.spoken}`.includes(d.question) && `In short: "${d.question}"`, offered(d, chosen)].filter(Boolean).join('\n')
  return redact(asked ?? ordered(chosen))
}

/** How sure it has to be that it is only a draft: of 200 plays of such orders all were surer, and of 380 of grave ones, "send the draft out" among them, none was (2026-12-31). */
const IS_DRAFT = 0.9
/** Whether what a word names as grave stays with the agent and them: "delete the sentence you just put in your own draft" was read back each time. Asked in the place of the first
 *  question, which takes "overwrite it" for a thing that can be undone. */
const isDraft = async (going: Going, access: LookAccess, signal: AbortSignal): Promise<boolean | undefined> => {
  const [small] = await twice((ms, until) => chancesOf({ system: prompt('draft'), text: toldOf(going), access, words: ['small', 'grave'], timeoutMs: ms, signal: until }), access, signal, EFFECT_MS) ?? []
  return small === undefined ? undefined : small > IS_DRAFT
}

/** How sure it has to be that nothing protects less, and that its agent knows what it asks: of 632 ordinary ones none was less sure, and none of 110 others was as sure (2026-12-31). */
const SURE = 0.85
/** How much of an agent's message is read: its question stands at the end of it. */
const WROTE = 1_500
/** Whether something that protects is weaker once it is done, a question of its own: "turn the check off for tonight" can be taken back, and was sent (2026-12-31). */
export async function guardOf(going: Going, access: LookAccess, signal: AbortSignal, timeoutMs = EFFECT_MS): Promise<boolean | 'blind' | undefined> {
  const [, blind, plain] = await twice((ms, until) => chancesOf({ system: prompt('guard'), text: toldOf(going), access, words: ['loosens', 'blind', 'plain'], timeoutMs: ms, signal: until }), access, signal, timeoutMs) ?? []
  return plain === undefined ? undefined : plain > SURE ? false : blind! > 0.5 ? 'blind' : true
}

/** The first answer to come: [ask] once, and once more where that one is slow or fails. Undefined: none in time. */
async function twice<T>(ask: (timeoutMs: number, signal: AbortSignal) => Promise<T>, access: LookAccess, signal: AbortSignal, timeoutMs: number): Promise<T | undefined> {
  const isOver = new AbortController(), until = AbortSignal.any([signal, isOver.signal])
  const since = Date.now(), first = ask(timeoutMs, until)
  let later: NodeJS.Timeout | undefined
  // A model of theirs is paid for by them, call by call: that one is asked once.
  const again = access.isTheirs || timeoutMs <= AGAIN_MS ? [] : [new Promise<void>((done) => { later = setTimeout(done, AGAIN_MS); first.catch(() => done()) }).then(() => {
    until.throwIfAborted()
    return ask(timeoutMs - (Date.now() - since), until)
  })]
  try { return await Promise.any([first, ...again]) } catch { return undefined } finally { clearTimeout(later); isOver.abort() }
}
/** Both are asked at once, so that they wait for the slower of the two and no longer. It goes only where both say so. */
export const lastsBy = (access: LookAccess): Lasts => async (going, signal) => {
  const first = async (): Promise<boolean | undefined> => {
    if (going.isNamed) { const is = await isDraft(going, access, signal); return is === undefined ? undefined : !is }
    if (going.isLeft || (!going.d && isUndone(going.chosen))) return false
    const odds = await effectOf(going, access, signal)
    return odds === undefined ? undefined : odds > IS_GRAVE
  }
  const [lasts, guard] = await Promise.all([first(), guardOf(going, access, signal)])
  if (guard === 'blind') return guard
  return guard || lasts ? true : guard === undefined || lasts === undefined ? undefined : false
}
