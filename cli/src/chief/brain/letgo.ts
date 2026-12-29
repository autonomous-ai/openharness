/**
 * They let go of what they were asked: "ignore it", "no need", "it is fixed already". It is the plainest answer there is: the
 * question closes, and its agent has one line that it is not needed. Said four times it had not closed one, and the opposite went
 * (2026-12-29). What only sounds solved ("it is back to normal") is asked about once, and closes at the second time.
 */
import type { Decision } from '../types.js'
import { isQuestion, isYes, plain, saysNot, shares, understood } from './heard.js'

type Asked = Pick<Decision, 'question' | 'spoken' | 'options' | 'topic' | 'yes' | 'no'>
/** 'now': by itself. 'soon': it sounds solved. */
export type LetGo = 'now' | 'soon'

const LED = '(?:(?:so|then|and|but|well|ok|okay|oh|ah|no|yes|yeah|just|please|actually|anyway|i think|i guess|i said|i told you|like i said|as i said|you can|you may|we can|let s|that|whoever asked(?: that| this| it)?|thì|thôi|vậy|ừ|cứ|mà|à|nên|rồi) )*'
const END = '(?: (?:any ?more|any longer|now|then|please|already|again|really|for good|thanks|thank you|at all|today|nữa|đâu|đi|nhé|nha|rồi|luôn))*'
const IT = '(?:it|this|that|these|those|them|everything|nó|cái đó|cái này|việc đó|việc này|vụ đó|vụ này)', THE = `(?:(?:the|a|any|that|this|your|my|our) )?(\\S+(?: \\S+){0,3}?)`
const BE = '(?:is|s|are|re|was|were|has been|have been|got|has|have|seems|looks)'
const whole = (pattern: string): RegExp => new RegExp(`^${LED}(?:${pattern})${END}$`, 'u')
/** By themselves. What stands where a name may is of the question, or it is about something else. */
const NOW = [
  `(?:ignore|forget|disregard|skip)(?: about)? ${IT}`, `(?:ignore|forget|disregard)(?: about)? ${THE}`, 'never ?mind(?: (?:it|that|this|about it|about that))?', 'no need(?: (?:for|to) .+)?', `no ${THE} (?:is )?(?:needed|necessary|required)`, '(?:not|no longer) (?:needed|necessary|required)',
  `(?:${IT}|${THE}) (?:is|s|are|re) (?:not|no longer) (?:needed|necessary|required|relevant|an issue|a problem)`, `(?:i|we|you|they|he|she) (?:do not|don t|does not|doesn t|no longer) need (?:${IT}|to|${THE})`, 'don t (?:bother|worry)(?: (?:about|with) (?:it|that|this))?',
  `(?:${IT}|${THE}) ${BE}(?: (?:just|all|now|already))* (?:fixed|solved|resolved|sorted(?: out)?|settled|handled|taken care of|over)`, `${IT} ${BE}(?: (?:just|all|now))* (?:already )?(?:done|gone) already`, `(?:i|we|he|she|they|somebody|someone)(?: (?:ve|have|has|just|already))* (?:fixed|solved|handled|sorted|did|sent|told|answered|took care of) (?:${IT}|him|her)`,
  '(?:khỏi|không|chẳng|đâu)(?: có)? cần(?: (?:nó|cái đó|việc đó|gửi|làm))?', '(?:bỏ qua|kệ|mặc kệ|quên)(?: (?:nó|chuyện đó|vụ đó))?', 'khỏi', '(?:\\S+ ){0,3}(?:sửa|xong|giải quyết|xử lý)(?: xong)? rồi',
].map(whole)
const SOON = [
  `(?:${IT}|${THE}) ${BE}(?: (?:just|all|now))* (?:back|normal)(?: (?:to normal|up|online|again|now|already))*`, `(?:${IT}|${THE}) ${BE}(?: (?:just|all))* (?:fine|ok|okay|good|working|running|up) (?:again|now)`, `(?:${IT}|${THE}) (?:works?|runs?|opens?|closes?|loads?|starts?|goes)(?: (?:fine|well))? (?:again|now)`,
  '(?:\\S+ ){0,3}(?:ổn|bình thường|chạy|hết lỗi|được)(?: (?:lại|trở lại))* rồi',
].map(whole)

const aboutOf = (d: Asked): string => `${d.spoken} ${d.question} ${d.options.join(' ')} ${d.topic ?? ''}`
/** "Skip it", to "Fix it, or skip it?", is the option and no letting go. */
const isOption = (one: string, options: string[]): boolean => /(?:^| )(?:skip|leave|forget|ignore|bỏ qua|quên)(?= |$)/u.test(plain(one)) && options.some((option) => ['skip', 'leave', 'forget', 'ignore', 'bỏ qua', 'quên'].some((word) => ` ${plain(option)} `.includes(` ${word} `) && ` ${plain(one)} `.includes(` ${word} `)))
const fits = (one: string, patterns: RegExp[], about: string): boolean => patterns.some((pattern) => { const found = pattern.exec(plain(one)); return found !== null && (found.slice(1).every((name) => name === undefined || shares(name, about))) })
/** Whether [words] let go of [d]. Not where another part of them wants it done: "it is fine, but put it up". */
export function letsGo(words: string, d: Asked): LetGo | undefined {
  const all = words.split(/(?<=[.;!?…])\s+|\s*[,–—]\s+|\s+(?:but|so|and|nhưng|nên|và)\s+/iu).filter((one) => plain(one) !== '' && !isQuestion(one)), about = aboutOf(d), off = leaving(d)
  const how = all.some((one) => fits(one, NOW, about)) ? 'now' : all.some((one) => fits(one, SOON, about)) ? 'soon' : undefined
  if (!how || all.some((one) => isOption(one, d.options))) return undefined
  const isWanted = all.some((one) => { const choice = understood(d, one); return !fits(one, [...NOW, ...SOON], about) && ((typeof choice === 'object' && choice.sure && choice.option !== off) || (!saysNot(one) && d.options.some((option, index) => index !== off && shares(one, option)))) })
  return isWanted ? 'soon' : how
}
/** The one of two options that leaves it: the question's no, or the one that says not. */
export function leaving(d: Pick<Decision, 'options' | 'no'>): number | undefined {
  if (d.options.length !== 2) return undefined
  if (d.no !== undefined) return d.no
  const not = d.options.flatMap((option, index) => /^(?:no|not|don t|leave|keep|không|đừng|thôi|chưa|để)(?= |$)/u.test(plain(option)) || saysNot(option) ? [index] : [])
  return not.length === 1 ? not[0] : undefined
}
/** They agree to what Chief had just asked them of its own, or said back: "right" and "correct" are no answer to anything else. */
export const agrees_ = (words: string): boolean => isYes(words) || /^(?:(?:yes|yeah|ok|okay|oh|ah|hmm?|well|ừ|dạ|vâng) )*(?:right|true|phải|phải rồi)(?: (?:yes|yeah|chief|then|exactly|correct))*$/u.test(plain(words))
