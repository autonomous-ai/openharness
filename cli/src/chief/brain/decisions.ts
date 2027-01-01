/**
 * What waits for the person, and every call they made: `decisions.jsonl`, a line each time one changes, from every
 * computer of the person's (shared/book.ts). Closing one that was answered at the keyboard, or that its agent left behind,
 * is done here from what Listen reads, with no model, by the one Chief that thinks.
 */
import { errorKind } from '../../lib/log.js'
import { redact } from '../listen/redact.js'
import type { Book, Line } from '../shared/book.js'
import { askedDigest, findSeen } from '../shared/saw.js'
import type { ChiefAgent, ChiefMessage, Decision, Log, Reader, Saw } from '../types.js'
import { isBreach, isIdea, isOpen } from './check.js'
import { namesThing, plain, understood } from './heard.js'
import { inOrder } from './list.js'
import { againAt } from './time.js'
import { atItsComputer, handles } from './names.js'
import { askedOfAll, askedToo, saysOf } from './too.js'
import { asks, asksOnceMore, asksSame, namesAnother, writtenSince } from './still.js'

/** What opens one: the rest is the store's. */
export type NewDecision = Omit<Decision, 'id' | 't' | 'by' | 'machine' | 'screen' | 'still' | 'until' | 'call' | 'afterView' | 'words' | 'settles' | 'reason' | 'how' | 'called' | 'sent' | 'outcome'> & {
  /** Its message is the question that stands on its agent's screen now. */
  isShown?: boolean
}

export interface Decisions {
  /** Those that wait for the person, as Chief brings them: the first is the big light. */
  open(): Decision[]
  /** The screen also shows a reported act until the person deals with it. */
  rows(): Decision[]
  /** Every one that Chief opened for an agent that asked, oldest first. Its own ideas are none of these: to whoever looks at an agent, weighs what it
   *  wrote, picks or counts, there is no idea. */
  all(): Decision[]
  /** Chief's own ideas, oldest first: those that wait, and what became of the others. */
  ideas(): Decision[]
  /** What they decided before Chief was there (past.ts): for the pick, and in nothing else of all that lists decisions. */
  past(): Decision[]
  /** Adds one of those. It is told to nobody. */
  bringIn(decision: Decision): void
  /** One of those was no decision of theirs after all. A line of the file is never taken out, and every computer has it: a
   *  newer one says that it is none, with no call on it, for whoever reads the file. */
  takeBack(id: string): void
  get(id: string): Decision | undefined
  add(decision: NewDecision): Decision
  /** The person has answered it, and it is on its way: until `called` it stays as it is, whatever Listen sees. Then call what this returns. */
  answering(id: string, isOff?: () => boolean): () => void
  /** Its answer is on its way to the agent. */
  isAnswering(id: string): boolean
  /** Words Chief is about to send [agent] for the person: when Listen reads them there, the person did not type them. */
  sending(agent: string, text: string): void
  /** The particular message Listen read back, not a later repetition at the keyboard. */
  sentByUs(agent: string, message: ChiefMessage): boolean
  /** The person heard Chief's pick while this decision still waited for their call. */
  heardView(id: string): void
  /** The person's call, `how` said once an agent took it. With none that did it still waits, with the call and what went wrong on
   *  it. Those of its agents that did not take it, or were not sent it, go on waiting as one of their own. */
  called(id: string, call: Pick<Decision, 'call' | 'words' | 'reason' | 'sent'>): Decision | undefined
  /** Chief is about to answer it for them. It is written down before the words go: whatever ends in the middle, no Chief sends them a second time. Undefined
   *  where it is over by now. */
  tries(id: string): Decision | undefined
  /** Chief answered it for them, by the mode they chose (decide/auto.ts), and [sent] took it. It is no call of theirs: nothing learns from it, and no score counts it. */
  took(id: string, call: number, sent: NonNullable<Decision['sent']>): Decision | undefined
  /** The answer that [agent] was to get when its turn ended never reached it: it waits again, as one of its own, with what they said. */
  lost(id: string, agent: string): Decision | undefined
  /** Whether [side] is no longer where it was when it asked [d]: it is gone, or somebody wrote to it since, or it wrote anything but the very same. */
  moved(d: Decision, side: Side): Promise<boolean>
  /** Whether one of those that asked [id] together has moved on: what they heard of both is no longer so. Each
   *  that still waits is asked anew then, by itself. */
  parted(id: string): Promise<boolean>
  /** It no longer waits. [why], for whoever watches. `call`: which option it was, when that is known; also for one closed as typed before it was. */
  close(id: string, how: 'typed' | 'later' | 'moved_on', settled?: Pick<Decision, 'call' | 'words' | 'outcome' | 'until' | 'isSet'>, why?: string): Decision | undefined
  /** [agent] has its answer, or needs none any more. The others that asked the same still wait for theirs. */
  settled(id: string, agent: string, how: 'typed' | 'moved_on', settled?: Pick<Decision, 'call' | 'words' | 'outcome'>, why?: string): Decision | undefined
  /** Whether its line does not say which question of its agent's it is, as one from before that was written, or of an older Chief. From then on it does,
   *  and what is not known is held against the agent's conversation as the answer comes there (cable/chiefAnswer.ts). */
  marked(id: string): boolean
  /** What was said to its agent, or by it, until [until] was read, and it still waits. */
  stands(id: string, until: string): Decision | undefined
  /** One more agent waits on the same answer: the same decision, with new words that say so, and nothing is announced again.
   *  Undefined when it is not open, they are answering it now, or it has that agent already. */
  join(id: string, side: Side, spoken: string): Decision | undefined
  /** Chief's pick for one is made, and may be what it was: what is weighed is told of again. */
  weighed(): void
  /** It is said better, or picked better, a few seconds after it opened: never once it has an answer, and the words never while
   *  they have them in their ears. */
  better(id: string, more: Partial<Pick<Decision, 'spoken' | 'yes' | 'no' | 'proposed' | 'pick' | 'why' | 'by' | 'sure' | 'final' | 'other' | 'recalled' | 'beside' | 'topic' | 'about' | 'comes' | 'brought'>>): Decision | undefined
  /** It was just put to the person: until they had time to answer, its words and its agents stay as they heard them. With none: that talk is over. */
  put(id?: string): void
  /** They hear it or answer it now: it is not to be changed or taken back under them. [isSaid]: it is about to be said to them once more, so that
   *  only their answer that is on its way counts: what they typed since they heard it was asked again. */
  busy(id: string, isSaid?: boolean): boolean
  /** What came of it. */
  setOutcome(id: string, outcome: string): Decision | undefined
  /** Told each time what waits has changed. */
  follow(changed: (open: Decision[]) => void): () => void
  /** Whether this computer's Chief is the one that thinks: it alone writes down what became of each. */
  thinks(on: boolean): void
  /** Another computer's lines are in the file: what they say is so here too. */
  shared(): void
  /** It is being answered on another computer: it waits for nobody here until it is known what came of that. */
  taken(id: string): void
  stop(): void
}

