/**
 * Whether an agent would find its own words in what Chief is about to say that it said. "Walnut says the bill is still open, so it is not paid yet.": it had only written that it can pay it
 * now (2027-01-01). The check of claims (claims.ts) looks for what went to an agent, and the one of notes (borne.ts) let "it says it is not paid yet" pass, as that seems to follow.
 *
 * One small question for each sentence that has an agent say something, and one word back, beside the check of claims and so with no wait of its own. Of 66 made-up ones it kept 31 of 31
 * that were so and found 34 of 35 that were not, in 0.33 s, 0.57 at nine in ten.
 */
import { redact } from '../listen/redact.js'
import { plain } from './heard.js'
import { prompt } from './prompts.js'
import { oddsOf, type LookAccess } from './reason.js'

/** What they asked, the sentence, whom it has say something, and what those agents wrote of late, each line with who wrote it where they are several. */
export interface Quoted { asked: string; sentence: string; who: readonly string[]; wrote: readonly string[] }

/** They wait for it: what nobody could judge by then is said, as before. */
const QUOTES_MS = 2_000

const SAYS = '(?:(?:also|only|now|just|still|has|had|already|really|and|both|all) )*(?:say|says|said|write|writes|wrote|written|tells?|told|reports?|reported|confirms?|confirmed|mentions?|mentioned)(?= |$)'
/** All whom [sentence] has say or have written something, of these [names]: "Walnut says ...", "Walnut only wrote ...", "Otter says ..., and Lamp says ...". */
export const quotedIn = (sentence: string, names: readonly string[]): string[] => [...new Set(names)].filter((name) => plain(name) !== '' && new RegExp(`(?:^| )${plain(name)} ${SAYS}`, 'u').test(plain(sentence)))

/** False where they did not write so. True as well where nobody could say. */
export async function isQuoted({ asked, sentence, who, wrote }: Quoted, access: LookAccess, signal: AbortSignal): Promise<boolean> {
  if (!wrote.length) return true
  const text = `What ${who.join(' and ')} wrote, and what else was noted of it:\n${wrote.map((one) => `- ${one}`).join('\n')}\n\nThey asked: "${asked}"\nThe sentence: "${sentence}"`
  return await oddsOf({ system: prompt('quotes'), text: redact(text), access, of: 'yes', against: 'no', timeoutMs: QUOTES_MS, signal }).then((odds) => odds >= 0, () => true)
}
