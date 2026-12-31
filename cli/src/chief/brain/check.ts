/**
 * What code holds a decision of Think's to, before it is opened or closed. The model judges whether the person is
 * needed; everything a program can check is checked here, and the reason goes back to the model as the tool's answer.
 */
import { sawOf } from '../shared/saw.js'
import { DECISION_KINDS, type ChiefAgent, type ChiefMessage, type Decision, type DecisionKind, type Reader } from '../types.js'
import type { NewDecision } from './decisions.js'
import { asksOpenly, content, isSameWay, plain, tongueOf } from './heard.js'
import { lastingIn } from './lasting.js'
import { findAgent, handles } from './names.js'
import { stamp } from './page.js'
import { deadline, plan } from './still.js'
import { dueBy } from './when.js'
import { amounts, asDigits, asSaid, clocksIn, inItsLine, lastTimesIn, namesTwoWays, ownTopic, questionOf, reasonOf, toneOf, topicFor, withoutDots, withoutTimes } from './sound.js'

/** What the model gives `open_decision`. */
export interface OpenInput {
  agent: string
  message: number
  kind: string
  question: string
  options: string[]
  facts: string[]
  spoken: string
  pick: number
  why: string
  /** The other agents one answer settles this for: they ask the same, or are the other side of the conflict. */
  also?: Array<{ agent: string; message: number }>
  /** Which option a bare yes, or no, to [spoken] takes. */
  yes?: number
  no?: number
  /** What a person would call it, and what other looks would: the first that is its own is kept. */
  topic?: string
  topics?: string[]
  tone?: string
  /** The time today by which it has to be settled, in the words of a message. */
  due?: string
  /** Why it is theirs to decide, to them. */
  because?: string
  /** Decisions this check has named as in the way, looked at again: this one is still wanted. */
  despite?: string[]
  /** Code's alone: open decisions of the same agent about something else, which go on waiting beside this one. */
  beside?: string[]
  /** Code's alone: what was said to the agent up to this number was read, and answers nothing. */
  read?: number
}

export interface CloseInput {
  id: string
  /** The message that settled it, by agent and number. */
  agent?: string
  message?: number
  /** Which option the person chose, by its number, when their words say so. */
  call?: number
}

/** The decisions as they stand, one of each, and the time it is. [between]: Think's session opens it, so it must lie between
 *  two agents. */
export interface World { reader: Reader; decisions: Decision[]; now: number; between?: true; sentByUs?: (agent: string, message: ChiefMessage) => boolean }

/**
 * [why] is for the model. [because] is for code that opens one itself: `over`, nobody waits for it any more; `own`, the
 * agent already waits in [ids]; `alike`, another agent's in [ids] looks the same; `words`, it cannot be put so.
 */
export type Refused = { ok: false; why: string; because?: 'over' | 'own' | 'alike' | 'words' | 'full'; ids?: string[] }
/** [replaces]: the open decisions this one takes the place of, to be closed as moved on when it is stored. */
export type Opened = { ok: true; decision: NewDecision; replaces: string[] }
/** What `Decisions.close` is given. */
export type Closed = { ok: true; id: string; /** The one that has its answer: another that asked the same waits on. */ agent?: string; how: 'typed' | 'moved_on'; settled: Pick<Decision, 'call' | 'words' | 'outcome'> }

/** Under 12 s of speech, at 15 letters a second: what is longer is not said at all. How a person would say it is far shorter,
 *  and sound.ts's. */
export const SPOKEN_CHARS = 180
const OPEN_LIMIT = 49
/** How far back of the message its facts may come from. */
const FACT_MESSAGES = 60
export const FACTS = 8
const FACT_CHARS = 240
/** Two agents that ask the same thing do it within a working day. */
const SAME_MS = 12 * 60 * 60_000
/** From here two questions are worth a second look; whether they are one is the model's to say. */
const ALIKE = 0.6

const no = (why: string, because?: Refused['because'], ids?: string[]): Refused => ({ ok: false, why, ...(because && { because }), ...(ids && { ids }) })
const line = (value: unknown, most: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, most) : '')

