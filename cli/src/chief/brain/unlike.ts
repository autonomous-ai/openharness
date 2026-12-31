/**
 * A new question that looks like one they settled. At three they had given one of their agents a key; at half past four it asked for
 * another one, for something else, and they took it for the first, long settled (2026-12-29). So it is named by what is
 * different, by what Chief says and on the list, and what they settled is told only where it changes this one: "You picked navy for the train cover. This is the badge." was no help (2026-12-31). One of an agent's own that brings nothing new is not brought.
 */
import type { Decision } from '../types.js'
import { alike, invented, unspeakable, yesAndNo } from './check.js'
import { flat } from './describe.js'
import { content, plain, tongueOf, wrongTongue, type Tongue } from './heard.js'
import type { Answer } from './look.js'
import { stamp } from './page.js'
import { COUNTS, sentences } from './speech.js'
import { asSaid, asksToLeave, namesOneOfTwo } from './sound.js'

/** They have it in mind for some days. */
const DAYS_MS = 3 * 24 * 60 * 60_000
/** From here on the two may be taken for each other: one agent's own sooner than another's. */
const OWN = 0.34, ALIKE = 0.55
/** Seven seconds of a voice, at 15 letters a second. */
const MOST = 110

const choice = (d: { question: string; options: string[] }): string => `${d.question} ${d.options.join(' ')}`
type Asks = Pick<Answer, 'question' | 'options' | 'spoken' | 'topic' | 'facts'>
const answerTo = (d: Decision): string => d.words || d.options[d.call ?? -1] || ''

/** One they settled, that a new one is taken for. */
export interface Taken {
  d: Decision
  /** It was the same agent's. */
  isOwn: boolean
  /** Close enough that they will take one for the other, whatever a model finds. */
  isAlike: boolean
}
/** The one they settled that [its], a question of [agent]'s, is most likely taken for. */
export function takenFor(its: Asks, agent: string, all: Decision[], now: number): Taken | undefined {
  const near = all.flatMap((d) => {
    if ((d.how !== 'said' && d.how !== 'typed') || now - Date.parse(d.called ?? d.t) > DAYS_MS) return []
    const isOwn = d.agent === agent || d.also?.some((side) => side.agent === agent) === true
    const score = Math.max(alike(choice(d), choice(its)), alike(d.question, its.question), alike(d.spoken, its.spoken), d.topic && its.topic ? alike(d.topic, its.topic) : 0)
    return score >= (isOwn ? OWN : ALIKE) ? [{ d, isOwn, isAlike: score >= ALIKE, score: score + (isOwn ? 0.2 : 0) }] : []
  })
  const [first] = near.sort((a, b) => b.score - a.score || (a.d.t < b.d.t ? 1 : -1))
  return first && { d: first.d, isOwn: first.isOwn, isAlike: first.isAlike }
}

/** Their answer was to wait: asked again it is no repetition, for the time may have come. */
const PUT_OFF = /\b(?:wait|later|hold|not (?:yet|now|today|tonight|this week)|tomorrow|until|after)\b|(?:^|\s)(?:đợi|chờ|khoan|mai|chưa|sau|để đó)(?=[\s,.!?]|$)/iu
/** Whether "nothing is new" may keep it from them. Another agent never got their answer, and what is hardly like the old one is no
 *  repetition, whatever a model says: a question that is not brought leaves its agent waiting. */
export const mayBeSame = ({ d, isOwn, isAlike }: Taken): boolean => isOwn && isAlike && !PUT_OFF.test(answerTo(d))

const quoted = (text: string): string => text.split('\n').filter((line) => line.trim()).map((line) => `| ${line}`).join('\n')
export function unlikeText({ settled, whose, name, its, message, tongue }: { settled: Decision; whose: string; name: string; its: Asks; message: string; tongue: Tongue }): string {
  return [
    `They settled this at ${stamp(settled.called ?? settled.t)}, for ${whose}, and it was called "${settled.topic ?? settled.question}":\n${settled.question}\nThey heard: "${settled.spoken}"\nTheir answer: "${flat(answerTo(settled) || 'given at the keyboard', 300)}"`,
    `Now ${name} has this for them: ${its.question}\nThe options:\n${its.options.map((one, i) => `${i}: ${one}`).join('\n')}\nThe words for it so far: "${its.spoken}"${its.facts.length ? `\nKnown of it:\n${its.facts.map((fact) => `- ${fact}`).join('\n')}` : ''}`,
    `The message it came from:\n${quoted(flat(message, 2_500))}`,
    `Say it in ${tongue === 'vi' ? 'Vietnamese' : 'English'}.`,
  ].join('\n\n')
}

/** How it is said. A yes takes one of [options], so with any others these words are not to be used. */
export interface Words { same: false; spoken: string; topic: string; fact?: string; yes?: number; no?: number; options: string[] }
/** What tells it apart. `same`: nothing does. */
export type Unlike = { same: true } | Words

/** The hours that a person may say for 15:20: "at three", "just before four". */
const hoursOf = (at: string): number[] => { const hour = new Date(at).getHours(); return [hour % 12 || 12, (hour + 1) % 12 || 12] }
const inWords = (tongue: Tongue): string => COUNTS[tongue].slice(1, 13).toReversed().join('|')
const AN_HOUR = new RegExp(`\\b(?:at|past|before|since|until|by) (?:about |around |nearly )?(${inWords('en')})\\b(?! of\\b)|(?:^|\\s)(${inWords('vi')}) giờ(?=[\\s,.!?]|$)`, 'giu')
/** An hour said in words that is not when they settled it, and that nothing says either. So small a number is no amount to invented(). */
function wrongHour(spoken: string, at: string, known: string): string | undefined {
  for (const [, en, vi] of spoken.toLowerCase().matchAll(AN_HOUR)) {
    const hour = en ? COUNTS.en.indexOf(en) : COUNTS.vi.indexOf(vi!), said = en ?? `${vi} giờ`
    const isSaid = known.toLowerCase().includes(said) || new RegExp(`(?<!\\d)0?(?:${hour}|${hour + 12})(?!\\d)`).test(known)
    if (!hoursOf(at).includes(hour) && !isSaid) return said
  }
  return undefined
}

