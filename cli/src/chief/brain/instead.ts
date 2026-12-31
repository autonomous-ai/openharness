/**
 * "No, 60.", straight to "Pay the bill of 80 euros?": a no that says what they want instead is a yes to it with something else in it, and as weighty as that is. "No, too early.", "No, ask Dana
 * first." and "No, keep them." say why, or what comes before it, and are a no: those go as they are. What it is told by is how it is built, not what it speaks of.
 */
import { isNo, isQuestion, onlyWhen, plain, saysWhen } from './heard.js'
import { isResting } from './lasting.js'
import { narrows } from './narrows.js'

/** What nobody means anything by: "No, uh, 60.", "No, wait, 60.", "No, about 60." */
const FILLS = /^(?:(?:uh|um|uhm|er|erm|hmm?|ah|oh|well|so|wait(?! (?:for|until|till) )|sorry|actually|rather|please|like|about|i think|i d say|let s (?:do|say|pay)|make it|it s|it is|i said|i meant|i mean|we ll|i want to|i d like to|ờ|ừm|à|ừ|thì|chắc|khoan)(?= ) )*/u
/** What has to come before it, or is not so: a no, whatever it names. "The first 50." is some of them. */
const BEFORE = /^(?!.*(?:^| )(?:the|only|just|not) first(?: |$)).* (?:first|trước|đã|cái đã)$/u, NOT = /^(?:still |just |it s |that s |they re |he s |she s |(?:it|that|this|they|those) (?:is|are|was|were)n t )*(?:not |(?<=n t ))(?!.*(?: ones?$|\d| s (?:\p{L}+)$| s$))/u
const AS_IT_IS = /^(?:cứ )?giữ (?:nguyên|hết|cả|tất cả|đó|đấy)(?= |$)/u
const IT_WAS = /^(?:it|that|this|he|she|they|we|you|i) (?:was|were|got|gave|had|did|said|paid|agreed|never|already)(?= |$)/u
/** To whom, from where, with what, when. "For now.", "on no account", "in a minute" and "by myself" name none of it. */
const TO = /^(?:(?:only|just|chỉ) )?(?:to|from|by|in|with|without|on|at|for|after|before|until|during|except|minus|cho|từ|bằng|qua|sau|trừ) (?!(?:now|once|no|nobody|all|least|most|be|heaven|heavens|god|goodness|sure|certain|real|me|my own|myself|it|that|this|them|case|later|safety|privacy|good|fun|the love|the moment|the time|a (?:minute|moment|second|sec|bit|while|start|change)|fact|general|principle|yên|tôi|anh|em|con|từ|chắc|mọi giá|lẽ)(?= |$))(?!.* reasons?$)[\p{L}\d]+/u
/** Which: "the regulars", "just the duplicates", "Dana's", "duplicates only", "Dana and Marco", "everyone but Marco". */
const THOSE = /^(?:(?:only|just|chỉ) )?(?:the|these|those|mấy|những) (?!(?:hell|same|end)(?= |$))\p{L}+(?: \p{L}+){0,2}$/u, OWNED = /^(?:(?:only|just) )?(?!(?:for|in|on|to|at|by|it|that|this|he|she|there|here|what|who|how|where|let|everything|everyone|everybody|nothing|nobody|one) )\p{L}+(?: \p{L}+)? s(?: \p{L}+)?$/u, ONLY = /^(?!(?:for|if|when) )\p{L}+(?: \p{L}+){0,3} (?:only|thôi)$/u
const ALL_BUT = /^(?:everyone|everybody|everything|all|tất cả|mọi người) (?:but|except|before|after|from|trừ) \p{L}+/u, NAMES = /^\p{Lu}\p{L}+ (?:and|or|với|và) \p{Lu}\p{L}+[.!]*$/u
/** A sentence of its own, that tells how things are: "the sink still leaks", "those matter". */
const TELLS = /(?:^| )(?:is|are|was|were|has|have|had|does|do|did|can|will|would|needs?|stays?|looks?|already|still|never|always|said|says|loves?|likes?|wants?|matters?|thinks?|knows?|hates?|works|uses?|comes?|came|goes|went|got|costs?|broke|breaks|leaks?|(?:dis)?agrees?|it|them|no|rồi|đã|đang|chưa|là|cần|còn|thích|muốn)(?= |$)|^the \p{L}+ \p{L}+ed$/u
/** The act itself, of something else: "pay 60", "send it to the regulars". Nothing but the act: "pay it", "delete them now". */
const ACTS = /^(?:pay|send|e?mail|post|publish|transfer|give|delete|remove|clear|archive|share|gửi|trả|xo[áa]|xóa|đăng|chuyển) /u, BARE = /^(?:it|them|him|her|that|this|those|these|all|now|please|me|us|đi|nó|hết|luôn|ngay|nhé|nha|rồi|not|nothing|no|none|never)(?: |$)/u, THAT = /^(?:it|them|him|her|that|those|these|nó) /u
/** Another sum, where one was asked about. "Two weeks ago." and "in 2024" are none. */
const SUM = /(?:^| )(?:\d[\d .]*|twelve|fifteen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|(?:a |\p{L}+ )?(?:hundred|thousand)|half|một nửa|\p{L}+ (?:trăm|mươi|chục|nghìn|ngàn|triệu)|(?:two|three|four|five|six|seven|eight|nine|ten) (?!of |reasons|things|people|times|days?|weeks?|months?|years?|hours?|minutes?)\p{L}+|(?:một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười) (?:ký|kí|cân|bao|cái|tấm|hộp|thùng|chai|gói|con|quyển|bản|bịch|ly))(?= |$)(?! ?(?:days?|weeks?|months?|years?|hours?|minutes?|am|pm|o clock|percent sure|ngày|tuần|tháng|năm|giờ|phút)(?: |$))/u, HAS_SUM = /\d|hundred|thousand|trăm|nghìn|triệu/u
const LATER = /^(?:(?:only|just|chỉ) )?(?:tonight|this (?:evening|afternoon|weekend)|later today|tối nay|chiều nay|cuối (?:tháng|tuần|ngày))(?= |$)/u

