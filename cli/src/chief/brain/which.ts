/**
 * Whether they left it open which agent they mean. "Tell them to stop.", with nobody spoken of before, went to one or two at random, 4 times in 10 (2026-12-31). Whether a message is what
 * they want (fits.ts) says nothing of whom it is for, and with one word more for this it held 14 right orders back. So the model that holds the talk is asked this by itself, in the same moment.
 *
 * Of made-up orders (testing/whichScore.ts) it held 17 of 20 that name nobody, 19 of 20 behind talk of something else, and let 359 of 362 others through: in 0.31 s, 0.63 at nine in ten.
 */
import { redact } from '../listen/redact.js'
import { talkLines, type Written } from './fits.js'
import { prompt } from './prompts.js'
import { chancesOf, twice, type LookAccess } from './reason.js'

/** The agent that Chief has picked, what they wrote to it last and what it said last; and the names of others that they had to do with. */
export interface Picked extends Pick<Written, 'past' | 'said' | 'to'> { wrote?: string; told?: string; others: readonly string[] }

/** As long as the other question about the message has. */
const WHICH_MS = 2_000
/** So sure that they left it open. */
export const OPEN = 0.8
/** So many other agents by name, and so many letters of what was said last. */
export const OTHERS = 14
const LETTERS = 200
const short = (words: string): string => { const one = words.replace(/\s+/gu, ' ').trim(); return one.length > LETTERS ? `${one.slice(0, LETTERS)}…` : one }

/** How likely it is that they left it open. Rejects where nobody could say. */
export async function openOdds({ past, said, to, wrote, told, others }: Picked, access: LookAccess, signal: AbortSignal, timeoutMs = WHICH_MS): Promise<number> {
  const picked = `Picked: ${to}${wrote ? `. They wrote to it last: "${short(wrote)}"` : ''}${told ? `. It said last: "${short(told)}"` : ''}`
  const [, open] = await chancesOf({ system: prompt('which'), text: redact([...talkLines(past), `They say now: "${said}"`, picked, `Others: ${others.slice(0, OTHERS).join(', ')}`].join('\n')), access, words: ['shown', 'open'], timeoutMs, signal })
  return open!
}
/** With no word in time it is not held back. */
export const isOpenWhich = async (picked: Picked, access: LookAccess, signal: AbortSignal): Promise<boolean> => (await twice((timeoutMs, until) => openOdds(picked, access, until, timeoutMs), access, signal, WHICH_MS) ?? 0) >= OPEN
