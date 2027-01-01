/**
 * How a decision sounds, and what it is called. Of ten that the owner heard in a morning nine took 10 to 13 seconds, dense as
 * a report, where a person says it in five (2026-12-29). So it is short by rule: who or what, the one thing that matters, the
 * question. All the rest is in its facts, for when they ask.
 */
import { TONES, type Decision, type Tone } from '../types.js'
import { buildersWords, content, isOtherPart, languageOf, plain, RESTS, tongueOf, wrongTongue, type Tongue } from './heard.js'
import type { Answer } from './look.js'
import { jsonIn } from './reason.js'
import { startsDoing } from './speech.js'
import { BESIDE } from './when.js'
import { AFTER_A_THING, BEFORE_A_THING, DOES_VI } from './words.js'

/** Vietnamese writes each syllable as a word. */
const MOST = { en: { letters: 110, words: 20, asks: 8, both: 14, topic: 4 }, vi: { letters: 110, words: 28, asks: 12, both: 20, topic: 6 } }
/** What a row of DECISIONS holds in the size it is read at. */
const TOPIC_LETTERS = 30

const wordsOf = (text: string): string[] => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word))
const sentences = (text: string): string[] => text.trim().split(/(?<=[.!?…])\s+/u)
/** The question it ends in, alone. */
export const questionOf = (spoken: string): string => sentences(spoken).findLast((one) => one.endsWith('?')) ?? ''

