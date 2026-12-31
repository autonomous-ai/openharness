/**
 * What an agent asks, told by Chief with its name: a yes to it is for that agent alone, and is read back as the answer to its question before it goes. It is taken from
 * the agent's own last message, by code, and only where that asks and nobody has answered it.
 */
import type { ChiefAgent, Reader } from '../types.js'
import { isOrder, plain, tongueOf, type Tongue } from './heard.js'
import { sentences, takesYes } from './speech.js'

/** An agent's own question, before them: a yes to it is read back as the answer to that agent. [words]: what the answer says yes to. */
export interface Quote { agent: string; words: string }

/** So long a question can be read back. */
const MOST = 160
/** What [agent] asks in its last word, where that waits for an answer. */
export async function asksNow(agent: ChiefAgent, reader: Pick<Reader, 'read'>): Promise<string | undefined> {
  const last = (await reader.read(agent.id, { limit: 1, by: 'agent' }).catch(() => [])).at(-1)
  return !last || last.n <= agent.answered ? undefined : sentences(last.text.replace(/\s+/gu, ' ')).findLast((one) => one.endsWith('?') && one.length <= MOST)
}

const ASKS: Record<Tongue, RegExp> = {
  en: /^.*?\b(?:shall|should|can|could|may|must) I (?:please )?|^.*?\b(?:do you |would you |you )?(?:want|like) me to /iu,
  vi: /^(?:.*?[:“"«]\s*)?(?:(?:vậy|có muốn|muốn|thế|có nên|để|em|mình|tôi|con|có|nên) )*/iu,
}
/** What a yes to [question] says yes to: "tell Shop to wait", of "Docs asks: shall I tell Shop to wait?". Undefined: it asks for nothing to be done. */
const toDo = (question: string, tongue: Tongue): string | undefined => {
  if (!takesYes(question) || tongueOf(question) !== tongue) return undefined
  const bare = question.replace(/[\s?”"»]+$/u, ''), words = bare.replace(ASKS[tongue], '')
  if (tongue === 'en' && words === bare) return undefined
  const its = words.replace(tongue === 'vi' ? /,?(?: (?:được|đúng|phải|thật) không| luôn nhé| nhé| nha| không| chứ| hả| à)$/iu : /$^/u, '').trim().replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLowerCase())
  return plain(its).split(' ').length < 2 ? undefined : its
}
/** The same of what [asked] is in that agent's own words, else of [question] as Chief told it. Undefined: a yes is no answer to it. */
export function yesTo(question: string, asked: string | undefined, tongue: Tongue): string | undefined {
  const own = asked !== undefined && asked.length <= MOST ? asked : undefined, its = (own && toDo(own, tongue)) ?? toDo(question, tongue)
  if (its !== undefined) return its
  const whole = own ?? question
  return takesYes(whole) && whole.length <= MOST ? whole : undefined
}
const LEADS: Record<Tongue, RegExp> = { en: /^(?:(?:so|okay|ok|then)[, ]+)*(?:(?:do |did )?you mean[,: ]+)?/iu, vi: /^(?:(?:vậy|thế|tức) (?:là )?)?(?:ý (?:bạn|anh|chị|em) là[,: ]+)?/iu }
const TAGS: Record<Tongue, RegExp> = {
  en: /[\s,;—–-]*(?:,? (?:yes|right|okay|ok|correct|is that right))?$/iu,
  vi: /[\s,;—–-]*(?:(?:đúng ý (?:chưa|không|chứ)|đúng (?:không|chưa)|phải không|được không|được chứ|vậy nhé|vậy nha|nhé|nha|nhỉ|hả|à)[\s,]*)*$/iu,
}
/** Such a question says nothing that could go as it is: "Should it be once a day?" */
const HAS_TO_TURN = /^(?:do|does|did|should|shall|is|are|was|were|would|could|can|will|may|has|have (?:you|they|we)|(?:có|liệu) .* không$)(?= |$)/u
/** What Chief asks them back, as what a yes to it sends: "save it every five minutes, not every one" of "Save it every five minutes, not every one, yes?".
 *  Undefined: no yes answers it, or it cannot be said as it stands. */
export function asTold(question: string, tongue: Tongue): string | undefined {
  if (!takesYes(question) || question.length > MOST) return undefined
  const its = question.replace(/[\s?]+$/u, '').replace(LEADS[tongue], '').replace(TAGS[tongue], '').trim()
  return HAS_TO_TURN.test(plain(its)) || plain(its).split(' ').length < 2 ? undefined : `${its.charAt(0).toUpperCase()}${its.slice(1)}`
}
/** "Did you mean …?", also behind something else in the same sentence. */
const MEANS: Record<Tongue, RegExp> = { en: /^.*?\b(?:(?:do|did) you (?:mean|want)|you (?:mean|want))\b[,: ]*(?:that )?/iu, vi: /^.*?(?<!\p{L})ý (?:(?:bạn|anh|chị|em|mình) )?là[,: ]*(?:muốn )?/iu }
/** Such a beginning says how something is, and asks for nothing. */
const REMARKS = /^(?:that|this|it|there|these|those|they|he|she|i|we)(?: s| is| are| was| has| m| ve)(?= )|^(?:(?:cái|câu|chuyện|việc|phần) )?(?:đó|này|đấy|đây) /u
const DOES: Record<Tongue, string> = { en: '(?:should|shall|must|can|could|to|has to)', vi: '(?:nên|sẽ|cần|phải|cứ|được)' }
/** What is no question by itself, but the rest of what stands before it: "every five minutes, not every one?" */
const GOES_ON = /^(?:not|and|but|or|instead|rather|không|chứ|mà|nhưng|và|hay|thay)(?= |$)/u
const either = (names: readonly string[]): string => names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|') || '(?!)'
/** What a question of Chief's own asks for, without what it says beside that: "pay them", of "Harbor builds and tests, not the bills — did you mean Walnut should pay them?".
 *  [who]: the names, that of the agent that waits first. [acts]: how the options begin. [to]: who is to do it. Undefined: it only asks. */
export function askedIn(question: string, who: readonly string[], acts: readonly string[], tongue: Tongue): { act: string; to?: string } | undefined {
  const names = either(who), bare = question.replace(/[\s?]+$/u, '').replace(TAGS[tongue], '').replace(new RegExp(`,? (?:and not|not|instead of|chứ không phải|không phải) (?:${names})$`, 'iu'), '').trim()
  // "Docs should pay them", "should it delete them", "Docs xoá chúng": who is to do it is no part of what is done.
  const subject = new RegExp(`^(?:so )?(?:${DOES[tongue]} )?(?:(${names})|it|they|nó)(?: ${DOES[tongue]})? (?=\\S)`, 'iu')
  const known = (name: string | undefined): string | undefined => who.find((one) => one.toLowerCase() === name?.toLowerCase())
  const actOf = (words: string, by?: string): { act: string; to?: string } => { const its = subject.exec(words), act = words.slice(its?.[0].length ?? 0), to = known(its?.[1]) ?? by; return { act: `${act.charAt(0).toUpperCase()}${act.slice(1)}`, ...(to !== undefined && { to }) } }
  // "That was Magnet's question, should I tell Magnet to delete them?"
  const tells = new RegExp(tongue === 'vi' ? `^.*(?<!\\p{L})(?:bảo|nhắn|nhờ|nói) (${names}) (?=\\S)` : `^.*\\bI (?:tell|ask|have|get|let) (?:(${names})|it|them) (?:to )?(?=\\S)`, 'iu').exec(bare)
  if (tells) return actOf(bare.slice(tells[0].length), known(tells[1]))
  const meant = bare.replace(MEANS[tongue], '')
  if (meant !== bare) return actOf(meant)
  const begins = (words: string): boolean => acts.includes(plain(words).split(' ')[0]!) || isOrder(words)
  const parts = [...bare.matchAll(/\s[—–-]\s|[,;:]\s/gu)].map(({ index, 0: at }) => ({ says: bare.slice(0, index), asks: bare.slice(index + at.length), isBreak: !at.startsWith(',') })).filter(({ says }) => !begins(says) && isRemark(says, who))
  const its = parts.find(({ asks }) => begins(asks) || begins(actOf(asks).act)) ?? parts.find(({ asks, isBreak }) => isBreak && !GOES_ON.test(plain(asks)))
  return its && actOf(its.asks)
}
/** [words] of Chief's own speak of who does what, or of itself: no agent is told that. */
export const isRemark = (words: string, who: readonly string[]): boolean => REMARKS.test(plain(words)) || /(?:^| )(?:i|me|my|you mean)(?= |$)/u.test(plain(words)) || new RegExp(`(?<!\\p{L})(?:${either(who)})(?!\\p{L})`, 'iu').test(words)
/** The answer as it goes to that agent, and how it is read back before that: with its question whole where that asks for nothing to be done. */
export const yesWords = (words: string, tongue: Tongue): string => {
  const isVi = tongue === 'vi'
  return words.endsWith('?') ? `${isVi ? 'Có, trả lời câu' : 'Yes, to the question'}: ${words}` : `${isVi ? 'Có' : 'Yes'}: ${words}.`
}
export const yesSaid = (who: string, words: string, tongue: Tongue): string => {
  const isVi = tongue === 'vi'
  return words.endsWith('?') ? `${isVi ? `Trả lời ${who} là có, câu` : `Tell ${who} yes, to the question`}: ${words}` : isVi ? `Trả lời ${who} là có: ${words} nhé?` : `Tell ${who} yes: ${words}?`
}
