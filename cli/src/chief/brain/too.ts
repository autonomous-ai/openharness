/**
 * One more agent that asks what the person has just answered. Nothing goes to it by itself: it is said as its own question, in
 * one breath, "Shop asks the same: green too?", and one yes settles it.
 */
import type { Decision } from '../types.js'
import { alike, unspeakable, words } from './check.js'
import { plain, tongueOf } from './heard.js'
import { stiff } from './sound.js'

/** So long an answer is fresh in their mind. */
export const LATELY_MS = 10 * 60_000
/** The same choice, whoever puts it. */
const SAME = 0.6

/** They answered it, to Chief or at a keyboard, within that time, with one of its options. */
export const wasAnswered = (d: Decision, now: number): boolean =>
  (d.how === 'said' || d.how === 'typed') && typeof d.call === 'number' && d.options[d.call] !== undefined && now - Date.parse(d.called ?? d.t) < LATELY_MS

const choice = (d: { question: string; options: string[] }): string => `${d.question} ${d.options.join(' ')}`
const YES = /^(?:yes|có|ừ)(?![\p{L}])[\s,:–-]*/iu, NO = /^(?:no|không)(?![\p{L}])[\s,:–-]*/iu

/** Which of [its] options is the one they chose for [d]: undefined when the two are not the same choice, or none is plainly it. */
export function sameOption(d: Decision, its: { question: string; options: string[] }): number | undefined {
  const chosen = d.options[d.call!]!
  // Two that have the same ways may ask of two things: "which color for the button", "which color for the box".
  if (alike(choice(d), choice(its)) < SAME || alike(d.question, its.question) < SAME) return undefined
  // How much more [option] is like the one they chose than like any other they could have.
  const scores = its.options.map((option) => {
    if ((YES.test(option) && NO.test(chosen)) || (NO.test(option) && YES.test(chosen))) return -1
    return alike(option, chosen) + Number(YES.test(option) && YES.test(chosen)) + Number(NO.test(option) && NO.test(chosen)) - Math.max(0, ...d.options.filter((one) => one !== chosen).map((one) => alike(option, one)))
  })
  const best = Math.max(...scores)
  return best >= 0.3 && scores.filter((score) => score > best - 0.2).length === 1 ? scores.indexOf(best) : undefined
}

/** Words two people would differ in though they ask the same. */
const SMALL_TALK = words('which what should would is are was it this that found find says said see saw have has need know right valid correct choose pick use using take want prefer between either option options way ways question answer decide decision tell please now still here there both look looks like thing one')

/** What the second agent asks: as the look puts it, and in the agent's own words. */
export interface Asks { question: string; options: string[]; spoken: string; message: string }

/**
 * Whether the few words tell them all there is: nothing hangs on [option] there that did not where they answered, [first] being
 * the message that was from. "Green or blue? Green also deletes the old site" is another question (chief-review, 2026-12-29),
 * and is asked in its own words. A list of what is dangerous is never whole, so it is anything new that the second agent says
 * of its question or of that option.
 */
export function isNoMore(d: Decision, its: Asks, option: string, first: string): boolean {
  const known = words([d.question, ...d.options, d.spoken, ...d.facts, d.words ?? '', first].join('\n')), names = [...words(option)]
  const isNew = (text: string) => [...words(text)].some((word) => !known.has(word) && !SMALL_TALK.has(word))
  // Its sentences that speak of what they chose, or of "it".
  const said = its.message.split(/(?<=[.!?;:])\s+|\n+/).filter((one) => { const has = words(one); return names.some((word) => has.has(word)) || /\b(?:it|this|that|then|with|also)\b/i.test(one) })
  return ![its.question, ...its.options, its.spoken, ...said].some(isNew)
}

/** What [text] says, sentence by sentence and word for word: "before" is not "after", and "plan A" is not "plan B". */
export const saysOf = (text: string): string[] => text.normalize('NFC').toLowerCase().replace(/\*\*|`/g, '').split(/(?<=[.!?…:;])\s+|\n+/).map((one) => one.replace(/,(?=\s)/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean)

/** Words that say nothing of what a choice is about: a look may put them in, and a question of these alone is of something said before it. */
const LITTLE = /^(?:yes|no|the|an?|i|we|you|it|this|that|these|those|them|one|ones|or|and|is|are|be|shall|should|can|could|do|to|for|of|on|go|ahead|leave|keep|ok|okay|fine|có|không|em|anh|chị|mình|nhé|ạ|nha|luôn|làm|để|được|vậy|thế|này|đó|nó|hay|hoặc|là|thì)$/u

/**
 * Two that both still wait are one question only where both agents wrote the very same, with one question in it, and all that the looks made of it stands in
 * that: "Shall I do it?" is of the left there, and on the right here (chief-review, 2026-12-30). No list of the words that turn a question into another
 * is ever whole. Else each is asked by itself: once too often costs a moment, an answer that does something else there costs the work. [first]: the
 * message that [d] was from.
 */
export function isOne(d: Decision, its: Asks, first: string): boolean {
  const all = saysOf(first), asked = all.filter((one) => one.endsWith('?')), has = new Set(plain(first).split(' '))
  const ways = [d, its].map(({ options }) => options.flatMap(saysOf).sort().join('\n'))
  return all.join('\n') === saysOf(its.message).join('\n') && ways[0] === ways[1] && asked.length === 1
    && plain(asked[0]!).split(' ').filter((word) => !LITTLE.test(word)).length >= 2
    && plain([d, its].flatMap(({ question, options, spoken }) => [question, ...options, spoken]).join(' ')).split(' ').every((word) => has.has(word) || LITTLE.test(word))
}

/** [spoken], which each of [names] asks, by all their names: a yes is to those they heard. Undefined where there is no room for that. */
export function askedOfAll(names: string[], spoken: string): string | undefined {
  const isVi = tongueOf(spoken) === 'vi', said = `${names.slice(0, -1).join(', ')} ${isVi ? 'và' : 'and'} ${names.at(-1)} ${isVi ? 'hỏi cùng một câu' : 'ask the same'}. ${spoken}`
  return unspeakable(said) || stiff(said) ? undefined : said
}

/** Longer than this it is no breath. */
const BREATH = 80

/** The question in one breath: whether [option], which they have just chosen, goes for the agent [name] too. */
export function askedToo(name: string, option: string, spoken: string): string {
  const isVi = tongueOf(spoken) === 'vi', way = option.replace(YES, '').replace(NO, '').replace(/[\s.!?]+$/u, '')
  const said = way.charAt(0).toLowerCase() + way.slice(1)
  const full = isVi ? `${name} cũng hỏi vậy: ${said} luôn nhé?` : `${name} asks the same: ${said} too?`
  if (said && full.length <= BREATH) return full
  return isVi ? `${name} cũng hỏi vậy. Trả lời như lúc nãy nhé?` : `${name} asks the same. The same answer there?`
}
