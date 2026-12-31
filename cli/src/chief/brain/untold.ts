/** Whether an answer leaves open just what they asked: a time, a number or a place of an agent's matter. Then that agent is asked (talk/says.ts `whoKnows`). */
import { plain } from './heard.js'
import { saysTheyKeptIt } from './ownMind.js'
import { asDigits, namesDay } from './sound.js'
import { endsUntold } from './speech.js'

const UNSAID = /(?:^| )(?:(?:not|never|hasn t|haven t|doesn t|don t|didn t|isn t|nobody|nothing|no one) (?:\S+ ){0,3}?(?:said|say|says|tell|tells|told|mention|mentions|mentioned|give|gives|gave|given|know|knows|known|clear|sure)|unclear|(?:chưa|không|chẳng) (?:thấy |có |hề )?(?:ai |đâu )?(?:nói|báo|cho biết|ghi|kể|nhắc|rõ|biết))(?= |$)/u
const LEFT_OUT = /[,;–—]\s*(?:but |nhưng |mà )?(?:not|chưa|without) (?:yet |yet, )?(?:how|which|when|what|the (?:number|day|date|count)|a (?:number|day|date|count)|(?:số|có )?bao nhiêu|số|hôm nào|khi nào|ngày nào|mấy)(?=\s|[.,!]|$)/iu
/** A number or a day stands in it, so it may tell what they ask. */
const tellsOne = (text: string): boolean => /\d/.test(text) || namesDay(text) || plain(text).split(' ').some((word) => word !== asDigits(word))
/** What answers who asks for a time, a number or a place leaves open just that, in whatever words: "Docs only said that it is at it, not how many pages.", "I don't know when." */
export const leavesUntold = (text: string, names: string[]): boolean => {
  // "You are leaning toward squares now, though you have not told Shop yet." answers them, and was taken for a gap (2026-12-31).
  const left = text.split(/(?<=[,;])\s+/u).filter((part) => !saysTheyKeptIt(part, names)).join(' ')
  return endsUntold(left, names) || (!tellsOne(left) && (LEFT_OUT.test(left) || UNSAID.test(plain(left))))
}
