/**
 * From what the looks made of an agent to a decision that waits for the person. Whether it is theirs is settled by then;
 * this finds the best of the looks' words for it, and holds to the messages what the check says no look could see.
 */
import { sawOf } from '../shared/saw.js'
import type { ChiefAgent, ChiefMessage, Decision, Reader } from '../types.js'
import { alike, checkOpen, FACTS, invented, isIdea, isOpen, SPOKEN_CHARS, terms, unspeakable, words, type OpenInput, yesAndNo } from './check.js'
import type { Decisions } from './decisions.js'
import { flat } from './describe.js'
import type { Answer } from './look.js'
import { content, isOtherPart, tongueOf, wrongTongue, type Tongue } from './heard.js'
import { lastingIn, lastingOf, lastingOfAct } from './lasting.js'
import { namesOneOfTwo, namesTwoWays, needsWays, NO_WAY_BACK, questionOf, reasonOf, stiff, toneOf, twoOfAKind, WEIGHS, SAYS_I, saysI } from './sound.js'
import { findAgent, handles } from './names.js'
import { bareOption, bothSaid, inSentence, isUntold, optionsSaid, sentences, startsDoing, waitsOnlySaid } from './speech.js'
import { asksOnceMore, onItsScreen, shownIn } from './still.js'
import { askedOfAll, isOne } from './too.js'
import { areIts, topicAgain, type Words } from './unlike.js'

/** The same choice in other words. */
const SAME = 0.6
/** The same question of one agent: it may ask two that are like each other, and each waits. */
const SAME_QUESTION = 0.85
/** The first thing they ask back of a question whose agent does not stand still. */
const WORKS_ON: Record<Tongue, string> = { en: 'Does it wait for this? When it asked, it worked on with the rest.', vi: 'Nó có đứng chờ việc này không? Lúc hỏi, nó vẫn làm tiếp phần còn lại.' }
/** How long after its answer a question that comes again is that question, and not a new one like it. */
const ANSWERED_MS = 60 * 60_000
/** An agent that asks the same again within this of the answer has done nothing since, if it says nothing in between. */
const AT_ONCE_MS = 60_000

export interface Desk {
  reader: Reader
  decisions: Decisions
  now(): number
}
/** What came of it, and the rules that led there, for whoever watches. */
export interface Brought { decision?: Decision; code: string[] }
/** The agent's own message that needs the person, and what the looks at it said. */
export interface Seen {
  agent: ChiefAgent
  name: string
  message: number
  answers: Answer[]
  /** Which of the three looks each answer is, from 1: one that failed is counted too. */
  numbers?: number[]
  /** By which text of the looks. */
  brought?: string
  /** It has stood so for half an hour, and was looked at again. */
  again?: boolean
  /** The newest message the looks were shown: what was said to the agent until then is no answer. */
  upTo?: ChiefMessage
  /** The newest up to which they were shown all of it. */
  known?: ChiefMessage
  /** What the person wrote of it: words that are theirs to hear, and the language they use with this agent. */
  theirs?: string
  tongue?: Tongue
  /** They answered the same for another agent a moment ago, and only have to say whether it goes for this one too. */
  asks?: { spoken: string; yes: number; fact: string }
  /** It looks like one they settled: how a model says what is different, or what code says first where it does not (unlike.ts). */
  unlike?: { settled: Decision; words?: Words; first?: string }
}

const choice = (d: { question: string; options: string[] }) => `${d.question} ${d.options.join(' ')}`

