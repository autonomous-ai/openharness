import type { SubmissionPolicy } from '../facets/submission.js'

/**
 * Codex's submission timing, declared as data so the core times its decisions without loading the reader.
 * It takes typing while a turn runs: it joined Claude Code here on 2026-09-15 (owner: a voice command spoken
 * while a Codex task ran sat invisible until the task ended); Codex has queued composer input since 0.36,
 * and a prompt that left the composer without a turn start is "queued by the TUI as a follow-up", not lost.
 * From 0.106 a message typed mid-turn steers the running turn (docs/in-flight-agent-input.md, #294); an
 * older or unknown release is native input, never claimed as steering.
 */
export const policy: SubmissionPolicy = {
  typesWhileBusy: true,
  verifyMs: 1_500,
  busyInput: { mode: 'native_input', steeringSince: [0, 106] },
  // The app's Stop (#6069). Ctrl-C quits a Codex that is idle, as one is when a Stop lands just as its turn ends, so Esc, the
  // key its working line names, and only while its turn goes on or an approval is open: Esc there is "No, and tell Codex
  // what to do differently", which ends the turn and runs nothing. A slash list open in the box takes the first Esc and
  // keeps the box's words; the next ends the turn. Measured through Harness with Codex 0.175.0 and 0.180.0, which Harness
  // starts with --no-daemon: the same on both (__fixtures__/stop-*).
  stop: { key: 'Escape', over: ['permission_open'], closes: ['popup_open'] },
}
