import type { AskedStanding, QuestionStep } from '../engines/facets/questionControl.js'
import type { RegisteredSession } from './registry.js'

/**
 * Why the last step failed: `refused`, nothing was typed (no capacity, no worker, a refused grant); `uncertain`,
 * at least one key or text had gone to the terminal before it failed (a worker killed mid-step), so only the
 * pane can tell whether the answer went in; `over`, nothing was typed, as the engine's record says that what the answer
 * is for has ended (#6255).
 */
export type QuestionStepFailure = 'refused' | 'uncertain' | 'over'
/** Bound once for the complete answer, before any screen read or terminal write. */
export interface QuestionControlSession {
  /** [call]: the engine's id of the call the dialog asks for, where one is known. */
  apply(step: QuestionStep, call?: string): Promise<boolean>
  /** Whether that call stood just before each step's first key; `unknown` where the record didn't tell for one of them. */
  standing?(): AskedStanding | undefined
  /** After `apply` resolved false; undefined when it is not known. */
  failure?(): QuestionStepFailure | undefined
}
export type QuestionControlFor = (session: RegisteredSession) => QuestionControlSession | undefined
