/**
 * agy's own dialogs, read off a real pane (1.6.3 and 1.1.14, `__fixtures__/`): a question and a permission.
 *
 *     Question                                         Command
 *     ──────────────────────────────                   ──────────────────────────────
 *     Question 1/1: Which colour do you prefer?        Requesting permission for:
 *                                                         echo hi && git push
 *     > 1. Red                                         origin main
 *       2. Green
 *       3. Write-in...                                 Run this command?
 *                                                      > 1. Yes, run command
 *       ↑/↓ Navigate · enter Select · esc Skip           2. No, cancel
 *
 *                                                        ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command
 *
 * What agy wraps goes on at the screen's edge; a choice, and each line of a command, starts further in. The shared parser
 * (engines/kit/questionPane.ts) is not asked: it reads one row of a command, and offered a plain yes to the rest (#6060).
 *
 * Selection is by digit: typing `3` on a live pane picked Blue immediately, with no Enter.
 */

import type { FoundDialog, PaneView, QuestionRow } from '../../lib/askQuestion.js'
import { earlierDialogEnd } from '../../lib/dialogEnd.js'
import { screenLines } from '../kit/composer.js'
import { permissionCard } from '../kit/questionPane.js'
import { beforeKey, brokenKeyAt, joined, locateAgySubagentPermission } from './subagentPermission.js'

/** `Question 1/1: <text>`: the `N/M` counter is what tells this dialog apart from an echoed prompt. */
const QUESTION = /^Question\s+\d+\/\d+:\s*(?=\S)/
const PERMISSION = 'Requesting permission for:'
/** What agy asks under a command, in both versions. */
const RUN_IT = /^(?:Run this command|Do you want to proceed)\?$/
/** `> 1. Red` / `  2. Green`; the caret marks the highlighted row and is not part of the label. */
const CHOICE = /^(?:> | {2})(\d+)\. +(\S.*)$/
const FOOTER = /^ {2}↑\/↓ Navigate\b/
const DECLINES = /^No\b/
/** agy hides a command's end: past four lines it says so, and past about a third of the pane's rows it ends the last one
 *  shown in dots alone. A command's own last dots look the same, so they count as agy's. */
const HIDDEN = /^\s*⋯ \(\d+ lines? hidden\)$|\.\.\.$/

const CUT_WORD = /(?<!\S)\S{16,}\.\.\.$/

/**
 * Rows that open a free-text editor.
 *
 * Dropped rather than offered: the device has no text input, so a "Write-in..." row is a dead end
 * there — the same call muse's "None of the above" forced.
 */
const WRITE_IN = /^write[- ]?in\b/i

export function parseAgyQuestionPane(capture: string): PaneView {
  return locateAgyQuestion(capture)?.view ?? null
}

/** `parseAgyQuestionPane`, with the row it anchored on: a sub-agent's permission, or the main agent's own dialog. */
export function locateAgyQuestion(capture: string): FoundDialog | null {
  return locateAgySubagentPermission(capture) ?? locateOwnDialog(capture)
}

function locateOwnDialog(capture: string): FoundDialog | null {
  const { lines } = screenLines(capture)
  const footer = lines.findLastIndex((line) => FOOTER.test(line))
  if (footer < 0) return null
  // Never past an earlier dialog's end: its heading is not this one's.
  const floor = earlierDialogEnd(lines, footer, footer) + 1
  const first = lines.slice(floor, footer).findLastIndex((line) => CHOICE.exec(line)?.[1] === '1') + floor
  if (first < floor) return null
  const rows = choices(lines.slice(first, footer))
  if (!rows) return null
  const above = lines.slice(floor, first)
  const view = permission(above, rows) ?? question(above, rows)
  return view && { view, at: footer }
}

/** The choices, each with what of it wrapped, or null unless all from 1 on are there and nothing else is. */
function choices(lines: string[]): QuestionRow[] | null {
  const found: string[][] = []
  for (const line of lines) {
    if (!line) continue
    const [, number, label] = CHOICE.exec(line) ?? []
    if (number) {
      if (Number(number) !== found.length + 1) return null
      found.push([label])
    } else if (/^\S/.test(line) && found.length) found.at(-1)!.push(line)
    else return null
  }
  return found.length < 2 ? null : found.map((words, k) => ({ number: String(k + 1), label: joined(words), checked: false }))
}

function question(above: string[], rows: QuestionRow[]): PaneView {
  const at = above.findLastIndex((line) => QUESTION.test(line))
  const words = above.slice(at).filter((line) => line)
  // What a long question wraps to is at the edge too.
  if (at < 0 || words.some((line) => /^\s/.test(line))) return null
  const offered = rows.filter((row) => !WRITE_IN.test(row.label))
  return offered.length < 2 ? null : { kind: 'question', question: joined(words).replace(QUESTION, ''), rows: offered, multi: false, typeRow: null }
}

function permission(above: string[], rows: QuestionRow[]): PaneView {
  const at = above.indexOf(PERMISSION)
  if (at < 0) return null
  const asked = above.findLastIndex((line) => line)
  const known = RUN_IT.test(above[asked])
  const drawn = above.slice(at + 1, known ? asked : undefined)
  while (drawn.at(-1) === '') drawn.pop()
  if (!drawn.some((line) => line)) return null
  const { text, cut } = command(drawn)
  // A command can hold the words it is read by: then where it starts and ends is not known.
  const doubtful = !known || drawn.some((line) => line.trim() === PERMISSION || RUN_IT.test(line.trim()))
  const whole = !cut && !doubtful && !HIDDEN.test(drawn.at(-1)!)
  const card = permissionCard({ header: PERMISSION.slice(0, -1), command: text, rows, whole,
    declineRow: rows.find((row) => DECLINES.test(row.label))?.number ?? null })
  return { kind: 'question', permission: true, ...card, command: text, whole, multi: false, typeRow: null }
}

/** The command off its [drawn] rows, and whether it was cut before a key that agy broke over two of them. */
function command(drawn: string[]): { text: string; cut: boolean } {
  const filled = drawn.filter((line) => line)
  const broken = brokenKeyAt(filled.map((line) => line.trim()))
  const shown = broken < 0 ? drawn : drawn.slice(0, drawn.indexOf(filled[broken]) + 1)
  const text = shown.map((line, k) => k === 0 ? line.trim() : line.startsWith('   ') || !line ? `\n${line.slice(3)}`
    : `${mayBeOneWord(shown[k - 1], line) ? '\n' : ' '}${line}`).join('')
  // A long word agy cut can be a key too, whose start alone no shape matches.
  return broken < 0 && !CUT_WORD.test(text) ? { text, cut: false } : { text: beforeKey(text), cut: true }
}

/** Whether agy may have broken a word between two rows: it does so in one longer than a row, which it gives rows of its
 *  own, and at a hyphen or a slash. Such rows are kept apart, so that a command never reads as another. */
function mayBeOneWord(row: string, next: string): boolean {
  return !/\s/.test(row.trim()) || /[-/]$/.test(row) || /^[-/]/.test(next)
}
