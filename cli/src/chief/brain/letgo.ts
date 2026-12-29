/**
 * They let go of what they were asked: "ignore it", "no need", "it is fixed already". It is the plainest answer there is: the
 * question closes, and its agent has one line that it is not needed. Said four times it had not closed one, and the opposite went
 * (2026-12-29). What only sounds solved ("it is back to normal") is asked about once, and closes at the second time.
 *
 * It closes for good, so what they name has to be the trouble that is over, or what was to be done. "No need to wait", "I don't need to
 * see the letter" and "the letter is fine now" mean to go on, and "the page order, forget it" is about something else.
 */
import type { Decision } from '../types.js'
import { content, isForChief, isNo, isOrder, isQuestion, isYes, plain, saysNot, shares, understood, within } from './heard.js'
import { led } from './words.js'

type Asked = Pick<Decision, 'question' | 'spoken' | 'options' | 'topic' | 'yes' | 'no'>
/** 'now': by itself. 'soon': it sounds solved, or may be about one of two things to do. */
export type LetGo = 'now' | 'soon'

const LED = led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'no', 'stops', 'thinks'], 'i told you|like i said|as i said|you can|you may|we can|let s|that|whoever asked(?: that| this| it)?')
const END = '(?: (?:any ?more|any longer|now|then|please|already|again|really|for good|thanks|thank you|at all|nữa|đâu|đi|nhé|nha|rồi|luôn))*'
const IT = '(?:(?:this|that) one|it|this|that|these|those|them|everything|nó|cái đó|cái này|việc đó|việc này|vụ đó|vụ này)', WHO = '(?:i|we|you|they|he|she)'
/** What stands where a name may. `thing`: what is not wanted. `trouble`: what is over. `works`: what does again. `act`: what is not to be done. */
const a = (name: 'thing' | 'trouble' | 'works'): string => `(?:(?:the|a|any|that|this|your|my|our) )?(?<${name}>\\S+(?: \\S+){0,2}?)`
const ACT = '(?:(?:the|a|any|that|this|your|my|our) )?(?<act>.+)', BE = '(?:is|s|are|re|was|were|has been|have been|got|has|have|seems|looks)(?: (?:just|all|now|already|been))*', NOT = '(?:do not|don t|does not|doesn t|no longer)', NEEDED = '(?:needed|necessary|required)'
const OVER = '(?:fixed|solved|resolved|sorted(?: out)?|settled|handled|taken care of|over)', RUNS = '(?:works?|runs?|opens?|closes?|loads?|starts?|goes)(?: (?:fine|well))?'
/** When: "hours ago", "this morning". Of what is done alone: "not needed today" is for later. */
const AGO = '(?: (?:(?:(?:an?|one|two|three|four|five|few|some|many|couple|half|of|like|about|over|\\d+) )*(?:minutes?|hours?|days?|weeks?|while|moment|time|ages) ago|long ago|earlier|before|yesterday|last (?:night|week)|this (?:morning|afternoon|evening|week)|today|at \\S+(?: o clock)?|too|as well))'
const AGO_VI = '(?: (?:lâu|(?:từ |hồi )?(?:nãy|sáng nay|sáng|trưa nay|trưa|chiều nay|chiều|hôm qua|tối qua|lâu)|\\S+ (?:phút|tiếng|ngày) trước))'
/** What somebody did with it. They themselves say more ways that they did, and any past that the question asks for: "I pasted the key". */
const DID = '(?:fixed|solved|resolved|settled|handled|sorted(?: out)?|did|done|sent|told|answered|took care of|taken care of|dealt with'
const SELF = '(?:i|we)(?: (?:ve|have|had|just|already))*', THING = '(?:(?:my|the) (?:answer|decision|word|okay|approval)|(?:the|an?|that|this|my|your|our) (?<did>\\S+(?: \\S+){0,2}?))'
const whole = (pattern: string): RegExp => new RegExp(`^${LED}(?:${pattern})${END}$`, 'u')
const NOTHING_MORE = new RegExp(`^${LED}$`, 'u')
/** "Nobody did it" had closed the question as settled. */
const NOBODY = /(?:^| )(?:nobody|no one|none|neither|not one|(?:không|chưa|chả|chẳng) ai)(?= |$)/u
const BY_SELF = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', 'yes', 'no', 'stops'])}(?:(?:i|we|tôi|mình|anh|em|chị|tớ) |(?:it|this|that|these|those)(?: one)? (?:is|s|was|were|are|re|has|have|got) |(?:nó |việc đó |cái đó |vụ này )?(?:đã )?(?:giải quyết|xử lý|làm|trả lời|quyết|xong)(?= |$))`, 'u')
const OF_OTHERS = /(?:^| )(?:him|her|before|again)(?= |$)/u
/** `over`: the trouble is gone, so what was asked for is not needed. `done`: what was asked for is done, or decided. */
const WAYS: Array<[kind: 'lets' | 'need' | 'over' | 'done' | 'sounds', ways: RegExp[]]> = [
  // "Skip it" is "not needed" to one and "the next one, please" to another: it stays in the list (heard.ts, letsItBe), and its agent is told nothing.
  ['lets', [`(?:ignore|forget|disregard)(?: about)? ${IT}`, `(?:ignore|forget|disregard)(?: about)? ${a('thing')}`, 'never ?mind(?: (?:it|that|this|about it|about that))?', 'don t bother(?: (?:about|with) (?:it|that|this))?', '(?:kệ|mặc kệ|quên)(?: (?:nó|chuyện đó|vụ đó))?'].map(whole)],
  ['need', [`no need(?: for ${IT}| to(?: do (?:${IT}|anything))?)?`, `no need (?:for|to) ${ACT}`, `no ${a('thing')} (?:is )?${NEEDED}`, `(?:not|no longer) ${NEEDED}`, `(?:${IT}|${a('thing')}) (?:is|s|are|re) (?:not|no longer) (?:${NEEDED}|relevant|an issue|a problem)`,
    `${WHO} ${NOT} need (?:${IT}|to)`, `${WHO} ${NOT} need to ${ACT}`, `${WHO} ${NOT} need ${a('thing')}`, '(?:khỏi|không|chẳng|đâu)(?: có)? cần(?: (?:nó|cái đó|việc đó|làm))?', `(?:khỏi|không|chẳng|đâu)(?: có)? cần ${ACT}`, 'khỏi'].map(whole)],
  ['over', [`(?:${IT}|${a('trouble')}) ${BE} ${OVER}${AGO}*`, `(?:(?:${IT}|${a('trouble')}) )?(?:sửa|giải quyết|xử lý)(?: xong)?${AGO_VI}* rồi`].map(whole)],
  ['done', [`${IT} ${BE} (?:settled|resolved|decided)${AGO}*`, `${IT} ${BE} (?:done|gone)(?: already|${AGO})`, `${IT} ${BE.replace('|already', '')} already (?:done|gone)`,
    `\\S+(?: (?:ve|have|has|had|just|already))* ${DID}) (?:${IT}|him|her)${AGO}*`, `${SELF} ${DID}|decided|approved|closed|finished|gave|given|(?<verb>\\S+ed)) (?:${IT}|him|her|${THING})${AGO}*`,
    `(?:${IT} )?(?:(?:tôi|mình|anh|em|chị|tớ) )?(?:đã )?(?:giải quyết|xử lý|làm|trả lời|quyết)(?: xong)?(?: ${IT})?${AGO_VI}* rồi`, '(?:nó |việc đó )?xong rồi'].map(whole)],
  ['sounds', [`(?:${IT}|${a('works')}) ${BE} (?:back|normal)(?: (?:to normal|up|online|again|now|already))*`, `(?:${IT}|${a('works')}) ${BE} (?:fine|ok|okay|good|working|running|up) again`, `${IT} ${BE} (?:working|running|up) now`, `${a('trouble')} ${BE} (?:fine|ok|okay|good|working|running|up) now`,
    `(?:${IT}|${a('works')}) ${RUNS} again`, `(?:${IT}|${a('trouble')}) ${RUNS} now`, '(?:nó )?(?:ổn|bình thường|hết lỗi|chạy(?: được)?) rồi', '(?:\\S+ ){0,3}(?:ổn|bình thường|chạy|hết lỗi|được)(?: (?:lại|trở lại))+ rồi'].map(whole)],
]

