/**
 * What waits for the person, and every call they made: `decisions.jsonl`, a line each time one changes, from every
 * computer of the person's (shared/book.ts). Closing one that was answered at the keyboard, or that its agent left behind,
 * is done here from what Listen reads, with no model, by the one Chief that thinks.
 */
import { errorKind } from '../../lib/log.js'
import { redact } from '../listen/redact.js'
import type { Book, Line } from '../shared/book.js'
import { findSeen } from '../shared/saw.js'
import type { ChiefAgent, Decision, Log, Reader, Saw } from '../types.js'
import { isOpen } from './check.js'
import { optionOf, plain } from './heard.js'

/** What opens one: the rest is the store's. */
export type NewDecision = Omit<Decision, 'id' | 't' | 'by' | 'machine' | 'screen' | 'until' | 'call' | 'words' | 'reason' | 'how' | 'called' | 'sent' | 'outcome'>

export interface Decisions {
  /** Those that wait for the person, as Chief brings them: the first is the big light. */
  open(): Decision[]
  /** Every one, oldest first. */
  all(): Decision[]
  get(id: string): Decision | undefined
  add(decision: NewDecision): Decision
  /** The person has answered it, and it is on its way: until `called` it stays as it is, whatever Listen sees. Then call what this returns. */
  answering(id: string): () => void
  /** Words Chief is about to send [agent] for the person: when Listen reads them there, the person did not type them. */
  sending(agent: string, text: string): void
  /** The person's call, `how` said once an agent took it. With none that did it still waits, with the call and what went wrong on it. */
  called(id: string, call: Pick<Decision, 'call' | 'words' | 'reason' | 'sent'>): Decision | undefined
  /** It no longer waits. [why], for whoever watches. `call`: which option it was, when that is known; also for one closed as typed before it was. */
  close(id: string, how: 'typed' | 'later' | 'moved_on', settled?: Pick<Decision, 'call' | 'words' | 'outcome' | 'until'>, why?: string): Decision | undefined
  /** One more agent waits on the same answer: the same decision, with new words that say so, and nothing is announced again.
   *  Undefined when it is not open, they are answering it now, or it has that agent already. */
  join(id: string, side: Side, spoken: string): Decision | undefined
  /** It was just put to the person: until they had time to answer, its words and its agents stay as they heard them. */
  put(id: string): void
  /** They hear it or answer it now: it is not to be changed or taken back under them. */
  busy(id: string): boolean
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
export const LATER_MS = 2 * 60 * 60_000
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

/** No key or token is stored, whoever wrote the words it is in. */
const clean = (d: Decision): Decision => ({
  ...d,
  question: redact(d.question), options: d.options.map(redact), facts: d.facts.map(redact), spoken: redact(d.spoken), why: redact(d.why),
  ...(d.words !== undefined && { words: redact(d.words).slice(0, WORDS_CHARS) }),
  ...(d.reason !== undefined && { reason: redact(d.reason).slice(0, WORDS_CHARS) }),
  ...(d.outcome !== undefined && { outcome: redact(d.outcome).slice(0, WORDS_CHARS) }),
})

/** `model` is written on each pick (`by`); `now` is the replay's, which runs at the time of its events. */
export async function openDecisions({ book, reader, model, log, now = Date.now, thinks: isMine = true, changed }: {
  book: Book
  reader: Reader
  model: string
  log: Log
  now?: () => number
  /** Whether this computer's Chief thinks from the start. */
  thinks?: boolean
  /** Told of each line as it is written: how the decision was before, and why, when it was the store's own doing. */
  changed?: (now: Decision, before: Decision | undefined, why?: string) => void
}): Promise<Decisions> {
  const decisions = new Map<string, Decision>()
  /** Where the message each decision saw is in what this computer read, and which question on a screen here it is about. */
  const places = new Map<string, number>(), screens = new Map<string, string>()
  let last = 0

  const followers = new Set<(open: Decision[]) => void>()
  const answering = new Set<string>()
  let put: { id: string; at: number } | undefined
  const ours: Array<{ agent: string; text: string; at: number }> = []
  const timers = new Set<NodeJS.Timeout>()
  /** Those being answered on another computer. */
  const elsewhere = new Map<string, NodeJS.Timeout>()
  let told = ''
  let stopped = false
  let back: NodeJS.Timeout | undefined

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
    if (before && !outweighs(next, before)) return
    const kept = here(next)
    decisions.set(kept.id, kept)
    if (isNews) changed?.(kept, before, 'on another computer')
  }

