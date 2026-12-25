/** Muse's native identity facts. A task start is bookkeeping; a run with an empty prompt is real. */
import type { RunIdentity } from '../kit/sessionIdentity.js'

export const MUSE_IDENTITY: RunIdentity = {
  bytes: [64 * 1024, 4 * 1024 * 1024],
  cwd: ['payload', 'record', 'workspace_root'],
  run: [{ field: ['payload', 'kind'], value: 'run' }, { field: ['payload', 'event', 'kind'], value: 'started' }],
  // Muse Code 1.4 opens a transcript with a retained permission transaction; the workspace record follows it.
  preamble: ['retained_frame'],
}

/** A run begins with `started`, which has the person's prompt, and ends with `terminal` (normalizer.ts). So the core
 *  surely sees its turns, and a Stop presses its key once a turn, never with none open (submissionPolicies.ts,
 *  #6216). */
export const TURNS_SEEN = true
