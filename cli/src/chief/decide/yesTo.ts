/**
 * What a yes or a no in their own words is to, once Chief had said behind the question what it would do. "Open it tonight? I'd keep it closed." "Yes, but only
 * for the team.": that may be a yes to opening it, for the team, or to keeping it closed, and the agent that reads it as the answer to its question opens it.
 * A yes or a no alone is no matter of this (`understood`, brain/heard.ts).
 */
import { answersIt, content, isGladYes, isHum, isNo, isOwnAnswer, isYes, isYesOrNo, plain, saysBye, saysThanks, understood, type Advice } from '../brain/heard.js'
import { bareOption } from '../brain/speech.js'
import type { Decision } from '../types.js'
import { inWords, type Advised } from './advice.js'

const PARTS = /[,.;:!?…–—]+|\s+(?:but|though|nhưng|mà)\s+/iu
/** "No, that's fine": it may be fine to do it. */
const ASSENTS = /(?:^| )(?:fine|ok|okay|good|great|ready|safe|alright|all right|go|do|let s|sure|now|được|ổn|tốt|làm|cứ|luôn)(?= |$)/u

/** `advice`: it takes what Chief would do, and the rest is theirs to it. `either`: nobody can tell, and they are asked. Undefined: it is as clear as without that. */
export function yesTo(d: Pick<Advised, 'options' | 'spoken' | 'yes' | 'no' | 'advice'> & Partial<Decision>, words: string): 'advice' | 'either' | undefined {
  const { advice, ...bare } = d
  if (!advice || isYesOrNo(words)) return undefined
  // "Yes after lunch" begins with one, and so may "yes put them up"; "good morning" does not.
  const isYes_ = (one: string): boolean => isYes(one) || isGladYes(one), [, begins = ''] = /^\s*(\p{L}+)(?=[\s,.!–-])/u.exec(words) ?? [], first = isYes(begins) || isNo(begins) ? begins : ''
  const parts = words.split(PARTS).map((one) => one.trim()).filter((one) => plain(one) !== '' && ![isHum, saysThanks, saysBye].some((says) => says(one)))
  const rest = parts.filter((one) => !isYes_(one) && !isNo(one)).join(', '), hasYes = [first, ...parts].some(isYes_), hasNo = [first, ...parts].some(isNo)
  if (!(hasYes || hasNo) || (!rest && !(hasYes && hasNo))) return undefined
  const own = d.options.map((option) => new Set(content(option)))
  const named = own.flatMap((its, index) => (content(rest).some((word) => its.has(word) && own.every((other, at) => at === index || !other.has(word))) ? [index] : []))
  const of = (word: string): number | undefined => { const one = understood(bare, word); return typeof one === 'object' && one.sure ? one.option : undefined }, yes = of('yes')
  // "Yes, open it, but only for the team" says which. "Yes, but now" to "I'd say Monday" says two things.
  if (named.length === 1) return hasYes && yes === undefined && named[0] !== advice.option ? 'either' : undefined
  // "No, that's fine."
  if (hasYes && hasNo) return 'either'
  if (hasYes && yes !== undefined) return yes === advice.option ? undefined : 'either'
  // To "now, or on Monday?" the yes is to what Chief would do, where the rest would answer it if that alone had been asked: "nice shirt" and "okay so what is
  // it" had gone to the agent as one.
  if (hasYes) { const alone = asked(d as Advised, advice.option); return answersIt(words, alone) === true && isOwnAnswer(words, `${alone.question} ${alone.options.join(' ')}`) ? 'advice' : undefined }
  return of('no') === advice.option && ASSENTS.test(plain(rest)) ? 'either' : undefined
}

/** [d] as if they had been asked whether to do just [option]. */
const asked = (d: Advised, option: number): Decision => {
  const { advice: _, ...bare } = d, question = `${inWords(d, option) ?? bareOption(d.options[option]!)}?`
  return { ...bare, question, spoken: question, options: d.options, yes: option, facts: d.facts ?? [] }
}
