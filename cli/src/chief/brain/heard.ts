/**
 * What the person said, as far as a program can tell: the language, whether it chose, ordered, asked or was only a sound.
 * What is plain here needs no model, and what a model makes of the rest is held to it (deliver.ts, talk.ts).
 */
import type { Decision } from '../types.js'

export type Tongue = 'en' | 'vi'

/** One line of text as two people would say it is the same. */
export const plain = (text: string): string => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim()
const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))
/** Of these words, one stands in [text], or the whole of it is one, once made `plain`. */
const has = (words: string): RegExp => new RegExp(`(?:^| )(?:${words})(?= |$)`, 'u')
const whole = (words: string): RegExp => new RegExp(`^(?:${words})$`, 'u')

const VIETNAMESE = /[ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ]/iu
/** Said in both languages, or in neither: the last language goes on. */
const EITHER = whole('ok|okay|oke|chief|hey|hello|hi|uh|um|hmm')

/** The language of [text], or [before] when its words are of both. */
export function tongueOf(text: string, before: Tongue = 'en'): Tongue {
  if (VIETNAMESE.test(text.normalize('NFC'))) return 'vi'
  return plain(text).split(' ').every((word) => !word || EITHER.test(word)) ? before : 'en'
}
/** Whether an answer is in the other language than [tongue]. A name or a title in it does not make it so. */
export function wrongTongue(answer: string, tongue: Tongue): boolean {
  const words = plain(answer).split(' ').filter((word) => /\p{L}/u.test(word))
  const theirs = words.filter((word) => VIETNAMESE.test(word)).length
  return words.length >= 4 && (tongue === 'en' ? theirs / words.length > 0.4 : theirs === 0)
}

const SOUNDS = set('uh um uhm umm hmm hm hmmm mm mmm ah oh er erm eh huh ờ à ơ ừm hừm ờm')
const FILLER = set('chief hey hi ok okay oke um uh uhm er hmm hm ah oh so well please thanks yeah then now just nhé nha ạ ơi đi à ừm ờ dạ này thì')
/** The words of [text] that say something, in order. */
export const meant = (text: string): string[] => plain(text).replace(/(?:^| )thank you(?= |$)/g, ' ').split(' ').filter((word) => word && !FILLER.has(word))
/** A sound, not a turn: nobody expects an answer to it. "Uh huh" is a yes. */
export const isNoise = (text: string): boolean => !/^(?:uh|mm|m) ?h[mu]/.test(plain(text)) && plain(text).split(' ').every((word) => !word || SOUNDS.has(word))

const COMMON = set('to of in on at for from by with and or but is are was were be been being am i me my we us our you your they them their he she his her it its what which who whom when '
  + 'how why can could will would should may might must now then there here not all any some so if as about up out let get got have has had do does did want need think guess know '
  + 'see say said mean like really very also too more much many well just still even than that this these those the a an one ones thing things something anything nothing everything someone anyone please okay maybe kind sort lets s t re ve ll d m '
  + 'cho là và của với một các những thì mà ở để tôi em anh chị bạn mình nó họ gì sao nào khi nếu đã đang sẽ rồi còn cũng thôi nữa lại ra vào lên xuống cái con chiếc việc hãy xin cứ giúp '
  + 'cần phải nên đó này kia đây ấy vậy nghĩ biết thấy muốn')
const BARE = set('yes yeah yep yup no nope nah sure go ahead first second third last option right correct exactly fine good approve approved có không ừ được đúng đồng ý duyệt làm đầu tiên thứ nhất hai ba chọn lấy')
/** The words that carry a meaning of their own, each by its first letters so "opens" and "opening" meet; numbers whole. */
export const content = (text: string): string[] => meant(text).filter((word) => word.length > 1 && !COMMON.has(word) && !BARE.has(word)).map((word) => (/\d/.test(word) ? word : word.slice(0, 5)))
export const shares = (a: string, b: string): boolean => { const known = new Set(content(b)); return content(a).some((word) => known.has(word)) }
const numbers = (text: string): string[] => text.match(/\d+(?:[.,:]\d+)*/g) ?? []
/** [text] says nothing that is not in [source]: no word that means something, and no number. */
export function within(text: string, source: string): boolean {
  const known = new Set(content(source)), counted = new Set(numbers(source))
  return content(text).every((word) => known.has(word)) && numbers(text).every((n) => counted.has(n))
}

