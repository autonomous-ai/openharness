/**
 * Think: what Chief makes of the agents, and which decisions it brings.
 *
 * The moment an agent finishes, asks, fails or goes in circles, three looks are taken at it on its own (look.ts). When
 * two of them would bring it, it is the person's: Think's session has half a minute to say what no look could see, and
 * then code opens it (bring.ts), whatever the session does. All else is news, which the session hears at most every 30
 * seconds; it keeps the page, closes what was settled, and sees what lies between the agents.
 */
import { join as path } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { atomicWriteJson, jsonObject, readState } from '../../lib/secureState.js'
import type { ChiefAgent, ChiefChange, ChiefMessage, Decision, Log, Reader, Trace } from '../types.js'
import { bring, join, openFor, settles, wordOn, type Word } from './bring.js'
import { isOpen } from './check.js'
import type { Decisions } from './decisions.js'
import { describe, flat, today, tokens } from './describe.js'
import { LOOK_PROMPT, LOOKS, type Answer, type lookAt, type Run } from './look.js'
import { findAgent, handles } from './names.js'
import type { Notes } from './notes.js'
import { freshPage, projects, sectionsOn } from './page.js'
import { SessionFailed, type Reply, type Session } from './session.js'
import { listed, lookRules, lookTitle, stopTitle, wrote } from './watched.js'

const SECOND = 1_000
const MINUTE = 60 * SECOND
/** Two of the three looks make it the person's (99 real moments, 2026-12-29: 40 of 44 caught, 7 of 55 for nothing). */
const AGREE = 2
/** What the session has to say what no look could see, before it is opened without. */
export const CHECK_MS = 30 * SECOND
/** News is told at most once in this time. */
export const NEWS_MS = 30 * SECOND
const LONGEST_WAIT_MS = 5 * MINUTE
const ASK_MS = 4 * MINUTE
/** Tokens the session may think in before it answers. */
export const THINKS = 4_000
export const BATCH_TOKENS = 60_000
/** Past this many at once the model starts to skip some. The rest are told next time. */
const BATCH_AGENTS = 12
/** What is kept of one agent until it is told: how it ended matters, each step to it does not. */
const KEEP = 80
/** At the start, an agent that changed this lately is read. */
const RECENT_MS = 24 * 60 * MINUTE
/** One that stopped this long ago, with nobody answering its last words, is looked at a second time. */
const LYING_MS = 30 * MINUTE
const LYING_EVERY_MS = 5 * MINUTE
/** The same call this often among its last ones is worth a look, and again at twice as often. */
export const CIRCLE = 8
const CIRCLE_AMONG = 30
const READ_FILE = 'read.json'

const TO_BRING = 'TO BRING. At least two of three looks at each of these say that the person must decide, and that is settled. Say only what no look could see.'
const NEWS = 'NEWS, one part for each agent:'
const LYING = 'It was looked at when it stopped, and left alone. Nothing is new since, and nobody has answered. Nearly all such agents are simply done and need nothing. '
  + 'Bring it only if its work is not finished and nothing will start it again: it waits for something that should have come by now, said it would go on and did not, or stopped for a go-ahead.'

export interface Think {
  /** The session is a new one: it is told the page and the rules again. */
  fresh(): void
  /** Waits for the looks under way, then tells the session all there is: what the replay calls by its own clock. */
  turn(): Promise<Turned | undefined>
  close(): Promise<void>
}

/** What came of a turn: the looks since the last one, what the session was told and what it wrote. */
export interface Turned { looks: Array<{ agent: string; answers: Answer[] }>; batch: string; reply: string }

export interface ThinkOptions {
  /** Chief's own for this account. */
  folder: string
  reader: Reader
  decisions: Decisions
  notes: Notes
  session: Session
  /** Three looks at the text of one agent: `lookAt` with the model. */
  look: (text: string, options: Parameters<typeof lookAt>[2]) => ReturnType<typeof lookAt>
  log: Log
  /** Every step, whole, for whoever watches. It takes no time of Chief's. */
  trace?: Trace
  now?: () => number
  /** False: it tells the session only when `turn` is called. */
  timed?: boolean
}

interface News {
  messages: ChiefMessage[]
  /** It has something to tell. News of an agent at work waits until it stops. */
  due: boolean
}

