/** What was read back or offered, and is before them no more (`lapsed`, talk/talking.ts): which words leave it so, and which are a yes to it.
 *  Both are short lists of what is clear. All else ends it: an order that they have to say again costs a sentence, and one that comes back unasked costs trust. */
import { content, isQuestion, isYesAnew, plain, shares } from './heard.js'
import { sentences } from './speech.js'

const ASKS = /^(?:(?:and|so|but|okay|ok|well|hey|oh|chief|vậy|thế|còn) )*(?:how|what|when|where|who|which|is|are|was|were|has|have|had|did|does|will)(?= )/u
const ASKS_VI = /(?: |^)(?:sao rồi|làm gì|tới đâu|đến đâu|xong chưa|mấy|bao nhiêu|khi nào|ở đâu|thế nào|bao nhiêu (?:tiền|người|ngày|cái)|có (?!được |cần |phải )\S.*(?<!được) không)(?: (?:rồi|vậy|thế|nhỉ))*$|(?: |^)mấy giờ(?= |$)/u
/** It speaks of what they or Chief should do, or against it: "Do you think I should?", "Can I take that back?", "Đừng xoá được không?" */
const OF_DOING = /(?: |^)(?:i|we|you|me|us|my|your|let|should|shall|not|t|never|no|instead|rather|better|stop|cancel|keep|leave|drop|undo|back|wait|hold|need|đừng|thôi|khỏi|nên|giữ|huỷ|hủy|bỏ|dừng|khoan|chờ|đợi|anh|chị|em|mình|tôi)(?= |$)/u
/** They ask how something stands, and nothing beside it: that leaves what waits for their yes. */
export const leavesIt = (words: string): boolean => sentences(words).every((one) => { const its = plain(one).replace(/(?<= |^)trẻ em(?= |$)/gu, 'trẻ'); return isQuestion(one) && (ASKS.test(its) || ASKS_VI.test(its)) && !OF_DOING.test(its) })

const NOTES = /^(?:ok|okay|sure|right|al ?right|ừ+m+|được rồi)$/u
/** "Okay." behind an answer: they have heard it. That is no yes, and ends nothing. "Ừ." and "Yeah." may be one: they are asked anew, and nothing goes by it. */
export const onlyNotes = (words: string): boolean => NOTES.test(plain(words))

const SAYS_YES = /^(?:yes|yep|yup|yeah|okay|ok|sure|có|ừ)(?= )/u
const PLAIN_YES = /^(?:yes|yeah|yep|yup|có|ừ+|ừa|vâng|dạ)(?: (?:yes|yeah|yep|vâng|ừ|dạ|ạ|nhé|nha|em|please))*$/u
/** A yes and no word beside it. */
export const isPlainYes = (words: string): boolean => PLAIN_YES.test(plain(words))
const WHILE = '(?:$|for (?:now|today|tonight|the moment|a while)|until|till|then|first|as (?:it|they)|where (?:it|they)|untouched|alone|be$|put$|here$|too$|for later)'
/** "The recipes stay for now", "the recipes can wait", "I'll leave them for now", "nothing gets deleted for now", and "they stay in the bin for a month" is none. */
const LEFT = [
  new RegExp(`(?:^| )(?:stays?|remains?) ?${WHILE}`, 'u'), /(?:^| )(?:can|could|will|may|ll|should) (?:all |just |still )?wait(?! for (?:you|your)(?: |$))(?= |$)/u, new RegExp(`(?:^| )(?:(?:i|we)(?: ll| will)?|let s) (?:just )?(?:leave|keep) (?:\\S+ ){0,4}?\\S+ ?${WHILE}`, 'u'),
  /^(?:then|so|okay|ok|all right)(?: then| so)? (?:nothing|none of them) (?:gets?|is|will be) (?:deleted|removed|erased|cleared|paid|sent|published)$/u, /(?:^| )(?:nothing|none|not|no|won t|don t|isn t|aren t) .*(?:delet|remov|eras|clear|drop|thr[eo]w|wip|trash|clean|paid|pay|sent|send|publish)\S* (?:.* )?(?:for now|until|till|today|tonight|first)(?= |$)/u,
  /(?:^| )(?:cứ|tạm|vẫn|hãy|thì|vậy|thế) (?:\S+ )?(?:để (?:đó|lại|yên|nguyên)|giữ)(?= |$)|(?:^| )(?:để (?:đó|lại|yên)|giữ (?:lại|nguyên)) (?:.* )?(?:đã|cái đã|hẵng|trước mắt|mai|tối|chiều|sáng|tuần sau)$|(?:^| )(?:chưa|không|khoan|đừng) (?:vội )?(?:xóa|xoá|gỡ|bỏ|dọn|gửi|trả|đăng)(?= ).*(?: cả| đã| vội| hết| đâu)$/u,
]
/** "Nothing gets deleted until you say so." asks for just that yes. "I'll keep it short", "I'll leave that to you" and "Nothing was paid today" tell of no rest: a yes to them had put the question off for an hour (2027-01-02).
 *  What Chief says has lost its "anh" by then. */
