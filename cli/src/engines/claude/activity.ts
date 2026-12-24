import { screenLines } from '../kit/composer.js'
import { claudeBoxBottom } from '../kit/pane.js'

/** Claude Code's own row under its box: its permission mode, or its shortcut hint. */
const FOOTER = /^ {2}(?:[⏵⏸]+ |\? for shortcuts)/
/** What it says still runs, one part of that row. With a sub-agent at work among them it is `2 background tasks`: no count. */
const RUNNING = /^\d+ (?:shell|monitor)s?(?:, \d+ (?:shell|monitor)s?)*$/
/** Its hint in that row while a turn is at work, also cut at the pane's edge. */
const INTERRUPT = /^(?:es?|esc(?: to?(?: i[a-z]*)?)?) ?…?$/
/** A row at the screen's edge with its spinner's glyph: a turn or sub-agents at work (`✻ Waiting for 1 background agent to
 *  finish`), or how its last turn ended. An answer's rows start with `●`, or two columns in. */
const SPINNER = /^[✢✳✶✻✽·*] /u
/** The one that says a turn is over: `✻ Brewed for 1m 9s · done 8:41 AM`. */
const DONE = /^\S \p{L}+ for \d+[dhms](?: \d+[dhms])*(?: ·|$)/u

/**
 * How many commands Claude Code's footer says run on after its turn (`⏵⏵ auto mode on · 1 shell, 1 monitor · ↓ to manage`,
 * 2.1.357), read on Windows, where the process table can't tell (#6127). 0 while a turn or a sub-agent is at work: the last
 * row over the box with the spinner's glyph says so, unless it is one that ends a turn. Not by [activity], which misses a
 * name with a path in it and a row that wraps, and takes an answer's list for a spinner.
 */
export function backgroundCommands(capture: string): number {
  // Most idle screens name neither, and are not taken apart for it.
  if (!/\d (?:shell|monitor)/.test(capture)) return 0
  const { lines } = screenLines(capture)
  const bottom = claudeBoxBottom(lines)
  if (bottom < 0) return 0
  const last = lines.slice(0, bottom).findLast((line) => SPINNER.test(line))
  if (last !== undefined && !DONE.test(last)) return 0
  // The last such row: a status line of the person's is drawn over it.
  const parts = lines.slice(bottom + 1).findLast((line) => FOOTER.test(line))?.trim().split(' · ') ?? []
  if (parts.some((part) => INTERRUPT.test(part))) return 0
  const counts = parts.find((part) => RUNNING.test(part))?.match(/\d+/g) ?? []
  return counts.reduce((sum, count) => sum + Number(count), 0)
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
