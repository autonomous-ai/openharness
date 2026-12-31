/**
 * A card is one matter. An agent had asked about a badge, and said beside it that the colour of a cover waited too. The card had "Navy, turtle", "Navy, dolphin", "Copper, turtle" and
 * "Copper, dolphin", and was read out as "Turtle on it?": a yes would have sent a colour that nobody had asked them about (2026-12-31).
 */
import { content, plain, shares, tongueOf } from './heard.js'
import type { Answer } from './look.js'
import { namesTwoWays, POINTS } from './sound.js'
import { optionsSaid, sentences, startsDoing } from './speech.js'

const JOINS = /\s*[,;](?!\d)\s*(?:(?:and|và)\s+)?|\s+[+&/]\s+|\s+(?:and|with|và|với)\s+/iu, YES_OR_NO = /^(?:yes|no|có|không)$/u, NEITHER = /^(?:neither|none|nothing|something else|another|không (?:\S+ )?nào|cái khác)(?= |$)/u, OR = /^(?:or|hay|hoặc)$/u, AN = /^(?:an?|the|con|cái)$/u
const unique = (all: string[]): string[] => all.filter((one, i) => all.findIndex((other) => plain(other) === plain(one)) === i)
/** Whether [text] has [way] in it, by the words that carry its meaning and by its numbers. */
const names = (text: string, way: string): boolean => { const known = new Set([...content(text), ...plain(text).split(' ')]), own = [...content(way), ...plain(way).split(' ').filter((word) => /\d/u.test(word))]; return (own.length ? own : plain(way).split(' ')).every((word) => known.has(word)) }
const questionsOf = (text: string): string[] => text.split('\n').flatMap(sentences).filter((one) => one.endsWith('?'))