/** "You chose green for the front door.", "as you said". */
const TELLS_SETTLED = /\b(?:you(?:['’]ve| have)? (?:already |just )?(?:picked|chose|chosen|settled|decided|gave|given|said|took|taken|went (?:for|with))|as you (?:said|asked|wanted))\b|(?:^|[\s,])(?:đã (?:chọn|chốt|quyết|đưa|duyệt|đồng ý)|như đã (?:nói|dặn))(?=[\s,.!?]|$)/iu

/** Whether [spoken] tells of what they [settled]. "The paint you took is for the back door" has a word of this one alone, and none of that one. */
function tellsSettled(spoken: string, its: Asks, settled: Decision): boolean {
  const of = (d: Asks | Decision): Set<string> => new Set(content(`${choice(d)} ${d.spoken} ${d.topic ?? ''}`)), own = of(its), had = of(settled)
  return sentences(spoken).some((one) => { const all = content(one.replace(TELLS_SETTLED, ' ')); return TELLS_SETTLED.test(one) && !(tongueOf(settled.spoken) === tongueOf(its.spoken) && all.some((word) => own.has(word) && !had.has(word)) && !all.some((word) => had.has(word) && !own.has(word))) })
}

/** What the model said, held to what can be heard and to what is known; or why not. */
export function readUnlike(text: string, its: Asks, settled: Decision, message: string, tongue: Tongue): Unlike | { bad: string } {
  let said: { new?: unknown; changes?: unknown; spoken?: unknown; topic?: unknown; what_for?: unknown; yes?: unknown; no?: unknown }
  try { said = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as typeof said } catch { return { bad: 'it gave nothing that can be read' } }
  if (typeof said?.new !== 'string') return { bad: 'it did not say what is new' }
  if (!said.new.trim()) return { same: true }
  // On the list and in a sentence: "It's about the second key for tests".
  const spoken = typeof said.spoken === 'string' ? asSaid(said.spoken.replace(/^\s*\[\w+\]\s*/, '')).trim() : '', topic = typeof said.topic === 'string' ? flat(said.topic.replace(/\s*,\s*/g, ' '), 60) : ''
  const at = settled.called ?? settled.t
  const known = [settled.question, settled.spoken, ...settled.options, ...settled.facts, answerTo(settled), stamp(at), ...[...hoursOf(at), new Date(at).getMinutes()].map(String), its.question, its.spoken, ...its.options, ...its.facts, message]
  const isOld = settled.topic !== undefined && alike(topic, settled.topic) === 1 && topic.split(/\s+/).length <= settled.topic.split(/\s+/).length
  const unknown = invented(spoken, known) ?? wrongHour(spoken, at, [its.question, its.spoken, ...its.options, ...its.facts, message].join('\n'))
  const bad = unspeakable(spoken) ?? (spoken.length > MOST ? `it is ${spoken.length} letters long, ${MOST} at most` : wrongTongue(spoken, tongue) ? 'it is in the other language' : asksToLeave(spoken) ? 'a yes to it would leave things as they are'
    : tellsSettled(spoken, its, settled) && !(typeof said.changes === 'string' && said.changes.trim()) ? 'it tells of what they settled, which changes nothing here' : namesOneOfTwo(spoken, its.options) ? 'it names one of two ways, and a no does not say the other'
    : unknown ? `it says ${unknown}, which nothing says` : !topic || isOld ? 'it is called as the other one was' : undefined)
  if (bad) return { bad }
  const index = (one: unknown): number | undefined => (Number.isInteger(one) && its.options[one as number] !== undefined ? one as number : undefined)
  const fact = typeof said.what_for === 'string' && said.what_for.trim() ? `What is it for? ${flat(said.what_for, 160)}` : undefined
  return { same: false, spoken, topic, options: its.options, ...(fact && !invented(fact, known) && { fact }), ...yesAndNo({ yes: index(said.yes), no: index(said.no) }, spoken, its.options) }
}

/** With no words of a model's, what code knows by itself, said before the question. [isAgain]: it stands with it for half an hour. Undefined: it is another
 *  one, and that one like it was settled before tells them nothing. */
export const firstSaid = (spoken: string, name: string, isAgain: boolean): string | undefined => !isAgain ? undefined
  : tongueOf(spoken) === 'vi' ? `Việc này đã quyết rồi, mà ${name} hỏi lại.` : `You settled this, and ${name} asks again.`

/** Whether [words] were made for these options, in this order: else a yes to them could be the opposite. */
export const areIts = (words: Words, options: string[]): boolean => words.options.length === options.length && options.every((one, i) => plain(one) === plain(words.options[i]!))
/** What it is called, where that is what the settled one was called too. */
export const topicAgain = (topic: string | undefined, settled: Decision): string | undefined => topic && settled.topic && plain(topic) === plain(settled.topic) ? `${topic} ${tongueOf(topic) === 'vi' ? 'lần nữa' : 'again'}` : topic
