// What the dial's Voice and Clarify say to the agent that rang: the person's words, or Clarify's fixed text, with the
// notice quoted. The dial sends which card and which button; every word but the person's own is written here. Pure, and
// it imports lib/dialNotice.ts alone, so the dial skill eval loads these texts as the devices send them.
import { NOTICE_FULL_MAX_CHARS, noticeLine } from '../lib/dialNotice.js'

/** A card as a reply names it: [full] is its whole text when that differs from its line; [at] is the wall clock it was
 *  rung at, in ms. */
export interface ReplyCard { id: string; line: string; full?: string; at: number }

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/** How long ago the card was rung. A clock set back since makes no negative age: `just now`. */
export function replyAge(at: number, now: number): string {
  const ms = now - at
  if (ms < MINUTE_MS) return 'just now'
  return ms < HOUR_MS ? `${Math.floor(ms / MINUTE_MS)} min ago` : `${Math.floor(ms / HOUR_MS)} h ago`
}

/** [text] as one closed quote on one line. The text is an agent's, data from outside: cleaned again, as a card kept by
 *  an older build may not be, cut at the whole text's limit, and escaped, so nothing in it ends the quote. */
export const replyQuote = (text: string): string => `> ${JSON.stringify(noticeLine(text, NOTICE_FULL_MAX_CHARS))}`

// The quote is last, so no text of the agent's follows it, and never first, where a `/`, `!`, `#` or `@` of the agent's
// would start the prompt as a command. It is the whole text the person read on the dial, not the line cut short.
const quoted = (said: string, whose: string, card: ReplyCard, now: number): string =>
  `${said}\n\n${whose} dial notice ${card.id}, asked ${replyAge(card.at, now)}:\n${replyQuote(card.full ?? card.line)}`

/** Voice: the person's [words] as they are, then the notice they answer. */
export const replyText = (words: string, card: ReplyCard, now: number): string =>
  quoted(words, 'My reply to your', card, now)

// "The text" of docs/plans/2026-11-30-notice-reply-design.md. Diego, 2026-12-01: the agent asks the question again in its
// own app, and rings nobody. The trial measures these words, so a change to one is measured again.
const CLARIFY = 'Your dial notice below did not give me enough to decide. Ask me that question again here, in full: what is '
  + 'going on, why you need me, each option and what it leads to, and what you suggest and why. You may read to get this '
  + 'right. This is not an answer: for this ask, do not choose, start, continue or change anything. Do not ring my dial '
  + 'this turn: I will answer here. That card is closed; leave your other cards open. Then end your turn.'

/** Clarify: asks the agent to ask its question again, and to act on nothing. */
export const clarifyText = (card: ReplyCard, now: number): string => quoted(CLARIFY, 'Your', card, now)
