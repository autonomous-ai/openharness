/**
 * A name that the recognizer wrote as something else: "Jorge", "Rốp" and "do" of Docs, "sót" of Shop, "ga đơn" of Garden, above all an English name in a sentence of Vietnamese. Chief said
 * that nobody is called so, or told of something else (2026-12-31). The recognizer was told the names, and wrote 3 of 42 right in Vietnamese with them as without. So where an agent's name
 * stands, code holds what is there against each name by its sound; whether it is that name or a word of its own ("bảo đọc lại") the talk's own model says, asked for one word; and
 * Chief asks "Docs?" and keeps what they had said: with a yes it is as if they had said it with that name. Nothing goes by the sound alone. What they only ask is answered at once, as of that one, with its name in the answer.
 */
import { redact } from '../listen/redact.js'
import type { ChiefAgent, Decision } from '../types.js'
import { isIdea } from './check.js'
import { afterYes, asksToHear, asksTold, content, isAllDoubted, isLedByAnswer, isNo, isOrder, isQuestion, isShaky, isYes, isYesOrNo, plain, shares } from './heard.js'
import { whenIn } from './opening.js'
import { holdsLimit } from './second.js'
import { isItsName, mentioned, NAMED, namesOf, soundsLike, SURE } from './names.js'
import { prompt } from './prompts.js'
import { chancesOf, type LookAccess } from './reason.js'
import { withDigits } from './sound.js'
import { isEveryday } from './words.js'

/** [heard]: what they had said, with [word] where the name stood: one word to three. [agents]: who sounds like it. [isWritten]: it is written as a name is. [parts]: so many parts of it sound like the name's, each like its own; 1 where it has more or fewer. [isEnglish]: it stands in a sentence of English. [isTold]: somebody is told something by it, and code took it for that name: no model is asked whether it is. */
export interface Near { heard: string; word: string; agents: string[]; isWritten?: true; parts: number; isEnglish?: true; isTold?: true; /** The whole order, which can be taken back: a yes to the name is one to that. */ act?: string }

/** What a consonant is made with, whether the voice is in it, and how: S are sh and s, J what begins "giant" and "chair". */
type Made = 'P' | 'F' | 'T' | 'J' | 'S' | 'K' | 'N' | 'L' | 'W' | 'H' | ''
const ONSETS: ReadonlyArray<[RegExp, Made, boolean]> = [
  [/^(?:ngh|ng|nh|kn|n|m)/, 'N', true], [/^(?:sch|sh|s|x)/, 'S', false], [/^(?:ch|tch|tr)/, 'J', false], [/^(?:j|dge|g(?=[ei]))/, 'J', true], [/^(?:ph|f)/, 'F', false], [/^v/, 'F', true], [/^z/, 'S', true],
  [/^(?:th|t)/, 'T', false], [/^[dđ]/, 'T', true], [/^b/, 'P', true], [/^p/, 'P', false], [/^c(?=[iey])/, 'S', false], [/^(?:kh|ck|c|k|q)/, 'K', false], [/^g/, 'K', true], [/^(?:wr|r|l)/, 'L', true], [/^w/, 'W', true], [/^h/, 'H', false],
]
const NEAR_MADE: Readonly<Record<string, number>> = { JT: 0.8, JS: 0.7, FP: 0.6, LW: 0.5, LT: 0.5, LN: 0.4, FS: 0.4, HK: 0.4, KT: 0.4, PT: 0.4, JK: 0.4, ST: 0.3, LS: 0.2 }
const NEAR_VOWEL: Readonly<Record<string, number>> = { ao: 0.6, ou: 0.6, ei: 0.7, ae: 0.6 }
const STOPS = new Set<Made>(['P', 'T', 'K'])
const pair = (a: string, b: string): string => (a < b ? a + b : b + a)

