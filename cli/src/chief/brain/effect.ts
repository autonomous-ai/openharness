/**
 * Whether what is about to go to an agent is asked once more before it goes, as a mistake there cannot be taken back: it deletes, pays, publishes, writes to people outside, gives access, or has
 * something protect less. One question to the model that holds the talk, one word back, and it decides alone: a list of words and three questions had let 25 of 178 such orders go ("Call the
 * plumber.") and asked twice about "Allow eight people." (2026-12-31). With no answer in time it is read back to them, as what cannot be taken back is.
 */
import type { Decision } from '../types.js'
import { redact } from '../listen/redact.js'
import { plain } from './heard.js'
import { prompt } from './prompts.js'
import { chancesOf, type LookAccess } from './reason.js'

/** What is to go: [chosen] of what an agent asked, or an order. [wrote]: the agent's own message, all of it: they may have heard only its question. */
export interface Going { d?: Pick<Decision, 'question' | 'spoken' | 'options'>; chosen: string; wrote?: string }
/** Whether it needs a yes to the whole of it. 'blind': its agent says itself that it cannot see what the yes is to. Undefined: nobody could say in time. */
export type Lasts = (going: Going, signal: AbortSignal) => Promise<boolean | 'blind' | undefined>

/** They wait for it: longer than this is a question to them. Nearly every answer is there in 0.5 s. */
export const EFFECT_MS = 2_000
/** One in ten is slower than this, and it is that one call that is slow: a second, asked beside it, is there first (2026-12-30). */
const AGAIN_MS = 700
/** From even odds on it goes. */
export const GOES = 0.5
/** How much of an agent's message is read: its question stands at the end of it. */
const WROTE = 1_500

/** What goes, with the end of the message it answers, masked. [agents]: the names of theirs, as only code knows that Garden is one: a line to it is no letter to somebody outside. */
function toldOf({ d, chosen, wrote = '' }: Going, agents: readonly string[]): string {
  const its = wrote.slice(-WROTE).trim(), told = d ? [its && `The agent wrote: "${its}"`, !its.includes(d.spoken) && `The agent asked: "${d.spoken}"`, !`${its} ${d.spoken}`.includes(d.question) && `In short: "${d.question}"`,
    `It offered: ${d.options.map((one) => `"${one}"`).join(' or ')}.`, `It is told: "${chosen}"`].filter(Boolean).join('\n') : `The agent is told to do this: "${chosen}"`
  const here = ` ${plain(told)} `, named = agents.filter((name) => here.includes(` ${plain(name)} `))
  return redact(`${named.length ? `${named.join(', ')}: ${named.length > 1 ? 'agents' : 'an agent'} of this person's.\n` : ''}${told}`)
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
/** How likely each is: that they are asked, that its agent cannot see what the yes is to, and that it goes. */
export const graveOdds = async (going: Going, access: LookAccess, signal: AbortSignal, agents: readonly string[] = [], timeoutMs = EFFECT_MS): Promise<number[] | undefined> =>
  await twice((ms, until) => chancesOf({ system: prompt('grave'), text: toldOf(going, agents), access, words: ['ask', 'blind', 'go'], timeoutMs: ms, signal: until }), access, signal, timeoutMs)
export const lastsBy = (access: LookAccess, agents: () => string[] = () => []): Lasts => async (going, signal) => {
  const [, blind, go] = await graveOdds(going, access, signal, agents()) ?? []
  return go === undefined ? undefined : go >= GOES ? false : blind! > 0.5 ? 'blind' : true
}
