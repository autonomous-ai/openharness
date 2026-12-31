/**
 * Chief's pick with the person's own past calls beside the question: the 12 most like it and the last five of the same six hours, each a line with what its agent
 * proposed, what they took and what they said. Of 318 calls that nothing was chosen by it had 243 right this way, and 245 with the 16 nearest told whole (10 to 12, p 0.83), and it
 * saw 12 of the 64 where they chose otherwise than the agent, and 9 with those (2026-12-31). The person's own model is asked with the same (own.ts).
 *
 * What was measured is devices/harness-pro/training/recall.py, and this is the same word for word: testing/recall.json holds
 * the two to each other.
 *
 * It is a call of its own, once a decision is open. The looks, which say whether to bring it, never see a past call: what
 * someone tends to choose is no reason to ask them less. And nobody is told "you usually": the reason for a pick that is not
 * the look's comes from another call, which is shown no past call and so cannot say it. `beside` is there for when they ask
 * why: then Chief says that it also went by what they chose before.
 */
import type { Decision } from '../types.js'
import { prompt } from '../brain/prompts.js'
import { redact } from '../listen/redact.js'
import { chancesOf, LookFailed, reason, type LookAccess } from '../brain/reason.js'
import { isHandedOver } from './handedOver.js'
import type { Wrote } from './wrote.js'

const NEAREST = 12
/** About 900 tokens. */
const LETTERS = 3_600
/** And so many of the last, no older than this. */
const LAST = 5, LAST_MS = 6 * 3_600_000
/** Three thoughts had said it before, in 20 to 60 seconds: of 678 calls of one person they had 521 right, and one word over every order of the options 523
 *  (2026-12-30). So it is written down before more of their answers. */
const PICK_MS = 15_000
/** A letter that is not among the likeliest. */
const LEAST = 1e-6
const EVEN = 1e-9
const WHY_THINKING = 1_000
/** The light is on already, and the person hears a why only when they ask for it. */
const WHY_MS = 60_000
const WHY_CHARS = 400
/** Its standing prompts, `prompts/think-pick.md` and `prompts/think-why.md`. */
export const PICK_PROMPT = 'think-pick'
export const WHY_PROMPT = 'think-why'
/** One option more than were written, always the last, and only in what a model is shown: more than a third of what one person decided took none of the options
 *  (2026-12-31), and a model that never sees that believes that people always take one. It is in no decision, is never picked, and nobody is told of it. */
export const OWN_WAY = 'None of these: something of their own'
/** Each of the options has a letter, and so has [OWN_WAY]. */
export const MOST_OPTIONS = 25

/** A pick that takes the place of the look's, while the decision is open and has no answer. */
export interface Better {
  pick: number
  /** How many past calls were beside the question. */
  beside: number
  /** It finds it likelier that they take none of the options (`Decision.other`). */
  isOther: boolean
  /** Why it would take that, in a call of its own once this is asked for: the look's, where that picked the same. Empty when none comes. */
  why(): Promise<string>
}

type Asked = Pick<Decision, 'kind' | 't' | 'question' | 'options' | 'facts' | 'spoken' | 'proposed'>

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone
export const letterOf = (option: number): string => String.fromCharCode(65 + option)
/** Options as a model is shown them, each with its letter. */
export const laid = (options: readonly string[]): string => options.map((option, place) => `${letterOf(place)}. ${option}`).join('\n')
const answeredAt = (d: Decision): number => Date.parse(d.called ?? d.t)

/** Masked before it is cut: half a key is no shape that a mask knows. */
export function clip(text: string | undefined, length: number): string {
  const plain = redact(text ?? '').split(/\s+/).filter(Boolean).join(' ')
  const letters = Array.from(plain)
  return letters.length <= length ? plain : `${letters.slice(0, length - 1).join('')}…`
}

/** Kept, as it is slow to make: of a thousand past calls each needs it, and 124 ms of Chief went by with each question (2026-12-30). */
const clocks = new Map<string, Intl.DateTimeFormat>()
/** Friday 17:40, where the person is: a habit of a Friday is one of their Fridays. */
function day(t: string, zone: string): string {
  const clock = clocks.get(zone) ?? new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  clocks.set(zone, clock)
  const parts = clock.formatToParts(new Date(t))
  const of = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? ''
  return `${of('weekday')} ${of('hour')}:${of('minute')}`
}