/** [asked] with its answers, and [yes], the one that has it done. */
export function saysInstead(heard: string, asked: string, yes: string): boolean {
  const all = plain(heard), [, only = ''] = /^\s*(?:(?:no|nope|nah)\s+(?!way|need|problem|idea|one|more)|không\s+(?=\d))([^,.;–-]+)[.!\s]*$/iu.exec(heard) ?? [], [first = '', ...more] = heard.split(/[,.;–-]\s*/u)
  // "No the empty ones.": the recognizer leaves commas out. "Không trả 500." is a no to it all the same.
  const head = only ? 'no' : first, rest = only || more.join(' ').trim()
  // "60, not 80.", "Not 80, 60."
  if (/^(?:\D+ )?\d+(?: \p{L}+)? not \d|^not \d+ (?:\p{L}+ )?\d/u.test(all)) return narrows(heard, asked)
  if (!isNo(head) || rest === '' || isQuestion(heard)) return false
  const said = plain(rest).replace(FILLS, ''), size = said.split(' ').length
  if (BEFORE.test(said) || NOT.test(said) || IT_WAS.test(said) || (isResting(said) && (AS_IT_IS.test(said) || !narrows(said, asked)))) return false
  if (HAS_SUM.test(asked) && SUM.test(said) && size < 7) return !/(?:^| )(?:was|were|had|did|got|gave|paid|agreed|said|too|crazy|enough of|quá|19\d\d|20\d\d)(?= |$)/u.test(said)
  if (/^(?:once|as soon as|not until) \S/u.test(said)) return true
  if (TELLS.test(said) && THOSE.test(said)) return false
  if (narrows(heard, asked) || narrows(said, asked) || LATER.test(said)) return true
  if (size < 5 && !/(?:^| )(?:i|we|he|she|they|it|tôi|anh|em|con)(?= )/u.test(said) && said.split(' ').some((_, at, words) => at < 3 && saysWhen(words.slice(0, at + 1).join(' ').replace(/^để /u, '')))) return true
  const led = said.replace(/^(?:just|only|chỉ) /u, ''), [verb = '', ...of] = led.split(' ')
  const act = plain(yes.replace(/^(?:yes|có|ừ)(?=\W|$)[\s,.:–-]*/iu, '') || asked.split(/(?<=[.!?])\s+/u).findLast((one) => one.endsWith('?')) || '').split(' ')
  if (of.length && (ACTS.test(led) || act.includes(verb))) {
    const what = of.join(' '), behind = THAT.test(what) ? of.slice(1).join(' ').replace(/^(?:off|on|out|up|down|away|over) (?!the |my )/u, '') : ''
    if (!BARE.test(what) || (behind && (TO.test(behind) || onlyWhen(behind)))) return true
  }
  return NAMES.test(rest) || ALL_BUT.test(said) || (!TELLS.test(said) && (TO.test(said) || THOSE.test(said) || OWNED.test(said) || ONLY.test(said)))
}
