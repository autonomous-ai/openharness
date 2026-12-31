/**
 * A name that the recognizer wrote as another one: "Jorge" and "Rốp" of Docs, "Sót" of Shop, above all an English name in a sentence of Vietnamese. It is no agent's,
 * and Chief said so, or told of something else (2026-12-31). Where it stands as an agent's name does, and sounds like one of theirs, Chief asks "Docs?" and keeps
 * what they had said: with a yes it is as if they had said it with that name. Nothing goes by the sound alone.
 */
import type { ChiefAgent } from '../types.js'
import { isYes, isYesOrNo } from './heard.js'
import { mentioned, NAMED, namesOf, SURE } from './names.js'
import { isEveryday } from './words.js'

/** [heard]: what they had said, with [word] where the name stood. [agents]: who sounds like it. */
export interface Near { heard: string; word: string; agents: string[] }

/** What a consonant is made with, whether the voice is in it, and how: S are sh and s, J what begins "giant" and "chair". */
type Made = 'P' | 'F' | 'T' | 'J' | 'S' | 'K' | 'N' | 'L' | 'W' | 'H' | ''
const ONSETS: ReadonlyArray<[RegExp, Made, boolean]> = [
  [/^(?:ngh|ng|nh|kn|n|m)/, 'N', true], [/^(?:sh|s|x)/, 'S', false], [/^(?:ch|tch|tr)/, 'J', false], [/^(?:j|dge|g(?=[ei]))/, 'J', true], [/^(?:ph|f)/, 'F', false], [/^v/, 'F', true], [/^z/, 'S', true],
  [/^(?:th|t)/, 'T', false], [/^[dđ]/, 'T', true], [/^b/, 'P', true], [/^p/, 'P', false], [/^c(?=[iey])/, 'S', false], [/^(?:kh|ck|c|k|q)/, 'K', false], [/^g/, 'K', true], [/^(?:wr|r|l)/, 'L', true], [/^w/, 'W', true], [/^h/, 'H', false],
]
const NEAR_MADE: Readonly<Record<string, number>> = { JT: 0.8, JS: 0.7, FP: 0.6, LW: 0.5, LT: 0.5, LN: 0.4, FS: 0.4, HK: 0.4, KT: 0.4, PT: 0.4, JK: 0.4, ST: 0.3, LS: 0.2 }
const NEAR_VOWEL: Readonly<Record<string, number>> = { ao: 0.6, ou: 0.6, ei: 0.7, ae: 0.6 }
const STOPS = new Set<Made>(['P', 'T', 'K'])
const pair = (a: string, b: string): string => (a < b ? a + b : b + a)

interface Sound { onset: Made; isVoiced: boolean; vowel: string; end: Made; parts: number }
/** The first part of a word as it is heard, and how many parts it has. */
function soundOf(word: string): Sound {
  const all = word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd').replace(/[^a-z]/g, ''), made = ONSETS.find(([way]) => way.test(all))
  const rest = all.slice(made ? made[0].exec(all)![0].length : 0), vowels = /^[^aeiouy]*([aeiouy]+)/.exec(rest)?.[1] ?? ''
  const after = rest.slice(rest.indexOf(vowels) + vowels.length).replace(/^(?:gh|h(?=[a-z])|r(?=[a-z]))/, ''), end = ONSETS.find(([way]) => way.test(after))?.[1] ?? ''
  // The "e" of "orange" is written, and not said.
  const parts = (all.replace(/e$/, '').match(/[aeiouy]+/g) ?? ['']).length
  return { onset: made?.[1] ?? '', isVoiced: made?.[2] ?? true, vowel: (vowels.length > 1 && /^e[oa]/.test(vowels) ? vowels[1]! : vowels[0] ?? '').replace('y', 'i'), end, parts }
}
/** How much one may be heard as the other, 0 to 1: how it begins, its vowel, and how it ends. A foreign word keeps these where its letters all change. */
export function heardAs(a: string, b: string): number {
  const one = soundOf(a), other = soundOf(b)
  const onset = one.onset === other.onset ? 1 : (NEAR_MADE[pair(one.onset, other.onset)] ?? 0.1) - (one.isVoiced === other.isVoiced ? 0 : 0.2)
  const vowel = one.vowel === other.vowel ? 1 : NEAR_VOWEL[pair(one.vowel, other.vowel)] ?? 0.2
  // At the end of a word of Vietnamese no stop is let go: one is heard as the other.
  const end = one.end === other.end ? 1 : STOPS.has(one.end) && STOPS.has(other.end) ? 0.9 : one.end === '' || other.end === '' ? 0.3 : NEAR_MADE[pair(one.end, other.end)] ?? 0
  return Math.max(0, 0.4 * onset + 0.3 * vowel + 0.3 * end - 0.15 * Math.abs(one.parts - other.parts))
}
/** So near it may be meant, so much nearer than the next that it alone is asked for, and so near that a question needs no asking. */
const NEAR = 0.72, CLEAR = 0.08, SAME = 0.85