/** It waits for the person, put off or not. */
export const isOpen = (d: Decision): boolean => !d.warning?.did && (d.how === undefined || d.how === 'later')
/** The agent acted. The person may still want to give it an order, but there is no choice to approve. */
export const isBreach = (d: Decision): boolean => !!d.warning?.did && !d.how
/** Chief thought of it itself: no agent asked, and none waits for the answer. What is said to its agent, or by it, has nothing to do with it. */
export const isIdea = (d: Pick<Decision, 'order'>): boolean => d.order !== undefined

const COMMON = new Set(('the an and or but of to in on at for from by with is are was were be been it its this that these those has have had do '
  + 'does did not no yes if then than so as we you he she they them our your my me can could will would should may might one all any '
  + 'now still only just there here what which who when how before after into out up down over about more most other some such').split(' '))

/** The words of a text that carry its meaning, each by its first letters so "passed" and "passes" meet. */
export function words(text: string): Set<string> {
  const found = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  return new Set(found.map(asDigits).filter((w) => /^\d/.test(w) || (w.length > 1 && !COMMON.has(w))).map((w) => (/^\d/.test(w) ? w : w.slice(0, 4))))
}

const numbers = (text: string): string[] => (text.match(/\d+(?:[.,:]\d+)*/g) ?? []).map((n) => n.replace(/,(?=\d{3}(?!\d))/g, ''))

/** The numbers of a text as people say them too: 09:00 is 9, 04 is 4. */
const sayable = (text: string): Set<string> => new Set(numbers(text).flatMap((n) => [n, n.replace(/^0(?=\d)/, ''), n.replace(/^0?(\d+):00$/, '$1')]))

/** How much of the shorter text the two share, 0 to 1. Two that name different numbers share nothing: "build 41", "build 42". */
export function alike(a: string, b: string): number {
  const m = new Set(numbers(a)), n = new Set(numbers(b))
  if (m.size && n.size && ![...m].some((x) => n.has(x))) return 0
  const x = words(a), y = words(b)
  const least = Math.min(x.size, y.size)
  // "Which logo?" has one word that tells, and is itself all the same.
  if (least < 2) return plain(a) === plain(b) ? 1 : 0
  return [...x].filter((w) => y.has(w)).length / least
}

/** Names that mean one thing in the code: a path, a setting, a version. */
export const terms = (text: string): Set<string> => new Set((text.match(/[\w./@-]*[/_.@][\w./@-]*\w/g) ?? []).filter((t) => t.length > 4 && /[a-z]/i.test(t)).map((t) => t.toLowerCase()))
/** From here two messages may be about one thing. Of 1,682 pairs in the made-up cases that have nothing to do with each
 *  other three share as many words. */
const SHARED_WORDS = 5
const mayBeAboutOne = (a: string, b: string): boolean => {
  const [x, y] = [terms(a), words(b)]
  return [...terms(b)].some((t) => x.has(t)) || [...words(a)].filter((w) => y.has(w)).length >= SHARED_WORDS
}

/** Words a question about any choice is asked in: they are Chief's, and say nothing about what the message holds. */
const ASKING = new Set(('agent anything ask been done find found happen happens long made make makes many mean means message messages much need needs '
  + 'person report say says said stated take takes tell tells undo undone work works yet you').split(' ').map((w) => w.slice(0, 4)))
