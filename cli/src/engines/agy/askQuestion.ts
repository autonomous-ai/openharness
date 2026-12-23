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
import { screenLines } from '../kit/composer.js'
import { permissionCard } from '../kit/questionPane.js'
import { isFooter, RULE } from './pane.js'
import { requestMark } from './requestMark.js'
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
 *  shown in dots alone. */
const HIDDEN = /(?:⋯\(\d+lines?hidden\)|\.\.\.)$/
/** The rows such an end can take in a narrow pane, its dots too. */
const HIDDEN_ROWS = 4
/** The longest command a card is given from agy's record. */
const CARD_LETTERS = 8_000
/** A letter a card can't show as what it is: a control one, one with no shape, any space but a plain one. */
const UNSEEN = /[^\P{C}\n]|[^\S \n]|\p{Default_Ignorable_Code_Point}|\u2800/u
/** The fewest letters of a word agy cut that are taken for a part of a key. */
const FRAGMENT = 8
/** The command an "always allow" row starts with, when agy cut it: a key can be in it, and the card has the command. */
const CUT_START = / '.*\. ?\. ?\. ?'/

/** A permission's keys, as far as a narrow pane shows them. */
const AMENDS = /^ {2}↑\/↓ Navigate · t/
const ALLOWS = /^Yes, (?:run command$|and always allow )/

const OTHER_SPACE = /[^\S\r\n ]|[\x7f-\x9f]/g
const codeOf = (space: string) => `<U+${space.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`
const SPACE_CODE = /<U\+[0-9A-F]{4}>/
const plainSpaces = (words: string) => words.replace(new RegExp(SPACE_CODE, 'g'), ' ')

/**
 * Rows that open a free-text editor.
 *
 * Dropped rather than offered: the device has no text input, so a "Write-in..." row is a dead end
 * there — the same call muse's "None of the above" forced.
 */
const WRITE_IN = /^write[- ]?in\b/i

/** [waiting]: the commands agy's own record says wait for the person (waitingCommands.ts), if it was asked and could say. */
export function parseAgyQuestionPane(capture: string, waiting?: readonly string[] | null): PaneView {
  return locateAgyQuestion(capture, waiting)?.view ?? null
}

/** `parseAgyQuestionPane`, with the row it anchored on: a sub-agent's permission, or the main agent's own dialog. */
export function locateAgyQuestion(capture: string, waiting?: readonly string[] | null): FoundDialog | null {
  return locateAgySubagentPermission(capture) ?? locateOwnDialog(capture, waiting ?? [])
}

function locateOwnDialog(capture: string, waiting: readonly string[]): FoundDialog | null {
  // Any space but a plain one is said by its code: read as a plain one, a command's row could be taken for agy's own.
  const { lines } = screenLines(capture.replace(OTHER_SPACE, codeOf))
  const footer = lines.findLastIndex((line) => FOOTER.test(line))
  if (footer < 0) return null
  // Live only with nothing but agy's footer under its keys, or a status line of the person's in its place.
  const below = lines.slice(footer + 1, lines.findLastIndex((line) => line) + 1)
  if (!isFooter(below)) return null
  // Never past an older dialog of agy's, which its keys end.
  const floor = lines.slice(0, footer).findLastIndex((line) => FOOTER.test(line)) + 1
  const first = lines.slice(floor, footer).findLastIndex((line) => CHOICE.exec(line)?.[1] === '1') + floor
  if (first < floor) return null
  const rows = choices(lines.slice(first, footer))
  if (!rows) return null
  const above = lines.slice(floor, first)
  const found = (view: PaneView): FoundDialog | null => view && { view, at: footer }
  const ruled = (at: number) => at > 1 && !above[at - 1] && RULE.test(above[at - 2])
  // A permission's choices are agy's own words: a command that holds a question's heading is never read as one. Each is read
  // from its first heading, so that no row of it is left out.
  const allows = AMENDS.test(lines[footer]) || rows.some((row) => ALLOWS.test(row.label))
  const asks = allows ? -1 : above.findIndex((line, k) => QUESTION.test(line) && ruled(k))
  const at = asks < 0 ? above.findIndex((line, k) => line === PERMISSION && !above[k - 1]) : asks
  if (at < 0) return null
  const said = above.slice(at)
  // A choice above the first is the real one: what was read as the first is a choice's own words, wrapped.
  if (said.some((line) => /^ {2}\d+\. /.test(line))) return null
  if (at === asks) return found(question(said, rows))
  return found(permission(said.slice(1), rows, waiting))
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
  return found.length < 2 ? null : found.map((words, k) => ({ number: String(k + 1), label: choiceWords(words, k + 1), checked: false }))
}