const ASKS = /^(?:how|what|why|when|who|whom|where|which|whose|is|are|was|were|does|did|has|have (?:you|they|we)|do (?:you|we|they|i)|can (?:you|we|i|it|they)|could (?:you|we|i|it|they)|will (?:it|they|that|this)|would (?:it|you|they|that)|should (?:we|i|it|they)|tại sao|vì sao|sao|bao nhiêu|mấy|ai|khi nào|bao giờ|ở đâu)(?= |$)/u
const ENDS_ASKING = /(?: (?:không|chưa|gì|sao|nào|thế nào|bao nhiêu|mấy|đâu|hả|nhỉ|right|correct))$/u
/** They ask something. "Can you open it" is one too: it gets an answer, or a question back, before anything is sent. */
export function isQuestion(text: string): boolean {
  if (/\?\s*$/.test(text)) return true
  const said = meant(text).join(' ')
  return ASKS.test(said) || (said.split(' ').length >= 3 && ENDS_ASKING.test(` ${said}`))
}

const YES = 'yes|yeah|yep|yup|sure|sure thing|ok|okay|oke|absolutely|definitely|please do|do it|do that|go|go ahead|go for it|approve|approved|approve it|agreed|sounds good|let s do it|let s go|uh huh|uh hmm|mm hmm|mhm|m hm|có|có chứ|ừ|được|được rồi|đồng ý|duyệt|duyệt đi|chốt|làm đi|làm luôn|ok đi'
const NO = 'no|nope|nah|no no|no thanks|no thank you|don t|do not|don t do it|please don t|không|không không|không nhé|không được|đừng|đừng làm|chưa|chưa được|khoan|khoan đã|hold off|not yet'
const SAID_YES = new RegExp(`^(?:(?:${YES}) ?)+$`, 'u')
const SAID_NO = whole(NO)
const HAS_YES = has(YES)
const HAS_NO = has(`${NO}|not|never`)
const NOT_NO = /(?:^| )(?:no (?:problem|worries|doubt|issue|objection)|không (?:sao|vấn đề|có vấn đề))(?= |$)/u
const YES_OPTION = /^(?:yes|có|đồng ý)(?= |$)/u
const NO_OPTION = /^(?:no|không|đừng)(?= |$)/u
/** "Okay, do that": whatever was just put forward. */
const ASSENT = whole(`(?:(?:ok|okay|yes|yeah|alright|all right|fine|great|sure|right|then|good|perfect) )*(?:(?:do|let s do|go with|let s go with|take|go for) (?:that|it|this|so|the same|yours|that one|your (?:pick|idea|choice|suggestion|advice|way|plan|recommendation)|what you (?:said|say|suggest|suggested|think|would do|d do))|as you (?:say|said|suggest|think)|i agree|agree|agreed|works for me|makes sense|you re right|that works|that one|exactly|do as you (?:say|said|suggest))(?: then| please| now)?`
  + '|(?:(?:ok|ừ|được|vâng|rồi|thì) )*(?:làm (?:vậy|thế|như vậy|như thế|theo vậy|theo ý đó|cái đó)|theo (?:ý )?(?:đó|vậy|thế|em|chief)|như (?:vậy|thế)|vậy đi|thế đi|chốt (?:vậy|thế|cái đó)|được đó|hợp lý|chuẩn|đúng rồi|cái đó)(?: đi| nhé| luôn| nha)*')
