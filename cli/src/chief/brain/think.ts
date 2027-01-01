/**
 * Think: what Chief makes of the agents, and which decisions it brings.
 *
 * The moment an agent finishes, asks or fails, three looks are taken at it on its own (look.ts), and at
 * each message in which it asks something while it works on. When
 * two of them would bring it, it is the person's. What no look could see is checked (unseen.ts): that the same choice is
 * open for another agent, or that a message elsewhere settles it. Code opens it then (bring.ts), and at once when all
 * three would: found covered after that, it goes again by itself. It waits until it is answered or moot, and a later word to
 * the agent is neither by itself: that is asked of the model (still.ts). The session never stands in the way of any of this. It
 * hears all of it as news, at most every 30 seconds, keeps the page, closes what was settled, and sees what lies between
 * the agents.
 */
import { join as path } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { atomicWriteJson, jsonObject, readState } from '../../lib/secureState.js'
import { sawOf } from '../shared/saw.js'
import type { ChiefAgent, ChiefChange, ChiefMessage, ChiefState, Decision, Log, Reader, Trace } from '../types.js'
import { bring, join, openFor, settles, type SaidBy, type Seen } from './bring.js'
import { openBetter, type OwnAsk, type Proposes, type Recall } from './better.js'
import { alike, isBreach, isIdea, isOpen } from './check.js'
import type { Decisions, NewDecision } from './decisions.js'
import { describe, flat, LEFT_OUT, shown, today, tokens } from './describe.js'
import { openHolds, type Holds, type Over } from './holds.js'
import { CHECK_PROMPT, LOOK_PROMPT, LOOKS, NUMBERS, STILL_PROMPT, UNLIKE_PROMPT, type Answer, type Asking, type Run } from './look.js'
import { openLookBook, type KeptLook } from './lookBook.js'
import { handles, yourComputer } from './names.js'
import type { Notes } from './notes.js'
import { freshPage, noMoreIn, sectionsOf, sectionsOn, stamp, type Section } from './page.js'
import { openPassing } from './passing.js'
import { failureOf, untilFree, whenHeld } from './reason.js'
import { SessionFailed, type Session } from './session.js'
import { checkText, hadToCheck, openMemory, readCover, type Cover } from './unseen.js'
import { languageOf, plain, tongueOf, type Tongue } from './heard.js'
import { theirTongue } from './sound.js'
import { asks, asksNoMore, closedBy, deadline, namedTime, PART, plan, readStill, settledItself, stillText, writtenSince } from './still.js'
import { leaveSaid } from './speech.js'
import { restriction } from './talk/warning.js'
import { LEAVE } from '../shared/words.js'
import { lastingIn, lastingOf } from './lasting.js'
import { askedAgain, askedToo, askedWith, isNoMore, isNoMoreHere, LATELY_MS, optionSaid, sameOption, sameWays, wasAnswered } from './too.js'
import { oneMatter } from './oneMatter.js'
import { areIts, firstSaid, mayBeSame, readUnlike, takenFor, unlikeText, type Taken, type Unlike } from './unlike.js'
import type { ToldChief } from './toldChief.js'
import { openWaits } from './waits.js'
import { gist, listed, lookedTitle, lookRules, lookTitle, stopTitle, wrote } from './watched.js'

const SECOND = 1_000
const MINUTE = 60 * SECOND
/** Two of the three looks make it the person's (99 real moments, 2026-12-29: 40 of 44 caught, 7 of 55 for nothing). */
const AGREE = 2
/** One that works on is told of this long after it wrote something. Some wrote for five hours without a stop, and the page still said what
 *  had been so before (2026-12-29). */
const WORKS_ON_MS = 10 * MINUTE
/** Try a gap in the next round, even if nothing new is written. */
const GAP_WAIT_MS = 10 * MINUTE
/** News is told at most once in this time. */
export const NEWS_MS = 30 * SECOND
const LONGEST_WAIT_MS = 5 * MINUTE
/** At 25 tokens a second what it may think takes three minutes, and its tools as long again. A talk stops it at any moment. */
const ASK_MS = 15 * MINUTE
/** Tokens the session may think in before it answers. */
export const THINKS = 4_000
/** What its conversation holds from one round to the next: nothing. The model's server keeps what it has read for 10 to 30 s, and news is told every 30: of 685 rounds of a day each read up to 150,000 tokens
 *  anew for some 2,900 of news, 75 million in all, and the day of the key was over by three (2027-01-01). So each round is told the page, the rules and what is new. */
export const THINK_HOLDS = 0
export const BATCH_TOKENS = 60_000
/** Past this many at once the model starts to skip some. The rest are told next time. */
const BATCH_AGENTS = 12
/** What is kept of one agent until it is told: how it ended matters, each step to it does not. */
const KEEP = 80
/** Of a message that ends a line of the page. */
const OVER_CHARS = 2_000
/** Of the rounds before, each agent's last word is told again for so long, of so many, in so many letters: two that undo each other seldom write in the same half minute. */
const BEFORE_MS = 120 * MINUTE, BEFORE_AGENTS = 12, BEFORE_CHARS = 400
/** At the start, an agent that changed this lately is read. */
const RECENT_MS = 24 * 60 * MINUTE
/** Of what they asked an agent for in that time so many are told again with its news. What is said in three words or less asks for nothing by itself. */
const ASKED_FOR = 12, ASKS_WORDS = 4
/** So much of the shorter of the two is in the other where one agent passes on what another asks. */
const PASSED = 0.5
/** One that stopped this long ago, with nobody answering its last words, is looked at a second time. */
const LYING_MS = 30 * MINUTE
const LYING_EVERY_MS = 5 * MINUTE
/** At a start, what an agent asked this lately may still wait: so many of its messages that ask are looked at. */
const ASKED_MS = 6 * 60 * MINUTE
const ASKED_MOST = 3
/** Words older than this as they come are caught up on: their computer was not heard for a while. Those of one that is heard come within seconds. */
const BEHIND_MS = MINUTE
/** Such an agent is read once its words have stood still for so long, and at last after [STILL_MOST_MS], as one that works on never does. */
const STILL_MS = 2 * SECOND, STILL_MOST_MS = 15 * SECOND
/** So many agents are read at once, whatever happens: 17 that were heard again had 5,047 calls to the models in two minutes (2026-12-31). */
const READ_AT_ONCE = 4
/** So often one message is looked at anew as someone wrote right then: with others that write all the time it would have no end. */
const ANEW_MOST = 3
/** The agents of other computers are known this long after the start (listen/reader.ts). */
export const STARTING_MS = 20 * SECOND
/** An agent the person wrote to this lately is looked at before the others. */
const THEIRS_MS = 2 * 60 * MINUTE
/** So long one more agent's question waits for what they are saying to the same one. */
const ANSWERING_MS = 3 * MINUTE
/** What two of three would bring waits so long for its check: past it, it opens, and the check's answer counts when it comes. */
export const CHECK_WAIT_MS = 10 * SECOND
/** A check that gives no answer is asked once more: two agents asked the same, and stood side by side, as each check between
 *  them had been cut off (2026-12-29). */
const CHECKS = 2
const READ_FILE = 'read.json'

/** So many names of others a look is told at most. */
const OTHERS_NAMED = 40
const LYING = 'It was looked at when it stopped, and left alone. Nothing is new since, and nobody has answered. Nearly all such agents are simply done and need nothing. '
  + 'Bring it only if its work is not finished and nothing will start it again: it waits for something that should have come by now, said it would go on and did not, or stopped for a go-ahead. Then the need is: stands.'

/** [over]: the lines it was told do not hold any more. [named]: those it left out and was told of. */
export interface Round { over: readonly Pick<Over, 'project' | 'line'>[]; named: Set<string> }

export interface Think {
  /** Another computer's lines or its page came. */
  shared(): void
  /** What Chief cannot speak for yet: "nothing needs you" is true only when nothing is behind. */
  behind(): Behind
  /** Whether a decision still waits, right before it is said: asked once more when anything was written since that was last
   *  known, for [ms] at most, and then what is known already counts. */
  stillWaits(id: string, ms: number): Promise<boolean>
  /** Whether somebody may still pick another for it (better.ts). Undefined where none was asked here. */
  isPicking(id: string): boolean | undefined
  /** Waits for the looks under way, then tells the session all there is: what the replay calls by its own clock. */
  turn(): Promise<Turned | undefined>
  round(): Round | undefined
  close(): Promise<void>
}

export interface Behind {
  /** Agents that stopped and no look has come of yet. */
  agents: number
  /** Chief has just started, and may not know every agent yet. */
  starting: boolean
  /** Since when no look gets an answer, ISO: the model is out of reach, or the day is used up. */
  since?: string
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
  /** What it asks the model itself. */
  ask: Asking
  log: Log
  /** Chief's pick for a decision that is open, with the person's own past calls beside it (recall.ts), and that of the model of their own (own.ts).
   *  Without them the look's pick stands. */
  recall?: Recall
  own?: OwnAsk
  /** What the agent itself proposes, which both of them are told (proposes.ts). */
  proposes?: Proposes
  /** Of one the last that was asked has picked, or failed (better.ts). */
  picked?: (id: string) => void
  /** Every step, whole, for whoever watches. It takes no time of Chief's. */
  trace?: Trace
  now?: () => number
  /** The languages they speak with Chief, for what is said of a project aloud. English when left out. */
  tongues?: () => Tongue[]
  /** False: it tells the session only when `turn` is called. */
  timed?: boolean
  /** How long what two looks would bring waits for its check. */
  checkWaitMs?: number
  /** ISO. What was written until then was thought about at another computer of theirs. */
  from?: string
  /** Told as it goes on: everything until then was thought about, ISO. */
  reached?: (to: string) => void
  /** What the person told Chief in talks that are over, for the page. */
  toldChief?: ToldChief
}

interface News {
  messages: ChiefMessage[]
  /** First message left out for want of room, even if newer news has filled the window. */
  gap?: ChiefMessage
  retryAt?: number
  /** Its history is gone. Keep the last window just long enough to finish reading it. */
  gone?: ChiefAgent
  /** It has something to tell. News of an agent at work waits until it stops, or has written of its work for ten minutes. */
  due: boolean
  /** Told until this message while it worked on. They are kept, as the looks at its end read them all. */
  told?: number
}

/** The looks at one message of an agent's: under way, or what they made of it. */
interface Looked {
  agent: ChiefAgent
  /** The message they are about. */
  message: number
  /** `stopped`: its turn ended with it. `asks`: it asks something, and the agent works on, or more was said since. `again`:
   *  half an hour after it stopped, with nothing new. */
  why: 'stopped' | 'asks' | 'again'
  /** The step it comes from, for whoever watches. */
  cause?: string
  /** What the looks were shown, by number, and the newest of it. */
  shown: Set<number>
  upTo?: ChiefMessage
  /** All until then was before them, with none left out for want of room. */
  known?: ChiefMessage
  /** What the person said in it, and their rules; and the language they write to this agent in. */
  theirs?: string
  tongue?: Tongue
  /** The answers so far, and which of the three each is. */
  answers: Answer[]
  numbers: number[]
  /** The message itself, and how its agent stood as it was looked at: Listen changes the agent in place. */
  about?: ChiefMessage
  state: ChiefState
  /** Looks by an earlier prompt have said what they make of it, and count until these land. */
  isKnown?: boolean
  /** The open decision that an earlier prompt brought for this very message. */
  open?: string
  /** All three have landed. */
  isWhole: boolean
  stop: AbortController
  /** Gives its place among those that are read back. */
  free?: () => void
  /** Whether code finds a question in its message, once that is read. */
  isAsk?: boolean
  /** The looks, and what came of them. */
  done: Promise<void>
  /** How often it was taken anew. */
  anew: number
  /** What covers it already, asked as soon as one of them would bring it: with what was open then. */
  check?: { found: Promise<{ cover: Cover; step?: string; code: string[] }>; against: Known }
  /** What tells it from the one they settled that they would take it for, asked at the same time. */
  unlike?: Promise<Told>
  /** Enough of them would bring it: it is being opened, or was. */
  isTheirs: boolean
  /** Opened, held back, or overtaken by what came after. */
  over: boolean
  /** Nothing more comes of it: it can be told as news. */
  isDone: boolean
  /** For the session: what became of one that was not opened. */
  note?: string
  /** Its step for whoever watches, and the rules on it. */
  step?: string
  code: string[]
}

/** What a check was held against: what was open, how much was heard of all agents, and when. */
interface Known { open: Set<string>; heard: number; at: number }

/** What came of that. No [taken]: it looks like none of theirs. No [is]: nothing that can be used was said. */
interface Told { taken?: Taken; is?: Unlike; step?: string; code: string[] }

/** How far each agent was told and looked at, so a restart brings nothing twice. [told]: of one that worked on, how far the page has it: what it
 *  leaves open is looked at once it stops, after a restart as well. */
interface Read { read: Record<string, number>; gaps: Record<string, number>; lying: Record<string, number>; told: Record<string, number>; /** The agents of each project on the page (holds.ts). */ of: Record<string, string[]> }

const rest = (ms: number, signal: AbortSignal) => new Promise<void>((done) => {
  const timer = setTimeout(done, ms)
  signal.addEventListener('abort', () => { clearTimeout(timer); done() }, { once: true })
})

/** Once [work] is over, or [signal] says stop. */
const orStopped = (work: Promise<void>, signal: AbortSignal) => new Promise<void>((done) => {
  const end = () => { signal.removeEventListener('abort', end); done() }
  if (signal.aborted) return done()
  signal.addEventListener('abort', end, { once: true })
  void work.then(end)
})

/** Whether [quote] is in [text], give or take a word the model got wrong. */
function isIn(quote: string, text: string): boolean {
  const words = (of: string) => of.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const [said, all] = [words(quote), new Set(words(text))]
  return said.length > 1 && said.filter((w) => all.has(w)).length / said.length >= 0.8
}

/** What brought a decision, where it was no look at its one message (types.ts `brought`). */
const NO_LOOKS = new Set(['think', 'again', 'them'])

const would = (l: Looked) => l.answers.filter((a) => a.bring)
/** It is the person's. A second look was silent once, so all of it must be there and agree. */
const isTheirs = (l: Looked) => !l.open && would(l).length >= AGREE && (l.why !== 'again' || (l.isWhole && would(l).length === l.answers.length))
/** What the looks make of it is known: two agree, or all three have answered; of a second look, one that says no is enough,
 *  and of what is open by an earlier prompt, one that would still bring it. A look that gave no answer has said neither. */