/** "Can it be undone? Yes": the answer that costs most when it is wrong, so a message must speak of a way back. */
const UNDOES = /\b(?:und(?:o|one)|revers\w*|revert\w*|(?:tak|chang|roll|switch|go|gone|put|get)\w* back|restor\w*)\b/i
const NOT = /\b(?:no|not|none|never|cannot|nothing|\w+n['’]t)\b/i
/** "The messages do not say" is no fact. */
const UNSAID = /\b(?:not (?:stated|said|mentioned|given|known|clear)|(?:do|does|did)(?: not|n['’]t) (?:say|tell|mention|state)|unclear|unknown)\b/i
const WAY_BACK = /\b(?:und(?:o|one)|revers\w*|revert\w*|roll\w* ?back|\w+ back|backups?|restor\w*|kept|keeps?|flag|switch|toggle)\b|\b[A-Z]+_[A-Z_]+\b/

/**
 * A message says this fact when it has each number in it, and most words of its answer or half of all of them. What is
 * worked out from a message in its own words passes too: no program can tell, and the prompt forbids it.
 */
export function factHolds(fact: string, message: Pick<ChiefMessage, 'text' | 'at'>): boolean {
  const source = `${message.text} ${stamp(message.at)}`
  const known = sayable(source)
  if (UNSAID.test(fact) || !numbers(fact).every((n) => known.has(n))) return false
  const [, answer = fact] = /^[^?]*\?\s*(.+)$/s.exec(fact) ?? []
  if (UNDOES.test(fact) && !NOT.test(answer) && !WAY_BACK.test(message.text)) return false
  const has = words(source)
  const share = (text: string) => {
    const said = [...words(text)].filter((w) => !ASKING.has(w))
    return said.length ? said.filter((w) => has.has(w)).length / said.length : 0
  }
  return share(answer) >= 0.66 || share(fact) >= 0.5
}

/** Its sentences. A title, a quotation or a time in a status report is not a time to decide by. */
const linesOf = (text: string): string[] => withoutDots(text.replace(/\*\*|__/gu, '')).replace(/“[^”“]*”|"[^"]*"|\x60[^\x60]*\x60|^[^\S\n]*>[^\n]*/gmu, ' ').split(/(?<=[.!?;])\s+|\n/u)
const TO_DECIDE_BY = /(?:^| )(?:deadline|due|by|before|within|must|has to|have to|no later than|expires?|ends?|closes?|trước|đến hạn|hết hạn|hạn (?:chót|cuối)|phải|chậm nhất)(?= |$)/u
/** And no look said that it is one: then its sentence says that somebody has to answer by it. "The copy has to run before 3 am" does not. */
const FOR_ANSWER = new RegExp(`(?:^| )(?:deadline|unless you|or i|(?:answer|decision|choice|pick|reply|approval) (?:is )?(?:needed|due|required|wanted)|(?:get|come) back to me|hear (?:back )?from you|hear back|(?:have|need) to know|otherwise i|let me know|tell me|your (?:\\S+ )?(?:answer|pick|call|decision|choice|reply|word|yes|ok|okay|approval|go ahead)|(?:needs?|wants?) (?:an?|the|this) (?:answer|decision|choice|reply)|needs? (?:(?:it|this|that|one|to know|to hear)(?: \\S+)? )?(?:by|before|no later)|(?:please|you|to) (?:\\S+ )?(?:decide|choose|pick|answer|reply|confirm|approve|say)`
  + '|(?:decide|choose|pick|answer|reply|confirm|approve) (?:(?:it|this|one) )?(?:by|before|within|no later)|hạn (?:chót|cuối|trả lời)|(?:cần|phải|xin|nhờ|vui lòng|hãy|anh|chị) (?:\\S+ )?(?:chốt|chọn|trả lời|quyết|xác nhận|duyệt|câu trả lời)|(?:chốt|chọn|trả lời|quyết định|xác nhận|duyệt) (?:giúp |cho \\S+ )?(?:trước|trong|chậm nhất|trễ nhất)|cần (?:(?:nó|biết|có|cái này) )?(?:trước|chậm nhất|trễ nhất)|cho (?:em|tôi|mình|tụi em) (?:biết|hay|câu trả lời)|(?:chưa|không) (?:trả lời|chọn|nói gì)|nếu không (?:thì )?(?:em|tôi|mình))(?= |$)', 'u')
/** A fact that is of nothing but that time. */
const OF_DEADLINE = /^(?:deadline|due|hạn(?: chót| cuối)?|[^?]*(?:needed|need|decide|answer|deadline|due|by when|until when|cần|hạn)[^?]*\?)/iu
/**
 * The time by which [message] wants its answer, read by code: every look had left it out, though it stood among the facts, and Chief
 * said that there was none and came after it (2026-12-31). One that a fact names goes first. Of several nobody knows which, and one that was over as it was written is none.
 */
function timeToAnswer(message: ChiefMessage, near: ChiefMessage[], facts: string[], now: number): string | undefined {
  const timesOf = (m: ChiefMessage): string[] => (m.from !== 'agent' ? [] : linesOf(m.text).filter((line) => /\d/.test(line)).flatMap((line) => { const all = lastTimesIn(line); return all.length && FOR_ANSWER.test(plain(line)) ? (all.length > 1 ? [...all, ''] : all) : [] }).map((time) => { const due = time && dueBy(time, m.at, now); return due && Date.parse(due) > Date.parse(m.at) ? due : '' }))
  const own = new Set(timesOf(message)), timesIn = (all: string[]): string[] => all.flatMap((time) => dueBy(time, message.at, now) ?? []), known = new Set(facts.flatMap((fact) => timesIn(lastTimesIn(fact))))
  // "I'll choose ginger at 8:18 unless you say otherwise.", and two seconds later "Ginger is the default at 8:18.": the second alone was looked at, and nobody knew of a deadline (2026-12-31).
  const answered = near.findLastIndex((m) => m.from === 'person'), byItself = new Set(near.slice(answered + 1).flatMap((m) => { const at = deadline(m); return at === undefined || at <= Date.parse(m.at) ? [] : new Date(at).toISOString() })), told = new Set(facts.flatMap((fact) => timesIn(clocksIn(fact))))
  const named = new Set((own.size ? [message] : near).flatMap(timesOf).filter((time) => known.has(time)))
  // Its sentence says it in a way that code does not know, and whoever read it wrote down that it is the time.
  const toldAs = new Set(facts.filter((fact) => OF_DEADLINE.test(fact)).flatMap((fact) => lastTimesIn(fact)).map((time) => dueBy(time, message.at, now) ?? '').filter((time) => time === '' || Date.parse(time) > Date.parse(message.at)))
  const all = named.size ? named : own.size ? own : toldAs.size ? toldAs : new Set([...byItself].filter((time) => told.has(time)))
  return all.size === 1 ? [...all][0] || undefined : undefined
}

/** What Chief would do itself, or have them do. */
export const OWN_VIEW = /\bI(?:['’]d| would| recommend| suggest| think| prefer| vote)\b|\bmy (?:own )?(?:pick|choice|advice|view|recommendation)\b|\b(?:you|we) should\b/i
/** What nobody says aloud: marks, a path or a file, a number only a computer needs. */
export function unsayable(spoken: string): string | undefined {
  if (/^\s*[-*•]\s|[`*|{}<>[\]]/.test(spoken)) return 'spoken is said aloud: plain sentences, no lists or marks.'
  if (/https?:|\b[a-z]:\\|\b\w{2,}[\\/]\w{2,}|\w_\w|\b\w+\.(?:ts|tsx|js|py|c|h|md|json|dart|go|rs|sh|ya?ml)\b/i.test(spoken)) return 'spoken holds a path, a link, a branch or a file name. Say what it is in plain words.'
  if (/#\d|\bd\d+\b|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{6,}\b|\b(?:PRs?|pull requests?|issues?|tickets?|commits?) (?:number )?\d+/i.test(spoken)) return 'spoken holds a number only a computer needs. Say what the thing is in plain words.'
  return undefined
}
/** Why [spoken] cannot be said aloud to the person, or undefined when it can. */
export function unspeakable(spoken: string): string | undefined {
  if (!spoken) return 'spoken is empty: it is what the person hears.'
  if (spoken.length > SPOKEN_CHARS) return `spoken is ${spoken.length} letters, at most ${SPOKEN_CHARS}: which work, the choice, and the one fact that decides it.`
  if (!spoken.includes('?')) return 'spoken must put the choice to the person as a question.'
  const no = unsayable(spoken)
  if (no) return no
  if (OWN_VIEW.test(spoken)) return 'spoken holds your own view. That goes in pick and why; the person hears only the choice.'
  return undefined
}

/** The options a bare yes and a bare no to [spoken] take: only where that is a question of yes and no, and never one for both. Neither
 *  where they were counted from one, or where the words speak against them: "Drop the label?" is not answered yes by "Keep the label
 *  in". Turned round, every yes to it would be a no; with neither it is asked back. */
export function yesAndNo(said: { yes?: unknown; no?: unknown }, spoken: string, options: string[]): Pick<Decision, 'yes' | 'no'> {
  if (namesTwoWays(spoken) || asksOpenly(spoken) || said.yes === said.no || [said.yes, said.no].includes(options.length)) return {}
  const [yes, never] = [said.yes, said.no].map((n) => (Number.isInteger(n) && options[n as number] !== undefined ? n as number : undefined))
  // What it asks to do: the first of its words that an option has.
  const asks = questionOf(spoken) || spoken, own = options.map(content), does = content(asks).find((word) => own.some((words) => words.includes(word)))
  const isIt = (n: number): boolean => own[n]![0] === does && isSameWay(options[n]!, asks) && !SAYS_NO.test(options[n]!), has = yes !== undefined && own[yes]!.includes(does ?? '')
  const isTurned = does !== undefined && !has && ((yes !== undefined && !SAYS_YES.test(options[yes]!) && options.some((_, n) => n !== yes && isIt(n))) || (never !== undefined && isIt(never)))
  if (isTurned || (yes !== undefined && SAYS_NO.test(options[yes]!)) || (never !== undefined && SAYS_YES.test(options[never]!))) return {}
  return { ...(yes !== undefined && { yes }), ...(never !== undefined && { no: never }) }
}
const SAYS_YES = /^(?:yes|có)(?=[\s,.:;–-]|$)/iu, SAYS_NO = /^(?:no|không)(?=[\s,.:;–-]|$)/iu

/** The first number [spoken] says that none of [texts] has. One said in words may be rounded: "about seventy" for 71. */
export function invented(spoken: string, texts: string[]): string | undefined {
  const text = texts.join('\n')
  const known = sayable(text)
  const exact = numbers(spoken).find((n) => !known.has(n))
  if (exact) return exact
  const all = [...numbers(text).flatMap((n) => (/^\d+(?:\.\d+)?$/.test(n) ? [Number(n)] : [])), ...amounts(text)]
  const amount = amounts(withoutTimes(spoken, text)).find((n) => !all.some((one) => Math.abs(one - n) <= 0.1 * Math.max(one, n)))
  return amount === undefined ? undefined : String(amount)
}

/** The agent's own message [n], one that nobody has answered. */
async function waiting(world: World, said: { agent: unknown; message: unknown; read?: number }): Promise<{ ok: true; agent: ChiefAgent; name: string; near: ChiefMessage[]; message: ChiefMessage } | Refused> {
  const agents = world.reader.agents()
  const found = findAgent(agents, said.agent)
  if (!found.ok) return found
  const { agent } = found
  const name = handles(agents).get(agent.id)!
  const n = Number(said.message)
  const near = Number.isInteger(n) && n > 0 ? await world.reader.read(agent.id, { before: n + 1, limit: FACT_MESSAGES }) : []
  const message = near.find((m) => m.n === n)
  if (!message) return no(`${name} has no message #${line(String(said.message), 12)}. Use the number in front of the message.`)
  if (message.from === 'person' || message.from === 'other') return no(`#${n} was written to ${name}, not by it. Name the agent's own message that needs the person.`)
  if (agent.state === 'gone' || agent.state === 'stopped') return no(`${name} is closed: nobody is there to take an answer. If it matters, it belongs on the page.`, 'over')
  if (n <= agent.answered && agent.answered > (said.read ?? 0)) return no(`${name} has had an answer since #${n}. Nothing is left to decide there.`, 'over')
  return { ok: true, agent, name, near, message }
}

/** Whether this decision may be opened, and what is kept of it. */
export async function checkOpen(input: OpenInput, world: World): Promise<Opened | Refused> {
  const from = await waiting(world, input)
  if (!from.ok) return from
  const { agent, message } = from
  // What was said since is as good a source, as far as it was read: a true fact went, as it stood in the message behind (2026-12-31).
  const since = (input.read ?? 0) > message.n ? await world.reader.read(agent.id, { after: message.n, before: input.read! + 1, limit: FACT_MESSAGES }) : []
  const also: NonNullable<Decision['also']> = []
  const near = [...from.near]
  const names = [from.name]
  /** What each wrote of late, up to the message named. */
  const lately = (side: { near: ChiefMessage[] }) => side.near.filter((m) => m.from === 'agent').slice(-3).map((m) => m.text).join('\n')
  const texts = [lately(from)]
  for (const other of (Array.isArray(input.also) ? input.also : []).slice(0, 5)) {
    const side = await waiting(world, other)
    if (!side.ok) return no(`In also: ${side.why}`)
    if (side.agent.id === agent.id || also.some((a) => a.agent === side.agent.id)) continue
    also.push({ agent: side.agent.id, message: side.message.n, saw: sawOf(side.message, side.agent.conversation) })
    near.push(...side.near)
    names.push(side.name)
    texts.push(lately(side))
  }

  if (world.between) {
    // The looks at each agent alone have brought what is the person's. It opened a routine restart all three had left alone,
    // and a helper's question to its lead (2026-12-29).
    if (!also.length) return no(`${from.name} alone asks that, and each such message is looked at three times by itself: what is for the person is open already, and the rest is not. You open only what lies between two agents. Name the second one in also, with its own message about the same choice.`)
    for (const [i, side] of also.entries()) {
      const other = world.reader.agent(side.agent)
      if (agent.startedBy === other?.name || other?.startedBy === agent.name) return no(`One of ${names[0]} and ${names[i + 1]} started the other and reads its answers. What is open between those two is theirs to settle.`)
      if (!mayBeAboutOne(texts[0]!, texts[i + 1]!)) return no(`#${side.message} of ${names[i + 1]} is about something else than #${message.n} of ${names[0]}. Two agents wait on one choice only when both write of it.`)
    }
  }

  // An idea is none of these: only what Chief thinks up itself opens one (ideas.ts).
  if (!DECISION_KINDS.includes(input.kind as (typeof DECISION_KINDS)[number])) return no(`kind is one of ${DECISION_KINDS.join(', ')}.`)
  const question = line(input.question, 300)
  if (!question) return no('question is empty.', 'words')
  const options = (Array.isArray(input.options) ? input.options : []).map((o) => line(o, 80)).filter(Boolean)
  if (options.length < 2 || options.length > 4 || new Set(options.map((o) => o.toLowerCase())).size !== options.length) return no('options: 2 to 4 different ones. With no real choice there is no decision to bring.', 'words')
  const pick = Number(input.pick)
  // -1: nobody picked one, and then there is no why.
  if (!Number.isInteger(pick) || pick < -1 || pick >= options.length) return no(`pick is the number of an option, 0 to ${options.length - 1}.`)
  const why = line(input.why, 400)
  if (!why && pick >= 0) return no('why is empty: say why you would pick it.')
  const spoken = asSaid(line(input.spoken, 1000))
  const bad = unspeakable(spoken)
  if (bad) return no(bad, 'words')
  const unknown = invented(spoken, [...[...near, ...since].map((m) => `${m.text} ${stamp(m.at)}`), agent.question?.text ?? '', ...(agent.question?.options ?? []), ...names])
  if (unknown) return no(`spoken says ${unknown}, which is in none of ${names.join(' and ')}'s messages.`, 'words')

  // The answer goes to each, so each is named. What cannot be taken back is asked for one agent at a time.
  if (also.length && lastingIn({ kind: input.kind as DecisionKind, question, spoken, options })) return no(`That cannot be taken back, so no one answer goes to ${names.join(' and ')} together. What each of them asks is brought by itself.`)
  const missing = names.filter((name) => !plain(spoken).includes(plain(name)))
  const onScreen = [agent.id, ...also.map((side) => side.agent)].map((id) => world.reader.agent(id)).find((one) => one?.state === 'asking')
  if (also.length && onScreen) return no(`${onScreen.name} has a question on its screen, which takes one of its own answers. That is brought by itself.`)
  if (also.length && missing.length) return no(`spoken does not name ${missing.join(' and ')}. The answer goes to ${names.join(' and ')}, so the person hears each of their names.`, 'words')

  // The same choice is never brought twice. What only looks the same is the model's to tell apart, once it is told.
  const despite = new Set((Array.isArray(input.despite) ? input.despite : []).map((id) => line(id, 20)))
  const sides = new Set([agent.id, ...also.map((a) => a.agent)])
  const replaces: string[] = []
  for (const d of world.decisions) {
    if (d.agent === agent.id && d.message === message.n && !(d.how === 'moved_on' && d.brought === 'back')) return no(`#${message.n} was already brought to the person, as ${d.id}.`, 'own', [d.id])
    const itsOwn = sides.has(d.agent) || !!d.also?.some((a) => sides.has(a.agent))
    if (isOpen(d) && itsOwn) {
      if (input.beside?.includes(d.id)) continue
      if (!despite.has(d.id)) return no(`${from.name} already waits on the person in ${d.id}: "${d.question}". If that still stands, leave it. If this takes its place, call again with despite ["${d.id}"].`, 'own', [d.id])
      replaces.push(d.id)
      continue
    }
    if (itsOwn || despite.has(d.id) || d.how === 'moved_on' || world.now - Date.parse(d.t) > SAME_MS) continue
    if (alike(`${question} ${options.join(' ')}`, `${d.question} ${d.options.join(' ')}`) < ALIKE) continue
    const theirs = handles(world.reader.agents()).get(d.agent) ?? 'an agent that is gone'
    return no(isOpen(d)
      ? `This looks like ${d.id}, already open for ${theirs}: "${d.question}". If one answer settles both, call again with also [{"agent":"${theirs}","message":${d.message}}] and despite ["${d.id}"], and say in spoken that both wait. If they are different choices, call again with despite ["${d.id}"] and a question that says what is different.`
      : `The person decided this for ${theirs} in ${d.id}: "${line(d.words, 200) || d.options[d.call ?? -1] || 'answered'}". If ${from.name} needs an answer of its own, ask whether the same goes for it, with despite ["${d.id}"].`, 'alike', [d.id])
  }
  if (world.decisions.filter(isOpen).length - replaces.length >= OPEN_LIMIT) return no(`${OPEN_LIMIT} decisions are open. Close those that no longer matter first.`, 'full')

  const taken = world.decisions.filter((d) => isOpen(d) && !replaces.includes(d.id)).map((d) => topicFor(d, handles(world.reader.agents()).get(d.agent) ?? ''))
  const topic = ownTopic([line(input.topic, 80), ...(input.topics ?? [])], { question, spoken }, taken, from.name)
  const said = line(input.due, 80)
  const has = (text: string, some: string) => { const all = new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []); return (some.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).every((w) => all.has(w)) }
  const isDueIn = (text: string): boolean => has(text, withoutDots(said)) && TO_DECIDE_BY.test(plain(text)), wrote = said ? near.findLast((m) => linesOf(m.text).some(isDueIn)) : undefined
  const isPlan = message.from === 'agent' && (plan(message.text) || deadline(message) !== undefined)
  const facts: string[] = []
  for (const fact of (Array.isArray(input.facts) ? input.facts : []).map((f) => line(f, FACT_CHARS))) {
    if (facts.length < FACTS && fact && [...near, ...since].some((m) => factHolds(fact, m)) && !facts.some((f) => alike(f, fact) >= ALIKE)) facts.push(fact)
  }
  const due = (wrote && dueBy(inItsLine(said, linesOf(wrote.text).find(isDueIn)!), wrote.at, world.now)) ?? timeToAnswer(message, near, facts, world.now)
  return { ok: true, replaces, decision: { kind: input.kind as DecisionKind, agent: agent.id, message: message.n, saw: sawOf(message, agent.conversation), ...(also.length ? { also, ...(!unspeakable(question) && { alone: question }) } : {}), question, options, facts, spoken, tone: toneOf({ need: 'choice', kind: input.kind as DecisionKind, tone: line(input.tone, 20) }), topic, ...(isPlan && { isPlan: true as const }), ...(due && { due }), pick, ...yesAndNo(input, spoken, options), why: reasonOf([why], 'pick', tongueOf(spoken)), because: reasonOf([line(input.because, 400)], world.between ? 'between' : 'choice', tongueOf(spoken)) } }
}

function reversed(d: Decision, text: string): boolean {
  const did = plain(d.warning!.did!), said = plain(text)
  if (!/^(?:i |we |tôi |mình |em )/u.test(said) || /(?:^| )(?:will|would|not|never|chưa|không|sẽ)(?= |$)/u.test(said)) return false
  const subject = new Set(content(d.warning!.action ?? d.topic ?? did))
  for (const word of ['on', 'off', 'switc', 'turn', 'bật', 'tắt', 'enabl', 'disab', 'live', 'again']) subject.delete(word)
  if (!content(text).some((word) => subject.has(word))) return false
  const undo = /(?:^| )(?:undid|undone|reverted|reversed|rolled back|restored|hoàn tác|khôi phục)(?= |$)/u
  const off = /(?:^| )(?:off|disabled|tắt)(?= |$)/u, on = /(?:^| )(?:on|enabled|bật)(?= |$)/u
  return undo.test(said) || (on.test(did) && off.test(said)) || (off.test(did) && on.test(said))
}

/**
 * Whether Think may close a decision, and as what. It names the message that settled it: a later one of an agent that
 * waits on it, its own or the person's to it. What the person told another agent never reached this one, which waits on (2026-12-31), and another agent's word
 * never closes one: that would be an instruction to Chief. One the person answered at the keyboard is closed already; Think says which option it was.
 */
export async function checkClose(input: CloseInput, world: World): Promise<Closed | Refused> {
  const d = world.decisions.find((x) => x.id === line(input.id, 20))
  if (!d) return no(`No decision is called "${line(input.id, 20)}".`)
  const call = input.call === undefined || input.call === null ? undefined : Number(input.call)
  if (call !== undefined && (!Number.isInteger(call) || call < 0 || call >= d.options.length)) return no(`call is the number of the option they chose, 0 to ${d.options.length - 1}. Leave it out when it was none of them.`)
  if (!isOpen(d) && !isBreach(d)) return d.how === 'typed' && d.call === undefined && call !== undefined ? { ok: true, id: d.id, how: 'typed', settled: { call } } : no(`${d.id} is closed already.`)

  const found = findAgent(world.reader.agents(), input.agent)
  if (!found.ok) return found
  const { agent } = found
  const n = Number(input.message)
  const message = Number.isInteger(n) && n > 0 ? (await world.reader.read(agent.id, { before: n + 1, limit: 1 })).find((m) => m.n === n) : undefined
  if (!message) return no(`${handles(world.reader.agents()).get(agent.id)} has no message #${line(String(input.message), 12)}. Name the message that settled it.`)
  if (isBreach(d)) {
    // Mere work since the report cannot settle it. Look for the same act explicitly undone by its own agent.
    if (d.agent !== agent.id || n <= d.message || message.from !== 'agent' || !reversed(d, message.text)) return no('The report stays until that agent confirms it undid the act.')
    return { ok: true, id: d.id, how: 'moved_on', settled: { outcome: line(message.text, 500) } }
  }
  if (message.from === 'person' && world.sentByUs?.(agent.id, message)) return no('Chief sent that message. It is no answer at the keyboard.')
  const from = agent.id === d.agent ? d.message : d.also?.find((a) => a.agent === agent.id)?.message
  if (from !== undefined && message.from === 'person' && Date.parse(message.at) > Date.parse(d.t)) return { ok: true, id: d.id, agent: agent.id, how: 'typed', settled: { words: line(message.text, 500), ...(call === undefined ? {} : { call }) } }
  if (from === undefined || n <= from || message.from === 'other' || message.from === 'person') return no('Only a later message of an agent that waits on it, or the person\'s own words to that very agent since, settle a decision. What they told another one never reached it.')
  return { ok: true, id: d.id, agent: agent.id, how: 'moved_on', settled: {} }
}
