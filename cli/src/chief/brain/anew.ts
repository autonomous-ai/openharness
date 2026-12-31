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

const NOTES = /^(?:ok|okay|sure|right|al ?right|ừ+m+|được rồi)$/u
/** "Okay." behind an answer: they have heard it. That is no yes, and ends nothing. "Ừ." and "Yeah." may be one: they are asked anew, and nothing goes by it. */
export const onlyNotes = (words: string): boolean => NOTES.test(plain(words))

const SAYS_YES = /^(?:yes|yep|yup|yeah|okay|ok|sure|có|ừ)(?= )/u
const PLAIN_YES = /^(?:yes|yeah|yep|yup|có|ừ+|ừa|vâng|dạ)(?: (?:yes|yeah|yep|vâng|ừ|dạ|ạ|nhé|nha|em|please))*$/u
/** A yes and no word beside it. */
export const isPlainYes = (words: string): boolean => PLAIN_YES.test(plain(words))
type Told = { past: ReadonlyArray<{ t: string; sent?: ReadonlyArray<{ ok: boolean; decision?: string; went?: string }> }>; nodded?: string }
type Open = { id: string; question: string; options: string[] }
/** What the [open] question asks for has just gone to another agent: a yes behind that puts it to no second one (2027-01-01). */
export const isWithAnother = (open: Open, { past }: Told): boolean => past.at(-1)?.sent?.some(({ ok, decision, went }) => ok && decision !== open.id && [open.question, open.options[0] ?? ''].some((one) => { const its = content(one), had = content(went ?? ''); return its.length > 0 && its.every((word) => had.includes(word)) })) === true
/** Behind "Told Shop" one bare yes may be a nod to that. The next is none: it is to the question that is still [open], and that is put again. Four of them
 *  had met silence (2027-01-01). */
export const isYesPastNod = (open: Open, words: string, told: Told): boolean => {
  const last = told.past.at(-1)
  return isPlainYes(words) && last !== undefined && told.nodded === last.t && last.sent?.some(({ ok, decision }) => ok && decision !== open.id) === true && !isWithAnother(open, told)
}
const POINTS = new Set(['it', 'them', 'that', 'those', 'please', 'go', 'ahead', 'and', 'do', 'now', 'the', 'đi', 'nhé', 'luôn', 'nó', 'chúng'])
/** "I would go with blue.", behind what they asked: a yes is to that. */
const SUGGESTS = /(?: |^)(?:i d|i would|could|should|maybe|better|suggest|recommend|let s|let me know|if you|waits for your|your (?:okay|ok|word|go ahead)|wants to know|asks|nên|có thể|muốn biết)(?= |$)/u
/** What was read back or offered, in its own words: "should I ask Shop to" is Chief's. */
const wordsOf = ({ text, offer, crowd }: Waits): string => offer?.words ?? crowd?.message ?? text
export interface Waits { text: string; offer?: { words: string }; crowd?: { message: string }; isBehind?: true }
/** Whether [words] are a yes to what is before them no more, and to the whole of it: "Yes, just one." is another order. Behind an [answer] to something else only a bare yes is, as "do it" is to that. */
export const isYesTo = (waits: Waits, words: string, answer = ''): boolean => {
  const said = plain(words)
  if (waits.isBehind) return isPlainYes(words) && !SUGGESTS.test(plain(answer))
  const its = new Set(plain(wordsOf(waits)).split(' ')), rest = SAYS_YES.test(said) ? said.split(' ').slice(1) : []
  return isYesAnew(words) || (!isQuestion(words) && rest.some((one) => its.has(one) && !POINTS.has(one)) && rest.every((one) => its.has(one) || POINTS.has(one)))
}

/** How a thing of theirs stands: "Isn't that already paid?", and not "Is it raining?". */
const STANDS = /(?: |^)(?:already|yet|done|still|again|back|backed|safe|needed|undone|rồi|chưa|xong|còn|lại|nữa)(?= |$)/u
const OF_IT = /(?: |^)(?:it|its|that|this|they|them|their|those|these|one|ones|đó|này|nó|chúng|mấy cái)(?= |$)/u, ITS_COUNT = /^(?:(?:and|so|but|wait|mà|thế|vậy) )*(?:how (?:many|much|long|old|big)(?: (?:is|are|was|were|does|do|did|will|of)(?= )|$)|(?:is|are|was|were) there (?:a |any |still a )?(?:cop(?:y|ies)|back ?ups?)(?= |$)|do we have |có |bao nhiêu)/u
const NOT_OF_IT = /(?: |^)(?:i|you|your|me|my|chief|anh|chị|em|bạn|what time|what day|weather|mấy giờ|thời tiết)(?= |$)/u
/** The time, the weather, Chief or they themselves: no agent is asked that behind a yes. */
export const isOfNone = (question: string): boolean => NOT_OF_IT.test(plain(question))
/** Whether what they ask behind their yes is of [what] was asked or read back: where Chief has nothing to say to it, only then its agent is the one to know. */
export const isOfIt = (question: string, what: string): boolean => {
  const said = plain(question)
  return !isOfNone(question) && ((OF_IT.test(said) && STANDS.test(said)) || ITS_COUNT.test(said) || shares(said, what))
}
