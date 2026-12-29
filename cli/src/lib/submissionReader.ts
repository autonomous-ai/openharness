import type { NextKey, PromptSpan, StopPolicy, SubmissionPolicy, SubmissionReading } from '../engines/facets/submission.js'
import type { RegisteredSession } from './registry.js'

/**
 * An engine's reading of a prompt core typed, for the engines whose own code reads their submissions
 * (engines/submissionPolicies.ts). Null means no evidence: that code unavailable, the session rebound
 * while it answered, or text past the bounds. It never means the prompt was taken, or that it was not.
 */
export interface SubmissionReader {
  /** The engine's declared timing, data read in line; undefined: the core reads this engine's submissions
   *  itself, as it did before (the engines not yet behind the facet). */
  policy(engine: string): SubmissionPolicy | undefined
  /** How the app's Stop ends the engine's turn, declared there too; undefined: Ctrl-C, by [seesTurns]. */
  stop(engine: string): StopPolicy | undefined
  /** Whether the core surely sees the turns of an engine with no Stop policy begin and end (engines/submissionPolicies.ts). */
  seesTurns(engine: string): boolean
  read(session: RegisteredSession, capture: string, prompt: string, columns?: number): Promise<SubmissionReading | null>
  echo(session: RegisteredSession, recorded: string): Promise<PromptSpan | null>
  /** The key the engine's code names after the Enter of [text], as [capture] shows the pane; null: press none. */
  nextKey(session: RegisteredSession, capture: string, text: string): Promise<NextKey | null>
}
