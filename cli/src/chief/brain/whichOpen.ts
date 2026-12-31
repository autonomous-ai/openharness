/**
 * "Shop, go with the second option.", "the other one", "Shop, yes.": they say which place, and not of what. An agent that asks two things gets nothing by
 * that: Chief asks once which of them is meant. Only what Chief has just read out alone is meant by itself, and who names the thing itself is never asked.
 * It had gone to the older of two, as that one was still before them (2026-12-31).
 */
import type { ChiefAgent, Decision } from '../types.js'
import { isDismay } from './change.js'
import { shares, afterYes, content, isGlad, isNo, shortOf, isQuestion, isYesOrNo, plain, understood, type Tongue } from './heard.js'
import { handles, mentioned, NAMED } from './names.js'
import { hasAll } from './second.js'
import { drops } from './words.js'
import { list, questionsIn, sentences } from './speech.js'

const ONE = '(?:(first|1st|đầu|thứ nhất)|(second|2nd|thứ hai)|(third|3rd|thứ ba)|(last|final|cuối)|(other|former|latter|kia|còn lại))'
const COUNTED = '(?:option|number|choice|answer|phương án|lựa chọn|số|cách) (?:number |số )?(?:(one|1|a|một)|(two|2|b|hai)|(three|3|c|ba))'
const PLACE = new RegExp(`(?:^| )(?:the |cái |câu |phương án |lựa chọn |cách )*(?:${ONE}(?: (?:tiên|cùng))?(?: (?:one|option|choice|answer|two))?|${COUNTED})(?= |$)`, 'u')
/** A place that stands for the thing: "the second paragraph" is one of something else. */
const STANDS = new RegExp(`(?:^| )(?:the |cái |câu |phương án |lựa chọn |cách )+(?:first|second|third|last|final|other|former|latter|đầu|cuối|kia|còn lại|thứ (?:nhất|hai|ba))(?: (?:tiên|cùng))?(?= (?:please|then|for|to|is|sounds|looks|seems|best|đi|nha|nhé|ạ|luôn|cho|thì|được)(?= |$)|$)|(?:^| )(?:first|second|third|last|final|other|đầu|thứ (?:nhất|hai|ba)|cuối) (?:one|option|choice|answer)(?= |$)|(?:^| )${COUNTED}(?= |$)`, 'u')
const PLACED = ['the first one', 'the second one', 'the third one', 'the last one']

/** What they said, without the names in it. */
export type Said = { heard: string; /** With none of the agents' names. */ rest: string; named: string[] }
export function saidTo(agents: ChiefAgent[], heard: string): Said {
  const named = mentioned(agents, heard).filter(({ score }) => score >= NAMED), names = handles(agents)
  const rest = named.reduce((text, { agent, heard: as }) => { const own = plain(names.get(agent.id) ?? ''); return text.replace(` ${own && ` ${plain(as)} `.includes(` ${own} `) ? own : plain(as)} `, ' ') }, ` ${plain(heard)} `)
  return { heard, rest: rest.replace(/\s+/gu, ' ').trim(), named: named.map(({ agent }) => agent.id) }
}
const wordsOf = (d: Decision): string => `${d.topic ?? ''} ${d.question} ${d.spoken} ${d.options.join(' ')}`
/** The words of [d] that none of the others has. */
const ownOf = (d: Decision, all: readonly Decision[]): Set<string> => { const others = new Set(all.filter((one) => one !== d).flatMap((one) => content(wordsOf(one)))); return new Set(content(wordsOf(d)).filter((word) => !others.has(word))) }
/** The ones of [all] that [text] names something of. */
export const namedOf = (all: readonly Decision[], text: string): Decision[] => all.filter((d) => { const own = ownOf(d, all); return content(text).some((word) => own.has(word)) })

