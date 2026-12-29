/**
 * What they ordered and an agent has not done is Chief's own open work, and nobody's failure. They heard it as "the critical issue": the
 * agent "never contacted" whom they had named (2026-12-29). It stands on no page, and in an answer they are asked once whether that
 * agent is told again.
 */
import { content, plain, type Tongue } from './heard.js'

/** That something was not done. */
const LEFT = /\b(?:never|(?:did|has|have|had|does)(?: not|n['’]?t)|failed to|fails to|forgot|ignored|neglected|skipped|has yet to|no one|nobody)\b|(?:^|\s)(?:chưa|không hề|quên|bỏ qua)(?=\s)/iu
/** And that it had been asked for. */
const ASKED = /\b(?:you|they|the (?:person|owner|user)) (?:had |have |just )?(?:said|asked|told|wanted|ordered|requested|decided)\b|\b(?:your|their|the (?:person|owner|user)['’]s) (?:orders?|words?|request|answer|decision)\b|\bas (?:asked|told|ordered|requested)\b|(?:^|\s)(?:như|theo) (?:lời|ý|yêu cầu)|(?:^|\s)(?:anh|người dùng) (?:đã )?(?:bảo|dặn|yêu cầu)(?=\s)/iu
/** A line that tells of it: none for the page. */
export const tellsUndone = (line: string): boolean => LEFT.test(line) && ASKED.test(line)

/** An order of theirs that went through Chief. */
export interface Order { agent: string; who: string; words: string; /** It is at work now: that it is not done yet is news like any other. */ isAtWork: boolean }
/** The order of theirs, of [orders], the newest last, that [sentence] says was left undone. */
export function undoneIn(sentence: string, orders: Order[]): Order | undefined {
  if (!LEFT.test(sentence) || sentence.trim().endsWith('?')) return undefined
  const said = new Set(content(sentence)), isBlame = ASKED.test(sentence)
  const its = orders.filter(({ who, isAtWork }) => ` ${plain(sentence)} `.includes(` ${plain(who)} `) && (isBlame || !isAtWork))
  const shared = ({ words, who }: Order): number => { const name = new Set(content(who)); return new Set(content(words).filter((word) => said.has(word) && !name.has(word))).size }
  return its.toReversed().find((one) => shared(one) > 0)
}
/** Said instead, once: as a question that their yes answers. After that only how it stands. */
export function undoneSaid({ who, words }: Order, isAskedAlready: boolean, tongue: Tongue): string {
  const what = words.replace(/[.!?…]+\s*$/, '').replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLowerCase()), short = what.length <= 80 ? what : `${what.slice(0, 60).replace(/[\s,;:–-]+\S*$/u, '')}…`
  if (tongue === 'vi') return `${who} chưa làm việc này: ${short}.${isAskedAlready ? '' : ' Nhắc lại nhé?'}`
  return `${who} has not done this yet: ${short}.${isAskedAlready ? '' : ' Shall I tell it again?'}`
}