/** Its question, with as many of the sentences before it as can be said in time. */
export function shorter(spoken: string): string {
  const sentences = spoken.replace(/[*_`#]/g, '').match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g)?.map((s) => s.trim()) ?? []
  const asks = sentences.findLastIndex((s) => s.endsWith('?'))
  if (asks < 0) return ''
  let said = sentences[asks]!
  for (let i = asks - 1; i >= 0 && `${sentences[i]} ${said}`.length <= SPOKEN_CHARS; i--) said = `${sentences[i]} ${said}`
  return said
}

/**
 * Its options as the person can answer them. "Yes" and "no" are taken at their word later, with no model to ask, so only a
 * question they answer may have options that begin so: "tonight, or after the sale?" has none.
 */
export function answers(options: string[], spoken: string): string[] {
  // By the question, or by what the answers go on with. A name with a mark on it makes no English one Vietnamese.
  const isVi = tongueOf(questionOf(spoken) || spoken) === 'vi' || isOtherPart(options.map((o) => o.replace(/^(?:yes|no)\s*[,:–-]\s*/iu, '')).join(' '), 'en')
  const bare = namesTwoWays(spoken) ? options.map((o) => o.replace(/^(?:yes|no|có|không)\s*[,:–-]\s*(?=\S)/iu, '')).map((o) => o.charAt(0).toUpperCase() + o.slice(1))
    : isVi ? options.map((o) => o.replace(/^(?:yes|no)(?=\s*(?:[,:–-]|$))/i, (word) => (word.toLowerCase() === 'yes' ? 'Có' : 'Không'))) : options
  const kept = [...new Map(bare.map((o) => [o.toLowerCase(), o])).values()].slice(0, 4)
  return kept.length < 2 ? (isVi ? ['Có', 'Không'] : ['Yes', 'No']) : kept
}

/**
 * The options open on an agent's screen, word for word, as only those can be chosen there, in the order the look names
 * them, so "the second one" is the second that was said. [at]: where an option of the look's stands among them, or -1.
 */
export function onScreen(screen: string[], looked: string[]): { options: string[]; at: (index: number) => number } {
  const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
  const like = (a: string, b: string) => {
    const [x, y] = [words(a), words(b)]
    return [...x].filter((w) => y.has(w)).length / Math.max(1, Math.min(x.size, y.size))
  }
  const left = [...screen]
  const found = looked.map((o) => {
    const best = left.reduce<string | undefined>((a, b) => (like(b, o) > (a === undefined ? 0 : like(a, o)) ? b : a), undefined)
    if (best !== undefined) left.splice(left.indexOf(best), 1)
    return best
  })
  const options = [...found.filter((o) => o !== undefined), ...left].slice(0, 4)
  return { options, at: (index) => options.indexOf(found[index] ?? '') }
}

const YES_OR_NO = /^(?:yes|no|có|không)(?=[\s,.:;–-]|$)/iu
/** "The tall drawing of one red tulip" is known by its thing. */
const ofWhat = (option: string): string => startsDoing(bareOption(option), tongueOf(option)) ? option : option.replace(/(?<=\S \S+) (?:of|for|with|from|in|on|at|của|cho|với|ở|trên|trong) .*$/iu, '')
const TAKES = words('use take pick choose make put set try bake paint print dùng thử chọn lấy')
/** Whether the [options] have all that its question [put] says, so that they can stand for it: "to every customer" is not lost. Of a way that is not in what the agent [wrote] nobody would know whose it is. */
function isWhole(spoken: string, before: string, put: string, options: string[], topic = '', wrote?: string): boolean {
  const known = new Set(content([before, topic, ...options].join(' '))), of = wrote === undefined ? undefined : new Set(content(wrote))
  return !/\b(?:all|every|everyone|everybody|both)\b|tất cả|mọi|hết/iu.test(put) && content(put).every((word) => known.has(word) || TAKES.has(word)) && (!of || tongueOf(wrote!) !== tongueOf(spoken) || twoOfAKind(options)!.every((own) => own.some((word) => of.has(word))))
}
/**
 * [spoken] with all the ways in it, where it names one of those its look says the agent asks about: "Should it be round, or square?" had come as
 * "Make it round?" beside "Round" and "Square". Its yes answered what nobody had asked, and a no said nothing. Undefined where it stays: beside
 * options that begin with yes and no, or where the "or" in the question is not between the options. [wrote]: the agent's message, for where the look
 * lost the other way in its own question as well. Of two of a kind both are said, whoever asked how.
 */
function allWays({ question, topic, need, options }: Answer, spoken: string, { theirs, tongue, wrote }: Pick<Seen, 'theirs' | 'tongue'> & { wrote?: string }): string | undefined {
  const put = questionOf(spoken), asks = questionOf(question), its = tongueOf(spoken), before = spoken.slice(0, spoken.lastIndexOf(put)), isOne = (!!topic || !!before.trim()) && namesOneOfTwo(spoken, options) && isWhole(spoken, before, put, options, topic, wrote)
  if (need === 'forbidden' || !put || namesTwoWays(spoken) || options.length < 2 || (!isOne && options.some((option) => YES_OR_NO.test(option)))) return undefined
  // What sets each apart from the others is what the question must have, and what [spoken] has of one alone.
  const each = options.map(content), own = each.map((all, n) => all.filter((word) => !each.some((other, at) => at !== n && other.includes(word)))), names = (text: string): number => { const known = new Set(content(text)); return own.filter((all) => all.some((word) => known.has(word))).length }
  // "Archive the old or broken orders, and keep the rest?" has its "or" elsewhere: right behind it one of them has to begin.
  const isIt = (one: string): boolean => namesTwoWays(one) && tongueOf(one) === its && names(one) === options.length && own.flat().includes(content(one.split(/[\s,](?:or|hay|hoặc)\s/iu).at(-1)!)[0] ?? '')
  // Of what the agent wrote only its last question is the one it asks now. Its words are not said for it, as its "I" is not Chief's, so what must be heard whole stays as it is.
  const last = (wrote ?? '').split('\n').flatMap(sentences).findLast((one) => one.endsWith('?'))
  const isAsked = isIt(asks), isWritten = !isAsked && !!topic && last !== undefined && isIt(last) && lastingOfAct(spoken) === undefined
  if (!isOne && (names(spoken) !== 1 || !(isAsked || isWritten))) return undefined
  // "Pay the plumber 400 euros now?" is not answered by "now" where only "now, or on Friday?" was heard.
  const keeps = (said: string): boolean => invented(spoken, [said]) === undefined && [NO_WAY_BACK, WEIGHS].every((one) => { const has = one.exec(spoken)?.[0]; return has === undefined || said.toLowerCase().includes(has.trim().toLowerCase()) })
  // A name keeps its capital: "Redis, or Postgres?"
  const isName = (word: string): boolean => new RegExp(`[\\p{L}\\p{N},] ${word}(?!\\p{L})`, 'u').test(`${question}\n${wrote ?? ''}`)
  const both = ((options.length === 2 ? bothSaid(options, its) ?? (isOne ? bothSaid(options.map(ofWhat), its) : undefined) : undefined) ?? optionsSaid(options, its)).replace(/(?<=, (?:or|hay) )(\p{L})(\p{L}*)/u, (word, first: string, rest: string) => { const name = first.toUpperCase() + rest; return isName(name) ? name : isOne ? inSentence(word) : word }), about = topic ? `${topic}: ` : ''
  return [...(isAsked ? [asks, `${about}${asks}`] : []), ...(isOne && before.trim() ? [both] : []), `${about}${both}`].map((said) => `${before}${said}`).find((said) => keeps(said) && !unspeakable(said) && [undefined, saysI(before) ? SAYS_I : undefined].includes(stiff(said, { options, theirs, tongue, topic })))
}

const ITEM = /^\s*(?:[-*•–]|\(?(?:\d|[a-d])[.)])\s+(?=\S)/i
/** The ways that the agent names in [wrote], each by the words that no other has: those with an "or" between them in its last question, or else those of a list right beside it. */
function waysIn(wrote: string): string[][] {
  const lines = wrote.split('\n').filter((line) => line.trim()), at = lines.findLastIndex((line) => !ITEM.test(line) && line.includes('?')), asks = sentences(lines[at] ?? '').findLast((one) => one.endsWith('?')) ?? ''
  // What stands before "shall I" is none of them: "The plan is drawn but for the tent, shall I put it on the hill or by the lake?"
  const put = /\s(?:or|hay|hoặc)\s/iu.test(asks) ? asks.replace(/^.*[,;:]\s+(?=(?:shall|should|do|does|will|would|can|could|may|is|are)\s)/iu, '').split(/\s*,\s*(?:(?:or|hay|hoặc)\s+)?|\s+(?:or|hay|hoặc)\s+/iu) : []
  let from = at, to = at + 1
  while (from > 0 && ITEM.test(lines[from - 1]!)) from--
  while (to < lines.length && ITEM.test(lines[to]!)) to++
  const list = at < 0 ? [] : from < at ? lines.slice(from, at) : lines.slice(at + 1, to)
  const all = [put, list.map((line) => line.replace(ITEM, ''))].map((some) => some.map(content).filter((words) => words.length)).find((some) => some.length > 1 && some.length <= 4) ?? []
  return all.map((words, n) => words.filter((word) => !all.some((other, at) => at !== n && other.includes(word))))
}
/** How many of [ways] are not among [options], or are more than there were: "On the hill" and "By the lake" were left of three (2026-12-31). */
function amiss(options: string[], ways: string[][]): number {
  const own = options.map(content), lost = ways.filter((words) => words.length && !own.some((option) => option.some((word) => words.includes(word)))).length
  return lost || (ways.length ? Math.abs(options.length - ways.length) : 0)
}

/** How many of its answers, and its topic, are in another language than its question. Those open on a [screen] stay as they are there. */
const others = ({ spoken, options, topic }: Answer, screen: string[]): number => { const tongue = tongueOf(questionOf(spoken) || spoken); return [...(screen.length > 1 ? [] : options), topic ?? ''].filter((one) => isOtherPart(one, tongue)).length }

/** [facts], and where one says "I" for the agent and another tells the same without it, with all its numbers, that one. */
const withoutI = (facts: string[]): string[] => [...new Set(facts.map((fact) => (saysI(fact) ? facts.find((other) => !saysI(other) && alike(other, fact) >= SAME && (fact.match(/\d+/gu) ?? []).every((number) => other.includes(number))) ?? fact : fact)))]

/** The looks' words for it, the best first: what a person would say so, then what a yes answers, then what the others would
 *  say too. With none a person would say, the shortest, until it is said better. */
export function wordings({ name, answers: looks, numbers, theirs, tongue, screen = [], wrote }: Pick<Seen, 'name' | 'answers' | 'numbers' | 'theirs' | 'tongue'> & { screen?: string[]; wrote?: string }): Array<Omit<OpenInput, 'agent' | 'message'> & { by: string }> {
  const would = looks.filter((a) => a.bring)
  const near = new Map(would.map((a) => [a, would.reduce((sum, b) => sum + (a === b ? 0 : alike(choice(a), choice(b))), 0)]))
  const rank = (a: Answer) => (unspeakable(a.spoken) ? 2 : stiff(a.spoken, { options: a.options, theirs, tongue, topic: a.topic }) ? 1 : 0)
  const most = Math.max(...near.values()), ways = waysIn(wrote ?? '')
  /** What sets [a] apart from the best, in the order it counts: another choice than the others see is worse than a longer way to say it. */
  const faults = (a: Answer) => [rank(a), ...(rank(a) === 0 ? [Number(near.get(a)! < most / 2), Number(!!needsWays(a.spoken, a.options)), -near.get(a)!, amiss(a.options, ways), others(a, screen)] : [Number(!!tongue && wrongTongue(a.spoken, tongue)), Number(!a.spoken.replace(questionOf(a.spoken), '').trim()), amiss(a.options, ways), others(a, screen)]), a.spoken.length]
  const best = would.toSorted((a, b) => { const [x, y] = [faults(a), faults(b)]; return x.map((n, i) => n - (y[i] ?? 0)).find((n) => n !== 0) ?? 0 })
  const waits = waitsOnlySaid(name)
  const look = (a: Answer) => `look ${numbers?.[looks.indexOf(a)] ?? looks.indexOf(a) + 1}`
  const say = [
    ...best.map((a) => [a, a.spoken, rank(a) ? `No look said it as a person would, so it opens in the words of ${look(a)}, the shortest.` : `It is said in the words of ${look(a)}${would.length > 1 ? ', which are short and what the others are most like' : ''}.`] as const),
    ...best.map((a) => [a, shorter(a.spoken), `It is said in the words of ${look(a)}, cut to what can be said in 12 seconds.`] as const),
    ...best.map((a) => [a, a.question, `No look had words that can be said aloud, so the question of ${look(a)} is said.`] as const),
    // A decision is never lost for want of words.
    ...best.slice(0, 1).map((a) => [a, unspeakable(waits) ? waitsOnlySaid('One of your agents') : waits, 'No look had words that can be said aloud, so it is only said that it waits.'] as const),
  ]
  // On its screen only what stands there can be chosen: beside a yes and a no it has to be a question that these answer.
  const hasWays = (a: Answer): boolean => { if (screen.length < 2) return true; const { at } = onScreen(screen, a.options); return !screen.some((option) => YES_OR_NO.test(option)) && a.options.every((_, n) => at(n) >= 0) }
  const whole = say.flatMap((one) => {
    const [a, spoken, by] = one, all = hasWays(a) ? allWays(a, spoken, { theirs, tongue, wrote }) : undefined
    return all === undefined ? [one] : [[a, all, `${by} It named one of the ways its agent asks about, so all of them are said.`] as const, one]
  })
  return whole.filter(([, spoken]) => !unspeakable(spoken)).map(([a, spoken, by]) => {
    const said = answers(a.options, spoken)
    // One that was dropped as the same as another, or as one too many, moves those after it: then none is known by its place.
    const { options, at } = screen.length > 1 ? onScreen(screen, a.options) : { options: said, at: (index: number) => (said.length === a.options.length && index < said.length ? index : -1) }
    // A yes to another question than the look's own is a yes to something else.
    const isItsOwn = spoken.endsWith(shorter(a.spoken).match(/[^.!?]+\?$/)?.[0].trim() ?? '\n')
    const takes = Object.fromEntries(Object.entries(isItsOwn ? yesAndNo(a, spoken, a.options) : {}).map(([word, index]) => [word, at(index)] as const).filter(([, index]) => index >= 0))
    // A way that no look picked is no advice.
    const pick = Math.max(-1, at(a.pick))
    return {
      by, kind: a.kind, question: a.question || a.asks || spoken, options, spoken, pick, ...takes,
      // Another look that would take the same way has a reason for it as good.
      // In the language it is asked in: in the one they are thought to write a true one was no reason, and its stock sentence none for the question's.
      why: pick < 0 ? '' : reasonOf([a, ...best.filter((b) => b !== a && alike(b.options[b.pick] ?? '', a.options[a.pick] ?? '') >= SAME)].map((b) => b.pick_why), 'pick', tongueOf(spoken)),
      because: reasonOf([a, ...best.filter((b) => b !== a)].map((b) => b.why), a.need, tongueOf(spoken)),
      facts: withoutI([a, ...best.filter((b) => b !== a)].flatMap((b) => b.facts)),
      topic: a.topic, topics: best.flatMap((b) => (b !== a && b.topic) || []), tone: toneOf(a), due: [a, ...best].map((b) => b.due).find(Boolean) ?? '',
    }
  })
}

/** The questions of a text, each by its words; all of it as one when it asks nothing. */
function questions(text: string): Set<string>[] {
  const asks = (text.match(/[^.!?:;\n]+[.!?:;]*/g) ?? []).map((s) => s.trim()).filter((s) => s.endsWith('?'))
  return (asks.length ? asks : [text]).map((s) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])).filter((words) => words.size > 0)
}
/** What one says as one asks again. */
const AGAIN = words('still need answer reply word waiting wait decision again question ask reminder before go going forward proceed please know yet remains open')
/**
 * Whether [later] asks all that [before] asked, in its words, and says nothing else. "Merge the billing fix?" is not "merge the
 * login fix?" again, and the second of two questions is not both. The rest counts too: "Night build 2 is ready. Should I start
 * it?" ends as the one before it did, and was never brought (2026-12-29).
 */
export function repeats(before: string, later: string): boolean {
  const [had, has] = [questions(before), questions(later)]
  const same = (a: Set<string>, b: Set<string>) => [...b].every((w) => a.has(w)) && b.size / a.size >= 0.8
  if (!has.length || !has.every((b) => had.some((a) => same(a, b))) || !had.every((a) => has.some((b) => same(a, b)))) return false
  const [said, numbers] = [words(before), new Set(before.match(/\d+/g) ?? [])]
  return [...words(later)].every((w) => said.has(w) || AGAIN.has(w)) && (later.match(/\d+/g) ?? []).every((n) => numbers.has(n))
}

/**
 * The decision an agent asks for again although the person answered it: it did not read the answer, or was cut off. It did
 * nothing since, for one that worked on asks about something new, also in the same words: "The next batch is in. Should I go on?"
 * That it did tell its words after the answer, and the time that went by: what it ran is not kept.
 */
async function answeredBefore({ agent, message }: Seen, { reader, decisions, now }: Desk): Promise<Decision | undefined> {
  const at = (d: Decision) => (d.agent === agent.id ? d.message : d.also?.find((a) => a.agent === agent.id)?.message)
  const last = decisions.all().filter((d) => (d.how === 'said' || d.how === 'typed') && at(d) !== undefined)
    .sort((a, b) => Date.parse(b.called ?? b.t) - Date.parse(a.called ?? a.t))[0]
  if (!last || now() - Date.parse(last.called ?? last.t) > ANSWERED_MS) return undefined
  const since = await reader.read(agent.id, { after: at(last)! - 1, before: message + 1, limit: 100 })
  const [asked, asks] = [since.find((m) => m.n === at(last)), since.find((m) => m.n === message)]
  const answeredAt = Date.parse(last.called ?? last.t)
  const hasWorked = asks && (Date.parse(asks.at) - answeredAt > AT_ONCE_MS || since.some((m) => m.from === 'agent' && m.n < message && Date.parse(m.at) > answeredAt))
  return asked && asks && !hasWorked && repeats(asked.text, asks.text) ? last : undefined
}

/** The one that waits already where [message] asks that very thing once more. The looks at the two run side by side, each with words of its own for it, so
 *  the messages are compared: written twice within three seconds it had two rows (2026-12-31). */
async function twin({ agent, message }: Seen, { reader, decisions }: Desk): Promise<{ d: Decision; n: number } | undefined> {
  for (const d of decisions.all()) {
    const n = d.agent === agent.id ? d.message : d.also?.find((side) => side.agent === agent.id)?.message
    if (n !== undefined && n !== message && isOpen(d) && !isIdea(d) && !d.isAtKeyboard && await asksOnceMore(reader, agent.id, n, message)) return { d, n }
  }
  return undefined
}

const lines = new WeakMap<Decisions, Promise<unknown>>()
/** One opens at a time: between the look at what is open and the opening there is time for another, and one question stood
 *  there twice (2026-12-29). */
export function oneByOne<T>(decisions: Decisions, run: () => Promise<T>): Promise<T> {
  const mine = (lines.get(decisions) ?? Promise.resolve()).then(run)
  lines.set(decisions, mine.catch(() => {}))
  return mine
}

/** Opens it. No decision when nobody waits for it any more, or it waits for the person already. */
export const bring = (seen: Seen, desk: Desk): Promise<Brought> => oneByOne(desk.decisions, () => openIt(seen, desk))

async function openIt(seen: Seen, desk: Desk): Promise<Brought> {
  const { reader, decisions, now } = desk
  const { agent, name, message } = seen
  const code: string[] = []
  // Asked at once again, the person would think that nobody listened. In half an hour it is stuck, and they should know.
  const before = seen.again ? undefined : await answeredBefore(seen, desk)
  if (before) {
    return { code: [`Not opened: the person answered this in ${before.id}, "${flat(before.words || before.options[before.call ?? -1] || 'at the keyboard', 200)}", and ${name} asks the same again without having done anything since. If it still stands so in half an hour, it is looked at again.`] }
  }
  const shown = await shownIn(reader, agent, message), screen = shown?.options
  // What stands on its screen takes an answer of its own.
  const same = shown ? undefined : await twin(seen, desk)
  if (same) return { code: [`Not opened: ${name} asks in #${message} the same as #${same.n}, which waits as ${same.d.id}.`] }
  const despite = new Set<string>(), beside = new Set<string>()
  const read = seen.upTo?.n ?? message
  // Its message is read once more only where a look has two ways and no "or" between them, or one has more of them than another.
  const hasWays = (a: Answer): boolean => a.bring && a.options.length > 1 && !a.options.some((option) => YES_OR_NO.test(option))
  const namesOne = (a: Answer): boolean => hasWays(a) && !namesTwoWays(a.spoken) && !namesTwoWays(a.question), isUneven = new Set(seen.answers.filter(hasWays).map((a) => a.options.length)).size > 1
  const wrote = isUneven || seen.answers.some(namesOne) ? (await reader.read(agent.id, { before: message + 1, limit: 1 })).find((m) => m.n === message)?.text : undefined
  for (const [i, a] of seen.answers.entries()) {
    const why = a.bring && unspeakable(a.spoken)
    if (why) code.push(`The words of look ${seen.numbers?.[i] ?? i + 1} cannot be said aloud: ${why}`)
  }
  for (const { by, ...words } of wordings({ ...seen, screen, wrote })) {
    for (;;) {
      const checked = await checkOpen({ agent: agent.id, message, ...words, despite: [...despite], beside: [...beside], read }, { reader, decisions: decisions.all(), now: now() })
      if (checked.ok) {
        // The answer may have come while the messages were read.
        const now_ = reader.agent(agent.id)
        if ((now_?.answered ?? Infinity) > read) return { code: [...code, `Not opened yet: someone wrote to ${name} in the meantime, and that may be its answer.`] }
        code.push(by)
        if (screen && screen.length > 1) code.push('Its options are those open on the screen, word for word: no other can be chosen there.')
        const kept = checked.decision.facts
        for (const fact of words.facts) if (!kept.some((f) => f === fact || alike(f, fact) >= SAME)) code.push(`Left out, as ${kept.length >= FACTS ? `${FACTS} are kept at most` : 'no message says it'}: "${fact}"`)
        for (const id of checked.replaces) {
          decisions.close(id, 'moved_on')
          code.push(`It takes the place of ${id}, which ${name} asked before.`)
        }
        if (now_?.state === 'working') {
          checked.decision.facts = [...checked.decision.facts.slice(0, 7), WORKS_ON[tongueOf(questionOf(checked.decision.spoken) || checked.decision.spoken)]]
          code.push(`${name} works on meanwhile, and they are told so.`)
        }
        const { asks } = seen
        const { yes: _, no: __, ...bare } = checked.decision
        const { unlike } = seen, other = unlike?.words && areIts(unlike.words, bare.options) ? unlike.words : undefined
        // Of one that they only hear to be waiting that says nothing.
        const first = unlike?.first && !other && !isUntold(bare) && !unspeakable(`${unlike.first} ${bare.spoken}`) ? unlike.first : undefined
        const said = other && { spoken: other.spoken, topic: other.topic, ...(other.yes !== undefined && { yes: other.yes }), ...(other.no !== undefined && { no: other.no }) }
        const choice = { ...(asks ? { ...bare, spoken: asks.spoken, yes: asks.yes, facts: [asks.fact, ...bare.facts].slice(0, 8) }
          : other ? { ...bare, ...said, facts: [...(other.fact ? [other.fact] : []), ...bare.facts].slice(0, 8) }
          : unlike ? { ...checked.decision, ...(first && { spoken: `${first} ${bare.spoken}` }), topic: topicAgain(bare.topic, unlike.settled) } : checked.decision), isShown: shown !== undefined, ...(seen.brought && { brought: seen.brought }) }
        const opened = decisions.add(choice)
        if (unlike) code.push(other ? `It looks like ${unlike.settled.id}, which they settled: it is named by what is different.` : first ? `It looks like ${unlike.settled.id}, which they settled, and what is different is not known: code says that they settled one.` : `It looks a little like ${unlike.settled.id}, which they settled, and is said as it is.`)
        // What was said since it asked was read by the looks, and does not settle it.
        if (seen.known && seen.known.n > message) decisions.stands(opened.id, seen.known.at)
        return { decision: decisions.get(opened.id) ?? opened, code }
      }
      const [id] = checked.ids ?? []
      if (checked.because === 'own') {
        const d = decisions.get(id!)
        // The agent asks the same thing again: the person has it already. Another question of its waits beside that.
        if (d && d.message !== message && alike(d.question, words.question) < SAME_QUESTION) {
          beside.add(d.id)
          continue
        }
        // Much the same words, and yet an answer to that one would not go to what its screen asks: both wait.
        if (d && shown && d.message !== message && !beside.has(d.id) && !await onItsScreen(reader, agent, d, (d.agent === agent.id ? d : d.also?.find((side) => side.agent === agent.id) ?? d).message)) {
          beside.add(d.id)
          code.push(`${d.id} is much like it, but an answer to that would not reach the question on its screen: both wait.`)
          continue
        }
        if (!d || !beside.has(d.id)) return { decision: undefined, code: [...code, `Not opened: the person already has this question of ${name}, as ${id}.`] }
      }
      if (checked.because === 'words' || checked.because === undefined) {
        code.push(`Not in these words: "${words.spoken}" ${checked.why}`)
        break
      }
      if (!id || despite.has(id)) return { code: [...code, `Not opened: ${checked.why}`] }
      if (checked.because === 'alike') code.push(`It looks like ${id}, but it is not known to be the same choice, so both stand.`)
      despite.add(id)
    }
  }
  return { code: [...code, 'Not opened: none of the looks\' words passed the checks.'] }
}

/** So many messages are read for what came before a question. */
const BEFORE = 100
/** What stands for something that the words do not show. */
const UNSHOWN = /\[(?:image|a picture|pasted|file)\b/i
/** All that was said up to message [n] of an agent's, that one too: what "there" and "that one" in it are of, and the "ok" before it. Undefined where
 *  that goes further back than is read, or where not all of it is in the words: one that was shortened, or has a picture. */
async function saidUpTo(reader: Desk['reader'], agent: string, n: number): Promise<string | undefined> {
  const all = await reader.read(agent, { before: n + 1, limit: BEFORE })
  if (all[0]?.n !== 1) return undefined
  const said = all.filter((m) => m.from !== 'harness')
  return said.some((m) => m.cut || UNSHOWN.test(m.text)) ? undefined : JSON.stringify(said.map((m) => [m.from, m.text.trim()]))
}

/**
 * Puts it with [d], open for another agent and the same choice: the person is asked once, by both names, and both get the answer. [own]:
 * the decision it opened with, which goes in the same moment: two that name each other must not both go.
 */
export async function join(seen: Seen, d: Decision, desk: Desk, own?: string): Promise<Brought> {
  const { reader, decisions } = desk
  const alone = (why: string): Brought => ({ code: [`The check says it is the same choice as ${d.id}, but ${why}, so it stands by itself.`] })
  if (isUntold(d)) return alone('nobody could put it in words')
  const at = async (agent: string, n: number): Promise<ChiefMessage | undefined> => (await reader.read(agent, { before: n + 1, limit: 1 })).find((m) => m.n === n)
  const [message, first] = [await at(seen.agent.id, seen.message), await at(d.agent, d.message)]
  if (lastingIn(d) || seen.answers.some((a) => a.bring && lastingIn(a)) || lastingOf(first?.text ?? '')) return alone('it cannot be taken back')
  if (!message || !first || !seen.answers.some((a) => a.bring && isOne({ ...d, spoken: d.alone ?? d.spoken }, { ...a, message: message.text }, first.text))) return alone('they do not write the very same, or what it is of stands elsewhere')
  const [mine, theirs] = [await saidUpTo(reader, seen.agent.id, seen.message), await saidUpTo(reader, d.agent, d.message)]
  if (mine === undefined || mine !== theirs) return alone('what was said before they asked is not the very same')
  for (const side of [d, ...d.also ?? [], { agent: seen.agent.id, message: seen.message }]) if (await decisions.moved(d, side)) return alone('one of them has moved on since')
  const names = handles(reader.agents()), spoken = askedOfAll([d.agent, ...d.also?.map((side) => side.agent) ?? [], seen.agent.id].map((id) => names.get(id) ?? 'one agent'), d.alone ?? d.spoken)
  if (!spoken) return alone('there is no room to name them all')
  const joined = decisions.join(d.id, { agent: seen.agent.id, message: seen.message, saw: sawOf(message, seen.agent.conversation) }, spoken)
  if (!joined) return alone('the person is being asked that now, or it is closed')
  if (own) decisions.close(own, 'moved_on', { outcome: `Put together with ${d.id}: one answer for both.` })
  return { decision: joined, code: [`The check says it is the same choice as ${d.id}, and both write the very same: the person is asked once, by both names, and ${seen.name} gets that answer too.`] }
}

/** What settles it, and whether it was said to the very agent that asks: only that one has its answer. */
export interface SaidBy { agent: string; message: ChiefMessage; isOwn: boolean }
/**
 * Whether the message the check names may settle it: the person's own word, or another agent's, and one the looks were not
 * shown. What they were shown they have judged, and a second judge of the same words only loses decisions (measured on
 * 99 real moments, 2026-12-29: 7 of 43).
 */
export async function settles(word: { agent: string; message: number }, seen: Pick<Seen, 'agent' | 'name'>, shown: Set<number>, { reader }: Pick<Desk, 'reader'>): Promise<{ ok: boolean; code: string; by?: SaidBy }> {
  const agents = reader.agents()
  const found = findAgent(agents, word.agent)
  const no = (why: string) => ({ ok: false, code: `The check says ${flat(word.agent, 60)} #${word.message} settles it, but ${why}, so it stands.` })
  if (!found.ok) return no('no agent is called that')
  const own = found.agent.id === seen.agent.id
  if (own && shown.has(word.message)) return no('the looks had read that, and judged it')
  const message = (await reader.read(found.agent.id, { before: word.message + 1, limit: 1 })).find((m) => m.n === word.message)
  if (!message) return no('there is no such message')
  if (message.from !== 'person' && !(message.from === 'agent' && !own)) return no(own ? `that is ${seen.name}'s own word` : 'neither the person nor that agent wrote it')
  return { ok: true, by: { agent: found.agent.id, message, isOwn: own }, code: `${message.from === 'person' ? 'The person' : handles(agents).get(found.agent.id)} settled it already, in ${handles(agents).get(found.agent.id)} #${message.n}: "${flat(message.text, 400)}"` }
}

/** One that [d] stands for already. */
export const openFor = (d: Decision | undefined, agent: string): boolean => !!d && isOpen(d) && !isIdea(d) && (d.agent === agent || !!d.also?.some((a) => a.agent === agent))