/** They say a place, or a yes or a no, and nothing of what it is. */
export const isPlaceOnly = ({ heard, rest }: Said): boolean => !heard.includes('?') && (isYesOrNo(rest) || STANDS.test(plain(rest)))
/**
 * Of an agent's open questions [its], the one that such words are to. [before]: what Chief said last, and [asks], the one that stands since: something else may have come behind it.
 * [several]: they asked for more than one of them, and what was read of it, or left out, tells nothing of which they mean.
 * 'which': nobody can tell. Undefined: there is but one, or their words say more than a place.
 */
export function whichOf(its: readonly Decision[], said: Said, before: string, asks: string | undefined, several = false): Decision | 'which' | undefined {
  if (its.length < 2 || !isPlaceOnly(said)) return undefined
  const named = namedOf(its, said.rest)
  if (named.length) return named.length === 1 ? named[0] : 'which'
  if (several) return 'which'
  // The same question asked twice is the one that was put last.
  const last = before.trimEnd().endsWith('?') ? its.filter(({ id }) => id === asks) : [], read = last.length ? last : its.filter((d) => hasAll(before, questionsIn(d.spoken) || d.spoken))
  return read.length === 1 && namedOf(its, before).every((d) => d === read[0]) ? read[0] : 'which'
}
const FILLS = /(?:^| )(?:ok|okay|yes|yeah|please|then|go|going|goes|with|for|take|pick|choose|use|do|it|is|the|to|chọn|lấy|dùng|làm|theo|đi|nha|nhé|ạ|luôn)(?= |$)/gu
/** Such a message answers one of these questions: an option of it, a place in it, or a yes. Undefined: it is an order of its own. */
export function answeredBy(its: readonly Decision[], message: string): Decision | 'some' | undefined {
  const words = content(message), of = words.length ? its.filter(({ options }) => options.some((option) => { const known = new Set(content(option)); return words.every((word) => known.has(word)) })) : []
  if (of.length) return of.length === 1 ? of[0] : 'some'
  return isYesOrNo(message) || (STANDS.test(plain(message)) && plain(message).replace(PLACE, ' ').replace(FILLS, '').trim() === '') ? 'some' : undefined
}
/** The option of [d] that their words have the place of. */
export function optionAt(d: Decision, rest: string): number | undefined {
  if (isYesOrNo(rest)) { const is = understood(d, rest); return typeof is === 'object' && is.sure ? is.option : undefined }
  const [, ...at] = PLACE.exec(plain(rest)) ?? [], place = at.findIndex((one) => one !== undefined)
  // Of "the other one" nobody knows what it is the other of, once it is asked which question it is to.
  const word = place < 0 || place === 4 ? undefined : PLACED[place > 4 ? place - 5 : place], is = word === undefined ? undefined : understood(d, word)
  return typeof is === 'object' && is.sure ? is.option : undefined
}
/** What may stand beside the name of the one they mean. Any other word says something else, or not surely: "the gate is broken", "the shelf, maybe". */
const BESIDE = new Set('for the one ones i mean meant it s is that to of a an with go my question please oh um ah ok okay yes yeah well sorry then cho cái câu của ý là bên đó ấy đi nha nhé ạ à ừ dạ em chief'.split(' '))
/** Asked "For the desk or the gate?", they say which, and nothing else: by its words, or by its place in that. */
export function toldOf(all: readonly Decision[], { heard, rest, named }: Said): Decision | undefined {
  if (heard.includes('?') || named.some((id) => !all.some((d) => d.agent === id))) return undefined
  const its = namedOf(all, rest), [d] = its
  // "Docs.", "For Docs.": of two that ask one thing each, the name is enough.
  const whose = all.filter(({ agent }) => named.length === 1 && named[0] === agent)
  if (whose.length === 1 && plain(rest).split(' ').every((word) => !word || BESIDE.has(word))) return whose[0]
  if (d) { const known = new Set([...content(wordsOf(d)), ...plain(wordsOf(d)).split(' ')]); return its.length === 1 && plain(rest).split(' ').every((word) => BESIDE.has(word) || known.has(word) || content(word).some((one) => known.has(one))) ? d : undefined }
  const words = plain(rest), [, ...at] = STANDS.test(words) ? PLACE.exec(words) ?? [] : [], place = at.findIndex((one) => one !== undefined)
  if (place < 0 || place === 4 || !words.replace(PLACE, ' ').trim().split(/\s+/u).every((word) => !word || BESIDE.has(word))) return undefined
  return place === 3 ? all.at(-1) : all[place > 4 ? place - 5 : place]
}
/** They named another agent than the one that asks: "For Site, or for Docs?" What each of them asks is no word of theirs. */
export const whichAgentSaid = (names: string[], tongue: Tongue): string => (tongue === 'vi' ? `${names.map((one, at) => `${at ? 'cho' : 'Cho'} ${one}`).join(', hay ')}?` : `${names.map((one, at) => `${at ? 'for' : 'For'} ${one}`).join(', or ')}?`)
/** "For the desk or the gate?" Where one has no name of its own, the questions themselves. */
export function whichOpenSaid(all: ReadonlyArray<{ topic?: string; spoken: string }>, tongue: Tongue): string {
  const topics = all.map(({ topic = '' }) => topic.replace(/^the /iu, '').replace(/^\p{Lu}(?=\p{Ll})/u, (first) => first.toLowerCase()))
  if (topics.some((one) => !one) || new Set(topics).size < topics.length) return `${tongue === 'vi' ? 'Cho câu nào?' : 'To which one?'} ${all.map(({ spoken }) => questionsIn(spoken) || spoken).join(tongue === 'vi' ? ' Hay: ' : ' Or: ')}`
  return tongue === 'vi' ? `Cho ${list(topics, 'hay')}?` : `For ${list(topics.map((one) => `the ${one}`), 'or')}?`
}
/** They name an agent, and none that asks [d], and say nothing but an answer: "Yes. Mill.", "Mill, the second one.", "Mill, honey." That is never the answer to [d]. "Mill can wait. Honey." is, and
 *  so is a name that is one of its options. */
