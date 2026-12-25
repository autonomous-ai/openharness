import { stripVTControlCharacters } from 'node:util'
import { cellAdvance } from '../../lib/cellAdvance.js'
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
/** The bottom rule of a box that goes on below, as its top one says it of the rows above (`─── ↑ 12 more ───`, 2.1.339): by
 *  analogy, never recorded, and taken only to tell less of the box. */
const MORE_BELOW = / ↓ \d+ more /

/** The prompt box as drawn: its rows, its `❯` off the first, the index of its bottom rule, and whether some of its rows are out
 *  of sight; null with no box on screen. */
function composerBox(lines: string[]): { draft: string[]; bottom: number; cut: boolean } | null {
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
  return { draft, bottom, cut: cut || MORE_BELOW.test(lines[bottom]!) }
}

export function composerState(capture: string): ComposerState {
  const { lines } = screenLines(capture)
  const box = composerBox(lines)
  if (!box) return 'absent'
  return claudePopupOpen(box.draft, lines.slice(box.bottom + 1)) ? 'popup' : 'ready'
}

const cells = (text: string): number => Array.from(stripVTControlCharacters(text)).reduce((sum, letter) => sum + cellAdvance(letter.codePointAt(0)!), 0)
/** Whether an SGR turns reverse video on: a 7 of its own, not a colour's number. */
const reverses = (params: string): boolean => /(?:^|;)7(?:;|$)/.test(params.replace(/[34]8;(?:5;\d+|2;\d+;\d+;\d+)/g, ''))

/** The cell of the box's cursor, which Claude Code draws reversed: over all its [rows], each [width] wide, from the first after `❯ `;
 *  null with none drawn there, or a reversed cell before it. */
function cursorCell(rows: string[], width: number): number | null {
  for (const [index, row] of rows.entries()) {
    for (const sgr of row.matchAll(/\u001b\[([0-9;:]*)m/g)) {
      if (!reverses(sgr[1]!)) continue
      const cell = index * width + cells(row.slice(0, sgr.index)) - 2
      return cell < 0 ? null : cell
    }
  }
  return null
}

/** The rows of the prompt box, as many as it shows, none under them its own: its bottom rule ends it. Null with no box on screen. */
export function composerRows(capture: string): { rows: string[]; under: string[]; cut: boolean; cursor: number | null } | null {
  const { lines, raw } = screenLines(capture), box = composerBox(lines)
  if (!box) return null
  const { draft, bottom, cut } = box
  return { rows: draft, under: [], cut, cursor: cursorCell(raw.slice(bottom - draft.length, bottom), cells(lines[bottom]!)) }
}

