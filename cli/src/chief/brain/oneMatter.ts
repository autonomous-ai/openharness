/**
 * A card is one matter. An agent had asked about a badge, and said beside it that the colour of a cover waited too. The card had "Navy, turtle", "Navy, dolphin", "Copper, turtle" and
 * "Copper, dolphin", and was read out as "Turtle on it?": a yes would have sent a colour that nobody had asked them about (2026-12-31).
 */
import { content, plain, tongueOf } from './heard.js'
import type { Answer } from './look.js'
import { namesTwoWays } from './sound.js'
import { optionsSaid, sentences } from './speech.js'

const JOINS = /\s*[,;+&]\s*|\s+(?:and|with|và|với)\s+/iu, YES_OR_NO = /^(?:yes|no|có|không)$/u
const unique = (all: string[]): string[] => all.filter((one, i) => all.findIndex((other) => plain(other) === plain(one)) === i)
const names = (text: string, way: string): boolean => { const known = new Set([...content(text), ...plain(text).split(' ')]); return (content(way).length ? content(way) : plain(way).split(' ')).every((word) => known.has(word)) }

/** The ways of either matter, where each of [options] is made of one of both. Undefined where they are of one, or stand so in what the agent [wrote]: a bundle that it offers. */
function twoIn(options: string[], wrote: string): { pairs: string[][]; sides: string[][] } | undefined {
  const pairs = options.map((option) => option.split(JOINS).filter(Boolean)), said = plain(wrote)
  if (options.length < 3 || pairs.some((pair) => pair.length !== 2 || pair.some((part) => YES_OR_NO.test(plain(part)))) || options.some((option) => said.includes(plain(option)))) return undefined
  const sides = [0, 1].map((n) => unique(pairs.map((pair) => pair[n]!)))
  return sides.some((ways) => ways.length < 2 || ways.length === options.length) ? undefined : { pairs, sides }
}
/** Whether a card asks about one thing: its options are not made of two, and neither its question nor what is said asks two of them to choose between. */
export const isOneMatter = ({ question, spoken, options }: Pick<Answer, 'question' | 'spoken' | 'options'>, wrote = ''): boolean => !twoIn(options, wrote) && [question, spoken].every((text) => sentences(text).filter((one) => one.endsWith('?') && namesTwoWays(one)).length < 2)

/** [answer] with the ways of the one matter that the agent asks about in [wrote], where each of its options is made of a way of that and one of another. Bundles that the agent offers as such stay. */
export function oneMatter(answer: Answer, wrote: string): Answer {
  const two = twoIn(answer.options, wrote)
  if (!two) return answer
  const { pairs, sides } = two, { topic = '' } = answer
  const asked = sentences(wrote).findLast((one) => one.endsWith('?')) ?? '', isIn = (text: string, n: number): boolean => sides[n]!.every((way) => names(text, way)), has = (text: string, n: number): boolean => sides[n]!.some((way) => names(text, way))
  // What its last question asks; else what the card is called, or asks aloud.
  const only = (text: string, is: (text: string, n: number) => boolean): number | undefined => (is(text, 0) === is(text, 1) ? undefined : is(text, 0) ? 0 : 1)
  const at = only(asked, isIn) ?? only(sentences(answer.spoken).findLast((one) => one.endsWith('?')) ?? '', has) ?? 0, other = 1 - at, ways = sides[at]!
  const isOthers = (one: string): boolean => has(one, other) && !has(one, at), own = (text: string): string => sentences(text).filter((one) => !isOthers(one)).join(' ')
  const moved = (index: number | undefined): number => (index === undefined || !pairs[index] ? -1 : ways.findIndex((way) => plain(way) === plain(pairs[index]![at]!)))
  const spoken = own(answer.spoken), question = sentences(answer.question).filter((one) => isIn(one, at) && !isOthers(one)).at(-1) ?? (isIn(asked, at) && !has(asked, other) ? asked : `${topic ? `${topic}: ` : ''}${optionsSaid(ways, tongueOf(answer.question))}`)
  const { yes, no, ...rest } = answer
  return {
    ...rest, options: ways.map((way) => way.replace(/^\p{Ll}/u, (first) => first.toUpperCase())), question, spoken: spoken.endsWith('?') ? spoken : [spoken, question].filter(Boolean).join(' '),
    pick: moved(answer.pick), pick_why: own(answer.pick_why), ...(moved(yes) >= 0 && { yes: moved(yes) }), ...(moved(no) >= 0 && moved(no) !== moved(yes) && { no: moved(no) }),
    // Where it asks both at once they hear of the other when they ask for more.
    facts: has(asked, other) ? [...answer.facts, sentences(answer.question).find(isOthers) ?? optionsSaid(sides[other]!, tongueOf(answer.question))] : answer.facts,
  }
}
