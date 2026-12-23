/** The `Messages to be submitted…` header Codex draws under its working line (#5520). It ends `(press esc to interrupt
 *  and send immediately)` too, so a pane wide enough to draw it on one line would read it as the working line. */
export const SUBMITTED_HEADER = /^• Messages to be submitted after next tool call\b/

/** Codex's working line, its words in the first group: its spinner and colours animate, so only the words count. Codex
 *  draws its status after the `)`: `· Running hook(s)` while the hook runs (the Windows captures, where it runs slower),
 *  `· 1 background terminal running · /ps to view · /stop to close` while a command runs, cut with `…` at the pane's
 *  edge anywhere, `)…` one column wider than the line (#5520). The queued block (asyncQuestions.ts) reads it too. */
export const WORKING_LINE = /^\s*[•◦⠁-⣿]\s+(.{1,60}?)\s+\([^\n]*\besc to interrupt\b[^\n]*\)(?: ?[·…][^\n]*)?\s*$/i

/**
 * Messages Codex holds under its working line, to send at the turn's next step (its `Messages to be submitted after next tool
 * call` block): Esc would send them at once as a new turn ("Model interrupted to submit steer instructions"), measured on
 * 0.175.0 and 0.180.0 (#6069). Read below the live working line only: the header quoted in an answer above it, or on an
 * idle screen, is no message waiting.
 */
export function messagesWaiting(screen: string): boolean {
  const lines = footer(screen)
  const working = workingAt(lines)
  return working >= 0 && lines.slice(working + 1).some((line) => SUBMITTED_HEADER.test(line.trim()))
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

export function backgroundCommands(screen: string): number {
  return Number(footer(screen).map((line) => BACKGROUND.exec(line)?.[1]).findLast((found) => found !== undefined) ?? 0)
}

/** Whether the turn waits on a command now, its cell live right above the working line. */
export function commandRunning(screen: string): boolean {
  const raw = screen.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '').split(/\r?\n/).slice(-16)
  const working = workingAt(raw.map(plain))
  const above = working > 0 ? raw.slice(0, working).findLast((line) => plain(line).trim() !== '') : undefined
  return above !== undefined && LIVE_COMMAND.test(above)
}

function plain(line: string): string {
  return line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
}

function footer(screen: string): string[] {
  return plain(screen.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')).split(/\r?\n/).slice(-16)
}

function workingAt(lines: string[]): number {
  return lines.findLastIndex((line) => !SUBMITTED_HEADER.test(line.trim()) && WORKING_LINE.test(line))
}

/** Native live indicator, read only from the current footer. */
export function activity(screen: string): { label: string; indicator: string } | null {
  const lines = screen.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/)
  const end = lines.length
  for (let i = end - 1; i >= Math.max(0, end - 16); i--) {
    const line = lines[i].trim()
    if (SUBMITTED_HEADER.test(line)) continue
    const match = WORKING_LINE.exec(line)
    if (match) return { label: match[1].trim().replace(/…/g, '...'), indicator: line }
  }
  return null
}
