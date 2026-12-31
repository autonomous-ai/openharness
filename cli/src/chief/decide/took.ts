/**
 * What Chief answered for them (auto.ts), as they hear of it: in the next talk, whoever begins it, first and in one breath. "I took two for you: Site opens it on
 * Monday, and Docs keeps the short title." No talk is begun for that. They may ask for them, and have one of them another way.
 */
import { choiceOf } from '../brain/choice.js'
import { chosenOf, content, isNo, isQuestion, isYesOrNo, offers, plain, tongueOf, understood, type Tongue } from '../brain/heard.js'
import { bareOption, COUNTS, inSentence, startsDoing } from '../brain/speech.js'
import type { Decision } from '../types.js'
import { count, MOST_WORDS, ONLY_SAYS, takes, THEIR_VOICE } from './advice.js'

/** By name at once; more are a number. */
export const BY_NAME = 3

const third = (verb: string): string => (verb === 'be' ? 'is' : verb === 'have' ? 'has' : /(?:s|x|z|ch|sh|o)$/u.test(verb) ? `${verb}es` : /[^aeiou]y$/u.test(verb) ? `${verb.slice(0, -1)}ies` : `${verb}s`)
/** Of a question that they never heard: "keep it" says nothing then, and the question has the words for it. */
const VAGUE = /(?:^| )(?:it|them|that|this|one|nó|cái đó|vậy)(?= |$)/u
/** "Site opens it on Monday", "Docs keeps the short title", "Mail goes with topics". Undefined where nobody could follow it. */
export function tookOne(d: Decision, who: string, tongue: Tongue): string | undefined {
  if (typeof d.call !== 'number' || d.options[d.call] === undefined || tongueOf(d.spoken) !== tongue) return undefined
  const own = bareOption(d.options[d.call]!).replace(THEIR_VOICE, '').replace(/[.!?…]+$/, ''), asked = offers(d.spoken), says = plain(own)
  const isAsked = asked.second === undefined && startsDoing(asked.first, tongue), when = /^(?:not (yet|now|today|tonight)|(later))$/u.exec(says)
  const small = (text: string): string | undefined => (count(text) > MOST_WORDS || tongueOf(text, tongue) !== tongue ? undefined : inSentence(text))
  const question = isAsked ? small(asked.first) : undefined
  // "Try it with the new cable?" "No."
  if (question !== undefined && (when || /^(?:no|không|chưa|để sau)$/u.test(says))) return tongue === 'vi' ? `${who} chưa ${question}` : `${who} won't ${question}${when ? ` ${when[1] ?? 'for now'}` : ''}`
  const what = isAsked && takes(d) === d.call && (VAGUE.test(says) || ONLY_SAYS.test(says) || count(own) < 2) ? asked.first : ONLY_SAYS.test(says) ? undefined : own, said = what === undefined ? undefined : small(what)
  if (what === undefined || said === undefined) return undefined
  if (tongue === 'vi') return startsDoing(what, tongue) ? `${who} ${said}` : `${who} chọn ${said}`
  if (!startsDoing(what, tongue)) return `${who} goes with ${said}`
  const [verb = '', ...rest] = what.split(' ')
  return [who, third(verb.toLowerCase()), ...rest].join(' ')
}
const together = (all: string[], tongue: Tongue): string => (all.length < 2 ? all.join('') : tongue === 'vi' ? `${all.slice(0, -1).join(', ')} và ${all.at(-1)}` : all.length === 2 ? all.join(', and ') : `${all.slice(0, -1).join(', ')}, and ${all.at(-1)}`)

/** What they hear of [all], the newest first, by themselves. [isShort]: how many, where there is no room for more. */
export function tookAll(all: Decision[], nameOf: (agent: string) => string, tongue: Tongue, isShort = false): string {
  const n = COUNTS[tongue][all.length] ?? String(all.length), each = all.length <= BY_NAME && !isShort ? all.map((d) => tookOne(d, nameOf(d.agent), tongue)) : [undefined]
  const head = tongue === 'vi' ? `Chief lo giúp ${n} việc rồi` : `I took ${n} for you`
  if (each.every((one) => one !== undefined)) return `${head}: ${together(each as string[], tongue)}.`
  if (isShort) return `${head}.`
  return tongue === 'vi' ? `${head}, đúng như agent đề xuất.` : `${head}, ${all.length === 1 ? 'as your agent proposed' : all.length === 2 ? 'both as your agents proposed' : 'all as your agents proposed'}.`
}

/** [first] of [n], for who asks. */
export function tookBefore(first: Decision[], n: number, nameOf: (agent: string) => string, tongue: Tongue): string {
  if (n <= BY_NAME) return tookAll(first, nameOf, tongue)
  const each = first.map((d) => tookOne(d, nameOf(d.agent), tongue)).filter((one) => one !== undefined), all = COUNTS[tongue][n] ?? String(n)
  if (!each.length) return tookAll(first, nameOf, tongue, true)
  return tongue === 'vi' ? `Chief lo giúp ${all} việc rồi. Mới nhất: ${together(each, tongue)}.` : `I took ${all} for you. The last ones: ${together(each, tongue)}.`
}
/** Why: their agent proposed it, and it is what they would have chosen. */
export function whyTook(told: Decision[], nameOf: (agent: string) => string, tongue: Tongue): string {
  const [d] = told, who = d && told.length === 1 ? nameOf(d.agent) : undefined
  // Only where it was looked at how they chose before.
  const isKnown = told.every((one) => one.by === 'own' || (one.beside ?? 0) > 0)
  if (tongue === 'vi') return `[calm] ${who ?? 'Các agent'} đề xuất vậy, và ${isKnown ? 'lần trước cũng hay chọn như thế' : 'lúc nào cũng đổi lại được'}.`
  return `[calm] ${who ? `${who} proposed it` : 'Your agents proposed them'}, and ${isKnown ? 'you chose like that before' : `${who ? 'it' : 'they'} can be changed any time`}.`
}

