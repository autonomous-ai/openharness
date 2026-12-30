/**
 * What a yes or a no in their own words is to, once Chief had said behind the question what it would do. "Open it tonight? I'd keep it closed." "Yes, but only
 * for the team.": that may be a yes to opening it, for the team, or to keeping it closed, and the agent that reads it as the answer to its question opens it.
 * A yes or a no alone is no matter of this (`understood`, brain/heard.ts).
 */
import { content, isGladYes, isHum, isNo, isYes, isYesOrNo, plain, saysBye, saysThanks, understood, type Advice } from '../brain/heard.js'
import type { Decision } from '../types.js'

const PARTS = /[,.;:!?…–—]+|\s+(?:but|though|nhưng|mà)\s+/iu
/** "No, that's fine": it may be fine to do it. */
const ASSENTS = /(?:^| )(?:fine|ok|okay|good|great|ready|safe|alright|all right|go|do|let s|sure|now|được|ổn|tốt|làm|cứ|luôn)(?= |$)/u

/** `advice`: it takes what Chief would do, and the rest is theirs to it. `either`: nobody can tell, and they are asked. Undefined: it is as clear as without that. */
export function yesTo(d: Pick<Decision, 'options' | 'spoken' | 'yes' | 'no'> & { advice?: Advice }, words: string): 'advice' | 'either' | undefined {
  const { advice, ...bare } = d
  if (!advice || isYesOrNo(words)) return undefined
  const isYes_ = (one: string): boolean => isYes(one) || isGladYes(one), first = /^\s*(\p{L}+)(?=[\s,.!–-])/u.exec(words)?.[1] ?? ''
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
  if (hasYes) return yes === advice.option ? undefined : yes === undefined ? 'advice' : 'either'
  return of('no') === advice.option && ASSENTS.test(plain(rest)) ? 'either' : undefined
}