/** A choice's words. One that lost a key says its place, as a masked one does (lib/paneQuestionMask.ts): two that differed
 *  in it alone would be answered as one. */
function choiceWords(words: string[], place: number): string {
  const label = plainSpaces(joined(words))
  return label === plainSpaces(words.join(' ')) ? label : `(${place}) ${label}`
}

function question(said: string[], rows: QuestionRow[]): PaneView {
  const words = said.filter((line) => line)
  // What a long question wraps to is at the edge too.
  if (words.some((line) => /^\s/.test(line))) return null
  const offered = rows.filter((row) => !WRITE_IN.test(row.label))
  return offered.length < 2 ? null : { kind: 'question', question: plainSpaces(joined(words)).replace(QUESTION, ''), rows: offered, multi: false, typeRow: null }
}

function permission(said: string[], choices: QuestionRow[], waiting: readonly string[]): PaneView {
  const asked = said.findLastIndex((line) => line)
  const known = RUN_IT.test(said[asked] ?? '')
  const drawn = said.slice(0, known ? asked : undefined)
  while (drawn.at(-1) === '') drawn.pop()
  if (!drawn.some((line) => line)) return null
  // What the rows say can be a part, or another command's drawing. So it is known whole only when agy's own record has it.
  const { command: text, whole } = recorded(drawn, waiting) ?? { command: command(drawn), whole: false }
  const rows = choices.map((row) => ({ ...row, label: row.label.replace(CUT_START, " '…'") }))
  const last = rows.at(-1)!
  const card = permissionCard({ header: PERMISSION.slice(0, -1), command: text, rows, whole, declineRow: DECLINES.test(last.label) ? last.number : null })
  // Two commands can read alike with a key taken out of each, and an answer to one must not be taken for the other: the id
  // rests on `dialog`, which clients are sent, so it says which command this is and nothing of it.
  const which = requestMark([...drawn, ...choices.map((row) => row.label)].join('').replace(/\s/g, ''))
  return { kind: 'question', permission: true, ...card, command: text, whole, multi: false, typeRow: null, dialog: `${PERMISSION} command-${which}` }
}

const letters = (words: string) => words.replace(/\s/g, '')

/** The [waiting] command its [drawn] rows show, spaces aside: whole when they show all of it, not where agy hides its end.
 *  Nor while another command waits: in a low pane, the rows of the one agy asks about can read as the other's. Null when no
 *  command is theirs, or it could be two, and for one that a card can't show. */
function recorded(drawn: string[], waiting: readonly string[]): { command: string; whole: boolean } | null {
  const shown = letters(drawn.join(''))
  const all = waiting.filter((command) => letters(command) === shown)
  const start = shown.replace(HIDDEN, '')
  const found = new Set(all.length || !start || start === shown ? all : waiting.filter((command) => letters(command).startsWith(start)))
  const [command] = found
  return found.size !== 1 || command.length > CARD_LETTERS || UNSEEN.test(command) ? null : { command: command.trim(), whole: all.length === waiting.length }
}

/** The command off its [drawn] rows, up to a key agy broke over two of them, or cut. */
function command(drawn: string[]): string {
  const filled = drawn.flatMap((line, k) => line ? [k] : [])
  const broken = brokenKeyAt(filled.map((k) => drawn[k].trim()))
  let last = broken < 0 ? drawn.length - 1 : filled[broken]
  let cut = broken >= 0
  if (!cut && drawn.slice(-HIDDEN_ROWS).join('').endsWith('...')) {
    // The whole word goes, back over the rows it may take: its start alone is a part no shape matches.
    let length = /\S*$/.exec(drawn[last])![0].length - '...'.length
    while (last > 0 && !/\s/.test(drawn[last]) && !/^\s*$/.test(drawn[last - 1]) && mayBeOneWord(drawn[last - 1], drawn[last])) {
      length += /\S*$/.exec(drawn[--last])![0].length
    }
    cut = length >= FRAGMENT
    if (!cut) last = drawn.length - 1
  }
  const text = drawn.slice(0, last + 1).map((line, k) => k === 0 ? line.trim() : line.startsWith('   ') || !line ? `\n${line.slice(3)}`
    : `${mayBeOneWord(drawn[k - 1], line) ? '\n' : ' '}${line}`).join('')
  return cut ? beforeKey(text) : text
}

/** Whether agy may have broken a word between two rows: it does so in one longer than a row, which it gives rows of its
 *  own, and at a hyphen or a slash. Such rows are kept apart, so that a command never reads as another. */
function mayBeOneWord(row: string, next: string): boolean {
  return !/\s/.test(row.trim()) || /[-/]$/.test(row) || /^[-/]/.test(next)
}
