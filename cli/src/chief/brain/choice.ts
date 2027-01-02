/**
 * The plainest answers in more than an option's own words: "no, keep it closed", "open it tonight" to "Open the beta tonight?". A
 * model that did nothing with one left it unsent, and what a model does not do is never done for it (deliver.ts, byModel.ts).
 */
import type { Decision } from '../types.js'
import { type Advice, type Choice, content, isNo, isQuestion, isYes, anyBut, plain, restsIn, saysHowItStands, saysNot, shares, tellsOf, understood, wantsForMe } from './heard.js'
import { led } from './words.js'

const HEAD = /^\s*(yes|yeah|yep|yup|sure|ok|okay|no|nope|nah|có|không|ừ|vâng|dạ|được)\s*[,.!–-]+\s*(?=\S)/iu
type Asked = Pick<Decision, 'question' | 'options' | 'spoken' | 'yes' | 'no'> & { advice?: Advice }

const only = (d: Asked, words: string): number | undefined => {
  const said = content(words), own = d.options.map((option) => new Set(content(option))), asks = new Set(content(`${d.question} ${d.spoken}`))
  if (!said.length || anyBut(words) || !said.every((word) => asks.has(word) || own.some((one) => one.has(word)))) return undefined
  // What is said is one option's and the question's, and no word of it another's alone ("keep it open"); and it says not where that does.
  const fits = own.flatMap((one, index) => said.some((word) => one.has(word) && !own.some((other, at) => at !== index && other.has(word))) && said.every((word) => one.has(word) || (asks.has(word) && !own.some((other) => other.has(word)))) ? [index] : [])
  return fits.length === 1 && saysNot(words) === saysNot(d.options[fits[0]!]!) ? fits[0] : undefined
}
/** The option these words are, where that is plain. Not sure where the yes or no before them goes the other way: "no, open it". */
export function choiceOf(d: Asked, heard: string): Choice | undefined {
  if (isQuestion(heard) || tellsOf(heard) || wantsForMe(heard, d.options) || saysHowItStands(heard, d.options)) return undefined
  const [head, word] = HEAD.exec(heard) ?? [], rest = head ? heard.slice(head.length) : heard, exact = understood(d, rest)
  const option = typeof exact === 'object' && exact.sure && !isYes(rest) && !isNo(rest) ? exact.option : only(d, rest)
  if (option === undefined || plain(rest) === '') return undefined
  // The yes or no before it is to the question, or to what Chief said it would do: "Yes, open it" to "I'd keep it closed" is one.
  const isSo = [d, { ...d, advice: undefined }].some((one) => { const led = word === undefined ? undefined : understood(one, word); return typeof led !== 'object' || !led.sure || led.option === option })
  return { option, sure: isSo }
}

const TAKES = /^\s*(?:(?:ok|okay|yes|so|then|well|right|sure|ừ|vậy|thôi)[,\s]+)*(?:(?:let['’]?s|let us|i['’]?d(?: rather| like to)?|i would|i['’]?ll|i will|we['’]?ll|we will|i want to|i think i['’]?d)\s+)?(?:go(?:ing)? (?:with|for)|take|pick|choose|use|have|prefer|want|cho|lấy|chọn|dùng)\s+/iu
/** What they take, without the word that takes it: "use the toy boat". */
export const taken = (words: string): string => words.replace(TAKES, '')
/** One of its options is picked by its own words, whoever it was that told them of it: "Let's take the close-up.", and not "the second one". */
export const picksOne = (d: Asked, heard: string): boolean => [heard, taken(heard)].some((words) => { const its = choiceOf(d, words); return its?.sure === true && shares(words, d.options[its.option]!) })

const FORWARD = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes'])}(?:go ahead|go for it|go on with it|move (?:forward|ahead)|do it|let s (?:do it|go)|proceed|why not|get it (?:done|out)|make it happen|làm đi|làm luôn|tiến hành|triển luôn|sao không)(?: (?:with (?:it|that|this)|and do it|then|please|now|chief|đi|luôn|nhé))*$`, 'u')
/** "Go ahead", "move forward with it", "why not": the option that does the thing, whichever way the question was put. "Hold it?" took them
 *  for its yes, and held it. */
export function goesAhead(d: Asked, heard: string): Choice | undefined {
  const all = heard.split(/[.,;!?…]+(?:\s+|$)/u).filter((one) => plain(one) !== '')
  if (!all.length || !all.every((one) => FORWARD.test(plain(one)) || (all.length > 1 && isYes(one))) || !all.some((one) => FORWARD.test(plain(one)))) return undefined
  const yes = understood(d, 'yes'), rests = restsIn(d.options)
  return rests !== undefined && typeof yes === 'object' && yes.sure ? { option: 1 - rests, sure: d.advice?.option !== rests } : undefined
}
