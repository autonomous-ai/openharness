/**
 * Whether an order for an agent is in what they said. The model that holds the talk calls a tool for an order, or does not, and where it calls none nobody would know: "Got it, tests first
 * for every agent." was heard of an order that went to nobody (2026-12-31). A list of the ways to give an order finds one in four: "Otter, no more emojis" and "everyone back to work"
 * are on none.
 *
 * It is asked for one word, at the same time as the talk's own model. Of 120 made-up sentences that its question was not written on it knew 114, and took 3 of 60 that
 * were none for an order, all three of people in the room. 0.3 s in the middle.
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { oddsOf, type LookAccess } from './reason.js'

/** The names of their agents, and what they said. */
export interface MaybeOrder {
  agents: readonly string[]
  heard: string
  /** Somebody else in it has got an order, and this one agent nothing: whether one is in it for that one as well. Of 56 made-up sentences it knew 53, and asked for none that had none. */
  isBeside?: true
}

const ORDERS_MS = 2_500
/** So many names are enough to tell an agent from a person: those they say first. */
const NAMES = 40
/** From here on it is one. It misses more than it takes wrongly, so a little under even. */
const FROM = -1

/** Undefined: nobody could say. */
export async function isOrdered({ agents, heard, isBeside }: MaybeOrder, access: LookAccess, signal: AbortSignal): Promise<boolean | undefined> {
  const low = heard.toLowerCase(), isIn = (name: string): boolean => low.includes(name.toLowerCase())
  const names = agents.length <= NAMES ? agents : [...agents.filter(isIn), ...agents.filter((name) => !isIn(name))].slice(0, NAMES)
  const odds = await oddsOf({
    system: prompt(isBeside ? 'order-for' : 'orders'), text: redact(isBeside ? `${names[0]}: "${heard}"` : `The agents: ${names.join(', ')}\nHeard now: "${heard}"`), access, of: 'yes', against: 'no', timeoutMs: ORDERS_MS, signal,
  }).catch(() => undefined)
  return odds === undefined ? undefined : odds >= FROM
}

/** An answer goes no later than this for it: what nobody could say in time is not known. */
export const ORDER_WAIT_MS = 300
/** [says], or undefined once that is over. */
export const inTime = (says: Promise<boolean | undefined> = Promise.resolve(undefined)): Promise<boolean | undefined> => new Promise((done) => {
  const timer = setTimeout(() => { done(undefined) }, ORDER_WAIT_MS)
  void says.catch(() => undefined).then((is) => { clearTimeout(timer); done(is) })
})