const ASKS = [
  /^(?:(?:so|and|okay|ok|hey|chief|well|oh) )*(?:what|which(?: ones?| of them)?|anything|what else|what all) (?:(?:did|have|has) )?(?:you|chief)(?: ve)? (?:already |just )?(?:decide|decided|take|took|taken|answer|answered|settle|settled|pick|picked|choose|chose|chosen|do|done|handle|handled)(?: (?:on )?(?:for me|by yourself|yourself|on your own|alone|in auto|without me|today|so far|since then|while i was (?:away|gone|out)|meanwhile))*$/u,
  /^(?:(?:so|and|okay|ok|hey|chief) )*(?:did|have) you (?:decide|decided|take|taken|answer|answered|settle|settled) (?:anything|something|any)(?: (?:for me|by yourself|yourself|on your own|alone|without me|today|so far))*$/u,
  /^(?:(?:thế|vậy|rồi|chief|ê|em) )*(?:em|chief|bạn) (?:đã |tự |có )*(?:quyết|chọn|trả lời|chốt|lo)(?: (?:giùm|giúp|hộ|thay|cho|định|được|xong))*(?: (?:anh|chị|tôi|mình))? (?:những )?(?:gì|cái gì|việc gì|cái nào|việc nào)(?: (?:rồi|vậy|thế|chưa|không))*$/u,
  /^(?:(?:thế|vậy|rồi|chief|em) )*(?:những )?(?:gì|việc gì|cái gì) (?:em|chief) (?:đã |tự )*(?:quyết|chọn|trả lời|chốt|lo)(?: (?:rồi|vậy|thế))*$/u,
]
/** And these where it was just told how many: "like what?". */
const WHICH = /^(?:(?:so|and|okay|ok|oh|really|yes) )*(?:like what|which(?: ones?)?|what (?:are|were) (?:they|those)|such as|tell me|(?:which|what) (?:were|are) (?:they|those)|(?:những )?(?:gì|việc gì|cái gì|cái nào|việc nào)(?: (?:vậy|thế))?|ví dụ|kể (?:nghe|đi))(?: (?:please|then|đi))*$/u
/** They ask what Chief decided for them. [isAfter]: it has just told them of some. */
export const asksTook = (words: string, isAfter = false): boolean => { const said = plain(words); return ASKS.some((one) => one.test(said)) || (isAfter && WHICH.test(said)) }
export const NOTHING_TOOK: Record<Tongue, string> = { en: '[calm] Nothing by myself.', vi: '[calm] Chưa tự quyết gì cả.' }

const LED = /^(?:(?:no|nope|nah|wait|oh|hey|sorry|hmm?|well|actually|rather|i mean|i meant|let s|không|khoan|à|ơ|thôi|đừng) )+/u
const UNDO = /^(?:(?:no|nope|nah|wait|oh|sorry|actually|không|khoan|thôi) )*(?:undo (?:that|it)|change (?:that|it)(?: back)?|not that(?: one)?|the other(?: one| way)?|that s (?:wrong|not right|not what i want)|i (?:don t|do not) want that|đổi lại(?: đi)?|cái kia|ngược lại|sai rồi)(?: (?:please|then|instead|đi|nhé))*$/u
/** Which of those that they were just told of they want another way, and how. Not [sure]: it is said back first. No [option]: only that they do. [asked]: what is
 *  before them since, which their words are to, unless they name one of these. */
export function changesTook(heard: string, told: Decision[], asked: Decision | undefined, isNamed: (d: Decision, words: string) => boolean, nameOf: (d: Decision) => string): { d: Decision; option?: number; sure: boolean } | 'which' | undefined {
  if (!told.length || isQuestion(heard)) return undefined
  const named = told.filter((d) => isNamed(d, heard)), among = named.length ? named : told, bare = plain(heard).replace(LED, '').replace(/(?: (?:instead|rather|please|then|now please|đi|nhé|thay vào đó))+$/u, '')
  const its = asked && !named.length ? new Set(content(`${asked.question} ${asked.spoken} ${asked.options.join(' ')}`)) : undefined
  // A yes, a no, or anything that what was asked since has in it, is to that.
  if (its && (isYesOrNo(heard) || UNDO.test(plain(heard)) || content(bare).some((word) => its.has(word)))) return undefined
  const picks = among.flatMap((d) => {
    const one = [heard, bare].map((words) => (isYesOrNo(words) || words === '' ? undefined : understood({ ...d, spoken: '' }, words) ?? choiceOf(d, words))).find((choice) => typeof choice === 'object')
    // "Site should go by dates": its name, and a word that only that option has.
    const option = typeof one === 'object' ? one.option : named.length ? chosenOf(d, heard, nameOf(d)) : undefined
    return option !== undefined && option !== d.call ? [{ d, option, sure: typeof one !== 'object' || one.sure }] : []
  })
  if (picks.length === 1) return picks[0]
  if (picks.length > 1) return 'which'
  if (!UNDO.test(plain(heard)) && !(isNo(heard) && !asked)) return undefined
  const [only] = among
  if (among.length > 1) return 'which'
  return { d: only!, ...(only!.options.length === 2 && typeof only!.call === 'number' && { option: 1 - only!.call }), sure: false }
}
