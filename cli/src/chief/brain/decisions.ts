/**
 * What waits for the person, and every call they made: `decisions.jsonl`, a line each time one changes, the last line of
 * an id how it stands. Closing one that was answered at the keyboard, or that its agent left behind, is done here from
 * what Listen reads, with no model.
 */
import type { Decision, Log, Reader } from '../types.js'

/** What opens one: the rest is the store's. */
export type NewDecision = Omit<Decision, 'id' | 't' | 'by' | 'machine' | 'call' | 'words' | 'reason' | 'how' | 'called' | 'sent' | 'outcome'>

export interface Decisions {
  /** Those that wait for the person, as Chief brings them: the first is the big light. */
  open(): Decision[]
  /** Every one, oldest first. */
  all(): Decision[]
  get(id: string): Decision | undefined
  add(decision: NewDecision): Decision
  /** The person's call, once an agent took it: `how` is `said`. */
  called(id: string, call: Pick<Decision, 'call' | 'words' | 'reason' | 'sent'>): Decision | undefined
  /** It no longer waits. `call`: which option it was, when that is known. */
  close(id: string, how: 'typed' | 'later' | 'moved_on', settled?: Pick<Decision, 'call' | 'words' | 'outcome'>): Decision | undefined
  /** What came of it. */
  setOutcome(id: string, outcome: string): Decision | undefined
  /** Told each time what waits has changed. */
  follow(changed: (open: Decision[]) => void): () => void
  stop(): void
}

/** `model` is written on each pick (`by`); `now` is the replay's, which runs at the time of its events. */
export async function openDecisions(_options: { folder: string; reader: Reader; model: string; log: Log; now?: () => number }): Promise<Decisions> {
  throw new Error('not built yet')
}
