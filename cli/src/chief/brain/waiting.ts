/**
 * What waits for them, by voice: "what's waiting?" is answered from the list that DECISIONS on the Pro has (list.ts), and what
 * they pick of it is found here. All of it is code: a model is not asked which of them they mean.
 */
import { doubts, isNo, isYes, plain, type Tongue } from './heard.js'
import { soundsLike } from './names.js'
import { COUNTS } from './speech.js'

/** So many are named; of more, these matter most. */
const NAMED = 3

/** A topic inside a sentence: "the camera prices", "Mac 2", "Site's question". */
export function inWords(topic: string, tongue: Tongue): string {
  if (tongue === 'vi' || /['’]s /.test(topic) || /\d$/.test(topic) || /^(?:the|a|an|your|my) /i.test(topic)) return topic
  return `the ${topic.replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLowerCase())}`
}

/** One that waits: its topic and its agent, as the list has them (list.ts). */
export interface Waits { id: string; topic: string; agent: string }

const count = (n: number, tongue: Tongue): string => COUNTS[tongue][n] || String(n)
const upper = (text: string): string => text.replace(/^\p{Ll}/u, (first) => first.toUpperCase())
const list = (names: string[], and: string): string => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${and} ${names.at(-1)}`

/** "Twenty. The camera prices, the lamp arm and Mac 2 matter most. Which ones?" Two or three are all named. */
export function whatWaits(all: Waits[], tongue: Tongue): string {
  const named = list(all.slice(0, NAMED).map(({ topic }) => inWords(topic, tongue)), tongue === 'vi' ? 'và' : 'and'), n = count(all.length, tongue)
  if (tongue === 'vi') return all.length <= NAMED ? `Có ${n} việc: ${named}. Cái nào trước?` : `Có ${n} việc. Gấp nhất là ${named}. Cái nào trước?`
  return all.length <= NAMED ? `${upper(n)}: ${named}. Which one first?` : `${upper(n)}. ${upper(named)} matter most. Which ones?`
}

/** "Three more: the welcome script, the guide structure and the cadence image." */
export function moreWaits(all: Waits[], tongue: Tongue): string {
  const named = list(all.slice(0, NAMED).map(({ topic }) => inWords(topic, tongue)), tongue === 'vi' ? 'và' : 'and'), n = count(all.length, tongue)
  if (tongue === 'vi') return all.length <= NAMED ? `Còn ${n} việc: ${named}.` : `Còn ${n} việc. Gấp nhất là ${named}.`
  return all.length <= NAMED ? `${upper(n)} more: ${named}.` : `${upper(n)} more. ${upper(named)} matter most.`
}

const words = (text: string): string[] => plain(text).split(' ').filter((word) => word.length > 1 && !SMALL.has(word))
const SMALL = new Set('the an of to in on at for and or but not just only with without except about let us do take go talk first second third one ones that this it them all both rest skip leave out say tell me please ok okay yes no what how is are question cái việc và hoặc với của thôi chỉ trừ bỏ qua đi nhé là'.split(' '))
/** How each of [all] is told from the others: by words of its topic, and of its agent's name. */
function meant(all: Waits[], text: string): Waits[] {
  const heard = words(text)
  const own = all.map((one) => ({ one, topic: words(one.topic), agent: words(one.agent) }))
  const holds = (known: string[], word: string): boolean => known.some((other) => soundsLike(word, other))
  const at = (one: (typeof own)[number]): number => Math.min(...heard.map((word, i) => (holds(one.topic, word) || holds(one.agent, word) ? i : Infinity)))
  // A word that several share says nothing by itself: "the prices", with two of them.
  const is = (one: (typeof own)[number]): boolean => {
    const its = heard.filter((word) => holds(one.topic, word)), alone = its.filter((word) => own.filter((other) => holds(other.topic, word)).length === 1)
    return alone.length > 0 || (one.topic.length > 0 && its.length >= one.topic.length) || (its.length === 0 && heard.some((word) => holds(one.agent, word) && own.filter((other) => holds(other.agent, word)).length === 1))
  }
  return own.filter(is).sort((a, b) => at(a) - at(b)).map(({ one }) => one)
}

const NOT = /(?:^| )(?:not|except|but not|without|leave out|skip|anything but|trừ|bỏ|không lấy|không phải)(?= )/u
const EVERY = /^(?:(?:let s |ok |okay |yes |just )*(?:do |take |go through )?)?(?:all(?: of (?:them|it))?|everything|every one|both|tất cả|hết|cả hai|cả ba|làm hết)(?: (?:please|then|đi|nhé|luôn))*$/u
const FIRST = /(?:^| )(?:the )?(?:first|top|đầu tiên|đầu)(?: (two|three|2|3|hai|ba))?(?: ones?)?(?= |$)/u
const NTH: Array<[number, RegExp]> = [[1, /(?:^| )(?:the )?second(?: one)?(?= |$)|cái (?:thứ )?hai/u], [2, /(?:^| )(?:the )?third(?: one)?(?= |$)|cái (?:thứ )?ba/u], [-1, /(?:^| )(?:the )?last(?: one)?(?= |$)|cái cuối/u]]
const THE_REST = /(?:^| )(?:the (?:rest|others?)|everything else|còn lại|mấy cái (?:kia|còn lại|khác))(?= |$)/u

/**
 * Which of [all] they pick, in the order they said them, after they heard what waits. [offered]: those that were named to them:
 * a plain yes takes these. `rest`: they speak of all the others. Undefined: they said something else.
 */
export function picked(all: Waits[], text: string, offered: Waits[] = all.slice(0, NAMED)): { ids: string[]; rest?: true } | undefined {
  const said = plain(text), ids = (some: Waits[]): string[] => some.map(({ id }) => id)
  if (doubts(text) || isNo(text)) return undefined
  if (THE_REST.test(said)) return { ids: ids(all.filter((one) => !offered.includes(one))), rest: true }
  const not = NOT.exec(said)
  if (not) {
    const out = meant(all, said.slice(not.index + not[0].length)), only = meant(all, said.slice(0, not.index))
    if (out.length) return { ids: ids((only.length ? only : offered).filter((one) => !out.includes(one))) }
  }
  if (EVERY.test(said)) return { ids: ids(all) }
  const named = meant(all, said)
  if (named.length) return { ids: ids(named) }
  const first = FIRST.exec(said)
  if (first) return { ids: ids(all.slice(0, { two: 2, 2: 2, hai: 2, three: 3, 3: 3, ba: 3 }[first[1]] ?? 1)) }
  const nth = NTH.find(([, one]) => one.test(said))
  if (nth) { const one = all.at(nth[0]); return one ? { ids: ids([one]) } : undefined }
  return isYes(text) ? { ids: ids(offered) } : undefined
}

const TOPIC = /^(?:(?:ok|okay|so|and|then|now|chief|hey) )*(?:let s (?:do|talk about|go to|take|look at|discuss)|(?:what|how) about|go to|take|open|bring up|bring me|show me|next(?: is)?|i want to (?:do|talk about)|can we (?:do|talk about)|back to|nói về|xem|còn|tới|qua|làm|lấy) /u
/** "Let's do the lamp arm", "what about the camera prices?": the one of [all] they want to talk about now. */
export function wantsTopic(all: Waits[], text: string): string | undefined {
  const said = plain(text)
  if (!TOPIC.test(said) && said.split(' ').length > 4) return undefined
  const found = meant(all, said.replace(TOPIC, ''))
  return found.length === 1 && (TOPIC.test(said) || words(found[0].topic).every((word) => words(said).some((one) => soundsLike(one, word)))) ? found[0].id : undefined
}

const TOMORROW = /(?:^| )(?:tomorrow|in the morning|ngày mai|để mai|mai|sáng mai)(?= |$)/u
const LATER = /(?:^| )(?:later|not now|another time|put (?:it|them|that) off|để sau|lát nữa|khi khác|hoãn)(?= |$)/u
/** Until when they put things off: nine tomorrow morning, or a while. Undefined: they do not. */
export function putOffUntil(text: string, now: number, laterMs: number): { at: number; isTomorrow?: true } | undefined {
  const said = plain(text)
  if (TOMORROW.test(said)) { const at = new Date(now); at.setDate(at.getDate() + 1); at.setHours(9, 0, 0, 0); return { at: at.getTime(), isTomorrow: true } }
  return LATER.test(said) ? { at: now + laterMs } : undefined
}
/** "The other three tomorrow?": said back before many are put off at once. */
export function restSaid(n: number, isTomorrow: boolean, tongue: Tongue): string {
  if (tongue === 'vi') return `${n === 1 ? 'Cái còn lại' : `${upper(count(n, 'vi'))} việc còn lại`} để ${isTomorrow ? 'mai' : 'sau'} nhé?`
  return `The other ${n === 1 ? 'one' : count(n, 'en')} ${isTomorrow ? 'tomorrow' : 'later'}?`
}