export function isAnothers(d: Decision, { rest, named, heard }: Said): boolean {
  if (!named.length || heard.includes('?') || [d.agent, ...(d.also ?? []).map(({ agent }) => agent)].some((id) => named.includes(id))) return false
  const its = new Set(plain(d.options.join(' ')).split(' '))
  return isYesOrNo(rest) || plain(rest).replace(PLACE, ' ').replace(FILLS, ' ').trim().split(/\s+/u).every((word) => !word || BESIDE.has(word) || its.has(word) || isYesOrNo(word))
}
/** A name in [heard] is one that [d] speaks of itself: "Does it go to Mill, or to Docs?" */
export const hasNameOf = (d: Decision, agents: ChiefAgent[], heard: string): boolean => mentioned(agents, heard).some(({ agent, score }) => score >= NAMED && agent.id !== d.agent && mentioned(agents, wordsOf(d)).some((one) => one.agent.id === agent.id && one.score >= NAMED))
/** What is being talked of is [d]: Chief has just asked it, or it is the agent of [d] that the talk is about ([matter], matter.ts). A bare yes goes nowhere else: behind word of another
 *  agent's fence, and "Want to hear the rest?", one had answered what stood before them since long (2026-12-31). */
export function isAskedIn(d: Decision, before: string, matter: readonly string[] | undefined, asked = ''): boolean {
  if (plain(before).endsWith(plain(questionsIn(d.spoken) || d.spoken))) return true
  const its = new Set(content(wordsOf(d))), ofIt = (text: string): boolean => content(text).some((word) => its.has(word)), last = sentences(before).at(-1) ?? ''
  // "Another one?", "Shall I read it?": Chief has just asked something else, and a yes is to that, whatever stands behind it. What they had said of [d] itself, or of "that", has its question there: "For the US only?", behind "what about just the US".
  if (last.endsWith('?') && ![last, asked].some(ofIt) && !POINTS.test(plain(asked)) && !shares(last, asked) && !sharesName(last, asked)) return false
  // They had asked of a thing that [d] does not speak of, and nor does the answer.
  if (isQuestion(asked) && !isYesOrNo(asked.replace(/\s+(?:chưa|không)\s*\??\s*$/iu, '')) && content(asked).length && !POINTS.test(plain(asked)) && !ofIt(asked) && !ofIt(before)) return false
  return !matter?.length || [d.agent, ...(d.also ?? []).map(({ agent }) => agent)].some((id) => matter.includes(id))
}
/** "The US" is a name in both, and "us" is a word like "the". */
const sharesName = (a: string, b: string): boolean => { const known = new Set(b.match(/\p{Lu}[\p{L}\p{N}]+/gu)); return (a.replace(/^\S+\s*/u, '').match(/\p{Lu}[\p{L}\p{N}]+/gu) ?? []).some((one) => known.has(one)) }
/** "Yes.", "Perfect.", "Yes, read it.": a yes or a no to something, that says nothing of what [d] asks. */
export function isBareTo(d: Decision, rest: string): boolean {
  if (isYesOrNo(rest) || isGlad(rest)) return true
  const its = new Set(content(wordsOf(d))), behind = afterYes(rest)
  return behind !== rest && isYesOrNo(rest.slice(0, rest.length - behind.length)) && !content(behind).some((word) => its.has(word))
}
const TURNS_DOWN = /^(?:(?:oh|um|well|ok|okay|à|ờ|ừ) )*(?:(?:no )?(?:not (?:now|yet|today|tonight|really)|leave (?:it|that)|let it be|skip (?:it|that)|drop (?:it|that)|later|maybe later|another time|no need)|(?:thôi )?(?:để sau|lát nữa|chưa|khoan|không cần|khỏi cần))(?: (?:for now|then|thanks|thank you|alone|there|đi|đã|nha|nhé|ạ))*$/u
/** A no by itself to what Chief has just asked, be it that they want none of it, or not now: "Thôi.", "No thanks.", "Leave it.". After it a bare yes is no answer to that. "Drop it.", to "Drop it?", is the yes. */
export const turnsDown = (d: Decision, words: string): boolean => !words.includes('?') && !isDismay(words) && (isNo(words) || (!shares(wordsOf(d), words) && (drops(plain(words)) || shortOf(words) === 'nothing' || TURNS_DOWN.test(plain(words)))))
const POINTS = /(?:^| )(?:it|its|that|this|they|them|those|these|nó|đó|này|kia|vậy|thế|chúng|tụi)(?= |$)/u
const FIRST = { en: ['First', 'Second', 'Third'], vi: ['Thứ nhất', 'Thứ hai', 'Thứ ba'] }
const within = (text: string): string => text.replace(/^\p{Lu}(?=\p{Ll})/u, (first) => first.toLowerCase())
/** "And one more, about the gate." Where one has no name of its own, how many. */
export function leftOutSaid(left: ReadonlyArray<{ topic?: string }>, tongue: Tongue): string {
  if (!left.length) return ''
  const topics = left.map(({ topic = '' }) => within(topic.replace(/^the /iu, ''))), about = topics.every(Boolean) ? list(tongue === 'vi' ? topics : topics.map((one) => `the ${one}`), tongue === 'vi' ? 'và' : 'and') : '', n = left.length
  if (tongue === 'vi') return `Còn ${n === 1 ? 'một' : n} câu nữa${about && `, về ${about}`}.`
  return `And ${n === 1 ? 'one' : n} more${about && `, about ${about}`}.`
}
/** "First, the shelf: a jug or a boat? Second, ...": all that one agent asks, as many as they listen to, and what is left of it. */
export function allReadSaid(all: ReadonlyArray<{ topic?: string; spoken: string }>, tongue: Tongue, most: number): string {
  const read = all.slice(0, FIRST[tongue].length).map(({ spoken }, at) => `${FIRST[tongue][at]}, ${within(spoken)}`)
  while (read.length > 1 && read.join(' ').length > most) read.pop()
  return [...read, leftOutSaid(all.slice(read.length), tongue)].filter(Boolean).join(' ')
}
