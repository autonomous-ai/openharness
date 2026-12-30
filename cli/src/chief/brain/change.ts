/**
 * They change their mind just after it was sent. By then the next question may be before them, and "no, I meant white" went to its
 * agent as the answer; "cancel that" was met with nothing, as if it had been done. What was sent is sent: they are asked, by name,
 * whether that agent is told, and it goes with their yes.
 */
import type { Decision } from '../types.js'
import { asksByNo, asksDecided, clauses, content, decidedOf, doubts, isAbout, isForChief, isGlad, isNo, isOrder, isQuestion, isYes, isYesOrNo, optionOf, plain, shares, understood, type Tongue } from './heard.js'
import { yesOrNoIn } from './other.js'
import { bareOption, SAID, sayable } from './speech.js'
import { holdsBack, led } from './words.js'

/** What was sent last, and the question it answered where it was an answer. */
export interface Gone { agents: string[]; decision?: Decision }

const CHANGED = /(?:^| )(?:(?:and )?(?:did|have) (?:i|we) change(?:d)? (?:my|our) mind|(?:và )?(?:mình |tôi |anh |chị )?có (?:đổi ý|thay đổi ý kiến))(?: |$)/u

/** A question about a change can stand alone, without "what did I decide?". */
export const asksChanged = (heard: string): boolean => CHANGED.test(plain(heard))

const fill = (said: string, by: Record<string, string>): string => said.replace(/\{(\w+)\}/gu, (_, name: string) => by[name] ?? '')

/** Compare the choices on the same question by their words. The option numbers can move. */
export function callsSaid(heard: string, decisions: Decision[], tongue: Tongue): string | undefined {
  const change = asksChanged(heard)
  if (!change && !asksDecided(heard)) return undefined
  const subject = content(plain(decidedOf(heard)).replace(CHANGED, ' ').trim().replace(/^về | không$/gu, ''))
  if (!subject.length) return undefined
  const answers = decisions.filter(d => (d.how === 'said' || d.how === 'typed') && d.called)
    .sort((a, b) => a.called!.localeCompare(b.called!) || (a.w ?? '').localeCompare(b.w ?? ''))
  const names = (text: string): boolean => {
    const words = content(text)
    return subject.every(word => words.includes(word))
  }
  const named = answers.filter(d => names(d.topic ?? ''))
  if (!change && !named.length) return undefined
  const matches = named.length ? named : answers.filter(d => names(d.question))
  const last = matches.at(-1)
  if (!last) return SAID.noDecision[tongue]
  const calls = matches.filter(d => plain(d.question) === plain(last.question) && plain(d.topic ?? '') === plain(last.topic ?? ''))
  const option = (d: Decision): string => sayable((typeof d.call === 'number' ? d.options[d.call] : d.words) ?? '', 80).replace(/[.!?…]+$/u, '')
  const chose = option(last)
  if (!chose) return SAID.noDecision[tongue]
  const reason = sayable(last.reason ?? '', 90).replace(/[.!?…]+$/u, '')
  const why = reason ? ' ' + fill(SAID.gaveReason[tongue], { reason: reason.replace(/^The /u, 'the ') }) : ''
  const answer = fill(SAID.chose[tongue], { option: chose })
  if (!change) return answer + why
  if (calls.length === 1) return `${answer} ${SAID.oneDecision[tongue]}${why}`
  const previous = calls.findLast(d => option(d) && plain(option(d)) !== plain(chose))
  if (!previous) return fill((calls.length === 2 ? SAID.choseAgain : SAID.choseEachTime)[tongue], { option: chose }) + why
  return fill(SAID.changedChoice[tongue], { was: option(previous), option: chose }) + why
}
/** Whom to tell, in what words, and how that is asked. */
export interface Change { agents: string[]; words: string; said: string }

/** What goes before the word that counts. */
const LED = /^(?:(?:no|nope|nah|wait|oh|hey|sorry|hmm?|well|ok|okay|actually|rather|i mean|i meant|i said|make (?:it|that)|let s|go with|use|take|à|ơ|không|khoan|đã|nhầm|không phải|ý là) )+/u
const NOT = /^(?:not|không phải|đừng) (?:the )?/u
const OTHER = /^(?:(?:the|cái) )?(?:other|kia)(?: (?:one|cái|cơ))?$/u
/** They want back what was sent, whatever is before them. */
const BACK = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'no', 'stops'])}(?:(?:cancel|undo|scratch|revert) (?:that|it|this)|cancel|(?:i )?(?:have |ve )?changed my mind|take (?:it|that) back|don t (?:send|do) (?:it|that)|huỷ (?:nó|đi|cái đó)|hủy (?:nó|đi|cái đó)|rút lại|đổi ý(?: rồi)?|đừng (?:gửi|làm)(?: nữa)?)(?: (?:please|now|again|nhé|đi))*$`, 'u')
/** One of these at least is in what halts it: "Sorry" alone halts nothing. */
const HALTS = /(?:^| )(?:no|nope|nah|wait|not yet|không|khoan|nhầm)(?= |$)/u
/** And these only where nothing else was asked since, or that in the same breath: "no" alone is its answer. */
const HALT = /^(?:(?:no|nope|nah|wait|oh|sorry|actually|not yet|à|ơ|không|khoan|đã|nhầm|rồi)(?: |$))+$/u

/** So does this, where nothing was asked since: "never mind", right after "Sent to Van!", was met with silence, and Van went on with it. */
const NEVER = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'stops'], 'you know what')}(?:never ?mind|forget (?:it|that|about (?:it|that))|bỏ đi|quên đi)(?: (?:it|that|then|please|now|nhé|đi))*$`, 'u')