type Side = NonNullable<Decision['also']>[number]

/** The most the light shows, and so the most that wait at once. */
export const MOST_OPEN = 49
/** Put off with no time named. */
export const LATER_MS = 60 * 60_000
/** A question goes from the screen a moment before its answer is in the conversation. */
const ANSWER_LANDS_MS = 5_000
/** An agent that has not run for this long takes its decisions with it. */
const AWAY_MS = 24 * 60 * 60_000
/** How long after Chief sent words they may turn up in the agent's conversation: a turn can hold them that long. */
const OURS_MS = 6 * 60 * 60_000
const WORDS_CHARS = 500
/** What they were just asked is being answered for this long. */
const ANSWERING_MS = 2 * 60_000
/** One answered on another computer waits for what came of it no longer than this. */
const TAKEN_MS = 2 * 60_000
/** Think reads the last day at a start: what was decided in it is held against what it finds. */
const LATELY_MS = 24 * 60 * 60_000

const byAge = (a: Decision, b: Decision): number => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0)
const sides = (d: Decision): Side[] => [{ agent: d.agent, message: d.message, ...(d.saw && { saw: d.saw }) }, ...d.also ?? []]

/** Whether [b] says how a decision stands, over [a]: what the person said to Chief over any other line, else the one that
 *  was written last. */
export function outweighs(b: Decision, a: Decision): boolean {
  if ((a.how === 'said') !== (b.how === 'said')) return b.how === 'said'
  if (a.w !== b.w) return (b.w ?? '') > (a.w ?? '')
  return a.on === b.on ? (b.n ?? 0) > (a.n ?? 0) : (b.on ?? '') > (a.on ?? '')
}

/** No key or token is stored, whoever wrote the words it is in. [its]: the agent, where they have more computers than the one it runs on. */
const clean = (d: Decision, its?: ChiefAgent): Decision => {
  const told = (text: string): string => redact(its ? atItsComputer(text, its) : text)
  const source = (text: string) => told(text).slice(0, WORDS_CHARS)
  return {
    ...d,
    question: told(d.question), ...(d.alone !== undefined && { alone: told(d.alone) }), ...(d.order !== undefined && { order: told(d.order) }), ...(d.topic !== undefined && { topic: told(d.topic) }), options: d.options.map(told), facts: d.facts.map(told), spoken: told(d.spoken), why: told(d.why), ...(d.because !== undefined && { because: told(d.because) }), ...(d.about !== undefined && { about: told(d.about) }), ...(d.comes !== undefined && { comes: { ...d.comes, said: told(d.comes.said) } }),
    ...(d.warning && { warning: {
      against: source(d.warning.against), ...(d.warning.did && { did: source(d.warning.did) }),
      ...(d.warning.plan && { plan: source(d.warning.plan) }),
      ...(d.warning.action && { action: source(d.warning.action) }),
      ...(d.warning.instruction && { instruction: source(d.warning.instruction) }),
    } }),
    ...(d.words !== undefined && { words: redact(d.words).slice(0, WORDS_CHARS) }),
    ...(d.settles !== undefined && { settles: redact(d.settles).slice(0, WORDS_CHARS) }),
    ...(d.reason !== undefined && { reason: redact(d.reason).slice(0, WORDS_CHARS) }),
    ...(d.outcome !== undefined && { outcome: redact(d.outcome).slice(0, WORDS_CHARS) }),
  }
}