interface Part { onset: Made; isVoiced: boolean; vowel: string }
interface Sound { parts: Part[]; end: Made }
const madeOf = (letters: string): [Made, boolean] => { const made = ONSETS.find(([way]) => way.test(letters)); return [made?.[1] ?? '', made?.[2] ?? true] }
/** The parts of a word, or of two, as they are heard, and how the last one ends. */
function soundOf(words: string): Sound {
  const parts: Part[] = []
  let end: Made = ''
  for (const word of words.split(/\s+/)) {
    // The "e" of "orange" is written, and not said, and so is an "h" or an "r" behind a vowel.
    const all = word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd').replace(/[^a-z]/g, '').replace(/(?<=[aeiouy][^aeiouy]+)e$/, '').replace(/(?<=[aeiouy])(?:(?:gh|h|r)(?=[^aeiouy])|h$)/g, '').replace(/aw/g, 'o').replace(/^([^aeiouy]*[aeiouy]+)r$/, '$1').replace(/x$/, 'ks').replace(/cht$/, 't')
    for (const [, before = '', vowels = ''] of all.matchAll(/([^aeiouy]*)([aeiouy]+)/g)) {
      // Of two between vowels the last begins the next part.
      const at = [...before].findIndex((_, i) => ONSETS.some(([way]) => way.exec(before.slice(i))?.[0].length === before.length - i)), [onset, isVoiced] = madeOf(before.slice(Math.max(0, at)) + vowels)
      parts.push({ onset, isVoiced, vowel: (vowels.length > 1 && /^e[oa]/.test(vowels) ? vowels[1]! : vowels[0]!).replace('y', 'i') })
    }
    end = madeOf(/[^aeiouy]*$/.exec(all)![0])[0]
  }
  return { parts, end }
}
/** How much one may be heard as the other, 0 to 1: how each part begins, its vowel, and how it ends. A foreign word keeps these where its letters all change. */
export function heardAs(a: string, b: string): number {
  const one = soundOf(a), other = soundOf(b), most = Math.max(one.parts.length, other.parts.length), least = Math.min(one.parts.length, other.parts.length)
  if (!least) return 0
  let sum = 0
  for (let i = 0; i < least; i++) {
    const x = one.parts[i]!, y = other.parts[i]!
    sum += 0.4 * Math.max(0, x.onset === y.onset ? 1 : (NEAR_MADE[pair(x.onset, y.onset)] ?? 0.1) - (x.isVoiced === y.isVoiced ? 0 : 0.2)) + 0.3 * (x.vowel === y.vowel ? 1 : NEAR_VOWEL[pair(x.vowel, y.vowel)] ?? 0.2)
  }
  // At the end of a word of Vietnamese no stop is let go: one is heard as the other.
  sum += 0.3 * (one.end === other.end ? 1 : STOPS.has(one.end) && STOPS.has(other.end) ? 0.9 : one.end === '' || other.end === '' ? 0.3 : NEAR_MADE[pair(one.end, other.end)] ?? 0)
  return Math.max(0, sum / (0.7 * least + 0.3) - 0.15 * (most - least))
}
/** So near it may be meant: in Vietnamese more words of its own are as near. And so much nearer than the next that it alone is asked for. */
const NEAR = 0.72, NEAR_ENGLISH = 0.66, CLEAR = 0.08

/** So near that one may be heard as the other whatever its letters are, "Otter" as "Order"; and so near where their letters sound alike too, "Shop" as "Ship". Of 20 agents none to three have such a one beside them (measured with made-up names, 2027-01-01). */
const SAME = 0.9, ALIKE = 0.75
/** Whether another that is open has a name so near to [agent]'s that a doubt about it may be one about which of them they said. */
function hasNear(agents: ChiefAgent[], agent: ChiefAgent, but: readonly ChiefAgent[] = []): boolean {
  // One called as a word of theirs is said as "agent Ship", and heard as "Ship".
  const names = namesOf(agents), bare = (one: ChiefAgent): string => (names.get(one.id)?.say ?? one.name).replace(/^agent /iu, ''), numberOf = (name: string): string => name.replace(/\D+/gu, ' ').trim(), its = bare(agent)
  return agents.some((one) => {
    if (one.id === agent.id || one.state === 'gone' || one.state === 'stopped' || but.some(({ id }) => id === one.id)) return false
    const other = bare(one), near = Math.max(heardAs(its, other), heardAs(other, its))
    // "Builder07" is no "Builder13", though the rest is the same.
    if (numberOf(its) !== numberOf(other)) return false
    return near >= SAME || (near >= ALIKE && soundsLike(plain(its), plain(other)))
  })
}

/** Whether a word that the recognizer doubts may be the one that says whom [heard] is for. A name that is written right is sure, but where another that is open sounds like it. With no name
 *  of theirs in it, any word that [message] does not have may be that name. A doubt about what they are to do stops nothing that can be taken back: they hear the words that went. */
