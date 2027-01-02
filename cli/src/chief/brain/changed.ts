/**
 * What becomes of an order of theirs by what they tell the same agent behind it: taken back, changed, or neither. Lists of how one says so (trueWords.ts) were too wide and then too narrow three
 * times over: "Tomorrow morning is better." changed nothing, and "The blue paint is better." changed the whistles before it (2027-01-02).
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { chancesOf, type LookAccess } from './reason.js'

/** [orders]: what that agent was told before, in turn, the newest last. */
export interface MaybeChanged { orders: readonly string[]; said: string }
export type Becomes = 'back' | 'changed' | 'stands'
export const BECOMES = ['back', 'changed', 'stands'] as const

const CHANGED_MS = 8_000
/** How likely each is, for the order at [at]. */
export const becomesChances = async ({ orders, said }: MaybeChanged, at: number, access: LookAccess, signal: AbortSignal, timeoutMs = CHANGED_MS): Promise<number[]> => await chancesOf({
  system: prompt('changed'), text: redact(`The orders before:\n${orders.map((one, i) => `${i + 1}. ${one}`).join('\n')}\n\nNow they told it: "${said}"\n\nWhat does that make of order ${at + 1}, "${orders[at]}"? ${at === orders.length - 1 ? 'It is the newest.' : `It is an older one: "it", "that" and words that name nothing are of order ${orders.length}, and not of this. Words that name its thing are of this.`}`), access, words: BECOMES, timeoutMs, signal,
})

/** Less likely than this it may be another. */
export const SURE = 0.6
/** What [said] makes of each of [orders]. Undefined: nobody could say that of this one, and the lists tell it as before. */
export const becomesOf = async (asked: MaybeChanged, access: LookAccess, signal: AbortSignal): Promise<Array<Becomes | undefined>> => await Promise.all(asked.orders.map(async (_, at) => {
  const chances = await becomesChances(asked, at, access, signal).catch((): number[] => []), most = Math.max(...chances)
  return most < SURE ? undefined : BECOMES[chances.indexOf(most)]
}))
