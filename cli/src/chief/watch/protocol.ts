/**
 * What the page asks of whoever holds Chief's steps, and what it gets (devices/harness-pro/docs/chief.md, "Watching
 * it"). The same request and answer on this computer and from another of the person's: `Watched` is either.
 */
import type { Known } from './known.js'
import type { Pace } from './pace.js'
import type { ChiefState, Decision, DecisionKind, Mark, Step } from '../types.js'

export type StepKind = Step['kind']

/** A step as the stream shows it: all but its long texts. */
export interface Brief {
  id: string
  at: string
  ms?: number
  kind: StepKind
  title: string
  from?: string[]
  agent?: string
  decision?: string
  /** What each time the model was asked came to: for a look, whether it would bring it, and why. [tools]: how long they
   *  took of it. */
  runs?: Array<{ ms: number; waited?: number; first?: number; tokens?: number; failed?: string; bring?: boolean; why?: string; tools?: number }>
  /** What the person or Chief said, of a step that is that: without the [tone] Chief says it in. */
  words?: string
  early?: Step['early']
  talk?: string
  began?: Step['began']
  ended?: Step['ended']
  /** A look at the same words of an agent as an earlier one, which this names. */
  again?: string
  spent?: Step['spent']
  /** The last line of what code did with it, and the first where there are more. */
  code?: string
  first?: string
  /** What it comes to in one sentence (events.ts `gistOf`). */
  gist?: string
  /** Of a message all it says, of a turn of Think what it made of each agent, of a page the project's lines. */
  lines?: string[]
  /** What the person said of it. */
  mark?: { right: boolean; note?: string; cause?: Mark['cause'] }
}

export type CauseKind = NonNullable<Mark['cause']>['what']
export type Cause = Omit<NonNullable<Mark['cause']>, 'by'>

/**
 * One thing that came in and all that came of it, which is what the page shows: what came in, what Chief thought, what it
 * did (events.ts). Its texts are plain words for a person: no ids, no message numbers, no names of parts.
 */
export interface ChiefEvent {
  /** Its first step's. */
  id: string
  at: string
  /** `news`: of several agents at once. `more`: how many of those there are beside the ones named. */
  in: { who: 'agent' | 'you' | 'pro' | 'chief' | 'news'; agent?: string; name?: string; text: string; more?: number }
  /** [bring]: how many of how many would bring it to the person. Without a [text] it has none yet: it is being thought. */
  /** [more]: how many agents more it wrote of, for one that was told of several. */
  thoughts: Array<{ step: string; text: string; more?: number; ms?: number; bring?: [number, number]; failed?: boolean }>
  did: Array<{
    what: 'brought' | 'said' | 'sent' | 'closed' | 'noted' | 'nothing' | 'waits' | 'failed'
    text: string; step: string; at: string; agent?: string
    /** Of `sent`: left out while nobody knows. */
    arrived?: boolean
  }>
  /** Of an answer to the person, from their last word to Chief's first. [slow]: more than twice the middle of their last ones. */
  took?: Array<{ what: 'heard' | 'thought' | 'voice'; ms: number; slow?: true }>
  /** Under way this moment. */
  now?: 'reading' | 'thinking' | 'speaking' | 'sending'
  /** The talk it is part of. On its first event who began it, and why; on its last, once it is over, how it ended. */
  talk?: string
  talkBegan?: 'you' | 'chief'
  talkWhy?: string
  talkEnds?: 'silence' | 'goodbye' | 'tap' | 'lost'
  /** Of their answer: the event that brought the decision, and its question. */
  answers?: { id: string; text: string }
  /** Nothing of it reached the person. */
  quiet: boolean
  /** The step that Right and Wrong are about. */
  judged: string
  mark?: Brief['mark']
}
/** An event with every step in it whole, the first first. */
export interface WholeEvent {
  event: ChiefEvent
  steps: Array<Step & { mark?: Brief['mark']; took?: Took; causes?: Cause[] }>
  /** The decision it is about, as it stands. */
  decision?: Decision
}
/** The words of a thought while it is written: the last WORDS_TAIL letters so far. [run]: which of a look's three. */
export interface LiveWords { event: string; step: string; run: number; text: string }

/** Why an agent's last message is where it is, in words made by code from what is on disk. */
export interface Why {
  /** `waits`: it is with the person. `later`: they put it off. `held`: the looks would bring it and it is not open. `fault`: no look came through. */
  is: 'waits' | 'later' | 'looking' | 'left' | 'held' | 'answered' | 'working' | 'fault' | 'unseen'
  text: string
  /** One look's own words for leaving it. */
  because?: string
  /** Put off: when it comes back. */
  until?: string
  /** The step that tells more. */
  step?: string
}

export interface WatchedAgent { id: string; name: string; engine: string; machine: string; state: ChiefState; at: string; why: Why }

/** From the end of the person's words to Chief's first, in order. */
export interface Took {
  ms: number
  parts: Array<{ what: string; ms: number }>
  /** What it had thought already, on a pause, before the person was done. */
  early?: number
  /** How long its voice took is not written down: a step from before it was. */
  without?: 'voice'
}

