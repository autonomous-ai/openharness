/**
 * What cannot be taken back (lasting.ts) goes at a second, fresh yes: to the whole of it, read back with whom it goes to. A change begins that again.
 */
import type { Decision } from '../types.js'
import { afterYes, isNo, isYes, isYesOrNo, plain, saysWhen, type Tongue } from './heard.js'
import { lastingOf } from './lasting.js'
import { bareOption, INSIDE, sentences } from './speech.js'

/** What waits for that yes. [key]: just this, to just these. */
export interface Second { key: string; agents: string[]; /** In their words, or Chief's own order. */ words: string; decision?: string; option?: number; /** Whom they gave an idea to. */ to?: string; }
export interface Whole { d?: Pick<Decision, 'question' | 'spoken' | 'options'>; option?: number; heard: string }

const LEADS = /^(?:(?:so|and|then|now|please|vậy|thế),? )*(?:(?:shall|should|may|can|do|must) (?:i|we)|(?:do you )?want me to|(?:em|mình) (?:có )?(?:nên )?)(?= )\s*/iu
const TURNED = /^(?:should|shall|does|will|can|may) (.+?) (?:be |get )(\p{L}+(?:ed|en|id|t|wn))(?= |$)(.*)$/iu, LETS = /^(?:should|shall|does|will|can|may) (.+?) (go (?:live|public|online).*)$/iu
const ENDS_VI = /(?:,? (?:luôn|được))?(?: (?:không|nhé|nha|chứ|đúng không|chưa|hả))+$/iu
const inside = (text: string): string => text.trim().replace(/[.!?…]+$/, '').replace(INSIDE, (first) => first.toLowerCase())
/** What the question asks for, as an order: "publish the guide" of "Shall I publish the guide, or wait?" */
function actOf(d: Pick<Decision, 'question' | 'spoken'>): string | undefined {
  for (const one of [...sentences(d.question), ...sentences(d.spoken)]) {
    if (!lastingOf(one)) continue
    const asks = one.trim().replace(/[.!?…]+$/, '').replace(/,? (?:or|hay|hoặc) .*$/iu, ''), turned = TURNED.exec(asks), lets = LETS.exec(asks)
    if (turned) return `have ${turned[1]} ${turned[2]}${turned[3]}`
    return lets ? `let ${lets[1]} ${lets[2]}` : inside(asks.replace(LEADS, '').replace(ENDS_VI, '').replace(/^\p{Ll}/u, (first) => first.toUpperCase()))
  }
  return undefined
}
/** [text] has [words] just as they are, one after the other: "but not the ones from May" is nothing but common words, and was taken for a plain yes. */
export const hasAll = (text: string, words: string): boolean => ` ${plain(text)} `.includes(` ${plain(words)} `)
const LIMITS = /^(?:but |nhưng |mà )?(?:only|except|without|minus|with|not|if|once|when|after|before|until|from|in|on|at|for|by|just (?:the|in|on|for|to|those|this)|chỉ|trừ|đừng|không|nếu|khi|sau|trước|với|vào)(?= )/u
/** With no yes before it only these are one: "not now" is none. */
const ALONE = /^(?:(?:but|nhưng|mà) \S+|only|except|without|minus|chỉ|trừ)(?= )/u
/** The limit in what they say to a question: "without the video" of "yes, but without the video", "No, on Monday". Undefined: "yes, mum" has none. */
export function limitOf(heard: string): string | undefined {
  const all = heard.trim().replace(/[.!?…]+$/, ''), then = afterYes(all).replace(/^[\s,.;–-]+/u, ''), said = plain(then)
  if (then === all) return ALONE.test(said) ? inside(all) : undefined
  const head = all.slice(0, all.length - then.length)
  return (LIMITS.test(said) || saysWhen(then)) && (isYes(head) || (isNo(head) && !/^(?:but |nhưng )?(?:not|đừng|không)(?= )/u.test(said))) ? inside(then) : undefined
}
/** What they say beside their yes. */
function beside(heard: string, known: string): string {
  const all = heard.trim().replace(/[.!?…]+$/, ''), rest = isYesOrNo(all) ? '' : inside(afterYes(all).replace(/^[\s,.;–-]+/u, ''))
  return rest && !hasAll(known, rest) ? rest : ''
}
const IT = /(?<=^| )(?:it|them|they|these|that|this|nó|cái đó|cái này)(?=[ ,]|$)/iu
/** All that would be done, and by whom, as one question. */
export function wholeSaid(who: string, { d, option, heard }: Whole, tongue: Tongue): string {
  const said = option === undefined || !d ? '' : inside(bareOption(d.options[option]!)), act = d && actOf(d)
  // "Ask Mia": no yes, and no limit to one. It is told as it is.
  if (d && option === undefined && act && !lastingOf(heard) && limitOf(heard) === undefined && afterYes(heard) === heard) {
    return tongue === 'vi' ? `Với câu "${d.question}", nói ${who}: ${inside(heard)}, đúng không?` : `To "${d.question}" should I tell ${who}: ${inside(heard)}?`
  }
  // An option of its own words is what is done; one that says no more than the question is that.
  const isIt = act !== undefined && (hasAll(act, said) || (/^\S+ (?:it|them|this|that|these|nó)$/iu.test(said) && plain(said).split(' ')[0] === plain(act).split(' ')[0]))
  const own = lastingOf(said) && !isIt ? said : undefined, more = d ? beside(heard, `${act ?? ''} ${said}`) : ''
  const base = own ?? (more && lastingOf(more) ? more : act ?? (said || inside(heard)))
  const extra = [own || !said || !act || isIt || isYesOrNo(said) || /^(?:do it|go ahead|làm đi)$/iu.test(said) ? '' : said, more && more !== base ? more : ''].filter(Boolean)
  const what = [d ? base : inside(heard), ...extra].join(', ')
  const asked = tongue === 'vi' ? `Bảo ${who} ${what}, đúng không?` : `Should I ask ${who} to ${what}?`
  if (!d || !(IT.test(base) || (own && act && (IT.test(act) || !act.includes(' '))))) return asked
  // "It" is what stands before the question.
  const before = sentences(d.spoken).filter((one) => !one.trim().endsWith('?')).join(' ').trim(), about = /^(?:what|how) about (.+?)\?*$/iu.exec(d.question.trim())?.[1]
  const first = asked.replace(/^\p{Lu}/u, (one) => one.toLowerCase())
  return before ? `${before} ${asked}` : own && act && !IT.test(act) ? `${act.replace(/^\p{Ll}/u, (one) => one.toUpperCase())}: ${first}` : about ? `About ${about}: ${first}` : asked
}
export const keyOf = (agents: string[], words: string, decision?: string): string => `${decision ?? ''}|${[...agents].sort().join()}|${plain(words)}`