const NO_REST = new RegExp(`(?:^| )(?:${[
  '(?:until|till|unless|before|without) (?:you (?:say|tell|decide|want|agree|approve|confirm|okay|ok|answer|let me know|ask|give|change)|you ve|your (?:yes|ok|okay|word|answer|go|say|approval|decision)|i hear from you)', '(?:keep|leave) (?:\\S+ ){0,3}?(?:short|brief|simple|quick|an eye|track|posted|in mind|on my list|(?:up )?to (?:you|me))', 'wait for (?:it|that|you|your)', '(?:nothing|none|not) (?:\\S+ ){0,3}?(?:was|were|been)',
  '(?:đến|tới) khi (?:(?:anh|chị|em|bạn|mình) )?(?:nói|bảo|quyết|chốt|muốn|đồng ý|ừ|gật)', 'chưa (?:nói|bảo|ừ|gật|đồng ý)', '(?:nói|bảo|ừ|gật|đồng ý) thì mới', '(?:chờ|đợi) (?:anh|chị|em|bạn|mình|trả lời|quyết)(?! về)', '(?:chờ|đợi)$',
].join('|')})(?= |$)`, 'u')
/** And so does the whole sentence, whatever its first half says: "Chưa xóa đâu, anh ừ thì mới xóa.", "Nothing gets deleted, not until you say so." */
const ON_THEIR_YES = /(?:^| )(?:(?:nói|bảo|ừ|gật|đồng ý) thì mới|not until you (?:say|tell|decide|agree|approve|confirm))(?= |$)/u
const NAMES_IT = /(?:^| )(?:they|them|it|that|those|these|everything|nothing|none|nó|chúng|tất cả|(?:mấy cái|việc|chuyện|cái) (?:đó|này)|cái nào)(?= |$)|^(?:vậy|thế|thôi) (?:thì )?(?:(?:cứ|tạm) )?(?:để (?:đó|yên|lại)|giữ (?:lại|nguyên))(?= |$)/u
/** Chief [said] last that what [open] asks to do is left as it is for now. Where staying is what its yes does ("Keep the shop open?") that is its yes. */
export const leavesAsIs = (said: string, open: Open & { spoken: string }): boolean => {
  const its = `${open.question} ${open.spoken} ${open.options.join(' ')}`, left = (one: string): boolean => !NO_REST.test(one) && LEFT.some((form) => form.test(one))
  return !said.includes('?') && !/(?:^| )(?:stay|keep|leave|remain|wait|giữ|để lại|chờ|đợi)(?= |$)/u.test(plain(`${open.question} ${open.options[open.yes ?? 0] ?? ''}`)) && sentences(said).filter((one) => !ON_THEIR_YES.test(plain(one))).flatMap((one) => one.split(/[,;:]\s+/u)).map(plain).some((one) => left(one) && (NAMES_IT.test(one) || shares(one, its)))
}
/** "Then they stay for now", "vậy cứ để đó đã": it comes back. "Then they stay" does not. */
const FOR_NOW = /(?:^| )(?:now|later|moment|while|today|tonight|tomorrow|until|till|wait|first|yet|as it is|as they are|tạm|chưa|khoan|hẵng|đã|trước|mai|tối|chiều|sáng|tuần|lát|khi|tới|đến|chờ|đợi)(?= |$)/u
/** And for good: a yes to that is their no. "Vậy thì để lại, không xóa.", "Ừ." had been put off for an hour (2027-01-02). */
export const isForNow = (said: string): boolean => FOR_NOW.test(plain(said))
/** "Okay, that stays.", to "Mum still needs the wedding pictures.": that one does, and the others go. */
export const leavesThat = (said: string): boolean => /(?:^| )(?:(?:that|this|those|these)(?: ones?)? (?:can |will |should )?(?:stays?|remains?)|(?:keep|leave) (?:that|this|those|these)(?: ones?)?|(?:cái|mấy cái|tấm|mấy tấm) (?:đó|ấy|này) (?:thì )?(?:cứ )?(?:để|giữ)|(?:để|giữ) lại (?:cái|mấy cái|tấm|mấy tấm) (?:đó|ấy|này))(?= |$)/u.test(plain(said))
type Told = { past: ReadonlyArray<{ t: string; sent?: ReadonlyArray<{ ok: boolean; decision?: string; went?: string }> }>; nodded?: string }
type Open = { id: string; question: string; options: string[]; yes?: number }
const ASKS_HOW = /^(?:how|whether|if|what|why|when|where|which|who|làm sao|làm thế nào|có nên|vì sao|tại sao|khi nào)(?= |$)/u
/** What the [open] question asks for has just gone to another agent: a yes behind that puts it to no second one (2027-01-01). */
export const isWithAnother = (open: Open, { past }: Told): boolean => {
  // The option says it, and where that is "Yes" the question does. One word is only what is done: "Delete the old drafts." is not "Delete them?".
  const its = [open.options[open.yes ?? 0] ?? '', open.question].map(content).find((words) => words.length > 1)
  return its !== undefined && past.at(-1)?.sent?.some(({ ok, decision, went = '' }) => ok && decision !== open.id && !isQuestion(went) && !ASKS_HOW.test(plain(went)) && its.every((word) => content(went).includes(word))) === true
}
/** Behind "Told Shop" one bare yes may be a nod to that. The next is none: it is to the question that is still [open], and that is put again. Four of them
 *  had met silence (2027-01-01). */
