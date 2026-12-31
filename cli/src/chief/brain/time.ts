/**
 * They want time for it: "let me think about it", "let me ask the team, I'll get back to you", "keep it for me". That is an answer to
 * Chief, and none for the agent: it is put off, and comes again. Chief had pressed twice, and once it went as their answer
 * (2026-12-29).
 */
import type { Decision } from '../types.js'
import { isOrder, isQuestion, isYes, plain, understood, type Tongue } from './heard.js'
import { whenSaid } from './when.js'
import { led } from './words.js'

const LED = led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'no', 'stops', 'thinks', 'doubts'])
const I = '(?:let me|lemme|i ll|i will|i need to|i have to|i ve got to|i got to|i gotta|gotta|i want to|i should|i d like to|we ll|we need to|we have to|let us)', WHO = '(?:anh|em|chị|tôi|mình|tụi anh|bọn anh)', MORE = '(?: .+)?'
const TIME = [
  `${I} (?:really |just |first )?(?:think|sleep|reflect|mull)(?: (?:about|on|over|it over)(?: .+)?| (?:first|a bit|a little|a while|for .+))?`, `i (?:am|m) (?:still )?thinking(?: about .+)?`,
  `${I} (?:first |quickly |just )?(?:ask(?! you)|check(?: with)?|talk (?:to|with|about)|speak (?:to|with)|discuss|consult|run (?:it|this|that) (?:by|past)|look (?:into|at)|double check)${MORE}`,
  `(?:i ll|i will|let me|i can|we ll) (?:get|come|be) back (?:to|on|with) (?:you|it|this|that)${MORE}`, `(?:i ll|i will|we ll) (?:let you know|tell you (?:later|tomorrow|tonight|when|once|after))${MORE}`,
  `(?:hold|hang) on to (?:it|this|that)${MORE}`, `(?:keep|save|hold|park) (?:it|this|that|the (?:question|decision)) (?:(?:for me|for later|for now|for tomorrow|open)${MORE}|(?:until|till) (?:i|you|we|tomorrow|later|tonight)(?: .+)?)`,
  `(?:bring|send|give|put) (?:it|this|that) back(?: to me)?${MORE}`, `(?:come|get) back to (?:me|it|this|that)${MORE}`, `(?:give me|i need|i want|i d like) (?:some |a little |a bit (?:of |more )?|more |a day |a while )?(?:more )?(?:time|longer|a (?:day|while)(?: .+)?)${MORE}`,
  // "Để anh hỏi vợ" does. "Cho anh hỏi" is "may I ask", and "cho anh xem trang mới" "show me": "đã" behind it makes them "first".
  `để (?:${WHO} )?(?:nghĩ|suy nghĩ|cân nhắc|hỏi|bàn|xem|coi|tính)(?: .+)?`, `cho (?:${WHO} )?(?:nghĩ|suy nghĩ|cân nhắc|bàn|tính)(?: .+)?`, `cho ${WHO} (?:hỏi|xem|coi) (?:.+ )?(?:đã|trước)`, `cho ${WHO} (?:xem|coi)(?: (?:lại|thử|chút|tí|xíu))*`, `(?:chờ|đợi) ${WHO} (?:xem|coi|hỏi|nghĩ|bàn|tính)${MORE}`, `(?:lát|chút|tí|lát nữa|chút nữa|tí nữa|mai) (?:nữa )?(?:${WHO} )?(?:trả lời|báo|nói)${MORE}`, `giữ (?:(?:nó|đó|lại|cái này|cái đó) )?(?:giùm|giúp|hộ|cho (?:anh|em|chị|tôi|mình))${MORE}`,
].map((pattern) => new RegExp(`^${LED}(?:${pattern})$`, 'u'))
/** And where Chief had just offered to keep it for them. */
const KEEP = new RegExp(`^${LED}(?:(?:hold|keep|save|leave|park) (?:it|that|this|the decision)|do that|that (?:sounds|works|is|s) (?:right|good|fine|great)|giữ (?:nó|đi|vậy)|vậy đi)(?: (?:then|please|for now|yes|yeah|okay|nhé|đi))*$`, 'u')
const OFFERS = /(?:^| )(?:i can|i could|i ll|i will|shall i|should i|want me to|do you want me to|để em|em) (?:\S+ ){0,2}?(?:hold|keep|save|park|leave|wait|come back|bring|ask|giữ|chờ|hỏi lại)(?= )(?=.* (?:until|till|later|for you|for now|when you|again|open|đến khi|lúc nào|sau|lại)(?: |$))/u
/** What Chief said offers to keep the question for them. */
export const offersToKeep = (said: string): boolean => OFFERS.test(plain(said))

const HEAD = new RegExp(`^${LED}`, 'u')
/** [isOffered]: Chief had just offered to keep it. Not where another part of what they say chooses. */
export function wantsTime(words: string, d: Pick<Decision, 'options' | 'spoken' | 'yes' | 'no'>, isOffered = false): boolean {
  const all = words.split(/(?<=[.;!?…])\s+|\s*[,–—]\s+/u).map((one) => one.trim()).filter((one) => plain(one) !== '' && !isQuestion(one))
  const wants = (one: string): boolean => TIME.some((pattern) => pattern.test(plain(one))) || (isOffered && (KEEP.test(plain(one)) || isYes(one)))
  if (!all.some(wants)) return false
  // "Keep it open", where that is one of the options, is that one. "Keep it for me" is more than "Keep it".
  const options = d.options.map((option) => new Set(plain(option).split(' ')))
  if (!isOffered && all.some((one) => wants(one) && options.some((option) => plain(one).replace(HEAD, '').split(' ').every((word) => option.has(word))))) return false
  // "Yeah. Tell it to check the camera." is no yes to keeping it, but what they want, and "Tell Photos to keep them private. I'll check them myself." is an order: the agent had
  // heard nothing of it, and its question was put off (2026-12-30).
  return all.every((one) => { const choice = understood(d, one); return wants(one) || ((typeof choice !== 'object' || !choice.sure) && !isOrder(plain(one).replace(HEAD, ''))) })
}

const HOUR = 60 * 60_000, MINUTE = 60_000
/** When it comes again: at their time, else in [aWhile]; before its own time where that is sooner. */
export function againAt(d: Pick<Decision, 'due'>, theirs: number | undefined, now: number, aWhile = HOUR): { until: number; due?: number } {
  const isTheirs = theirs !== undefined && theirs > now, until = isTheirs ? theirs : now + aWhile, due = d.due === undefined ? NaN : Date.parse(d.due)
  if (!(due > now && due <= until + (isTheirs ? 1 : 10) * MINUTE)) return { until }
  return { until: Math.max(now + 2 * MINUTE, due - Math.min(15 * MINUTE, (due - now) / 3)), due }
}
/** Its own time, in one sentence, where that is sooner than they want it. */
export const dueSaid = (due: number, now: number, tongue: Tongue): string => tongue === 'vi' ? `[calm] Việc này phải xong ${whenSaid(due, now, tongue)}, nên trước đó sẽ hỏi lại nhé.` : `[calm] It has to be settled ${whenSaid(due, now, tongue)}, so I'll ask you before that.`
