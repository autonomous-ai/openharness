/**
 * They change their mind just after it was sent. By then the next question may be before them, and "no, I meant white" went to its
 * agent as the answer; "cancel that" was met with nothing, as if it had been done. What was sent is sent: they are asked, by name,
 * whether that agent is told, and it goes with their yes.
 */
import type { Decision } from '../types.js'
import { bareOption } from './speech.js'
import { isNo, isYes, optionOf, plain, shares, understood, type Tongue } from './heard.js'

/** What was sent last, and the question it answered where it was an answer. */
export interface Gone { agents: string[]; decision?: Decision }
/** For so long after it was sent. */
export const CHANGE_MS = 2 * 60_000
/** Whom to tell, in what words, and how that is asked. */
export interface Change { agents: string[]; words: string; said: string }

/** What goes before the word that counts. */
const LED = /^(?:(?:no|nope|nah|wait|oh|hey|sorry|hmm?|well|ok|okay|actually|rather|i mean|i meant|i said|make (?:it|that)|let s|go with|use|take|à|ơ|không|khoan|đã|nhầm|không phải|ý là) )+/u
const NOT = /^(?:not|không phải|đừng) (?:the )?/u
const OTHER = /^(?:(?:the|cái) )?(?:other|kia)(?: (?:one|cái|cơ))?$/u
/** They want back what was sent, whatever is before them. */
const BACK = /^(?:(?:no|wait|oh|sorry|actually|please|chief|à|ơ|thôi) )*(?:(?:cancel|undo|scratch|revert) (?:that|it|this)|cancel|(?:i )?(?:have |ve )?changed my mind|take (?:it|that) back|don t (?:send|do) (?:it|that)|huỷ (?:nó|đi|cái đó)|hủy (?:nó|đi|cái đó)|rút lại|đổi ý(?: rồi)?|đừng (?:gửi|làm)(?: nữa)?)(?: (?:please|now|again|nhé|đi))*$/u
/** And these only where nothing else was asked since: then they would be its answer. */
const HALT = /^(?:(?:no|nope|nah|wait|oh|sorry|actually|not yet|à|ơ|không|khoan|đã|nhầm|rồi)(?: |$))+$/u

const asks = (d: Decision): string => `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''}`
/** What of [heard] changes what was just sent ([last]). [asked]: what is before them since. */
export function changeOf(heard: string, last: Gone | undefined, asked: Decision | undefined, nameOf: (agent: string) => string, tongue: Tongue): Change | undefined {
  if (!last?.agents.length || /\?\s*$/.test(heard)) return undefined
  const said = plain(heard), rest = said.replace(LED, ''), d = last.decision, isVi = tongue === 'vi', who = nameOf(last.agents[0]!)
  if (d && last.agents.length === 1 && typeof d.call === 'number' && rest && !(asked && (shares(rest, asks(asked)) || optionOf(asked.options, rest) !== undefined))) {
    const isTwo = d.options.length === 2, isNot = NOT.test(rest), named = understood(d, rest.replace(NOT, '')), option = typeof named === 'object' && !isYes(rest) && !isNo(rest) ? named.option : undefined
    // Not that one, of two, is the other.
    const other = isTwo && (OTHER.test(rest) || (isNot && option === d.call)) ? 1 - d.call : isNot ? undefined : option
    if (other !== undefined && other !== d.call) {
      const wish = bareOption(d.options[other]!), small = wish.replace(/^\p{Lu}(?=\p{Ll})/u, (first) => first.toLowerCase())
      return { agents: last.agents, words: isVi ? `${wish}, thay cho câu trả lời vừa rồi.` : `${wish}, instead of my last answer.`, said: isVi ? `[curious] Nhắn ${who}: ${small}, thay cho câu trước nhé?` : `[curious] Shall I tell ${who}: ${small} instead?` }
    }
  }
  if (!BACK.test(said) && (asked !== undefined || !HALT.test(said))) return undefined
  const all = last.agents.length === 1 ? who : isVi ? 'họ' : 'them'
  return { agents: last.agents, words: isVi ? 'Khoan làm việc vừa rồi nhé, đổi ý rồi.' : 'Please wait with that: I changed my mind.', said: isVi ? `[curious] Nhắn ${all} khoan làm nhé?` : `[curious] Shall I tell ${all} to wait with it?` }
}

const BETWEEN = new Set('wait actually sorry hmm hm oh well i mean meant uh um à ơ mà khoan đã thì là'.split(' '))
/** Both yes and no, and nothing else: the last of them, which they are asked about. "No, wait, yes" had gone as it was. */
export function lastOf(heard: string): string | undefined {
  const all = plain(heard).split(' ').filter((word) => !BETWEEN.has(word)), kind = all.map((word) => word === 'thôi' || isNo(word) ? 'no' : isYes(word) ? 'yes' : undefined)
  return all.length > 1 && !kind.includes(undefined) && kind.includes('yes') && kind.includes('no') ? kind.at(-1) : undefined
}
