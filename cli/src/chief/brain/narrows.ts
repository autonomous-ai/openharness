/**
 * Whether what they say narrows the thing that is asked about: "only the ones from May", "not Dana's", "No, 60.", "Tomorrow morning.", "Can it go on Monday?". What cannot be
 * taken back never goes without that. "I'm not sure yet.", "I just had lunch." and "That's not bad." narrow nothing: a delete was asked about without end behind them (2027-01-01).
 */
import { isNo, isQuestion, onlyWhen, plain, saysWhen, shares } from './heard.js'

/** Which of them: "only the first two", "I mean the ones from June". */
const WHICH = /(?:^| )(?:(?:the|only|just|not|except|but|those|these|chỉ|trừ) (?:\p{L}+ ){0,2}(?:ones?|half|first|last)|(?:chỉ|trừ) (?:mấy |những |các )?(?:cái|dòng|bản))(?= |$)/u
/** It is of them, of the day, or of what was just said. */
const CHAT = /^(?:(?:oh|well|hmm?|but|and|so|yeah|yes|no) )*(?:i|i m|it s|it is|it was|that s|that is|that was|this is|we|we re|you|you re|he|he s|she|she s|they|they re|there|there s|who|why|what|how|let|let s|maybe|perhaps) /u
const LED = /(?:^| )(?:only|except|without|not|chỉ|trừ) (.+)$/u, FOR = /^(?:for|to|in|from|on|at|cho|ở|từ) /u
const OWNS = /(?:^| )(?:only|just|except|without|not|but) (?!(?:it|that|this|he|she|there|here|what|who|how|where|let) )\p{L}+ s(?= |$)/u, NAMES = /(?:^|\s)(?:only|just|except|without|not)\s+(?:for\s+|to\s+)?(?!I(?:\s|['’]))\p{Lu}\p{L}+/iu
/** A no that goes on to something else than what they want instead. */
const NO_MORE = /^(?:wait|thanks|thank you|not|don t|do not|never|stop|leave|forget|hold|let|i|maybe|later|sorry|nothing|way|idea|no|that|it|please|khoan|đừng|thôi|để)(?= |$)/u
const NOW = /^(?:.* )?(?:now|today|tonight|bây giờ|hôm nay|tối nay)$/u

/** "Can it go on Monday?", "Could you do that tomorrow?": they ask, and want it then. A few words lead to the time. */
const wantsThen = (said: string): boolean => {
  const own = /^(?:can|could|should|may|might|what if) (?:it|they|that|this|we|you|i) (.+)$/u.exec(said)?.[1]?.split(' ') ?? []
  return !NOW.test(said) && own.slice(0, 5).some((_, at) => saysWhen(own.slice(at).join(' ')))
}
/** [of] is what was asked, and [isBack]: it had been read back to them. */
export function narrows(heard: string, of: string, isBack = false): boolean {
  const said = plain(heard)
  if (wantsThen(said) || WHICH.test(said)) return true
  if (isQuestion(heard) || CHAT.test(said)) return false
  if (onlyWhen(heard) && !NOW.test(said)) return true
  const words = said.split(' '), rest = LED.exec(said)?.[1], [head = '', ...more] = heard.split(/[,.;]\s*/u), instead = plain(more.join(' '))
  if (OWNS.test(said) || (rest !== undefined && (FOR.test(rest) || shares(rest, of))) || new RegExp(NAMES.source, 'u').test(heard.replace(/^\p{Lu}/u, (one) => one.toLowerCase()))) return true
  if (/\d/u.test(said) && (words.length < 4 || isNo(head) || /(?:^| )(?:only|just|except|not|chỉ)(?= )/u.test(said))) return true
  return isBack && isNo(head) && instead !== '' && instead.split(' ').length < 5 && !NO_MORE.test(instead)
}
/** "Delete all of them.": whatever they had said of some of them before is over. */
export const wantsAll = (heard: string): boolean => !isQuestion(heard) && /(?:^| )(?:all|every|everything|tất cả|hết)(?= |$)/u.test(plain(heard)) && !CHAT.test(plain(heard))
