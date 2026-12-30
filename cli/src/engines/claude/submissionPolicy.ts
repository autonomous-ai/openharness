import type { StopPolicy, SubmissionPolicy } from '../facets/submission.js'

/**
 * Claude Code's submission timing, declared as data so the core times its decisions without loading the
 * reader. It takes typing while a turn runs and queues the message itself (its own queue is the one the
 * person sees), so the core types at once. Its window has been 3 s since the CLI's first release: a long
 * paste is collapsed to `[Pasted text]` before Enter counts as submit (lib/tmux.ts), and the prompt reaches
 * the transcript only after its UserPromptSubmit hooks have run.
 */
export const policy: SubmissionPolicy = {
  typesWhileBusy: true,
  pictures: { quote: path => `'${path.replaceAll("'", "'\\''")}'` },
  verifyMs: 3_000,
  busyInput: { mode: 'native_queue' },
  // In a turn or at rest, 0.1 s after its UserPromptSubmit hooks are done; ours took 0.5 to 1.4 s at 0.2 CPU (2.1.358, #6398).
  takesByPromptHook: true,
  // Two Escapes clear its box whole, `[Pasted text]` too; on an empty box they open its rewind list (2.1.358, #6252).
  clearKeys: ['Escape', 'Escape'],
  // It takes two Escapes 0.15 s apart as one clear (2.1.358, #6252).
  clearKeyGapMs: 150,
}

/**
 * Measured on 2.1.358 (__fixtures__/stop-*). Two quick Ctrl-C quit it, and two quick Esc at an idle empty box open its rewind
 * list. Esc ends the turn and keeps the box's words, and closes a permission or a question with the turn, which stay open at
 * Ctrl-C (#6141), its view scrolled up over them too (#6144), or drawn over words in the box (`draft_open`), where a
 * dialog's own keys go into the box (#6173). A list open over the box takes the first, and so does an MCP server's form,
 * which it closes. A message in its own queue goes at once as the next turn, with either key. With its view scrolled up over
 * words in the box, an idle one takes no notice of it. Its question on resuming (`resume_open`) stands in neither list, as
 * no turn runs there, its Esc resumes, and so does a second Ctrl-C (#6257): a Stop presses nothing.
 */
export const stop: StopPolicy = {
  key: 'Escape', over: ['permission_open', 'question_open', 'scrolled_open', 'draft_open', 'mcp_input_open'], closes: ['popup_open'],
  notStoppedText: "Claude Code didn't stop. Stop it in its terminal.",
  // Esc does nothing to a sub-agent once the turn is over. Ctrl-C ends it, but with words in the box only clears them.
  agents: { key: 'C-c', text: "Claude Code's sub-agents still run: its prompt has unsent text. Clear it in its terminal, then press Stop again." },
}