/** "Skip it", to "Fix it, or skip it?", is the option and no letting go. */
const isOption = (one: string, options: string[]): boolean => /(?:^| )(?:skip|leave|forget|ignore|bỏ qua|quên)(?= |$)/u.test(plain(one)) && options.some((option) => ['skip', 'leave', 'forget', 'ignore', 'bỏ qua', 'quên'].some((word) => ` ${plain(option)} `.includes(` ${word} `) && ` ${plain(one)} `.includes(` ${word} `)))
/** Whether something is so, and not whether to do something: "it is done already" is its answer. */
const asksFact = (question: string): boolean => /^(?:is|are|was|were|has|have|had|did|does)\b|\bchưa\s*\?*$/iu.test(question.trim())

/**
 * Whether [words] let go of [d]. Not where another part of them wants it done, orders or asks something: those are the model's.
 * [isAgreed]: Chief had just asked whether to leave it, and a yes before it is to that.
 */
export function letsGo(words: string, d: Asked, isAgreed = false): LetGo | undefined {
  const parts = words.split(/(?<=[.;!?…])\s+|\s*[,–—]\s+|\s+(?:but|so|and|nhưng|nên|và)\s+/iu).filter((one) => plain(one) !== ''), off = leaving(d)
  if (parts.some((one) => isQuestion(one) || isOption(one, d.options))) return undefined
  const all = new Set(content(`${d.spoken} ${d.question} ${d.options.join(' ')} ${d.topic ?? ''}`)), asked = new Set(content(`${d.question} ${d.options.join(' ')} ${d.topic ?? ''}`)), options = d.options.map((option) => new Set(content(option)))
  /** Made of words of the question alone: "if the letter", "to see the letter" and "my approval" are none of it. */
  const isName = (name: string): boolean => name.split(' ').every((word) => { const own = content(word); return own.length > 0 && own.every((it) => all.has(it)) })
  /** Not of one thing to do that is then done all the more: of two, or of what the question's no would do. */
  const isWhole = (name: string): boolean => { const of = options.flatMap((option, index) => content(name).some((word) => option.has(word)) ? [index] : []); return of.length === 0 || of.length === options.length || (off !== undefined && !of.includes(off)) }
  const kindOf = (one: string): LetGo | 'yes' | 'says' | 'other' => {
    const said = plain(one)
    let isSaid = isNo(one) || NOTHING_MORE.test(`${said} `)
    for (const [kind, ways] of WAYS) for (const way of ways) {
      const found = way.exec(said)
      if (!found) continue
      isSaid = true
      const { thing, trouble, works, act, verb, did } = found.groups ?? {}, own = trouble === undefined ? [] : content(trouble)
      if (thing !== undefined && !(isName(thing) && isWhole(thing))) continue
      if (works !== undefined && !isName(works)) continue
      // The trouble is what was told before the question. What is asked for may be fixed too, and is wanted then: "the letter is fixed".
      if (trouble !== undefined && !(isName(trouble) && (!own.some((word) => asked.has(word)) || content(said).some((word) => !own.includes(word) && asked.has(word))))) continue
      if (verb !== undefined && ![...asked].some((word) => word.slice(0, 4) === verb.slice(0, 4))) continue
      if (did !== undefined && !isName(did)) continue
      if (act !== undefined && !(content(act.split(' ')[0]!).length > 0 && content(act).every((word) => all.has(word)) && isWhole(act))) continue
      if ((kind === 'over' || kind === 'done') && asksFact(d.question)) continue
      if (kind === 'done' && NOBODY.test(said)) continue
      return kind === 'sounds' || (kind === 'need' && off === undefined) ? 'soon' : 'now'
    }
    return isYes(one) ? 'yes' : isSaid ? 'says' : 'other'
  }
  const kinds = parts.map(kindOf), at = kinds.findIndex((kind) => kind === 'now' || kind === 'soon')
  if (at < 0 || kinds.slice(0, at).includes('other')) return undefined
  const isMore = (one: string): boolean => { const choice = understood(d, one); return isOrder(one) || isForChief(one) || (typeof choice === 'object' && choice.sure && choice.option !== off) || (!saysNot(one) && d.options.some((option, index) => index !== off && shares(one, option))) }
  if (parts.some((one, index) => kinds[index] === 'other' && isMore(one))) return undefined
  return kinds.includes('now') && (isAgreed || !kinds.includes('yes')) ? 'now' : 'soon'
}
/** They say that it is done: they settled it, or somebody did. Its agent is told just that, and not that it is not needed. */
const donesIn = (words: string): string[] => words.split(/(?<=[.;!?…])\s+|\s*[,–—]\s+/u).filter((one) => !isQuestion(one)).map(plain).filter((said) => !NOBODY.test(said) && WAYS.some(([kind, ways]) => kind === 'done' && ways.some((way) => way.test(said))))
export const saysDone = (words: string): boolean => donesIn(words).length > 0
/** They say so of themselves, or of what was asked: "I settled that hours ago", "that was decided this morning". "She told him yesterday" and
 *  "we have done this before" may be about anything. */
