/**
 * What the page asks of whoever holds Chief's steps, and what it gets (devices/harness-pro/docs/chief.md, "Watching
 * it"). The same request and answer on this computer and from another of the person's: `Watched` is either.
 */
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
  /** What each time the model was asked came to: for a look, whether it would bring it. */
  runs?: Array<{ ms: number; tokens?: number; failed?: string; bring?: boolean }>
  /** The last line of what code did with it. */
  code?: string
  /** What the person said of it. */
  mark?: { right: boolean; note?: string }
}

export interface Filter { agent?: string; kinds?: StepKind[]; decision?: string; words?: string }

/** Why an agent's last message is where it is, in words made by code from what is on disk. */
export interface Why {
  /** `waits`: it is with the person. `held`: the looks would bring it and it is not open. `fault`: no look came through. */
  is: 'waits' | 'looking' | 'left' | 'held' | 'answered' | 'working' | 'fault' | 'unseen'
  text: string
  /** The step that tells more. */
  step?: string
}

export interface WatchedAgent { id: string; name: string; engine: string; machine: string; state: ChiefState; at: string; why: Why }

export interface Now {
  /** `off`: no Chief runs here. `no-model`: it waits for the key or the server. `starting`: it reads the agents. */
  chief: 'ready' | 'starting' | 'no-model' | 'off'
  since?: string
  computers: Array<{ name: string; reachable: boolean }>
  agents: WatchedAgent[]
  looking: number
  /** The middle and the slowest of the last hour's model calls, in ms. */
  model?: { middle: number; slowest: number; calls: number; failed: number }
  /** What Chief knows of each decision that waits, the oldest first. */
  waiting: Array<{ id: string; question: string; agent: string; t: string; until?: string }>
  /** Since midnight here. */
  today: { looks: number; opened: number; faults: number }
  page: string
  /** Every decision's agent and question by its id, for the stream. */
  steps: number
  /** Older days are still being read. */
  loading?: true
}

export interface MarkedStep extends Mark { brief?: Brief }

/** A marked step as brain/score.ts and training read it: a line of the export. */
export interface MarkedCase {
  step: string
  kind: StepKind
  /** When the step was taken, and when it was marked. */
  at: string
  t: string
  right: boolean
  note?: string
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
  | { get: 'now' }
  | { get: 'steps'; filter?: Filter; before?: string; limit?: number }
  | { get: 'step'; id: string }
  /** A decision's id, or a step's. */
  | { get: 'story'; of: string }
  | { get: 'why'; agent: string }
  | { get: 'marks' }
  | { get: 'cases' }
  | { mark: { step: string; right: boolean; note?: string } }

export interface Answers {
  now: Now
  steps: { steps: Brief[]; more: boolean }
  step: Step & { mark?: Brief['mark'] }
  story: { decision?: Decision; steps: Brief[] }
  why: { agent: WatchedAgent; message?: { at: string; text: string }; look?: Answers['step'] }
  marks: MarkedStep[]
  cases: MarkedCase[]
  mark: { ok: true }
}
export type Answer = Answers[keyof Answers] | { error: string }

/** What is new: steps told for the first time or added to, and how all stands. */
export interface News { now?: Now; steps?: Brief[] }

/** Whoever holds the steps: this computer's files (watcher.ts), or another computer. */
export interface Watched {
  ask(ask: Ask): Promise<Answer>
  follow(told: (news: News) => void): () => void
  close(): void
}