/** The looks at one agent: under way, or what they made of it. */
interface Looked {
  agent: ChiefAgent
  /** What the looks were shown, by number. */
  shown: Set<number>
  /** The message of its own that shows the choice. */
  message: number
  /** `circle`: it is at work and goes in circles. `again`: half an hour after it stopped, with nothing new. */
  why: 'stopped' | 'circle' | 'again'
  stop: AbortController
  done: Promise<void>
  answers?: Answer[]
  /** Opens it when the session has said nothing in time. */
  timer?: NodeJS.Timeout
  /** Told to the session. */
  told?: boolean
  /** Opened, held back, or overtaken by what came after. */
  over?: boolean
  /** Which of the three looks each answer is, from 1. */
  numbers?: number[]
  /** Its step for whoever watches, and the rules on it. */
  step?: string
  code: string[]
}

/** How far each agent was told, so a restart brings nothing twice. */
interface Read { read: Record<string, number>; lying: Record<string, number> }

/** The call made most among these, and how often. */
export function most(calls: string[]): { times: number; call: string } {
  const count = new Map<string, number>()
  let best = { times: 0, call: '' }
  for (const call of calls) {
    const times = (count.get(call) ?? 0) + 1
    count.set(call, times)
    if (times > best.times) best = { times, call }
  }
  return best
}

const rest = (ms: number, signal: AbortSignal) => new Promise<void>((done) => {
  const timer = setTimeout(done, ms)
  signal.addEventListener('abort', () => { clearTimeout(timer); done() }, { once: true })
})

const would = (l: Looked) => l.answers?.filter((a) => a.bring) ?? []
/** It is the person's. A second look was silent once, so all of it must agree. */
const agreed = (l: Looked) => would(l).length >= AGREE && (l.why !== 'again' || would(l).length === l.answers!.length)

/** Those that wait on a person come first, then those that failed, then what is newest. */
const rank = (a: ChiefAgent) => (a.state === 'asking' ? 0 : a.state === 'failed' ? 1 : 2)

