import { screenLines } from '../kit/composer.js'
import { claudeBoxBottom } from '../kit/pane.js'

/** Claude Code's own row under its box: its permission mode, or its shortcut hint. */
const FOOTER = /^ {2}(?:[⏵⏸]+ |\? for shortcuts)/
/** What it says still runs, a part of that row. */
const RUNNING = /^(\d{1,2}) (?:shells?|monitors?)$/
/** A row it starts at the screen's edge, and the one it ends a turn with while sub-agents are at work. */
const SAID = /^[⏺●✢✳✶✻✽·*] /u
const AGENTS_AT_WORK = /^\S Waiting for \d+ background agents? to finish$/

/**
 * How many commands Claude Code's footer says run on after its turn (`⏵⏵ auto mode on · 1 shell · 1 monitor · ↓ to manage`,
 * 2.1.357), read on Windows, where the process table can't tell (#6127). 0 while a turn or a sub-agent is at work, looked
 * for here in the last rows drawn above the box: 2.1.357 draws its box at the pane's bottom, and the blank rows between it
 * and a short conversation are more than the reading's `busy` looks past.
 */
export function backgroundCommands(capture: string): number {
  const { lines } = screenLines(capture)
  const bottom = claudeBoxBottom(lines)
  if (bottom < 0) return 0
  const above = lines.slice(0, bottom).filter((line) => line !== '')
  if (activity(above.join('\n')) || AGENTS_AT_WORK.test(above.findLast((line) => SAID.test(line)) ?? '')) return 0
  // The last such row: a status line of the person's is drawn over it.
  const parts = lines.slice(bottom + 1).findLast((line) => FOOTER.test(line))?.trim().split(' · ') ?? []
  return parts.includes('esc to interrupt') ? 0 : parts.reduce((sum, part) => sum + Number(RUNNING.exec(part)?.[1] ?? 0), 0)
}

/** Native live indicator, read only from the current footer. */
export function activity(screen: string): { label: string; indicator: string } | null {
  const lines = screen.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/)
  let end = lines.length
  // The expanded agent tree sits BELOW the prompt and can push the live
  // spinner out of the last 16 rows. Anchor to the actual input/footer pair,
  // retaining a short search above it instead of scanning old output.
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 64); i--) {
    if (/^\s*[❯›>](?:\s|$)/u.test(lines[i]) &&
        lines.slice(i + 1, i + 9).some(line => /shift\+tab to cycle|esc to interrupt/i.test(line))) {
      end = i
      break
    }
  }
  for (let i = end - 1; i >= Math.max(0, end - 16); i--) {
    const line = lines[i].trim()
    const match = /^[✢✳✶✻✽·*]\s+([\p{L}][\p{L}\p{N} '\u2019-]{0,55}(?:…|\.{3}))(?:\s+\([^\n]*\))?\s*$/u.exec(line)
    if (match) return { label: match[1].trim().replace(/…/g, '...'), indicator: line }
  }
  return null
}
