/**
 * A card is one matter. An agent had asked about a badge, and said beside it that the colour of a cover waited too. The card had "Navy, turtle", "Navy, dolphin", "Copper, turtle" and
 * "Copper, dolphin", and was read out as "Turtle on it?": a yes would have sent a colour that nobody had asked them about (2026-12-31).
 */
import { content, plain, shares, tongueOf } from './heard.js'
import type { Answer } from './look.js'
import { namesTwoWays, POINTS } from './sound.js'
import { optionsSaid, sentences, startsDoing } from './speech.js'

const JOINS = /\s*[,;+&]\s*|\s+(?:and|with|và|với)\s+/iu, YES_OR_NO = /^(?:yes|no|có|không)$/u
const unique = (all: string[]): string[] => all.filter((one, i) => all.findIndex((other) => plain(other) === plain(one)) === i)
const names = (text: string, way: string): boolean => { const known = new Set([...content(text), ...plain(text).split(' ')]); return (content(way).length ? content(way) : plain(way).split(' ')).every((word) => known.has(word)) }

/** The ways of either matter, where each of [options] is made of one of both. Undefined where they are of one, or stand so in what the agent [wrote]: a bundle that it offers. */
function twoIn(options: string[], wrote: string): { pairs: string[][]; sides: string[][] } | undefined {
  const pairs = options.map((option) => option.split(JOINS).filter(Boolean)), said = plain(wrote)
  if (options.length < 3 || pairs.some((pair) => pair.length !== 2 || pair.some((part) => YES_OR_NO.test(plain(part)))) || options.some((option) => said.includes(plain(option)))) return undefined
  const sides = [0, 1].map((n) => unique(pairs.map((pair) => pair[n]!)))
  // Each way of the one with each of the other: "Merge and deploy", "Merge and wait" and "Close and wait" are three ways of one matter.
  return sides.some((ways) => ways.length < 2) || unique(options).length !== sides[0]!.length * sides[1]!.length ? undefined : { pairs, sides }
}
/** Whether a card asks about one thing: its options are not made of two, and neither its question nor what is said asks two of them to choose between. */
export const isOneMatter = ({ question, spoken, options }: Pick<Answer, 'question' | 'spoken' | 'options'>, wrote = ''): boolean => !twoIn(options, wrote) && [question, spoken].every((text) => sentences(text).filter((one) => one.endsWith('?') && namesTwoWays(one)).length < 2)

/** "You picked teal for the cover." In Vietnamese only where it says who: "Đã chọn màu." may be the agent's own work. */
const DECIDED = /^(?:(?:so|and|well|okay|ok) )*(?:you(?: ve| have)?(?: just| already)? (?:picked|chose|chosen|settled on|went with|gone with)|(?:bạn|anh|chị) (?:đã |vừa |mới )*(?:chọn|chốt))(?= |$)/u
/** It says more than that, or what comes behind it hangs on it: "You chose the fast road, and it is closed.", "You picked the free plan. It allows ten customers." */
const MORE = /[,;:—–]|\s(?:and|but|so|và|nhưng|nên|mà)\s/iu, HANGS = /(?:^| )(?:its|their|bên đó|chỗ đó|vậy)(?= |$)/u
/** What is said, without what they decided about something else: no word of that is of this question or its ways. */
export const withoutAnother = ({ question, options, spoken }: Pick<Answer, 'question' | 'spoken' | 'options'>): string => {
  const all = sentences(spoken), hangs = (next = ''): boolean => POINTS.test(plain(next)) || HANGS.test(plain(next))
  return all.filter((one, i) => i === all.length - 1 || !DECIDED.test(plain(one)) || MORE.test(one) || hangs(all[i + 1]) || shares(one, [question, ...options, ...all.filter((its) => its !== one)].join(' '))).join(' ')
}
/** What is wrong with a card as it was written, and what may stay suggested on it: it is one matter, the ways that it asks about stand in it, and what it suggests is one of them, or none. */
export function brokenCard(card: Pick<Answer, 'question' | 'spoken' | 'options' | 'pick'>, wrote: string): { why: string; pick: number; isTwice?: true } | undefined {
  const { options, pick, spoken } = card, asked = sentences(spoken).filter((one) => one.endsWith('?')), asks = asked.at(-1) ?? ''
  // "Merge it? Delete the old branch too?": one yes would do both.
  const does = asked.filter((one) => !namesTwoWays(one) && startsDoing(one, tongueOf(one)))
  const why = 'it asks them two things at once'
  if (does.length > 1 && !shares(does[0]!, does.slice(1).join(' '))) return { why, pick: -1, isTwice: true }
  if (!isOneMatter(card, wrote)) return { why, pick: -1 }
  if (pick < -1 || (pick >= options.length && options.length > 0)) return { why: 'pick is none of its options', pick: -1 }
  // A way of one word or two, as "Teal" is. "Look into what blocks it?" and "Investigate what causes the timeout" are the same.
  const named = new Set(plain(`${asks} ${card.question}`).split(' ')), isIn = (way = ''): boolean => plain(way).split(' ').some((word) => named.has(word)), isShort = (way: string): boolean => plain(way).split(' ').length < 3
  return options.length === 2 && namesTwoWays(asks) && options.some((way) => isShort(way) && !isIn(way)) && (options.some((way) => isIn(way)) || options.every(isShort)) ? { why: 'its question names a way that is not in options', pick: isIn(options[pick]) ? pick : -1 } : undefined
}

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