export const saysDoneBySelf = (words: string): boolean => donesIn(words).some((said) => BY_SELF.test(said) && !OF_OTHERS.test(said))
/** The one of two options that leaves it: the question's no, or the one that says not. */
export function leaving(d: Pick<Decision, 'options' | 'no'>): number | undefined {
  if (d.options.length !== 2) return undefined
  if (d.no !== undefined) return d.no
  const not = d.options.flatMap((option, index) => /^(?:no|not|don t|leave|keep|không|đừng|thôi|chưa|để)(?= |$)/u.test(plain(option)) || saysNot(option) ? [index] : [])
  return not.length === 1 ? not[0] : undefined
}
/** They agree to what Chief had just asked them of its own, or said back: "right" and "correct" are no answer to anything else. */
export const agrees_ = (words: string): boolean => isYes(words) || new RegExp(`^${led(['sounds', 'joins', 'okays', 'yes'])}(?:right|true|phải|phải rồi)(?: (?:yes|yeah|chief|then|exactly|correct))*$`, 'u').test(plain(words))
/** "Yes, print it tomorrow", to "Shall I tell Bakery: print the new menu tomorrow?": a yes with words of that alone, and no other "not". */
export const agreesTo = (heard: string, offered: string): boolean => {
  const said = plain(heard), rest = said.replace(/^(?:(?:yes|yeah|yep|yup|sure|ok|okay|exactly|right|ừ|có|dạ|vâng|(?:no |as |like )?i (?:said|say)) )+/u, '')
  return rest !== said && content(rest).length > 0 && within(rest, offered) && saysNot(rest) === saysNot(offered)
}