const NTH = [
  whole('(?:the )?(?:first|1st|number one)(?: one| option)?|(?:cái |phương án )?(?:đầu tiên|đầu|thứ nhất|số một|số 1)'),
  whole('(?:the )?(?:second|2nd|number two)(?: one| option)?|(?:cái |phương án )?(?:thứ hai|thứ 2|số hai|số 2)'),
  whole('(?:the )?(?:third|3rd|number three)(?: one| option)?|(?:cái |phương án )?(?:thứ ba|thứ 3|số ba|số 3)'),
]
const HAS_NTH = has('first|second|third|last|former|latter|đầu tiên|thứ nhất|thứ hai|thứ ba|cuối')
const BEFORE = /^(?:(?:chief|um|uh|well|so|oh|hmm|i say|i d say|i would say|let s go with|go with|i ll take|i pick|i choose|chọn|lấy) )+/u
const AFTER = /(?: (?:please|thanks|thank you|chief|then|nhé|nha|đi|ạ|luôn))+$/u

const only = (options: string[], is: (option: string) => boolean): number | undefined => {
  const found = options.flatMap((option, index) => (is(plain(option)) ? [index] : []))
  return found.length === 1 ? found[0] : undefined
}
/** The option [words] are, when they are exactly one. */
export const optionOf = (options: string[], words: string): number | undefined => { const said = plain(words); return only(options, (option) => said !== '' && option === said) }

const forms = (words: string): string[] => { const said = plain(words).replace(/(?:^| )let us(?= )/g, " let s").trim(), bare = said.replace(BEFORE, ''); return [said, bare, bare.replace(AFTER, '')] }
const isYes = (words: string): boolean => forms(words).some((form) => SAID_YES.test(form) || ASSENT.test(form))
const isNo = (words: string): boolean => forms(words).some((form) => SAID_NO.test(form))
/** Nothing but a yes or a no: it is about what was just put to them, and says nothing by itself. */
export const isYesOrNo = (words: string): boolean => !isQuestion(words) && (isYes(words) || isNo(words))
/** The one option [text] puts forward, by most of its words. A question that names two puts none forward; "I would hold the four
 *  and merge the rest" is not "merge all". */
export function putForward(options: string[], text: string): number | undefined {
  const said = new Set(content(text))
  const found = options.flatMap((option, index) => {
    const words = content(option), there = words.filter((word) => said.has(word)).length
    return words.length && there / words.length >= 0.6 ? [{ index, there }] : []
  }).sort((a, b) => b.there - a.there)
  return found.length === 1 || (found.length > 1 && !text.includes('?') && found[0].there > found[1].there) ? found[0].index : undefined
}
/** Words about the talk itself: "your idea", "the other one". Who did not hear it cannot follow them. */
const TALK = new Set(content('idea pick choice suggestion suggested advice view plan way option other others same else instead recommendation recommend opinion ý kiến gợi khác kia').concat(['other', 'same', 'else']))
/** The words say what is wanted by themselves, to one who knows only the question. */
export const saysWhat = (words: string): boolean => content(words).some((word) => !TALK.has(word))

/**
 * The option they chose of a decision they were just asked, when code can tell: its own words, a yes or a no where one option
 * begins so, "the second one" where they heard the options in that order. [forward] is the one Chief put forward last, its own
 * view among them: a yes is to that, and a no is then no answer. [before]: what Chief said last, which may have named them all
 * again. Anything more is for the model.
 */
