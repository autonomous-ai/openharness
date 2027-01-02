/**
 * What somebody else said, or a radio, stands in front of what they say, in one recording. The judge has all of it for the room, and an order of 50 letters behind 11 of
 * another voice had silence (2027-01-02). Which part at its end is theirs, by the words alone: an order that calls one of their agents by its name, or a whole question.
 * Whoever it is from, it is only asked back, or answered (talk.ts `behindFront`).
 */
import type { ChiefAgent } from '../types.js'
import { turnsRound } from './behindIt.js'
import { isQuestion, plain } from './heard.js'
import { literal } from './literal.js'
import { mentioned, NAMED } from './names.js'
import { whomTold } from './other.js'
import { callsSomebody, namesSomebody } from './room.js'
import { limitsIt } from './second.js'
import { sentences } from './speech.js'
import { led } from './words.js'

const LEAD = '(?:(?:please|can you|could you|will you|just|em|làm ơn) )*'
/** Where an order, or a question, may begin in the middle of a sentence: a recognizer writes no full stop between two voices. */
const ORDER_AT = new RegExp(`(?<=\\s)${LEAD}(?:tell|ask|have|bảo|nhắn|nhờ|hỏi)(?=\\s)`, 'giu'), QUESTION_AT = /(?<=\s)(?:what|which|who|where|when|why|how)(?=\s|['’]s\s)/giu
/** Behind these it is a part of what stands before it: "I think we should tell Kite …", "I wonder what Kite needs.", "don't tell Kite …". */
const LEANS = /(?:^| )(?:maybe|perhaps|somebody|someone|anybody|anyone|everybody|everyone|always|usually|often|sometimes|better|go|d|guys|to|and|or|but|then|not|never|n t|don t|didn t|won t|can t|couldn t|wouldn t|shouldn t|ll|will|would|should|could|can|must|may|might|do|does|did|i|you|we|they|he|she|it|who|that|if|when|before|after|let s|me|us|have|had|has|be|of|on|about|for|from|in|at|with|by|know|knows|see|wonder|ask|asks|asked|tell|tells|told|say|says|said|sure|remember|guess|matter|và|rồi|thì|đừng|không|chưa|sẽ|phải|nên|cần|muốn|để|khi|nếu|anh|chị|tôi|mình|em)$/u
/** And this alone may stand in front of an order to Chief: "Maybe ask Kite …", "You guys always ask Kite …" and "We have Kite print it every week." are said to somebody in the room. */
const CALLS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'yes', 'stops'], 'also|will you|would you|i (?:want|need|d like) you to|làm ơn')}$`, 'u')
/** "Did you tell Kite …?", "Why don't we ask Kite …?": what one of them asks another. */
const ASKS_THEM = /^(?:(?:so|and|but|hey|oh) )?(?:why|how about|what if|(?:did|do|have|has|had|should|shall|will|are|were|was) (?:you|we|i|he|she|they|some(?:body|one)|any(?:body|one)))(?= ).*? (?:tell|told|telling|ask|asked|asking|have)(?= )/u
/** And behind these in the same sentence: "if it rains tell Kite to cancel the walk" had gone without what it hangs on. */
const CONDITION = /(?<=\s)(?:if|when|once|unless|until|(?:before|after)(?= (?:i|we|you|he|she|it|they) )|as soon as|nếu|khi|trước khi|sau khi)(?=(?:\s+\S+){1,8}$)/iu
const HANGS = /^(?:(?:and|but|so) )?(?:if|when|once|unless|until|before|after|as soon as|while|because|since|not|only|nếu|khi|trước khi|sau khi|chừng nào|vì)(?= |$)/u

const named = (words: string, agents: ChiefAgent[]): string[] => mentioned(agents, words).filter(({ score }) => score >= NAMED).map(({ heard }) => plain(heard))
/** "Kite, call the program Night Music.", "Tell Kite to …", "If it rains, tell Kite to …": it is called by its name, and the first that is to be told is that one. */
function isToAgent(words: string, agents: ChiefAgent[]): boolean {
  const said = plain(words), names = named(words, agents)
  if (/^[^,:]+[,:]\s+\S+\s+\S/u.test(words) && names.includes(plain(words.split(/[,:]/)[0]!))) return !isQuestion(words)
  const at = said.search(/(?<=^| )(?:tell|ask|have|bảo|nhắn|nhờ|hỏi) /u), told = said.slice(Math.max(at, 0))
  return at >= 0 && (CALLS.test(said.slice(0, at)) || HANGS.test(said)) && names.some((name) => new RegExp(`^\\S+ (?:the )?${literal(name)}(?= |$)`, 'u').test(told)) && whomTold(HANGS.test(said) ? told : words, agents).length > 0
}
/** Where in the sentence [one] the last of two voices may begin. */
const startsIn = (one: string, at: RegExp): number[] => [...one.matchAll(at)].map(({ index }) => index).filter((index) => {
  const before = one.slice(0, index).trimEnd()
  return !/[,:]$/u.test(before) && !LEANS.test(plain(before)) && !HANGS.test(plain(before))
})

/** The last part of [heard] that may be theirs: undefined where nothing stands in front of it, it ends in something else, or it calls somebody who is no agent. [isAsked]: it is a question, and no order. */
export function lastPart(heard: string, agents: ChiefAgent[]): { own: string; isAsked: boolean } | undefined {
  const all = sentences(heard), toNobody = (one: string): boolean => !callsSomebody(one, agents) && namesSomebody(one, agents) === undefined
  // What turns an order round or limits it belongs to it.
  const end = all.findLastIndex((one) => !limitsIt(one) && !turnsRound(one)), one = all[end]
  if (one === undefined || !toNobody(one)) return undefined
  const behind = all.slice(end + 1), part = (from: number, isAsked: boolean): ReturnType<typeof lastPart> => (end === 0 && from === 0 ? undefined : { own: [one.slice(from), ...behind].join(' '), isAsked })
  // As it is heard in full it may hang on what stands first: that is looked at before any cut.
  const cut = startsIn(one, ORDER_AT).find((from) => isToAgent(one.slice(from), agents))
  // "the soup is ready if it rains tell Kite …": what it hangs on goes with it.
  if (cut !== undefined) return part(CONDITION.exec(one.slice(0, cut).trimEnd())?.index ?? cut, false)
  if (isToAgent(one, agents)) return part(0, false)
  if (behind.length || !isQuestion(one) || ASKS_THEM.test(plain(one))) return undefined
  const asks = startsIn(one, QUESTION_AT).find((from) => isQuestion(one.slice(from)))
  return part(asks ?? 0, true)
}
