import type { ComposerState } from '../facets/screen.js'
import { screenLines, typedToken } from '../kit/composer.js'
import { claudeWindowsComposer } from '../kit/pane.js'

/**
 * A row of Claude Code's rule: all `─`, or `─` at both ends with text set in it. After `/rename`, Claude Code sets the
 * session's name in the prompt box's top rule with a single `─` after it (`───…─── my-renamed-buddy ─`, 2.1.317): read as
 * no rule, the box was never found, and every message typed into that agent was held as `prompt_hidden` while typing by hand
 * still worked (task #2428, 2026-11-03). So three at the start, and one at the end.
 */
export const CLAUDE_RULE = /^─{3,}(?:.*─)?$/
/** The prompt box's top rule over a draft Claude Code caps (2.1.339, #4815), read untrimmed: drawn at the edge. */
const CAPPED_RULE = /^─{3,} ↑ \d+ more ─+$/

export function composerState(capture: string): ComposerState {
  const { lines } = screenLines(capture)
  // On Windows its marker can be `>` (kit/pane.ts `claudeWindowsComposer`): a resent message was refused as
  // `prompt_hidden` there (DESKTOP-0TFH0OJ, 2026-10-23).
  const prompt = Math.max(lines.findLastIndex((line) => /^❯(?:\s|$)/.test(line)), claudeWindowsComposer(lines))
  let bottom = lines.findIndex((line, index) => index > prompt && CLAUDE_RULE.test(line.trim()))
  let draft: string[]
  if (prompt >= 1 && CLAUDE_RULE.test(lines[prompt - 1].trim()) && bottom >= 0) {
    draft = [lines[prompt].replace(/^[❯>]\s?/, ''), ...lines.slice(prompt + 1, bottom)]
  } else {
    // A draft taller than the box: from 2.1.339 Claude Code caps it, its top rule reads `─── ↑ 12 more ───` and the `❯`
    // row scrolls out of the box, which shows the draft's last rows, indented under the `❯`, down to the bottom rule; a
    // long `harness send` was typed and its Enter held as `prompt_hidden` (#4815). Only Claude Code's own rule, at the
    // edge: a row the person typed is indented. With no such rule, the draft is taller than the pane, as before 2.1.339
    // (2.1.289 passed `maxVisibleLines` only in its fullscreen renderer), and every row above the bottom rule is one of
    // its. Either way, a dialog's rows are indented by one column, the conversation's start at the edge.
    const top = lines.findLastIndex((line) => CAPPED_RULE.test(line))
    bottom = lines.findIndex((line, index) => index > top && CLAUDE_RULE.test(line.trim()))
    draft = lines.slice(top + 1, bottom)
    if (bottom < 1 || !draft.every((line) => !line || line.startsWith('  '))) return 'absent'
  }
  const below = lines.slice(bottom + 1)
  // Nothing ruled under the box: a dialog of Claude Code's own is drawn ruled, in its place.
  if (below.some((line) => CLAUDE_RULE.test(line.trim()))) return 'absent'
  const token = typedToken(draft.map((line) => line.trim()).join(' ').trim())
  const rows = below.map((line) => line.trim()).filter(Boolean)
  if (token.startsWith('/') && rows.some((row) => /^\/[\w:.-]/.test(row))) return 'popup'
  if (token.startsWith('@')) {
    const typed = token.slice(1).toLowerCase()
    // A file or agent suggestion, by what is typed after the `@`; with nothing typed yet, any row but the
    // footer's own (its mode and its hints).
    if (rows.some((row) => typed ? row.replace(/^@/, '').toLowerCase().startsWith(typed) : !/^(?:\?|⏵|esc\b)/.test(row))) return 'popup'
  }
  return 'ready'
}