export function doubtsWhom(agents: ChiefAgent[], to: readonly ChiefAgent[], { heard, message, unsure }: { heard: string; message: string; unsure: readonly string[] | undefined }): boolean {
  const said = plain(heard).split(' '), doubted = [...new Set(unsure?.flatMap((one) => plain(one).split(' ')))].filter((one) => one !== '' && said.includes(one))
  if (!doubted.length) return false
  const names = namesOf(agents), named = mentioned(agents, heard)
  return to.some((agent) => {
    const its = named.find((one) => one.agent.id === agent.id)
    if (!its) return doubted.some((one) => content(one).length > 0 && !shares(message, one))
    return plain(its.heard).split(' ').some((one) => doubted.includes(one)) && (plain(its.heard) !== plain(names.get(agent.id)?.say ?? agent.name) || hasNear(agents, agent, to))
  })
}

/** The one option of [d] that [heard] names, in a word or a number that no other option has, or that their yes or no is. Undefined: it fits none of them, or two. */
function optionNamed({ options, yes, no }: Decision, heard: string): number | undefined {
  const tokens = (text: string): Set<string> => { const all = withDigits(text); return new Set([...content(all), ...all.match(/\d+/gu) ?? []]) }
  const said = tokens(heard), ways = options.map(tokens), named = ways.flatMap((way, at) => ([...way].some((one) => said.has(one) && ways.every((other) => other === way || !other.has(one))) ? [at] : []))
  if (named.length) return named.length === 1 ? named[0] : undefined
  const first = plain(heard.slice(0, heard.length - afterYes(heard).length))
  return first === '' ? undefined : isNo(first) ? no : isYes(first) ? yes : undefined
}
/** Whether an answer to [d] is asked back for a word that the recognizer doubts. As with an order, what can be taken back goes: "Navy, sent to Shop." says the very pick, so that they can put it
 *  right. It is asked where every word is doubted, where the doubt is about whom it is for, "Chop, navy.", and where nobody took it for an option ([picked]) and it fits none of them, or two.
 *  To an idea of Chief's own every doubt counts, as their yes is the order. */
