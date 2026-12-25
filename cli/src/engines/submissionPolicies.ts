import type { SubmissionPolicy } from './facets/submission.js'
import { AGY_SUBMISSION as agy } from './agy/contract.js'
import { TURNS_SEEN as copilot } from './copilot/contract.js'
import { TURNS_SEEN as cursor } from './cursor/contract.js'
import { TURNS_SEEN as devin } from './devin/contract.js'
import { TURNS_SEEN as hermes } from './hermes/contract.js'
import { TURNS_SEEN as kilo } from './kilo/contract.js'
import { TURNS_SEEN as muse } from './muse/contract.js'
import { TURNS_SEEN as opencode } from './opencode/contract.js'
import { policy as claude } from './claude/submissionPolicy.js'
import { policy as codex } from './codex/submissionPolicy.js'

/**
 * The submission timing of the engines whose own code reads their submissions, in their worker or in the core's process
 * (inProcess.ts `inProcessSubmission`): data only, like the launch contract (launches.ts), so the core's input path reads
 * it in line and loads no reader. An engine not here keeps the core's own reading (lib/sessionInput.ts) until its batch.
 */
const policies: Readonly<Record<string, SubmissionPolicy>> = { claude, codex, agy }

export function submissionPolicy(engine: string | null | undefined): SubmissionPolicy | undefined {
  return engine && Object.hasOwn(policies, engine) ? policies[engine] : undefined
}

/**
 * The engines with no Stop policy whose contract says the core surely sees their turns begin and end, one the person types by
 * hand too: the app's Stop is one Ctrl-C a turn there, and none with no turn open (#6216). Not the others, where Ctrl-C goes in
 * at every Stop, as a turn may run unseen: Pi and Oh My Pi write their first turn once it is answered, Grok its first prompt
 * seconds late, Command Code tells no prompt, OpenClaw's can come 45 s late, and Amp starts one queued as it connects untold.
 */
const seen: Readonly<Record<string, boolean>> = { opencode, kilo, hermes, devin, cursor, copilot, muse }

export function seesTurns(engine: string): boolean { return Object.hasOwn(seen, engine) && seen[engine]! }