  const save = (d: Decision, why?: string): Decision => {
    const before = decisions.get(d.id)
    const kept = here(book.write('decisions', clean(d), before?.w))
    decisions.set(kept.id, kept)
    changed?.(kept, before, why)
    return kept
  }

  /** One question has two ids: it is read from the conversation, and a second later from the screen. With nothing written since
   *  the message it is in, what stands there is still that one. */
  const isSame = (agent: ChiefAgent, message: number, screen: string): boolean =>
    agent.state === 'asking' && agent.question !== undefined && (agent.question.id === screen || agent.last <= message)

  type Standing = 'waits' | 'away' | 'typed' | 'moved_on' | 'left' | 'unseen'
  /** Whether the agent still waits for an answer to its message. `left`: its question went from the screen and no answer has
   *  been read. `unseen`: opened on another computer, and this one has not read that far yet. */
  const standing = (d: Decision, { agent: id, message } = sides(d)[0]!): Standing => {
    const agent = reader.agent(id)
    if (!agent || agent.state === 'stopped') return 'away'
    if (agent.state === 'gone') return 'moved_on'
    if (!message) return 'unseen'
    if (agent.person > message) return 'typed'
    if (agent.answered > message) return 'moved_on'
    if (id !== d.agent || d.screen === undefined || isSame(agent, message, d.screen)) return 'waits'
    // It was asked on a screen that another computer sees better: known to be gone once the agent went on.
    return !d.screen && Date.parse(agent.at) <= Date.parse(d.t) ? 'unseen' : 'left'
  }
  const waits = (d: Decision): boolean => d.how === undefined && !elsewhere.has(d.id) && (answering.has(d.id) || standing(d) === 'waits')
  /** Another that was opened before it on the same message, by a Chief that could not be reached then. */
  const sameBefore = (d: Decision, among: Iterable<Decision>): Decision | undefined => {
    if (d.message) for (const one of among) if (one.id !== d.id && one.how === undefined && one.agent === d.agent && one.message === d.message && (byAge(one, d) || (one.id < d.id ? -1 : 1)) < 0) return one
    return undefined
  }

  const open = (): Decision[] => {
    const all = [...decisions.values()].filter(waits)
    return all.filter((d) => !sameBefore(d, all)).sort(byAge).slice(0, MOST_OPEN)
  }

  const tell = (): void => {
    if (stopped) return
    const list = open()
    const now = list.map((d) => d.id).join()
    if (now === told) return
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
    for (const { how: _, until, called: __, ...d } of off) if (Date.parse(until ?? '') <= now() || !until) save(d)
    const next = Math.min(...[...decisions.values()].filter((d) => d.how === 'later').map((d) => Date.parse(d.until!)))
    // A clock that jumps, or a computer that slept: looked at again within the hour.
    if (Number.isFinite(next)) back = setTimeout(bringBack, Math.min(Math.max(next - now(), 1_000), 60 * 60_000))
    tell()
  }

  const close: Decisions['close'] = (id, how, settled = {}, why) => {
    const d = decisions.get(id)
    if (!d) return undefined
    if (!isOpen(d)) return d.how === 'typed' && d.call === undefined && settled.call !== undefined ? save({ ...d, call: settled.call }) : undefined
    const { until: _, ...rest } = d
    const until = how === 'later' ? { until: settled.until ?? new Date(now() + LATER_MS).toISOString() } : {}
    const closed = save({ ...rest, ...settled, how, called: new Date(now()).toISOString(), ...until }, why)
    if (how === 'later') bringBack()
    tell()
    return closed
  }

  const add = (decision: NewDecision, why?: string): Decision => {
    const agent = reader.agent(decision.agent)
    const d = save({
      id: `d${++last}-${book.me.slice(0, 3)}`, t: new Date(now()).toISOString(), kind: decision.kind, agent: decision.agent, machine: agent?.machine ?? '',
      message: decision.message, ...(decision.saw && { saw: decision.saw }), ...(decision.also?.length && { also: decision.also }),
      ...(agent?.state === 'asking' && agent.question && { screen: agent.question.id }),
      question: decision.question, options: decision.options, facts: decision.facts, spoken: decision.spoken,
      pick: decision.pick, why: decision.why, by: model,
    }, why)
    tell()
    return d
  }

  const sentByUs = (agent: string, text: string): boolean => {
    while (ours[0] && now() - ours[0].at > OURS_MS) ours.shift()
    return ours.some((words) => words.agent === agent && plain(words.text) === plain(text))
  }

