import { join as hookPath } from 'node:path'
import { env as hookEnvironment } from '../../config/env.js'
/**
 * What the core knows of agy without loading its code: declared data, read in line on the hook path
 * (docs/design/2026-10-08-other-engines-out-of-core.md). It imports nothing of agy's code.
 */
import { join } from 'node:path'
import type { StopPolicy, SubmissionPolicy } from '../facets/submission.js'
import type { ProcessSessionLocation, TranscriptLocation } from '../kit/sessionLocation.js'
import type { WaitWatch } from '../otherEngines.js'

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

/**
 * Measured on 1.6.3. Two Ctrl-C quit it, and two quick Esc at an idle empty box open its rewind list. Esc ends the turn, keeps
 * the box's words and puts the queue back into it, over any words there, which are lost. A list open under the box takes the
 * first (__fixtures__/working-list-*).
 */
export const AGY_STOP: StopPolicy = {
  key: 'Escape', over: ['permission_open', 'question_open'], closes: ['popup_open'],
  unsentText: "Antigravity didn't stop: its prompt has unsent text. Clear it in its terminal, then press Stop again.",
  notStoppedText: "Antigravity didn't stop. Stop it in its terminal.",
  // Neither key ends one, and each leaves agy one key away from its rewind list or its end.
  agents: { text: "Antigravity's sub-agents can't be stopped from here. Stop them in its terminal." },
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
 * `esc to cancel` while a turn, a question or a permission prompt is live. Declared here, so the core reads it with no
 * code of agy's: at attach, and in its watch for a final Stop that never came (AGY_WAIT_WATCH, core/turns/waitBackstop.ts).
 */
export function agyPaneIdle(capture: string): boolean {
  const tail = paneRows(capture).slice(-4).join('\n')
  if (/esc to cancel/i.test(tail)) return false
  return /\?\s*for shortcuts/i.test(tail)
}

function paneRows(capture: string): string[] {
  return capture.replace(/\u001b\[[0-9;:]*[A-Za-z]/g, '').split('\n').filter((line) => line.trim())
}

/**
 * Does the pane show something of the turn still running?
 *
 * While agy waits on its own work it reads `? for shortcuts` as when it is done, so agyPaneIdle cannot tell the two
 * apart: that is how a turn waiting on a timer was closed 15 s in (#6051). Measured on 1.6.3, below the composer it
 * shows a tray row for each thing running, `● [14:35:52] 20s timer running`, `● [14:39:16] sleep 30 running` or
 * `● Agent(self: helper) · …`, and its footer counts them, `· 1 task(s) · /tasks` or `· 1 subagent · /agents`. The
 * count is cut from a narrow pane and gone under the person's own status line; the tray row is left in both. A turn
 * at work (`esc to cancel`) runs too. Rows above the composer are the transcript's, a finished turn's included.
 *
 * Not a turn boundary: a daemon command (`IsDaemon`) keeps its tray row after agy said it was fully idle. So this is
 * read only after a Stop that said agy still waits (AGY_WAIT_WATCH), never at attach.
 */
export function agyPaneRuns(capture: string): boolean {
  const rows = paneRows(capture)
  const composer = rows.findLastIndex((row) => /^>(\s|$)/.test(row))
  return (composer >= 0 ? rows.slice(composer + 1) : rows.slice(-4)).some((row) =>
    /esc to cancel/i.test(row)
    || /^\s*●\s*(\[\d{1,2}:\d{2}:\d{2}\]\s.*\brunning\b|Agent\()/.test(row)
    || /·\s*\d+\s+(task\(s\)|subagents?)\s*·/.test(row))
}

/**
 * How the core watches an agy turn after a Stop that said agy still waits (`fullyIdle: false`), for the final Stop
 * that one measured run never sent (core/turns/waitBackstop.ts). The turn stays open while the pane shows something
 * running, however long: a timer, a build or a "check again in 30 minutes" passes any fixed time, and closing it then
 * told a finish while agy still worked (#6051). The check slows to once a minute after 10 minutes of it.
 *
 * `limitMs`: a pane that shows neither running nor idle (unreadable, or the person's status line with no tray row)
 * closes the turn after 10 minutes of it. The longest gap between two wakes measured is about a minute (seven wakes
 * in 25 minutes), so ten is ten times that, and the same bound as before. Left open on purpose: a daemon command's
 * tray row with a final Stop that never came holds the turn until the next prompt or Stop.
 */
export const AGY_WAIT_WATCH: WaitWatch = {
  idle: agyPaneIdle, runs: agyPaneRuns, lines: 60,
  everyMs: 15_000, slowAfterMs: 10 * 60_000, slowEveryMs: 60_000, limitMs: 10 * 60_000,
}
