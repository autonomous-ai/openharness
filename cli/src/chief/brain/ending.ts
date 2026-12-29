/**
 * What ends a whole project does not go on one sentence. One, said to a question with other options, was sent while the model still
 * asked which of two things they meant, and all they heard was "Sent!". It is said back first, with the project's name, and goes
 * with their yes.
 */
import type { Decision } from '../types.js'
import { clauses, isQuestion, plain, type Choice, type Tongue } from './heard.js'

/** [all]: they said "everything", or the like, and not "the project". [rest]: when. */
export interface Ending { verb: string; all?: string; rest?: string; tongue: Tongue }

const LED = '(?:(?:let s|let us|please|just|simply|ok|okay|yes|yeah|yep|yup|no|nah|nope|well|hey|chief|so|and|or|then|now|actually|honestly|hmm|oh|right|all right|alright|fine|i think|i guess|i d say|i want to|i wanna|i d like to|i would like to|i d rather'
  + '|we should|you should|we need to|we have to|we can|you can|i want you to|i need you to|can you|could you|can we|will you|would you|go ahead and|better|rather|maybe|perhaps|(?:tell|ask) (?:\\S+ ){1,5}?to|(?:have|make)(?: \\S+){1,4}?) )*'
/** And as Chief puts it to them. */
const PUT = '(?:(?:should|shall|do) (?:i|we)|(?:do )?(?:you )?want (?:me|us|it) to|are we to) '
const VERB = 'cancel|stop|kill|end|terminate|scrap|drop|abandon|delete|remove|erase|wipe|destroy|trash|ditch|axe|bin|shut down|close down|close|get rid of|throw out|throw away|call off|give up on|give up|quit|discontinue|pull the plug on'
const PROJECT = '(?:(?:this|the|that|my|our|your|whole|entire|all|of|full|complete) )*(?:(?!(?:of|for|in|on|from|to|and|or|with|at|about|is|it|not)(?: |$))\\S+ ){0,4}?project'
const ALL = 'everything|all of (?:it|this|that)|(?:the|this|that) (?:whole|entire) (?:thing|lot)'
const WHEN = 'now|right now|today|tonight|tomorrow|for now|for today|for good|forever|(?:until|till|after|before|next) .+'
const REST = `(?: (${WHEN}))?(?: (?:please|then|altogether|completely|entirely|immediately|at once|right away|thanks|thank you|instead|already|too|as well|folder|repo|because .+|since .+|it .+|i .+|we .+|and .+))*`
const LED_VI = '(?:(?:thôi|ừ|ừm|ok|okay|rồi|vậy|thế|hay|là|mình|em|anh|chị|tôi|chúng ta|cứ|hãy|làm ơn|giờ|bây giờ|muốn|cho|nên|hoặc|(?:bảo|nói|nhắn|kêu|báo)(?: với| cho)?(?: \\S+){1,5}?) )*'
const VERB_VI = 'huỷ bỏ|hủy bỏ|huỷ|hủy|xoá bỏ|xóa bỏ|bỏ|dừng|ngưng|ngừng|xoá|xóa|dẹp|đóng|chấm dứt|kết thúc'
const PROJECT_VI = '(?:(?:luôn|hẳn|ngay|hết|cả|toàn bộ|nguyên|cái|con) )*(?:dự án|project)(?: (?!(?:ra|khỏi|vào|trong|của|cho|từ|đến|với|và|mà|thì|đi|này|đó)(?: |$))\\S+){0,4}?(?: (?:này|đó|kia|ấy))?'
const ALL_VI = 'hết(?: (?:mọi thứ|tất cả))?|tất cả|mọi thứ|toàn bộ'
const REST_VI = '(?: (hôm nay|tối nay|ngày mai|mai|bây giờ|từ .+))?(?: (?:đi|luôn|nhé|nha|lại|thôi|hẳn|cho rồi|giùm|giúp|anh|em|chị|ạ|ngay|vì .+|để .+|rồi .+|và .+))*'
const said = (led: string, verb: string, what: string, all: string, rest: string): RegExp => new RegExp(`^${led}(${verb}) (?:${what}|(${all}))${rest}$`, 'u')
const EN = said(LED, VERB, PROJECT, ALL, REST), VI = said(LED_VI, VERB_VI, PROJECT_VI, ALL_VI, REST_VI), ASKED = said(`(?:${PUT})?${LED}`, VERB, PROJECT, ALL, REST)
/** "Shut the project down." */
const APART = new RegExp(`^${LED}(shut|close|call|throw) (?:${PROJECT}|(${ALL})) (down|off|out|away)${REST}$`, 'u')
/** "Drop everything and look at the login" ends nothing. */
const IDIOM = /(?:^| )(?:drop|stop) everything and /u

