/** What was read back or offered, and is before them no more (`lapsed`, talk/talking.ts): which words leave it so, and which are a yes to it.
 *  Both are short lists of what is clear. All else ends it: an order that they have to say again costs a sentence, and one that comes back unasked costs trust. */
import { content, isQuestion, isYesAnew, plain, shares } from './heard.js'
import { sentences } from './speech.js'

const ASKS = /^(?:(?:and|so|but|okay|ok|well|hey|oh|chief|vậy|thế|còn) )*(?:how|what|when|where|who|which|is|are|was|were|has|have|had|did|does)(?= )/u
const ASKS_VI = /(?: |^)(?:sao rồi|làm gì|tới đâu|đến đâu|xong chưa|mấy|bao nhiêu|khi nào|ở đâu|thế nào)(?: (?:rồi|vậy|thế|nhỉ))*$/u
/** It speaks of what they or Chief should do, or against it: "Do you think I should?", "Can I take that back?", "Đừng xoá được không?" */
const OF_DOING = /(?: |^)(?:i|we|you|me|us|my|your|let|should|shall|not|t|never|no|instead|rather|better|stop|cancel|keep|leave|drop|undo|back|wait|hold|need|đừng|thôi|khỏi|nên|giữ|huỷ|hủy|bỏ|dừng|khoan|chờ|đợi|anh|chị|em|mình|tôi)(?= |$)/u
/** They ask how something stands, and nothing beside it: that leaves what waits for their yes. */
export const leavesIt = (words: string): boolean => sentences(words).every((one) => { const its = plain(one); return isQuestion(one) && (ASKS.test(its) || ASKS_VI.test(its)) && !OF_DOING.test(its) })

const NOTES = /^(?:ok|okay|yeah|sure|right|al ?right|ừ+m*|ừa|vâng|dạ|được rồi)$/u
/** "Okay." behind an answer: they have heard it. That is no yes, and ends nothing. */
export const onlyNotes = (words: string): boolean => NOTES.test(plain(words))

const SAYS_YES = /^(?:yes|yep|yup|yeah|okay|ok|sure|có|ừ)(?= )/u, CLEAR = /^(?:yes|yep|yup|có)(?: yes)*(?: please)?$/u
const POINTS = new Set(['it', 'them', 'that', 'those', 'please', 'go', 'ahead', 'and', 'do', 'now', 'the', 'đi', 'nhé', 'luôn', 'nó', 'chúng'])
/** "I would go with blue.", behind what they asked: a yes is to that. */
const SUGGESTS = /(?: |^)(?:i d|i would|could|should|maybe|better|suggest|recommend|let s|let me know|if you|wants to know|asks|nên|có thể|muốn biết)(?= |$)/u
/** What was read back or offered, in its own words: "should I ask Shop to" is Chief's. */
const wordsOf = ({ text, offer, crowd }: Waits): string => offer?.words ?? crowd?.message ?? text
export interface Waits { text: string; offer?: { words: string }; crowd?: { message: string }; isBehind?: true }
/** Whether [words] are a yes to what is before them no more, and to the whole of it: "Yes, just one." is another order. Behind an [answer] to something else only a bare yes is, as "do it" is to that. */
export const isYesTo = (waits: Waits, words: string, answer = ''): boolean => {
  const said = plain(words)
  if (waits.isBehind) return CLEAR.test(said) && !SUGGESTS.test(plain(answer))
  const its = new Set(plain(wordsOf(waits)).split(' ')), rest = SAYS_YES.test(said) ? said.split(' ').slice(1) : []
  return isYesAnew(words) || (!isQuestion(words) && rest.some((one) => its.has(one) && !POINTS.has(one)) && rest.every((one) => its.has(one) || POINTS.has(one)))
}

/** How a thing of theirs stands: "Isn't that already paid?", and not "Is it raining?". */
const STANDS = /(?: |^)(?:already|yet|done|still|again|back|backed|safe|needed|undone|rồi|chưa|xong|còn|lại|nữa)(?= |$)/u
const OF_IT = /(?: |^)(?:it|its|that|this|they|them|their|those|these|one|ones|đó|này|nó|chúng|mấy cái)(?= |$)/u, ITS_COUNT = /^(?:(?:and|so|but|wait|mà|thế|vậy) )*(?:how (?:many|much|long|old|big)(?: (?:is|are|was|were|does|do|did|will|of)(?= )|$)|(?:is|are|was|were) there (?:a |any |still a )?(?:cop(?:y|ies)|back ?ups?)(?= |$)|do we have |có |bao nhiêu)/u
/** "Did we not pay that last week?" */
const DONE = /^(?:(?:and|so|but|wait|oh) )*(?:did|didn t|have|haven t|had|hadn t|has|hasn t) (?:we|somebody|someone|anybody|anyone|nobody) (?:.+ )?(?:it|that|this|them|those|these)(?: (?:already|yet|before|yesterday|again|last \p{L}+|(?:in|on) \p{L}+))*$/u
const NOT_OF_IT = /(?: |^)(?:i|you|your|me|my|chief|anh|chị|em|bạn|what time|what day|weather|mấy giờ|thời tiết)(?= |$)/u
/** The time, the weather, Chief or they themselves: no agent is asked that behind a yes. */
export const isOfNone = (question: string): boolean => NOT_OF_IT.test(plain(question))
/** Whether what they ask behind their yes is of [what] was asked or read back: where Chief has nothing to say to it, only then its agent is the one to know. */
export const isOfIt = (question: string, what: string): boolean => {
  const said = plain(question)
  return !isOfNone(question) && ((OF_IT.test(said) && STANDS.test(said)) || DONE.test(said) || ITS_COUNT.test(said) || shares(said, what))
}
/** "It is not out yet.", of "Is it not already out?": their own doubt said back to them, which tells nothing that anybody wrote. */
export const isTheirDoubt = (question: string, answer: string): boolean => {
  const its = new Set(content(question))
  return NEGATED.test(plain(question)) && NEGATED.test(plain(answer)) && content(answer).every((word) => its.has(word) || STANDS.test(word))
}
const NEGATED = /(?: |^)(?:not|\p{L}+n t|never|chưa|không)(?= |$)/u
/** "Nothing here says that it was paid last week.": Chief looked, and nobody told it. */
export const foundNothing = (answer: string): boolean => /(?:^| )(?:nothing|nobody|no one|no agent|không ai|chưa ai|không thấy) (?:\S+ ){0,4}?(?:says?|said|saying|mentions?|mentioned|tells?|told|shows?|nói|ghi|nhắc)(?= |$)/u.test(plain(answer))
/** "Didn't we pay that last week?": it asks what was done, and has nobody do it. */
export const asksOfPast = (question: string): boolean => /^(?:(?:and|so|but|wait|oh) )*(?:(?:did|has|had|was|were)(?:n t)?|haven t|have (?:we|you|they|i|somebody|someone|anybody|anyone))(?= )/u.test(plain(question))