/** They took none of the options, and said what they want. With no `call` at all nobody has said yet which option it was: Think is asked that (brain/think.ts). */
const isOwnWay = ({ call, how, words }: Decision): boolean => call === null && (how === 'said' || how === 'typed') && !!words?.trim()
/** They gave an agent a password or a key that it asked for. */
const isGiven = ({ question, options, words, reason }: Decision): boolean => [words, reason].some((said) => said && !options.includes(said) && isHandedOver(question, said))
/** Text without what does not tell two of them apart. */
export const flat = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** What Chief opened was answered within seconds or some minutes of what they typed: of 31 calls 264 s at most, and one at 20 minutes (2027-01-01). "Yes" of another day is another call. */
const SAME_MS = 30 * 60_000
/** Their words of a call, as far as they tell it from another. Kept, as it is asked at each question. */
const spoke = new WeakMap<Decision, string>(), wordsOf = (words = ''): string => flat(words).slice(0, 200)
const spokeOf = (d: Decision): string => { const its = spoke.get(d) ?? wordsOf(d.words); spoke.set(d, its); return its }
/** Whether [own], a decision of Chief's, is the call that [its] typed words made: of the same agent, and to the same message, or in the same words at that time. An agent writes on while they answer: of 31
 *  only 6 stood on the message right before the answer, and the words found 31 of 33. */
export function isSameCall(own: Decision, its: { agent: string; message: number; words?: string; at: number }): boolean {
  const isSaid = spokeOf(own) !== '' && spokeOf(own) === wordsOf(its.words) && Math.abs(answeredAt(own) - its.at) <= SAME_MS
  return [own, ...own.also ?? []].some(({ agent, message }) => agent === its.agent && (isSaid || (message > 0 && message === its.message)))
}
/** What the person had answered when [asked] was opened, with one of its options or in a way of their own, the oldest first. What Chief opened itself and had read out of their typing too (past.ts) is one call: its own. */
export function known(asked: Pick<Decision, 't'>, all: readonly Decision[]): Decision[] {
  const isOption = (d: Decision): boolean => d.how !== 'later' && d.how !== 'moved_on' && d.how !== 'auto' && Number.isInteger(d.call) && d.options[d.call!] !== undefined
  const opened = Date.parse(asked.t), isTheirs = (d: Decision): boolean => d.options.length > 1 && d.options.length <= MOST_OPTIONS && (isOption(d) || isOwnWay(d)) && !isGiven(d)
  const past = all.filter(isTheirs).map((d) => ({ d, at: answeredAt(d) })).filter(({ at }) => at < opened).sort((a, b) => a.at - b.at || (a.d.id < b.d.id ? -1 : 1)).map(({ d }) => d)
  const own = new Map<string, Decision[]>()
  for (const d of past) if (!d.imported) for (const { agent } of [d, ...d.also ?? []]) { const its = own.get(agent); if (its) its.push(d); else own.set(agent, [d]) }
  return past.filter((d) => !d.imported || !(d.message > 0) || !own.get(d.agent)?.some((one) => isSameCall(one, { agent: d.agent, message: d.message, words: d.words, at: answeredAt(d) })))
}

function terms({ question, options, facts, t }: Asked, zone: string): Set<string> {
  const text = [question, ...options, ...facts, day(t, zone).split(' ')[0]].join(' ').toLowerCase()
  return new Set((text.match(/[\p{L}\p{N}_]+/gu) ?? []).filter((word) => Array.from(word).length > 2))
}

/** Kept of each past call, by the record, which a change makes anew: its words are found once, and not at each question, where 10,000 calls held up all of Chief
 *  for 320 ms and 25,000 for 870 (2026-12-30). Each word is a number here, as 25,000 calls have two million. */
const kept = new WeakMap<Decision, { zone: string; words: Uint32Array; at: number }>(), numbers = new Map<string, number>()
const numberOf = (word: string): number => { const its = numbers.get(word) ?? numbers.size; numbers.set(word, its); return its }
function keptOf(d: Decision, zone: string): { words: Uint32Array; at: number } {
  const had = kept.get(d)
  if (had?.zone === zone) return had
  const its = { zone, words: Uint32Array.from(terms(d, zone), numberOf), at: answeredAt(d) }
  kept.set(d, its)
  return its
}