const find = (one: string, isAsked = false): Ending | undefined => {
  const text = plain(one), apart = APART.exec(text), found = apart ? [text, `${apart[1]} ${apart[3]}`, apart[2], apart[4]] : EN.exec(text) ?? (isAsked ? ASKED.exec(text) : null)
  if (found) return IDIOM.test(` ${text}`) ? undefined : { verb: found[1]!, ...(found[2] && { all: found[2] }), ...(found[3] && { rest: found[3] }), tongue: 'en' }
  const vi = VI.exec(text)
  return vi ? { verb: vi[1]!, ...(vi[2] && { all: vi[2] }), ...(vi[3] && { rest: vi[3] }), tongue: 'vi' } : undefined
}
/** "Can you cancel the project?" is an order put politely. */
const POLITE = /^(?:(?:hey|ok|okay|so|and|please|chief|yes|no) )*(?:can|could|will|would) you /u
/** What of [words] ends a whole project, or all there is of it. Not "should we?", nor "don't". */
export const endingIn = (words: string): Ending | undefined => isQuestion(words) && !POLITE.test(plain(words)) ? undefined : clauses(words).map((one) => find(one)).find((one) => one !== undefined)

const BARE = new RegExp(`^(?:(?:yes|no|ok|okay|just|please|có|không|ừ|thôi) )*(?:${VERB}|${VERB_VI})(?: (?:it|this|that|here|now|completely|entirely|for good|altogether|nó|đi|luôn|hẳn|lại))*$`, 'u')
const NAMES_ALL = new RegExp(`(?:^| )(?:project|dự án|${ALL}|${ALL_VI})(?= |$)`, 'u')
const asksOf = (d: Pick<Decision, 'question' | 'spoken'>): string[] => `${d.question} ${d.spoken}`.split(/(?<=[.!?])\s+|,\s+/).map((one) => one.replace(/\?+$/, ''))
/** The options that end the whole of it: by their own words, or "cancel it" to a question about the project. */
const ending = (d: Pick<Decision, 'question' | 'spoken' | 'options'>): number[] => {
  const isOfAll = NAMES_ALL.test(plain(asksOf(d).join(' ')))
  return d.options.flatMap((option, index) => clauses(option).some((one) => find(one, true) !== undefined) || (isOfAll && BARE.test(plain(option))) ? [index] : [])
}
/** The question before them is about just that: then these words are an answer to it, as any other. */
export const offersToEnd = (d: Pick<Decision, 'question' | 'spoken' | 'options'>): boolean => ending(d).length > 0 || asksOf(d).some((one) => find(one, true) !== undefined)
/** And the option they are, however they put it: "scrap the whole thing" is "Cancel the project". With a time of theirs it is more. */
export function endsBy(d: Pick<Decision, 'question' | 'spoken' | 'options' | 'yes'>, words: string): Choice | undefined {
  const said = endingIn(words), all = ending(d), option = all.length === 1 ? all[0] : all.length ? undefined : d.yes
  return said && !said.rest && option !== undefined && offersToEnd(d) ? { option, sure: true } : undefined
}

/** Said back, as a question that their yes answers: "Scrap the whole garden project?" */
export function endSaid({ verb, all, rest, tongue }: Ending, who: string): string {
  const name = who.replace(/ project$/i, ''), begun = (text: string): string => text.replace(/^\p{Ll}/u, (first) => first.toUpperCase()), at = rest ? ` ${rest}` : ''
  if (tongue === 'vi') return `[curious] ${all ? `${begun(name)}: ${verb} ${all}` : `${begun(verb)} cả dự án ${name}`}${at}, đúng không?`
  // "The other camera" is no name to put before "project".
  return `[curious] ${all || /^(?:the|number) /i.test(name) ? `For ${name}: ${verb} ${all ?? 'the whole project'}` : `${begun(verb)} the whole ${name} project`}${at}?`
}
