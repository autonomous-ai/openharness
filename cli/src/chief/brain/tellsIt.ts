/**
 * Whether what Chief knows is the very thing that they wanted an agent asked for. "Ask Docs when the show starts." right behind its news got "Docs says the show starts at seven thirty. Nothing went to Docs
 * yet. Should I tell Docs …?" (2027-01-02). "Shop is on page two." says nothing of how many pages there are, and to code both speak of pages. Only where it is sure is nobody asked.
 */
import { redact } from '../listen/redact.js'
import { prompt } from './prompts.js'
import { chancesOf, type LookAccess } from './reason.js'

/** What they want asked, in their words, and what Chief would say. */
export interface MaybeTells { heard: string; said: string }
/** They wait for it: what nobody could judge by then is asked for. */
const TELLS_MS = 1_000
/** The chance it has to give "yes": of 50 readings of what is no answer, or not all that they want, the highest was 0.09, and of 30 that are all of it the lowest 0.95 (2027-01-02). */
export const SURE = 0.8

export const tellsChance = ({ heard, said }: MaybeTells, access: LookAccess, signal: AbortSignal, timeoutMs = TELLS_MS): Promise<number> =>
  chancesOf({ system: prompt('tells-it'), text: redact(`They want this asked: "${heard}"\nThe assistant would say: "${said}"`), access, words: ['yes', 'no'], timeoutMs, signal }).then(([yes]) => yes ?? 0)

/** True only where it is sure. */
export const tellsIt = (asked: MaybeTells, access: LookAccess, signal: AbortSignal): Promise<boolean> => tellsChance(asked, access, signal).then((chance) => chance >= SURE, () => false)