export function openThink({ folder, reader, decisions, notes, session, look, log, trace = () => '', now = Date.now, timed = true }: ThinkOptions): Think {
  const file = path(folder, READ_FILE)
  const news = new Map<string, News>()
  const looks = new Map<string, Looked>()
  /** What each agent looked like when it was last looked at: the same again is not news. */
  const marks = new Map<string, string>()
  const circles = new Map<string, { calls: string[]; told: number }>()
  /** Answers given at the keyboard that the session was asked to put to an option, once each. */
  const asked = new Set<string>()
  /** The step in which each agent stopped last: what is made of it comes from there. */
  const stops = new Map<string, string>()
  const kept = readState(file, 'cache', (text): Read => {
    const { read, lying } = jsonObject(text)
    const map = (v: unknown) => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter((e): e is [string, number] => Number.isInteger(e[1])))
    return { read: map(read), lying: map(lying) }
  })
  const seen: Read = kept.state === 'ok' ? kept.value : { read: {}, lying: {} }
  const stop = new AbortController()
  const desk = { reader, decisions, now }
  /** For `turn`: the looks taken since it was last called. */
  let landed: Turned['looks'] = []
  let isFresh = true
  let toldRules = ''
  let running: Promise<unknown> | undefined
  let timer: NodeJS.Timeout | undefined
  let failures = 0
  let lastNews = -Infinity

  const hold = (id: string): News => {
    const had = news.get(id) ?? { messages: [], due: false }
    news.set(id, had)
    return had
  }
  const nameOf = (a: ChiefAgent) => handles(reader.agents()).get(a.id) ?? a.name
  const from = (...steps: Array<string | undefined>) => ({ from: steps.filter((s): s is string => !!s) })
  const mark = (a: ChiefAgent) => `${a.last} ${a.state} ${a.question?.id ?? ''}`
  const save = () => atomicWriteJson(file, seen, 'cache', { mode: 0o600 })

  /** Whether it goes in circles in a way nobody was told yet. A word to it starts the count again. */
  const circling = (id: string, messages: ChiefMessage[]): boolean => {
    let c = circles.get(id) ?? { calls: [], told: 0 }
    for (const m of messages) {
      if (m.from === 'person' || m.from === 'other') c = { calls: [], told: 0 }
      else if (m.from === 'tool') c.calls = [...c.calls, m.text].slice(-CIRCLE_AMONG)
    }
    circles.set(id, c)
    const { times } = most(c.calls)
    if (times < CIRCLE / 2) c.told = 0
    if (times < CIRCLE || times < c.told * 2) return false
    c.told = times
    return true
  }
  const circleOf = (id: string) => {
    const circle = most(circles.get(id)?.calls ?? [])
    return circle.times >= CIRCLE ? circle : undefined
  }

  // --- The looks ---

  /** What was made of it before no longer holds. */
  const drop = (id: string) => {
    const l = looks.get(id)
    if (!l) return
    if (l.step && l.answers && agreed(l) && !l.over) trace({ id: l.step, code: [...l.code, 'Not opened after all: the agent wrote or was spoken to since, so what the looks made of it no longer holds.'] })
    l.over = true
    l.stop.abort()
    clearTimeout(l.timer)
    looks.delete(id)
  }

  /** An agent has news worth a look or a word: the first step of all that comes of it. */
  const stopped = (agent: ChiefAgent, messages: ChiefMessage[], isLooked: boolean, circle?: { times: number; call: string }, ...before: string[]) => {
    stops.set(agent.id, trace({
      kind: 'message', title: stopTitle(agent, nameOf(agent), messages, circle?.times), agent: agent.id, in: wrote(messages),
      code: [...before, ...(circle ? [`It is still at work, and made this call ${circle.times} times of late: ${flat(circle.call, 300)}`] : []),
        isLooked ? 'It is looked at on its own now, three times side by side.'
          : agent.state === 'stopped' ? 'It is closed and can take no answer, so it is not looked at: it is news for the page.' : 'It has had its answer already, so it is not looked at: it is news for the page.'],
    }))
  }

  /** Told before a restart, or a day old: an agent of another computer is heard of only once that answers. */
  const isOld = (a: ChiefAgent) => Date.parse(a.at) < now() - RECENT_MS || (a.last <= (seen.read[a.id] ?? 0) && a.state !== 'asking')

  const take = ({ agent, messages, ended, older }: ChiefChange) => {
    const { id } = agent
    // What was written long before comes in behind: it is there to be read, and is no news.
    if (older) return
    if (agent.state === 'gone') {
      drop(id)
      for (const map of [news, marks, circles, stops]) map.delete(id)
      return
    }
    const circle = circling(id, messages)
    const isNew = marks.get(id) !== mark(agent)
    if ((!messages.length && !isNew) || isOld(agent)) return
    const had = hold(id)
    had.messages = [...had.messages, ...messages].slice(-KEEP)
    const isOver = ended || agent.state !== 'working'
    // One in circles writes on while it is looked at: only a word to it, or its end, makes that look old.
    if (looks.get(id)?.why !== 'circle' || isOver || messages.some((m) => m.from === 'person' || m.from === 'other')) drop(id)
    if (circle || (isOver && isNew)) {
      had.due = had.messages.length > 0 || agent.state === 'asking'
      // One that is closed can take no answer, and one that was answered waits for none.
      const isLooked = agent.state !== 'stopped' && agent.last > agent.answered
      stopped(agent, had.messages, isLooked, circle && !isOver ? circleOf(id) : undefined)
      if (isLooked) startLook(agent, circle && !isOver ? 'circle' : 'stopped')
    }
    schedule()
  }

  /** What it was asked before its news began: the person's last words to it, and whoever's came after them. */
  const toldBefore = async (agent: ChiefAgent, first: number): Promise<ChiefMessage[]> => {
    const near = (await reader.read(agent.id, { before: first, limit: 40 })).filter((m) => m.from === 'person' || m.from === 'other')
    const people = near.filter((m) => m.from === 'person').slice(-2)
    if (!people.length && agent.person > 0 && agent.person < first) people.push(...await reader.read(agent.id, { before: agent.person + 1, limit: 1 }))
    const other = near.findLast((m) => m.from === 'other')
    return [...people, ...(other ? [other] : [])].sort((a, b) => a.n - b.n)
  }

  const waitsIn = (id: string) => decisions.all().find((d) => openFor(d, id))
  const rulesText = () => notes.rules().map((r) => `- ${r}`).join('\n')

  /** All that a look is told, and the numbers of the messages in it. */
  const lookText = async (agent: ChiefAgent, messages: ChiefMessage[], again: boolean): Promise<{ text: string; shown: Set<number> }> => {
    const name = handles(reader.agents()).get(agent.id) ?? agent.name
    const told = await toldBefore(agent, messages[0]?.n ?? agent.last + 1)
    const rules = rulesText()
    const page = sectionsOn(freshPage(notes.page(), now()), `${agent.name} ${agent.folder}`)
    const parts = [
      today(now()),
      ...(rules ? [`How the person wants things done, in their own words:\n${rules}`] : []),
      ...(page ? [`What is known of this work:\n${page}`] : []),
      describe(agent, name, { news: messages, told, circle: circleOf(agent.id), waits: waitsIn(agent.id), now: now() }),
      ...(again ? [LYING] : []),
    ]
    return { text: parts.join('\n\n'), shown: new Set([...told, ...messages].map((m) => m.n)) }
  }

  const startLook = (agent: ChiefAgent, why: Looked['why']) => {
    const l: Looked = { agent, message: agent.last, shown: new Set(), why, stop: new AbortController(), done: Promise.resolve(), code: [] }
    const signal = AbortSignal.any([l.stop.signal, stop.signal])
    looks.set(agent.id, l)
    marks.set(agent.id, mark(agent))
    l.done = (async () => {
      const began = Date.now()
      const name = nameOf(agent)
      for (let tries = 0; ; tries++) {
        const messages = why === 'again' ? (await reader.read(agent.id, { limit: 10 })).filter((m) => m.from === 'agent').slice(-1) : [...news.get(agent.id)?.messages ?? []]
        const { text, shown } = await lookText(agent, messages, why === 'again')
        if (signal.aborted) return
        l.step = trace({ kind: 'look', title: `Looking at ${name}${why === 'again' ? ' a second time' : ''}`, agent: agent.id, ...from(stops.get(agent.id), l.step), in: text, prompt: LOOK_PROMPT })
        const since = Date.now()
        const { answers, failed, runs } = await look(text, { first: agent.state === 'asking', signal })
        const took = { id: l.step, ms: Date.now() - since, runs }
        if (signal.aborted) {
          trace({ ...took, title: `Stopped looking at ${name}`, code: [stop.signal.aborted ? 'Chief stopped.' : 'The agent wrote or was spoken to in the meantime: it is looked at anew when it stops again.'] })
          return
        }
        if (failed.length) log(`[chief] look: ${failed.length} of ${LOOKS} gave no answer (${[...new Set(failed)].join(', ')})`)
        const yes = answers.filter((a) => a.bring).length
        l.code = lookRules({ would: yes, of: answers.length, failed, again: why === 'again', need: AGREE })
        const wait = Math.min(5 * SECOND * 2 ** tries, LONGEST_WAIT_MS)
        // The replay has no time of its own to wait in: it asks twice.
        const isDone = answers.length > 0 || (!timed && tries > 0)
        if (!answers.length) l.code.push(isDone ? 'No look gave an answer: it is told to Think as news.' : `No look gave an answer: it is looked at again in ${wait / SECOND} seconds.`)
        trace({ ...took, title: lookTitle(name, yes, answers.length), code: l.code })
        if (isDone) {
          l.answers = answers
          l.numbers = runs.flatMap((r, i) => (r.failed ? [] : [i + 1]))
          l.shown = shown
          // In its own words where it has some: a call or a notice may come after them.
          if (why !== 'circle') l.message = messages.findLast((m) => m.from === 'agent' && m.n > agent.answered)?.n ?? agent.last
          break
        }
        if (timed) await rest(wait, signal)
        if (signal.aborted) return
      }
      log(`[chief] look: ${would(l).length} of ${l.answers.length} would bring it${why === 'again' ? ', at the second look' : ''}, after ${((Date.now() - began) / SECOND).toFixed(1)} s`)
      land(l)
    })().catch((error: unknown) => {
      if (signal.aborted) return
      log(`[chief] look: it broke off (${errorKind(error)})`)
      trace({ kind: 'fault', title: `The look at ${nameOf(agent)} broke off (${errorKind(error)})`, agent: agent.id, ...from(l.step) })
    })
  }

  const land = (l: Looked) => {
    landed.push({ agent: l.agent.id, answers: l.answers! })
    if (agreed(l)) { if (timed) l.timer = setTimeout(() => void settle(l, { is: 'bring' }, `Think had nothing to say of it in ${CHECK_MS / SECOND} seconds, so it opens without.`), CHECK_MS) } else if (l.why === 'again') looks.delete(l.agent.id)
    if (l.why === 'again') {
      seen.lying[l.agent.id] = l.agent.last
      save()
    }
    schedule()
  }

  /** The decision open for the agent called [name]: opened now, when it is one of those the looks would bring too. */
  const openOf = async (name: string, think?: string): Promise<Decision | undefined> => {
    const found = findAgent(reader.agents(), name)
    if (!found.ok) return undefined
    const { id } = found.agent
    const l = looks.get(id)
    if (l?.answers && agreed(l)) await settle(l, { is: 'bring' }, 'Think says another agent waits on the same choice, so this one opens first.', think)
    return waitsIn(id)
  }

  /**
   * What becomes of one the looks would bring, once: by the session's word, or without it when it has none. [why]: what
   * the session made of it. [think]: the step of its turn.
   */
  const settle = async (l: Looked, word: Word, why: string, think?: string): Promise<void> => {
    if (l.over) return
    l.over = true
    clearTimeout(l.timer)
    const { agent } = l
    const name = nameOf(agent)
    const it = { agent, name, message: l.message, answers: l.answers!, numbers: l.numbers }
    const code = [`${would(l).length} of ${l.answers!.length} looks would bring it, so it is theirs to decide.`]
    const write = (title: string, decision?: string) => trace({ kind: 'decision', title, agent: agent.id, ...(decision && { decision }), ...from(l.step, think), code })
    try {
      if (word.is === 'same') {
        const d = decisions.get(word.as) ?? await openOf(word.as, think)
        if (d && openFor(d, agent.id)) {
          code.push(`Not opened: the person already has it, as ${d.id}.`)
          return void write(`${name} waits on ${d.id} already: ${d.question}`, d.id)
        }
        if (d && isOpen(d)) {
          const joined = await join(it, d, desk)
          code.push(...joined.code)
          if (joined.decision) {
            log('[chief] think: one more agent waits on an open decision')
            return void write(`${name} waits on ${d.id} too: ${d.question}`, d.id)
          }
        } else code.push(`Think says it is the same as ${flat(word.as, 60)}, but no decision of that is open, so it opens by itself.`)
      } else if (word.is === 'settled') {
        const settled = await settles(word, it, l.shown, desk)
        code.push(settled.code)
        if (settled.ok) {
          log('[chief] think: one held back, settled elsewhere')
          return void write(`Held back for ${name}: it is settled already`)
        }
      } else code.push(why)
      const { decision: d, code: rules } = await bring(it, desk)
      code.push(...rules)
      log(d ? `[chief] think: ${d.id} opened, ${d.kind}` : '[chief] think: one no longer waits, or waits already')
      if (!d) return void write(`Not opened for ${name}: nobody waits for it now, or the person has it already`)
      code.push(`They hear: "${d.spoken}"`, `They can answer: ${d.options.join(' / ')}`, `Chief would choose "${d.options[d.pick]}": ${d.why}`)
      write(`Opened ${d.id} for ${name}: ${d.question}`, d.id)
    } catch (error) {
      log(`[chief] think: a decision could not be opened (${errorKind(error)})`)
      trace({ kind: 'fault', title: `The decision of ${name} could not be opened (${errorKind(error)})`, agent: agent.id, ...from(l.step, think), code })
    } finally { if (looks.get(agent.id) === l) looks.delete(agent.id) }
  }

  /** What was written while Chief was not running. */
  const catchUp = async () => {
    for (const agent of reader.agents().sort((a, b) => rank(a) - rank(b) || Date.parse(b.at) - Date.parse(a.at))) {
      if (agent.state === 'gone' || isOld(agent)) continue
      const messages = await reader.read(agent.id, { after: seen.read[agent.id] ?? 0, limit: KEEP })
      const had = hold(agent.id)
      const first = had.messages[0]?.n ?? Infinity
      had.messages = [...messages.filter((m) => m.n < first), ...had.messages].slice(-KEEP)
      if (agent.state === 'working' || looks.has(agent.id)) continue
      had.due = true
      const isLooked = agent.state !== 'stopped' && agent.last > agent.answered
      stopped(agent, had.messages, isLooked, undefined, 'It wrote this while Chief was not running, or before it knew the agent.')
      if (isLooked) startLook(agent, 'stopped')
    }
  }

  /** A second look at those that stopped half an hour ago with nobody answering since: a go-ahead nobody gave, or
   *  something they wait for that never came. */
  const lookAgain = () => {
    const at = now()
    for (const a of reader.agents()) {
      const age = at - Date.parse(a.at)
      if ((a.state === 'idle' || a.state === 'asking' || a.state === 'failed') && a.last > a.answered && age > LYING_MS && age < RECENT_MS
        && seen.lying[a.id] !== a.last && !looks.has(a.id) && !news.get(a.id)?.due && !waitsIn(a.id)) startLook(a, 'again')
    }
  }

  // --- The session ---

  const urgent = () => [...looks.values()].filter((l) => l.answers && agreed(l) && !l.told && !l.over)
  /** Told as news: its looks have landed, or it needed none. */
  const ready = (agents: ChiefAgent[]) => agents.filter((a) => {
    const l = looks.get(a.id)
    return news.get(a.id)?.due && (!l || (l.answers && !agreed(l)))
  }).sort((a, b) => rank(a) - rank(b) || Date.parse(b.at) - Date.parse(a.at))

  const standing = (names: Map<string, string>, reading: Set<string>): string[] => {
    const parts: string[] = []
    const rules = rulesText()
    if (rules !== toldRules || (isFresh && rules)) parts.push(`How the person wants things done, in their own words:\n${rules || 'nothing now'}`)
    toldRules = rules
    const page = freshPage(notes.page(), now())
    parts.push(isFresh ? `The page as it stands:\n${page || 'nothing yet'}` : `Projects on the page: ${projects(page).join(', ') || 'none'}`)
    const name = (d: Decision) => [d.agent, ...(d.also ?? []).map((a) => a.agent)].map((id) => names.get(id) ?? 'an agent that is gone').join(' and ')
    const all = decisions.all()
    parts.push(`Open now, already brought to the person:\n${all.filter(isOpen).map((d) => `- ${d.id}, ${name(d)}: ${d.question}`).join('\n') || 'none'}`)
    const decided = all.filter((d) => (d.how === 'said' || d.how === 'typed') && reading.has(d.agent) && d.outcome === undefined).slice(-12)
    if (decided.length) {
      parts.push(`Decided by the person, for the agents below; what came of it is not written down yet:\n${decided.map((d) => {
        const which = d.how === 'typed' && d.call === undefined && !asked.has(d.id)
        if (which) asked.add(d.id)
        return `- ${d.id}, ${name(d)}: ${d.question} They said: "${flat(d.words || d.options[d.call ?? -1] || 'an answer at the keyboard', 200)}"${which ? `. Which was it, ${d.options.map((o, i) => `${i} ${o}`).join(', ')}? Tell close_decision its call, or nothing if it was none of them` : ''}`
      }).join('\n')}`)
    }
    return parts
  }

  /** What the session is told now: those to bring, and the news when it is time for it. */
  const compose = async (withNews: boolean) => {
    const agents = reader.agents()
    const names = handles(agents)
    const first = urgent().slice(0, BATCH_AGENTS)
    const rest = withNews ? ready(agents).slice(0, BATCH_AGENTS) : []
    if (!first.length && !rest.length) return undefined
    const parts = [today(now()), ...standing(names, new Set([...first.map((l) => l.agent.id), ...rest.map((a) => a.id)]))]
    // What the model could not answer is told again smaller: one agent's words never hold up all the others.
    let room = Math.floor(BATCH_TOKENS / 2 ** Math.min(failures, 3)) - tokens(parts.join('\n\n'))
    const taken: Array<{ agent: ChiefAgent; messages: ChiefMessage[]; look?: Looked }> = []
    /** False when there is no room for it: it waits for the next turn. */
    const add = async (agent: ChiefAgent, heading: string, isFirst: boolean, l?: Looked): Promise<boolean> => {
      const messages = [...news.get(agent.id)?.messages ?? []]
      const told = await toldBefore(agent, messages[0]?.n ?? agent.last + 1)
      const said = l ? would(l) : []
      const parted = [describe(agent, names.get(agent.id) ?? agent.name, { news: messages, told, circle: circleOf(agent.id), waits: waitsIn(agent.id), now: now() })]
      if (l && agreed(l)) parted.push(`The looks: ${said.map((a) => flat(a.why, 200)).join(' / ')}\nThe choice: ${flat(said[0]!.question, 300)} [${said[0]!.options.map((o) => flat(o, 80)).join(' | ')}]`)
      else if (said.length) parted.push(`One look of ${l!.answers!.length} would bring this: ${flat(said[0]!.why, 200)} The choice would be: ${flat(said[0]!.question, 300)} The others would not. It is news, unless you know something they could not see.`)
      const text = parted.join('\n')
      if (taken.length && tokens(text) > room) return false
      room -= tokens(text)
      if (isFirst) parts.push(heading)
      parts.push(text)
      taken.push({ agent, messages, look: l })
      return true
    }
    for (const l of first) if (!await add(l.agent, TO_BRING, l === first[0], l)) break
    const bringing = taken.map((t) => t.look!)
    for (const a of rest) if (!await add(a, NEWS, a === rest[0], looks.get(a.id))) break
    parts.push(bringing.length
      ? `Now, before anything else, one line for each agent under TO BRING, such as\n${bringing.map((l) => `${names.get(l.agent.id)}: bring`).join('\n')}\nThen your tools.`
      : 'Now one short line for each agent: what it did or needs. Then your tools.')
    return { batch: parts.join('\n\n'), taken, bringing, names }
  }

  /** What its tools did in a turn, a step each: the page it wrote, and the decisions it opened, closed or saw the end of. */
  const did = (run: Run | undefined, think: string) => {
    for (const { name, in: given, out } of run?.tools ?? []) {
      let input: Record<string, unknown>
      try { input = JSON.parse(given) as Record<string, unknown> } catch { continue }
      const tool = name.replace(/^.*__/, '')
      const text = (key: string) => (typeof input[key] === 'string' ? input[key] : '')
      const opened = /^Opened as (d[\w-]+)/.exec(out)?.[1]
      const d = decisions.get(opened ?? text('id'))
      const about = d && { decision: d.id, agent: d.agent }
      if (tool === 'write_page' && out === 'Written.') trace({ kind: 'page', title: `Wrote the page: ${text('project')}`, ...from(think), in: [input.lines ?? input.text].flat().join('\n') || '(taken off)' })
      else if (tool === 'open_decision' && d && opened) trace({ kind: 'decision', title: `Opened ${d.id}: ${d.question}`, ...about, ...from(think), code: ['Think opened it itself: the looks at one agent cannot see what lies between two.', `They hear: "${d.spoken}"`] })
      else if (tool === 'close_decision' && d && out === 'Closed.') trace({ kind: 'decision', title: `Closed ${d.id}: ${d.question}`, ...about, ...from(think), code: [input.message === undefined ? `Think says which it was: ${d.options[d.call ?? -1] ?? 'none of the options'}.` : `Settled by ${text('agent')} #${String(input.message)}.`] })
      else if (tool === 'set_outcome' && d && out === 'Kept.') trace({ kind: 'decision', title: `What came of ${d.id}: ${text('outcome')}`, ...about, ...from(think) })
    }
  }

  const once = async (withNews: boolean): Promise<Omit<Turned, 'looks'> | undefined> => {
    const made = await compose(withNews)
    if (!made || stop.signal.aborted) return undefined
    if (withNews) lastNews = now()
    for (const { agent, messages, look: l } of made.taken) {
      // What came while the batch was made is for the next one.
      const upTo = messages.at(-1)?.n ?? 0
      const later = news.get(agent.id)?.messages.filter((m) => m.n > upTo) ?? []
      const newer = looks.get(agent.id) !== l && looks.has(agent.id)
      if (later.length) news.set(agent.id, { messages: later, due: newer })
      else news.delete(agent.id)
      if (l && agreed(l)) l.told = true
      else if (!newer) {
        looks.delete(agent.id)
        marks.set(agent.id, mark(agent))
      }
    }
    const wasFresh = isFresh
    isFresh = false
    const began = Date.now()
    const names = listed(made.taken.map((t) => made.names.get(t.agent.id) ?? t.agent.name))
    const step = trace({ kind: 'think', title: `Thinking about ${names}`, ...from(...made.taken.map((t) => t.look?.step ?? stops.get(t.agent.id))), in: made.batch, prompt: 'think' })
    const code = [
      ...(wasFresh ? ['Its session is new, so it was told the page and the rules again.'] : []),
      ...(failures ? [`It gave no answer ${failures} times before, so it is told less at once.`] : []),
    ]
    // What it writes between its calls, a message at a time: each starts from nothing again.
    const said: string[] = []
    const settling: Promise<void>[] = []
    let silent = ''
    /** Each is opened or held back at its line, while the session goes on with the page. */
    const hear = (text: string, writing = false) => {
      for (const l of made.bringing) {
        const word = l.over ? undefined : wordOn(made.names.get(l.agent.id)!, text, writing)
        if (word) settling.push(settle(l, word, 'Think knows nothing against it.', step))
      }
    }
    const onText = (soFar: string) => {
      if (said.length && soFar.startsWith(said.at(-1)!)) said[said.length - 1] = soFar
      else {
        // The message before this one is whole.
        hear(said.join('\n'))
        said.push(soFar)
      }
      hear(soFar, true)
    }
    try {
      const { text, tokens: held, run } = await session.ask(made.batch, { timeoutMs: ASK_MS, signal: stop.signal, onText }) as Reply & { run?: Run }
      failures = 0
      hear([...said, text].join('\n'))
      silent = 'Think said nothing against it.'
      trace({ id: step, title: `Thought about ${names}`, ms: Date.now() - began, runs: [run ?? { out: said.join('\n') || text, ms: Date.now() - began, tokens: held }], code })
      did(run, step)
      const here = new Set(reader.agents().map((a) => a.id))
      for (const { agent, messages } of made.taken) seen.read[agent.id] = Math.max(messages.at(-1)?.n ?? 0, seen.read[agent.id] ?? 0)
      for (const map of [seen.read, seen.lying]) for (const id of Object.keys(map)) if (!here.has(id)) delete map[id]
      save()
      log(`[chief] think: ${made.taken.length} agents told, ${made.bringing.length} of them to bring, in ${((Date.now() - began) / SECOND).toFixed(1)} s, ${tokens(made.batch)} tokens at most, ${held} held`)
      return { batch: made.batch, reply: said.join('\n') || text }
    } catch (error) {
      failures++
      isFresh ||= wasFresh
      const failed = error instanceof SessionFailed ? error.kind : errorKind(error)
      silent = `Think gave no answer (${failed}), so it opens without.`
      trace({
        id: step, title: `Think gave no answer about ${names}`, ms: Date.now() - began, runs: [{ out: said.join('\n'), ms: Date.now() - began, ...(error as { run?: Run }).run, failed }],
        code: [...code, 'It is told all of this again later, and less at once.'],
      })
      for (const { agent, messages } of made.taken) news.set(agent.id, { messages: [...messages, ...(news.get(agent.id)?.messages ?? [])].slice(-KEEP), due: true })
      throw error
    } finally {
      // Whatever became of the session, what two looks would bring is brought.
      if (!stop.signal.aborted) for (const l of made.bringing) settling.push(settle(l, { is: 'bring' }, silent, step))
      await Promise.all(settling)
    }
  }

  const alone = async <T>(run: () => Promise<T>): Promise<T> => {
    while (running) await running.catch(() => {})
    const mine = run()
    running = mine
    try { return await mine } finally { running = undefined }
  }

  const schedule = () => {
    if (!timed || stop.signal.aborted || running) return
    const isUrgent = urgent().length > 0
    if (!isUrgent && !ready(reader.agents()).length) return
    const newsAt = lastNews + NEWS_MS
    const wait = failures ? Math.min(NEWS_MS * 2 ** failures, LONGEST_WAIT_MS) : isUrgent ? 0 : newsAt - now()
    clearTimeout(timer)
    timer = setTimeout(() => {
      alone(() => once(now() >= newsAt || failures > 0)).catch((error: unknown) => {
        if (!stop.signal.aborted) log(`[chief] think: no answer (${error instanceof SessionFailed ? error.kind : errorKind(error)}), told again later`)
      }).finally(schedule)
    }, Math.max(0, wait))
  }

  const unfollow = reader.follow(take)
  const again = timed ? setInterval(lookAgain, LYING_EVERY_MS) : undefined
  if (timed) void catchUp().catch((error: unknown) => log(`[chief] think: what was written before could not be read (${errorKind(error)})`)).finally(schedule)

  return {
    fresh: () => { isFresh = true },
    async turn() {
      lookAgain()
      await Promise.all([...looks.values()].map((l) => l.done))
      const taken = landed
      landed = []
      const batches: string[] = [], replies: string[] = []
      for (let told = await alone(() => once(true)); told; told = await alone(() => once(true))) {
        batches.push(told.batch)
        replies.push(told.reply)
      }
      return batches.length || taken.length ? { looks: taken, batch: batches.join('\n\n'), reply: replies.join('\n') } : undefined
    },
    close: async () => {
      stop.abort()
      unfollow()
      clearInterval(again)
      clearTimeout(timer)
      for (const l of looks.values()) clearTimeout(l.timer)
      await Promise.all([running?.catch(() => {}), ...[...looks.values()].map((l) => l.done)])
    },
  }
}