export const isYesPastNod = (open: Open, words: string, told: Told): boolean => {
  const last = told.past.at(-1)
  return isPlainYes(words) && last !== undefined && told.nodded === last.t && last.sent?.some(({ ok, decision }) => ok && decision !== open.id) === true && !isWithAnother(open, told)
}
const POINTS = new Set(['it', 'them', 'that', 'those', 'please', 'go', 'ahead', 'and', 'do', 'now', 'the', 'đi', 'nhé', 'luôn', 'nó', 'chúng'])
/** "I would go with blue.", behind what they asked: a yes is to that. */
const SUGGESTS = /(?: |^)(?:i d|i would|could|should|maybe|better|suggest|recommend|let s|let me know|if you|waits for your|your (?:okay|ok|word|go ahead)|wants to know|asks|nên|có thể|muốn biết)(?= |$)/u
/** An answer that a yes may be to by itself, or that speaks against what they were asked: "Not yet.", "It is done already.", "Tomorrow would do as well." */
const AGAINST = /(?: |^)(?:no|not|\p{L}+n t|nobody|nothing|never|none|without|yet|needs?|needed|first|safer|already|would|might|may|but|however|though|only|unless|until|instead|wait|too|than|cheaper|as much as|risk\p{L}*|you mean|right|chưa|không|nên|đã|rồi|cần|nhưng|mà|chờ|đợi)(?= |$)/u
/** "It would take about three hours", "not long", "maybe an hour": how long, and nothing against it. */
const SO_LONG = '(?:about |around |only |just )?(?:an?|half an|one|two|three|four|five|six|seven|eight|nine|ten|\\p{L}+ty|\\d+) (?:seconds?|minutes?|hours?|days?|weeks?|euros?|dollars?|cents?)(?= |$)'
const ONLY_SAYS = new RegExp(`(?<= |^)(?:(?:would|might|may)(?= (?:take|cost|be done) )|(?:would|might|may)(?= be ${SO_LONG})|(?:needs?|maybe|no (?:more|longer) than)(?= ${SO_LONG})|not (?:long|much|many)(?= (?:about |maybe |only )|$))`, 'gu')
export const argues = (answer: string): boolean => { const said = plain(answer).replace(ONLY_SAYS, ''); return answer.includes('?') || AGAINST.test(said) || SUGGESTS.test(said) }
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