  /** Writes down what became of a decision whose agents no longer all wait. */
  const settle = async (id: string, landed = false): Promise<void> => {
    const d = decisions.get(id)
    const isOther = (): boolean => !isMine || answering.has(id) || elsewhere.has(id) || stopped
    if (!d || !isOpen(d) || isOther()) return
    const still = d.also?.filter((side) => ['waits', 'away', 'unseen'].includes(standing(d, side)))
    const agent = reader.agent(d.agent)
    const now_ = standing(d)
    if (now_ === 'waits' || now_ === 'away' || now_ === 'unseen') {
      const since = Date.parse((now_ === 'away' && agent?.at) || d.t)
      if (now_ !== 'waits' && now() - since > AWAY_MS) return void close(id, 'moved_on', {}, now_ === 'away' ? 'its agent has not run for a day' : 'what it was about is in nothing this computer has read')
      const same = sameBefore(d, decisions.values())
      if (same) return void close(id, 'moved_on', {}, `two computers opened it while they were apart: ${same.id} is the older`)
      if (still && still.length < d.also!.length) {
        const { also: _, ...rest } = d
        save(still.length ? { ...rest, also: still } : rest)
      }
      return
    }
    if (now_ === 'left' && !landed) return void after(ANSWER_LANDS_MS, () => { queue(id, true) })
    const words = now_ === 'typed' ? (await reader.read(d.agent, { after: d.message, limit: 50 })).find((m) => m.from === 'person')?.text : undefined
    // An answer through Chief may have begun while the words were read.
    if (!isOpen(decisions.get(id)!) || isOther()) return
    if (words !== undefined && !sentByUs(d.agent, words)) {
      const call = optionOf(d.options, words)
      close(id, 'typed', { words, ...(call !== undefined && { call }) })
    } else {
      close(id, 'moved_on', {}, agent?.state === 'gone' ? 'its agent is gone' : words !== undefined ? 'they gave the agent another order through Chief, and it went on with that'
        : now_ === 'left' ? 'its question went from the screen, with no answer that anyone wrote' : 'another agent answered it')
    }
    // One agent has its answer; the others that asked the same still wait for theirs.
    if (still?.length) {
      const [next, ...others] = still
      add({ kind: d.kind, ...next!, also: others, question: d.question, options: d.options, facts: d.facts, spoken: d.spoken, pick: d.pick, why: d.why }, 'the other agent that asked the same has its answer; this one still waits')
    }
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
      if (d.agent !== agent.id || !isOpen(d) || d.screen === undefined || d.screen === question.id || (d.screen && !isSame(agent, d.message, d.screen))) continue
      screens.set(d.id, question.id)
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

  const unfollow = reader.follow(({ agent }) => {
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

  const busy = (id: string): boolean => answering.has(id) || (put?.id === id && now() - put.at < ANSWERING_MS)

  return {
    open,
    all: () => [...decisions.values()],
    get: (id) => decisions.get(id),
    add: (decision) => add(decision),
    answering(id) {
      answering.add(id)
      return () => {
        if (!answering.delete(id)) return
        tell()
        void queue(id)
      }
    },
    sending(agent, text) { ours.push({ agent, text, at: now() }) },
    called(id, { call, words, reason, sent = [] }) {
      const d = decisions.get(id)
      if (!d || !isOpen(d)) return undefined
      const { until: _, ...rest } = d
      const answered = { ...rest, call: call ?? null, ...(words && { words }), ...(reason && { reason }), sent: [...d.sent ?? [], ...sent] }
      if (!sent.some((one) => one.ok)) return save(answered)
      const made = save({ ...answered, how: 'said', called: new Date(now()).toISOString() })
      answering.delete(id)
      tell()
      return made
    },
    close,
    busy,
    join(id, side, spoken) {
      const d = decisions.get(id)
      if (!d || !isOpen(d) || busy(id)) return undefined
      if (d.agent === side.agent || d.also?.some((one) => one.agent === side.agent)) return undefined
      const joined = save({ ...d, also: [...d.also ?? [], { agent: side.agent, message: side.message, ...(side.saw && { saw: side.saw }) }], spoken })
      tell()
      return joined
    },
    put(id) { put = { id, at: now() } },
    setOutcome(id, outcome) {
      const d = decisions.get(id)
      return d && save({ ...d, outcome })
    },
    follow(changed) {
      followers.add(changed)
      return () => { followers.delete(changed) }
    },
    thinks(on) {
      if (on === isMine) return
      isMine = on
      clearTimeout(back)
      if (!on) return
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
      for (const timer of timers) clearTimeout(timer)
    },
  }
}
