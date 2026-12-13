// The words Harness adds at an agent's Stop to remind it of its open dial cards. Shared by the Stop hook, which prints
// them, the devices process, which picks the cards, and the dial skill eval's fake, so the agent reads the same line
// in the product and in the eval.
import { NOTICE_CARD_ID, noticeLine } from './dialNotice.js'

export const REMIND_CARDS_MAX = 10
export const REMIND_HEAD_MAX = 80
export const REMIND_OPEN = 'Dial: you have open cards: '
export const REMIND_JOIN = '; '
export const REMIND_CLOSE = '. Close each whose need is gone (`harness device notify --done <id>`), and ring any new need.'

export interface ReminderCard { id: string; head: string }

// With the u flag, \p{Cs} matches only a surrogate outside a pair. JSON escapes such a letter as \udXXX, 6 bytes, so
// ten heads of them would overflow the Stop hook's answer (ASK_ANSWER_MAX) and the stop would lose its ask line;
// U+FFFD is 3. (String.prototype.toWellFormed is ES2024, past this package's ES2023 lib.)
const LONE_SURROGATE = /\p{Cs}/gu

/** A card's head in the reminder: its line as one line, at most [REMIND_HEAD_MAX] code points, each lone surrogate
 *  U+FFFD. */
export const reminderHead = (line: string): string => noticeLine(line.replace(LONE_SURROGATE, '�'), REMIND_HEAD_MAX)

export const reminderLine = (cards: readonly ReminderCard[]): string =>
  REMIND_OPEN + cards.map(c => `${c.id} ${c.head}`).join(REMIND_JOIN) + REMIND_CLOSE

const isReminderCard = (value: unknown): value is ReminderCard => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  if (Object.keys(value).length !== 2) return false
  const { id, head } = value as Record<string, unknown>
  return typeof id === 'string' && NOTICE_CARD_ID.test(id)
    && typeof head === 'string' && head.length > 0 && head === reminderHead(head)
}

/** The cards in the devices' answer to the hook: data from another process, so only 1 to [REMIND_CARDS_MAX]
 *  cards of exactly an id and a head already cut as [reminderHead] cuts it are taken, else null. */
export function reminderCards(value: unknown): ReminderCard[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > REMIND_CARDS_MAX) return null
  return value.every(isReminderCard) ? value.map(({ id, head }) => ({ id, head })) : null
}
