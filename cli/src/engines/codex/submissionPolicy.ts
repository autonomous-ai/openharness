import type { StopPolicy, SubmissionPolicy } from '../facets/submission.js'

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
  pictures: { quote: path => `'${path.replaceAll("'", "'\\''")}'` },
  verifyMs: 1_500,
  busyInput: { mode: 'native_input', steeringSince: [0, 106] },
  // A No or an Esc to its approval ends the turn and puts a message typed into it back in the box, unsent: measured with
  // 0.180.0 through Harness (__fixtures__/aborted-message-back-*). Claude Code 2.1.358 sends such a message as its next turn.
  abortGivesBack: true,
  // Any command but those it runs while a turn runs: the others it refuses there (`'/review' is disabled while a task is in
  // progress`), putting it back in the box or dropping it, as it does custom prompts and words it has no command for.
  // Measured with 0.180.0, typed into its pane at work (#6398).
  refusedWhileBusy: new RegExp(`^/(?!(?:${['agents', 'approve', 'archive', 'config', 'copy', 'daemon', 'diff', 'exit', 'experimental',
    'feedback', 'goal', 'hooks', 'ide', 'keymap', 'logout', 'mcp', 'memories', 'mention', 'model', 'new', 'permissions', 'persistent',
    'pets', 'plugins', 'presets', 'ps', 'pwd', 'quit', 'raw', 'rc', 'rename', 'side', 'skills', 'status', 'statusline', 'stop',
    'subagents', 'theme', 'title', 'tui', 'vim', 'voice', 'warnings'].join('|')})(?!\\S))[\\w:-]+(?!\\S)`),
}

/**
 * The app's Stop (#6069). Ctrl-C quits a Codex that is idle, as one is when a Stop lands just as its turn ends, so Esc, the
 * key its working line names, and only while its turn goes on or it asks: on an approval Esc is "No, and tell Codex what
 * to do differently", which ends the turn and runs nothing, and on a question it ends the turn, as its footer says. A
 * slash list open in the box takes the first Esc and keeps the box's words; the next ends the turn. A message waiting
 * under the working line is sent at once by Esc, as a new turn, so Ctrl-C then, which ends the turn and puts the message
 * back in the box, as long as the box holds nothing of the person's: Ctrl-C there only clears it, and the turn goes on.
 * Measured through Harness with Codex 0.175.0 and 0.180.0, which Harness starts with --no-daemon: the same on both
 * (__fixtures__/stop-*).
 */
export const stop: StopPolicy = {
  key: 'Escape', byBusy: true, waitingKey: 'C-c', over: ['permission_open', 'question_open'], closes: ['popup_open'],
  unsentText: "Codex didn't stop: its prompt has unsent text. Clear it in Codex's terminal, then press Stop again.",
  notStoppedText: "Codex didn't stop. Press Esc in its terminal.",
  // Esc ends the turn and leaves its commands running, as `background terminal running · /stop to close` says; /stop,
  // typed into the empty box, ends every one of them, an earlier turn's as well.
  endsBackground: '/stop',
  leftRunning: {
    others: 'Codex stopped, but its command still runs. Send /stop to end it and everything else it runs in the background.',
    unsent: 'Codex stopped, but its command still runs and its prompt has unsent text. Clear that in its terminal, then send /stop.',
    both: 'Codex stopped, but its command still runs and its prompt has unsent text. Clear that in its terminal, then send /stop. It ends everything Codex runs in the background.',
  },
}
