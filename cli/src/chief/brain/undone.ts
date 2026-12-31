/**
 * What they ordered and an agent has not done is Chief's own open work, and nobody's failure. They heard it as an
 * agent's grave fault, that it had not written to whom they had named (2026-12-29). It stands on no page, and that agent is told again, once, by itself: they
 * hear that it was. Only what cannot be taken back is asked about.
 */
import { content, plain, saysNot, type Tongue } from './heard.js'

/** That something was not done. */
const LEFT = /\b(?:never|(?:did|has|have|had|does)(?: not|n['’]?t)|failed to|fails to|forgot|ignored|neglected|skipped|has yet to|no one|nobody)\b|(?:^|\s)(?:chưa|không hề|quên|bỏ qua)(?=\s)/iu
/** And that it had been asked for. */
const ASKED = /\b(?:you|they|the (?:person|owner|user)) (?:had |have |just )?(?:said|asked|told|wanted|ordered|requested|decided)\b|\b(?:your|their|the (?:person|owner|user)['’]s) (?:orders?|words?|request|answer|decision)\b|\bas (?:asked|told|ordered|requested)\b|(?:^|\s)(?:như|theo) (?:lời|ý|yêu cầu)|(?:^|\s)(?:anh|người dùng) (?:đã )?(?:bảo|dặn|yêu cầu)(?=\s)/iu
/** It tried, or it is said why not: that is news. */
const WHY = /\b(?:because|since|due to|until|could(?: not|n['’]?t)|cannot|can['’]?t|unable|missing)\b|\b(?:find|found|get|got|reach(?:ed)?|manage[d]?|finish(?:ed)?|complete[d]?|succeed(?:ed)?)\b|:\s+(?:the|its|there|it)\b[^:]*\b(?:is|are|was|were)\b|(?:^|\s)(?:vì|tại|không được|không thể|thiếu)(?=\s)/iu
/** What was not done is what they wanted: ", as you asked", ": you told it to wait". */
const OBEYS = /[,:]\s*(?:just |exactly )?(?:as )?(?:you|they|the (?:person|owner|user)) (?:just )?(?:said|asked|told|wanted|ordered|requested|decided)\b|(?:^|\s)(?:theo|đúng) (?:lời|ý|yêu cầu)(?=\s)/iu
/** An order that something is not to happen, or is to stay, is done by just that. */
const HOLDS = /^(?:(?:no|không)[.!]*$|(?:(?:no|yes|ok|okay|không|có)\s*[,.:–-]+\s*|please )*(?:wait|hold|leave|keep|stop|pause|skip|nothing|nobody|khoan|đừng|để|giữ|chờ|đợi|chưa)(?=\s|[.,!]|$))/iu
/** A line that tells of it: none for the page. "Mail has not sent the letters: you told it to wait" had been cut from it as well. */
export const tellsUndone = (line: string): boolean => LEFT.test(line) && ASKED.test(line) && !WHY.test(line) && !OBEYS.test(line)

/** An order of theirs that went through Chief. */
export interface Order { agent: string; who: string; words: string; /** It is at work now: that it is not done yet is news like any other. */ isAtWork: boolean }
/** The order of theirs, of [orders], the newest last, that [sentence] says was left undone. */
export function undoneIn(sentence: string, orders: Order[]): Order | undefined {
  if (!LEFT.test(sentence) || sentence.trim().endsWith('?') || WHY.test(sentence)) return undefined
  const said = new Set(content(sentence)), isBlame = ASKED.test(sentence)
  const its = orders.filter(({ who, isAtWork }) => ` ${plain(sentence)} `.includes(` ${plain(who)} `) && (isBlame || !isAtWork)).filter(({ words }) => !HOLDS.test(words.trim()) && !saysNot(words))
  const shared = ({ words, who }: Order): number => { const name = new Set(content(who)); return new Set(content(words).filter((word) => said.has(word) && !name.has(word))).size }
  return its.toReversed().find((one) => shared(one) > 0)
}
/** Said instead, once: that it was told again, or as a question that their yes answers. After that only how it stands. */
export function undoneSaid({ who, words }: Order, how: 'told' | 'asks' | 'stands', tongue: Tongue): string {
  if (how === 'told') return tongue === 'vi' ? `${who} chưa làm việc này. Đã nhắc lại rồi.` : `${who} has not done this yet. I've told it again.`
  const what = words.replace(/[.!?…]+\s*$/, '').replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLowerCase()), short = what.length <= 80 ? what : `${what.slice(0, 60).replace(/[\s,;:–-]+\S*$/u, '')}…`
  if (tongue === 'vi') return `${who} chưa làm việc này: ${short}.${how === 'stands' ? '' : ' Nhắc lại nhé?'}`
  return `${who} has not done this yet: ${short}.${how === 'stands' ? '' : ' Shall I tell it again?'}`
}
