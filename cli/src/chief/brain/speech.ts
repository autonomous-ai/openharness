/**
 * What Chief may say aloud, and in which language. Whether an agent took the person's words is said here, from what the
 * delivery answered; a sentence of the model's that says so is taken out (it once said "I'm sending PM the go-ahead" with
 * no tool to send with).
 */
import { plain } from './decisions.js'

export type Tongue = 'en' | 'vi'

/** What came of words for one agent, with the name the person knows it by. */
export interface Told { who: string; ok: boolean; held?: boolean; reason?: string; name?: true }

const VIETNAMESE = /[ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ]/iu
/** Said without a mark in both languages, or in neither: the last language goes on. */
const EITHER = /^(?:ok|okay|oke|yes|no|chief|hey|hello|hi)$/

/** The language of [text], or [before] when the words are of both. */
export function tongueOf(text: string, before: Tongue = 'en'): Tongue {
  const said = text.normalize('NFC')
  if (VIETNAMESE.test(said)) return 'vi'
  return plain(said).split(' ').every((word) => !word || EITHER.test(word)) ? before : 'en'
}

/** 16 s is the longest clip the Pro has room for, and a voice slows down on numbers. */
const SECONDS = 14
/** Letters a second: measured on the Pro's voice, English and Vietnamese alike within a tenth. */
const LETTERS_A_SECOND = 15
export const MOST_LETTERS = SECONDS * LETTERS_A_SECOND

const sentences = (text: string): string[] => text.match(/[^.!?…]+(?:[.!?…]+(?=\s|$)|[.!?…]+(?=\S)[^.!?…]*)*[.!?…]*/gu)?.map((one) => one.trim()).filter(Boolean) ?? []