/** Whom one calls in a sentence of Vietnamese: people, and no agent. */
const KIN = new Set('anh chị em cô chú bác cậu dì ông bà mẹ má ba bố con cháu vợ chồng bạn sếp khách ai họ nó tụi bọn mấy đứa hai cả tất mọi hết'.split(' '))
const WORD = '([\\p{L}\\p{M}\\p{N}]+)'
/** Where the name of somebody told or asked stands. In Vietnamese the recognizer writes a name with a capital, as "nhắn lại" and "hỏi xem" are none. */
const TOLD = [new RegExp(`(?:^|[\\s,.])(?:[Tt]ell|[Aa]sk|[Rr]emind|[Mm]essage|[Hh]ave|[Gg]et) ${WORD} (?:to|that|if|whether|for|about|what|how|when|why|not) `, 'u'), new RegExp(`(?:^|[\\s,.])(?:[Nn]hờ|[Bb]ảo|[Nn]hắn|[Nn]hắc|[Hh]ỏi|[Kk]êu|[Dd]ặn)(?: cho)? (?=\\p{Lu})${WORD} `, 'u')]
/** Where the name of whoever a question is about stands. */
const ASKED = [new RegExp(`${WORD}['’]s (?:questions?|messages?|answers?|news|work|report)(?=[\\s,.?!]|$)`, 'u'), new RegExp(`(?:^|[\\s,.])(?:[Ww]hat|[Hh]ow|[Ww]hen|[Ww]hy|[Ww]here) (?:is|was|did|does|has) ${WORD} (?:say|said|do|doing|done|need|want|think|working|waiting|ask|answer|write|get|got|hear|been)(?=[\\s,.?!]|$)`, 'u'),
  new RegExp(`^(?:[Cc]hief,? )?${WORD} (?:đang|vừa|nhận được|nói|cần|hỏi|trả lời|viết|làm|xong)(?=[\\s,.?!]|$)`, 'u')]

/** The word in [heard] that is no agent's name, stands where one does, and sounds like one of theirs. [isSame]: so near, in a question, that it is that one. */
export function nearIn(agents: ChiefAgent[], heard: string): (Near & { isSame?: true }) | undefined {
  // One that has stopped is named too: they hear that it has.
  if (mentioned(agents, heard, () => true).some(({ score }) => score >= SURE)) return undefined
  const told = TOLD.map((way) => way.exec(heard)?.[1]).find(Boolean), word = told ?? ASKED.map((way) => way.exec(heard)?.[1]).find(Boolean)
  if (!word || isEveryday(word.toLowerCase()) || KIN.has(word.toLowerCase())) return undefined
  const running = agents.filter(({ state }) => state !== 'gone' && state !== 'stopped'), names = namesOf(agents)
  // Of a longer name each word may be what they said, but not one that others have too.
  const wordsOf = ({ id }: ChiefAgent): string[] => names.get(id)!.say.split(' ').filter((one) => /\p{L}{2}/u.test(one))
  if (agents.some((agent) => wordsOf(agent).some((one) => one.toLowerCase() === word.toLowerCase()))) return undefined
  const near = running.map((agent) => ({ agent, score: Math.max(0, ...wordsOf(agent).filter((one) => !isEveryday(one.toLowerCase()) && !running.some((other) => other !== agent && wordsOf(other).includes(one))).map((one) => heardAs(word, one))) })).sort((a, b) => b.score - a.score)
  const best = near[0]
  if (!best || best.score < NEAR) return undefined
  const its = near.filter(({ score }) => score >= NEAR && best.score - score < CLEAR)
  // Three that are as near are no guess any more.
  return its.length > 2 ? undefined : { heard, word, agents: its.map(({ agent }) => agent.id), ...(told === undefined && its.length === 1 && best.score >= SAME && { isSame: true as const }) }
}
/** What they had said, with the name of [agent] in it. */
export const withName = ({ heard, word }: Near, name: string): string => heard.replace(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${word}(?![\\p{L}\\p{M}\\p{N}])`, 'u'), () => name)
/** So many words are an answer to "Docs?", and more are something else. */
const SHORT = 4
/** Whom they mean by their answer to that: the one asked for, or whom they name instead. */
export function meantBy({ agents: asked }: Near, agents: ChiefAgent[], heard: string): string | undefined {
  const its = heard.trim().split(/\s+/).length > SHORT ? [] : mentioned(agents, heard).filter(({ score }) => score >= NAMED)
  if (its.length) return its.length === 1 ? its[0]!.agent.id : undefined
  return asked.length === 1 && isYes(heard) && isYesOrNo(heard) ? asked[0] : undefined
}