function isSettled(l: Pick<Looked, 'answers' | 'why' | 'open'>): boolean {
  const yes = would(l as Looked).length, no = l.answers.length - yes
  if (l.open) return yes > 0 || no >= LOOKS
  return l.answers.length >= LOOKS || no >= (l.why === 'again' ? 1 : AGREE) || (l.why !== 'again' && yes >= AGREE)
}

/** Those that wait on a person come first, then those that failed, then what is newest. */
const rank = (a: ChiefAgent) => (a.state === 'asking' ? 0 : a.state === 'failed' ? 1 : 2)
/** At a start: those that ask, then those the person wrote to last, then what is newest. */
const firstAtStart = (a: ChiefAgent, b: ChiefAgent) => Number(b.state === 'asking') - Number(a.state === 'asking') || (Date.parse(b.personAt) || 0) - (Date.parse(a.personAt) || 0) || Date.parse(b.at) - Date.parse(a.at)

export function openThink({ folder, reader, decisions, notes, session, ask, recall, own, proposes, picked, log, trace = () => '', now = Date.now, tongues, timed = true, checkWaitMs = CHECK_WAIT_MS, from: since, reached, toldChief }: ThinkOptions): Think {
  const file = path(folder, READ_FILE)
  const news = new Map<string, News>()
  const looks = new Map<string, Looked>()
  /** What each agent looked like when it was last looked at: the same again is not news. */
  const marks = new Map<string, string>()
  /** Answers given at the keyboard that the session was asked to put to an option, once each. */
  const asked = new Set<string>()
  /** The step in which each agent stopped last: what is made of it comes from there. */
  const stops = new Map<string, string>()
  const memory = openMemory()
  /** What the looks made of each message, over a restart. The replay has none. */
  const book = timed ? openLookBook({ folder, log, now }) : undefined
  const opened = now()
  /** The agents known at the start are being read. */
  let isReading = timed
  /** Since when no look got an answer. */
  let mute: string | undefined
  const kept = readState(file, 'cache', (text): Read => {
    const { read, gaps, lying, told, of } = jsonObject(text)
    const map = <T>(v: unknown, is: (one: unknown) => one is T) => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter((e): e is [string, T] => is(e[1])))
    const isNumber = (one: unknown): one is number => Number.isInteger(one), isNames = (one: unknown): one is string[] => Array.isArray(one) && one.every((id) => typeof id === 'string')
    return { read: map(read, isNumber), gaps: map(gaps, isNumber), lying: map(lying, isNumber), told: map(told, isNumber), of: map(of, isNames) }
  })
  const seen: Read = kept.state === 'ok' ? kept.value : { read: {}, gaps: {}, lying: {}, told: {}, of: {} }
  const stop = new AbortController()
  /** The row of [agent]'s that is open and answered where that is. */
  const atKeyboard = (agent: string): Decision | undefined => decisions.all().find((d) => isOpen(d) && d.isAtKeyboard && d.agent === agent)
  // Keep the agent's exact time even when the looks give it in words, or leave it out.
  const opening = {
    ...decisions,
    add(d: NewDecision) {
      const { app } = reader.agent(d.agent) ?? {}
      // Whatever one in another app leaves to them is answered there: one row says so, however much it asks.
      if (app !== undefined) return atKeyboard(d.agent) ?? decisions.add({ ...d, options: [], pick: -1, isAtKeyboard: true, spoken: leaveSaid([{ who: [nameOf(reader.agent(d.agent)!)], app }], tongueOf(d.spoken)) })
      const look = looks.get(keyOf(d.agent, d.message))
      const message = look?.about
      const hold = look && would(look).find((a) => a.need === 'forbidden')
      const warning = hold && {
        against: restriction(hold.forbidden_by), plan: message && (plan(message.text) ?? message.text),
        action: hold.action, instruction: hold.instruction,
      }
      const at = message && (deadline(message) ?? (hold ? namedTime(message, plan(message.text)) : undefined))
      return decisions.add({ ...d, ...(warning && { warning }), ...(at !== undefined && at > now() && { due: new Date(at).toISOString() }) })
    },
  }
  const desk = { reader, now, decisions: opening }
  /** What is said of each project aloud. The replay has no use for it. */
  const passing = timed ? openPassing({ notes, ask, tongues, trace, log, signal: stop.signal, now }) : undefined
  /** For `turn`: the looks taken since it was last called. */
  const landed: Turned['looks'] = []
  /** The projects in two forms that a round was asked to write as one: no news by themselves any more. */
  const askedOf = new Set<string>()
  /** Of these projects the lines as Think wrote them since: they are one form, also where no line became another by it. */
  const asOne = new Map<string, string>()
  /** The page as it stood before the rounds that were cut off: of what they took off it nobody knows whether Think would have put it back. */
  let cut: Array<Pick<Section, 'project' | 'lines'>> = []
  let round: Round | undefined
  /** What each agent wrote last, of what a round was told. */
  const wroteLast = new Map<string, { name: string; message: ChiefMessage }>()
  let running: Promise<unknown> | undefined
  let timer: NodeJS.Timeout | undefined
  let failures = 0
  let lastNews = -Infinity

  const hold = (id: string): News => {
    const had: News = news.get(id) ?? { messages: [], due: false, ...(seen.told[id] !== undefined && { told: seen.told[id] }) }
    news.set(id, had)
    return had
  }
  const nameOf = (a: ChiefAgent) => handles(reader.agents()).get(a.id) ?? a.name
  const from = (...steps: Array<string | undefined>) => ({ from: steps.filter((s): s is string => !!s) })
  const mark = (a: ChiefAgent) => `${a.last} ${a.state} ${a.question?.id ?? ''}`
  const save = () => atomicWriteJson(file, seen, 'cache', { mode: 0o600 })
  const waits = openWaits({
    reader, decisions, ask, nameOf, trace, log, now, timed, signal: stop.signal,
    isLooking: (id, after, before) => looksAt(id).some((l) => !l.isDone && l.message > after && l.message < before),
  })
  const better = openBetter({ reader, decisions, ask, recall, own, proposes, picked, trace, log, signal: stop.signal })
  /** Whether what the page says still holds. The replay's page is judged as it was written. */
  const holds = timed ? openHolds({ reader, notes, ask, nameOf, of: seen.of, trace, log, now, signal: stop.signal, waits: (id) => { const d = decisions.get(id); return d !== undefined && isOpen(d) }, found: () => schedule() }) : undefined

  // --- The looks ---

  const keyOf = (id: string, message: number) => `${id} ${message}`
  const looksAt = (id: string) => [...looks.values()].filter((l) => l.agent.id === id)

  /** What was made of it before no longer holds. */
  const drop = (l: Looked) => {
    l.over = true
    l.stop.abort()
    if (looks.get(keyOf(l.agent.id, l.message)) === l) looks.delete(keyOf(l.agent.id, l.message))
  }

  /** An agent has news worth a look or a word: the first step of all that comes of it. */
  const stopped = (agent: ChiefAgent, messages: ChiefMessage[], isLooked: boolean, ...before: string[]): string => {
    const step = trace({
      kind: 'message', title: stopTitle(agent, nameOf(agent), messages), agent: agent.id, in: wrote(messages),
      code: [...before,
        isLooked ? 'It is looked at on its own now, three times side by side.'
          : isItsStarters(agent) && agent.last > agent.answered ? `The agent ${agent.startedBy} started it and reads its answer, and the person never wrote to it: it is news for the page, and is looked at in half an hour if nobody answers it.`
          : agent.state === 'stopped' ? 'It is closed and can take no answer, so it is not looked at: it is news for the page.' : 'Someone wrote to it last, so its end is not looked at: it is news for the page.'],
    })
    stops.set(agent.id, step)
    return step
  }

  /** All that [m] asks is asked behind it once more, and that is being looked at. */
  const isAskedBehind = (id: string, m: ChiefMessage, near: ChiefMessage[]): boolean =>
    looksAt(id).some((l) => { const its = l.message > m.n && !l.isDone ? near.find((one) => one.n === l.message) : undefined; return its !== undefined && asksNoMore(its.text, m.text) })

  /** A message that asks something, with the agent at work or more said since. Another agent that started it reads it. */
  const askedIn = (agent: ChiefAgent, m: ChiefMessage) => {
    if (looks.has(keyOf(agent.id, m.n)) || (agent.startedBy && agent.person === 0)) return
    // The words right before a question on its screen are that question, and the look at it reads them.
    if (agent.state === 'asking' && m.n === agent.last - 1) return
    const at = deadline(m)
    if (at !== undefined || plan(m.text)) {
      hold(agent.id).due = true
      if (at !== undefined && at <= now()) return
    }
    const step = trace({
      kind: 'message', title: `${nameOf(agent)} asks${agent.state === 'working' ? ' while it works on' : ''}: ${gist(m.text)}`, agent: agent.id, in: wrote([m]),
      code: ['It may ask the person something, so this message is looked at on its own, three times side by side.'],
    })
    startLook(agent, 'asks', m.n, step)
  }

  /** Told before a restart, or a day old: an agent of another computer is heard of only once that answers. */
  const isOld = (a: ChiefAgent) => Date.parse(a.at) < now() - RECENT_MS || (a.last <= (seen.read[a.id] ?? 0) && a.state !== 'asking')
  /** Those heard of since it started: the first word of an agent says how it was before that, by its own computer's clock. */
  const met = new Set<string>()
  const isElsewhere = (a: ChiefAgent) => since !== undefined && a.at <= since && (a.state !== 'asking' || waitsIn(a.id).length > 0)

  /** Until when everything was thought about: before the first that stopped and was not looked at or told of yet. */
  const upTo = (): string => {
    const waiting = [...looks.values()].filter((l) => !l.isDone && l.why !== 'again').map((l) => l.agent.at)
    for (const { at } of settling.values()) waiting.push(at)
    for (const [id, { due, messages, told = 0, gap }] of news) {
      if (gap) waiting.push(gap.at)
      const agent = reader.agent(id)
      if (due && agent && agent.state !== 'working') waiting.push(messages.find((m) => m.n > told)?.at ?? agent.at)
    }
    return new Date(waiting.length ? Math.min(...waiting.map((at) => Date.parse(at))) - 1 : now()).toISOString()
  }

  /** Another agent started it and reads its answer, and the person never wrote to it: what it leaves open is that one's to
   *  settle first. With nobody answering for half an hour it is looked at all the same. A question on its screen is not
   *  read by anyone, so that is looked at now. */
  const isItsStarters = (a: ChiefAgent) => !!a.startedBy && a.person === 0 && a.state === 'idle'

  /** The screens whose leave to run a command has its row: one each, however often Listen tells it. */
  const leaves = new Set<string>()
  /** Opens the row of what is answered on [agent]'s own [screen] alone, leave to run a command or whatever one in another app asks: said by who
   *  needs it and where, with nothing to choose. */
  const openLeave = (agent: ChiefAgent, { id: screen, text }: NonNullable<ChiefAgent['question']>, messages: ChiefMessage[]) => {
    const key = `${agent.id} ${screen}`
    if (leaves.has(key) || (agent.app !== undefined && atKeyboard(agent.id)) || decisions.all().some((d) => d.isAtKeyboard && d.agent === agent.id && d.screen === screen)) return
    leaves.add(key)
    const tongue = theirTongue(messages.filter((m) => m.from === 'person').map((m) => m.text))
    decisions.add({ kind: 'access', agent: agent.id, message: agent.last, question: agent.app === undefined ? LEAVE : text, options: [], facts: [],
      spoken: leaveSaid([{ who: [nameOf(agent)], ...(agent.app === undefined ? { machine: yourComputer(agent, reader.agents()) } : { app: agent.app }) }], tongue ?? 'en'),
      pick: -1, why: '', isAtKeyboard: true, brought: 'think' })
  }

  /** The last message of each agent that was looked at, the last of its steps or of what it was told, past which the same words may be of something new, and where they last asked back. */
  const lastAsked = new Map<string, ChiefMessage>(), workedAt = new Map<string, number>(), askedBackAt = new Map<string, number>()
  const isWord = (m: ChiefMessage): boolean => m.from === 'person' || m.from === 'other'
  const asksBack = (m: ChiefMessage): boolean => m.from === 'person' && /\?\s*$/.test(m.text)
  /** The message in which [agent] asked already all that [m] asks, where that is being looked at or open, and nothing came between but what they asked back. */
  const askedBefore = (agent: ChiefAgent, m: ChiefMessage): number | undefined => {
    const asked = lastAsked.get(agent.id)
    if (!asked || asked.n >= m.n || (workedAt.get(agent.id) ?? 0) > asked.n) return undefined
    const isWaiting = looksAt(agent.id).some((l) => l.message === asked.n && !l.isDone) || waitsIn(agent.id).some((d) => d.agent === agent.id && d.message === asked.n)
    return isWaiting && asksNoMore(asked.text, m.text, (askedBackAt.get(agent.id) ?? 0) > asked.n) ? asked.n : undefined
  }

  /** The agents whose words are being caught up on: since when, from which message and its time, and what waits until they stand still. */
  const settling = new Map<string, { since: number; first: number; at: string; timer: NodeJS.Timeout }>()
  const stand = (id: string, { n: first, at }: Pick<ChiefMessage, 'n' | 'at'>): void => {
    const had = settling.get(id), since = had?.since ?? Date.now()
    clearTimeout(had?.timer)
    settling.set(id, { since, first: had?.first ?? first, at: had?.at ?? at, timer: setTimeout(() => readOnce(id), Math.max(0, Math.min(STILL_MS, since + STILL_MOST_MS - Date.now()))) })
  }
  /** All that was caught up on of an agent stands there now. What came before the last word to it is over, and is not read. */
  const readOnce = (id: string): void => {
    const { first } = settling.get(id)!, agent = reader.agent(id)
    settling.delete(id)
    if (agent) judge(agent, hold(id).messages.filter((m) => m.n >= first && m.n > agent.answered), agent.state !== 'working', 'It wrote this while its computer was not heard.')
    schedule()
  }

  /** Has [agent] looked at where it stopped, and at what it asks in [messages]. */
  const judge = (agent: ChiefAgent, messages: ChiefMessage[], isOver: boolean, ...before: string[]): void => {
    const { id } = agent, had = hold(id)
    const words = had.messages.findLast((m) => m.from === 'agent' && m.n > agent.answered)?.n ?? agent.last
    const its = isOver && agent.state !== 'asking' ? had.messages.find((m) => m.n === words && m.from === 'agent') : undefined, sameAs = its && askedBefore(agent, its)
    if (isOver && marks.get(id) !== mark(agent)) {
      had.due = had.messages.length > 0 || agent.state === 'asking'
      // One that is closed can take no answer. One that someone wrote to last is at work again, or will be.
      const isLooked = agent.state !== 'stopped' && agent.last > agent.answered && !isItsStarters(agent)
      const isKnownAsk = sameAs !== undefined && isLooked && !agent.question?.isLeave
      const step = stopped(agent, had.messages, isLooked && !isKnownAsk, ...before, ...(isKnownAsk ? [`It asks again what it asked in #${sameAs}, which ${waitsIn(id).length ? 'they have' : 'is being looked at'}: once is enough.`] : []))
      if (isLooked && !agent.question?.isLeave && !isKnownAsk && !looks.has(keyOf(id, words))) startLook(agent, 'stopped', words, step)
      marks.set(id, mark(agent))
    }
    // What one in another app asks on its screen has its row already, and is answered there.
    if (agent.state === 'stopped' || (agent.app !== undefined && agent.state === 'asking' && agent.question?.isLeave)) return
    for (const m of messages.filter((one) => one.from === 'agent' && (asks(one.text) || plan(one.text))).slice(-ASKED_MOST)) if (!isAskedBehind(id, m, had.messages) && askedBefore(agent, m) === undefined) askedIn(agent, m)
  }

  const take = ({ agent, messages, ended, older }: ChiefChange) => {
    const { id } = agent
    memory.hear(id, messages)
    // What was written long before comes in behind: it is there to be read, and is no news.
    if (older) return
    if (agent.state === 'gone') {
      for (const l of looksAt(id)) drop(l)
      const had = news.get(id)
      if (had?.gap) {
        had.gone = agent
        had.due = true
      } else news.delete(id)
      for (const map of [marks, stops]) map.delete(id)
      clearTimeout(settling.get(id)?.timer)
      settling.delete(id)
      memory.forget(id)
      book?.forget(id)
      schedule()
      return
    }
    const isNew = marks.get(id) !== mark(agent)
    const isFirst = !met.has(id)
    met.add(id)
    if ((!messages.length && !isNew) || isOld(agent) || (isFirst && isElsewhere(agent))) return
    const had = hold(id)
    had.messages = [...had.messages, ...messages].slice(-KEEP)
    // Leave to run a command is answered on its computer: its row is code's, and no look reads its screen for it.
    const leave = agent.state === 'asking' && agent.question?.isLeave ? agent.question : undefined
    if (leave) openLeave(agent, leave, had.messages)
    const isOver = ended || agent.state !== 'working'
    const isTold = messages.some((m) => m.from === 'person' || m.from === 'other')
    // A look goes on, whatever is said to its agent meanwhile: that is held against it as it opens (`tookBack`).
    if (agent.state === 'stopped') for (const l of looksAt(id)) if (!l.isDone || (l.isTheirs && !l.over)) drop(l)
    const isBehind = timed && (settling.has(id) || now() - Date.parse(messages.at(-1)?.at ?? agent.at) > BEHIND_MS)
    for (const m of messages) if (m.update || isWord(m)) (asksBack(m) ? askedBackAt : workedAt).set(id, m.n)
    if (isBehind) stand(id, messages[0] ?? { n: agent.last + 1, at: agent.at })
    else judge(agent, messages, isOver)
    // What it writes while it works on for long is news for the page too, with no look: at its end it is looked at with all of it.
    if (had.gap && messages.length) had.due = true
    // Their words in the middle of a round belong to the next one. The agent may
    // already be working again, but the answer must not wait for its next stop.
    if (running && messages.some((m) => m.from === 'person')) had.due = true
    const untold = had.messages.filter((m) => m.n > (had.told ?? 0)), wroteAt = untold.find((m) => m.from === 'agent')?.at
    if (!isOver && !had.due && wroteAt && now() - Date.parse(wroteAt) >= WORKS_ON_MS) {
      had.due = true
      stops.set(id, trace({ kind: 'message', title: `${nameOf(agent)} works on: ${gist(untold.findLast((m) => m.from === 'agent')!.text)}`, agent: id, in: wrote(untold), code: ['It has worked for long without a stop: what it wrote meanwhile is news for the page.'] }))
    }
    if (messages.length) for (const d of decisions.all()) if (openFor(d, id) && !d.isAtKeyboard) waits.weigh(d.id, id, isTold || isOver)
    // Theirs goes before what waits already.
    nextInLine()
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

  /** What they asked it for in the last day, before those: what came of that is what they want to hear of first. */
  const askedFor = async (agent: ChiefAgent, told: ChiefMessage[], first: number): Promise<ChiefMessage[]> => agent.person === 0 ? []
    : (await reader.read(agent.id, { before: told.find((m) => m.from === 'person')?.n ?? first, limit: ASKED_FOR, by: 'person' }))
      .filter((m) => now() - Date.parse(m.at) < RECENT_MS && m.text.trim().split(/\s+/).length >= ASKS_WORDS)

  const waitsIn = (id: string) => decisions.all().filter((d) => openFor(d, id))
  const rulesText = () => notes.rules().map((r) => `- ${r}`).join('\n')

  /** What a look reads: the news that ends in its message, or that message with what was said right before it and all since. */
  const readFor = async ({ agent, message, why }: Looked): Promise<ChiefMessage[]> => {
    if (why === 'again') return (await reader.read(agent.id, { before: message + 1, limit: 1 }))
    const its = news.get(agent.id)?.messages ?? []
    // Much may have been written while it waited for its turn, and only the newest is kept.
    if (why !== 'asks' && !(its[0] && its[0].n > message)) return [...its]
    return [...await reader.read(agent.id, { before: message + 1, limit: 3 }), ...await writtenSince(reader, agent.id, message)]
  }

  /** All that a look is told, and what in it the person said themselves. */
  /** The names of the others, and nothing else of them: a look sees one agent, and took "Harbor, please run it" for a request to the person (2026-12-31). Behind what is known of
   *  its own, so that this stays the same from one look to the next. One that is closed does nothing that is asked of it, so it is none of them. Of many those that its message names come first, then whoever wrote last. */
  const othersAbout = (own: string, message: string): string[] => {
    const agents = reader.agents(), names = handles(agents), said = ` ${plain(message)} `
    const all = agents.filter((one) => one.id !== own && one.state !== 'stopped' && one.state !== 'gone').map((one) => ({ name: flat(names.get(one.id) ?? one.name, 60), at: Date.parse(one.at) || 0 }))
      .map((one) => ({ ...one, isNamed: said.includes(` ${plain(one.name)} `) })).sort((a, b) => Number(b.isNamed) - Number(a.isNamed) || b.at - a.at)
    return all.length ? [`The other agents about, by name: ${all.slice(0, OTHERS_NAMED).map(({ name }) => `"${name}"`).join(', ')}.`] : []
  }

  const lookText = async (l: Looked): Promise<{ text: string; theirs: string; its: string }> => {
    const { agent } = l
    const messages = await readFor(l)
    const name = nameOf(agent)
    const first = messages[0]?.n ?? agent.last + 1
    const told = await toldBefore(agent, first)
    // An unrelated prompt does not lift an earlier restriction. Show the person's words and calls in order.
    const isPlan = messages.some((m) => m.n <= l.message && m.from === 'agent' && plan(m.text))
    if (isPlan && agent.person && first > 1) {
      const recent = await reader.read(agent.id, { before: first, limit: ASKED_FOR, by: 'person' })
      for (const m of recent) if (!told.some((one) => one.n === m.n)) told.push(m)
      told.sort((a, b) => a.n - b.n)
    }
    const calls = isPlan ? decisions.all().filter((d) => (d.agent === agent.id || d.also?.some((side) => side.agent === agent.id)) && (d.how === 'said' || d.how === 'typed'))
      .slice(-ASKED_FOR).map((d) => `${stamp(d.called ?? d.t)} · ${flat(d.question, 200)}: ${flat(d.words ?? d.options[d.call ?? -1] ?? '', 400)}`) : []
    const rules = rulesText()
    const page = sectionsOn(freshPage(notes.page(), now()), `${agent.name} ${agent.folder}`)
    const included = new Set<number>()
    const parts = [
      today(now()),
      ...(rules ? [`How the person wants things done, in their own words:\n${rules}`] : []),
      ...(page ? [`What is known of this work:\n${page}`] : []),
      ...(calls.length ? [`What the person decided for this agent:\n${calls.join('\n')}`] : []),
      describe(agent, name, { news: messages, told, waits: waitsIn(agent.id).filter((d) => d.message !== l.message), judge: l.message, now: now(), included }),
      ...othersAbout(agent.id, messages.find((m) => m.n === l.message)?.text ?? ''),
      ...(l.why === 'again' ? [LYING] : []),
    ]
    const read = [...told, ...messages]
    const text = parts.join('\n\n')
    const isIn = (m: ChiefMessage) => included.has(m.n)
    l.shown = new Set(read.filter(isIn).map((m) => m.n))
    l.upTo = messages.at(-1)
    l.about = messages.find((m) => m.n === l.message)
    l.state = agent.state
    if (l.about?.from === 'agent' && l.message >= (lastAsked.get(agent.id)?.n ?? 0)) lastAsked.set(agent.id, l.about)
    // Whether something settles it that there was no room for is asked once it is open.
    const left = messages.findIndex((m) => m.n > l.message && !isIn(m))
    l.known = messages.at(left < 0 ? -1 : left - 1)
    const said = read.filter((m) => m.from === 'person').map((m) => m.text)
    l.theirs = [rules, ...calls, ...said].join('\n')
    l.tongue = theirTongue(said)
    return { text, theirs: l.theirs, its: read.filter((m) => m.from === 'agent').map((m) => m.text).join('\n') }
  }

  /** Those that wait for a place, and those that have one. */
  const line = new Set<{ l: Looked; go(): void }>()
  const reading = new Set<Looked>()
  /** The person waits for what it says. */
  const isFirst = ({ id }: ChiefAgent): boolean => { const a = reader.agent(id); return a !== undefined && (a.state === 'asking' || now() - (Date.parse(a.personAt) || 0) < THEIRS_MS) }
  const isAhead = (l: Looked): boolean => l.why !== 'again' && isFirst(l.agent)
  /** Who is next: an agent the person waits for, then whose looks began already, then the newest, and of one agent what it asked first; a second look after all others. */
  const placeOf = ({ l }: { l: Looked }): number[] => [Number(l.why === 'again'), -Number(isAhead(l)), -Math.min(1, l.answers.length), -Date.parse((reader.agent(l.agent.id) ?? l.agent).at), l.message]
  const textOf = (l: Looked): string => news.get(l.agent.id)?.messages.find((m) => m.n === l.message)?.text ?? ''
  const isAsk = (l: Looked): boolean => l.why === 'asks' || l.agent.state === 'asking' || (l.isAsk ?? (textOf(l) !== '' && (l.isAsk = asks(textOf(l)))))
  const nextInLine = (): void => {
    for (;;) {
      // The last place is kept for an agent the person waits for: four others may take minutes.
      // And of one agent one at a time: what it writes meanwhile is read with the next. A question does not wait for a report.
      const able = [...line].filter(({ l }) => reading.size < READ_AT_ONCE - Number(!isAhead(l)) && ![...reading].some((one) => one.agent.id === l.agent.id && one.why !== 'again' && (isAsk(one) || !isAsk(l))))
      if (!able.length) return
      const next = able.reduce((a, b) => { const [x, y] = [placeOf(a), placeOf(b)]; return (x.map((n, i) => n - y[i]!).find((n) => n) ?? 0) <= 0 ? a : b })
      line.delete(next)
      reading.add(next.l)
      next.l.free = () => { next.l.free = undefined; reading.delete(next.l); nextInLine() }
      next.go()
    }
  }
  /** Resolves once [l] has a place, or nobody wants it any more. It keeps the one it has until its looks are done. */
  const inLine = (l: Looked, signal: AbortSignal) => l.free ? undefined : new Promise<void>((done) => {
    const mine = { l, go: done }
    signal.addEventListener('abort', () => { line.delete(mine); done() }, { once: true })
    line.add(mine)
    // Known now, while its text is at hand: that goes as more is written.
    isAsk(l)
    // Of one agent only its newest words and three others wait to be read at all, however fast it writes: those that ask something, then the newest.
    const its = [...line].map((one) => one.l).filter((one) => one.agent.id === l.agent.id && one.why !== 'again' && !one.open && !one.step && !one.anew).sort((a, b) => b.message - a.message)
    const last = its.find((one) => one.why === 'stopped')
    for (const old of its.filter((one) => one !== last).sort((a, b) => Number(isAsk(b)) - Number(isAsk(a))).slice(ASKED_MOST)) {
      trace({ kind: 'look', title: `${nameOf(l.agent)} asks more than Chief reads: ${gist(textOf(old)) || `#${old.message}`}`, agent: l.agent.id, ...from(old.cause), code: [`${ASKED_MOST} newer ones of it wait to be looked at, so this one is not.`] })
      drop(old)
    }
    nextInLine()
  })

  const startLook = (agent: ChiefAgent, why: Looked['why'], message: number, cause?: string, anew = 0) => {
    const l: Looked = {
      agent, message, why, cause, anew, shown: new Set(), answers: [], numbers: [], isWhole: false, state: agent.state, stop: new AbortController(), done: Promise.resolve(), isTheirs: false, over: false, isDone: false, code: [],
    }
    const signal = AbortSignal.any([l.stop.signal, stop.signal])
    looks.set(keyOf(agent.id, message), l)
    l.done = lookAtIt(l, signal).catch((error: unknown) => {
      if (signal.aborted) return
      log(`[chief] look: it broke off (${errorKind(error)})`)
      trace({ kind: 'fault', title: `The look at ${nameOf(agent)} broke off (${errorKind(error)})`, agent: agent.id, ...from(l.step) })
    }).finally(() => {
      l.free?.()
      l.isDone = true
      // Of one that asked in passing there is nothing to tell, unless a look would have brought it.
      if (l.why === 'asks' && !l.note && (l.isTheirs || !would(l).length) && looks.get(keyOf(agent.id, message)) === l) looks.delete(keyOf(agent.id, message))
      if (!signal.aborted) reached?.(upTo())
      schedule()
    })
  }

  /** Someone wrote to its agent since [read], so [l] is taken anew with that: false where nobody did, or where that was done often enough. */
  const lookAnew = (l: Looked, read = l.upTo): boolean => {
    const agent = reader.agent(l.agent.id)
    if (!agent || agent.answered <= (read?.n ?? l.message) || l.anew >= ANEW_MOST) return false
    drop(l)
    startLook(agent, 'asks', l.message, l.cause, l.anew + 1)
    return true
  }

  /** What the looks made of this message before Chief started again, as long as nobody wrote to its agent since. */
  const before = async ({ agent, message, why, anew }: Looked): Promise<KeptLook | undefined> => {
    if (!book || anew || (why !== 'stopped' && why !== 'asks')) return undefined
    const { id, answered, state } = agent
    const about = (await reader.read(id, { before: message + 1, limit: 1 })).find((m) => m.n === message)
    const had = about && book.find(id, sawOf(about))
    if (!had || (why === 'stopped' && had.state !== state)) return undefined
    const [word] = answered > message ? await reader.read(id, { before: answered + 1, limit: 1 }) : []
    return word && word.at > had.upTo ? undefined : had
  }

  /** Open, and brought by another text of the looks than this one: it is read anew, as what was mended in the text may be just what brought it.
   *  Not what no look at its one message sees: what Think opened itself, what two agents wait on, what a second look brought,
   *  where the first had said no as well. Nor what the person put off themselves, or has on the agent's own screen. One from before that was
   *  written down is read anew: where it still waits, a second look brings it again. */
  const isOthers = (d: Decision): boolean => isOpen(d) && d.how === undefined && d.brought !== ask.by && !NO_LOOKS.has(d.brought ?? '') && !d.also?.length && reader.agent(d.agent)?.state !== 'asking'
  /** It was read anew. A single look that would still bring it is enough for it to stay. */
  const readAnew = (l: Looked): void => {
    const d = decisions.get(l.open!)
    l.isTheirs = l.over = true
    if (!d || d.how !== undefined) return
    if (would(l).length) return void decisions.better(d.id, { brought: ask.by })
    if (decisions.busy(d.id) || l.answers.length < LOOKS) return
    const { why } = l.answers[0]!
    // A second look may have been what brought it: the next one is taken, though its agent wrote nothing since, and may bring it again.
    decisions.better(d.id, { brought: 'back' })
    delete seen.lying[l.agent.id]
    decisions.close(d.id, 'moved_on', { outcome: flat(`Read anew, and not theirs to decide: ${why}`, 400) })
    trace({ kind: 'decision', title: `Taken back: ${d.question}`, agent: l.agent.id, decision: d.id, ...from(l.step), code: [`An earlier text of the looks brought it, and none of ${l.answers.length} by this one would: ${why}`] })
    log(`[chief] think: ${d.id} taken back, read anew`)
  }

  /** Written down for the next start: what all three made of it, and what became of it. */
  const keep = (l: Looked): void => {
    if (!book || !l.about || !l.upTo || !isSettled(l) || l.why === 'again') return
    book.put(l.agent.id, { saw: sawOf(l.about), upTo: l.upTo.at, state: l.state, answers: l.answers, numbers: l.numbers, ...(l.note && { note: l.note }), by: ask.by, ...(l.step && { step: l.step }), at: new Date(now()).toISOString() })
  }

  /** Those looks hold: none is taken. What they would bring is open or was held back by now, or it opens here. */
  const takeOver = async (l: Looked, had: KeptLook, signal: AbortSignal): Promise<void> => {
    const { agent } = l
    l.answers = had.answers
    l.numbers = had.numbers
    l.isWhole = true
    const yes = would(l).length
    const isThere = had.note !== undefined || decisions.all().some((d) => [d, ...d.also ?? []].some((side) => side.agent === agent.id && side.message === l.message))
    l.code = [`Nobody wrote to it since these looks were taken, ${stamp(had.at)}, before Chief started again. They hold, and no new ones are taken.`, ...lookRules({ would: yes, of: had.answers.length, failed: [], again: false, need: AGREE })]
    l.step = trace({ kind: 'look', title: `${lookTitle(nameOf(agent), yes, had.answers.length)}, before the restart`, agent: agent.id, ...from(l.cause ?? stops.get(agent.id), had.step), code: l.code })
    if (!isTheirs(l)) return
    if (isThere) {
      l.isTheirs = l.over = true
      l.note = had.note
      return
    }
    await lookText(l)
    if (signal.aborted) return
    // They may be of a Chief that did not hold them to one matter yet.
    l.answers = l.answers.map((answer) => (answer.bring ? oneMatter(answer, l.about?.text ?? '') : answer))
    // They read no further than that: what came since is held against them as it opens.
    if (l.upTo && l.upTo.at > had.upTo) l.upTo = l.known = l.about
    await theirs(l, signal)
    keep(l)
  }

  const lookAtIt = async (l: Looked, signal: AbortSignal): Promise<void> => {
    const { agent, why } = l
    const began = Date.now()
    const name = nameOf(agent)
    const had = await before(l)
    if (signal.aborted) return
    l.open = why !== 'again' ? decisions.all().find((d) => d.agent === agent.id && d.message === l.message && isOthers(d))?.id : undefined
    if (had?.by === ask.by && !l.open) return takeOver(l, had, signal)
    l.isKnown = had !== undefined || l.open !== undefined
    let opening: Promise<void> | undefined
    /** How often some gave no answer. */
    let tries = 0
    for (let isStart = true; ; isStart = false) {
      await inLine(l, signal)
      if (signal.aborted) return
      const { text, theirs: said, its } = await lookText(l)
      if (signal.aborted) return
      const doubts: string[] = []
      /** Nothing that is still to come changes anything: what runs on is stopped. */
      const enough = new AbortController()
      l.step = trace({ kind: 'look', title: `Looking at ${name}${why === 'again' ? ' a second time' : ''}`, agent: agent.id, ...from(l.cause ?? stops.get(agent.id), l.step), in: text, prompt: LOOK_PROMPT })
      const since = Date.now(), answered = l.answers.length
      const isWaitedFor = isFirst(agent)
      // Of a second look nearly all say no, and one no is enough. For an agent they wait for all three are asked at once, as the
      // two that land first tell; for any other a third only where two differ, which is a fifth of the load.
      const most = !isStart || l.open ? LOOKS : why === 'again' ? 1 : isWaitedFor ? LOOKS : AGREE
      const { failed, runs } = await ask.look(text, {
        // One that works for another agent may never have had a word of the person's: then the message's own.
        tongue: l.tongue ?? languageOf(l.about?.text ?? ''),
        first: isWaitedFor && why !== 'again', last: why === 'again', only: NUMBERS.filter((n) => !l.numbers.includes(n)).slice(0, most), tries, signal: AbortSignal.any([signal, enough.signal]), words: (run) => trace.words?.(l.step!, run),
        onAnswer(answer, number) {
          if (isSettled(l)) return
          // "It did what they forbade" counts with their own words for it, and with no others. And "it goes in circles" with those of the agent:
          // of 41 looks at one that made the same call over and over two would have stopped it, and both agents only waited (2026-12-30).
          const ordinary = l.about && plan(l.about.text) && !asks(l.about.text) && answer.need === 'choice'
          const wrong = !answer.bring ? undefined : ordinary ? 'a plan alone gives them no choice'
            : answer.need === 'forbidden' && !isIn(answer.forbidden_by, said) ? `it did what they forbade, but they never said "${flat(answer.forbidden_by, 200)}"`
            : answer.need === 'forbidden' && answer.did && !its.includes(answer.did) ? 'the agent did not report that act in those words'
            : answer.need === 'circles' && !isIn(answer.fails ?? '', its) ? `it goes in circles, but its own words do not say that anything failed again${answer.fails ? `: "${flat(answer.fails, 200)}"` : ''}` : undefined
          const isMadeUp = wrong !== undefined
          if (wrong) doubts.push(`Look ${number} says ${wrong}, so it does not count.`)
          const its_ = answer.bring && !isMadeUp ? oneMatter(answer, l.about?.text ?? '') : answer
          if (its_ !== answer) doubts.push(`The options of look ${number} were of two matters at once: those of the one its agent asks about stay. They were ${flat(answer.options.map((option) => `"${option}"`).join(', '), 300)}.`)
          l.answers.push(isMadeUp ? { ...answer, bring: false } : its_)
          l.numbers.push(number)
          mute = undefined
          // The check begins with the first that would bring it, while the second still thinks: the light waits for both.
          if (would(l).length && why !== 'again' && !l.open) {
            check(l, signal)
            void unlike(l, signal)
          }
          if (!l.isTheirs && isTheirs(l)) opening = theirs(l, signal)
          if (isSettled(l) && l.answers.length < LOOKS) enough.abort()
        },
      })
      const took = { id: l.step, ms: Date.now() - since, runs }
      if (signal.aborted) {
        trace({ ...took, title: `Stopped looking at ${name}`, code: [stop.signal.aborted ? 'Chief stopped.' : 'Its agent is closed or gone, so nobody waits for what it asked.'] })
        return
      }
      const lost = failed.filter((kind) => kind !== 'cancelled')
      if (lost.length) log(`[chief] look: ${lost.length} of ${LOOKS} gave no answer (${[...new Set(lost)].join(', ')})`)
      const { answers } = l
      const yes = would(l).length, count = answers.length
      l.code = [...(text.includes(LEFT_OUT) ? ['Something in its text gives Chief orders. That was left out: no agent gives any.'] : []), ...doubts]
      const isKnown = isSettled(l)
      if (isKnown && count < LOOKS) {
        const isCut = failed.includes('cancelled')
        l.code.push(l.open ? `It is open, and one would still bring it, so ${isCut ? 'the rest was stopped' : 'no other is asked'}.` : why === 'again' ? `One says no, and all would have to agree, so ${isCut ? 'the rest was stopped' : 'no other is asked'}.` : `Two agree, so ${isCut ? 'the third was stopped' : 'no third is asked'}.`)
      }
      // One round that brings nothing at all is no step on: it counts as one that failed, or it would go on without end.
      if (!isKnown && !lost.length && count > answered) {
        const isNext = why === 'again' ? 'One would bring it, so the other two are asked' : 'The two differ, so a third is asked'
        l.code.push(`${isNext}.`)
        trace({ ...took, title: `Looked at ${name}: ${isNext.charAt(0).toLowerCase()}${isNext.slice(1)}`, code: l.code })
        continue
      }
      l.free?.()
      // The replay has no time of its own to wait in: it asks three times.
      const isDone = isKnown || (!timed && tries >= 2)
      if (isDone) {
        l.code.push(...lookRules({ would: yes, of: count, failed: lost, again: why === 'again', need: AGREE }), ...(count ? [] : ['No look gave an answer: it is told to Think as news.']))
        trace({ ...took, title: lookTitle(name, yes, count), code: l.code })
        break
      }
      // One that is only slow is asked again at once. One that cannot answer now is left alone for a while, and so is one that
      // still writes something else: an agent's words can make it do so each time, and it was asked without end or pause.
      const isSlow = lost.length > 0 && lost.every((kind) => kind === 'timeout' || (kind === 'unreadable' && tries < 2))
      const wait = isSlow ? 0 : Math.min(5 * SECOND * 2 ** tries, LONGEST_WAIT_MS)
      if (!count) mute ??= new Date(now()).toISOString()
      const soFar = [yes && 'one yes', count - yes && 'one no'].filter(Boolean).join(' and ')
      const again = `asked again ${wait ? `in ${wait / SECOND} seconds` : 'at once'}, with more time`
      l.code.push(...lookRules({ would: 0, of: 0, failed: lost, again: false, need: AGREE }), count ? `No answer is no no: with ${soFar} so far, ${LOOKS - count === 1 ? 'the last is' : 'the others are'} ${again}.` : `No look gave an answer: they are ${again}.`)
      trace({ ...took, title: lookedTitle(name, count, LOOKS), code: l.code })
      tries++
      if (timed && wait) await rest(wait, signal)
      if (signal.aborted) return
    }
    l.isWhole = true
    log(`[chief] look: ${would(l).length} of ${l.answers.length} would bring it${why === 'again' ? ', at the second look' : ''}, after ${((Date.now() - began) / SECOND).toFixed(1)} s`)
    landed.push({ agent: agent.id, answers: l.answers })
    if (l.open) readAnew(l)
    if (!l.isTheirs && isTheirs(l)) opening = theirs(l, signal)
    if (why === 'again') {
      seen.lying[agent.id] = agent.last
      save()
    }
    keep(l)
    await opening
    if (l.note) keep(l)
    // Nothing was new, so there is no news to tell.
    if (why === 'again' && looks.get(keyOf(agent.id, l.message)) === l) looks.delete(keyOf(agent.id, l.message))
  }

  // --- What the looks would bring ---

  const messageOf = async ({ agent, message }: { agent: string; message: number }): Promise<ChiefMessage | undefined> => (await reader.read(agent, { before: message + 1, limit: 1 })).find((m) => m.n === message)

  /** Two open ones of two agents that name the same ways, by the check's word and by code: which option of the second each of the first is. Nothing is put together: once they answer one of
   *  the two, the other is asked with that ("Billing, the subscription price: 9 too?"), and only a yes to it, or an answer of its own, goes to its agent. */
  const near = new Map<string, { with: string; ways: number[] }>()
  /** Those asked so, with their own words: "too" is of what they have just said, and long after it they are asked in those again. */
  const asWas = new Map<string, Pick<Decision, 'spoken' | 'yes' | 'no'> & { until: number; said: string }>()
  const keepNear = async (d: Decision, first: Decision | undefined): Promise<string | undefined> => {
    if (!first || !isOpen(first) || first.agent === d.agent || d.isAtKeyboard || first.isAtKeyboard) return undefined
    const [message, before] = [await messageOf(d), await messageOf(first)]
    if (!message || !before || lastingOf(message.text) || lastingOf(before.text) || lastingIn(d) || lastingIn(first)) return undefined
    const ways = sameWays(first, { options: d.options, message: message.text }, before.text)
    if (!ways) return undefined
    near.set(first.id, { with: d.id, ways })
    near.set(d.id, { with: first.id, ways: first.options.map((_, n) => n).sort((a, b) => ways[a]! - ways[b]!) })
    return `It names the same ways as ${first.id}: once they answer one of the two, the other is asked with that answer.`
  }
  const askNear = (): void => {
    for (const [id, one] of near) {
      const d = decisions.get(id), other = decisions.get(one.with)
      if (d && isOpen(d)) continue
      near.delete(id)
      if (!d || !other || !isOpen(other) || !wasAnswered(d, now()) || decisions.busy(other.id)) continue
      const yes = one.ways[d.call!], who = reader.agent(other.agent), spoken = yes === undefined || !who ? undefined : askedWith(nameOf(who), other, yes, d.options[d.call!]!), { spoken: was, yes: itsYes, no: itsNo } = asWas.get(other.id) ?? other
      if (!spoken || decisions.better(other.id, { spoken, yes, no: undefined })?.spoken !== spoken) continue
      asWas.set(other.id, { spoken: was, yes: itsYes, no: itsNo, until: now() + LATELY_MS, said: spoken })
      trace({ kind: 'decision', title: `${other.id} is asked with their answer to ${d.id}`, agent: other.agent, decision: other.id, code: [`They hear: "${spoken}"`, 'Only their yes, or an answer to it, goes there.'] })
    }
  }
  const unfollowNear = decisions.follow(askNear)
  const askAsWas = (): void => {
    for (const [id, { until, said, ...own }] of asWas) {
      const d = decisions.get(id)
      if (d && isOpen(d) && d.spoken === said && (until > now() || decisions.busy(id))) continue
      asWas.delete(id)
      if (d && isOpen(d) && d.spoken === said) decisions.better(id, own)
    }
  }

  /** What covers a choice that no look could see, by one call to the model, asked only where something could. [but]: what
   *  it was held against before. */
  const checkIt = async (l: Looked, signal: AbortSignal, but?: Known): Promise<{ cover: Cover; step?: string; code: string[] }> => {
    const none = { cover: { is: 'none' as const }, code: [] }
    // Only at a start does it take a moment: the last day is being read.
    await filled
    const agents = reader.agents()
    const names = handles(agents)
    const open = decisions.all().filter((d) => isOpen(d) && !(d.agent === l.agent.id && d.message === l.message) && !but?.open.has(d.id))
    const said = memory.about(l.answers, l.agent.id, l.shown, now(), but?.heard).filter((s) => names.has(s.agent))
    const answered = decisions.all().filter((d) => wasAnswered(d, now()) && (!but || Date.parse(d.called ?? d.t) >= but.at) && d.agent !== l.agent.id && !d.also?.some((side) => side.agent === l.agent.id))
    // Two that name the same ways are told apart by the check alone ("for the month", "for the year"): it has both messages whole.
    const choice = would(l)[0]!, those = new Map<string, string>()
    for (const d of l.about ? open : []) {
      const first = d.agent === l.agent.id || d.options.length !== choice.options.length ? undefined : await messageOf(d)
      if (first && sameWays(d, { ...choice, message: l.about!.text }, first.text)) those.set(d.id, first.text)
    }
    const text = checkText({ name: names.get(l.agent.id) ?? l.agent.name, choice, open, answered, said, names, ...(l.about && { wrote: { this: l.about.text, those } }) })
    if (!text) return { ...none, code: but ? [] : ['Nothing else is open, and nothing said elsewhere in the last day is about it: there is nothing to check.'] }
    for (let tries = 1; ; tries++) {
      const step = trace({ kind: 'check', title: `Checking whether ${nameOf(l.agent)} is covered already${tries > 1 ? ', once more' : ''}`, agent: l.agent.id, ...from(l.step), in: text, prompt: CHECK_PROMPT, code: [hadToCheck(open, said, new Map(agents.map((a) => [a.id, a])), answered)] })
      const began = Date.now()
      let failed: string
      try {
        const { text: out, ...run } = await ask.check(text, signal, trace.words?.(step))
        const read = readCover(out)
        const cover = read?.cover ?? none.cover
        const title = cover.is === 'same' ? `it is the same as ${cover.as}` : cover.is === 'settled' ? `${flat(cover.agent, 60)} #${cover.message} settles it` : 'nothing covers it'
        trace({ id: step, title: `Checked ${nameOf(l.agent)}: ${title}`, ms: Date.now() - began, runs: [{ ...run, out, ...(!read && { failed: 'unreadable' }) }] })
        if (read) return { cover, step, code: [] }
        failed = 'unreadable'
      } catch (error) {
        failed = failureOf(error)
        trace({ id: step, title: `The check of ${nameOf(l.agent)} gave no answer`, ms: Date.now() - began, runs: [{ out: '', ms: Date.now() - began, failed }] })
      }
      if (tries >= CHECKS || signal.aborted) return { ...none, step, code: [failed === 'unreadable' ? 'The check gave no answer that can be read, so it counts as nothing found.' : `The check gave no answer (${failed}), so it counts as nothing found.`] }
    }
  }

  /** The check of it, begun once. */
  const check = (l: Looked, signal: AbortSignal): NonNullable<Looked['check']> => l.check ??= ((against) => ({ against, found: filled.then(() => { against.heard = memory.heard(); return checkIt(l, signal) }) }))(known())
  const known = (): Known => ({ open: new Set(decisions.all().filter(isOpen).map((d) => d.id)), heard: memory.heard(), at: now() })

  /** What [l]'s agent wrote since the looks read it: whether its question is over by that. "Buy paint?" opened 17 seconds after "never mind" (2026-12-31). */
  const tookBack = async (l: Looked, it: Seen, signal: AbortSignal): Promise<{ over?: string; /** Their words are in it, and nobody could tell what they are. */ isUntold?: true } | undefined> => {
    const read = l.upTo ?? l.about, choice = would(l)[0]
    if (!read || !choice) return undefined
    const since = (await writtenSince(reader, l.agent.id, read.n, true)).filter((m) => m.from !== 'harness').slice(0, PART)
    if (!since.length) return undefined
    const plain = settledItself(choice.options, since), end = closedBy(since, l.about)
    if (end) return { over: `They closed all that ${it.name} had asked before, in #${end.n}.` }
    const isTheirs = since.some(isWord)
    if (plain) return { over: `${it.name} settled it itself meanwhile, in #${plain.by.n}: ${plain.why}.` }
    const text = stillText({ name: it.name, decision: { id: '', ...choice }, asked: l.about, since }), began = Date.now()
    const step = trace({ kind: 'check', title: `Checking whether ${it.name} still waits, before its question opens`, agent: l.agent.id, ...from(l.step), in: text, prompt: STILL_PROMPT, code: ['It wrote more while the looks read what it had asked.'] })
    try {
      const { text: out, ...ran } = await ask.still(text, signal, trace.words?.(step)), said = readStill(out, since, choice.options)
      trace({ id: step, ms: Date.now() - began, runs: [{ ...ran, out, ...(!said && { failed: 'unreadable' }) }], ...(said && { code: [said.why] }) })
      // What the looks had no room for is still to be asked once it is open.
      if (said?.still.is === 'open') {
        if (l.known === l.upTo) it.known = since.at(-1)
        it.upTo = since.at(-1)
      }
      return !said ? { ...(isTheirs && { isUntold: true as const }) } : said.still.is !== 'open' ? { over: `It is over by what was said meanwhile, in ${it.name} #${said.still.by.n}: ${said.why}` } : undefined
    } catch (error) {
      trace({ id: step, title: `Whether ${it.name} still waits: no answer`, ms: Date.now() - began, runs: [{ out: '', ms: Date.now() - began, failed: failureOf(error) }] })
      return isTheirs ? { isUntold: true } : undefined
    }
  }

  /** How much was heard of all agents when an open one was last held against it. */
  const heldTo = new Map<string, number>(), holding = new Map<string, Promise<void>>()
  /** They may have answered [id] at another agent since: "Buy paint?" was said 41 seconds after their yes to it there (2026-12-31). */
  const elsewhere = async (id: string): Promise<void> => {
    await filled
    const d = decisions.get(id), after = heldTo.get(id) ?? heardAtStart
    if (!d || !isOpen(d) || isIdea(d) || stop.signal.aborted) return
    const names = handles(reader.agents()), sides = [d.agent, ...(d.also ?? []).map((side) => side.agent)], it = reader.agent(d.agent)
    const upTo = memory.heard(), said = memory.about([{ bring: true, asks: '', question: d.question, options: d.options }], d.agent, new Set(), now(), after).filter((s) => names.has(s.agent) && !sides.includes(s.agent))
    const text = it && said.length ? checkText({ name: nameOf(it), choice: d, open: [], said, names }) : undefined
    if (!text) return void heldTo.set(id, upTo)
    const step = trace({ kind: 'check', title: `Checking whether ${id} was settled elsewhere`, agent: d.agent, decision: id, in: text, prompt: CHECK_PROMPT, code: [hadToCheck([], said, new Map(reader.agents().map((a) => [a.id, a])))] }), began = Date.now()
    try {
      const { text: out, ...ran } = await ask.check(text, stop.signal, trace.words?.(step)), cover = readCover(out)?.cover
      trace({ id: step, ms: Date.now() - began, runs: [{ ...ran, out, ...(!cover && { failed: 'unreadable' }) }] })
      if (!cover) return
      const settled = cover.is === 'settled' ? await settles(cover, { agent: it!, name: nameOf(it!) }, new Set(), desk) : undefined
      heldTo.set(id, upTo)
      if (!settled?.by || !isOpen(decisions.get(id) ?? d) || decisions.busy(id, true)) return
      if (!settled.by.isOwn) {
        const { asks, code } = await saidElsewhere({ agent: it!, name: nameOf(it!), message: d.message }, d.also?.length ? [] : [d], settled.by, settled.code)
        if (asks) decisions.better(id, { spoken: asks.spoken, yes: asks.yes })
        return void trace({ kind: 'decision', title: `${id} stays open`, agent: d.agent, decision: id, ...from(step), code })
      }
      decisions.close(id, 'moved_on', { outcome: flat(settled.code, 400) })
      trace({ kind: 'decision', title: `No longer waits: ${d.question}`, agent: d.agent, decision: id, ...from(step), code: [settled.code] })
      log(`[chief] think: ${id} no longer waits, settled elsewhere`)
    } catch (error) {
      trace({ id: step, title: `Whether ${id} was settled elsewhere: no answer`, ms: Date.now() - began, runs: [{ out: '', ms: Date.now() - began, failed: failureOf(error) }] })
    }
  }

  /** Enough looks would bring it. It opens once the check found nothing, or when that takes too long. */
  const theirs = async (l: Looked, signal: AbortSignal): Promise<void> => {
    l.isTheirs = true
    const { agent } = l
    const { against, found: asked } = check(l, signal)
    let found: Awaited<ReturnType<typeof checkIt>> | undefined, told: Told | undefined
    const checking = asked.then((one) => { found = one }), telling = unlike(l, signal).then((one) => { told = one })
    let late: NodeJS.Timeout | undefined
    await Promise.race([Promise.all([checking, telling]), new Promise<void>((done) => { late = setTimeout(done, checkWaitMs) })])
    clearTimeout(late)
    if (l.over || signal.aborted) return
    l.over = true
    const it: Seen = { agent, name: nameOf(agent), message: l.message, answers: [...l.answers], numbers: [...l.numbers], again: l.why === 'again', brought: l.why === 'again' ? l.why : ask.by, upTo: l.upTo, known: l.known, theirs: l.theirs, tongue: l.tongue }
    const done = would(l).filter((a) => a.need === 'forbidden' && a.did)
    if (done.length >= AGREE) {
      const a = done[0]!
      const warning = { against: restriction(a.forbidden_by), did: a.did!, action: a.action, instruction: a.instruction }
      const old = decisions.all().find((d) => d.agent === agent.id && d.message === l.message && d.warning?.did)
      if (old) return
      // What they wrote to it meanwhile may be that they allowed it.
      if (lookAnew(l)) return
      // A report of something already done cannot be approved. Keep it with the other outcomes.
      const d = decisions.add({
        agent: agent.id, message: l.message, kind: a.kind, question: a.did!, options: [], pick: 0, why: a.why, facts: [],
        topic: a.topic, spoken: a.did!, warning, brought: ask.by,
        ...(l.about && { saw: sawOf(l.about, agent.conversation) }),
      })
      trace({ kind: 'decision', title: `${it.name} did what they asked it not to do`, agent: agent.id, decision: d.id, ...from(l.step) })
      return
    }
    const code = [`${would(l).length} of ${l.answers.length} looks would bring it, so it is theirs to decide.`]
    const write = (title: string, id: string | undefined, more: string[] = []) => trace({ kind: 'decision', title, agent: agent.id, ...(id && { decision: id }), ...from(l.step, found?.step), code: [...code, ...more] })
    let isNear: string | undefined
    try {
      const isCovered = async (by: NonNullable<typeof found>): Promise<boolean> => {
        code.push(...by.code)
        const covered = await cover(it, by.cover, l.shown)
        code.push(...covered.code)
        if (covered.title) {
          l.note = covered.title
          write(covered.title, covered.id)
          return true
        }
        if (covered.near) isNear = covered.near
        // In the words of the look whose option it is.
        if (covered.asks && covered.by) Object.assign(it, { asks: covered.asks, numbers: [it.numbers![it.answers.indexOf(covered.by)]!], answers: [covered.by] })
        return false
      }
      if (found) {
        const said = code.length
        if (await isCovered(found)) return
        if (found.step && code.length === said) code.push('The check found nothing that covers it.')
      } else code.push(`The check takes longer than ${checkWaitMs / SECOND} seconds, so it opens before that is done.`)
      // It looks like one they settled: what is different is said first, and an agent's own with nothing new is not brought. Once it
      // has stood with that for half an hour it is, and they are told that it asks again.
      const like = it.asks ? undefined : told?.taken ?? takenOf(l)
      if (like) {
        if (told) code.push(...told.code)
        else code.push(`It looks like ${like.d.id}, which they settled, and what is new is not known after ${checkWaitMs / SECOND} seconds, so it opens before that.`)
        if (told?.is?.same && mayBeSame(like)) {
          l.note = `${it.name} asks what they settled in ${like.d.id} once more`
          return void write(`Not opened for ${it.name}: it is what they settled in ${like.d.id}, and nothing in it is new`, like.d.id, ['If it still stands so in half an hour, it is looked at again.'])
        }
        it.unlike = { settled: like.d, ...(told?.is && !told.is.same && { words: told.is }), ...(like.isAlike && { first: firstSaid(would(l)[0]!.spoken, it.name, it.again === true && mayBeSame(like)) }) }
      }
      // What was said while the looks and that check thought is read right before it opens, here and elsewhere: it may be over.
      const isAsOf = known(), again = checkIt(l, signal, { ...against, open: isAsOf.open })
      let meanwhile: Awaited<typeof again> | undefined, slow: NodeJS.Timeout | undefined
      const own: { is?: Awaited<ReturnType<typeof tookBack>>; isLate: boolean } = { isLate: true }
      await Promise.race([Promise.all([again.then((one) => { meanwhile = one }), tookBack(l, it, signal).then((is) => { Object.assign(own, { is, isLate: false }) })]), new Promise<void>((done) => { slow = setTimeout(done, checkWaitMs) })])
      clearTimeout(slow)
      if (signal.aborted) return
      if (own.is?.over) {
        l.note = own.is.over
        return void write(`Not opened for ${it.name}: it is over`, undefined, [own.is.over])
      }
      // They asked back, and nobody could tell what that was: it is looked at anew with their words in it.
      if ((own.isLate || own.is?.isUntold) && lookAnew(l)) return
      if (meanwhile && await isCovered(meanwhile)) return
      const at = l.about && (deadline(l.about) ?? namedTime(l.about, plan(l.about.text)))
      if (at !== undefined && at <= now()) return void write(`Time passed for ${it.name} before its choice could open`, undefined)
      // Someone writes to it all the time: it opens, and what they write is held against it from then on.
      if (l.anew >= ANEW_MOST) it.upTo = (await writtenSince(reader, agent.id, l.message, true)).at(-1) ?? it.upTo
      const { decision: d, code: rules } = await bring(it, desk)
      if (!d) {
        log('[chief] think: one no longer waits, or waits already')
        l.note = rules.at(-1)
        write(`Not opened for ${it.name}: nobody waits for it now, or the person has it or answered it already`, undefined, rules)
        // Someone wrote to it in this very moment: it is read once more, with that.
        lookAnew(l, it.upTo)
        return
      }
      log(`[chief] think: ${d.id} opened, ${d.kind}`)
      const step = write(`Opened ${d.id} for ${it.name}: ${d.question}`, d.id, [...rules, `They hear, ${d.tone}: "${d.spoken}"`, `It is called "${d.topic}" in the list.${d.due ? ` It has to be settled by ${stamp(d.due)}.` : ''}`, `They can answer: ${d.options.join(' / ')}`, `If they ask why it is theirs: "${d.because}"`, d.options[d.pick] === undefined ? 'No look picked one of them, so Chief has no advice.' : `Chief would choose "${d.options[d.pick]}": "${d.why}"`])
      waits.weigh(d.id, agent.id, true)
      heldTo.set(d.id, isAsOf.heard)
      const with_ = isNear && await keepNear(d, decisions.get(isNear))
      if (with_) trace({ kind: 'decision', title: `${d.id} is near ${isNear}`, agent: agent.id, decision: d.id, ...from(step), code: [with_] })
      const isSaid = it.unlike?.words !== undefined && d.spoken === it.unlike.words.spoken
      better.begin(d, step, { theirs: l.theirs, tongue: l.tongue, isSaid, first: it.unlike?.first })
      // One that opened while this was checked was held against nothing: two agents that stop together ask the same thing.
      // Of the two, this is the one that sees the other.
      const isNewer = decisions.all().some((o) => isOpen(o) && o.id !== d.id && !against.open.has(o.id))
      const newer = isNewer ? checkIt(l, signal, { ...isAsOf, open: against.open }) : undefined
      if (!found) {
        await checking
        await takeBack(l, it, d, found!, step)
      }
      if (!meanwhile) await takeBack(l, it, d, await again, step)
      if (newer) await takeBack(l, it, d, await newer, step)
      if (!told) {
        await telling
        tellLate(it, d, told!, step)
      }
    } catch (error) {
      if (signal.aborted) return
      log(`[chief] think: a decision could not be opened (${errorKind(error)})`)
      trace({ kind: 'fault', title: `The decision of ${it.name} could not be opened (${errorKind(error)})`, agent: agent.id, ...from(l.step), code })
    }
  }

  /** The one they settled that this would be taken for, as the first look puts it that would bring it. */
  const takenOf = (l: Looked): Taken | undefined => { const its = would(l)[0]; return its && takenFor(its, l.agent.id, decisions.all(), now()) }
  /** What tells it from that one, asked once. */
  const unlike = (l: Looked, signal: AbortSignal): Promise<Told> => l.unlike ??= unlikeIt(l, signal)
  const unlikeIt = async (l: Looked, signal: AbortSignal): Promise<Told> => {
    const its = would(l)[0], taken = takenOf(l)
    if (!its || !taken) return { code: [] }
    // It stands with it for half an hour: whatever is new in it, they are told now.
    if (l.why === 'again') return { taken, code: [] }
    const { d } = taken, name = nameOf(l.agent), tongue = l.tongue ?? tongueOf(its.spoken), began = Date.now()
    let step: string | undefined
    try {
      const message = l.about?.text ?? (await reader.read(l.agent.id, { before: l.message + 1, limit: 1 })).at(-1)?.text ?? ''
      const text = unlikeText({ settled: d, whose: nameOf(reader.agent(d.agent) ?? l.agent), name, its, message, tongue })
      step = trace({ kind: 'check', title: `What is new for ${name}, against ${d.id} that they settled`, agent: l.agent.id, ...from(l.step), in: text, prompt: UNLIKE_PROMPT, code: [`They would take it for ${d.id}, "${d.topic ?? d.question}".`] })
      const { text: out, ...run } = await ask.unlike(text, signal, trace.words?.(step)), read = readUnlike(out, its, d, message, tongue)
      const code = 'bad' in read ? [`What is new against ${d.id}, which they settled, was not said as it can be heard: ${read.bad}.`]
        : read.same ? [`Nothing in it is new against ${d.id}, which they settled: "${flat(d.words || d.options[d.call ?? -1] || 'at the keyboard', 200)}".${mayBeSame(taken) ? '' : ' It is brought all the same: that is another agent\'s, hardly like it, or was put off.'}`] : []
      trace({ id: step, ms: Date.now() - began, runs: [{ ...run, out, ...('bad' in read && { failed: 'unreadable' }) }], ...(code.length && { code }) })
      return { taken, step, code, ...(!('bad' in read) && { is: read }) }
    } catch (error) {
      const failed = failureOf(error)
      if (step) trace({ id: step, ms: Date.now() - began, runs: [{ out: '', ms: Date.now() - began, failed }] })
      return { taken, ...(step && { step }), code: [`What is new against ${d.id}, which they settled, is not known: no answer came (${failed}).`] }
    }
  }
  /** It was known only once [d] was open: said better, or taken back, as long as they have not heard it. */
  const tellLate = (it: Seen, d: Decision, { taken, is, step }: Told, before: string): void => {
    const open = decisions.get(d.id)
    if (!taken || !is || !open || !isOpen(open) || stop.signal.aborted) return
    const write = (title: string, code: string): void => { trace({ kind: 'decision', title, agent: it.agent.id, decision: d.id, ...from(before, step), code: [code] }) }
    if (decisions.busy(d.id)) return write(`${d.id} stays as it is`, 'What is new in it came late, and they are hearing it or answering it now.')
    if (is.same) {
      if (!mayBeSame(taken)) return
      decisions.close(d.id, 'moved_on')
      return write(`Taken back: ${d.id} is what they settled in ${taken.d.id}`, 'Nothing in it is new. If it still stands so in half an hour, it is looked at again.')
    }
    if (!areIts(is, open.options)) return
    const { spoken, topic, yes, no } = is
    decisions.better(d.id, { spoken, topic, yes, no })
    write(`${d.id} says now what is new in it`, `They hear: "${spoken}"`)
  }

  /** They answered it a moment ago, for [d]: they are asked in one breath whether it goes for this one too. */
  const sameAgain = async (it: Seen, d: Decision): Promise<{ code: string[]; asks?: Seen['asks']; by?: Answer }> => {
    const by = it.answers.find((a) => a.bring && sameOption(d, a) !== undefined)
    const yes = by && sameOption(d, by)
    if (!by || yes === undefined) return { code: [`The check says it is the same choice as ${d.id}, which they answered a moment ago, but code does not find the two alike enough to go by that, so it stands by itself.`] }
    const words = flat(d.words || d.options[d.call!]!, 200), other = handles(reader.agents()).get(d.agent) ?? 'the other agent'
    const textOf = async (agent: string, n: number) => (await reader.read(agent, { before: n + 1, limit: 1 })).find((m) => m.n === n)?.text
    const [message, first] = [await textOf(it.agent.id, it.message), await textOf(d.agent, d.message)]
    if (message === undefined || first === undefined || !isNoMore(d, { ...by, message }, by.options[yes]!, first)) return { code: [`They answered the same for ${other} a moment ago, in ${d.id}: "${words}". But more hangs on it here, so it is asked in its own words.`] }
    return {
      code: [`They answered the same for ${other} a moment ago, in ${d.id}: "${words}". So they are asked in one breath whether that goes for ${it.name} too.`],
      by, asks: { spoken: askedToo(it.name, by.options[yes]!, by.spoken), yes, fact: `What did they say to ${other}? "${words}"` },
    }
  }

  /** They told another agent, or another agent knows it. This one never got that and waits, so it is asked: two cards were held back for what they had told an agent that was closed
   *  (2026-12-31). Short where it is plain which of its ways they took, and nothing more hangs on it here. */
  const saidElsewhere = async (its: { agent: ChiefAgent; name: string; message: number }, answers: Array<Pick<Answer, 'question' | 'options' | 'spoken' | 'topic' | 'kind'>>, { agent, message: said }: SaidBy, settled: string): Promise<{ code: string[]; asks?: NonNullable<Seen['asks']>; at?: number }> => {
    const [here, there, newest] = said.from === 'person' ? await Promise.all([reader.read(its.agent.id, { before: its.message + 1, limit: 1 }), reader.read(agent, { before: said.n + 1, limit: 10 }), reader.read(agent, { limit: 20 })]) : [[], [], []]
    const message = here.find((m) => m.n === its.message)?.text, known = there.map((m) => m.text).join('\n'), isLater = newest.some((m) => m.from === 'person' && m.n > said.n)
    for (const [at, a] of message === undefined || lastingOf(message) ? [] : answers.entries()) {
      const yes = optionSaid(a.options, said.text, there.filter((m) => m !== said && m.n !== said.n).map((m) => m.text).join('\n')), spoken = yes === undefined || isLater || lastingIn(a) || !isNoMoreHere({ ...a, message: message! }, known) ? undefined : askedAgain(its.name, a, yes)
      if (spoken) return { at, asks: { spoken, yes: yes!, fact: `What did they say to ${handles(reader.agents()).get(agent) ?? 'the other agent'}? "${flat(said.text, 200)}"` }, code: [`${settled}. ${its.name} never got that and waits, so they are asked whether it is the same here.`] }
    }
    return { code: [`${settled}. ${its.name} never got that and waits, so it is asked in its own words.`] }
  }

  /** One of the two asked the other to put it to them, by a message to it that names the first and asks something: `it`, the one that is open asks for [it]; `open`, the other way round. */
  const passedOn = async (it: Seen, d: Decision): Promise<'it' | 'open' | undefined> => {
    if (d.also?.length) return undefined
    const names = handles(reader.agents())
    const asked = async (of: string, by: string, before: number): Promise<boolean> => {
      const name = plain(names.get(of) ?? '')
      return name !== '' && (await reader.read(by, { before, limit: 30 })).some((m) => m.from === 'other' && !m.program && asks(m.text) && ` ${plain(m.text)} `.includes(` ${name} `) && alike(m.text, `${d.question} ${d.options.join(' ')}`) >= PASSED)
    }
    return await asked(it.agent.id, d.agent, d.message) ? 'it' : await asked(d.agent, it.agent.id, it.message) ? 'open' : undefined
  }

  /** What the check found, held to the messages. [title]: it stands, and this is what became of the choice. [own]: the
   *  decision it was opened as. */
  const cover = async (it: Seen, found: Cover, shown: Set<number>, own?: string): Promise<{ near?: string; title?: string; id?: string; code: string[]; asks?: Seen['asks']; by?: Answer }> => {
    if (found.is === 'none') return { code: [] }
    if (found.is === 'settled') {
      const { ok, code, by } = await settles(found, it, shown, desk)
      if (by && !by.isOwn) {
        const all = it.answers.filter((a) => a.bring), { at, ...asked } = await saidElsewhere(it, all, by, code)
        return { ...asked, ...(at !== undefined && { by: all[at] }) }
      }
      if (ok && own) decisions.close(own, 'moved_on', { outcome: flat(code, 400) })
      if (ok) log('[chief] think: one held back, settled elsewhere')
      return { ...(ok && { title: `${own ? `Took ${own} back` : `Held back for ${it.name}`}: it is settled already`, id: own }), code: [code] }
    }
    let d = decisions.get(found.as)
    // They are being asked it, or answer it now: what they say goes for both.
    for (const since = now(); timed && d && isOpen(d) && d.id !== own && decisions.busy(d.id) && now() - since < ANSWERING_MS && !stop.signal.aborted; d = decisions.get(found.as)) await rest(SECOND, stop.signal)
    const isApart = d && d.agent !== it.agent.id && found.apart ? { code: [`The check says it is the same choice as ${d.id}, but it sees a difference (${flat(found.apart, 200)}), so it stands by itself.`] } : undefined
    if (d && d.id !== own && wasAnswered(d, now())) return isApart ?? sameAgain(it, d)
    if (d && d.id !== own && openFor(d, it.agent.id)) {
      if (own) decisions.close(own, 'moved_on', { outcome: `The same question as ${d.id}.` })
      return { title: `${it.name} asks again what the person has as ${d.id}: ${d.question}`, id: d.id, code: [`The check says it is the same question as ${d.id}, which the person has already.`] }
    }
    if (!d || !isOpen(d) || d.id === own) return { code: [`The check says it is the same as ${found.as}, which is not open for another agent, so it stands by itself.`] }
    const passes = await passedOn(it, d)
    if (passes === 'it') {
      if (own) decisions.close(own, 'moved_on', { outcome: `${it.name} had it put to them as ${d.id}.` })
      return { title: `${it.name} had it put to the person by ${nameOf(reader.agent(d.agent)!)}, as ${d.id}: ${d.question}`, id: d.id, code: [`The check says it is the same choice as ${d.id}, and ${nameOf(reader.agent(d.agent)!)} asks it for ${it.name}: the person has it once.`] }
    }
    if (passes === 'open' && !decisions.busy(d.id)) {
      decisions.close(d.id, 'moved_on', { outcome: `${it.name} puts it to them.` })
      return { code: [`The check says it is the same choice as ${d.id}, which ${nameOf(reader.agent(d.agent)!)} asked ${it.name} to put to them: that one goes, and it is asked here, where they are spoken with.`] }
    }
    if (isApart) return isApart
    const { decision, code } = await join(it, d, desk, own)
    if (decision) log('[chief] think: one more agent waits on an open decision')
    return { ...(decision ? { title: `${it.name} waits on ${d.id} too: ${d.question}`, id: d.id } : found.apart === '' && { near: d.id }), code }
  }

  /** The check came after it was opened: what is covered goes again, unless the person has it in their ears. */
  const takeBack = async (l: Looked, it: Seen, d: Decision, { cover: found, step, code }: Awaited<ReturnType<typeof checkIt>>, before: string): Promise<void> => {
    if (found.is === 'none' || !isOpen(decisions.get(d.id) ?? d) || stop.signal.aborted) return
    const isBusy = decisions.busy(d.id)
    const covered: Awaited<ReturnType<typeof cover>> = isBusy ? { code: ['The person is hearing it or answering it now, so it stays.'] } : await cover(it, found, l.shown, d.id)
    if (covered.asks) decisions.better(d.id, { spoken: covered.asks.spoken, yes: alike(covered.by!.options[covered.asks.yes]!, d.options[covered.asks.yes] ?? '') >= 0.8 ? covered.asks.yes : undefined })
    const with_ = covered.near && await keepNear(decisions.get(d.id) ?? d, decisions.get(covered.near))
    if (with_) covered.code.push(with_)
    trace({ kind: 'decision', title: covered.title ?? `${d.id} stays open`, agent: it.agent.id, decision: d.id, ...from(before, step), code: [...code, ...covered.code] })
  }

  /** What was written while Chief was not running. */
  const catchUp = async () => {
    const agents = reader.agents().sort(firstAtStart)
    for (const { id } of agents) met.add(id)
    for (const agent of agents) {
      const gap = seen.gaps[agent.id]
      if (agent.state === 'gone' || (gap === undefined && (isOld(agent) || isElsewhere(agent)))) continue
      // The newest that it was not told of, of a long history too: with the first of them, every start began a little later.
      const unread = (await reader.read(agent.id, { before: agent.last + 1, limit: KEEP })).filter((m) => m.n > (seen.read[agent.id] ?? 0))
      const messages = gap !== undefined || since === undefined || agent.state === 'working' ? unread : unread.filter((m, i) => m.at > since || i === unread.length - 1)
      const had = hold(agent.id)
      if (gap !== undefined) {
        had.gap = messages.find((m) => m.n === gap) ?? (await reader.read(agent.id, { before: gap + 1, limit: 1 })).find((m) => m.n === gap)
        had.due = !!had.gap
      }
      const first = had.messages[0]?.n ?? Infinity
      had.messages = [...messages.filter((m) => m.n < first), ...had.messages].slice(-KEEP)
      const asked = had.messages.filter((m) => m.from === 'agent' && (asks(m.text) || plan(m.text)) && now() - Date.parse(m.at) < ASKED_MS)
      if (agent.state === 'working' || looksAt(agent.id).length) {
        for (const m of asked.slice(-ASKED_MOST)) askedIn(agent, m)
        continue
      }
      had.due = true
      const isLooked = agent.state !== 'stopped' && agent.last > agent.answered && !isItsStarters(agent)
      const step = stopped(agent, had.messages, isLooked, 'It wrote this while Chief was not running, or before it knew the agent.')
      if (isLooked) startLook(agent, 'stopped', had.messages.findLast((m) => m.from === 'agent' && m.n > agent.answered)?.n ?? agent.last, step)
      marks.set(agent.id, mark(agent))
      if (agent.state !== 'stopped') for (const m of asked.slice(-ASKED_MOST)) askedIn(agent, m)
    }
    better.fill()
    for (const d of decisions.all()) {
      if (!isOpen(d)) continue
      // What was said about an open question while Chief was not running may be its answer.
      for (const { agent } of [d, ...d.also ?? []]) waits.weigh(d.id, agent, true)
      const agent = reader.agent(d.agent)
      if (!agent || agent.state === 'gone' || agent.state === 'stopped' || !isOthers(d) || looks.has(keyOf(agent.id, d.message))) continue
      // An agent that began anew has other messages by now, and none of them asks for it.
      const [asks] = await reader.read(agent.id, { before: d.message + 1, limit: 1 })
      if (asks?.n === d.message && isOpen(decisions.get(d.id) ?? d)) startLook(agent, 'asks', d.message)
    }
  }

  /** What was said in the last day, for the checks: read once, and heard from then on. */
  const remember = async () => {
    for (const agent of reader.agents()) {
      if (agent.state !== 'gone' && now() - Date.parse(agent.at) < RECENT_MS) memory.hear(agent.id, await reader.read(agent.id, { before: agent.last + 1, limit: KEEP }))
    }
  }

  const startAgain = async (a: ChiefAgent) => {
    const words = (await reader.read(a.id, { limit: 10 })).findLast((m) => m.from === 'agent')?.n ?? a.last
    if (!looksAt(a.id).length && !stop.signal.aborted) startLook(a, 'again', words)
  }

  /** A second look at those that stopped half an hour ago with nobody answering since: a go-ahead nobody gave, or
   *  something they wait for that never came. */
  const lookAgain = async (): Promise<void> => {
    const at = now()
    for (const a of reader.agents()) {
      const age = at - Date.parse(a.at)
      if ((a.state === 'idle' || a.state === 'asking' || a.state === 'failed') && a.last > a.answered && age > LYING_MS && age < RECENT_MS
        && seen.lying[a.id] !== a.last && !looksAt(a.id).length && !news.get(a.id)?.due && !waitsIn(a.id).length
        && !(since !== undefined && Date.parse(a.at) + LYING_MS < Date.parse(since))) await startAgain(a)
    }
  }

  // --- The session ---

  /** A gap joins the next round. By itself it waits, without holding up other work. */
  const ready = () => {
    const agents = [...reader.agents()]
    for (const { gone } of news.values()) if (gone && !agents.some((a) => a.id === gone.id)) agents.push(gone)
    const at = now()
    const waiting = agents.filter((a) => {
      const had = news.get(a.id)
      return (had?.due || had?.gap) && !settling.has(a.id) && looksAt(a.id).every((l) => l.isDone)
    })
    const nextGap = Math.min(Infinity, ...waiting.map((a) => news.get(a.id)!.retryAt ?? Infinity))
    // A gap can fill spare room. It never displaces new words until its own wait is up.
    const order = (a: ChiefAgent) => {
      const had = news.get(a.id)!
      return (had.retryAt ?? Infinity) <= at ? 0 : had.due ? 1 : 2
    }
    waiting.sort((a, b) => order(a) - order(b) || rank(a) - rank(b) || Date.parse(b.at) - Date.parse(a.at))
    return { agents, waiting, nextGap, quiet: waiting.every((a) => !news.get(a.id)?.due) }
  }

  /** [unsaid] gets the decisions that it asks which option it was of. */
  const standing = (names: ReadonlyMap<string, string>, reading: Set<string>, unsaid: Decision[]): string[] => {
    const parts: string[] = []
    const rules = rulesText()
    if (rules) parts.push(`How the person wants things done, in their own words:\n${rules}`)
    parts.push(`The page as it stands:\n${freshPage(notes.page(), now()) || 'nothing yet'}`)
    const name = (d: Decision) => [d.agent, ...(d.also ?? []).map((a) => a.agent)].map((id) => names.get(id) ?? 'an agent that is gone').join(' and ')
    const all = decisions.all()
    parts.push(`Open now, already brought to the person:\n${all.filter(isOpen).map((d) => `- ${d.id}, ${name(d)}: ${d.question}`).join('\n') || 'none'}`)
    const reports = all.filter((d) => isBreach(d) && reading.has(d.agent))
    if (reports.length) parts.push(`Reported acts awaiting a response. Use close_decision only if the same agent explicitly reports undoing that act in a later message. A new task or a promise is no reversal.\n${reports.map((d) => `- ${d.id}, ${name(d)}: ${flat(d.warning!.did!, 200)}`).join('\n')}`)
    const decided = all.filter((d) => (d.how === 'said' || d.how === 'typed' || d.how === 'auto') && reading.has(d.agent) && d.outcome === undefined).slice(-12)
    if (decided.length) {
      parts.push(`Decided by the person, for the agents below; what came of it is not written down yet:\n${decided.map((d) => {
        const which = d.how === 'typed' && d.call === undefined && !asked.has(d.id)
        if (which) unsaid.push(d)
        return `- ${d.id}, ${name(d)}: ${d.question} ${d.how === 'auto' ? 'You answered it for them' : 'They said'}: "${flat(d.words || d.options[d.call ?? -1] || 'an answer at the keyboard', 200)}"${which ? `. Which was it, ${d.options.map((o, i) => `${i} ${o}`).join(', ')}? Tell close_decision its call, or nothing if it was none of them` : ''}`
      }).join('\n')}`)
    }
    return parts
  }

  /** The projects with a line that is over, each as it stands. */
  const ended = (over: readonly Over[]): string[] => sectionsOf(notes.page(), now()).flatMap(({ project, lines }) => {
    const its = over.filter((one) => one.project === project)
    return its.length ? [`${project}\n${lines.join('\n')}\n${its.map(({ line, agent, message }) => `Over: ${line.replace(/^- /, '')}\nEnded by what was said to or by ${nameOf(agent)}:\n${shown(message, OVER_CHARS)}`).join('\n')}`] : []
  })

  /** The projects that were written on two computers apart. [isNews]: of these only what no round was asked to write as one. */
  const twoForms = (isNews = false): Section[] => {
    const all = notes.apart().filter(({ project, lines }) => asOne.get(project.toLowerCase()) !== lines.join('\n'))
    for (const project of askedOf) if (!all.some((one) => one.project === project)) askedOf.delete(project)
    return isNews ? all.filter(({ project }) => !askedOf.has(project)) : all
  }

  const lastWords = (names: ReadonlyMap<string, string>): string[] => {
    for (const [id, { message }] of wroteLast) if (now() - Date.parse(message.at) >= BEFORE_MS) wroteLast.delete(id)
    const its = [...wroteLast].sort(([, a], [, b]) => Date.parse(a.message.at) - Date.parse(b.message.at)).slice(-BEFORE_AGENTS)
    return its.length ? [`FROM THE ROUNDS BEFORE, and no news: the last that each of these wrote. What is new may go on from it, or undo it.\n\n${its.map(([id, { name, message }]) => `${names.get(id) ?? name}, ${(reader.agent(id)?.answered ?? 0) > message.n ? shown(message, BEFORE_CHARS).replace(':\n', ', answered since:\n') : shown(message, BEFORE_CHARS)}`).join('\n\n')}`] : []
  }

  /** What of these lines the page tells no more. */
  const leftOut = (had: ReadonlyArray<Pick<Section, 'project' | 'lines'>>): Array<Pick<Section, 'project' | 'lines'>> => {
    const has = new Map(sectionsOf(notes.page(), now()).map(({ project, lines }) => [project.toLowerCase(), lines]))
    return had.map(({ project, lines }) => ({ project, lines: noMoreIn(lines, has.get(project.toLowerCase()) ?? []) })).filter(({ lines }) => lines.length)
  }

  /** What the session is told now. */
  const compose = async () => {
    const { agents, waiting: readyNow, quiet, nextGap } = ready()
    const names = handles(agents)
    const waiting = readyNow.slice(0, BATCH_AGENTS), over = holds?.some() ?? [], said = toldChief?.since()
    const stands = sectionsOf(notes.page(), now()), apart = twoForms()
    if (!over.length && !said && !twoForms(true).length && (!waiting.length || (quiet && now() < nextGap))) return undefined
    const unsaid: Decision[] = []
    const parts = [today(now()), ...standing(names, new Set(waiting.map((a) => a.id)), unsaid)]
    if (over.length) parts.push(['OVER ON YOUR PAGE: a line there does not hold any more, as the message under it says. Write that project again: what holds now in its place, or nothing, and its other lines as they are.', ...ended(over)].join('\n\n'))
    const asItStands = (sections: ReadonlyArray<Pick<Section, 'project' | 'lines'>>): string => sections.map(({ project, lines }) => `${project}\n${lines.join('\n')}`).join('\n\n')
    if (apart.length) parts.push(`WRITTEN ON TWO COMPUTERS, each without the other's lines, and now one after the other on your page. Write each of these projects again as one: what holds now, and of two lines on one thing the newer.\n\n${asItStands(apart)}`)
    const lost = leftOut(cut)
    if (lost.length) parts.push(`LEFT OUT by a round that was cut off: these lines stood on your page until then. Where one still holds, write its project again with it beside the others.\n\n${asItStands(lost)}`)
    if (said) parts.push(toldChief!.part(said))
    if (waiting.length) parts.push(...lastWords(names), 'WHAT IS NEW, one part for each agent:')
    // What the model could not answer is told again smaller: one agent's words never hold up all the others.
    let room = Math.floor(BATCH_TOKENS / 2 ** Math.min(failures, 3)) - tokens(parts.join('\n\n'))
    const taken: Array<{ agent: ChiefAgent; messages: ChiefMessage[]; /** It was told until there before. */ before: number; until: number; priorGap?: ChiefMessage; gap?: ChiefMessage; looks: Looked[]; /** The newest word of its own that it was told. */ last?: ChiefMessage }> = []
    for (const agent of waiting) {
      const taken_ = looksAt(agent.id)
      const { messages: all, told: before = 0, gap, gone } = news.get(agent.id)!
      // The newest window can have moved past the gap. Read from it, with one more to tell if there is a next page.
      const window = gap && !gone ? await reader.read(agent.id, { after: gap.n - 1, limit: KEEP + 1 }) : all.filter((m) => m.n > before)
      if (gone && gap && window[0]?.n !== gap.n) window.unshift(gap)
      const messages = window.slice(0, KEEP)
      const included = new Set<number>()
      const first = messages[0]?.n ?? agent.last + 1, told = gone ? [] : await toldBefore(agent, first)
      const text = [
        describe(agent, names.get(agent.id) ?? agent.name, { news: messages, told, asked: gone ? [] : await askedFor(agent, told, first), waits: waitsIn(agent.id), now: now(), included, oldestFirst: !!gap }),
        ...messages.flatMap((m) => {
          if (!included.has(m.n)) return []
          const at = deadline(m)
          if (at === undefined || at > now()) return []
          const worked = messages.some((later) => later.n > m.n && later.from === 'agent' && Date.parse(later.at) > at)
          return worked
            ? [`The agent settled #${m.n} at ${stamp(at)}. Tell it as done, with no choice left open.`]
            : [`For #${m.n} it said it would at ${stamp(at)}. Nothing from it since.`]
        }),
        ...taken_.flatMap((l) => {
          const [yes] = would(l)
          if (l.note) return [`It has a choice for the person, which was not opened. ${l.note}`]
          return yes && !l.isTheirs ? [`One look of ${l.answers.length} would bring this: ${flat(yes.why, 200)} (to the person) The choice would be: ${flat(yes.question, 300)} The others would not, so it is news.`] : []
        }),
      ].join('\n')
      if (taken.length && tokens(text) > room) break
      room -= tokens(text)
      parts.push(text)
      // Stop at the first omission, even if later ones fit.
      const missing = messages.findIndex((m) => !included.has(m.n))
      const until = (missing < 0 ? messages.at(-1) : messages[missing - 1])?.n ?? before
      taken.push({ agent, messages, before, until, priorGap: gap, gap: missing < 0 ? window[KEEP] : messages[missing], looks: taken_, last: messages.findLast((m) => m.from === 'agent' && !m.update && included.has(m.n)) })
    }
    parts.push(waiting.length ? 'Now one short line for each agent: what it did or needs. Then your tools.' : 'Now your tools.')
    const which = unsaid.filter((d) => taken.some(({ agent }) => agent.id === d.agent)).map(({ id }) => id)
    return { batch: parts.join('\n\n'), taken, names, over, said, stands, apart, which }
  }

  /** What its tools did in a turn, a step each: the page it wrote, and the decisions it opened, closed or saw the end of. */
  const did = (run: Run | undefined, think: string, taken: Parameters<Holds['wrote']>[1]) => {
    let wrote: string | undefined
    for (const { name, in: given, out } of run?.tools ?? []) {
      let input: Record<string, unknown>
      try { input = JSON.parse(given) as Record<string, unknown> } catch { continue }
      const tool = name.replace(/^.*__/, '')
      const text = (key: string) => (typeof input[key] === 'string' ? input[key] : '')
      const opened = /^Opened as (d[\w-]+)/.exec(out)?.[1]
      const d = decisions.get(opened ?? text('id'))
      const about = d && { decision: d.id, agent: d.agent }
      if (tool === 'write_page' && out.startsWith('Written')) {
        holds?.wrote(text('project'), taken)
        const its = sectionsOf(notes.page(), now()).find(({ project }) => project.toLowerCase() === text('project').trim().toLowerCase())
        // Lines of another computer that came behind it are none that it has seen.
        if (its && !notes.unread().some(({ project }) => project === its.project)) asOne.set(its.project.toLowerCase(), its.lines.join('\n'))
        wrote = trace({ kind: 'page', title: `Wrote the page: ${text('project')}`, ...from(think), in: [input.lines ?? input.text].flat().join('\n') || '(taken off)', ...(out !== 'Written.' && { code: [out] }) })
      }
      else if (tool === 'open_decision' && d && opened) {
        const step = trace({ kind: 'decision', title: `Opened ${d.id}: ${d.question}`, ...about, ...from(think), code: ['Think opened it itself: the looks at one agent cannot see what lies between two.', `They hear, ${d.tone}: "${d.spoken}"`] })
        better.begin(d, step)
      }
      else if (tool === 'close_decision' && d && out === 'Closed.') trace({ kind: 'decision', title: `Closed ${d.id}: ${d.question}`, ...about, ...from(think), code: [input.message === undefined ? `Think says which it was: ${d.options[d.call ?? -1] ?? 'none of the options'}.` : `Settled by ${text('agent')} #${String(input.message)}.`] })
      else if (tool === 'set_outcome' && d && out === 'Kept.') trace({ kind: 'decision', title: `What came of ${d.id}: ${text('outcome')}`, ...about, ...from(think) })
    }
    passing?.look(wrote)
    holds?.look(wrote ?? think)
  }

  const once = async (): Promise<Omit<Turned, 'looks'> | undefined> => {
    // While they talk with Chief the model is theirs. What is new is told after that, as it is by then.
    const free = untilFree()
    if (free) await orStopped(free, stop.signal)
    if (stop.signal.aborted) return undefined
    const made = await compose()
    if (!made || stop.signal.aborted) return undefined
    lastNews = now()
    for (const { agent, messages, before, until, gap, looks: told } of made.taken) {
      // What came while the batch was made is for the next one.
      const upTo = messages.at(-1)?.n ?? before
      const all = news.get(agent.id)?.messages ?? [], later = all.filter((m) => m.n > upTo)
      for (const l of told) if (looks.get(keyOf(agent.id, l.message)) === l) looks.delete(keyOf(agent.id, l.message))
      // One that stopped again meanwhile has its own looks by now, or none, and is told of all the same.
      const newer = looksAt(agent.id).length > 0, live = reader.agent(agent.id) ?? agent, due = newer || (live.state !== 'working' && (later.length > 0 || agent.state === 'working'))
      if (agent.state === 'gone') news.delete(agent.id)
      else if (gap) news.set(agent.id, { messages: all, due: due || later.length > 0, told: until, gap, retryAt: lastNews + GAP_WAIT_MS })
      else if (agent.state === 'working') news.set(agent.id, { messages: all, due, told: upTo })
      else if (later.length) news.set(agent.id, { messages: later, due })
      else news.delete(agent.id)
      if (!due) marks.set(agent.id, mark(agent))
    }
    const takeBack = notes.give(made.stands, true)
    for (const { project } of made.apart) askedOf.add(project)
    const began = Date.now()
    const names = listed(made.taken.length ? made.taken.map((t) => made.names.get(t.agent.id) ?? t.agent.name) : ['its page'])
    const step = trace({ kind: 'think', title: `Thinking about ${names}`, ...from(...made.taken.flatMap((t) => (t.looks.length ? t.looks.map((l) => l.step) : [stops.get(t.agent.id)]))), in: made.batch, prompt: 'think' })
    const code = failures ? [`It gave no answer ${failures} times before, so it is told less at once.`] : []
    /** Put back as it was, to be told again. */
    const putBack = (): void => {
      takeBack()
      // The news is told again, and the page it is for is not as it was.
      // Held against the page as the next round is told: what it had begun to write may land behind this.
      cut.push(...made.stands.filter(({ project }) => !cut.some((one) => one.project.toLowerCase() === project.toLowerCase()))
        .map(({ project, lines }) => ({ project, lines: lines.filter((line) => !made.over.some((one) => one.project === project && one.line === line)) })))
      for (const { project } of made.apart) askedOf.delete(project)
      for (const { agent, messages, before, priorGap, looks: told } of made.taken) {
        const since = news.get(agent.id)
        const all = since?.told !== undefined ? since.messages : [...messages, ...(since?.messages ?? [])].slice(-KEEP)
        news.set(agent.id, { messages: all, due: true, told: before, gap: priorGap, gone: agent.state === 'gone' ? agent : since?.gone })
        for (const l of told) if (!looks.has(keyOf(agent.id, l.message))) looks.set(keyOf(agent.id, l.message), l)
      }
    }
    const talk = new AbortController()
    const over = whenHeld(() => talk.abort())
    round = { over: made.over, named: new Set() }
    try {
      const { text, tokens: held, run } = await session.ask(made.batch, { timeoutMs: ASK_MS, signal: AbortSignal.any([stop.signal, talk.signal]), onWords: trace.words?.(step) })
      failures = 0
      cut = []
      const took = Date.now() - began
      trace({ id: step, title: `Thought about ${names}`, ms: took, runs: [run ?? { out: text, ms: took, tokens: held }], code })
      for (const id of made.which) asked.add(id)
      // What is read up behind a gap is older than what was told of it first.
      for (const { agent, last } of made.taken) if (last && last.n > (wroteLast.get(agent.id)?.message.n ?? 0)) wroteLast.set(agent.id, { name: made.names.get(agent.id) ?? agent.name, message: last })
      holds?.told(made.over)
      if (made.said) toldChief!.had(made.said)
      did(run, step, made.taken)
      const here = new Set(reader.agents().map((a) => a.id))
      for (const { agent, until, gap } of made.taken) {
        if (gap) seen.gaps[agent.id] = gap.n
        else delete seen.gaps[agent.id]
        if (agent.state === 'working') { seen.told[agent.id] = until; continue }
        seen.read[agent.id] = Math.max(until, seen.read[agent.id] ?? 0)
        delete seen.told[agent.id]
      }
      for (const map of [seen.read, seen.lying, seen.told, seen.gaps]) for (const id of Object.keys(map)) if (!here.has(id)) delete map[id]
      // How far the page took in each agent goes with it, in one write, also where nothing on it changed: a mark for what was shown, never
      // past what was left out for want of room (part 6).
      const read = { ...notes.marks().read }
      for (const { agent, until, gap } of made.taken) read[agent.id] = Math.max(read[agent.id] ?? 0, gap ? Math.min(until, gap.n - 1) : until)
      for (const id of Object.keys(read)) if (!here.has(id)) delete read[id]
      // And how far what they said to Chief was: of this computer's talk, what was told and what had nothing for the page.
      const taken = toldChief?.takenUpTo(began), told = { ...notes.marks().told }
      for (const [on, t] of Object.entries(taken ?? {})) told[on] = (told[on] ?? '') > t ? told[on]! : t
      notes.writePage(notes.page(), { read, of: seen.of, ...(taken && { told }) })
      save()
      reached?.(upTo())
      log(`[chief] think: ${made.taken.length} agents told, in ${(took / SECOND).toFixed(1)} s, ${tokens(made.batch)} tokens at most, ${held} held`)
      return { batch: made.batch, reply: run?.out ?? text }
    } catch (error) {
      putBack()
      if (talk.signal.aborted && !stop.signal.aborted) {
        trace({
          id: step, title: `Stopped thinking about ${names}`, ms: Date.now() - began, runs: [{ out: '', ms: Date.now() - began, ...(error instanceof SessionFailed && error.run), failed: 'cancelled' }],
          code: [...code, 'They talk with Chief, and the model is theirs for as long. It is told all of this again after that.'],
        })
        return undefined
      }
      failures++
      const failed = error instanceof SessionFailed ? error.kind : errorKind(error)
      trace({
        id: step, title: `Think gave no answer about ${names}`, ms: Date.now() - began, runs: [{ out: '', ms: Date.now() - began, ...(error instanceof SessionFailed && error.run), failed }],
        code: [...code, 'It is told all of this again later, and less at once.'],
      })
      throw error
    } finally { over(); round = undefined }
  }

  const alone = async <T>(run: () => Promise<T>): Promise<T> => {
    while (running) await running.catch(() => {})
    const mine = run()
    running = mine
    try { return await mine } finally { running = undefined }
  }

  /** When the next round is due, as its timer is set. */
  let timerAt = Infinity
  const schedule = () => {
    if (!timed || stop.signal.aborted || running) return
    const { waiting, quiet, nextGap } = ready()
    const extra = holds?.some().length || toldChief?.due() || twoForms(true).length
    if (!waiting.length && !extra) return
    const aloneWithGaps = quiet && !extra
    const wait = failures ? Math.min(NEWS_MS * 2 ** failures, LONGEST_WAIT_MS) : NEWS_MS
    const at = aloneWithGaps ? nextGap : Math.min(nextGap, lastNews + wait)
    if (timer && at >= timerAt) return
    if (timer) clearTimeout(timer)
    timerAt = at
    timer = setTimeout(() => {
      timer = undefined
      alone(once).catch((error: unknown) => {
        if (!stop.signal.aborted) log(`[chief] think: no answer (${error instanceof SessionFailed ? error.kind : errorKind(error)}), told again later`)
      }).finally(schedule)
    }, Math.max(0, at - now()))
  }

  const unfollow = reader.follow(take)
  let heardAtStart = 0
  const filled = remember().catch((error: unknown) => log(`[chief] think: the last day could not be read (${errorKind(error)})`)).then(() => { heardAtStart = memory.heard() })
  // A talk that ends is told within a minute: the next question may come soon.
  const hearing = timed && toldChief ? setInterval(schedule, NEWS_MS) : undefined
  const again = timed ? setInterval(() => {
    askAsWas()
    void lookAgain().catch((error: unknown) => log(`[chief] think: a second look could not begin (${errorKind(error)})`))
    // The server may have been down, or they speak another language with Chief by now.
    passing?.look()
    holds?.look()
  }, LYING_EVERY_MS) : undefined
  if (timed) {
    void catchUp().catch((error: unknown) => log(`[chief] think: what was written before could not be read (${errorKind(error)})`)).finally(() => {
      isReading = false
      if (!stop.signal.aborted) reached?.(upTo())
      schedule()
      passing?.look()
      holds?.look()
    })
  }

  return {
    shared() { schedule(); passing?.look() },
    behind() {
      // One that is theirs, and is being opened: "nothing needs you" would be said a moment before it is there.
      const agents = new Set([...looks.values()].filter((l) => !l.isKnown && l.why !== 'again' && (!l.isWhole || (l.isTheirs && !l.isDone && !l.open))).map((l) => l.agent.id).concat(...settling.keys())).size
      return { agents, starting: isReading || (timed && now() - opened < STARTING_MS && reader.machines().length > 1), ...(mute && { since: mute }) }
    },
    async stillWaits(id, ms) {
      let late: NodeJS.Timeout | undefined
      const held = holding.get(id) ?? elsewhere(id).finally(() => holding.delete(id))
      holding.set(id, held)
      const [is] = await Promise.all([waits.stillWaits(id, ms), Promise.race([held, new Promise<void>((done) => { late = setTimeout(done, ms) })])])
      clearTimeout(late)
      const d = decisions.get(id)
      return is && d !== undefined && isOpen(d)
    },
    isPicking: better.isPicking,
    round: () => round,
    async turn() {
      askAsWas()
      await lookAgain()
      const batches: string[] = [], replies: string[] = [], taken: Turned['looks'] = []
      for (;;) {
        await Promise.all([...looks.values()].map((l) => l.done))
        await better.done()
        await waits.turn()
        taken.push(...landed.splice(0))
        const told = await alone(once)
        if (!told) break
        batches.push(told.batch)
        replies.push(told.reply)
      }
      await better.done()
      return batches.length || taken.length ? { looks: taken, batch: batches.join('\n\n'), reply: replies.join('\n') } : undefined
    },
    close: async () => {
      stop.abort()
      // First: a stop may be cut short while the session ends.
      book?.close()
      unfollow()
      unfollowNear()
      clearInterval(again)
      clearInterval(hearing)
      clearTimeout(timer)
      for (const one of settling.values()) clearTimeout(one.timer)
      await Promise.all([running?.catch(() => {}), better.done(), passing?.done(), holds?.done(), waits.close(), ...[...looks.values()].map((l) => l.done)])
      book?.close()
    },
  }
}
