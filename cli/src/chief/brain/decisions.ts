/**
 * What waits for the person, and every call they made: `decisions.jsonl`, a line each time one changes, the last line of
 * an id how it stands. Closing one that was answered at the keyboard, or that its agent left behind, is done here from
 * what Listen reads, with no model.
 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { readState } from '../../lib/secureState.js'
import { redact } from '../listen/redact.js'
import type { ChiefAgent, Decision, Log, Reader } from '../types.js'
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
  join(id: string, side: { agent: string; message: number }, spoken: string): Decision | undefined
  /** It was just put to the person: until they had time to answer, its words and its agents stay as they heard them. */
  put(id: string): void
  /** They hear it or answer it now: it is not to be changed or taken back under them. */
  busy(id: string): boolean
  /** What came of it. */
  setOutcome(id: string, outcome: string): Decision | undefined
  /** Told each time what waits has changed. */
  follow(changed: (open: Decision[]) => void): () => void
  stop(): void
}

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

function lines(text: string): { decisions: Map<string, Decision>; broken: number } {
  const decisions = new Map<string, Decision>()
  let broken = 0
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      const d = JSON.parse(line) as Decision
      if (typeof d.id !== 'string' || !Array.isArray(d.options)) throw new Error('not a decision')
      decisions.set(d.id, d)
    } catch { broken++ }
  }
  return { decisions, broken }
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
export async function openDecisions({ folder, reader, model, log, now = Date.now, changed }: {
  folder: string
  reader: Reader
  model: string
  log: Log
  now?: () => number
  /** Told of each line as it is written: how the decision was before, and why, when it was the store's own doing. */
  changed?: (now: Decision, before: Decision | undefined, why?: string) => void
}): Promise<Decisions> {
  const file = join(folder, 'decisions.jsonl')
  const read = readState(file, 'trust', (text) => ({ ...lines(text), cut: text !== '' && !text.endsWith('\n') }))
  if (read.state === 'unreadable') throw new Error('decisions.jsonl cannot be read')
  const { decisions, broken, cut } = read.state === 'ok' ? read.value : { decisions: new Map<string, Decision>(), broken: 0, cut: false }
  if (broken) log(`decisions: ${broken} lines could not be read and are left out`)
  // A line half written before a power cut must not take the next one with it.
  if (cut) appendFileSync(file, '\n')
  let last = Math.max(0, ...[...decisions.keys()].map((id) => Number(id.slice(1)) || 0))

  const followers = new Set<(open: Decision[]) => void>()
  const answering = new Set<string>()
  let put: { id: string; at: number } | undefined
  const ours: Array<{ agent: string; text: string; at: number }> = []
  const timers = new Set<NodeJS.Timeout>()
  let told = ''
  let stopped = false
  let back: NodeJS.Timeout | undefined

  const save = (d: Decision, why?: string): Decision => {
    const kept = clean(d)
    const before = decisions.get(kept.id)
    appendFileSync(file, `${JSON.stringify(kept)}\n`, { mode: 0o600 })
    decisions.set(kept.id, kept)
    changed?.(kept, before, why)
    return kept
  }

  /** One question has two ids: it is read from the conversation, and a second later from the screen. With nothing written since
   *  the message it is in, what stands there is still that one. */
  const isSame = (agent: ChiefAgent, message: number, screen: string): boolean =>
    agent.state === 'asking' && agent.question !== undefined && (agent.question.id === screen || agent.last <= message)

  type Standing = 'waits' | 'away' | 'typed' | 'moved_on' | 'left'
  /** Whether the agent still waits for an answer to its message. `left`: its question went from the screen and no answer has been read. */
  const standing = (agent: ChiefAgent | undefined, message: number, screen?: string): Standing => {
    if (!agent || agent.state === 'stopped') return 'away'
    if (agent.state === 'gone') return 'moved_on'
    if (agent.person > message) return 'typed'
    if (agent.answered > message) return 'moved_on'
    if (screen !== undefined && !isSame(agent, message, screen)) return 'left'
    return 'waits'
  }
  const waits = (d: Decision): boolean => d.how === undefined
    && (answering.has(d.id) || standing(reader.agent(d.agent), d.message, d.screen) === 'waits')

  const open = (): Decision[] => [...decisions.values()].filter(waits).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0)).slice(0, MOST_OPEN)

  const tell = (): void => {
    if (stopped) return
    const list = open()
    const now = list.map((d) => d.id).join()
    if (now === told) return
    told = now
    for (const changed of followers) changed(list)
  }

  const after = (ms: number, run: () => void): void => {
    const timer = setTimeout(() => { timers.delete(timer); run() }, ms)
    timers.add(timer)
  }

  /** Brings back the put off whose time has come, and waits for the next. */
  const bringBack = (): void => {
    clearTimeout(back)
    if (stopped) return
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
      id: `d${++last}`, t: new Date(now()).toISOString(), kind: decision.kind, agent: decision.agent, machine: agent?.machine ?? '',
      message: decision.message, ...(decision.also?.length && { also: decision.also }),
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
    if (!d || !isOpen(d) || answering.has(id) || stopped) return
    const still = d.also?.filter((side) => ['waits', 'away'].includes(standing(reader.agent(side.agent), side.message)))
    const agent = reader.agent(d.agent)
    const now_ = standing(agent, d.message, d.screen)
    if (now_ === 'waits' || now_ === 'away') {
      const since = Date.parse(agent?.at ?? d.t)
      if (now_ === 'away' && now() - since > AWAY_MS) return void close(id, 'moved_on', {}, 'its agent has not run for a day')
      if (still && still.length < d.also!.length) {
        const { also: _, ...rest } = d
        save(still.length ? { ...rest, also: still } : rest)
      }
      return
    }
    if (now_ === 'left' && !landed) return after(ANSWER_LANDS_MS, () => { queue(id, true) })
    const words = now_ === 'typed' ? (await reader.read(d.agent, { after: d.message, limit: 50 })).find((m) => m.from === 'person')?.text : undefined
    // An answer through Chief may have begun while the words were read.
    if (!isOpen(decisions.get(id)!) || answering.has(id) || stopped) return
    if (words !== undefined && !sentByUs(d.agent, words)) {
      const call = optionOf(d.options, words)
      close(id, 'typed', { words, ...(call !== undefined && { call }) })
    } else {
      close(id, 'moved_on', {}, agent?.state === 'gone' ? 'its agent is gone' : words !== undefined ? 'they gave the agent another order through Chief, and it went on with that'
        : now_ === 'left' ? 'its question went from the screen, with no answer that anyone wrote' : 'another agent answered it')
    }
    // One agent has its answer; the others that asked the same still wait for theirs.
    if (still?.length) {
      const { agent: next, message } = still[0]
      add({ kind: d.kind, agent: next, message, also: still.slice(1), question: d.question, options: d.options, facts: d.facts, spoken: d.spoken, pick: d.pick, why: d.why }, 'the other agent that asked the same has its answer; this one still waits')
    }
  }

  let work: Promise<void> = Promise.resolve()
  const queue = (id: string, landed?: boolean): Promise<void> => work = work.then(() => settle(id, landed)).catch((error) => log(`decisions: one could not be settled: ${errorKind(error)}`))

  const unfollow = reader.follow(({ agent }) => {
    for (const d of decisions.values()) {
      if (d.agent === agent.id && isOpen(d) && d.screen !== undefined && isSame(agent, d.message, d.screen) && agent.question!.id !== d.screen) save({ ...d, screen: agent.question!.id })
    }
    // The light first: what became of it is read and written after.
    tell()
    for (const d of decisions.values()) if (isOpen(d) && (d.agent === agent.id || d.also?.some((side) => side.agent === agent.id))) void queue(d.id)
  })
  // Answered while Chief was not running.
  for (const d of [...decisions.values()]) if (isOpen(d)) void queue(d.id)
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
      const joined = save({ ...d, also: [...d.also ?? [], { agent: side.agent, message: side.message }], spoken })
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
    stop() {
      stopped = true
      unfollow()
      clearTimeout(back)
      for (const timer of timers) clearTimeout(timer)
    },
  }
}