/** They stop what has just been sent, whatever else is before them: "wait, no", "undo that". */
export const halts = (heard: string): boolean => { const words = plain(heard); return BACK.test(words) || NEVER.test(words) || (HALT.test(words) && HALTS.test(words)) }

/** The words of a change are Chief's own, and what it asks about it says as much in fewer. */
export const isChange = (words: string): boolean => /(?:, instead of my last answer\.|, thay cho câu trả lời vừa rồi\.|^Please wait with that: I changed my mind\.|^Khoan làm việc vừa rồi nhé, đổi ý rồi\.)$/u.test(words)

const asks = (d: Decision): string => `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''}`
/** What of [heard] changes what was just sent ([last]). [asked]: what is before them since. [isFirst]: that was put in the same
 *  breath or just after it, and this is the first they say since. */
export function changeOf(heard: string, last: Gone | undefined, asked: Decision | undefined, isFirst: boolean, nameOf: (agent: string) => string, tongue: Tongue): Change | undefined {
  if (!last?.agents.length || /\?\s*$/.test(heard)) return undefined
  const said = plain(heard)
  // "Not yet", with a question before them, says whether to do that: a yes to "Shall I tell Site to wait with it?" stopped the one before it.
  if (asked && holdsBack(said)) return undefined
  const rest = said.replace(LED, ''), d = last.decision, isVi = tongue === 'vi', who = nameOf(last.agents[0]!)
  if (d && last.agents.length === 1 && typeof d.call === 'number' && rest && !(asked && (shares(rest, asks(asked)) || optionOf(asked.options, rest) !== undefined))) {
    const isTwo = d.options.length === 2, isNot = NOT.test(rest), named = understood(d, rest.replace(NOT, '')), option = typeof named === 'object' && !isYes(rest) && !isNo(rest) ? named.option : undefined
    // Not that one, of two, is the other.
    const other = isTwo && (OTHER.test(rest) || (isNot && option === d.call)) ? 1 - d.call : isNot ? undefined : option
    if (other !== undefined && other !== d.call) {
      const wish = bareOption(d.options[other]!), small = wish.replace(/^\p{Lu}(?=\p{Ll})/u, (first) => first.toLowerCase())
      return { agents: last.agents, words: isVi ? `${wish}, thay cho câu trả lời vừa rồi.` : `${wish}, instead of my last answer.`, said: isVi ? `[curious] Nhắn ${who}: ${small}, thay cho câu trước nhé?` : `[curious] Shall I tell ${who}: ${small} instead?` }
    }
  }
  if (!BACK.test(said) && !(NEVER.test(said) && (asked === undefined || isFirst)) && !(HALT.test(said) && HALTS.test(said) && (asked === undefined || (isFirst && said !== 'wait' && !said.split(' ').every(isNo))))) return undefined
  const all = last.agents.length === 1 ? who : isVi ? 'họ' : 'them'
  return { agents: last.agents, words: isVi ? 'Khoan làm việc vừa rồi nhé, đổi ý rồi.' : 'Please wait with that: I changed my mind.', said: isVi ? `[curious] Nhắn ${all} khoan làm nhé?` : `[curious] Shall I tell ${all} to wait with it?` }
}

/** The first they say after "Sent!" and the next question in one breath is an answer to that one only where it says so: a yes, a no or an
 *  option of it, or something about it. "No, green" and "only the front" went there, and were for the door. */
export function isForNext(heard: string, asked: Decision): boolean {
  if (isYesOrNo(heard) || isQuestion(heard) || isForChief(heard) || isOrder(heard) || doubts(heard) || isGlad(heard)) return true
  const isOne = (words: string): boolean => { const choice = understood(asked, words); return typeof choice === 'object' && choice.sure }, word = yesOrNoIn(heard)
  // "Yes, but not on Friday": what takes a yes was just asked.
  if (isOne(heard) || (word !== undefined && isYes(word) && isOne(word))) return true
  return clauses(heard).some((one) => !isYesOrNo(one) && isAbout(one, `${asks(asked)} ${asked.facts.join(' ')} ${asked.why}`))
}

/** "Chưa được" is one no: its second word alone would be a yes, and "Open it, đúng không?" came back to that. */
const NOT_YET = /(?:^| )(?:không|chưa|chẳng|chả) (?:được|có|ổn|ok|oke|okay|đúng|phải)(?= |$)/gu
/** "No, okay?" is a no: what stands right behind it wants their nod, and turns nothing. */
const NO_OKAY = /(?:^| )(no|nope|nah) (?:ok|okay|alright|fine)$/u
const BETWEEN = new Set('wait actually sorry hmm hm oh well i mean meant uh um à ơ mà khoan đã thì là'.split(' '))
/** Both yes and no, and nothing else: the last of them, which they are asked about. "No, wait, yes" had gone as it was. "Được chưa?" is neither. */
export function lastOf(heard: string): string | undefined {
  if (asksByNo(heard)) return undefined
  const all = plain(heard).replace(NOT_YET, ' không').trim().split(' ').filter((word) => !BETWEEN.has(word)), kind = all.map((word) => word === 'thôi' || isNo(word) ? 'no' : isYes(word) ? 'yes' : undefined)
  return all.length > 1 && !kind.includes(undefined) && kind.includes('yes') && kind.includes('no') ? NO_OKAY.exec(plain(heard))?.[1] ?? kind.at(-1) : undefined
}