export interface Now {
  /** `off`: no Chief runs there. `no-model`: it waits for the key or the server. `starting`: it reads the agents.
   *  `away`: the computer it runs on does not answer. */
  chief: 'ready' | 'starting' | 'no-model' | 'off' | 'away'
  /** The computer it runs on, when that is another one. */
  on?: string
  computers: Array<{ name: string; reachable: boolean }>
  agents: WatchedAgent[]
  /** The steps under way this moment, the oldest first. */
  doing: Brief[]
  /** Each decision that waits, in the Pro's order where that is known, and else the oldest first. */
  waiting: Array<{ id: string; question: string; t: string; until?: string; topic?: string }>
  /** The person's talk with Chief that is on, or was over two minutes ago at most: when it began, how often they spoke, and
   *  how many messages went to agents. */
  talk?: { id: string; at: string; turns: number; sent: number }
  /** Only while the model is slow, or does not answer. */
  model?: Pace
  /** Only while Chief looks back over what the person decided before it was there: how many answers it looked at, of how many. */
  back?: { looked: number; of: number }
  /** Older days are still being read. */
  loading?: true
}

export interface MarkedStep extends Pick<Mark, 't' | 'step' | 'right' | 'note' | 'cause'> { brief?: Brief }

/** A marked step as brain/score.ts and training read it: a line of the export. */
export interface MarkedCase {
  step: string
  kind: StepKind
  /** When the step was taken, and when it was marked. */
  at: string
  t: string
  right: boolean
  note?: string
  /** Where it went wrong. */
  cause?: Mark['cause']
  /** What the model was told: [prompt] names its standing prompt. */
  prompt?: string
  in?: string
  /** What it wrote, each time it was asked. */
  outs: string[]
  /** Of a look or a decision: whether it was brought, and whether it should have been by the person's word. */
  brought?: boolean
  bring?: boolean
  decision?: { id: string; kind: DecisionKind; question: string; options: string[]; facts: string[]; spoken: string; pick: number; call?: number | null; words?: string }
}

export type Ask =
  /** The newest first. [only]: what the person said, and what reached them. */
  | { get: 'events'; before?: string; limit?: number; only?: 'you'; agent?: string; words?: string }
  | { get: 'event'; id: string }
  | { get: 'step'; id: string }
  | { get: 'why'; agent: string }
  | { get: 'marks' }
  /** How often Chief's own pick was the call they made (known.ts). */
  | { get: 'known' }
  | { get: 'cases' }
  /** [cause]: the person says where it went wrong. */
  | { mark: { step: string; right: boolean; note?: string; cause?: CauseKind } }

export interface Answers {
  events: { events: ChiefEvent[]; more: boolean }
  event: WholeEvent
  step: Step & { mark?: Brief['mark']; took?: Took; again?: { step: string; why: string }; causes?: Cause[] }
  why: { agent: WatchedAgent }
  marks: MarkedStep[]
  known: Known
  cases: MarkedCase[]
  mark: { ok: true }
}
export type Answer = Answers[keyof Answers] | { error: string }

const CAUSES: readonly CauseKind[] = ['misheard', 'not-told', 'thought', 'code', 'late']
const WORDS = 500
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const short = (value: unknown): value is string => typeof value === 'string' && value.length <= WORDS
const maybe = (value: unknown): value is string | undefined => value === undefined || short(value)

/** A question as the page or another computer sent it; null for anything else. */
export function askIn(value: unknown): Ask | null {
  if (!object(value)) return null
  const { get, mark, before, limit } = value
  if (object(mark)) {
    const { step, right, note } = mark, cause = CAUSES.find((one) => one === mark.cause)
    return short(step) && typeof right === 'boolean' && (note === undefined || typeof note === 'string') && (mark.cause === undefined || cause)
      ? { mark: { step, right, ...(note !== undefined ? { note } : {}), ...(cause ? { cause } : {}) } } : null
  }
  switch (get) {
    case 'marks': case 'cases': case 'known': return { get }
    case 'events': {
      const { only, agent, words } = value
      if (!maybe(before) || !maybe(agent) || !maybe(words) || (only !== undefined && only !== 'you') || (limit !== undefined && !Number.isSafeInteger(limit))) return null
      return { get, ...(before ? { before } : {}), ...(limit !== undefined ? { limit: limit as number } : {}), ...(only ? { only } : {}), ...(agent ? { agent } : {}), ...(words ? { words } : {}) }
    }
    case 'event': return short(value.id) ? { get, id: value.id } : null
    case 'step': return short(value.id) ? { get, id: value.id } : null
    case 'why': return short(value.agent) ? { get, agent: value.agent } : null
    default: return null
  }
}

/** What is new: how all stands, and the steps told for the first time or added to. */
export interface News {
  now?: Now
  steps?: Brief[]
  /** Events that are new or changed, each whole. */
  events?: ChiefEvent[]
  /** In memory only: the step has them all at its end. */
  words?: LiveWords[]
  /** What was told before may lack something: ask for the steps again. */
  again?: true
}

/** Whoever holds the steps: this computer's files (watcher.ts), or another computer. */
export interface Watched {
  ask(ask: Ask): Promise<Answer>
  follow(told: (news: News) => void): () => void
  close(): void
}