export function choiceOf(d: Pick<Decision, 'options' | 'spoken'>, words: string, forward?: number, before = ''): number | undefined {
  for (const form of forms(words)) {
    const exact = optionOf(d.options, form)
    if (exact !== undefined) return exact
  }
  if (isQuestion(words)) return undefined
  if (isYes(words)) return forward ?? only(d.options, (option) => YES_OPTION.test(option))
  if (isNo(words)) return forward === undefined ? only(d.options, (option) => NO_OPTION.test(option)) : undefined
  const nth = NTH.findIndex((one) => forms(words).some((form) => one.test(form)))
  const inOrder = [before, d.spoken].some((said) => { const at = d.options.map((option) => plain(said).indexOf(plain(option))); return at.every((one, i) => one >= 0 && (i === 0 || one > at[i - 1])) })
  return nth >= 0 && nth < d.options.length && inOrder ? nth : undefined
}

/**
 * The words can be this choice: they say yes, no or which one, or name the option, or do as they were asked ("open it"). "How
 * many are there?" and "well, I think the" choose nothing. With no option ([picked] null) they have to say something of their own.
 */
export function chooses(d: Pick<Decision, 'options' | 'spoken'>, picked: number | null, words: string): boolean {
  if (isQuestion(words)) return false
  if (picked === null) return saysWhat(words)
  const said = plain(words)
  if (HAS_YES.test(said) || HAS_NO.test(said) || HAS_NTH.test(said)) return true
  const first = content(words)[0]
  return shares(words, d.options[picked]) || (first !== undefined && !STATES.test(said) && content(d.spoken).includes(first))
}
/** It tells how a thing is ("the beta page looks broken"), where "let's open it" does as they were asked. */
const STATES = /^(?:the|a|an|this|that|these|those|it|its|there|my|our|your|their|his|her|he|she|they|cái|con|bản|trang|nó|họ|đứa)(?= |$)/u
/** They want what did not arrive tried again. */
export const isRetry = (words: string): boolean => /(?:^| )(?:again|retry|resend|once more|gửi lại|thử lại|lần nữa)(?= |$)/u.test(plain(words)) && !isQuestion(words)
const FIRST_YES = new RegExp(`^(?:${YES}|go|let s)(?= |$)`, 'u')
const FIRST_NO = new RegExp(`^(?:${NO}|not|never)(?= |$)`, 'u')
const UNSURE = /^(?:(?:i |i m |tôi |em |mình )?(?:no idea|no clue|not sure|don t know|dunno|không biết|chưa biết|không chắc|không rõ))(?= |$)/u
/** They gave an answer to what they were just asked: it begins as one, or names an option. */
export function isAnswer(d: Pick<Decision, 'options'>, text: string): boolean {
  if (isQuestion(text)) return false
  // "Okay, the page looks broken" is no yes; "okay" is. "No idea" is no no.
  const said = (meant(text).join(' ') || plain(text)).replace(/^let us(?= )/, 'let s')
  if (UNSURE.test(said)) return false
  return FIRST_YES.test(said) || FIRST_NO.test(said) || HAS_NTH.test(said) || shares(text, d.options.join(' '))
}
/** The option is the opposite of what they said: "no" with "Yes, open it". */
export function against(option: string, words: string): boolean {
  const said = plain(words), is = plain(option)
  const no = HAS_NO.test(said) && !NOT_NO.test(said), yes = HAS_YES.test(said)
  return (no && !yes && YES_OPTION.test(is)) || (yes && !no && NO_OPTION.test(is))
}
/** Words that name nothing, so they are about what was just asked: "yes", "the first one". */
export const isBare = (words: string): boolean => content(words).length === 0

const ORDER = /^(?:(?:can|could|would|will) you |go |let s |i want you to |i need you to )?(?:tell|ask|have|get|make|remind|order|message|send|notify|let)(?! (?:me|us|you)(?= |$))(?= )|^(?:bảo|nhắn|nói với|nói cho|kêu|nhờ|gửi|báo|yêu cầu|dặn)(?! (?:tôi|em|anh|chị|mình)(?= |$))(?= )/u
/** They give an order for an agent. */
export const isOrder = (text: string): boolean => ORDER.test(meant(text).join(' '))