/** The past calls most like it, the most like last: those of its kind before others, then by the words they share, where one
 *  that few have counts for more. As many as fit in [letters]. */
export function nearest(asked: Asked, past: readonly Decision[], zone = HERE, letters = LETTERS): Decision[] {
  const held = past.map((d) => keptOf(d, zone)), isMine = new Uint8Array(numbers.size), common = new Uint32Array(numbers.size)
  for (const word of terms(asked, zone)) { const its = numbers.get(word); if (its !== undefined) isMine[its] = 1 }
  for (const { words } of held) for (const word of words) common[word]!++
  const found = past.map((d, i) => {
    let shared = 0
    for (const word of held[i]!.words) if (isMine[word]) shared += Math.log((1 + past.length) / common[word]!)
    // Rounded: words added up in another order must not put another call first.
    return { d, isKind: Number(d.kind === asked.kind), shared: Math.round(shared * 1e6) / 1e6, at: held[i]!.at }
  }).sort((a, b) => a.isKind - b.isKind || a.shared - b.shared || a.at - b.at).slice(-NEAREST).map(({ d }) => d)
  while (found.reduce((sum, d) => sum + Array.from(told(d)).length + 1, 0) > letters) found.shift()
  return found
}

/** A past call, as it is shown beside a question: a line of its own. */
function told({ question, options, proposed, call, words, reason: because }: Decision): string {
  const offered = options[proposed ?? -1], theirs = clip([words, because].filter(Boolean).map((said) => clip(said, 300)).join('; '), 120)
  const took = offered !== undefined && proposed === call ? 'as proposed' : clip(options[call ?? -1] ?? OWN_WAY, 80)
  return `- ${clip(question, 160)}${offered === undefined ? '' : ` Proposed: ${clip(offered, 80)}.`} They took: ${took}.${theirs && ` "${theirs}"`}`
}

/** What they wrote last to their agents (wrote.ts), as it stands before a question: which of it, and how. */
const wroteTo = ({ t }: Asked, wrote: readonly Wrote[]): string => wrote.filter(({ at }) => Date.parse(at) < Date.parse(t)).map(({ to, text }) => `- To ${clip(to, 30)}: "${clip(text, 200)}"`).join('\n')

/** What stands before a question: the past calls most like it, the last ones of the same hours, of those they had answered when it was opened, and what they had written last to their agents. [count]: how many
 *  calls there are. Without any nothing does. The nights know of no messages (training/dataset.py `beside`). */
export function beside(asked: Asked, all: readonly Decision[], wrote: readonly Wrote[], zone = HERE): { text: string; count: number } {
  const past = known(asked, all), like = nearest(asked, past, zone), opened = Date.parse(asked.t)
  if (!like.length) return { text: '', count: 0 }
  const last = past.slice(-LAST).filter((d) => opened - answeredAt(d) <= LAST_MS), lines = (some: readonly Decision[]): string => some.map(told).join('\n')
  const parts = [['What they chose before:', lines(like)], ['What they decided last, the newest last:', lines(last)], ['What they wrote last to their agents, the newest last:', wroteTo(asked, wrote)]]
  return { text: `${parts.filter(([, its]) => its).map((part) => part.join('\n\n')).join('\n\n')}\n\nWhat they are asked now:\n\n`, count: new Set([...like, ...last]).size }
}

/** The first fact of all, where it is known: no other says as much of what they will choose. */
const proposal = ({ proposed, options }: Asked): string[] => (proposed === undefined ? [] : [options[proposed] === undefined ? 'The agent itself proposes none of them' : `The agent itself proposes: ${clip(options[proposed], 200)}`])

/** What the model is asked: the question, with [before] in front of it (`beside`). [order]: the options as they are laid out, each by its place, and [OWN_WAY] by the
 *  one behind them. */
