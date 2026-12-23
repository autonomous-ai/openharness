import { join as hookPath } from 'node:path'
import { env as hookEnvironment } from '../../config/env.js'
/**
 * What the core knows of agy without loading its code: declared data, read in line on the hook path
 * (docs/design/2026-10-08-other-engines-out-of-core.md). It imports nothing of agy's code.
 */
import { join } from 'node:path'
import type { SubmissionPolicy } from '../facets/submission.js'
import type { ProcessSessionLocation, TranscriptLocation } from '../kit/sessionLocation.js'

/** A conversation id: its folder's name. */
export const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const AGY_TRANSCRIPT: TranscriptLocation = {
  id: CONVERSATION_ID, kind: 'direct', root: 'brain', file: ['.system_generated', 'logs', 'transcript_full.jsonl'],
}
export const AGY_PROCESS_SESSION: ProcessSessionLocation = {
  id: CONVERSATION_ID, kind: 'open-lock', root: 'presence', suffix: '.lock', timeoutMs: 4_000,
}

/** `<AGY_HOME>/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl`. */
export function agyTranscriptPath(agyHome: string, conversationId: string): string | null {
  if (!CONVERSATION_ID.test(conversationId)) return null
  return join(agyHome, 'brain', conversationId, '.system_generated', 'logs', 'transcript_full.jsonl')
}

/**
 * How a message typed into agy is timed. In a turn agy queues it itself, to be read when the turn ends, or at its next step
 * once the key its row names is pressed, which its own code answers (submission.ts). Its first `PreInvocation` is what shows
 * the message was taken, and it fires only once the model call starts: 3 to 5 s after Enter on a warm session. 8 s leaves
 * headroom without making a message that was dropped wait too long for its error.
 */
export const AGY_SUBMISSION: SubmissionPolicy = {
  typesWhileBusy: true,
  verifyMs: 8_000,
  busyInput: { mode: 'native_input' },
  keyAfterEnter: true,
  // An `@` with no letter or digit before it opens agy's list of files, and the message's Enter then picks its first row
  // instead of sending: `thanks @sam` became `thanks @docs/plan.md` (1.6.3). Not a space after every message: `/model ` takes
  // the current model instead of opening its list.
  opensList: /(?:^|[^\p{L}\p{N}])@[^@\s]*$/u,
}

/** Hooks live in the shared customization root. Pre/PostToolUse can deny tools, so omit them; PostInvocation is a model round, not a turn. Only our named block is replaced. */
export const AGY_HOOK_SETTINGS = {
  file: hookPath(hookEnvironment.AGY_CONFIG_DIR, 'hooks.json'),
  "engine": "agy",
  "schema": "named",
  "events": [
    "PreInvocation",
    "Stop"
  ],
  "timeout": 10,
  "eventFlag": "--agy-event",
  "block": "harness",
  "messages": {
    "current": "[hooks] agy lifecycle hooks already installed",
    "installed": "[hooks] installed agy lifecycle hooks → {file}",
    "after": "[hooks] (takes effect on the next agy session start)",
    "failed": "[hooks] failed to write agy hook file:",
    "malformed": [
      "[hooks] agy hooks file is invalid JSON; leaving it unchanged: {file}",
      "[hooks] fix the file, then restart harness login"
    ]
  }
} as const satisfies import('../kit/nativeHookSettings.js').NativeHookSettings

/**
 * Is the pane sitting idle?
 *
 * agy's transcript carries no end-of-turn marker at all - the `Stop` hook is the only one - so after a
 * daemon restart a folded history leaves the turn open forever, and the device tile spins with nothing
 * left to close it (measured: `turn_heartbeat` every second, indefinitely).
 *
 * The pane does know. Its bottom row reads `? for shortcuts` when the composer is free and
 * `esc to cancel` while a turn, a question or a permission prompt is live. Checked only at attach; the
 * live lifecycle stays on USER_INPUT -> Stop. Declared here, so the core reads it with no code of agy's: at attach, and in its
 * backstop for a final Stop that never came (core/turns/agyBackstop.ts).
 */
export function agyPaneIdle(capture: string): boolean {
  const tail = capture.replace(/\u001b\[[0-9;:]*[A-Za-z]/g, '').split('\n').filter((line) => line.trim()).slice(-4).join('\n')
  if (/esc to cancel/i.test(tail)) return false
  return /\?\s*for shortcuts/i.test(tail)
}
