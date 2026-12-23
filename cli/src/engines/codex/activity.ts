/** The `Messages to be submitted…` header Codex draws under its working line (#5520). It ends `(press esc to interrupt
 *  and send immediately)` too, so a pane wide enough to draw it on one line would read it as the working line. */
export const SUBMITTED_HEADER = /^• Messages to be submitted after next tool call\b/

/** Codex's working line, its words in the first group: its spinner and colours animate, so only the words count. Codex
 *  draws its status after the `)`: `· Running hook(s)` while the hook runs (the Windows captures, where it runs slower),
 *  `· 1 background terminal running · /ps to view · /stop to close` while a command runs, cut with `…` at the pane's
 *  edge anywhere, `)…` one column wider than the line (#5520). The queued block (asyncQuestions.ts) reads it too. */
export const WORKING_LINE = /^\s*[•◦⠁-⣿]\s+(.{1,60}?)\s+\([^\n]*\besc to interrupt\b[^\n]*\)(?: ?[·…][^\n]*)?\s*$/i

/** The header of Codex's queued follow-up inputs, drawn under its working line (0.175.0, asyncQuestions.ts). */
export const QUEUED_HEADER = /^• Queued follow-up inputs$/

/** The screen's rows as plain text, OSC and SGR stripped, each without its trailing spaces. */
const plainRows = (screen: string): string[] => screen.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
  .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/).map((line) => line.trimEnd())

/**
 * The row of Codex's live working line, or -1. It is read up from the screen's last row, past all Codex draws under it:
 * the messages waiting and the queued inputs, however many rows they take, the rules and the box, a list over the box,
 * and under the box its draft and footer. Each of those but the last two starts with its header, a rule or `›`, or two
 * columns in; the first row that doesn't is the working line, at the pane's edge as Codex draws it, or no turn goes on.
 * A fixed count of rows from the bottom missed it under long messages waiting, and under blank rows in a tall window
 * (#6069). A working line in the conversation above, or quoted in an answer, is never reached.
 */
function workingRow(lines: string[]): number {
  const box = lines.findLastIndex((line) => line.startsWith('›'))
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (/^[•◦⠁-⣿]/u.test(line) && WORKING_LINE.test(line) && !SUBMITTED_HEADER.test(line)) return i
    if ((box >= 0 && i > box) || !line || /^[\s›─]/u.test(line) || SUBMITTED_HEADER.test(line) || QUEUED_HEADER.test(line)) continue
    return -1
  }
  return -1
}

/**
 * Messages Codex holds under its working line, to send at the turn's next step (its `Messages to be submitted after next tool
 * call` block): Esc would send them at once as a new turn ("Model interrupted to submit steer instructions"), measured on
 * 0.175.0 and 0.180.0 (#6069). Read below the live working line only: the header quoted in an answer above it, or on an
 * idle screen, is no message waiting.
 */
export function messagesWaiting(screen: string): boolean {
  const lines = plainRows(screen), working = workingRow(lines)
  return working >= 0 && lines.slice(working + 1).some((line) => SUBMITTED_HEADER.test(line))
}

/** Native live indicator: Codex's live working line. */
export function activity(screen: string): { label: string; indicator: string } | null {
  const lines = plainRows(screen), working = workingRow(lines)
  const match = working < 0 ? null : WORKING_LINE.exec(lines[working])
  return match ? { label: match[1].trim().replace(/…/g, '...'), indicator: lines[working].trim() } : null
}
