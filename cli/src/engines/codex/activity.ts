import { SgrCarry } from '../../lib/sgrCarry.js'
import { mutedAt } from '../kit/pane.js'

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

/** The screen's rows with their styles (OSC stripped), the same rows as plain text without trailing spaces, and whether the
 *  capture carries styles at all. */
function rows(screen: string): { raw: string[], lines: string[], styled: boolean } {
  const raw = screen.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '').split(/\r?\n/)
  return { raw, lines: raw.map((row) => row.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trimEnd()), styled: /\x1b\[[0-9;:]*m/.test(screen) }
}

/** Whether [raw], whose plain text is [line], is drawn as Codex draws its live working line: its `(` before the seconds or
 *  its `to interrupt)` muted. Not its label, which shimmers: as the light passes, a letter is drawn normal, bold, or a
 *  bright grey on a truecolor terminal (8 frames of 100 on 0.180.0, 50 ms apart, COLORTERM=truecolor), and the line read
 *  so dropped out. */
function liveDrawn(raw: string, line: string): boolean {
  const open = line.search(/\(\S/), end = line.search(/\bto interrupt\)/i)
  return (open >= 0 && mutedAt(raw, open)) || (end >= 0 && mutedAt(raw, end))
}

/**
 * The row of Codex's live working line, or -1. It is read up from the screen's last row, past all Codex draws under it:
 * the messages waiting and the queued inputs, however many rows they take, the rules and the box, a list over the box,
 * and under the box its draft and footer. Each of those but the last two starts with its header, a rule or `›`, or two
 * columns in; the first row that doesn't is the working line, at the pane's edge, or no turn goes on. A fixed count of
 * rows from the bottom missed it under long messages waiting, and under blank rows in a tall window (#6069). A working
 * line in the conversation above is never reached. One an answer draws, in a capture with its styles, is no live one:
 * Codex draws the live line's `(4s •` and `to interrupt)` dim, which an answer's words never are ([liveDrawn]).
 */
function workingRow({ raw, lines, styled }: ReturnType<typeof rows>): number {
  const box = lines.findLastIndex((line) => line.startsWith('›'))
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (/^[•◦⠁-⣿]/u.test(line) && WORKING_LINE.test(line) && !SUBMITTED_HEADER.test(line) && (!styled || liveDrawn(raw[i], line))) return i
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
  const drawn = rows(screen), working = workingRow(drawn)
  return working >= 0 && drawn.lines.slice(working + 1).some((line) => SUBMITTED_HEADER.test(line))
}

/** Codex's count of the commands it runs in the background, on its working line or under its last turn (`1 background
 *  terminal running · /ps to view · /stop to close`). The command a turn waits on counts among them, an earlier turn's
 *  left running counts too, and a Stop leaves the count as it was: 0.175.0 and 0.180.0 alike (#6069). */
const BACKGROUND = /\b(\d{1,3}) background terminals? running\b/
/** The command the turn waits on now, drawn right above the working line as Codex draws a command's cell: its bullet, then
 *  `Running` in bold (`• \x1b[1mRunning\x1b[0m sleep 30`), or dim beside words in the box (`\x1b[2m    ▸ Running sleep 33`).
 *  A command left running in the background reads `Started` there instead. Codex's own words saying "Running …" are never
 *  drawn so: read as no command, their Stop types no /stop. Read on the capture with its styles, as the Stop takes it. */
const LIVE_COMMAND = /^(?:\x1b\[[0-9;]*m)*\s*[•◦](?:\x1b\[[0-9;]*m)*\s+\x1b\[1mRunning\x1b\[0m\s|^(?:\x1b\[[0-9;]*m)*\x1b\[2m(?:\x1b\[[0-9;]*m)*\s+▸ Running\s/

/** The row Codex leaves the count on once no turn goes on: two columns in, nothing before the count, and after it only its
 *  ` · /ps to view`, or the pane's edge. */
const LEFT_RUNNING = /^ {2}\d{1,3} background terminals? running(?: ·|…|$)/

/** Whether row [at] is that row of Codex's own and not an answer's last one saying the same (#6127): Codex draws it dim and
 *  nothing else, in a capture with its styles, where a comment in an answer's code is grey or italic. tmux writes no style
 *  again that runs on from the row above, so those above count too. */
function leftDrawn({ raw, lines, styled }: ReturnType<typeof rows>, at: number): boolean {
  if (!LEFT_RUNNING.test(lines[at])) return false
  if (!styled) return true
  const carry = new SgrCarry()
  for (const row of raw.slice(0, at)) carry.feed(row)
  carry.feed(/^(?:\x1b\[[0-9;:]*m| )*/.exec(raw[at])![0])
  return carry.restore === '\x1b[2m'
}

/** The count on the live working line, or, with no turn going on, on the row Codex leaves it on right above the box and
 *  the rule over it. */
export function backgroundCommands(screen: string): number {
  const drawn = rows(screen), { lines } = drawn, working = workingRow(drawn), box = lines.findLastIndex((line) => line.startsWith('›'))
  const at = working >= 0 ? working : lines.findLastIndex((line, index) => index < box && line.trim() !== '' && !line.startsWith('─'))
  if (at < 0 || (working < 0 && !leftDrawn(drawn, at))) return 0
  return Number(BACKGROUND.exec(lines[at])?.[1] ?? 0)
}

/** Whether the turn waits on a command now, its cell live right above the working line. */
export function commandRunning(screen: string): boolean {
  const drawn = rows(screen), { raw, lines } = drawn, working = workingRow(drawn)
  const above = working > 0 ? lines.slice(0, working).findLastIndex((line) => line.trim() !== '') : -1
  return above >= 0 && LIVE_COMMAND.test(raw[above])
}

/** Native live indicator: Codex's live working line. */
export function activity(screen: string): { label: string; indicator: string } | null {
  const drawn = rows(screen), working = workingRow(drawn)
  const match = working < 0 ? null : WORKING_LINE.exec(drawn.lines[working])
  return match ? { label: match[1].trim().replace(/…/g, '...'), indicator: drawn.lines[working].trim() } : null
}
