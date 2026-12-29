import type { ComposerState } from '../facets/screen.js'
import { screenLines } from '../kit/composer.js'
import { claudeCappedRule, claudePopupOpen, claudeTallDraftBottom, claudeWindowsComposer } from '../kit/pane.js'

/**
 * A row of Claude Code's rule: all `─`, or `─` at both ends with text set in it. After `/rename`, Claude Code sets the
 * session's name in the prompt box's top rule with a single `─` after it (`───…─── my-renamed-buddy ─`, 2.1.317): read as
 * no rule, the box was never found, and every message typed into that agent was held as `prompt_hidden` while typing by hand
 * still worked (task #2428, 2026-11-03). So three at the start, and one at the end.
 */
export const CLAUDE_RULE = /^─{3,}(?:.*─)?$/
/** The bottom rule of a box that goes on below, the cursor moved up in it, as its top one says it of the rows above
 *  (`─── ↑ 12 more ───`): 2.1.358. */
const MORE_BELOW = / ↓ \d+ more /

/** The row over the box 0.3 s after Ctrl+U or Enter took its words, the dialog that waited behind them not drawn yet in its place
 *  (`draft-plan-{clearing,sending}`, 2.1.358): that box is on its way out (#6162). */
const DIALOG_NEXT = /^\s*Waiting for permission…\s*$/

/** The prompt box as drawn: its rows, its `❯` off the first, the index of its bottom rule, whether it is drawn from its `❯`
 *  row, and whether some of its rows are out of sight; null with no box on screen. */
function composerBox(lines: string[]): { draft: string[]; bottom: number; whole: boolean; cut: boolean } | null {
  // On Windows its marker can be `>` (kit/pane.ts `claudeWindowsComposer`): a resent message was refused as
  // `prompt_hidden` there (DESKTOP-0TFH0OJ, 2026-10-23).
  const prompt = Math.max(lines.findLastIndex((line) => /^❯(?:\s|$)/.test(line)), claudeWindowsComposer(lines))
  let bottom = lines.findIndex((line, index) => index > prompt && CLAUDE_RULE.test(line.trim()))
  let draft: string[]
  const cut = !(prompt >= 1 && CLAUDE_RULE.test(lines[prompt - 1].trim()) && bottom >= 0)
  if (!cut) {
    draft = [lines[prompt].replace(/^[❯>]\s?/, ''), ...lines.slice(prompt + 1, bottom)]
  } else {
    // A draft taller than the box: from 2.1.339 Claude Code caps it, its top rule reads `─── ↑ 12 more ───` and the `❯`
    // row scrolls out of the box, which shows the draft's last rows, indented under the `❯`, down to the bottom rule; a
    // long `harness send` was typed and its Enter held as `prompt_hidden` (#4815). Only Claude Code's own rule, at the
    // edge: a row the person typed is indented, a dialog's by one column, the conversation's start at the edge.
    const top = claudeCappedRule(lines)
    if (top >= 0) {
      bottom = lines.findIndex((line, index) => index > top && CLAUDE_RULE.test(line.trim()))
      draft = lines.slice(top + 1, bottom)
      if (bottom < 1 || !draft.every((line) => !line || line.startsWith('  '))) return null
    } else {
      // With no such rule, a draft taller than the pane, as before 2.1.339 (2.1.289 passed `maxVisibleLines` only in its
      // fullscreen renderer), and every row above the bottom rule is one of its. A question taller than the pane in
      // 2.1.337's fullscreen renderer shows the same rows over its inner rule, its question and `❯` row cut; read as the
      // box, a message was typed into its free-text row (#4872). So the rule is the box's only over the box's own rows
      // (blank, its footer, a popup), which such a dialog never leaves; kit/pane.ts finds the box its dialogs are read
      // under the same way.
      bottom = claudeTallDraftBottom(lines)
      if (bottom < 0) return null
      draft = lines.slice(0, bottom)
    }
  }
  // Nothing ruled under the box: a dialog of Claude Code's own is drawn ruled, in its place.
  if (lines.slice(bottom + 1).some((line) => CLAUDE_RULE.test(line.trim()))) return null
  return { draft, bottom, whole: !cut, cut: cut || MORE_BELOW.test(lines[bottom]!) }
}

export function composerState(capture: string): ComposerState {
  const { lines } = screenLines(capture)
  const box = composerBox(lines)
  if (!box) return 'absent'
  return claudePopupOpen(box.draft, lines.slice(box.bottom + 1)) ? 'popup' : 'ready'
}

/** The rows of the prompt box, as many as it shows, none under them its own: its bottom rule ends it, and spans the pane. Its
 *  rows wrap two columns in from either edge (2.1.339: 56 columns at 60, 96 at 100), and only a box drawn from its `❯` row
 *  shows them all. Null with no box on screen, or one a dialog is about to take the place of ([DIALOG_NEXT]). */
export function composerRows(capture: string): { rows: string[]; under: string[]; wrapsAt: number; whole: boolean; cut: boolean } | null {
  const { lines } = screenLines(capture)
  const box = composerBox(lines)
  if (box?.whole && DIALOG_NEXT.test(lines[box.bottom - box.draft.length - 2] ?? '')) return null
  return box && { rows: box.draft, under: [], wrapsAt: [...lines[box.bottom].trim()].length - 4, whole: box.whole, cut: box.cut }
}