/** The part of [heard] that [words] are, in the person's own spelling. When the model got a few words of a quote wrong, all of it. */
export function theirWords(heard: string, words: string): string | undefined {
  const said = plain(words)
  if (!said) return undefined
  const parts = [...heard.normalize('NFC').matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
  const all = parts.map((part) => plain(part[0]))
  const want = said.split(' ')
  for (let at = 0; at + want.length <= all.length; at++) {
    if (!want.every((word, i) => all[at + i] === word)) continue
    const end = parts[at + want.length - 1]
    return heard.normalize('NFC').slice(parts[at].index, end.index + end[0].length)
  }
  const known = new Set(all)
  return want.filter((word) => known.has(word)).length / want.length >= 0.6 ? heard.trim() : undefined
}

const VIEW = [
  /\bwhat (?:would you|should (?:i|we)|(?:do|did) you (?:think|recommend|suggest|prefer|advise|say|reckon|make of))\b/i, /\b(?:which|how) (?:one |option )?(?:would|do|should) (?:you|i|we)\b/i,
  /\byour (?:own )?(?:pick|choice|call|view|opinion|advice|take|recommendation|suggestion|thoughts?|gut|preference)\b/i,
  /\byou(?:['’]d| would)? (?:think|recommend|suggest|prefer|advise|pick|choose|go with)\b/i, /\b(?:any|a) (?:advice|recommendation|suggestion|thoughts)\b/i,
  /\bshould (?:i|we)\b/i, /\bif you were (?:me|i)\b/i, /\bhelp me (?:decide|choose|pick)\b/i, /\bwhat(?:['’]s| is) (?:best|better|the best|the right)\b/i,
  /nghĩ (?:sao|gì|thế nào|như thế nào|ra sao|nên)/i, /thấy (?:sao|thế nào|nên)/i, /theo (?:em|bạn|mày|ý|chief|cậu|chú)/i,
  /(?:^|\s)nên\s.*(?:không|gì|nào|sao|\?)/i, /(?:ý kiến|khuyên|đề xuất|gợi ý|tư vấn)/i, /chọn (?:gì|cái nào|cái gì|giúp|bên nào)/i,
]
/** They ask what Chief would do: only then is it told its own pick. */
export const asksView = (text: string): boolean => { const said = text.normalize('NFC'); return VIEW.some((one) => one.test(said)) }

const THOUGHT = [
  /\bwhy\b|\bhow come\b|\bwhat(?:['’]s| is| was) (?:the |your )?(?:reason|root cause|cause|risk|catch|downside|difference|problem|matter|issue)|\bwhat(?:['’]s| is| went) wrong\b/i,
  /\b(?:compare|compared|versus|vs|pros and cons|trade-?offs?|worth it|worth doing|better|worse|safer|riskier|risky|dangerous|explain|make sense)\b/i,
  /\bwhat (?:happens|if|should (?:i|we)|would you|am i missing|are we missing|could go wrong|do you (?:think|recommend|suggest|make of))\b|\bshould (?:i|we)\b|\bdo (?:i|we) (?:need|have) to\b/i,
  /\b(?:is|was|are) (?:that|this|it|they) (?:really |still |actually )?(?:right|true|correct|enough|safe|okay|ok|fine|normal|a problem|a good idea|the right)\b|\bare you sure\b|\b(?:sure|certain) about\b|\breally\?/i,
  /(?:^|\s)(?:tại sao|vì sao|sao lại|sao mà|lý do|nguyên nhân)(?:\s|$)|(?:so sánh|khác (?:gì|nhau|biệt)|tốt hơn|tệ hơn|an toàn hơn|rủi ro|nguy hiểm|giải thích|có đáng|hợp lý không)/iu,
  /nếu .+ thì sao|(?:^|\s)nên\s.*(?:không|gì|nào|sao|\?)|nghĩ (?:sao|gì|thế nào)|(?:đúng|chắc|ổn|an toàn|đủ|thật) (?:không|chưa|chứ|vậy không|hả)/iu,
]
/** They ask for more than what is: why, which is better, whether that is right, what to do. A quick answer may leave out what decides it. */
export const needsThought = (text: string): boolean => { const said = text.normalize('NFC'); return meant(said).length >= 1 && THOUGHT.some((one) => one.test(said)) }

const PICTURE = new RegExp([
  'what(?: s| is) (?:going on|happening|up|new|the latest|the news|the status|the state of things)', 'what(?: s| is) (?:everyone|everybody|the team) (?:doing|up to)', 'how(?: s| is| are) (?:it|things|everything|everyone|everybody|we|the team)(?: going| doing| looking)?',
  '(?:is there )?(?:anything|something) new', 'any (?:news|updates?)', '(?:catch|bring) me up(?: to (?:speed|date))?', '(?:give me )?(?:a |an |the )?(?:quick )?(?:status|update|overview|summary|rundown)(?: report)?', 'update me', 'fill me in', 'what did i miss', 'what happened(?: while i was (?:away|gone|out|asleep)| last night| overnight| today)?', 'what have i missed',
  '(?:có )?gì mới(?: không)?(?: rồi)?', 'có chuyện gì(?: không| vậy)?', 'tình hình(?: sao| thế nào| ra sao)?(?: rồi)?', 'mọi (?:thứ|việc|chuyện) (?:sao|thế nào|ra sao|tới đâu|đến đâu)(?: rồi)?', 'sao rồi', 'thế nào rồi', 'đang có gì', 'có gì hot', 'báo cáo(?: nhanh)?', 'tóm tắt(?: nhanh)?', 'cập nhật(?: đi)?',
].map((one) => `(?:${one})`).join('|'), 'u')
/** They ask for the whole picture, not for one agent: the answer is what is new since they last talked. */
export function asksPicture(text: string): boolean {
  const said = meant(text).join(' ')
  const found = PICTURE.exec(said)
  // "What's new with Docs" is about Docs.
  return found !== null && content(said.replace(found[0], ' ')).length === 0
}
const SENT = new RegExp(`^(?:so |and |ok |okay )*(?:${[
  '(?:did|have) (?:you|u) (?:send|sent|pass|passed|tell|told|deliver|delivered)(?: (?:it|that|this|them|my (?:answer|message|decision|word)|the (?:answer|message|decision)|him|her|on))*(?: (?:yet|already|on|along))*',
  '(?:did|has|have) (?:it|that|this|they|he|she|my (?:answer|message|decision)|the (?:answer|message|decision)) (?:get|got|gone|go|been|reach|reached|arrive|arrived|receive|received|have)(?: (?:sent|there|it|that|out|through|delivered|my (?:answer|message|decision)|the (?:answer|message)|them|him|her))*(?: (?:yet|already))?',
  '(?:is|was) (?:it|that|this|my (?:answer|message|decision)) (?:sent|delivered|there|through|out)(?: yet| already)?', 'sent(?: it| that)?(?: yet| already)?',
  '(?:(?:nó|em|chief) )?(?:(?:đã|có) )?(?:gửi|báo|nhắn|chuyển|nói)(?: (?:nó|cho nó|đi|được|rồi))* (?:chưa|không)', '(?:(?:nó|bên đó) )?(?:(?:đã|có) )?(?:nhận|tới|đến)(?: (?:được|nơi|rồi))* (?:chưa|không)',
].join('|')})$`, 'u')
/** They ask whether their own last word arrived. [names]: how agents were named in it, as it was heard ("did sight get it"). */
export function asksSent(text: string, names: string[]): { of?: string } | undefined {
  const said = plain(text)
  if (SENT.test(said)) return {}
  for (const name of names) {
    const its = ` ${plain(name)} `
    if (its.trim() && ['it', 'nó'].some((it) => SENT.test(` ${said} `.replace(its, ` ${it} `).replace(/ (?:the|to|cho) (it|nó) /, ' $1 ').trim()))) return { of: name }
  }
  return undefined
}
const DECIDED = /\bwhat (?:did|have) (?:i|we) (?:decide|decided|say|said|choose|chosen|chose|pick|picked|order|ordered|answer|answered|tell|told)\b|\bmy (?:last|latest) (?:decision|answer|order)s?\b|(?:tôi|mình|anh|em|chị)?\s*(?:đã )?(?:quyết|chọn|trả lời|dặn|bảo)(?: định)? (?:gì|cái gì|sao|thế nào)/iu
/** They ask what they decided or ordered themselves. */
export const asksDecided = (text: string): boolean => DECIDED.test(text.normalize('NFC'))
const STUCK = /\b(?:stuck|blocked|waiting|waits|failing|failed|in trouble|having (?:trouble|problems))\b|(?:kẹt|bị chặn|đang chờ|đang đợi|bị lỗi|gặp vấn đề|mắc)/iu
/** They ask which agents cannot go on. */
export const asksStuck = (text: string): boolean => isQuestion(text) && STUCK.test(text.normalize('NFC')) && /\b(?:who|anyone|anybody|any|which|what|everyone)\b|(?:^|\s)(?:ai|agent nào|cái nào|có ai|đứa nào|con nào)(?:\s|$)/iu.test(text.normalize('NFC'))

/** Said to Chief alone, and answered with no model: the whole of what they said is one of these. */
export type Short = 'next' | 'needs' | 'later' | 'again' | 'nothing'
const SHORT: Record<Short, RegExp> = {
  next: whole('next|next one|next please|(?:and |so )?what(?: s| is) next|the next one|go on|keep going|continue|what else|anything else|tiếp|tiếp đi|tiếp theo|tiếp tục|cái tiếp|cái tiếp theo|cái khác|còn gì nữa|còn gì nữa không|gì nữa'),
  needs: whole('(?:so )?what needs me|what do you need(?: from me)?|what(?: s| is) waiting(?: for me)?|what(?: s| is) (?:there )?for me|(?:is there )?anything (?:for me|that needs me|need me|needs me|waiting for me|to decide)|(?:do you|does anyone|does anybody) need me|who needs me|what do i (?:need|have) to (?:decide|do)|what should i decide|any decisions|any decisions for me|what are the decisions|có gì cần (?:(?:tôi|mình|anh|em|chị) )?(?:quyết|quyết định|duyệt)(?: không)?|có gì cần không|cần (?:quyết|duyệt) gì(?: không)?|có việc gì cần (?:quyết|duyệt|làm)(?: không)?|ai cần (?:tôi|mình|anh|em|chị)|đang chờ gì'),
  later: whole('later|not now|maybe later|ask me later|remind me later|skip|skip it|skip this|skip that|do it later|let s do it later|để sau|để sau đi|để sau nhé|lát nữa|lát nữa đi|chút nữa|khi khác|bỏ qua|hỏi sau|hỏi lại sau'),
  again: whole('again|repeat|repeat that|repeat it|say that again|say it again|come again|what was that|what did you say|sorry what|pardon|nói lại|nói lại đi|nhắc lại|nhắc lại đi|gì cơ|hả|nói lại xem'),
  nothing: whole('never mind|nevermind|nothing|forget it|forget that|cancel|cancel that|thôi|thôi khỏi|không có gì|khỏi|bỏ đi'),
}
export function shortOf(text: string): Short | undefined {
  const said = plain(text)
  const bare = said.replace(/^(?:(?:chief|hey|hi|ok|okay|oke|um|uh|so|well|yeah)\s+)+/, '').replace(/(?:\s+(?:chief|please|thanks|thank you|then|now|nhé|nha|ạ|vậy))+$/, '')
  return (Object.keys(SHORT) as Short[]).find((kind) => SHORT[kind].test(said) || SHORT[kind].test(bare))
}
