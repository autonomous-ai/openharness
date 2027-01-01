/**
 * What they said of a part, to a question that is still open: it stands with that question until it is settled. "The girl still needs the beach folder." "So keep that one, and delete the rest?" "Yes."
 * had read back "delete the nine folders?", made of the option alone, and the yes to that deleted them all (2027-01-01).
 */
import type { Decision } from '../types.js'
import { content, isOrder, isQuestion, isYesOrNo, plain, shares, within, type Tongue } from './heard.js'
import { wantsAll } from './narrows.js'
import { asksThemAgain, sentences } from './speech.js'
import { behindAnswer, isMore, limitsIt, notThose, REMOVES, staysOf } from './second.js'

type Asked = Pick<Decision, 'question' | 'spoken' | 'options'>
const LEAVES = /(?:^| )(?:nothing (?:is|gets|goes)|hold|for now|not yet|wait|để sau|khoan|đợi|chờ|hoãn)(?= |$)/u
/** "The beach folder can go.", to "Delete the nine folders?": what goes, and no part that stays. */
const GOES = [/^(?:(?:only|just) )?(.+?) (?:can|may|could|should) go$/iu, /^(?:I am|I['’]m|we are|we['’]re) done with (.+)$/iu, /^(?:I|we) (?:don['’]t|do not|no longer) need (.+?)(?: any ?more| any longer)?$/iu, /^(?:chỉ |mỗi )?(.+?)(?: thì)? (?:bỏ|xóa|xoá) (?:được|đi)(?: rồi)?$/iu, /^(?:anh |em |mình |tôi )?không cần (.+?)(?: nữa)?$/iu]
const ofIt = ({ question, spoken, options }: Asked): string => `${question} ${spoken} ${options.join(' ')}`
/** What a yes is to: the last sentence, behind its dash. "So I'll hold it — should the page go online without that?" holds nothing off. */
const lastOf = (before: string): string => sentences(before).at(-1)?.split(/\s[–—-]\s/u).at(-1) ?? ''
const newIn = (part: string, d: Asked): string => { const of = new Set(content(ofIt(d))); return content(part).filter((word) => !of.has(word)).join(' ') }

/** Chief's sentence speaks of that part, or keeps one: "Then keep those two and delete the rest?", to "I need two of those for the calendar." */
export const speaksOf = (d: Asked, part: string, before: string): boolean => shares(newIn(part, d), before) || staysOf(lastOf(before), ofIt(d)) === 'part' || (REMOVES.test(plain(ofIt(d))) && REMOVES.test(plain(lastOf(before))))
/** "Then keep those two and delete the rest?": whatever stays, the others go. */
const TAKES_REST = /(?:^| )(?:delete|remove|erase|clear|drop|throw away|wipe|trash|xóa|xoá|gỡ|bỏ|dọn) (?:(?:all|of|the|hết|mấy|những|các|cái|phần) )*(?:rest|others?|remaining|còn lại|kia)(?= |$)/u
/** Chief's own sentence [before] leaves all of it as it is, or for later: a yes to that is a yes to no part of the order. */
export const leavesAll = (d: Asked, before: string): boolean => LEAVES.test(plain(lastOf(before))) || (!TAKES_REST.test(plain(lastOf(before))) && ['all', 'unsure'].includes(staysOf(lastOf(before), ofIt(d)) ?? ''))
/** Their words as they stand behind the order: what goes is all that goes. */
function asPart(one: string, d: Asked, tongue: Tongue): string {
  const goes = REMOVES.test(plain(ofIt(d))) ? GOES.map((way) => way.exec(one)?.[1]).find((it) => it !== undefined) : undefined
  return goes === undefined ? one : `${tongue === 'vi' ? 'nhưng chỉ' : 'but only'} ${goes.replace(tongue === 'vi' ? /^\p{Lu}(?=\p{Ll}+ \p{Ll})/u : /^(?:The|That|Those|This|These|My|Our)(?= )/u, (word) => word.toLowerCase())}`
}
/** Their words of a part of [d], in what was said since it was put to them. "Delete all of them." ends that, and so does a no to the whole. */
export function standsWith(d: Asked, since: ReadonlyArray<{ heard: string; said: string }>, tongue: Tongue): string | undefined {
  const of = ofIt(d), words: string[] = []
  for (const { heard, said } of since) {
    const one = behindAnswer(heard).trim().replace(/[\s.!…]+$/u, ''), stays = staysOf(heard, of)
    // "Not all of them." and "Just the ski trip." name a part too.
    const isPart = REMOVES.test(plain(of)) && (notThose(one, of) || limitsIt(one.replace(/^just (?=(?:the|those|these|my|our) )/iu, 'only ')))
    if (!isPart && (stays === 'all' || wantsAll(heard))) { words.length = 0; continue }
    if (!isPart && (!isMore(one) || isYesOrNo(heard) || isQuestion(heard) || within(one, of) || (stays === undefined && isOrder(one)))) continue
    // Where no rule knows it for a limit, Chief took it up in its own sentence, and not to have it said once more.
    const isNew = newIn(one, d), part = asPart(one, d, tongue)
    if ((stays !== undefined || limitsIt(heard) || isPart || (isNew !== '' && !asksThemAgain(said) && shares(isNew, said))) && !words.some((had) => plain(had) === plain(part))) words.push(part)
  }
  return words.length ? words.join(', ') : undefined
}