/** `model` is written on each pick (`by`); `now` is the replay's, which runs at the time of its events. */
export async function openDecisions({ book, reader, model, log, now = Date.now, thinks: isMine = true, changed, weighs }: {
  book: Book
  reader: Reader
  model: string
  log: Log
  now?: () => number
  /** Whether this computer's Chief thinks from the start. */
  thinks?: boolean
  /** Told of each line as it is written: how the decision was before, and why, when it was the store's own doing. */
  changed?: (now: Decision, before: Decision | undefined, why?: string) => void
  /** So many ms more Chief weighs whether to answer it itself (decide/auto.ts): it waits for nobody until then. */
  weighs?: (d: Decision) => number
}): Promise<Decisions> {
  const decisions = new Map<string, Decision>()
  const viewed = new Set<string>()
  /** Where the message each decision saw is in what this computer read, and which question on a screen here it is about. [shown]: that one's words and choices. */
  const places = new Map<string, number>(), screens = new Map<string, string>(), shown = new Map<string, string>()
  let last = 0

  const followers = new Set<(open: Decision[]) => void>()
  const answering = new Map<string, () => boolean>()
  let put: { id: string; at: number } | undefined
  const ours: Array<{ agent: string; text: string; at: number; after: number; n?: number }> = []
  const timers = new Set<NodeJS.Timeout>()
  /** Answered in plain words, as a Chief that rests can tell too: off its light, and written down by the one that thinks. */
  const plainly = new Set<string>()
  /** Those being answered on another computer. */
  const elsewhere = new Map<string, NodeJS.Timeout>()
  let told = ''
  let stopped = false
  let back: NodeJS.Timeout | undefined
  /** Another computer's Chief thinks, as the devices have said: until they have, neither is known. */
  let isResting = false

  const keyOf = ({ agent, saw }: Side): string => `${agent} ${saw!.at} ${saw!.text}`
  /** A line as this computer has it: its messages by the numbers they have here. */
  const here = (line: Decision): Decision => {
    const isOwn = line.on === book.me
    const place = (side: Side): number => {
      if (isOwn && side.message && side.saw) places.set(keyOf(side), side.message)
      return (isOwn && side.message) || (side.saw && places.get(keyOf(side))) || 0
    }
    if (isOwn && line.screen) screens.set(line.id, line.screen)
    const [message, ...also] = sides(line).map(place)
    return {
      ...line, message: message!, ...(line.also && { also: line.also.map((side, i) => ({ ...side, message: also[i]! })) }),
      ...(line.screen !== undefined && { screen: screens.get(line.id) ?? '' }),
    }
  }

  const take = (line: Line, isNews: boolean): void => {
    const next = line as unknown as Decision, before = decisions.get(next.id)
    last = Math.max(last, Number(/^d(\d+)/.exec(next.id)?.[1] ?? 0))
    letGo(next.id)
    plainly.delete(next.id)
    if (before && !outweighs(next, before)) return
    const kept = here(next)
    if (!isOpen(kept) || kept.call !== undefined) viewed.delete(kept.id)
    decisions.set(kept.id, kept)
    if (isNews && !kept.imported) changed?.(kept, before, 'on another computer')
  }

  const save = (d: Decision, why?: string): Decision => {
    const before = decisions.get(d.id)
    // A view alone writes no decision. Only their call carries it, whether spoken or typed.
    const answered = d.call !== undefined || d.how === 'typed'
    const line = answered && viewed.has(d.id) ? { ...d, afterView: true as const } : d
    const kept = here(book.write('decisions', clean(line, reader.machines().length > 1 ? reader.agent(d.agent) : undefined), before?.w))
    if (answered || !isOpen(kept)) viewed.delete(kept.id)
    decisions.set(kept.id, kept)
    changed?.(kept, before, why)
    return kept
  }

  const wordsOf = ({ text, options }: NonNullable<ChiefAgent['question']>): string => askedDigest(text, options)
  /** One question has two ids: it is read from the conversation, and a second later from the screen. With nothing written since
   *  the message it is in, or in the same words, what stands there is still that one. Not leave to run a command ([Decision.isAtKeyboard]): that is
   *  never in the conversation, and the next one, with nothing written between, is another. */
  const isSame = (agent: ChiefAgent, message: number, { id, screen, shows, isAtKeyboard }: Decision): boolean =>
    agent.state === 'asking' && agent.question !== undefined && (agent.question.id === screen || !isAtKeyboard && (agent.last <= message || wordsOf(agent.question) === (shown.get(id) ?? shows)))

  type Standing = 'waits' | 'said' | 'away' | 'moved_on' | 'left' | 'unseen'
  /**
   * Whether the agent still waits for an answer to its message. `said`: someone wrote to it since, which may be the answer or
   * be about something else. Until that is known it waits: a question to them was off the light 41 s after it was asked, as
   * one of the nine agents its own leads had reported (2026-12-29). `left`: its question went from the screen and no answer
   * has been read. `unseen`: opened on another computer, and this one has not read that far yet.
   */
  const standing = (d: Decision, { agent: id, message } = sides(d)[0]!): Standing => {
    const agent = reader.agent(id)
    if (!agent || agent.state === 'stopped') return 'away'
    if (agent.state === 'gone') return 'moved_on'
    if (isIdea(d)) return 'waits'
    if (!message) return 'unseen'
    if (id !== d.agent || d.screen === undefined || isSame(agent, message, d)) return agent.answered <= message ? 'waits' : !d.isAtKeyboard ? 'said' : d.screen === undefined ? 'left' : 'waits'
    // It was asked on a screen that another computer sees better: known to be gone once the agent went on.
    return !d.screen && Date.parse(agent.at) <= Date.parse(d.t) ? 'unseen' : 'left'
  }
  /** The Chief that thinks has read what it is about, and this one has not yet. */
  const isAhead = (d: Decision): boolean => isResting && (standing(d) === 'unseen' || !reader.agent(d.agent))
  const waits = (d: Decision): boolean => isOpen(d) && d.how === undefined && !elsewhere.has(d.id) && !plainly.has(d.id) && (answering.has(d.id) || ['waits', 'said'].includes(standing(d)) || isAhead(d))
  /** Another that was opened before it on the same message, by a Chief that could not be reached then. */
  const sameBefore = (d: Decision, among: Iterable<Decision>): Decision | undefined => {
    if (d.message && !isIdea(d)) for (const one of among) if (one.id !== d.id && one.how === undefined && !isIdea(one) && one.agent === d.agent && one.message === d.message && (byAge(one, d) || (one.id < d.id ? -1 : 1)) < 0) return one
    return undefined
  }

  /** Told again once the first of those that are weighed is not any more. */
  let weighed: NodeJS.Timeout | undefined
  const rows = (): Decision[] => {
    const all = [...decisions.values()].filter((d) => waits(d) || isBreach(d)), left = new Map(all.map((d) => [d, weighs?.(d) ?? 0])), next = Math.min(...[...left.values()].filter((ms) => ms > 0))
    clearTimeout(weighed)
    if (Number.isFinite(next) && !stopped) weighed = setTimeout(tell, next)
    const reports = [...decisions.values()].filter((d) => d.warning?.did)
    // A report replaces the same agent's plan, including while the two lines are arriving from another computer.
    const visible = all.filter((d) => !left.get(d) && !sameBefore(d, all) && !(d.warning && !d.warning.did && reports.some((r) =>
      r.agent === d.agent && r.message > d.message && r.warning?.against === d.warning?.against &&
      namesThing(d.warning?.plan ?? d.question, r.warning!.did!))))
    return inOrder(visible, (id) => reader.agent(id), now()).slice(0, MOST_OPEN)
  }
  const open = (): Decision[] => rows().filter(isOpen)

  const tell = (force = false): void => {
    if (stopped) return
    const list = rows()
    const now = list.map((d) => d.id).join()
    if (!force && now === told) return
    told = now
    for (const changed of followers) changed(list)
  }

  const after = (ms: number, run: () => void): NodeJS.Timeout => {
    const timer = setTimeout(() => { timers.delete(timer); run() }, ms)
    timers.add(timer)
    return timer
  }

  /** It is known what came of it on the other computer, or nothing is heard of that. */
  function letGo(id: string): void {
    const timer = elsewhere.get(id)
    if (!timer) return
    clearTimeout(timer)
    timers.delete(timer)
    elsewhere.delete(id)
  }

  /** Brings back the put off whose time has come, and waits for the next. */
  const bringBack = (): void => {
    clearTimeout(back)
    if (stopped || !isMine) return
    const off = [...decisions.values()].filter((d) => d.how === 'later')
    // They want to be asked it again, whatever a look makes of it by then.
    // The row returns, but the promised time is still needed when they ask what was due.
    for (const { how: _, called: __, ...d } of off) if (Date.parse(d.until ?? '') <= now() || !d.until) save({ ...d, brought: 'them' })
    const next = Math.min(...[...decisions.values()].filter((d) => d.how === 'later').map((d) => Date.parse(d.until!)))
    // No timer counts the time that a computer slept, and a clock may jump: they are looked at again within half a minute.
    if (Number.isFinite(next)) back = setTimeout(bringBack, Math.min(Math.max(next - now(), 1_000), 30_000))
    tell()
  }

  const close: Decisions['close'] = (id, how, settled = {}, why) => {
    const d = decisions.get(id)
    if (!d) return undefined
    if (!isOpen(d) && !(isBreach(d) && (settled.words || settled.outcome) && how !== 'later')) return d.how === 'typed' && d.call === undefined && settled.call !== undefined ? save({ ...d, call: settled.call }) : undefined
    const { until: _, isSet: __, ...rest } = d, { isSet, ...its } = settled
    // Never past the time its agent has for it, whoever puts it off.
    const again = how === 'later' ? againAt(d, settled.until === undefined ? undefined : Date.parse(settled.until), now(), LATER_MS) : undefined
    const until = again && { until: new Date(again.until).toISOString(), ...(isSet && again.due === undefined && { isSet }) }
    const closed = save({ ...rest, ...its, how, called: new Date(now()).toISOString(), ...until }, why)
    if (how === 'later') bringBack()
    tell()
    return closed
  }

  /** Which question of its agent's it is, by the conversation that is in. */
  const mark = <T extends { saw?: Saw }>(side: T, conversation = ''): T & { saw: Saw } => ({ ...side, saw: { at: new Date(now()).toISOString(), text: '', ...side.saw, conversation: side.saw?.conversation ?? conversation } })

  /** [before]: one that was open before, asked again of those that still wait. What it does not know of its question is not taken from where
   *  its agent is now, and the question on that agent's screen is its own only if it is that very one. */
  const add = (decision: NewDecision, why?: string, before?: Pick<Decision, 'agent' | 'screen' | 'shows'>): Decision => {
    const agent = reader.agent(decision.agent)
    const question = agent?.state === 'asking' && agent.question && !isIdea(decision) && !agent.question.isLeave === !decision.isAtKeyboard ? agent.question : undefined
    const shows = question && wordsOf(question)
    // One asked again is what is on the screen only where that shows its very words: "Clear the cache?" had been taken for it, and a yes to that closed it.
    const isIts = question !== undefined && (decision.isAtKeyboard || (before ? before.shows === shows : decision.isShown || agent!.last <= decision.message))
    const conversationOf = (id: string): string | undefined => before ? '' : reader.agent(id)?.conversation
    const d = save({
      id: `d${++last}-${book.me.slice(0, 3)}`, t: new Date(now()).toISOString(), kind: decision.kind, agent: decision.agent, machine: agent?.machine ?? '',
      message: decision.message, saw: mark(decision, conversationOf(decision.agent)).saw, ...(decision.also?.length && { also: decision.also.map((side) => mark(side, conversationOf(side.agent))) }), ...(decision.alone !== undefined && { alone: decision.alone }),
      // What its agent wrote after it is another question's: "Yes" to an older one was picked for that (2026-12-30).
      ...(isIts && { screen: question.id, shows }), ...(decision.order !== undefined && { order: decision.order }),
      question: decision.question, options: decision.options, facts: decision.facts, spoken: decision.spoken,
      ...(decision.isPlan && { isPlan: true as const }), ...(decision.warning && { warning: decision.warning }),
      // A report has no choice to settle. Its delivery is recorded by the talk, even after the agent moves on.
      ...(decision.tone && { tone: decision.tone }), ...(decision.topic && { topic: decision.topic }), ...(decision.due && { due: decision.due }), ...(decision.because && { because: decision.because }), ...(decision.about && { about: decision.about }), ...(decision.comes && { comes: decision.comes }),
      pick: decision.pick, ...(decision.isAtKeyboard && { isAtKeyboard: true as const }), ...(decision.yes !== undefined && { yes: decision.yes }), ...(decision.no !== undefined && { no: decision.no }), why: decision.why, by: model, ...(decision.brought && { brought: decision.brought }),
    }, why)
    // News of a completed breach does not change the open list, but must wake Talk.
    tell(!!decision.warning?.did)
    return d
  }

  const sentByUs = (agent: string, message: ChiefMessage): boolean => {
    if (message.from !== 'person') return false
    while (ours[0] && now() - ours[0].at > OURS_MS) ours.shift()
    if (!ours.length) return false
    if (ours.some((one) => one.agent === agent && one.n === message.n)) return true
    const text = plain(message.text)
    const sent = ours.find((one) => one.agent === agent && one.n === undefined && message.n > one.after && one.text === text)
    if (!sent) return false
    sent.n = message.n
    return true
  }

  /**
   * The person's answer to what a side asked, when their words can be nothing else: the first they wrote to its agent after it
   * asked this, and nothing else since, and one of the options, or a yes or no to it. A yes at the keyboard is for what was
   * asked last. On a screen the question held the agent, so there the first words are the answer whatever they say. All other
   * words are for Think to read.
   */
  const answerIn = async (d: Decision, { agent, message }: Side, wasOnScreen: boolean): Promise<Pick<Decision, 'words' | 'call'> | undefined> => {
    const since = await writtenSince(reader, agent, message)
    for (const words of since.filter((m) => m.from === 'person' && (!d.still || m.at > d.still) && namesAnother(d, m.text, [...decisions.values()]) === undefined)) {
      const last = since.findLast((m) => m.n < words.n && m.from === 'agent' && asks(m.text))
      if (!wasOnScreen && last && !asksSame(d.question, last.text) && !await asksOnceMore(reader, agent, message, last.n)) continue
      if (sentByUs(agent, words)) continue
      const choice = understood(d, words.text)
      const call = typeof choice === 'object' && choice.sure ? choice.option : undefined
      return wasOnScreen || call !== undefined ? { words: words.text, ...(call !== undefined && { call }) } : undefined
    }
    return undefined
  }

  /** Some of [d]'s agents have their answer. [others] still wait for theirs, on the same question. [said]: which option they had
   *  just chosen: they are asked in one breath whether it goes for this one too. */
  const waitOn = (d: Decision, others: Side[], why: string, said?: Pick<Decision, 'call' | 'words'>): Decision[] => {
    const [next, ...also] = others
    if (!next) return []
    const alone = d.alone ?? d.spoken
    const all = also.length && typeof said?.call !== 'number' ? askedOfAll(others.map((side) => handles(reader.agents()).get(side.agent) ?? 'one agent'), alone) : undefined
    if (also.length && !all) return others.flatMap((side) => waitOn(d, [side], why, said))
    const names = handles(reader.agents()), [name, other] = [next.agent, d.agent].map((id) => names.get(id) ?? 'one agent')
    const isKnown = typeof said?.call === 'number' && d.options[said.call] !== undefined && name !== other
    return [add({
      kind: d.kind, ...(d.order !== undefined && { order: d.order }), agent: next.agent, message: next.message, ...(next.saw && { saw: next.saw }), also, question: d.question, options: d.options,
      facts: isKnown ? [`What did they say to ${other}? "${said.words || d.options[said.call!]}"`, ...d.facts].slice(0, 8) : d.facts, spoken: isKnown ? askedToo(name!, d.options[said.call!]!, alone) : all ?? alone, ...(all && { alone }),
      tone: d.tone, topic: d.topic, isPlan: d.isPlan, due: d.due, because: d.because, about: d.about, brought: d.brought, pick: d.pick, ...(isKnown ? { yes: said.call! } : { yes: d.yes, no: d.no }), why: d.why,
    }, why, d)]
  }

  const settled: Decisions['settled'] = (id, agent, how, more = {}, why) => {
    const d = decisions.get(id)
    if (!d || !isOpen(d)) return undefined
    const { also, alone, ...rest } = d
    const others = also?.filter((side) => side.agent !== agent && standing(d, side) !== 'moved_on') ?? []
    if (agent !== d.agent) {
      const left = [sides(d)[0]!, ...others]
      // They have heard it of all of these, and may be saying yes to that.
      if (put?.id === id && busy(id)) {
        const closed = close(id, 'moved_on', {}, 'one of the agents that asked the same needs it no longer: the rest is asked anew')
        waitOn(d, left, 'another agent that asked the same needs it no longer; this one still waits')
        return closed
      }
      const names = handles(reader.agents()), spoken = alone === undefined ? d.spoken : others.length ? askedOfAll(left.map((side) => names.get(side.agent) ?? 'one agent'), alone) ?? d.spoken : alone
      const kept = save({ ...rest, spoken, ...(others.length && { also: others, ...(alone !== undefined && { alone }) }) })
      tell()
      return kept
    }
    const closed = close(id, how, more, why)
    waitOn(d, others, 'the other agent that asked the same has its answer; this one still waits', how === 'typed' ? more : undefined)
    return closed
  }

  const moved: Decisions['moved'] = async (d, side) => {
    const { state, answered } = reader.agent(side.agent) ?? {}
    // A screen takes one of its own answers alone.
    if (!side.message || state === 'asking' || standing(d, side) === 'moved_on') return true
    const [[first], since] = await Promise.all([reader.read(side.agent, { before: side.message + 1, limit: 1 }), writtenSince(reader, side.agent, side.message, true)])
    const says = (text = ''): string => saysOf(text).join('\n')
    // An order, a fact, a word of thanks: which of them changes the question is not for code to tell.
    return reader.agent(side.agent)?.answered !== answered || since.some((m) => (m.from === 'agent' ? says(m.text) !== says(first?.text) : (m.from === 'person' || m.from === 'other') && !m.program))
  }

  const parted: Decisions['parted'] = async (id) => {
    const d = decisions.get(id)
    if (!d?.also?.length || !isOpen(d)) return false
    if (!(await Promise.all(sides(d).map((side) => moved(d, side)))).some(Boolean)) return false
    if (!isOpen(decisions.get(id)!)) return true
    close(id, 'moved_on', {}, 'one of the agents that asked the same has changed: each is asked anew')
    for (const side of sides(d)) if (standing(d, side) !== 'moved_on') waitOn(d, [side], 'another agent that asked the same has changed; this one is asked by itself')
    return true
  }

  /** Writes down what became of a decision whose agents no longer all wait. */
  const settle = async (id: string, landed = false): Promise<void> => {
    const isOver = (): boolean => { const d = decisions.get(id); return !d || !isOpen(d) || !isMine || answering.has(id) || elsewhere.has(id) || stopped }
    if (!isMine) {
      const d = decisions.get(id)
      if (d && isOpen(d) && standing(d) === 'said' && await answerIn(d, sides(d)[0]!, false)) {
        plainly.add(id)
        tell()
      }
      return
    }
    if (isOver()) return
    for (const side of decisions.get(id)!.also ?? []) {
      const how = standing(decisions.get(id)!, side)
      const answer = how === 'said' ? await answerIn(decisions.get(id)!, side, false) : undefined
      if (isOver()) return
      if (how === 'moved_on' || answer) settled(id, side.agent, how === 'moved_on' ? how : 'typed', answer)
    }
    const d = decisions.get(id)!
    const now_ = standing(d)
    if (now_ === 'moved_on') return void settled(id, d.agent, 'moved_on', {}, 'its agent is gone')
    if (now_ !== 'left') {
      const since = Date.parse((now_ === 'away' && reader.agent(d.agent)?.at) || d.t)
      if ((now_ === 'away' || now_ === 'unseen') && now() - since > AWAY_MS) return void close(id, 'moved_on', {}, now_ === 'away' ? 'its agent has not run for a day' : 'what it was about is in nothing this computer has read')
      const same = sameBefore(d, decisions.values())
      if (same) return void close(id, 'moved_on', {}, `two computers opened it while they were apart: ${same.id} is the older`)
      if (now_ !== 'said') return
    }
    const answer = await answerIn(d, sides(d)[0]!, now_ === 'left')
    // An answer through Chief may have begun while the words were read.
    if (isOver()) return
    if (answer) settled(id, d.agent, 'typed', answer)
    else if (now_ === 'left' && !landed) after(ANSWER_LANDS_MS, () => { queue(id, true) })
    else if (now_ === 'left') settled(id, d.agent, 'moved_on', {}, 'its question went from the screen, with no answer that anyone wrote')
  }

  let work: Promise<void> = Promise.resolve()
  const queue = (id: string, landed?: boolean): Promise<void> => work = work.then(() => settle(id, landed)).catch((error) => log(`decisions: one could not be settled: ${errorKind(error)}`))
  /** What became of each that is open, of [agent]'s or of all. */
  const settleAll = (agent?: string): void => {
    for (const d of decisions.values()) if (isOpen(d) && (agent === undefined || sides(d).some((side) => side.agent === agent))) void queue(d.id)
  }

  /** The question on [agent]'s screen now, by the id it has here, is the one that a decision is about: one from another
   *  computer, or one that was opened before its screen was read. */
  const pin = (agent: ChiefAgent): void => {
    const { question } = agent
    if (agent.state !== 'asking' || !question) return
    for (const d of decisions.values()) {
      if (d.agent !== agent.id || !isOpen(d) || d.screen === undefined || d.screen === question.id || (d.screen && !isSame(agent, d.message, d))) continue
      screens.set(d.id, question.id)
      shown.set(d.id, wordsOf(question))
      decisions.set(d.id, { ...d, screen: question.id })
    }
  }
  /** Finds the messages of decisions from other computers in what this one has read: [of] one agent's, or of all. */
  const place = async (of?: string): Promise<void> => {
    const wanted = new Map<string, Map<string, Saw>>(), lately = new Date(now() - LATELY_MS).toISOString()
    for (const d of decisions.values()) {
      if (!isOpen(d) && d.t < lately) continue
      for (const side of sides(d)) {
        if (side.message || !side.saw || (of !== undefined && side.agent !== of)) continue
        wanted.set(side.agent, (wanted.get(side.agent) ?? new Map<string, Saw>()).set(keyOf(side), side.saw))
      }
    }
    for (const [id, saws] of wanted) {
      const agent = reader.agent(id)
      if (!agent || agent.state === 'gone') continue
      const found = await findSeen(reader, agent, [...saws.values()])
      for (const [i, key] of [...saws.keys()].entries()) if (found[i]) places.set(key, found[i])
    }
    if (wanted.size) for (const d of [...decisions.values()]) if (sides(d).some((side) => !side.message && side.saw && places.has(keyOf(side)))) decisions.set(d.id, here(d))
    tell()
  }
  const queuePlace = (of?: string): void => { work = work.then(() => place(of)).catch((error) => log(`decisions: one could not be found here: ${errorKind(error)}`)) }

  const unfollow = reader.follow(({ agent, messages }) => {
    for (const message of messages) sentByUs(agent.id, message)
    pin(agent)
    // The light first: what became of it is read and written after.
    tell()
    queuePlace(agent.id)
    settleAll(agent.id)
  })
  book.news('decisions', (line) => take(line, false))
  if (book.broken('decisions')) log(`decisions: ${book.broken('decisions')} lines could not be read and are left out`)
  for (const [id, d] of [...decisions].sort(([, a], [, b]) => byAge(a, b))) { decisions.delete(id); decisions.set(id, d) }
  for (const agent of reader.agents()) pin(agent)
  queuePlace()
  // Answered while Chief was not running.
  settleAll()
  await work
  bringBack()

  const busy = (id: string, isSaid = false): boolean => answering.has(id) || (!isSaid && put?.id === id && now() - put.at < ANSWERING_MS)

  return {
    open, rows,
    all: () => [...decisions.values()].filter((d) => !d.imported && !isIdea(d)),
    ideas: () => [...decisions.values()].filter(isIdea),
    past: () => [...decisions.values()].filter((d) => d.imported && d.how !== 'moved_on'),
    bringIn(decision) {
      const kept = here(book.write('decisions', clean({ ...decision, imported: true })))
      decisions.set(kept.id, kept)
    },
    takeBack(id) {
      const d = decisions.get(id)
      if (!d?.imported) return
      const { call: _, words: __, settles: ___, reason: ____, ...rest } = d
      const kept = here(book.write('decisions', { ...rest, how: 'moved_on' as const }, d.w))
      decisions.set(id, kept)
    },
    get: (id) => decisions.get(id),
    add: (decision) => add(decision),
    isAnswering: (id) => answering.get(id)?.() === false,
    answering(id, isOff = () => false) {
      answering.set(id, isOff)
      return () => {
        // Called off, and what they said then is being given now: that one is under way still.
        if (answering.get(id) !== isOff) return
        answering.delete(id)
        tell()
        void queue(id)
      }
    },
    sending(agent, text) { ours.push({ agent, text: plain(text), at: now(), after: reader.agent(agent)?.last ?? 0 }) },
    sentByUs,
    heardView(id) {
      const d = decisions.get(id)
      if (d && isOpen(d) && d.call === undefined) viewed.add(id)
    },
    called(id, { call, words, reason, sent = [] }) {
      const d = decisions.get(id)
      // One that Chief took for them is theirs once their own answer to it arrived ("no, open it now"), and stays as it was where it did not.
      if (!d || !(isOpen(d) || (d.how === 'auto' && sent.some((one) => one.ok)))) return undefined
      const { until: _, isSet: __, ...rest } = d
      const answer = { call: call ?? null, ...(words && { words }), ...(reason && { reason }) }
      const took = new Set(sent.filter((one) => one.ok).map((one) => one.agent))
      // A no to an idea is told to nobody, and settles it. A yes is whoever's took it: "give it to Docs instead".
      if (isIdea(d) && (took.size || (!sent.length && call === d.no))) {
        const by = sent.find((one) => one.ok)?.agent ?? d.agent, { also: _, ...bare } = rest
        const made = save({ ...bare, agent: by, machine: reader.agent(by)?.machine ?? d.machine, ...answer, ...(sent.length && { sent: [...d.sent ?? [], ...sent] }), how: 'said', called: new Date(now()).toISOString() })
        answering.delete(id)
        tell()
        return made
      }
      if (!took.size) return save({ ...rest, ...answer, sent: [...d.sent ?? [], ...sent] })
      const { saw: _saw, also: _also, ...bare } = rest
      const [first, ...with_] = sides(d).filter((side) => took.has(side.agent)), left = sides(d).filter((side) => !took.has(side.agent))
      const made = save({ ...bare, ...first!, ...(with_.length && { also: with_ }), ...answer, sent: [...d.sent ?? [], ...sent], how: 'said', called: new Date(now()).toISOString() })
      answering.delete(id)
      // Sent to it, and not taken: "again" sends the very same.
      const tried = sent.filter((one) => left.some((side) => side.agent === one.agent))
      const waits = waitOn(d, left, 'the other agent that asked the same has its answer; this one does not', tried.length ? undefined : answer)
      if (tried.length) for (const one of waits) save({ ...one, ...answer, sent: tried.filter(({ agent }) => sides(one).some((side) => side.agent === agent)) })
      tell()
      return made
    },
    tries(id) {
      const d = decisions.get(id)
      return d && isOpen(d) ? save({ ...d, tried: true }) : undefined
    },
    took(id, call, sent) {
      const d = decisions.get(id)
      if (!d || !isOpen(d)) return undefined
      const { until: _, tried: __, isSet: ___, ...rest } = d
      const made = save({ ...rest, call, sent, how: 'auto', called: new Date(now()).toISOString() })
      answering.delete(id)
      tell()
      return made
    },
    lost(id, agent) {
      const d = decisions.get(id), side = d && sides(d).find((one) => one.agent === agent)
      if (!d || d.how !== 'said' || !side || d.words === undefined) return undefined
      const [waits] = waitOn(d, [side], 'the answer to it never reached its agent')
      const again = waits && save({ ...waits, call: d.call ?? null, words: d.words, ...(d.reason && { reason: d.reason }), sent: [{ agent, ok: false }] })
      tell()
      return again
    },
    close,
    moved,
    parted,
    busy,
    settled,
    weighed: () => { if (weighs) tell() },
    better(id, more) {
      const d = decisions.get(id)
      if (!d || !isOpen(d) || !isMine || d.call !== undefined || answering.has(id) || elsewhere.has(id)) return undefined
      const { spoken, yes, no, ...rest } = more
      // One that is undefined is gone: what was beside the question, once a model of their own picks.
      const all = Object.fromEntries(Object.entries({ ...d, ...rest }).filter(([, value]) => value !== undefined)) as unknown as Decision
      // Of several it is said by all their names, and was held against what each of them wrote.
      // Known to be theirs now, or taken in a moment: what is weighed is told of again.
      if (spoken === undefined || busy(id) || d.also?.length) { const kept = save(all); if (weighs) tell(); return kept }
      // Which option a yes takes goes with the question it answers.
      const { yes: _, no: __, ...bare } = all
      return save({ ...bare, spoken, ...(yes !== undefined && { yes }), ...(no !== undefined && { no }) })
    },
    marked(id) {
      const d = decisions.get(id)
      if (!d || !isOpen(d)) return false
      const isShown = !!d.screen && d.shows === undefined, question = isShown ? reader.agent(d.agent)?.question : undefined
      if (!isShown && sides(d).every(({ saw }) => saw?.conversation !== undefined)) return false
      save({ ...mark(d), ...(d.also && { also: d.also.map((side) => mark(side)) }), ...(isShown && { shows: question?.id === d.screen && question && reader.agent(d.agent)!.last <= d.message ? wordsOf(question) : '' }) })
      return true
    },
    stands(id, until) {
      const d = decisions.get(id)
      return d && isOpen(d) && isMine && (!d.still || d.still < until) ? save({ ...d, still: until }) : undefined
    },
    join(id, side, spoken) {
      const d = decisions.get(id)
      if (!d || !isOpen(d) || busy(id)) return undefined
      if (d.agent === side.agent || d.also?.some((one) => one.agent === side.agent)) return undefined
      const joined = save({ ...d, also: [...d.also ?? [], { agent: side.agent, message: side.message, saw: mark(side, reader.agent(side.agent)?.conversation).saw, since: new Date(now()).toISOString() }], spoken, alone: d.alone ?? d.spoken })
      tell()
      return joined
    },
    put(id) { put = id === undefined ? undefined : { id, at: now() } },
    setOutcome(id, outcome) {
      const d = decisions.get(id)
      return d && save({ ...d, outcome })
    },
    follow(changed) {
      followers.add(changed)
      return () => { followers.delete(changed) }
    },
    thinks(on) {
      isResting = !on
      isMine = on
      clearTimeout(back)
      if (!on) return tell()
      plainly.clear()
      settleAll()
      bringBack()
    },
    shared() {
      book.news('decisions', (line) => take(line, true))
      for (const agent of reader.agents()) pin(agent)
      tell()
      queuePlace()
      settleAll()
      bringBack()
    },
    taken(id) {
      letGo(id)
      elsewhere.set(id, after(TAKEN_MS, () => {
        elsewhere.delete(id)
        tell()
        void queue(id)
      }))
      tell()
    },
    stop() {
      stopped = true
      unfollow()
      clearTimeout(back)
      clearTimeout(weighed)
      for (const timer of timers) clearTimeout(timer)
    },
  }
}
