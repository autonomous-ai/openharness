// What the dial's Voice and Clarify say to the agent that rang: the person's words, or Clarify's fixed text, with the
// notice quoted. The dial sends which card and which button; every word but the person's own is written here. Pure, and
// it imports lib/dialNotice.ts alone, so the dial skill eval loads these texts as the devices send them.
import { noticeLine } from '../lib/dialNotice.js'

/** A card as a reply names it: [at] is the wall clock it was rung at, in ms. */
export interface ReplyCard { id: string; line: string; at: number }

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/** How long ago the card was rung. A clock set back since makes no negative age: `just now`. */
export function replyAge(at: number, now: number): string {
  const ms = now - at
  if (ms < MINUTE_MS) return 'just now'
  return ms < HOUR_MS ? `${Math.floor(ms / MINUTE_MS)} min ago` : `${Math.floor(ms / HOUR_MS)} h ago`
}

/** [line] as one closed quote on one line. The line is an agent's, data from outside: cleaned again, as a card kept by
 *  an older build may not be, and escaped, so nothing in it ends the quote. */
export const replyQuote = (line: string): string => `> ${JSON.stringify(noticeLine(line))}`

// The quote is last, so no text of the agent's follows it, and never first, where a `/`, `!`, `#` or `@` of the agent's
// would start the prompt as a command.
const quoted = (said: string, whose: string, card: ReplyCard, now: number): string =>
  `${said}\n\n${whose} dial notice ${card.id}, asked ${replyAge(card.at, now)}:\n${replyQuote(card.line)}`

/** Voice: the person's [words] as they are, then the notice they answer. */
export const replyText = (words: string, card: ReplyCard, now: number): string =>
  quoted(words, 'My reply to your', card, now)

// Text A, as Diego edited it (2026-11-30). The trial measures these words, so a change to one is measured again.
const CLARIFY = 'Clarify your dial notice before I answer. This is not an answer: for this ask, do not choose, start, '
  + 'continue or change anything. In 3 short lines, tell me what you need from me, my options, and what you suggest. '
  + 'Then ring my dial again with one clearer line and your suggestion, --waiting, even though you rang for this before, '
  + 'and end your turn. The card below is closed; leave your other cards open.'

/** Clarify: asks the agent to say its notice again, and to act on nothing. */
export const clarifyText = (card: ReplyCard, now: number): string => quoted(CLARIFY, 'Your', card, now)
