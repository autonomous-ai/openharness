/**
 * What `harness send` says of a receiver whose last turn failed (#6228). The words are Harness's own, held by its spec to
 * the one list of them (lib/__fixtures__/state-words.json): the engine's or another computer's would reach the agent that
 * sends. A computer tells another codes alone, and a code or an engine not known here names no reason.
 */
import type { FailReason } from '../accounts/stops.js'

const REASONS = new Map<unknown, string>([
  ['signed_out', 'signed out'], ['overloaded', 'API overloaded or down'],
] satisfies [FailReason, string][])
/** How a person signs in again, by engine. */
const WAYS_OUT = new Map<unknown, string>([['claude', 'run /login'], ['codex', 'run codex login']])

/** A harness whose last turn failed, as its computer tells the one a message to it came from. */
export interface FailedTurn { agentId: string; engine: string; reason?: FailReason }

/** Why a turn of [engine] failed, in words. Undefined: no reason known here. */
export function failedReason(engine: unknown, reason: unknown): string | undefined {
  const wayOut = WAYS_OUT.get(engine), words = REASONS.get(reason)
  if (!wayOut || !words) return undefined
  return reason === 'signed_out' ? `${words}, ${wayOut}` : words
}

/** The line, with [reason] as [failedReason] words it. */
export const failedLine = (reason: string | undefined): string => `its last turn failed${reason ? `: ${reason}` : ''}`