/** Whether the agent [wrote] each of [pairs] as one thing to take: side by side ("red/white"), or in one stretch that names no other way ("a small one in red"). */
function areOffered(pairs: string[][], sides: string[][], wrote: string): boolean {
  const bare = (text: string): string => ` ${plain(text)} `.replace(/ (?:and|with|và|với)(?= )/gu, ''), said = bare(wrote), stretches = [/[.!?…;:\n]+|\s(?:or|hay|hoặc)\s/iu, /[.!?…;:,\n]+|\s(?:or|hay|hoặc)\s/iu].flatMap((by) => wrote.split(by))
  return pairs.every((pair) => [pair, pair.toReversed()].some((two) => said.includes(bare(two.join(' ')))) || stretches.some((one) => pair.every((way) => names(one, way)) && !sides.flat().some((way) => !pair.some((its) => plain(its) === plain(way)) && names(one, way))))
}
/** Whether what the agent [wrote] has an "or" between two of the ways of the side [n], or beside the only one there is: that is a choice of its own. */
function isChoice(sides: string[][], n: number, wrote: string): boolean {
  const all = plain(wrote).split(' '), of = (word: string | undefined, side: number): number => (word === undefined ? -1 : sides[side]!.findIndex((way) => plain(way).split(' ').includes(word) || content(word).some((stem) => content(way).includes(stem))))
  return all.some((word, i) => {
    const beside = [all[i - 1], AN.test(all[i + 1] ?? '') ? all[i + 2] : all[i + 1]], [a, b] = beside.map((one) => of(one, n))
    return OR.test(word) && (sides[n]!.length > 1 ? a! >= 0 && b! >= 0 && a !== b : (a! >= 0 || b! >= 0) && beside.every((one) => of(one, 1 - n) < 0))
  })
}
/** The ways of either matter, where each of [options] is made of one of both. Undefined where they are of one, or a bundle that the agent offers in what it [wrote]. */
function twoIn(options: string[], wrote: string): { sides: string[][]; neither: string[] } | undefined {
  // "Neither" is a way of whichever it is that is asked.
  const all = options.filter((option) => !NEITHER.test(plain(option))), pairs = all.map((option) => option.split(JOINS).filter(Boolean))
  if (all.length < 2 || pairs.some((pair) => pair.length !== 2 || pair.some((part) => YES_OR_NO.test(plain(part))))) return undefined
  const sides = [0, 1].map((n) => unique(pairs.map((pair) => pair[n]!))), only = sides.findIndex((ways) => ways.length < 2)
  // Each way of the one with each of the other: "Merge and deploy", "Merge and wait" and "Close and wait" are three ways of one matter.
  // Of "Plum, which costs less" and "Pear, which keeps longer" nothing says that they are of two, but an "or" of the agent's in each.
  const areTwo = only >= 0 ? sides[1 - only]!.length > 1 && isChoice(sides, only, wrote) : (sides.every((ways) => ways.length < all.length) && unique(all).length === sides[0]!.length * sides[1]!.length) || [0, 1].every((n) => isChoice(sides, n, wrote))
  return areTwo && !areOffered(pairs, sides, wrote) ? { sides, neither: options.filter((option) => !all.includes(option)) } : undefined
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
  const { sides } = two, { topic = '' } = answer, asks = questionsOf(wrote), asked = asks.at(-1) ?? ''
  // "Blue or green?" may be asked of both: such a way tells neither from the other.
  const isBoths = (way: string, n: number): boolean => sides[1 - n]!.some((other) => plain(other) === plain(way))
  const isIn = (text: string, n: number): boolean => sides[n]!.every((way) => names(text, way)), has = (text: string, n: number): boolean => sides[n]!.some((way) => !isBoths(way, n) && names(text, way))
  // What its last question asks; else what the card asks aloud. A side with one way is nothing to choose.
  const only = (text: string, is: (text: string, n: number) => boolean): number | undefined => (is(text, 0) === is(text, 1) ? undefined : is(text, 0) ? 0 : 1), alone = sides.findIndex((ways) => ways.length < 2)
  const at = alone >= 0 ? 1 - alone : only(asked, isIn) ?? only(asked, has) ?? only(questionsOf(answer.spoken).at(-1) ?? '', has) ?? 1, other = 1 - at, ways = sides[at]!, all = [...ways, ...two.neither]
  const isOthers = (one: string): boolean => has(one, other) && !has(one, at), own = (text: string): string => sentences(text).filter((one) => !isOthers(one)).join(' '), isIts = (one: string): boolean => isIn(one, at) && !has(one, other)
  const moved = (index: number | undefined): number => { const option = index === undefined ? undefined : answer.options[index], its = option === undefined || two.neither.includes(option) ? option : option.split(JOINS).filter(Boolean)[at]; return its === undefined ? -1 : all.findIndex((way) => plain(way) === plain(its)) }
  const spoken = sentences(own(answer.spoken)).filter((one) => !one.endsWith('?') || !has(one, other)).join(' '), question = sentences(answer.question).filter(isIts).at(-1) ?? (isIts(asked) ? asked : `${topic ? `${topic}: ` : ''}${optionsSaid(ways, tongueOf(answer.question || answer.spoken))}`)
  const { yes, no, ...rest } = answer, takes = moved(yes), leaves = moved(no), last = questionsOf(spoken).at(-1)
  // A yes takes what the question names, and nothing else.
  const isYes = takes >= 0 && last !== undefined && names(last, all[takes]!), left = asks.some((one) => isIn(one, other)) || has(asked, other) ? sentences(answer.question).find(isOthers) ?? asks.find((one) => isIn(one, other) && isOthers(one)) ?? optionsSaid(sides[other]!, tongueOf(answer.question || answer.spoken)) : ''
  return {
    ...rest, options: all.map((way) => way.replace(/^\p{Ll}/u, (first) => first.toUpperCase())), question, spoken: spoken.endsWith('?') ? spoken : [spoken, question].filter(Boolean).join(' '),
    pick: ways.some((way) => isBoths(way, at)) ? -1 : moved(answer.pick), pick_why: own(answer.pick_why), ...(isYes && { yes: takes }), ...(leaves >= 0 && leaves !== takes && (isYes || yes === undefined) && { no: leaves }),
    // Where it asks both they hear of the other when they ask for more.
    facts: left ? [...answer.facts, left] : answer.facts,
  }
}
