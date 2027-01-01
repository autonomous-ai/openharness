/**
 * Whether they want an agent to be told now. "I'm leaning towards circles, but don't tell Shop yet." had gone to Shop, all of it: each reader before this one asks what they choose,
 * and none whether it is to be sent (2026-12-31). No rule of words tells "Tell Shop not to use circles." from "Circles, but don't tell Shop.", their meaning does: the small judge is
 * asked for one word, of every answer and every order that says more than an option or a yes, beside what else is asked of it, at the one door that all of them leave by (deliver.ts).
 */
import { redact } from '../listen/redact.js'
import { talkLines, type Written } from './fits.js'
import { content, doubts, isQuestion, plain, tongueOf } from './heard.js'
import { prompt } from './prompts.js'
import { chancesOf, twice, type LookAccess } from './reason.js'
import { startsDoing } from './speech.js'

/** [asks]: the question of that agent, with its options. [message]: what Chief wrote for it, where it is an order. */
export interface Wanting { past: Written['past']; said: string; to: string; asks?: { question: string; options: readonly string[] }; message?: string; /** By its form a question or a wish (`wantsOf`): whether the reader of orders finds one in it. */ isOrdered?: () => Promise<boolean | undefined> }
const WAYS = ['send', 'hold', 'later', 'open'] as const
/** `hold`: not to be told now. `later`: another time, or on a word of theirs, which Chief cannot keep. `open`: nothing is decided. `unsure`: nobody could say, or not surely enough. */
export type Settled = (typeof WAYS)[number] | 'unsure'

/** They wait for it as for the others. */
const SETTLED_MS = 2_000
/** So sure that it is to go; from [NOT] on that it is not. */
export const SENDS = 0.6, NOT = 0.6
/** From here on it may be that it is to wait. */
const MAY_WAIT = 0.1

/** How likely each of [WAYS] is, in their order. Rejects where nobody could say. */
export async function settledOdds({ past, said, to, asks, message }: Wanting, access: LookAccess, signal: AbortSignal, timeoutMs = SETTLED_MS): Promise<number[]> {
  const text = [...talkLines(past), ...(asks ? [`${to} asked them: "${asks.question}" (${asks.options.join(' / ')})`] : []), `They say now: "${said}"`, message === undefined ? `Is ${to} to be told that now?` : `Is ${to} to be told now: "${message}"?`].join('\n')
  // An answer for another time is that answer: "Not tonight, on Friday."
  const words: ReadonlyArray<(typeof WAYS)[number]> = message === undefined ? WAYS.filter((one) => one !== 'later') : WAYS, odds = await chancesOf({ system: prompt('settled'), text: redact(text), access, words, timeoutMs, signal, isToSend: true })
  return WAYS.map((one) => odds[words.indexOf(one)] ?? 0)
}
export const settledBy = (odds: readonly number[]): Settled => {
  const [send, hold, later, open] = odds as [number, number, number, number]
  if (send >= SENDS) return 'send'
  // What is not to go now, for the one reason or the other, is no doubt.
  if (hold + later >= NOT) return hold >= later ? 'hold' : 'later'
  return open >= NOT ? 'open' : 'unsure'
}
/** What leads an order or ends it, and says nothing of it. */
const LED = /^(?:(?:okay|ok|and|now|then|also|please|just|rồi|và|giờ|thôi) )+/u, ENDS = /(?: (?:please|now|then|đi|nha|nhé|nhe|luôn|giúp))+$/u
/** Of the talk itself, or of the telling: who waits, looks, gives or sends has more to say. */
const NO_WORK = /^(?:let|look|wait|hold|give|tell|ask|send|cancel|leave|keep|go|get|take|share|đợi|chờ|khoan|hoãn|nghỉ|đi|nhắc|hỏi|gửi|để|bảo|nhắn|nói)(?= )/u
const LEFT_OPEN = /(?:^| )(?:or|but|if|unless|until|i|me|my|we|us|our|hay|hoặc|mà|nhưng|nếu|chừng nào|tôi|mình|anh|chị)(?= |$)/u
/** "Run only the payment tests.": an order to do something, whole, in no other words than theirs, and nothing in it of a doubt, a choice or a wait. The judge wavers at one that names nobody (2026-12-31). */
function isPlainOrder(said: string, message: string): boolean {
  const bare = (words: string): string => plain(words).replace(LED, '').replace(ENDS, ''), one = bare(said)
  const same = new Set(content(message)), all = content(one)
  return one.split(' ').length > 2 && !isQuestion(said) && !doubts(said) && !LEFT_OPEN.test(one) && !NO_WORK.test(one) && startsDoing(one, tongueOf(one)) && all.length > 0 && all.every((word) => same.has(word)) && content(bare(message)).every((word) => all.includes(word))
}
/** "Let it know I am out until noon.": they tell of themselves, and when that is, is a part of the message. It was taken for "not before noon", and nothing went (2027-01-01). */
const OF_THEMSELVES = /^(?:(?:let (?:\S+ ){1,3}know|tell (?:(?!(?:at|on|in|by|after|tonight|tomorrow|this) )\S+ ){1,3}?)(?: ?that)? ?(?:i|we)(?: ?m| am| are| ?re| ?ll| will| have| ?ve| was| were| need| want)|(?:báo|bảo|nhắn|nói)(?: với| cho)? (?:\S+ ){1,3}?(?:là |rằng )?(?:tôi|mình|anh|chị|em) )(?= |\S|$)/u
const WAITS_TO_TELL = /(?:^| )(?:but|yet|later|not|don ?t|if|unless|when|once|before|after i|i (?:say|tell you)|nhưng|khoan|chưa|đừng|nếu|lát nữa)(?= |$)/u
export const tellsOfThemselves = (said: string): boolean => { const one = plain(said).replace(LED, ''); return OF_THEMSELVES.test(one) && !WAITS_TO_TELL.test(one) && !/[.!?]\s+\S/u.test(said) }
/** [settledBy], and what code knows itself: a plain order is not undecided, nor is "Can Garden come up with a name?" where the reader of orders finds one in it ([isOrdered]): that was asked back three times of three (2026-12-31). That it is to wait is for the judge alone. */
export function settledAs({ said, message, asks }: Pick<Wanting, 'said' | 'message' | 'asks'>, odds: readonly number[], isOrdered?: boolean): Settled {
  const is = settledBy(odds), [, hold, later] = odds as [number, number, number, number]
  if (is !== 'send' && !asks && message !== undefined && odds.some((one) => one > 0) && tellsOfThemselves(said)) return 'send'
  return (is === 'open' || is === 'unsure') && odds.some((one) => one > 0) && hold + later < MAY_WAIT && !asks && message !== undefined && (isOrdered === true || isPlainOrder(said, message)) ? 'send' : is
}
/** Undecided where nobody could say in time: never sent blindly. */
export const settledOf = async (wanting: Wanting, access: LookAccess, signal: AbortSignal): Promise<Settled> => settledAs(wanting, await twice((timeoutMs, until) => settledOdds(wanting, access, until, timeoutMs), access, signal, SETTLED_MS) ?? [0, 0, 0, 0], await wanting.isOrdered?.())