/** [text] as it can be said: no marks, no links, no ids, whole sentences, no longer than a clip. */
export function sayable(text: string, most = MOST_LETTERS): string {
  const bare = text
    .replace(/```[^]*?(?:```|$)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '')
    .replace(/[*_`#>|~]+/g, '')
    .replace(/\s*\((?:d\d+|#\d+)\)|\bd\d+\b[:,]?\s?/g, ' ')
    .replace(/\s+/g, ' ').replace(/ (?=[.,!?;:](?:\s|$))/g, '').trim()
  if (bare.length <= most) return bare
  let kept = ''
  for (const one of sentences(bare)) {
    if (kept.length + one.length + 1 > most) break
    kept = kept ? `${kept} ${one}` : one
  }
  return kept || `${bare.slice(0, most - 1).replace(/\s+\S*$/, '')}…`
}

const DID = '(?:sen[dt]|sending|told|tell|telling|pass(?:ed|ing)?|let(?:ting)?|relay(?:ed|ing)?|forward(?:ed|ing)?|notif(?:y|ied|ying)|inform(?:ed|ing)?|deliver(?:ed|ing)?|messag(?:e|ed|ing)|instruct(?:ed|ing)?|record(?:ed|ing)?|answer(?:ed|ing)?|repl(?:y|ied|ying))'
const LEAD = '^(?:(?:ok(?:ay)?|sure|got it|right|alright|great|perfect|yes|yep|fine|understood|will do|dạ|vâng|rồi|được|được rồi)[,.!; –-]+)*'
/** "I've told Site", "Sending it now", "It's on its way", "Done": that words went to an agent. "I told you" is not. */
const CLAIMS = [
  new RegExp(`${LEAD}(?:i|we)(?:['’](?:ve|m|ll|re)| have| am| will| are|['’]d| just| already| now)*\\s+(?:just |now |already |gone ahead and |going to )*${DID}\\b(?!\\s+(?:you|me)\\b)`, 'iu'),
  new RegExp(`${LEAD}(?:it|that|this|they|the (?:message|answer|decision|word|order)|your (?:message|answer|decision|word|order|call)|message|answer)?(?:['’]s|['’]ve| is| has| have| was| are)?(?: now| just| been| already)*\\s*(?:sent|sending|told|passed (?:on|along)|delivered|relayed|forwarded|notified|informed|on (?:its|the|their) way|recorded|noted)\\b(?!\\s+(?:you|me)\\b)`, 'iu'),
  new RegExp(`${LEAD}(?:all )?done\\b[.!, ]*`, 'iu'),
  /^(?:will do|on it|consider it done)\b/iu,
  /^[\p{Lu}][\p{L}\p{N} '’-]{0,40}? (?:has|have|had) (?:now |just |already )?(?:been (?:told|notified|informed|given)|got (?:it|your)|received (?:it|your))\b/u,
  /^[\p{Lu}][\p{L}\p{N} '’-]{0,40}? (?:now )?(?:has|have|got|knows|know) (?:now )?(?:your|the) (?:answer|message|word|order|decision|call|go-ahead)\b/u,
  new RegExp(`${LEAD}(?:(?:em|tôi|mình|chief|tớ)\\s+)?(?:đã|vừa|đang|sẽ|mới|vừa mới)\\s+(?:gửi|báo|nhắn|chuyển|truyền|thông báo|nói với|bảo|trả lời)`, 'iu'),
  new RegExp(`${LEAD}(?:gửi|báo|nhắn|chuyển)\\s+(?:rồi|xong|đi rồi)`, 'iu'),
  new RegExp(`${LEAD}xong(?: rồi)?\\s*(?:[.!,]|$)`, 'iu'),
]

/** [text] without the sentences that say something was sent, and whether there were any. */
export function withoutClaims(text: string): { text: string; claimed: boolean } {
  const all = sentences(text)
  const kept = all.filter((one) => !CLAIMS.some((claim) => claim.test(one)))
  return { text: kept.join(' '), claimed: kept.length < all.length }
}

const list = (names: string[], and: string): string => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${and} ${names.at(-1)}`
const some = (names: string[], and: string, others: (n: number) => string): string =>
  names.length <= 3 ? list(names, and) : `${names.slice(0, 2).join(', ')} ${and} ${others(names.length - 2)}`

/** What became of what the person decided or ordered in this turn. "Sent" is said of what an agent took, and of nothing else. */
export function outcomeSaid(told: Told[], tongue: Tongue): string {
  const names = (of: Told[]): string[] => [...new Set(of.map((one) => one.who))]
  const took = names(told.filter((one) => one.ok && !one.held))
  const held = names(told.filter((one) => one.ok && one.held))
  const not = told.filter((one) => !one.ok)
  const failed = names(not)
  // Who took it goes without saying when it was their question that was just answered. An order may have gone to the wrong one.
  const only = held.length === 0 && failed.length === 0 && !told.some((one) => one.name)
  const out: string[] = []
  if (tongue === 'vi') {
    const nhom = (all: string[]) => some(all, 'và', (n) => `${n} agent khác`)
    if (took.length) out.push(only ? (took.length === 1 ? 'Đã gửi.' : took.length === 2 ? 'Đã gửi cả hai.' : `Đã gửi cả ${took.length}.`) : `Đã gửi cho ${nhom(took)}.`)
    if (held.length) out.push(`${nhom(held)} đang bận, làm xong sẽ nhận được.`)
    if (failed.length) out.push(`Chưa gửi được cho ${nhom(failed)}.`)
    return out.join(' ')
  }
  const them = (all: string[]) => some(all, 'and', (n) => `${n} others`)
  if (took.length) out.push(only ? (took.length === 1 ? 'Sent.' : took.length === 2 ? 'Sent to both.' : `Sent to all ${took.length}.`) : `Sent to ${them(took)}.`)
  if (held.length) out.push(`${them(held)} ${held.length === 1 ? 'is' : 'are'} busy, and ${held.length === 1 ? 'gets' : 'get'} it when ${held.length === 1 ? 'it finishes' : 'they finish'}.`)
  if (failed.length) {
    const why = failed.length === 1 ? sayable(not[0].reason ?? '', 120) : ''
    out.push(`That did not reach ${them(failed)}.${why ? ` ${/[.!?]$/.test(why) ? why : `${why}.`}` : ''}`)
  }
  return out.join(' ')
}

/** What is said when there is no answer to give. */
export const SAID = {
  nothing: { en: 'Nothing needs you right now.', vi: 'Hiện không có gì cần quyết.' },
  noMore: { en: 'That was all.', vi: 'Hết rồi.' },
  later: { en: 'Later, then.', vi: 'Để sau vậy.' },
  sorry: { en: 'Say that once more?', vi: 'Nói lại giúp nhé?' },
  okay: { en: 'Okay.', vi: 'Rồi nhé.' },
  unsent: { en: 'That is not sent yet. Say it once more?', vi: 'Chưa gửi được gì. Nói lại giúp nhé?' },
  down: { en: 'I cannot think right now. Try again in a minute.', vi: 'Giờ chưa trả lời được. Thử lại sau một phút nhé.' },
  missing: { en: 'I need Claude Code on this computer to answer.', vi: 'Máy này cần có Claude Code thì mới trả lời được.' },
} as const satisfies Record<string, Record<Tongue, string>>

const ASKS_VIEW = [
  /\bwhat (?:would you|should (?:i|we)|(?:do|did) you (?:think|recommend|suggest|prefer|advise|say|reckon|make of))\b/i, /\b(?:which|how) (?:one |option )?(?:would|do|should) (?:you|i|we)\b/i,
  /\byour (?:own )?(?:pick|choice|call|view|opinion|advice|take|recommendation|suggestion|thoughts?|gut|preference)\b/i,
  /\byou(?:['’]d| would)? (?:think|recommend|suggest|prefer|advise|pick|choose|go with)\b/i, /\b(?:any|a) (?:advice|recommendation|suggestion|thoughts)\b/i,
  /\bshould (?:i|we)\b/i, /\bif you were (?:me|i)\b/i, /\bhelp me (?:decide|choose|pick)\b/i, /\bwhat(?:['’]s| is) (?:best|better|the best|the right)\b/i,
  /nghĩ (?:sao|gì|thế nào|như thế nào|ra sao|nên)/i, /thấy (?:sao|thế nào|nên)/i, /theo (?:em|bạn|mày|ý|chief|cậu|chú)/i,
  /\bnên\s.*(?:không|gì|nào|sao|\?)/i, /(?:ý kiến|khuyên|đề xuất|gợi ý|tư vấn)/i, /chọn (?:gì|cái nào|cái gì|giúp|bên nào)/i,
]
/** They ask what Chief would do: only then is it told its own pick. */
export const asksView = (text: string): boolean => { const said = text.normalize('NFC'); return ASKS_VIEW.some((one) => one.test(said)) }

/** Said to Chief alone, and answered with no model: the whole of what they said is one of these. */
export type Short = 'next' | 'later' | 'again' | 'nothing'
const SHORT: Record<Short, RegExp> = {
  next: /^(?:next|next one|next please|(?:and |so )?what(?: s| is) next|the next one|go on|keep going|continue|what else|anything else|tiếp|tiếp đi|tiếp theo|tiếp tục|cái tiếp|cái tiếp theo|cái khác|còn gì nữa|còn gì nữa không|gì nữa|what needs me|what do you need|what do you need from me|có gì cần quyết không|có gì không)$/,
  later: /^(?:later|not now|maybe later|ask me later|remind me later|skip|skip it|skip this|skip that|do it later|let s do it later|để sau|để sau đi|để sau nhé|lát nữa|lát nữa đi|chút nữa|khi khác|bỏ qua|hỏi sau|hỏi lại sau)$/,
  again: /^(?:again|repeat|repeat that|repeat it|say that again|say it again|come again|what was that|what did you say|sorry what|pardon|nói lại|nói lại đi|nhắc lại|nhắc lại đi|gì cơ|hả|nói lại xem)$/,
  nothing: /^(?:never mind|nevermind|nothing|forget it|forget that|cancel|cancel that|thôi|thôi khỏi|không có gì|khỏi|bỏ đi)$/,
}
const FILLER = new Set('chief hey hi ok okay oke um uh er so well please thanks thank you yeah then now just nhé nha ạ ơi đi à ừm ờ dạ này thì'.split(' '))
/** The words of [text] that say something, in order. */
export const meant = (text: string): string[] => plain(text).split(' ').filter((word) => word && !FILLER.has(word))

export function shortOf(text: string): Short | undefined {
  const whole = plain(text)
  const bare = whole.replace(/^(?:(?:chief|hey|ok|okay|oke|um|uh|so|well|yeah)\s+)+/, '').replace(/(?:\s+(?:chief|please|thanks|thank you|then|nhé|nha|ạ))+$/, '')
  return (Object.keys(SHORT) as Short[]).find((kind) => SHORT[kind].test(whole) || SHORT[kind].test(bare))
}