/** A sentence that says what is asked cannot be taken back: "This deletes the old orders for good." */
export const NO_WAY_BACK = /\b(?:for good|forever|permanent(?:ly)?|irreversibl[ey]|(?:can ?not|can['’]t|won['’]t|will not|is not|isn['’]t) be (?:undone|reversed|restored|recovered|taken back|brought back)|no (?:way back|undo|going back)|gone for good)\b|vĩnh viễn|mất hẳn|không (?:hoàn tác|khôi phục|lấy lại|phục hồi)(?: lại)? được/iu

/** A sentence that says why they are asked at all: whose rights it touches, whom it could hurt, what they had said themselves. "Move them aside?" alone
 *  had left out that children were in the photos, and that nobody had agreed (2026-12-30). */
export const WEIGHS = new RegExp(`\\b(?:${[
  'consent(?:ed)?', 'permission', 'allowed', 'agreed to', '(?:never|not|nobody|none|no one|n[\'’]t)(?: \\w+){0,3} agreed?', 'legal(?:ly)?', 'law(?:yers?|suits?|s)?', '(?:in|to) court', 'su(?:e[ds]?|ing)', 'fine[ds]? (?:us|you)', "child(?:ren)?(?!['’]s (?!voice|face|photo|picture|name|data))", 'kids?(?! (?:menu|page|section|club|corner))', 'bab(?:y|ies)', 'allerg(?:y|ies|ic)', 'phone numbers?', 'minors?', 'privacy', 'private(?:ly)? (?:data|messages?|photos?|chats?|details?|notes?|life|numbers?)',
  'personal (?:data|details?|information|photos?|numbers?|messages?)', '(?:home|private|email) address(?:es)?', 'passwords?', 'leak(?:s|ed|ing)?', 'exposed', 'complain(?:s|ed|t|ts)?', 'injur(?:y|ed|ies)', 'unsafe', 'danger(?:ous)?', '(?:not|un|never) ?tested', '(?:no|without(?: a)?) backup',
  "you(?:['’]ve| have| had)? (?:said|asked|told|wanted)", "you (?:did not|didn['’]t|do not|don['’]t|never) (?:want|ask|agree|say)", 'your (?:word|instruction|rule)s?',
].join('|')})\\b|(?:^|[^\\p{L}])(?:${[
  'đồng ý', 'cho phép', 'xin phép', 'trái luật', 'luật cấm', 'dị ứng', 'số điện thoại', 'luật sư', 'phạm luật', '(?:bị|sẽ|có thể) kiện', 'kiện (?:mình|tụi|chúng|ra|tụng)', 'bị phạt', 'trẻ con', 'trẻ em', 'con nít', 'em bé', 'riêng tư', '(?:thông tin|dữ liệu|ảnh) cá nhân', 'địa chỉ nhà', 'mật khẩu',
  '(?:bị|làm|để) lộ', 'lộ (?:ra|mật|thông|tên|địa|số)', 'rò rỉ', 'khiếu nại', 'phàn nàn', 'nguy hiểm', 'chưa thử', 'chưa kiểm tra', 'chưa sao lưu', 'không có bản sao', '(?:anh|chị|bạn|em|mình|đã) (?:đã |có |từng )?(?:dặn|nói|bảo|kêu)',
].join('|')})(?=$|[^\\p{L}])`, 'iu')
/** Beside these a question has words of its own. */
const HELPS = /^(?:shall|should|could|would|can|want)$/u
/** It speaks of what stood before it: "as soon as I start, they go out", "this deletes it". "The spare list after it" says only when. */
export const POINTS = /(?:^| )(?<!(?:^| )(?:after|before|sau|trước) )(?:it|they|them|these|those|nó|chúng|cái đó|cái này)(?= |$)|^(?:this|that)(?= )/u
/** Where to begin in [told] so that whoever hears the sentence [at] knows what its "they" is: two before it at most, or a tap would say the whole message. */
export function startOf(told: string[], at: number): number {
  let from = at
  while (from > 0 && at - from < 2 && POINTS.test(plain(told[from]!))) from--
  return from
}
/** What a tap on a row says: they have just read its topic, and hear the question alone, with the topic before it where it names nothing ("The
 *  new price page: Put it up tonight?"). Twenty words before they could answer was too many (chief-brain.md, open 2). Never `question` in its
 *  place: a yes to that may mean the opposite of the spoken one. "Okay?" and "Try it?" say nothing by themselves, and nobody is sent to the screen for the rest: with
 *  no topic they come with the sentence that says what it is about, by [does], what their yes would do. */
export function tappedSaid(spoken: string, topic = '', does = ''): string {
  const asks = questionOf(spoken)
  if (!asks || asks === spoken.trim()) return spoken
  // A yes without it would be one to something they were not told.
  const final = sentences(spoken).filter((one) => one !== asks && (NO_WAY_BACK.test(one) || WEIGHS.test(one)))
  if (!topic && content(asks).filter((word) => !HELPS.test(word)).length < 2) {
    const before = sentences(spoken).slice(0, sentences(spoken).lastIndexOf(asks)), its = new Set(content(does)), near = before.map((one) => content(one).filter((word) => its.has(word)).length), most = Math.max(...near)
    const from = startOf(before, most > 0 ? near.lastIndexOf(most) : before.length - 1)
    return [...before.filter((one, at) => at >= from || final.includes(one)), asks].join(' ')
  }
  if (final.length) return [...final, asks].join(' ')
  if (!topic || saysWhat(asks, topic)) return asks
  return `${topic.charAt(0).toUpperCase()}${topic.slice(1)}: ${asks}`
}

/** Whether the question at the end of [spoken] names two ways, "this, or that?", which no yes answers. "This, or not?" is one. */
export function namesTwoWays(spoken: string): boolean {
  const asks = questionOf(spoken) || spoken
  return /\b(?:or|hay|hoặc)\b/iu.test(asks) && !/\b(?:or|hay|hoặc)\s+(?:not|no|không|chưa|thôi)\b[^,]*\?$/iu.test(asks)
}

/** Why a bare yes or no is no answer, or undefined when it is one, or there are more ways than two. */
export const needsWays = (spoken: string, options: string[]): string | undefined => (options.length === 2 && namesTwoWays(spoken) ? 'it names two ways, so no yes answers it' : undefined)

/** An option without its yes or no, and without what is only told of it: "No, pear pies, which keep longer". */
const headOf = (option: string): string => option.replace(/^(?:yes|no|có|không|ừ|vâng|dạ|thôi)\s*[,:–-]\s*(?=\S)/iu, '').split(/\s*[:;,(–—]\s*/)[0]!.replace(/[.!?…]+$/, '')
/** Such an option is a no, or less of the same, and no way of its own. */
const IS_NO = /^(?:yes|no|có|không|nothing|none|neither|never|both|as|decline|reject|refuse|deny|discard|cancel|drop|cả hai|vẫn|cứ|từ chối|tạm|hủy|huỷ)(?= |$)|(?:^| )(?:just|only|else|chỉ|not yet|current|hiện tại|khác)(?= |$)/u
/** It says when, and not what. "On the hill" is a place. */
const WHEN = /^(?:after|before|until|when|while|once|during|next|later|now|today|tonight|tomorrow|soon|early|the (?:day|week|month|year) after|lúc|khi|sau|trước|rồi|ngay|hôm|mai|đợi|xong|sáng|trưa|chiều|tối|thứ|tháng|tuần)(?= |$)|^(?:(?:on|in|at|by|over|vào) )?(?:(?:the|this|that|next|another) )?(?:\d{1,2} ?(?:am|pm|giờ|h)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|morning|noon|afternoon|evening|night|midnight|day|time|week|weekend|month|year|spring|summer|autumn|winter|january|february|march|april|may|june|july|august|september|october|november|december|sáng|trưa|chiều|tối|thứ|tháng|tuần)(?= |$)/u
/** "We are done", "too early", "the label stays": why not, and no way. */
const IS_SAID = /(?:^| )(?:is|are|was|were|be|should|would|will|can|must|has|have|had|stays?|looks?|needs?|we|i|they|he|she|là|đã|sẽ|đang|nên|phải|cần)(?= |$)|^(?:too|fine|good|enough|still|maybe|better|quá|đủ|ổn|thế)(?= |$)/u
/** What sets each of two [options] apart, where they are two of a kind: "plum pies" and "pear pies", "use the drawing" and "use the photo". Of "put it up tonight" and any other thing to do,
 *  or to leave, or to do later, a no says enough: undefined. */
export function twoOfAKind(options: string[]): string[][] | undefined {
  const heads = options.map(headOf), each = heads.map(plain)
  if (each.length !== 2 || each.some((one) => !one || RESTS.test(one) || IS_NO.test(one) || IS_SAID.test(one))) return undefined
  const words = each.map((one) => one.split(' ')), does = heads.map((head) => startsDoing(head, tongueOf(head)))
  if (does[0] !== does[1] || (does[0] && words[0]![0] !== words[1]![0])) return undefined
  // By where the two part: "it up | tonight", "it up | after the sale".
  const from = words[0]!.findIndex((word, n) => word !== words[1]![n]), rest = words.map((all) => all.slice(from < 0 ? all.length : from).join(' '))
  if (rest.some((one) => !one || WHEN.test(one))) return undefined
  // "On the left" and "on the right" are told apart by words that mean little elsewhere.
  const said = each.map(content), own = said.map((all, n) => { const its = all.filter((word) => !said[1 - n]!.includes(word)); return its.length ? its : rest[n]!.split(' ').filter((word) => word.length > 2 && !words[1 - n]!.includes(word)) })
  return own.every((all) => all.length) ? own : undefined
}
/** Its question names one of two such ways, and a no to it would not say the other: "Go plum?" */
export function namesOneOfTwo(spoken: string, options: string[]): boolean {
  const asks = questionOf(spoken), own = asks && !namesTwoWays(spoken) ? twoOfAKind(options) : undefined, known = own && new Set([...content(asks), ...plain(asks).split(' ')])
  return own !== undefined && own.filter((words) => words.some((word) => known!.has(word))).length === 1
}

const TAIL = { en: /(?:,? because|, (?:which|since)) .*$/iu, vi: /(?:,? vì|, (?:do|cái này|loại này)) .*$/iu }
/** [d] as Chief's advice behind its question has it, without what they have just heard in that: "Go plum? I'd say pear pies, which keep longer: pear keeps longer." said its reason
 *  three times (2026-12-31). What they have not heard stays: "white, which costs forty euros more". */
export function unheard<D extends Pick<Decision, 'spoken' | 'options' | 'pick' | 'why'>>(d: D): D {
  // Each word but the smallest, as a "not" or a "more" is what is new in it.
  const isIn = (text: string, all: string): boolean => {
    const known = plain(all).split(' '), its = plain(text).split(' ').filter((word) => word && !SMALLEST.test(word)), isVi = tongueOf(text) === 'vi'
    return its.length > 0 && its.every((word) => known.some((one) => one === word || (!isVi && word.length > 3 && one.length > 3 && one.slice(0, 4) === word.slice(0, 4))))
  }
  // The reason itself says it as well, where it is short enough to be said (decide/advice.ts).
  const says = d.why.length <= 45 && wordsOf(d.why).length <= 6 ? `${d.spoken} ${d.why}` : d.spoken
  const short = d.options.map((option) => option.replace(TAIL[tongueOf(option)], (tail) => (isIn(tail.replace(/^,? \p{L}+/u, ''), says) ? '' : tail)))
  const options = new Set(short.map((one) => one.toLowerCase())).size === short.length ? short : d.options
  return { ...d, options, why: isIn(d.why, `${d.spoken} ${options[d.pick] ?? ''}`) ? '' : d.why }
}
const SMALLEST = /^(?:a|an|the|it|its|is|are|to|for|of|in|on|at|with|and|that|this|there|they|là|thì|cho|của|nó|được)$/u

const SMALL = 'one two three four five six seven eight nine'.split(' ')
const TEENS = 'ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const LARGE: Record<string, number> = { hundred: 100, thousand: 1_000, million: 1_000_000 }
const any = (words: string[]) => `(?:${words.join('|')})`
const AMOUNT = new RegExp(`\\b(?:(?:${any(SMALL)}|an?) (?=${any(Object.keys(LARGE))}\\b))?${any([...TEENS, ...TENS, ...Object.keys(LARGE)])}(?:[- ](?:and )?${any([...SMALL, ...TEENS, ...TENS, ...Object.keys(LARGE)])})*\\b`, 'gi')
const DIGITS = /\d+(?:[.,:]\d+)*/g

const IN_DIGITS: Record<string, string> = { một: '1', hai: '2', ba: '3', bốn: '4', năm: '5', sáu: '6', bảy: '7', tám: '8', chín: '9', mười: '10' }
/** Plain, and each number in it as digits: "the two oldest" is "the 2 oldest". Only to hold one against the other. */
export const withDigits = (text: string): string => plain(text).split(' ').map((word) => IN_DIGITS[word] ?? asDigits(word)).join(' ')
/** "nine" as 9 and "seventy" as 70; any other word as it is. */
export const asDigits = (word: string): string => {
  const value = SMALL.indexOf(word) + 1 || (TEENS.includes(word) ? TEENS.indexOf(word) + 10 : 0) || (TENS.includes(word) ? (TENS.indexOf(word) + 2) * 10 : 0)
  return value ? String(value) : word
}

const CLOCK = new RegExp(`\\b(${any([...SMALL, ...TEENS.slice(0, 3)])})[- ](?:oh[- ](${any(SMALL)})|(${any([...TEENS, ...TENS.slice(0, 4)])})(?:[- ](${any(SMALL)}))?)\\b`, 'gi')
const AT_HOUR = new RegExp(`\\b(?:at|by|before|until) (${any([...SMALL, ...TEENS.slice(0, 3)])})(?= *(?:$|[,.;!?]| (?:if|unless|only|and|or|on|today|tonight|tomorrow|in the|when|once)\\b))`, 'gi')
/** [said] without the times it says in words that [texts] have: "twelve forty" is 12:40 there, and not 52. */
export function withoutTimes(said: string, texts: string): string {
  const minutes = (hour: string, rest: number): number => (Number(hour) % 12) * 60 + rest, known = new Set([...texts.matchAll(/\b(\d{1,2})[:.h](\d{2})(?!\d)/g)].map(([, hour, rest]) => minutes(hour!, Number(rest))))
  return said.replace(CLOCK, (all, hour: string, ...rest: Array<string | undefined>) => (known.has(minutes(asDigits(hour.toLowerCase()), rest.slice(0, 3).reduce((sum, word) => sum + (word ? Number(asDigits(word.toLowerCase())) : 0), 0))) ? ' ' : all))
}

/** The times of day [text] names, in minutes: "12:40", "5 pm", "seven thirty", "at nine". One that does not say which half of the day it
 *  means has both. */
export function timesIn(text: string): number[][] {
  const both = (hour: number, minutes: number): number[] => (hour > 12 ? [hour * 60 + minutes] : [(hour % 12) * 60 + minutes, (hour % 12) * 60 + minutes + 720]), said = (word?: string): number => (word ? Number(asDigits(word.toLowerCase())) : 0)
  return [
    ...[...text.matchAll(/\b([01]?\d|2[0-3])[:h]([0-5]\d)\b(?! ?[ap]\.?m)/gi)].map(([, hour, minutes]) => both(Number(hour), Number(minutes))),
    ...[...text.matchAll(/\b(1[0-2]|[1-9])(?::([0-5]\d))? ?([ap])\.?m\b/gi)].map(([, hour, minutes, half]) => [(Number(hour) % 12) * 60 + Number(minutes ?? 0) + (half!.toLowerCase() === 'p' ? 720 : 0)]),
    ...[...text.matchAll(CLOCK)].map(([, hour, oh, tens, rest]) => both(said(hour), said(oh) + said(tens) + said(rest))),
    ...[...text.matchAll(AT_HOUR)].map(([, hour]) => both(said(hour), 0)),
  ]
}
/** The small numbers a text says in words, from two on, that are no part of a time or an amount: "seven times an hour". */
export const smallIn = (text: string): string[] => text.replace(CLOCK, ' ').replace(AT_HOUR, ' ').replace(AMOUNT, ' ').match(new RegExp(`\\b${any(SMALL.slice(1))}\\b`, 'gi')) ?? []

/** The amounts a text says in words, from ten on: "about seventy dollars" is 70. A smaller one may just be a count. */
export function amounts(text: string): number[] {
  return (text.match(AMOUNT) ?? []).map((said) => {
    let sum = 0, part = 0
    for (const word of said.toLowerCase().split(/[- ]+/)) {
      const value = SMALL.indexOf(word) + 1 || (TEENS.includes(word) ? TEENS.indexOf(word) + 10 : 0) || (TENS.includes(word) ? (TENS.indexOf(word) + 2) * 10 : 0)
      if (LARGE[word] === 100) part = (part || 1) * 100
      else if (LARGE[word]) { sum += (part || 1) * LARGE[word]; part = 0 } else part += value
    }
    return sum + part
  })
}

export const IN: Record<Tongue, string> = { en: 'English', vi: 'Vietnamese' }
const TESTS = /\b(?:tests?|checks?|specs?)\b[^.?!]*\b(?:pass(?:es|ed|ing)?|green|clean)\b/i

/** A question that stands alone has what it is about in it: "Buy both?" says nothing to who hears it out of nowhere. */
function saysWhat(spoken: string, topic: string): boolean {
  if (sentences(spoken).length > 1) return true
  const said = plain(spoken).split(' '), named = plain(topic).split(' ').filter((word) => word.length > 2 || /[^a-z\d]/.test(word))
  // One syllable of a Vietnamese name is in many others.
  const isIn = (word: string) => said.some((one) => (tongueOf(topic) === 'vi' ? one === word : one.slice(0, 4) === word.slice(0, 4)))
  return named.filter(isIn).length >= (tongueOf(topic) === 'vi' ? 2 : 1)
}

/** What a sentence is held to beside its own length. */
export interface Heard {
  /** A choice between two figures has to name both. */
  options?: string[]
  /** What the person wrote themselves, whose words are theirs to hear, and the language they write to this agent in. */
  theirs?: string
  tongue?: Tongue
  topic?: string
}
/** The language of what they wrote last, past an "ok" that is of any. Undefined when they wrote nothing that tells. */
export const theirTongue = (said: string[]): Tongue | undefined => said.filter((one) => wordsOf(one).length > 1).reduce<Tongue | undefined>((before, one) => languageOf(one) ?? before, undefined)

/** It asks whether not to do it: "Hold it?" got "Why not? Move forward with it.", and nobody knew which way that was (2026-12-29). */
const STAYS = /^(?:(?:so|and|then),? )?(?:(?:should|shall|can|may) (?:i|we|it|they) )?(?:hold|leave|skip|postpone|delay)\b|^(?:khoan|bỏ qua|để đó|hoãn)(?=\s)/iu
export const asksToLeave = (spoken: string): boolean => !namesTwoWays(spoken) && STAYS.test(questionOf(spoken))
/** How many ways a question names: "Here only, or wider?" stood for three (2026-12-30). */
const waysOf = (question: string, options: string[]): number => {
  // "For the fair, here or further?" names two, "For staff, guests, or press?" and "Free, 5, or 10 dollars?" three. In "bài này hay" nothing is chosen from.
  const bare = question.replace(/^[^,:]*:\s*/u, '').replace(/^(?:so|well|and|okay|ok|vậy|thế)\b,? /iu, ''), or = / (?:or|hay|hoặc)(?! (?:quá|lắm))(?= )/iu
  // "For Anna," is no way, and "On the door, the wall or the gate?" begins with one: the options tell.
  const lead = /, (?:or|hay|hoặc) /iu.test(bare) ? undefined : /^(?:for|in|at|on|with|to|cho|với|về|ở) ([^,]*), /iu.exec(bare), its = plain(options.join(' ')).split(' ')
  const isWay = lead && (new RegExp(`, ${/^\p{L}+/u.exec(lead[0])![0]} `, 'iu').test(bare) || / (?:both|all|everyone|everybody|none|neither|cả hai|tất cả|mọi người)\s*\?+$/iu.test(bare))
  const asks = lead && !isWay && !plain(lead[1]!).split(' ').some((word) => !/^(?:the|this|that|our|your|my|a|an)$/u.test(word) && its.includes(word)) ? bare.slice(lead[0].length) : bare
  return namesTwoWays(question) && or.test(` ${asks}`) ? asks.split(/,(?: (?:or|hay|hoặc|and|và)(?= ))?| (?:or|hay|hoặc|and|và)(?= )/iu).filter((way) => /[\p{L}\p{N}]/u.test(way)).length : 1
}
/** What the agent says of itself, and not Chief: "I can free two gigs", "Đọc nhãn cho em nhé?". "Shall I put it up?" is Chief's as well, "World War I" is none, and "ba em học sinh", "em Lan" and "trẻ em" are somebody. */
export const saysI = (spoken: string): boolean => /(?<!\b(?:[Ss]hall|[Ss]hould|[Cc]an|[Mm]ay|[Cc]ould|[Dd]o|[Ww]ill) )(?<!\b(?:War|Phase|Part|Act|Chapter|Level|Stage|Type|Class|Volume|Book) )\bI(?:['’](?:m|ve|ll|d))?\b(?! ?[.\d])|\b(?:[Mm]y|[Mm]yself)\b/u.test(spoken)
  || /(?<!\p{L})(?<!(?:[Tt]rẻ|[Cc]hị|[Aa]nh|[Cc]ác|[Đđ]àn|[Mm]ấy|[Nn]hững|[Nn]hóm|[Mm]ột|[Hh]ai|[Bb]a|[Bb]ốn|[Nn]ăm|[Ss]áu|[Bb]ảy|[Tt]ám|[Cc]hín|[Mm]ười) )(?:[Ee]m|[Tt]ôi)(?!\p{L})(?! (?:bé|nhỏ|trai|gái|dash|học sinh)(?!\p{L}))(?! \p{Lu})/u.test(spoken.normalize('NFC'))
export const SAYS_I = 'it says "I" for the agent: Chief says it'
/** Why nobody would say it so, or undefined when a person would. */
export function stiff(spoken: string, { options = [], theirs = '', tongue, topic }: Heard = {}): string | undefined {
  const most = MOST[tongue ?? tongueOf(spoken)]
  if (tongue && wrongTongue(spoken, tongue)) return `it is not in ${IN[tongue]}, which they write to this agent in`
  const asked = tongueOf(questionOf(spoken) || spoken)
  if (sentences(spoken).some((one) => isOtherPart(one, asked))) return 'it is in two languages'
  if (topic && !saysWhat(spoken, topic)) return 'it does not say what it is about'
  const count = wordsOf(spoken).length, asks = wordsOf(questionOf(spoken)).length
  const figures = (text: string) => (text.match(DIGITS) ?? []).length + amounts(text).length
  if (spoken.length > most.letters) return `it is ${spoken.length} letters long, ${most.letters} at most`
  if (count > most.words) return `it is ${count} words long, ${most.words} at most`
  const room = namesTwoWays(spoken) ? most.both : most.asks
  if (asks > room) return `its question has ${asks} words, ${room} at most`
  if (options.filter((o) => figures(o) > 0).length < 2 && sentences(spoken).some((one) => figures(one) > 1)) return 'two figures are in one sentence'
  if (TESTS.test(spoken)) return 'it tells of tests'
  const ways = waysOf(questionOf(spoken), options)
  if (ways > 1 && ways < options.length && !options.some((o) => /^(?:yes|no|có|không)(?=\s*[,.:;–-]|$)/iu.test(o))) return `it names ${ways} of ${options.length} ways: name all of them, or ask which and name none`
  if (namesOneOfTwo(spoken, options)) return 'it names one of two ways, and a no does not say the other: name both, with an "or" between them'
  if (asksToLeave(spoken)) return 'a yes to it would leave things as they are: ask whether to do it'
  const [built] = [spoken, spoken.toLowerCase()].flatMap((text) => buildersWords(text, theirs))
  // The last of all: who hears this has no other fault in it.
  return built ? `"${built}" is a word for those who build it` : saysI(spoken) ? SAYS_I : undefined
}

const same = (from: string, to: string) => (from[0] === from[0]!.toUpperCase() ? to[0]!.toUpperCase() + to.slice(1) : to)
/** Before a stop these are said in full: "I know what it is." */
const GOES_ON = '(?= [\\p{L}\\p{N}])'
const SHORT: Array<[RegExp, (all: string, word: string) => string]> = [
  [/\b(?:can not|cannot)\b/gi, (all) => same(all, 'can\'t')],
  [/\bwill not\b/gi, (all) => same(all, 'won\'t')],
  [/\b(do|does|did|is|are|was|were|has|have|had|would|should|could) not\b/gi, (_, word) => `${word}n't`],
  [new RegExp(`\\b(it|that|there|what|who|here) is${GOES_ON}`, 'giu'), (_, word) => `${word}'s`],
  [new RegExp(`\\b(you|we|they) are${GOES_ON}`, 'giu'), (_, word) => `${word}'re`],
  [new RegExp(`\\b(I|you|we|they|it) will${GOES_ON}`, 'giu'), (_, word) => `${word}'ll`],
]
/** [spoken] with "it is" as people say it. */
export const asSaid = (spoken: string): string => SHORT.reduce((text, [from, to]) => text.replace(from, to), spoken.replace(/\s+/g, ' ').trim())

/** How it is said: as the look says, but a loss is never cheerful. */
export function toneOf(a: Pick<Answer, 'need' | 'kind' | 'tone'>): Tone {
  if (['forbidden', 'circles', 'loss', 'stands'].includes(a.need)) return 'concerned'
  return TONES.find((tone) => tone === a.tone) ?? (a.kind === 'ship' ? 'cheerful' : 'curious')
}

/** The person as a model tells of them, and as it is said to them. */
const PERSON = '(?:the|this) (?:person|user|owner)'
const YOURS: Array<[RegExp, string]> = [
  [new RegExp(`\\b${PERSON}['’]s\\b`, 'giu'), 'your'],
  [new RegExp(`\\b${PERSON} (?:is|['’]s)\\b`, 'giu'), 'you are'], [new RegExp(`\\b${PERSON} was\\b`, 'giu'), 'you were'], [new RegExp(`\\b${PERSON} has\\b`, 'giu'), 'you have'],
  [new RegExp(`\\b${PERSON} does(n['’]t)?\\b`, 'giu'), 'you do$1'],
  [new RegExp(`\\b${PERSON} (want|need|decide|own|pay|choose|know|say|ask|expect|plan|care|see|use|prefer|like|get|give|hold|keep|make|take|work|write)s\\b`, 'giu'), 'you $1'],
  [new RegExp(`\\b${PERSON}\\b`, 'giu'), 'you'],
]
/** Once it speaks of the person, so does what follows in it. */
const THEN: Array<[RegExp, string]> = [
  [/\bthey are\b|\bthey['’]re\b/giu, 'you are'], [/\bthemsel(?:ves|f)\b/giu, 'yourself'], [/\btheirs\b/giu, 'yours'], [/\btheir\b/giu, 'your'], [/\b(?:they|them)\b/giu, 'you'],
]
/** [said] as it is said to the person: "the person has the key to their shed" is "you have the key to your shed". */
export function toYou(said: string): string {
  const to = (text: string, all: Array<[RegExp, string]>) => all.reduce((so, [from, word]) => so.replace(from, word), text)
  const once = to(said, YOURS)
  const text = asSaid(once === said ? said : to(once, THEN))
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** "They must decide", with nobody named before it, is the person or it is customers: "They were overcharged". Who hears it
 *  cannot tell either. Undefined where it says whom it means. */
const NO_PEOPLE = 'is|was|has|does|this|its|less|yours|always|perhaps|sometimes|unless|across|besides|needs|wants|asks|says|decides|gets|goes|looks|works|makes|waits|takes|stops|starts|stays|runs|costs|breaks|keeps|gives|shows|helps|matters|means|comes|expires|stands|holds|lets|uses|depends|seems|fixes|saves|changes'
const NAMED = new RegExp(`\\b(?:people|everyone|everybody|both|others|(?!(?:${NO_PEOPLE})\\b)\\p{L}{3,}(?<!['’]|s)s)\\b`, 'iu')
function whoAreThey(text: string): string | undefined {
  const at = text.search(/\b(?:they|them|their|theirs|themselves)\b/iu)
  if (at < 0) return undefined
  return NAMED.test(text.slice(0, at)) ? undefined : text.slice(at)
}

const WHY_LETTERS = 90
export const COMPUTERS = /https?:|[`*|{}<>[\]_#]|\b[a-z]:\\|\b\w{2,}[\\/]\w{2,}|\b\w+\.(?:ts|tsx|js|py|c|h|md|json|dart|go|rs|sh|ya?ml)\b|\bd\d+\b|\b(?:PRs?|pull requests?|issues?|tickets?|commits?) (?:number )?\d+|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{6,}\b/i
/** The reasons of code, where no look gave one that can be said: by what it needs them for, and for a pick. */
const REASONS: Record<Tongue, Record<Answer['need'] | 'pick' | 'between', string>> = {
  en: {
    choice: 'It\'s your call, and the work depends on it.', hands: 'Only you can do this part.', forbidden: 'You\'d asked for it not to be done.', circles: 'It does the same again and again, and gets nowhere.',
    loss: 'Something is being lost, and only you can settle that.', stands: 'Nothing will start it again by itself.', none: 'It\'s your call.', pick: 'It looks like the better way to me.', between: 'Two agents are in each other\'s way, and only you can say who goes on.',
  },
  vi: {
    choice: 'Việc này phải do mình quyết, và công việc đang chờ.', hands: 'Phần này chỉ có mình làm được.', forbidden: 'Đã dặn là không làm việc này.', circles: 'Nó cứ làm đi làm lại mà không tới đâu.',
    loss: 'Đang mất mát thật, và chỉ mình mới giải quyết được.', stands: 'Không có gì tự chạy tiếp được nữa.', none: 'Việc này phải do mình quyết.', pick: 'Cách này nghe hợp lý hơn.', between: 'Hai bên đang vướng nhau, chỉ mình mới nói được bên nào làm tiếp.',
  },
}
/** [text] without what follows its first thoughts, while it is too long. Never cut before a "but": what matters comes after it. */
function firstThoughts(text: string): string {
  const parts = text.split(/(\s*[;—–]\s*|,\s+(?=(?:and|so|which|while|và|nên|còn)\s))/u)
  while (parts.length > 2 && parts.join('').length > WHY_LETTERS) parts.splice(-2)
  return parts.join('').replace(/[\s,;:—–]+$/u, '')
}
/** The first of [said] that can be said aloud as a reason: one sentence to them, short, in their language, with nothing in it
 *  that only a computer calls so. With none, code's own for what it is. */
export function reasonOf(said: Array<string | undefined>, is: Answer['need'] | 'pick' | 'between', tongue: Tongue = 'en'): string {
  for (const one of said) {
    const all = sentences(toYou((one ?? '').replace(/\s+/g, ' ').trim())).filter(Boolean)
    const text = [all.join(' '), all[0] ?? '', firstThoughts(all[0] ?? '')].find((some) => some.length <= WHY_LETTERS) ?? ''
    if (wordsOf(text).length < 3 || text.endsWith('?') || COMPUTERS.test(text) || wrongTongue(text, tongue) || whoAreThey(text) !== undefined) continue
    return /[.!…]$/u.test(text) ? text : `${text}.`
  }
  return REASONS[tongue][is]
}

const NO_NAME = /https?:|[`*|{}<>[\]_#?]|\b[a-z]:\\|\b\w+[\\/]\w+|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{6,}\b|\bd\d+\b/i
/** [said] as the name of a choice, tidied; undefined for what is none: one word, a sentence, an id. */
export function topicOf(said: string | undefined): string | undefined {
  const text = (said ?? '').replace(/\s+/g, ' ').replace(/(\S+ \S+.*?)(?: [-–—:] |: ).*$/, '$1').replace(/^["'“”‘’ ]+|["'“”‘’ .,;:!]+$/g, '').replace(/^(?:decision (?:on|about)|about) (?=\S)/i, '').replace(/^(?:the|an?) (?=\S)/i, '')
  const count = wordsOf(text).length
  if (count < 2 || count > MOST[tongueOf(text)].topic || text.length > TOPIC_LETTERS || NO_NAME.test(text)) return undefined
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const ASKING = new Set(('a an the and or but of to in on at for from by with as is are was were be been it its this that these those there here has have had do does did not no yes can could will would should may might must shall which what who when where why how if '
  + 'we you i they he she them our your my me us now still only just then than so all any some one both either instead before after until tonight today tomorrow keep put use make take go get let want need say add build change choose create cut decide delete drop fix give merge move '
  + 'open pick publish push release remove run send set ship show start stop tell try turn wait write leave allow approve pay buy live right valid new up down off out over away back all more').split(' '))
const bare = (word: string): string => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''), low = (word: string): string => word.toLowerCase()
const namesIn = (text: string): string[] => wordsOf(text.replace(/["'“”‘’`*]/g, ''))
/** What is done with a thing in [text]: the word that stands right before "the", "my" or "these", and is no thing itself ("give the shop its key"). */
const doneIn = (text: string): Set<string> => { const raw = namesIn(text), words = raw.map((word) => low(bare(word))); return new Set(words.filter((word, i) => word && !/[.,;:!?]$/.test(raw[i]!) && BEFORE_A_THING.has(words[i + 1] ?? '') && !BEFORE_A_THING.has(word) && !BEFORE_A_THING.has(words[i - 1] ?? ''))) }
/** The first words of [text] that name something. The thing it speaks of is behind "the", "my" or "these", and what is done with it stands before that. */
function thingIn(text: string): string | undefined {
  const raw = namesIn(text), words = raw.map(bare)
  const isName = (word: string | undefined): boolean => word !== undefined && word.length > 1 && !ASKING.has(low(word)) && !BEFORE_A_THING.has(low(word)) && !AFTER_A_THING.has(low(word)) && !/^\d/.test(word)
  /** What begins there, up to a word that names nothing, or a comma. */
  const from = (at: number): string => {
    const end = words.findIndex((word, i) => i > at && (ASKING.has(low(word)) || BEFORE_A_THING.has(low(word)) || AFTER_A_THING.has(low(word)))), cut = raw.findIndex((word, i) => i >= at && /[,.;:!?]$/.test(word))
    const named = words.slice(at, Math.min(end < 0 ? words.length : end, cut < 0 ? words.length : cut + 1)).slice(0, 3)
    while (named.length > 1 && named.join(' ').length > TOPIC_LETTERS) named.pop()
    return named.join(' ').charAt(0).toUpperCase() + named.join(' ').slice(1)
  }
  const which = /^(?:which|what)$/i.test(words[0] ?? '') && isName(words[1]) ? 1 : -1, behind = words.findIndex((word, i) => {
    // "The new checkout" is the checkout, and "the last of the photos" the photos.
    let at = i - 1
    while (at > 0 && /^(?:new|old|last|first|next|other|same|whole|right|live)$/i.test(words[at]!)) at--
    return at >= 0 && BEFORE_A_THING.has(low(words[at]!)) && isName(word)
  })
  const at = which > 0 ? which : behind > 0 ? behind : words.findIndex((word, i) => isName(word) && !(DOES_VI.has(low(word)) && i <= 2 && words.length > 2))
  return at < 0 ? undefined : from(at)
}
/** What a decision is about when nobody named it: of its question, or of what is said. */
export const topicFrom = ({ question, spoken }: Pick<Decision, 'question' | 'spoken'>): string | undefined => thingIn(question) ?? thingIn(spoken)
/** What [d] is called, whoever named it; [name]: its agent's. */
export const topicFor = (d: Pick<Decision, 'topic' | 'question' | 'spoken'>, name: string): string => d.topic ?? topicFrom(d) ?? `${name || 'One agent'}'s question`

/** The first of [said] that no other open decision has, so "the phone prices" is one of them. With all taken, its agent's
 *  [name] is put to it; with none said, code names it. */
export function ownTopic(said: Array<string | undefined>, d: Pick<Decision, 'question' | 'spoken'>, taken: string[], name: string): string {
  const has = new Set(taken.map(plain))
  const asks = wordsOf(plain(`${d.question} ${d.spoken}`)), done = doneIn(`${d.question} ${d.spoken}`)
  /** Without what is done with it: "Hang lamp" is the lamp, and "hang up" is nothing. */
  const thing = (one: string): string[] => {
    const words = one.split(' '), at = words.findIndex((word) => !done.has(low(word)))
    const left = at < 0 ? [] : words.slice(at)
    return left.some((word) => !ASKING.has(low(word)) && !done.has(low(word)) && !/^(?:it|them|ahead|on|first|again)$/i.test(word)) ? [left.join(' ').charAt(0).toUpperCase() + left.join(' ').slice(1)] : []
  }
  const several = said.flatMap((one) => topicOf(one) ?? []).flatMap(thing)
  // One word is a name as well, where it is a thing in the question: "Lamp".
  const named = several.length ? several : said.flatMap((one) => { const word = plain((one ?? '').replace(/^\s*(?:the|an?) (?=\S)/i, '')); return /^\p{L}{3,}$/u.test(word) && asks.includes(word) && !ASKING.has(word) && !done.has(word) && !DOES_VI.has(word) ? [word.charAt(0).toUpperCase() + word.slice(1)] : [] })
  const free = named.find((one) => !has.has(plain(one)))
  if (free) return free
  const first = named[0] ?? topicFor(d, name)
  if (!has.has(plain(first))) return first
  const more = [name.split(' ')[0]!, name, ...Array.from({ length: 50 }, (_, i) => String(i + 2))].find((one) => one && !has.has(plain(`${first} ${one}`)))
  return `${first}, ${more}`
}

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
/** A day that is named, whichever it is. */
const DAYS = new RegExp(`\\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\\b|\\b(?:mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)\\b(?!['’])|\\btomorrow\\b|\\bnext (?:week|month|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\\b|\\bthe day after tomorrow\\b|(?<!\\d)\\d{4}-\\d{2}-\\d{2}(?!\\d)|\\b${MONTH}\\.? \\d{1,2}(?:st|nd|rd|th)?\\b(?!:)|\\b\\d{1,2}(?:st|nd|rd|th)? ${MONTH}\\b|\\b\\d{1,2}/\\d{1,2}\\b|ngày (?:mai|mốt|kia|\\d{1,2}(?:/\\d{1,2}| tháng \\d{1,2})?)|(?<=(?:sáng|trưa|chiều|tối|đêm|giờ|\\d{2}) )mai(?!\\p{L})|(?:tuần|tháng) (?:sau|tới)|thứ (?:hai|ba|tư|năm|sáu|bảy)|chủ nhật`, 'giu')
/** A day is named in it. */
export const namesDay = (text: string): boolean => (text.match(DAYS) ?? []).length > 0
/** The dots of "5:30 p.m." end no sentence: "by 5:30 p.m. today" was cut in two there, and the time was in neither with what it is for (2026-12-31). */
export const withoutDots = (text: string): string => text.replace(/(?<=\d\s?)([apAP])\.\s?[mM]\b\.?(\s+(?!(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|Today|Tomorrow|Tonight)\p{Lu})?/gu, (_, half: string, next = '') => `${half}m${next && `.${next}`}`)
const CLOCKS = /(?<![\p{L}\d.:]|(?:in|within|trong|sau) )\d{1,2}(?:(?:[:h]| giờ )\d{2}(?!\d)(?:\s*(?:[ap]m|sáng|trưa|chiều|tối|đêm|khuya)(?!\p{L}))?|\s*(?:[ap]m|o['’]clock|h|giờ(?: rưỡi)?)(?!\p{L}| nữa| đồng hồ)(?:\s*(?:sáng|trưa|chiều|tối|đêm|khuya)(?!\p{L}))?)|(?<!\p{L})(?:within|trong)(?: the next)? \d+ (?:minutes?|hours?|phút|giờ|tiếng)/giu
/** The time at [from] to [to] of [text] with its day: what stands right with it, "12:41 am on Friday, January 1". Other days of [text] come [BESIDE] it, as nobody can tell whether they are its own. */
export function withDay(text: string, from: number, to: number, days = daysIn(text)): string {
  const its: typeof days = [], parts: string[] = []
  // "On Monday morning at 8 am", "at 9 am this Saturday".
  for (let end = to, next, between; (next = days.find((one) => one.index >= end && !its.includes(one))) && (between = BEHIND.exec(text.slice(end, next.index))); end = next.end) { its.push(next); parts.push(between[1] ?? '') }
  for (let start = from, next, between; (next = days.findLast((one) => one.end <= start && !its.includes(one))) && (between = BEFORE_IT.exec(text.slice(next.end, start))); start = next.index) { its.push(next); parts.push(between[1] ?? '') }
  const beside = days.filter((one) => !its.includes(one)), time = [text.slice(from, to), ...parts.filter(Boolean), ...its.map(({ day }) => day)].join(' ')
  return its.length || !beside.length ? time : `${time}${BESIDE}${beside.map(({ day }) => day).join(' ')}`
}
const PART_OF_DAY = '(?:morning|noon|afternoon|evening|night|sáng|trưa|chiều|tối|đêm)'
/** What may stand between a clock and its day, behind it and before it. */
const BEHIND = new RegExp(`^[\\s,(]*(?:(?:on|of|vào|this|the)\\s+)*(?:(${PART_OF_DAY})\\s+)?$`, 'iu'), BEFORE_IT = new RegExp(`^[\\s,]*(?:(${PART_OF_DAY})[\\s,]+)?(?:(?:at|by|before|around|about|lúc|trước|vào)\\s+)*$`, 'iu')
/** Every day that [text] names, and where. */
const daysIn = (text: string): Array<{ day: string; index: number; end: number }> => [...text.matchAll(DAYS)].map(({ 0: day, index }) => ({ day, index, end: index + day.length }))
/** [said], a time that a look copied out of [line], with the day that stands with it there: the clock alone had come of "12:41 am on January 1". */
export function inItsLine(said: string, line: string): string {
  const text = withoutDots(line.normalize('NFC')), its = withoutDots(said.normalize('NFC')), clock = new RegExp(CLOCKS.source, 'iu').exec(its)?.[0], at = clock ? placeOf(clock, text) : -1
  if (at < 0 || namesDay(its)) return its
  const [found = ''] = withDay(text, at, at + clock!.length).split(BESIDE)
  return `${its}${found.slice(clock!.length)}`
}
/** Where [clock] stands in [text] by itself, "2:30 pm" and not "12:30 pm": as a last moment, where it stands there more than once. */
function placeOf(clock: string, text: string): number {
  const all: number[] = [], low = text.toLowerCase()
  for (let at = low.indexOf(clock.toLowerCase()); at >= 0; at = low.indexOf(clock.toLowerCase(), at + 1)) if (!/[\d:.]/.test(low[at - 1] ?? '')) all.push(at)
  return all.find((at) => LAST.test(text.slice(Math.max(0, at - 60), at))) ?? all[0] ?? -1
}
/** Every time of the day that [text] names, each with its day ([withDay]). "It needs 3 giờ" is a length. */
export function clocksIn(text: string): string[] {
  const said = withoutDots(text.normalize('NFC')), days = daysIn(said)
  return [...said.matchAll(CLOCKS)].filter(({ 0: time, index }) => !/^(?:within|trong)/iu.test(time) && (!/^\d{1,2}\s*(?:h|giờ(?: rưỡi)?)$/iu.test(time) || /(?:lúc|trước|đến|tới|vào|hạn) $/iu.test(said.slice(0, index)))).map(({ 0: time, index }) => withDay(said, index, index + time.length, days))
}
/**
 * The times that [text] names as a last moment, each with its day, "5:30 pm Friday": one right behind "by", "before" or "deadline", as the answer to "when is it needed?", or alone. "The
 * run at 13:05 was red" and "it needs two hours before it can go out" name none.
 */
export function lastTimesIn(text: string): string[] {
  const said = withoutDots(text.normalize('NFC')), days = daysIn(said)
  const all = [...said.matchAll(CLOCKS)], isLast = all.map(({ 0: time, index }) => /^(?:within|trong)/iu.test(time) || LAST.test(said.slice(Math.max(0, index - 60), index)) || (said.slice(0, index).trim() === '' && /^(?:,? (?:today|tonight|tomorrow|\p{L}+day|hôm nay|ngày mai|mai))?[.\s]*$/iu.test(said.slice(index + time.length))) || /^(?:,? (?:today|tonight|hôm nay))?,? at the latest/iu.test(said.slice(index + time.length)))
  // "By 5 pm or 6 pm" are two.
  return all.filter(({ index }, i) => isLast[i] || (i > 0 && isLast[i - 1] && /^\s*(?:or|and|hoặc|hay|và)\s*$/iu.test(said.slice(all[i - 1]!.index + all[i - 1]![0].length, index)))).map(({ 0: time, index }) => withDay(said, index, index + time.length, days))
}
const LAST = /(?:(?<!\p{L})(?:by|before|until|till|(?:closes?|ends?|expires?|shuts?)(?: at)?|(?:đóng cửa|hết hạn)(?: lúc)?|đến|tới|no later than|due(?: at)?|trước|trễ nhất|chậm nhất|hạn(?: chót| cuối)?(?: trả lời)?|deadline)(?: (?:is|là|vào))*|(?:needed|need it|by when|deadline|until when|due|khi nào cần|cần khi nào|hạn)[^?]{0,40}\?|(?<!\p{L})when (?:is|do|does|must|should)[^?]{0,40}(?:needed|need|due|decide|answer)[^?]{0,20}\?|khi nào[^?]{0,20}cần[^?]{0,20}\?)[:\s]*(?:(?:about|around|lúc|khoảng|\p{L}+day|today|tomorrow|tonight|at|hôm nay)[,\s]+){0,3}$/iu
/** What the call that says it shorter is told. */
export function sayText({ decision: d, why, asked, tongue = tongueOf(d.spoken) }: { decision: Pick<Decision, 'question' | 'options' | 'facts' | 'spoken'>; why: string; asked?: string; tongue?: Tongue }): string {
  return [
    `The choice: ${d.question}`,
    `The options:\n${d.options.map((o, i) => `${i}: ${o}`).join('\n')}`,
    ...(d.facts.length ? [`Known of it, for when they ask:\n${d.facts.map((f) => `- ${f}`).join('\n')}`] : []),
    ...(asked ? [`The agent's message it came from:\n${asked}`] : []),
    `The words so far: "${d.spoken}"\nThey do not do: ${why}.\nSay it in ${IN[tongue]}.`,
  ].join('\n\n')
}

/** What it said, or undefined when nothing can be read. */
export function readSaid(text: string): { spoken: string; yes?: number; no?: number } | undefined {
  const said = jsonIn(text)
  if (typeof said?.spoken !== 'string' || !said.spoken.trim()) return undefined
  return { spoken: asSaid(said.spoken.replace(/^\s*\[\w+\]\s*/, '')), ...(Number.isInteger(said.yes) && { yes: said.yes as number }), ...(Number.isInteger(said.no) && { no: said.no as number }) }
}
