/**
 * An order to one agent, however it is put: "Let Lamp print the map", "I want Lamp to …", "Lamp should …", "Lamp, …", "Để Lamp in bản đồ". Beside a question of another agent's that is open it is no answer to that:
 * "Lamp, draw all of them but the last one.", to "Delete the 9 old photo folders?" of Otter's, had deleted all nine, and Lamp heard nothing (2027-01-01).
 */
import type { ChiefAgent, Decision } from '../types.js'
import { isQuestion, isYesOrNo, plain, shares } from './heard.js'
import { mentioned, NAMED } from './names.js'

/** What leads up to it. */
const LEADS = String.raw`(?:(?:and|also|but|then|please|so|ok|okay|oh|uh|um|hmm|hey|well|right|now|maybe|perhaps|by the way|wait|hold on|for|khoan|này|và|rồi|còn|nhưng|mà|với lại|à|ờ|ừm|tiện thể|thì)[\s,]+)*`
/** What one is to have or to see is said of the matter itself: "Lamp should have a copy first", "Lamp must not lose them". What it is to keep is, where the question has a word of it. */
const HAS = /^(?:(?:not|never|also|still|không|chưa|đừng) )*(?:have|has|lose|see|get|need|know|be|look|stay|remain|có|cần|xem|biết|mất|còn)(?= |$)/u, KEEPS = /^(?:(?:still|also|not) )*(?:keep|giữ(?: lại)?) /u
/** "Lamp can wait.", "Lamp should decide that.": of the question, or of whose turn it is. */
const OF_TURN = /^(?:not |just |also )?(?:wait|decide|choose|pick|answer|help|go|come|say|speak|talk|start|continue|handle|take (?:it|that|care|over)|do (?:it|that|this|them|so)|chờ|đợi|quyết|chọn|trả lời|nói|giúp|làm (?:đi|nó|việc đó))(?= |$)/u
/** Words for what was asked about, with no name of it. */
const THOSE = /(?:^| )(?:ones?|them|those|these|rest|others?|mấy cái|chúng|còn lại)(?= |$)/u
/** "Lamp, not Otter", "Lamp, too", "Lamp, the second one": nothing that is to be done. */
const DOES = /^(?!(?:not|no|too|also|as|and|or|the|a|an|that|this|i|we|it|is|was|has|had|cũng|và|hay|hoặc|không|chứ|cái|là|rằng|rồi|xong|đã|đang|vừa|mới) )(?:\S+ )+\S+$/u

/** Those whom an order beside [d] may be for: not its own, and none that the question itself names. */
export function othersThan(agents: ChiefAgent[], d: Pick<Decision, 'agent' | 'question' | 'spoken' | 'options'>): ChiefAgent[] {
  const named = mentioned(agents, matterOf(d)).map(({ agent }) => agent.id)
  return agents.filter(({ id }) => id !== d.agent && !named.includes(id))
}
export const matterOf = ({ question, spoken, options }: Pick<Decision, 'question' | 'spoken' | 'options'>): string => `${question} ${spoken} ${options.join(' ')}`
/** [matter]: all that the open question says. Undefined where it is none, or where it may be said of that. */
export function orderToOne(words: string, agents: ChiefAgent[], matter: string): { agent: string; words: string } | undefined {
  const all = words.normalize('NFC').trim()
  if (isQuestion(all)) return undefined
  for (const { agent, heard, score } of mentioned(agents, all)) {
    if (score < NAMED) continue
    const name = heard.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/ /gu, '[\\s-]+')
    const take = (way: string): string | undefined => new RegExp(`^${LEADS}${way}(\\S[^]*)$`, 'iu').exec(all)?.[1]?.trim()
    // Chief is to tell it: whatever it is to do, it is that one's.
    const passed = take(`(?:(?:tell|ask|remind|message) ${name}(?: to |: ?)|(?:nói|kêu|bảo|nhờ|nhắn|dặn)(?: với)? ${name}(?::| thì| rằng)? |let ${name} know (?:that )?)`)
    // Said to it, or wanted of it.
    const told = take(`(?:(?:let|have|get|make) ${name}(?: to)? (?!know )|(?:i|we)(?:['’]d)? (?:just |also |really )*(?:want|need|(?:would )?like) ${name} to |(?:để|cho) ${name}(?: thì)? |(?:tôi|anh|em|chị|mình) (?:muốn|cần) ${name} |${name}(?: ơi| à| này| ạ| nè)?\\s*(?:[,:]|[.?…]+(?=\\s)) ?|${name} ơi )`)
    // Said of it: "Lamp can print it", "And Lamp prints the map", "Lamp in bản đồ nhé".
    const of = told === undefined ? take(`${name} (?:should|must|can|could|ought to|has to|needs to|is to|phải|nên|cần|cứ|hãy|thì) `) ?? (/^(?:and|then|also|và|rồi) /iu.test(all) ? verbOf(take(`${name} (?=\\S+s )`)) : undefined) ?? (/(?:^| )(?:đi|nhé|nha)(?=\s*(?:[,.!]|$))/iu.test(all) ? take(`${name} `) : undefined) : undefined
    // "Keep the map, Lamp."
    const act = passed ?? told ?? of ?? new RegExp(`^(\\S[^]*?)\\s*, ?${name}(?: ơi| nhé| nha)?[.!…]*$`, 'iu').exec(all)?.[1]
    if (act === undefined || (of !== undefined && OF_TURN.test(plain(act))) || !DOES.test(plain(act)) || isYesOrNo(act) || (passed === undefined && (HAS.test(plain(act)) || (KEEPS.test(plain(act)) && (THOSE.test(plain(act)) || shares(plain(act).replace(KEEPS, ''), matter)))))) continue
    return { agent: agent.id, words: act.replace(/^\p{Ll}/u, (one) => one.toUpperCase()) }
  }
  return undefined
}
/** "prints the map, but keeps the colors", as it is told to do it. */
const verbOf = (act: string | undefined): string | undefined => act?.replace(/(^|[,;] (?:but |and )?|(?: and | but ))(\p{L}{2,}[^s\W])s(?= )/giu, '$1$2')