export function put(asked: Asked, before = '', zone = HERE, order: readonly number[] = [...asked.options.keys(), asked.options.length]): string {
  const facts = [...proposal(asked), ...asked.facts.slice(0, 12).map((fact) => clip(fact, 300))]
  return before + [
    `Kind: ${clip(asked.kind, 40)}`,
    `When: ${day(asked.t, zone)}`,
    `Question: ${clip(asked.question, 600)}`,
    ...(facts.length ? ['Facts:', ...facts.map((fact) => `- ${fact}`)] : []),
    ...(asked.spoken ? [`Chief says: ${clip(asked.spoken, 600)}`] : []),
    'Options:',
    ...order.map((option, place) => `${letterOf(place)}. ${clip(asked.options[option] ?? OWN_WAY, 200)}`),
  ].join('\n')
}

/** The ways the options are laid out: as they are, then turned until each has stood in each place once (training/dataset.py `orders`). */
export const orders = (count: number): number[][] => Array.from({ length: count }, (_, turn) => Array.from({ length: count }, (_, place) => (place + turn) % count))
/** The logs of [all] as shares of one. */
const shared = (all: number[]): number[] => { const most = Math.max(...all), sum = all.reduce((total, one) => total + Math.exp(one - most), 0); return all.map((one) => one - most - Math.log(sum)) }
/** How likely each option is, as logs of shares of one. [logs]: how likely the letter in each place was, for each of the [orders]: one may be likely for its place alone. */
export function meanOf(count: number, logs: readonly number[][]): number[] {
  const all = orders(count).map((order, n) => { const each = shared(logs[n]!); return order.map((_, option) => each[order.indexOf(option)]!) })
  return shared(Array.from({ length: count }, (_, option) => all.reduce((sum, one) => sum + one[option]!, 0) / all.length))
}

/** The likeliest of the options by [mean], where [OWN_WAY] stands last. Only what is there to take is picked; [isOther]: that they go a way of their own is likelier than any of it. */
export function likeliest(mean: readonly number[]): { pick: number; best: number; isOther: boolean } {
  const options = mean.slice(0, -1), best = Math.max(...options)
  return { pick: options.indexOf(best), best, isOther: mean.at(-1)! > best }
}

/** Chief's pick for a decision that is open, with the person's past calls and their last words beside it: the likeliest of its options over every order of them and
 *  [OWN_WAY], a second in all. Undefined when there are none, or the model gave no answer: then the look's stands. */
export async function pickBeside(decision: Decision, all: readonly Decision[], wrote: readonly Wrote[], access: LookAccess, { signal }: { signal?: AbortSignal } = {}): Promise<Better | undefined> {
  const before = beside(decision, all, wrote), options = decision.options.length, count = options + 1, until = signal ?? new AbortController().signal
  if (!before.count || options < 2 || options > MOST_OPTIONS || until.aborted) return undefined
  const words = Array.from({ length: count }, (_, i) => letterOf(i).toLowerCase())
  const logs = await Promise.all(orders(count).map(async (order) => (await chancesOf({ system: prompt(PICK_PROMPT), text: put(decision, before.text, HERE, order), access, words, timeoutMs: PICK_MS, signal: until })).map((one) => Math.log(Math.max(one, LEAST)))))
    .catch((error: unknown) => { if (error instanceof LookFailed) return undefined; throw error })
  if (!logs) return undefined
  // Even: nothing over all orders tells one from another, as where a model with no odds names the same letter in each (part 9). The same logs added up in another
  // order differ in the last place.
  const mean = meanOf(count, logs), { pick, best, isOther } = likeliest(mean)
  if (mean.slice(0, options).filter((one) => best - one < EVEN).length > 1) return undefined
  const why = async (): Promise<string> => {
    if (pick === decision.pick) return decision.why
    try {
      const { text } = await reason({ system: prompt(WHY_PROMPT), text: `${put(decision, '', HERE, decision.options.map((_, i) => i))}\n\nYou would take: ${letterOf(pick)}. ${clip(decision.options[pick], 200)}`, access, thinking: WHY_THINKING, maxTokens: WHY_THINKING + 1_000, timeoutMs: WHY_MS, signal, first: true })
      return clip(text.trim().split('\n')[0], WHY_CHARS)
    } catch (error) {
      if (error instanceof LookFailed) return ''
      throw error
    }
  }
  return { pick, beside: before.count, isOther, why }
}