export function doubtsAnswer(agents: ChiefAgent[], d: Decision, heard: string, unsure: string[] | undefined, picked?: number | 'own' | null): boolean {
  if (!isShaky(heard, unsure)) return false
  if (isIdea(d) || isAllDoubted(heard, unsure) || doubtsWhom(agents, agents.filter(({ id }) => id === d.agent), { heard, message: heard, unsure })) return true
  const option = typeof picked === 'number' ? picked : optionNamed(d, heard), called = /^\s*([\p{L}\p{M}\p{N}'’-]+),/u.exec(heard)?.[1]
  if (option === undefined) return true
  // Who is called first, by a word that is of no option and only sounds like a name.
  return called !== undefined && isShaky(called, unsure) && !isYesOrNo(called) && !d.options.some((one) => shares(one, called)) && agents.some((agent) => !isItsName(agents, { agent, heard: called }) && heardAs(called, namesOf(agents).get(agent.id)?.say ?? agent.name) >= ALIKE)
}

/** Whom or what one speaks of, and no agent by any sound: people of a Vietnamese house, and what English points with. */
const KIN = new Set('that this these those anh chị em cô chú bác cậu dì ông bà mẹ má ba bố con cháu vợ chồng bạn sếp khách ai họ nó tụi bọn mấy đứa hai cả tất mọi hết'.split(' '))
/** What stands between that and a name: "nhắn lại Sóng", "bảo bé Sóng". With no name behind it, it may be one that was misheard. */
const BEFORE_NAME = new Set('bé cái lại xem thử'.split(' '))
/** "Don't ask me again.", "tell us later": whoever is told there is no agent, whatever stands behind it. */
const ONE_OF_US = /^(?:me|us|you|him|her|it|them)(?= |$)/iu
/** One word to three: "ga đơn". */
const words = (n: number): string => `([\\p{L}\\p{M}\\p{N}]+${' [\\p{L}\\p{M}\\p{N}]+'.repeat(n - 1)})`
/** A place in a sentence, before and behind what stands there. */
const at = (before: string, behind: string): RegExp[] => [1, 2, 3].map((n) => new RegExp(`${before}${words(n)}${behind}`, 'u'))
const START = '(?:^|[\\s,.])', END = '(?=[\\s,.?!]|$)', LAST = '(?=[.?!,]|$)', DOES = `(?:say|said|do|doing|done|need|want|think|working|waiting|wait|ask|asking|answer|write|writing|get|got|hear|been|finish|finished|ready|stuck|still|busy|know|tell)${END}`
/** Where the name of somebody told or asked stands, and of whoever a question is about. Whether what stands there is a name code cannot tell: "nhắn lại câu đó", "đọc xong chưa". */
const TOLD = [
  ...at(`${START}(?:[Tt]ell|[Aa]sk|[Rr]emind|[Mm]essage|[Hh]ave|[Gg]et(?! back to )|[Ll]et) `, ',? (?:to|that|if|whether|for|about|what|how|when|why|not|know) '),
  // "Have shot sort the labels." says no "to". Only as a sentence begins: "they have ducks" tells nobody. Nor does "get ducks": that is fetched.
  ...at("(?:^|[.!?,] )(?:(?:[Aa]nd|[Ss]o|[Tt]hen|[Oo]kay|[Pp]lease|[Cc]an you|[Cc]ould you),? )*(?:[Hh]ave|[Ll]et|[Aa]sk) ", ' '),
  ...at(`${START}(?:[Tt]ell|[Tt]old|[Aa]sk|[Aa]sked) `, LAST), ...at('^(?:[Gg]ive|[Ss]end|[Pp]ass|[Tt]ake) (?:it|that|this|them) to ', LAST),
]
const ENGLISH = [
  ...TOLD,
  // Only as a question: "Send my last message to Mia" is for whoever that is.
  ...at(`^(?:(?:[Aa]nd|[Ss]o|[Oo]kay|[Cc]hief),? )?[Ww]hat(?:['’]s| is| was) (?:my|your|our|the) (?:very )?(?:last|latest|most recent) [a-z]+ (?:(?:that )?(?:I|you|we) (?:have |had )?[a-z]+ )?(?:to|for) `, LAST),
  // Not "send the list to Mia and Jo": who stands in an order is whom the agent shall write to.
  ...at(`^(?:[Aa]nd |[Ss]o )?(?:[Ww]hat about|[Hh]ow about|[Aa]ny(?:thing| [a-z]+)? from) `, LAST),
  ...at(START, `(?:['’]s|s) (?:questions?|messages?|answers?|news|work|report)${END}`),
  ...at(`${START}(?:[Ww]hat|[Hh]ow|[Ww]hen|[Ww]hy|[Ww]here)(?: (?:is|was|did|does|do|has)|['’]s) `, ` ${DOES}`), ...at(`^(?:(?:[Aa]nd|[Ss]o|[Oo]kay|[Cc]hief),? )?(?:[Ii]s|[Ww]as|[Dd]id|[Dd]oes|[Hh]as) `, ` ${DOES}`),
]
const NHO = at(`${START}(?:[Nn]hờ|[Bb]ảo|[Nn]hắn|[Nn]hắc|[Hh]ỏi|[Kk]êu|[Dd]ặn)(?: cho| với)? `, ',? ')
const VIETNAMESE = [
  ...NHO,
  ...at(`(?:cuối|cuối cùng|gần nhất|mới nhất|sau cùng)(?: (?:của )?[\\p{L}\\p{M}]+)?(?: (?:gửi|nhắn|đưa|bảo|dặn))? (?:cho|với|tới|đến) `, ` là gì${END}`),
  ...at('^(?:[Cc]hief,? )?', ` (?:đang|vừa|nhận được|nói|cần|hỏi|trả lời|viết|làm|xong|còn|có|chưa)${END}`),
]
/** What in [heard] stands where a name does, is none, and sounds like one of theirs. */
export const nearIn = (agents: ChiefAgent[], heard: string): Near | undefined =>
  // One that has stopped is named too: they hear that it has.
  toldBySound(agents, heard) ?? (mentioned(agents, heard, () => true).some(({ score }) => score >= SURE) ? undefined : nearest(agents, heard))
/** Whom they name, as far as code can tell, by a word that only sounds like the name: "Gordon". An agent named right as well is left out, and so are words with a name in them that is right: "bé Sóng" is no Bảng giá. */
function bySound(agents: ChiefAgent[], heard: string): Array<{ agent: ChiefAgent; heard: string }> {
  const its = mentioned(agents, heard).filter(({ score }) => score >= SURE), right = its.filter((one) => isItsName(agents, one))
  return its.filter((one) => !right.some(({ agent }) => agent === one.agent) && !one.heard.split(' ').some((word) => agents.some((agent) => isItsName(agents, { agent, heard: word }))))
}
/** Whom an order would go to by ear alone: those, and one that only comes near what is written there as a name. */
export function byEar(agents: ChiefAgent[], heard: string): Array<{ agent: ChiefAgent; heard: string }> {
  const near = nearest(agents, heard)
  return [...bySound(agents, heard), ...(near?.isWritten ? agents.filter(({ id }) => near.agents.includes(id)).map((agent) => ({ agent, heard: near.word })) : [])]
}
/** One of those who is told something. "Tell Shop to ask Gordon" tells Shop alone, and "tell Shop and Gordon" both. */
function toldBySound(agents: ChiefAgent[], heard: string): Near | undefined {
  const its = bySound(agents, heard)
  if (!its.length) return undefined
  const stands = [...TOLD, ...NHO].flatMap((way) => way.exec(heard)?.slice(1) ?? []).flatMap((one) => one.split(/ (?:and|or|và|hay|hoặc) /u)).map((one) => one.replace(/^(?:the|my|our) /u, '')), right = mentioned(agents, heard).filter((one) => one.score >= SURE && isItsName(agents, one)).map(({ heard: word }) => ` ${plain(word)} `)
  for (const word of stands) {
    const all = its.filter((one) => one.heard === plain(word)).map(({ agent }) => agent.id), before = ` ${plain(heard.slice(0, heard.indexOf(word)))} `, of = right.find((one) => before.includes(one))
    if (all.length && all.length < 3 && !(of && !/ (?:and|then|also|or|và|rồi|còn|hay) /u.test(before.slice(before.lastIndexOf(of) + of.length - 1)))) return { heard, word, agents: all, parts: 1, isTold: true }
  }
  return undefined
}
/** A word written as a name whose last part alone sounds like it: "Mishap" for "me Shop". */
const AS_A_NAME = /(?<![\p{L}\p{M}\p{N}])\p{Lu}\p{Ll}{4,}(?=[\s,.?!'’]|$)/gu, TAIL = 0.85
/** In a talk about [spoken] a question with a name that sounds like one of them is about that one: nobody is asked "Shop?" for "What did you just tell Shaw?", as nothing goes to anybody by it. */
export function ofTalk(agents: ChiefAgent[], heard: string, spoken: readonly string[]): Near | undefined {
  if (!spoken.length || isOrder(heard) || !(isQuestion(heard) || asksToHear(heard))) return undefined
  const its = nearIn(agents, heard), near = its ?? (mentioned(agents, heard, () => true).some(({ score }) => score >= SURE) ? undefined : byTail(agents.filter(({ id }) => spoken.includes(id)), heard))
  return near?.agents.length === 1 && spoken.includes(near.agents[0]!) && (asksToHear(heard) || isAskedOf(near)) ? near : undefined
}
/** Whether [word] is a name or a word of the talk's own: it stood elsewhere than where an agent is told or asked something ("George called about the cake"), here or earlier, or Chief said it before they did. It is no agent's then, however near it sounds. */
export function isOwnWord(agents: ChiefAgent[], { heard, word }: Pick<Near, 'heard' | 'word'>, past: ReadonlyArray<{ heard: string; said: string }>): boolean {
  const its = plain(word), times = (words: string): number => ` ${plain(words).replaceAll(' ', '  ')} `.split(` ${its.replaceAll(' ', '  ')} `).length - 1
  const theirs = past.filter((one) => times(one.heard) > 0)
  return times(heard) > 1 || (theirs.length ? theirs.some((one) => times(one.heard) > 1 || plain(nearIn(agents, one.heard)?.word ?? '') !== its) : past.some(({ said }) => times(said) > 0))
}
function byTail(agents: ChiefAgent[], heard: string): Near | undefined {
  const names = namesOf(agents)
  for (const [word] of heard.matchAll(AS_A_NAME)) {
    const tail = word.replace(/^[^aeiouy]*[aeiouy]+/iu, ''), its = isEveryday(word.toLowerCase()) ? [] : agents.filter(({ id }) => heardAs(tail, names.get(id)!.say) >= TAIL)
    if (its.length === 1) return { heard, word, agents: [its[0]!.id], parts: 1 }
  }
  return undefined
}
/** The model asked by itself, in whatever words, whether the one that nobody has is that agent: "Nobody here is called Gordon, do you mean Garden?" What they had said is kept with that question too, or their yes
 *  had a second one to the same order. [said] names that one alone, and nothing of what is to be done: a yes to "Shall I tell Garden to water them?" is to that. */
export function nearAsked(agents: ChiefAgent[], heard: string, said: string): Near | undefined {
  if (!said.trimEnd().endsWith('?')) return undefined
  const near = nearest(agents, heard), named = mentioned(agents, said).filter(({ score }) => score >= NAMED)
  if (!near || named.length !== 1 || !near.agents.includes(named[0]!.agent.id)) return undefined
  return shares(said, withName(near, '')) ? undefined : { ...near, agents: [named[0]!.agent.id] }
}
function nearest(agents: ChiefAgent[], heard: string): Near | undefined {
  const running = agents.filter(({ state }) => state !== 'gone' && state !== 'stopped'), names = namesOf(agents)
  // Of a longer name each word may be what they said, but not one that others have too.
  const wordsOf = ({ id }: ChiefAgent): string[] => names.get(id)!.say.split(' ').filter((one) => /\p{L}{2}/u.test(one)), lower = (one: string): string => one.normalize('NFC').toLowerCase()
  const own = new Map(running.map((agent) => [agent.id, wordsOf(agent).filter((one) => !isEveryday(lower(one)) && !running.some((other) => other !== agent && wordsOf(other).includes(one)))]))
  const found = (ways: readonly RegExp[]): string[] => ways.flatMap((way) => way.exec(heard)?.slice(1) ?? []), english = found(ENGLISH)
  // A name that stands there right is no other one: "Read me shops question" has it, and so has "nói Sóng", which sounds like Nhãn.
  const isTheirs = (word: string): boolean => agents.some(({ id }) => names.get(id)!.say.split(' ').some((one) => /[\p{L}\p{N}]{2}/u.test(one) && [lower(one), `${lower(one)}s`].includes(lower(word))))
  const isBefore = (word: string): boolean => {
    if (!BEFORE_NAME.has(lower(word))) return false
    const behind = heard.slice(heard.search(new RegExp(`${START}${word} `, 'u'))).trim().split(/[^\p{L}\p{M}\p{N}]+/u).slice(1)
    return isTheirs(behind.find((one) => !BEFORE_NAME.has(lower(one)) && !KIN.has(lower(one))) ?? '')
  }
  const stands = [...english, ...found(VIETNAMESE)], all = stands.filter((word) => !KIN.has(lower(word)) && !ONE_OF_US.test(word) && !word.split(' ').some(isTheirs) && !isBefore(word))
  // "Docs, wait for Jorge." and "Have Docs ask Jorge" call one of them: whoever else is in it is theirs.
  if (stands.some(isTheirs) || agents.some((agent) => wordsOf(agent).some((one) => lower(heard).startsWith(`${lower(one)}, `)))) return undefined
  const least = (word: string): number => (english.includes(word) ? NEAR_ENGLISH : NEAR)
  const near = all.map((word) => ({ word, its: running.map(({ id }) => ({ id, score: Math.max(0, ...own.get(id)!.map((one) => heardAs(word, one))) })).sort((a, b) => b.score - a.score) })).filter(({ word, its }) => (its[0]?.score ?? 0) >= least(word))
  const best = near.reduce<(typeof near)[number] | undefined>((most, one) => (most && most.its[0]!.score >= one.its[0]!.score ? most : one), undefined)
  if (!best) return undefined
  const { word } = best, its = best.its.filter(({ score }) => score >= least(word) && best.its[0]!.score - score < CLEAR)
  // Three that are as near are no guess any more. A word that begins the sentence is written so anyway.
  return its.length > 2 ? undefined : { heard, word, agents: its.map(({ id }) => id), ...(/^\p{Lu}/u.test(word) && !heard.startsWith(word) && !isEveryday(lower(word)) && { isWritten: true as const }), parts: Math.max(1, ...own.get(its[0]!.id)!.filter((one) => heardAs(word, one) >= least(word) && soundOf(one).parts.length === soundOf(word).parts.length).map((one) => soundOf(one).parts.length)), ...(english.includes(word) && { isEnglish: true as const }) }
}

/** What the model is asked: whether [word] is one of [names], misheard. */
export interface MaybeName extends Pick<Near, 'heard' | 'word' | 'parts' | 'isWritten' | 'isEnglish'> { names: readonly string[] }
const NAME_MS = 1_500
/** So sure that it is the name. One syllable sounds like many a word, two in a row like few and three like hardly any, and what is written as a name is one, of whomever. In English, where a first name is somebody they know, fewer words of its own are taken for one. */
export const barOf = ({ parts, isWritten, isEnglish }: Pick<Near, 'parts' | 'isWritten' | 'isEnglish'>): number => (isEnglish ? (isWritten ? 0.45 : parts > 1 ? 0.6 : 0.7) : isWritten || parts > 2 ? 0.5 : parts === 2 ? 0.8 : 0.94)
export async function nameOdds({ heard, word, names, isEnglish }: MaybeName, access: LookAccess, signal: AbortSignal): Promise<number> {
  const [, name] = await chancesOf({ system: prompt(isEnglish ? 'near-name-english' : 'near-name'), text: redact([`As written: "${heard}"`, ...names.map((name) => `With the name: "${withName({ heard, word }, name)}"`), `In question: "${word}", or ${names.join(' or ')}`].join('\n')), access, words: ['word', 'name'], timeoutMs: NAME_MS, signal, isToSend: true })
  return name!
}
/** Undefined: nobody could say in time. */
export const isMisheard = async (asked: MaybeName, access: LookAccess, signal: AbortSignal): Promise<boolean | undefined> => await nameOdds(asked, access, signal).then((odds) => odds >= barOf(asked), () => undefined)

/** What they had said, with the name of [agent] in it. */
export const withName = ({ heard, word }: Pick<Near, 'heard' | 'word'>, name: string): string => heard.replace(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${word}(?![\\p{L}\\p{M}\\p{N}])`, 'u'), () => name)
const TO_DO = ['(?:[Tt]ell|[Aa]sk|[Rr]emind|[Gg]et) (?:the |my |our )?NAME,? to ', '(?:[Hh]ave|[Ll]et) (?:the |my |our )?NAME ', '(?:[Nn]hờ|[Bb]ảo|[Nn]hắn|[Nn]hắc|[Kk]êu|[Dd]ặn) NAME '].map((way) => `^(?:(?:[Aa]nd|[Ss]o|[Tt]hen|[Oo]kay|[Pp]lease|[Cc]an you|[Cc]ould you),? )*${way}(.+?)[.!?]*$`)
/** What that one is to do, in their words, where the whole of what they said is that one order. [isMore]: also with what they only tell behind it, "They are blurry." */
export function actOf({ heard, word }: Pick<Near, 'heard' | 'word'>, isMore = false): string | undefined {
  const act = TO_DO.map((way) => new RegExp(way.replace('NAME', () => word), 'u').exec(heard.trim())?.[1]).find((one) => one !== undefined), more = act?.split(/(?<=[.!?…])\s+/u).slice(1) ?? []
  return act === undefined || (more.length > 0 && !(isMore && !more.map((one) => one.replace(/^(?:and|but|so|then|và|còn|rồi|mà)\s+/iu, '')).some((one) => isQuestion(one) || isOrder(one)))) || /^(?:and|or|not|và|hay|hoặc|đừng|không) /u.test(act) ? undefined : act[0]!.toUpperCase() + act.slice(1)
}
/** They ask Chief about that one, and have it told and asked nothing: "What did you just tell Gordon?", and no "Ask Gordon whether it is done." */
const OPENS_ASKING = /^(?:(?:and|so|okay|chief|but),? )?(?:what|when|where|which|who|why|how|did|does|do|is|are|was|were|has|any)(?: |['’])/iu
export const isAskedOf = ({ heard, word }: Pick<Near, 'heard' | 'word'>): boolean => isQuestion(heard) && !isOrder(heard) && (OPENS_ASKING.test(heard.trim()) || ![...TOLD, ...NHO].some((way) => way.exec(heard)?.slice(1).some((one) => one.split(/ (?:and|or|và|hay|hoặc) /u).includes(word))))
/** How a question is led in, and what may be an order behind it or beside it: "Is Shaw done, tell him to …" */
const LED_IN = /^(?:(?:and|so|okay|ok|well|but|chief|vậy|thế|còn)[,.!]?\s+)+/iu, MORE = /[,.;:?!…]\s+\S|\s(?:and|then|so|if|but|rồi|thì|còn|nếu|và)\s/iu
/** They ask of that one and no more, and nobody is told anything in it: with the name put in, no order can go by it. */
export const isOnlyAsked = (near: Near): boolean => near.agents.length === 1 && !near.isTold && isQuestion(near.heard) && isAskedOf(near) && !MORE.test(near.heard.trim().replace(LED_IN, ''))
  && ![...TOLD, ...NHO].some((way) => way.exec(near.heard)?.slice(1).some((one) => one.split(/ (?:and|or|và|hay|hoặc) /u).includes(near.word)))
/** They ask what went to that one: an agent, as nobody else is told anything by Chief, and no look at the word is needed. */
export function isOfWhatWent({ heard, word, isTold }: Near): boolean {
  const told = asksTold(heard, [word])
  return !isTold && told?.of !== undefined && !told.isHalfHeard
}
/** An order to one name, which nobody here has: "Tell George to water the pots." With nobody it is near to for sure they are asked whom to tell. "Tell Mia that the soup is hot" is no order to an agent. */
const TO_STRANGER = ['[Tt]ell|[Aa]sk|[Rr]emind|[Gg]et', '[Nn]hờ|[Bb]ảo|[Nn]hắn|[Nn]hắc|[Kk]êu|[Dd]ặn'].map((verbs, i) => new RegExp(`^(?:(?:[Aa]nd|[Ss]o|[Tt]hen|[Oo]kay|[Pp]lease|[Cc]an you|[Cc]ould you),? )*(?:${verbs}) (\\p{Lu}[\\p{L}\\p{M}]+)${i ? ' (?!(?:là|rằng) )' : ',? to '}`, 'u'))
export function toStranger(agents: ChiefAgent[], heard: string): Near | undefined {
  const word = TO_STRANGER.map((way) => way.exec(heard.trim())?.[1]).find((one) => one !== undefined)
  if (word === undefined || word === 'Chief' || isEveryday(word.toLowerCase()) || KIN.has(word.toLowerCase()) || mentioned(agents, word, () => true).some(({ score }) => score >= NAMED)) return undefined
  return actOf({ heard, word }) === undefined ? undefined : { heard, word, agents: [], parts: 1 }
}
/** So many words are an answer to "Docs?", and more are something else. */
const SHORT = 4
/** It is not whoever was asked for: "No.", "No, Mia.", "Not Menu.", or all of it said once more behind a no. Then what they had said stands as they said it. */
export function isOther({ heard: was, word, agents: asked }: Near, agents: ChiefAgent[], heard: string): boolean {
  const said = plain(heard), rest = said.replace(/^(?:(?:no|nope|nah|không|not|phải|à|ơ)(?: |$))+/u, ''), its = mentioned(agents, heard).filter(({ score }) => score >= NAMED)
  // "No, Garden." says whom they mean; "Not Menu." only whom they do not.
  if (its.length) return its.every(({ agent }) => asked.includes(agent.id)) && /(?:^| )(?:not|không phải) /u.test(said) && rest.split(' ').length <= SHORT
  // With nobody asked for, a no is to telling anybody.
  return (isNo(heard) && asked.length > 0) || (rest !== said && (rest === plain(was) || (rest.split(' ').length <= SHORT && ` ${rest} `.includes(` ${plain(word)} `))))
}
/** Whom they mean by their answer to that: the one asked for, or whom they name instead. */
export function meantBy({ agents: asked }: Near, agents: ChiefAgent[], heard: string): string | undefined {
  const its = heard.trim().split(/\s+/).length > SHORT ? [] : mentioned(agents, heard).filter(({ score }) => score >= NAMED)
  if (its.length) return its.length === 1 ? its[0]!.agent.id : undefined
  return asked.length === 1 && ((isYes(heard) && isYesOrNo(heard)) || (!isNo(heard) && isLedByAnswer(heard) && besideName(heard, '') !== undefined)) ? asked[0] : undefined
}
/** What they want otherwise, behind that yes or beside [name]: "Garden, but tomorrow." It goes with the order, or they are asked. */
export function besideName(heard: string, name: string): string | undefined {
  const rest = afterYes(name ? heard.replace(new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[^\p{L}\p{N} ]/gu, '.')}(?![\\p{L}\\p{N}])`, 'iu'), '') : heard).replace(/^[\s,.!–-]+|[\s,.!]+$/gu, '')
  return holdsLimit(`${rest} `) || /^(?:not|không|đừng) \S/iu.test(rest) || whenIn(rest, Date.now()) !== undefined ? rest : undefined
}
