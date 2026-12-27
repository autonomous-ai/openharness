import { userInfo } from 'node:os'
import { pathToFileURL } from 'node:url'
import type { FoundDialog, PaneView, QuestionRow, QuestionView } from '../facets/screen.js'
import { cellAdvance } from '../../lib/cellAdvance.js'
import { SgrCarry } from '../../lib/sgrCarry.js'
import { ruled, stripAnsi, stripColours } from './pane.js'
import { lettersMark, requestMark } from './requestMark.js'
import { earlierDialogEnd, HINT_START_RE, PERMISSION_FOOTER_RE, QUESTION_FOOTER_RE } from '../../lib/dialogEnd.js'

// Rows that exist in every dialog but can never BE an answer.
export const CHAT_ROW = /^chat about (this|these)$/i
// Claude writes "Type something.", Command Code "Type something..." — one trailing dot or three, and
// missing it costs the free-text row: a voice answer would have nowhere to go and the row would be
// offered on the device as if it were a real option.
// Claude "Type something.", Command Code "Type something...", OpenCode "Type your own answer", Hermes
// "Other (type your answer)". Same row in every dialog: it opens an editor instead of choosing, so it must
// never be offered to the device as a selectable label. Claude Code 2.1.339 says "Type something else"
// (engines/claude/__fixtures__/question-4opt-2.1.339-60x24.txt).
export const TYPE_ROW = /^(type something( else)?\.{0,3}|type your own( answer)?|other \(type your (own|answer)\))$/i
// A multi-select row's checkbox, `[ ]` or `[✔]`, after the row's number.
const BOX_ROW = /^\s*[❯›>↑↓]?\s*\d+\.\s+\[/

function norm(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').replace(/[.…]+$/, '').trim()
}

export function parseRow(line: string): QuestionRow | null {
  // Consume indentation once: two adjacent whitespace runs backtrack across
  // every possible split on the padded non-option lines in terminal captures.
  // Claude Code 2.1.339 marks the row a short pane cuts at its bottom `↓ 2. Postgres`, and one it cuts at its top
  // `↑ 2. Postgres` (engines/claude/__fixtures__/question-2opt-2.1.339-60x13.txt, #4872): still the row.
  const m = /^[❯›>↑↓]?\s*(\d+)\.\s+(.+?)\s*$/.exec(line.trimStart())
  if (!m) return null
  const raw = m[2]
  const box = /^\[([^\]])\]\s*(.*)$/.exec(raw)
  return {
    number: m[1],
    label: (box ? box[2] : raw).trim(),
    checked: !!box && box[1].trim() !== '',
  }
}

/** The columns `text` takes on screen. */
export function cells(text: string): number {
  let width = 0
  for (const char of text) width += cellAdvance(char.codePointAt(0)!)
  return width
}

/** The columns `text` takes at least: a letter's marks, a joined emoji's parts and a skin's tone take none (tmux 3.8). */
export const leastCells = (text: string): number =>
  cells(text.replace(/\u200d.|(?!\ufe0f)[\p{M}\p{Cf}\p{Emoji_Modifier}\u1160-\u11ff]/gu, ''))

/** The columns `text` takes at most: two for each letter but plain ones and the marks engines draw, and no end to a tab. */
export const mostCells = (text: string): number => /\p{Cc}/u.test(text) ? Infinity
  : text.replace(/[^\u0020-\u007e\u2500-\u257f\u2026\u00b7\u276f\u203a\u2018\u2019\u201c\u201d]/gu, '  ').length

/** How wide the pane is, as far as its capture shows: its widest line, with no trailing spaces. An engine that keeps a
 *  margin on its right on every line (Claude Code 2.1.339's fullscreen dialog stops 2 short of a 60-column pane) has its
 *  edge there. */
function paneWidth(lines: string[]): number {
  return lines.reduce((widest, line) => Math.max(widest, cells(line.trimEnd())), 0)
}

/** The pane's width, measured the first time a row's hung line asks for it: most rows have none, and measuring every line
 *  of a capture cost a permission prompt's read a third more (#5622). */
function widthOf(lines: string[]): () => number {
  let width = -1
  return () => (width < 0 ? (width = paneWidth(lines)) : width)
}

/** The column a row's number starts at. */
function numberColumn(line: string): number {
  return cells(/^\s*(?:[❯›>↑↓]\s*)?/.exec(line)![0])
}

/** Whether the numbered line `i` is the wrap of a row above it. A row's label may repeat a command's own words (`don't
 *  ask again for commands that start with `…``), and its wrap can read as a row (`1. No, stop`), whose digit presses
 *  another: it starts at or right of the label it wraps, where no row's number is. */
function wrapsAbove(lines: string[], i: number): boolean {
  // Down from 24 lines up, each numbered line is a row of its own or the wrap of the row it hangs under; a wrap's own
  // wrap too, and over a label's blank rows (a run of spaces in it). A line left of the row's label ends what hangs.
  let owner = -1
  for (let k = Math.max(0, i - 24); k <= i; k++) {
    if (!parseRow(lines[k])) {
      if (owner >= 0 && lines[k].trim() && cells(/^\s*/.exec(lines[k])![0]) < labelColumn(lines[owner])) owner = -1
      continue
    }
    const wrap = owner >= 0 && numberColumn(lines[k]) >= labelColumn(lines[owner])
    if (k === i) return wrap
    if (!wrap) owner = k
  }
  return false
}

/** The column the label of the row on `line` starts at. */
function labelColumn(line: string): number {
  return cells(/^\s*[❯›>↑↓]?\s*\d+\.\s+/.exec(line)![0])
}

/**
 * The row on line `i`, its label with every line the pane wrapped it onto (#5529). A line hung under a row's text is
 * its wrap only when the row's last line had no room for that line's first word: a line that fills the pane has none.
 * Otherwise it is drawn under the row by choice, as AskUserQuestion's descriptions and Claude Code's permission rows
 * are, and is not the label's. Claude Code 2.1.346 at 60 columns wraps `2. Wait here, then continue automatically at
 * Dec 17 at` onto `3:50pm` (engines/claude/__fixtures__/usage-limit-menu-2.1.346-60x20.txt).
 */
function readRow(lines: string[], i: number, width: () => number): QuestionRow | null {
  const row = parseRow(lines[i])
  if (!row) return null
  const column = labelColumn(lines[i])
  let label = row.label
  for (let last = lines[i], j = i + 1; j < lines.length; last = lines[j], j++) {
    const word = /^(\s*)(\S+)/.exec(lines[j])
    if (!word || cells(word[1]) < column || (parseRow(lines[j]) && numberColumn(lines[j]) < column)) break
    if (cells(last.trimEnd()) + 1 + cells(word[2]) <= width()) break
    label = `${label} ${lines[j].trim()}`
  }
  return { ...row, label }
}

/**
 * Read the CURRENT dialog off a pane capture. The capture includes scrollback (old dialogs, old plan
 * text), so everything is anchored to the LAST footer line — the only marker the live dialog always
 * paints at the bottom of the screen.
 */
/** "❯ 1. Submit" immediately followed by "2. Cancel" — Command Code's review screen, which carries no
 *  other marker. Returns the Submit row's number and where it sits, or null. */
function findSubmitPair(lines: string[]): { row: string; index: number } | null {
  for (let i = lines.length - 1; i >= 1; i--) {
    const row = parseRow(lines[i])
    if (!row || !/^submit$/i.test(row.label)) continue
    const next = parseRow(lines[i + 1] ?? '')
    if (next && /^cancel$/i.test(next.label)) return { row: row.number, index: i }
  }
  return null
}

/**
 * Claude Code's Submit tab under the bar it drew before its `Ask` line, by the row that submits, or null. 2.1.327 dropped
 * its line `Ready to submit your answers?` (claude/__fixtures__/README.md, #6158). A message may quote its words and a
 * model may name an option by them, so it is told by how it is drawn: its two rows the last text on the pane, and right
 * under the dialog's rule its bar, `✔ Submit` alone filled, then its bold heading.
 */
function findSubmitTab(capture: string, lines: string[]): { row: string; index: number } | null {
  const last = lines.findLastIndex((line) => line.trim())
  const submit = parseRow(lines[last - 1] ?? '')
  if (submit?.label !== 'Submit answers' || parseRow(lines[last])?.label !== 'Cancel') return null
  const rows = capture.split('\n')
  const rule = rows.slice(0, last).findLastIndex(ruled)
  if (rule < 0) return null
  const sgr = new SgrCarry()
  for (const row of rows.slice(0, rule + 1)) sgr.feed(row)
  const drawn = rows.slice(rule + 1, last - 1).map((row) => drawnRow(row, sgr))
  const heading = drawn.findIndex(({ text, bold }) => /^Review your answers\s*$/.test(text) && bold.startsWith('*'.repeat(19)))
  // A full bar wraps, so it is every row over the heading.
  const words = (row: string[]) => row.join(' ').replace(/\s+/g, ' ').trim()
  const bar = drawn.slice(0, Math.max(0, heading))
  const open = bar.map(({ text, filled }) => [...filled].map((on, i) => on === '*' ? text[i] : '').join(''))
  return /^← .* →/.test(words(bar.map(({ text }) => text))) && words(open) === '✔ Submit' ? { row: submit.number, index: last - 1 } : null
}

/** What the `Ask` line over a Claude Code question says (seen since 2.1.339, claude/__fixtures__/README.md). */
export interface AskBar {
  /** Each question's tab in order, whether it is drawn answered (` ✔`): none for one question, whose line has no tabs. */
  answered: boolean[]
  /** The tab on screen: a question's, from 1, or Submit's. 0 for one question without tabs. */
  open: number | 'submit'
}

/** Stands for the reversed tab while its row is split, as no header holds it. */
const REVERSED = '\u0000'

/**
 * The `Ask` line of the dialog drawn over row [at], or null where there is none or it can't be told for sure. Found by its
 * place, right under the dialog's rule, and its bold `Ask`, never by words: a message may quote one. A header is the
 * model's own words, so a tab is told by how it is drawn: a space on both sides of its header, one more between two tabs,
 * and the open one reversed, which nothing else says. A full line wraps, so tabs go on until a row that isn't tabs alone.
 * Three spaces inside a header read as two tabs: the places after it move on by one, the same at every look.
 */
export function askBar(rows: string[], at: number): AskBar | null {
  let rule = at
  while (rule >= 0 && !ruled(rows[rule])) rule--
  if (rule < 0 || !/^ {2}Ask /.test(plainRow(rows[rule + 1] ?? ''))) return null
  // An answered dialog's, left in the scrollback over one whose own top is gone.
  const dialog = rows.slice(rule, at).map(plainRow)
  if (earlierDialogEnd(dialog, dialog.length, dialog.length) >= 0) return null
  const sgr = new SgrCarry()
  for (const row of rows.slice(0, rule + 1)) sgr.feed(row)
  const first = drawnRow(rows[rule + 1], sgr)
  if (!first.bold.startsWith('  ***')) return null
  if (first.text.startsWith('  Ask · ')) return { answered: [], open: 0 }
  const tabs: string[] = []
  let open = 0
  for (let i = rule + 1; i < at; i++) {
    const drawn = i === rule + 1 ? first : drawnRow(rows[i], sgr)
    const row = barTabs(drawn, i === rule + 1 ? 6 : 2)
    if (!row) {
      // Under the bar stands a blank row, or words from the dialog's margin on. Any other row is more of the bar, and the
      // tab before it, whose header may be `Submit`, isn't its last.
      if (drawn.text.trim() && (drawn.text.startsWith('   ') || drawn.inverse.includes('*'))) return null
      break
    }
    if (row.open >= 0) {
      if (open) return null
      open = tabs.length + row.open + 1
    }
    tabs.push(...row.tabs)
  }
  if (!open || tabs.length < 2 || tabs.pop() !== 'Submit') return null
  return { answered: tabs.map((tab) => tab.endsWith(' ✔')), open: open > tabs.length ? 'submit' : open }
}

/** The headers on one row of the bar after its [margin], and which is reversed (-1: none), or null for any other row. */
function barTabs({ text, inverse }: { text: string; inverse: string }, margin: number): { tabs: string[]; open: number } | null {
  const from = inverse.indexOf('*'), to = inverse.lastIndexOf('*') + 1
  const reversed = from < 0 ? '' : text.slice(from, to)
  if (from >= 0 && (from < margin || inverse.slice(from, to).includes(' ') || !/^ \S(?:.*\S)? ?$/.test(reversed))) return null
  const row = from < 0 ? text : `${text.slice(0, from)} ${REVERSED} ${text.slice(to)}`
  const tabs = row.slice(margin).trimEnd().slice(1).split('   ')
  const open = tabs.indexOf(REVERSED)
  if (!row.startsWith('  ') || row[margin] !== ' ' || tabs.some((tab) => !/^\S(?:.*\S)?$/.test(tab)) || (from >= 0 && open < 0)) return null
  if (open >= 0) tabs[open] = reversed.trim()
  return { tabs, open }
}

const plainRow = (row: string): string => stripAnsi(row).replace(/\u00a0/g, ' ')

/** [row]'s text, and under each of its characters a `*` where it is bold, where it is reversed and where it is filled. */
function drawnRow(row: string, sgr: SgrCarry): { text: string; bold: string; inverse: string; filled: string } {
  const drawn = { text: '', bold: '', inverse: '', filled: '' }
  row.split(/(\u001b\[[0-9;:]*m)/).forEach((part, i) => {
    if (i % 2) return sgr.feed(part)
    const text = plainRow(part)
    drawn.text += text
    drawn.bold += (sgr.has('bold') ? '*' : ' ').repeat(text.length)
    drawn.inverse += (sgr.has('inverse') ? '*' : ' ').repeat(text.length)
    drawn.filled += (sgr.filled ? '*' : ' ').repeat(text.length)
  })
  return drawn
}

/** The tab bar of a footer-less dialog: "● Loại game | ◯ Review". Returns its LAST occurrence, or -1. */
function findTabBarDialog(lines: string[]): number {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    // Answered tabs turn into ✔. Each tab has its own glyph, which tells the bar from `● Bash(git log | head)` (#5828).
    if (!/^[●◯✔✓].*\|\s*[●◯✔✓]/.test(line)) continue
    // Only a tab bar with a numbered list under it is a question; the same glyphs appear in prose.
    for (let j = i + 1; j < lines.length && j - i <= 8; j++) {
      const row = parseRow(lines[j])
      if (row?.number === '1') return i
    }
  }
  return -1
}

/** Read a dialog that has no footer: question first, then the numbered rows, top-down from the tab bar. */
function parseDownward(lines: string[], tabBar: number): PaneView {
  let question = ''
  const rows: QuestionRow[] = []
  let checkbox = false
  const width = widthOf(lines)
  for (let i = tabBar + 1; i < lines.length; i++) {
    const row = readRow(lines, i, width)
    if (row) {
      if (BOX_ROW.test(lines[i])) checkbox = true
      rows.push(row)
      continue
    }
    // Between the tab bar and row 1 sits the question; after the rows start, plain lines are the option
    // descriptions and must not overwrite it.
    const line = lines[i].trim()
    if (!question && rows.length === 0 && line && !/^[─━-]{6,}$/.test(line)) question = line
  }
  if (!rows.length) return null
  const answerable = rows.filter((r) => !CHAT_ROW.test(r.label) && !TYPE_ROW.test(r.label))
  return {
    kind: 'question',
    question,
    rows: answerable,
    multi: checkbox,
    typeRow: rows.find((r) => TYPE_ROW.test(r.label)) ?? null,
  }
}

// \u2500\u2500 permission prompts \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

/**
 * A permission prompt is a QUESTION whose options are the approval choices \u2014 the shape amp and kilo
 * already ship (`engines/amp/askQuestion.ts`, `engines/kilo/askQuestion.ts`). It matters far more on a
 * remote machine than a question does: the CLI attaches to an agent the USER started, under the user's
 * own config and with no permission flag of ours (`engines/README.md`), so a blocking approval is the
 * normal state of a pane, not an edge case. Unparsed, the turn simply sits at `Processing` until someone
 * walks to the computer.
 *
 * Claude and Command Code draw it as a framed block ending in numbered rows, and it carries NONE of the
 * three anchors `parseQuestionPane` knows. Captured live (`__fixtures__/permission-claude.txt`):
 *
 *   \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
 *    Bash command                                    \u2190 the header: what kind of approval this is
 *
 *      curl -s https://api.coingecko.com/\u2026           \u2190 the argument, then a one-line description
 *      Fetch Bitcoin price from CoinGecko API
 *
 *    This command requires approval
 *
 *    Do you want to proceed?
 *    \u276f 1. Yes
 *      2. Yes, and don\u2019t ask again for: curl *
 *      3. No
 *
 *    Esc to cancel \u00b7 Tab to amend \u00b7 ctrl+e to explain
 *
 * Command Code differs only in wording (`permission-commandcode.txt`): header `Execute Shell Command`,
 * a sentence for the body, footer `\u2191/\u2193 navigate \u00b7 enter select \u00b7 ctrl+e explain`. Same frame, same rows \u2014
 * which is why one parser covers both instead of two near-copies that would drift apart.
 *
 * **The prose is not the anchor.** Every engine words it differently and Claude alone writes at least
 * three ("Do you want to proceed?", "Do you want to make this edit to README.md?", "Do you want to create
 * \u2026?"). The ROWS are: an approval always offers a way to say yes and a way to say no. That pair is the
 * signal, guarded by the dialog's own key hints so an ordinary numbered list in assistant output can never
 * be read as a prompt.
 */

/** The first row of an approval, measured across claude, commandcode, codex, devin, grok, amp and kilo. */
const APPROVE_RE = /^(yes|allow|approve|accept|proceed|run|continue)\b/i
/** \u2026and the row that declines it. Never dropped \u2014 see the rule amp's parser states: a device user given
 *  three ways to say yes and none to say no cannot answer the prompt at all. */
// `skip` is here because cursor's decline row is "Skip & tell the agent what to do instead" — an engine
// whose only way to refuse says neither "no" nor "reject" would otherwise fail the yes/no guard and its
// whole prompt would go unread.
// Claude's plan review does not use a negative verb at all: its only refusal
// row is "Tell Claude what to change". Keep `tell ... what to change` narrow so
// an ordinary numbered list beginning with "Tell" cannot become an approval.
const REJECT_RE = /^(no|reject|deny|decline|cancel|skip|don'?t|stop)\b|^tell\b.*\bwhat to change\b/i

/** Whether [label] is a row's that declines. */
export const declines = (label: string): boolean => REJECT_RE.test(label)

/** Rows shaped as an approval's: the first approves, another declines. */
export function offersApproval(rows: readonly QuestionRow[]): boolean {
  return rows.length > 0 && APPROVE_RE.test(rows[0].label) && rows.some((row) => REJECT_RE.test(row.label))
}
/** The solid rule that opens the frame. Deliberately NOT the dashed one (`\u254c`) that brackets an edit diff,
 *  which sits BELOW the header and would cost the title. */
const FRAME_RULE_RE = /^\s*[\u2500\u2501\u2550]{6,}\s*$/
/** Any rule, solid or dashed \u2014 used to skip them while reading the frame's contents. */
const ANY_RULE_RE = /^\s*[\u2500\u2501\u2550\u254c\u2504\u2508-]{6,}\s*$/
/** The dialog's own question line, and Command Code's `Press [ctrl+e] \u2026` hint: both sit between the
 *  header and the rows, and neither says what is being approved. */
const PERMISSION_PROSE_RE = /^((do|would) you\b|press \[)/i

/** The opening rule of the frame the rows at `start` sit in, or -1 when they have none of their own. */
function frameTop(lines: string[], start: number, floor: number): number {
  for (let i = start - 1; i > floor && start - i <= 25; i--) {
    if (FRAME_RULE_RE.test(lines[i])) return i
  }
  return -1
}

/** What a command's permission card is made of, read by an engine's own reader (#6063, #6060). */
export interface PermissionCardInput {
  /** The prompt's heading as the engine draws it: `Bash command`, `Bash command · from the worker agent`. */
  header: string
  /** The command, its rows joined by the engine's reader with their line breaks; never the model's description. */
  command: string
  /** Whether the reader is sure this is all of it: the hook's whole command, or both ends of its box on the screen. */
  whole: boolean
  rows: QuestionRow[]
  /** The number of the row that declines, answered from anywhere; null when the dialog has none Harness knows. */
  declineRow: string | null
}

// Letters a person cannot see on a card, or sees as another: control letters but the line break, format letters (bidi
// overrides and isolates, marks, zero-width spaces and joiners, the byte order mark), the line and paragraph separators,
// every space but the plain one (a no-break space is no word break to a shell), and the letters drawn as nothing (a
// filler, a blank braille cell, a variation selector). Each is shown as its code: dropped, `echo safe<RLO>; rm -rf ~`
// reads as another command than the one that runs.
const UNSEEN = /(?!\n)[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u2800]/u
const UNSEEN_ALL = new RegExp(UNSEEN.source, 'gu')
// Letters tmux draws wider than the engine counts them: a row of them runs on past the pane's edge, and the row under it is
// drawn over its end. Those where a cursor in tmux 3.3a, 3.4 or 3.7c moves further than unicode-width 0.2.1, Codex
// 0.180.0's, says: some hands and people, flags' letters, skin tones, circled numbers on black, marks a script writes after a
// letter, and letters of UNSEEN that take a cell, an emoji's mark (U+FE0F) but on its own emoji among them. A check mark, an
// arrow and most emoji are counted alike.
const RUNS_ON = /[\u261d\u26f9\u270c\u270d\u3248-\u324f\u{1f1e6}-\u{1f1ff}\u{1f3cb}\u{1f3cc}\u{1f3fb}-\u{1f3ff}\u{1f574}\u{1f575}\u{1f590}]|(?=\p{Grapheme_Extend})[\p{Mc}\p{Lm}]|[\u0d4e\ua8fa\u{111c2}\u{111c3}\u{1193f}\u{11941}\u{11a3a}\u{11a84}-\u{11a89}\u{11d46}\u{11f02}]|[\u00ad\u0605\u070f\u0890\u0891\u08e2\u3164\ufeff\uffa0]|(?<!(?![\u{1f6d8}\u{1fa70}-\u{1faff}])\p{Extended_Pictographic}|[\d#*](?=\ufe0f\u20e3))\ufe0f/u
// And those tmux draws narrower, or with no cell of their own: the engine leaves old letters of the screen standing in what
// it takes for the row it drew.
const FALLS_SHORT = /[\p{Mc}\u17a4\u17d8\u2630-\u2637\u268a-\u268f\u2d7f\u4dc0-\u4dff\u{110bd}\u{110cd}\u{1171e}\u{1d300}-\u{1d356}\u{1d360}-\u{1d376}\u{1fa89}\u{1fa8f}\u{1fabe}\u{1fac6}\u{1fadc}\u{1fadf}\u{1fae9}]/u
/** Whether [text] holds a letter whose cells can't be told: the pane counts it otherwise than its engine or, where its
 *  cells are counted [here], it may (from U+2600 on, one cell by `cellAdvance` may be two on the pane, a newer emoji's). */
const miscounted = (text: string, here = false): boolean => RUNS_ON.test(text) || FALLS_SHORT.test(text)
  || (here && [...text].some((letter) => letter >= '\u2600' && cells(letter) === 1))
/** Room that pushes the rest of a command out of sight on a small card: a run of spaces, an indent too, or empty rows. */
const SPACES_RUN = / {24}|\n(?: *\n){3}/
/** [text] with each letter a card can't show as itself written as its code, `<U+202E>`. */
export const shownLetters = (text: string): string =>
  text.replace(UNSEEN_ALL, (letter) => `<U+${letter.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`)

/**
 * A command's permission card: `Approve <heading>: <command>`, the command itself whole, with no cut, and the command as
 * the card shows it, which every client shows alone (the dial). When the reader is not sure it has the whole command, or
 * it holds a letter the card shows as its code (Builder09's review: such a command can read as another) or one whose width
 * the pane may count otherwise, it says so
 * first, and every row that approves (an "always allow" too) is answered on the computer, where the person sees what
 * runs; the declining row stays free.
 */
export function permissionCard({ header, command, whole, rows, declineRow }: PermissionCardInput):
  { question: string; rows: QuestionRow[]; command: string; whole: boolean } {
  const shown = shownLetters(command)
  // `Approve <heading>: <subject>`, as every engine's approval reads on a card (permissionTitle, amp's and Devin's).
  const line = `Approve ${shownLetters(header)}: ${shown}`
  if (whole && !UNSEEN.test(command) && !miscounted(command) && !SPACES_RUN.test(command)) return { question: line, rows, command: shown, whole: true }
  return {
    question: `Not the whole command: ${line}`,
    rows: rows.map((row) => row.number === declineRow ? row : { ...row, onComputer: true }),
    command: shown,
    whole: false,
  }
}

/**
 * [view]'s command card made again around [command] and [whole]: the same command masked (lib/paneQuestionMask.ts). The question and `command` always say the same. A
 * command card's rows are answered on the computer by permissionCard's word, and a row by the reader's own: a folder's
 * row that reads two ways (#6166). A card is made again only as whole as it was or less, so a row's mark is kept.
 */
export function recardCommand(view: QuestionView & { command: string }, command: string, whole: boolean): QuestionView {
  const line = view.question.replace(/^Not the whole command: /, '')
  const header = line.slice('Approve '.length, line.length - ': '.length - shownLetters(view.command).length)
  const rows = view.rows
  // A held card (ReadCommand.held) keeps its words, and its yes the computer's.
  const held = view.whole === false && line === view.question
  const card = permissionCard({ header, command, whole: whole && (held || view.whole === true), rows, declineRow: declining(rows)?.number ?? null })
  return { ...view, ...card, whole: card.whole && !held }
}

/** [view]'s card while its pane is not drawn anew (#6247), or with a link among its rows (`linksOf`, [why]): not whole, each
 *  row but one that declines answered on the computer, and a mark of its own, so the same dialog drawn is told anew; itself
 *  where that takes nothing from it. */
export function heldCard(view: QuestionView, why = 'undrawn'): QuestionView {
  const card = view.command === undefined ? view : recardCommand({ ...view, command: view.command }, view.command, false)
  const rows = card.rows.map((row) => declines(row.label) ? row : { ...row, onComputer: true as const })
  return JSON.stringify([card.question, rows]) === JSON.stringify([view.question, view.rows]) ? view
    : { ...card, rows, mark: requestMark(JSON.stringify([view.mark, why])) }
}

/** Whether [view]'s command was read whole, its yes the computer's or not: a held card (ReadCommand.held) keeps its words. */
export const readWhole = (view: QuestionView): boolean =>
  view.whole === true || (view.whole === false && !view.question.startsWith('Not the whole command: '))

/** [held]: read whole, but for whether its first rows are its own (CODEX_MARK_RE).
 *  [once]: Codex's, over rows it settles every break of: the command on one row, and the number of the row it says it in
 *  (codexOnce); no such number for one read with its breaks, as it was drawn (codexAsDrawn). */
interface ReadCommand { header: string; command: string; whole: boolean; held?: boolean; once?: { command: string; row?: string } | null }

// The row that declines an approval: Codex's MCP tool says Cancel.
const DECLINE_RE = /^(?:No|Cancel)\b/
/** The row of an approval of Claude Code's or Codex's that declines it: its last, as both draw it, or none. A numbered line
 *  over its rows, a reason's or the talk's, reads as a row where its own first ones are off the pane, never as the last. */
const declining = (rows: readonly QuestionRow[]): QuestionRow | undefined => rows.slice(-1).find((row) => DECLINE_RE.test(row.label))

/** A command dialog's card, its question and rows from `permissionCard`; any other dialog keeps `question` and its rows. */
function commandCard(read: ReadCommand | null, rows: QuestionRow[], question: string): Pick<QuestionView, 'question' | 'rows' | 'command' | 'whole'> {
  if (!read) return { question, rows }
  const declineRow = declining(rows)?.number ?? null
  const card = permissionCard({ ...read, rows, declineRow })
  // The same words as with its mark on row 1, so an arrow key doesn't make it another request.
  return !card.whole || !read.held ? card
    : { ...card, whole: false, rows: rows.map((row) => row.number === declineRow ? row : { ...row, onComputer: true }) }
}

// Claude Code draws a command's dialog as its frame, its heading on the next row, the model's words, a dashed rule, the
// command, a dashed rule, its notes and `Do you want to proceed?`: the command behind one space, or every row of it behind
// a `\u2502 ` gutter (`oneLine` says when; engines/claude/__fixtures__/permission-*). A command card is whole only where each
// of those rows is in its place: what can't be told row by row isn't (#6063).
const DASHED_RULE_RE = /^\s*\u254c{6,}\s*$/
const COMMAND_HEADER_RE = /^\S+ command\b/
const PROCEED_RE = /^\s*Do you want to proceed\?\s*$/
const GUTTER_RE = /^ \u2502(?: |$)/

/** [row] without the plain spaces a pane fills it with: any other blank at its end is the command's own, a word of it to a
 *  shell, and its card shows it by its code (UNSEEN). */
function unfilled(row: string): string {
  let end = row.length
  while (end > 0 && row[end - 1] === ' ') end--
  return row.slice(0, end)
}

const trimmedRows = (rows: string[]): string[] => {
  let a = 0, b = rows.length
  while (a < b && !unfilled(rows[a])) a++
  while (b > a && !unfilled(rows[b - 1])) b--
  return rows.slice(a, b)
}

/** Whether [row] alone in its box stands behind a gutter for its length: over 80 cells, the gutter's three aside. */
const longRow = (row: string): boolean => GUTTER_RE.test(row) && leastCells(row.trimEnd()) > 83

/** The command in a box's rows as Claude Code draws them, or null where a row isn't. */
function claudeBox(rows: string[]): string | null {
  if (rows.length === 1 && !longRow(rows[0])) return rows[0].startsWith(' ') ? unfilled(rows[0].slice(1)) : null
  if (rows.length === 0 || !rows.every((row) => GUTTER_RE.test(row))) return null
  return rows.map((row) => unfilled(row.replace(GUTTER_RE, ''))).join('\n')
}

/**
 * The command of one line in [rows] with no gutter, or null where it can't be told. Claude Code draws a gutter once a
 * command holds a line break or is over 80 cells (2.1.348 to 2.1.358; __fixtures__/permission-boxes-*), and wraps the rest at
 * [most] cells: a blank it wraps at leads the next row, a word no row holds is cut. Only rows it would draw so again go together.
 */
function oneLine(rows: string[], most: number): string | null {
  const own = rows.map((row) => row.slice(1).replace(/(?<! ) +$/, '')), line = own.join('')
  if (!line || cells(line) > 80 || !rows.every((row) => /^ (?!\u2502)/.test(row))) return null
  if (miscounted(line, true)) return null
  const drawn = ['']
  const add = (text: string) => { if (cells(drawn.at(-1)! + text) > most) drawn.push(''); drawn[drawn.length - 1] += text }
  for (const word of line.match(/ ?[^ ]+| /g)!) {
    if (cells(word) <= most) { add(word); continue }
    if (word[0] === ' ' && cells(drawn.at(-1)!) >= most - 1) drawn.push('')
    for (const letter of word) add(letter)
  }
  return drawn.join('\n') === own.join('\n') ? line : null
}

// Claude Code draws its own rows, the frame and the dashed rules, from the pane's first column, and every row of the
// words and of the command after a space: the frame is never one inside them.
const CLAUDE_FRAME_RE = /^\u2500{6,}\s*$/

// Claude Code 2.1.357's dialogs but a command's that keep their yes from afar, each carded by what its yes is for, read
// from its own rows as a command is: the rows between its heading and its first dashed rule (a short pane drops their
// blank rows), and the box's between the rules. One whose rows aren't as the dialog draws them, a long name wrapped onto
// the next row or cut with `…` by Claude Code itself, isn't whole (engines/claude/__fixtures__/permission-<tool>-2.1.357-*).
// `Tool use` is known as an MCP server's tool, named with its server, or a web search.
const FETCH_ASKS_RE = /^ Do you want to allow Claude to fetch this content\?$/
const FETCH_HOST_RE = /^ Claude wants to fetch content from (\S+)$/
const FILE_ASKS_RE = /^ Do you want to (?:make this edit to|create|overwrite) (.+)\?$/
// Claude Code's rows that name a folder (2.1.357's binary), as they start and whole.
const CLAUDE_SCOPE_START_RE = /^Yes, (?:allow reading from|and (?:always )?allow access to)(?: |$)/
const CLAUDE_SCOPE_RE = /^Yes, (?:allow reading from|and (?:always )?allow access to) \S.* (?:during this session|from this project)$/
// Claude Code's own warnings that a change isn't shown whole (2.1.357's binary): a dialog with one is the computer's.
const CLAUDE_UNSHOWN_RE = /cannot be (?:reviewed|shown in full)|too (?:large|much) to (?:preview|show)|too deeply nested to render|could not be parsed for preview|was not previewed|approving will write/
const TOOL_SUBJECT_RE = /^ \S.* \u2014 .+ \(MCP\)$/
// A web search names its words over the box, behind a gutter, wrapped onto a second row where they don't fit (2.1.358 at
// 43 columns; past two rows it cuts them with `\u2026`), and its call in the box (`Web Search("<words>")`). In a pane up to 96
// columns wide it closes with `\u2502 This tool: Web Search` (2.1.351 on, 2.1.345 drew none: engines/claude/__fixtures__/permission-search-*).
const SEARCH_HEAD = ' \u2502 Claude wants to search the web for: '
const SEARCH_CALL_RE = /^ Web Search\("(.*)"\)$/
const SEARCH_TAIL = ' \u2502 This tool: Web Search'

/** A search's words from its rows over the box [heads] and in it [boxes], each as drawn, or null where they can't be told:
 *  one row, or two whose join is the words of its call alone on its row, since a break inside a word reads as one at a
 *  space. */
function searchWords(heads: string[], boxes: string[]): string | null {
  if (heads.length === 1) return heads[0].startsWith(SEARCH_HEAD) ? heads[0].slice(SEARCH_HEAD.length) : null
  const call = boxes.length === 1 ? SEARCH_CALL_RE.exec(boxes[0])?.[1] : undefined
  if (heads.length !== 2 || call === undefined || !/^ \u2502 \S/.test(heads[1])) return null
  return `${heads[0]} ${heads[1].slice(3)}` === `${SEARCH_HEAD}${call}` ? call : null
}

/** The card of a Claude Code dialog headed `heading` under its frame at `top` that a subject names, or null for any
 *  other heading. */
function claudeSubject(lines: string[], raw: string[], heading: string, top: number, rules: number[], start: number): ReadCommand | null {
  const twoRules = rules.length === 2 && rules[0] > top + 1
  // Its rows over the box, and the box's, each as drawn and as shown.
  const head = twoRules ? range(top + 2, rules[0]).filter((i) => lines[i].trim()) : []
  const box = twoRules ? range(rules[0] + 1, rules[1]).filter((i) => lines[i].trim()) : []
  const row = (i: number) => lines[i].trimEnd()
  const shown = (i: number) => unfilled(raw[i]).replace(/^ /, '')
  // Claude Code wraps its text a cell short of its frame, which spans the pane. The frame's row is only `─`
  // (CLAUDE_FRAME_RE), so its width is the frame's.
  const wrap = cells(lines[top].trimEnd()) - 1
  const drawn = (at: number[], indent: RegExp) => at.every((i) => indent.test(raw[i]))
    ? wrappedPath(at.map((i) => ({ line: lines[i], text: unfilled(raw[i]).replace(indent, '') })), wrap) : null
  // Its question, last under its box, over the rows its pane broke it on (2.1.358 at 43 cells, before an Edit's file): each
  // short of the wrap, so broken at a space. A row full to it may have broken inside a name too, and isn't joined (#6172).
  const under = twoRules ? range(rules[1] + 1, start).filter((i) => lines[i].trim()) : []
  const ask = under.findLastIndex((i) => /^ Do you want to /.test(lines[i]))
  const asking = under.slice(ask)
  const joined = asking.length > 1 && asking.every((i, k) => i === asking[0] + k && (k === asking.length - 1 || cells(row(i)) < wrap))
    ? drawn(asking, /^ (?=\S)/) : null
  const asked = asking.length === 1 ? row(asking[0]) : ` ${joined ?? ''}`
  // Between its box and its question, no row it doesn't draw (an MCP tool's `About the …` and its description, behind
  // a gutter, are its own); and none of its warnings anywhere, over two rows either.
  const name = heading.replace(TEAMMATE_RE, '')
  // An ask rule's paragraph (askRule) is all of a fetch's tail, and the last block of a tool's, over its `This tool` row.
  const all = under.slice(0, ask)
  const block = name === 'Fetch' ? (askRule(lines, all) ? all : null) : name === 'Tool use' ? toolRule(lines, all, rules[1]) : null
  const tail = block ? all.filter((i) => !block.includes(i)) : all
  const own = (i: number, k: number) => name === 'Tool use'
    && (k === 0 ? /^ About the \S/.test(row(i)) || (tail.length === 1 && row(i) === SEARCH_TAIL) : /^ \u2502 /.test(row(i)))
  const plain = tail.every((i, k) => own(i, k))
    && !CLAUDE_UNSHOWN_RE.test(range(top + 1, start).map((i) => lines[i].trim().replace(/^\u2502 /, '')).join(' '))
  const card = (command: string | null, layout: boolean, header = heading): ReadCommand => ({ header, command: command ?? '\u2026',
    whole: command !== null && layout && plain && twoRules && !command.includes('\u2026') && !/^\u2502/.test(command) })
  switch (name) {
    case 'Fetch': {
      // The host it names, then the address on its `url:` row or the one under it, then its prompt's rows: the address
      // with its query whole, its host the one named and the one a row that doesn't ask again names.
      const host = head.length === 1 ? FETCH_HOST_RE.exec(row(head[0]))?.[1] : undefined
      const inline = box.length > 0 && /^ url: \S+$/.test(row(box[0]))
      const at = inline ? box[0] : box.length > 1 && /^ url:$/.test(row(box[0])) && /^ \S+$/.test(row(box[1])) ? box[1] : -1
      const url = at < 0 ? null : shown(at).replace(/^url: /, '')
      const next = box[box.indexOf(at) + 1]
      const named = lines.slice(start).join('\n').match(/don't ask again for (\S+)\s*$/m)?.[1]
      // written() is asked only once hostOf() gave the host: [url] is then an address new URL reads.
      return card(url, host !== undefined && hostOf(url) === host && written(url!) && (named === undefined || named === host)
        && (next === undefined || row(next).startsWith(' prompt: ')) && FETCH_ASKS_RE.test(asked))
    }
    case 'Edit file':
    case 'Create file':
    case 'Overwrite file':
    case 'Edit notebook': {
      // The file, the one its question names; a notebook's change on the row under it.
      // One row, or rows behind a gutter where its name wraps.
      const notebook = name === 'Edit notebook'
      const at = notebook ? head.slice(0, -1) : head
      const file = at.length === 1 && /^ \S/.test(row(at[0])) && !/^ \u2502/.test(row(at[0])) ? shown(at[0])
        : at.length > 1 ? drawn(at, /^ \u2502 /) : null
      const named = FILE_ASKS_RE.exec(asked)?.[1]
      // Broken at one place each, the two may have lost the same blanks of a name: the file is then sure on one row alone.
      return card(file, file !== null && named !== undefined && (file === named || file.endsWith(`/${named}`))
        && (asking.length === 1 || at.length === 1 || !named.includes(' '))
        && (!notebook || (head.length > 1 && /^ (?!\/)\S.*\bcell\b/.test(row(head[head.length - 1])))))
    }
    case 'Read file': {
      // Its call alone in the box, over as many rows as its path wraps onto; where the links on it lead, `linksOf` asks.
      const call = box.length > 0 && box.every((i) => /^ \S/.test(lines[i])) && /^ Read\(/.test(lines[box[0]])
        ? wrappedPath(box.map((i) => ({ line: lines[i], text: shown(i) })), wrap) : null
      return card(call !== null && /^Read\((.+)\)$/.test(call) ? call : null, head.length === 0 && PROCEED_RE.test(asked))
    }
    case 'Tool use': {
      // Its search, carded by its words (`Approve web search: <words>`), or its tool with its server, alone over the box. A
      // tool's title is its server's to word: a row naming more than one server and tool reads either way.
      const words = searchWords(head.map((i) => unfilled(raw[i])), box.map((i) => unfilled(raw[i])))
      if (words !== null) return card(words, PROCEED_RE.test(asked), heading.replace(/^Tool use/, 'web search'))
      const subject = head.length === 1 ? TOOL_SUBJECT_RE.exec(row(head[0])) : null
      const one = subject !== null && row(head[0]).split(' \u2014 ').length === 2 && row(head[0]).split('(MCP)').length === 2
      return card(subject == null ? null : shown(head[0]), one && PROCEED_RE.test(asked))
    }
    default:
      return null
  }
}

// Claude Code 2.1.326 on draws a read's path as a link to its file in a Harness pane (OSC 8, ended by ESC \\), each of its
// rows' parts a link of its own to the whole path (engines/claude/__fixtures__/permission-read-*-2.1.358-*).
const FILE_LINK_RE = /\u001b\]8;[^;\u001b\u0007]*;([^\u001b\u0007]*)\u001b\\([^\u001b\u0007]*)\u001b\]8;;\u001b\\/g

/** [row] with each well-formed link in it dropped, its drawn text kept, and the targets of those links. Any other escape
 *  stays in the row, a letter no card shows. */
function fileLinks(row: string): { row: string, targets: string[] } {
  const targets: string[] = []
  return { row: row.replace(FILE_LINK_RE, (_, target: string, text: string) => { targets.push(target); return text }), targets }
}

/** [path]'s own file address, or null for a path that has none: on Windows asking throws for one (`\\srv`). */
function fileAddress(path: string): string | null {
  try { return pathToFileURL(path).href } catch { return null }
}

/**
 * The rows of an approval's own that hold a link's code, or null for none: a link leads to a place no card names, so its
 * yes is given on the computer (`heldCard`). Its own are its title or heading down to its last choice. Not the words of
 * Codex's reason, over what it asks for, which are the model's and on no card, nor the call of Claude Code's read card
 * whose links all lead to the path it names: the path as drawn or its own file address (`%20` for a space, #6177's captures).
 */
function linksOf(view: QuestionView, lines: string[], raw: string[], capture: string, start: number, engine: PlacedEngine | undefined): string | null {
  const framed = engine === 'codex' ? -1 : claudeTop(lines, start)
  const top = framed >= 0 ? framed : range(0, start).findLast((i) => codexTitle(lines, i)) ?? start
  const last = view.rows.at(-1)?.number
  let end = range(start, lines.length).find((i) => parseRow(lines[i])?.number === last) ?? start
  while (end < lines.length && lines[end].trim()) end++
  const path = engine === 'claude' && /^Approve Read file\b/.test(view.question) ? /^Read\((.+)\)$/.exec(view.command ?? '')?.[1] : undefined
  const drawn = stripColours(capture).split('\n')
  const asked = framed >= 0 ? top : range(top, start).find((i) => /^ {2}(?:\$|Destination:)/.test(lines[i])) ?? top
  // The first row left out and the row after the last: of the reason, or of the read's call.
  const from = range(top, start).find((i) => framed < 0 ? i < asked && /^ {2}Reason: /.test(drawn[i]) : path !== undefined && /^ Read\(/.test(lines[i])) ?? start
  let to = from
  while (to < (framed < 0 ? asked : start) && lines[to].trim() && !DASHED_RULE_RE.test(lines[to])) to++
  const led = range(top, end).filter((i) => {
    if (drawn[i] === raw[i]) return false
    if (i < from || i >= to) return true
    if (framed < 0) return false
    const { row, targets } = fileLinks(drawn[i])
    return row !== raw[i] || targets.some((target) => target !== `file://${path}` && target !== fileAddress(path!))
  })
  return led.length === 0 ? null : JSON.stringify(led.map((i) => drawn[i]))
}

/** The numbers from [from] up to, not with, [to]. */
function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k)
}

/**
 * A path the engine wrapped over [rows] (each the row as drawn, then its text past its indent), joined as the pane wrapped
 * it, or null where that can't be told. A row full to [wrap] cells broke inside a word and joins the next with nothing;
 * a shorter one was broken at a space, the next row's first word having no room, and joins it with that one space. The
 * engine drops a space it breaks at, so one falling right at the edge reads as nothing: the person at the terminal reads
 * the same rows, and no `/` or `..` can hide there. A letter that isn't one cell wide, a row past the edge or one that
 * neither fills nor was broken, or a width not known (no row is that short), and it can't be told (#6063). Paths only:
 * a command's words, an argument, a search or an address are read from one row.
 */
function wrappedPath(rows: Array<{ line: string, text: string }>, wrap: number): string | null {
  if (rows.length === 0) return null
  let path = rows[0].text
  for (let k = 0; k + 1 < rows.length; k++) {
    const line = rows[k].line.trimEnd()
    const next = rows[k + 1].text
    if ([...line, ...next].some((char) => cellAdvance(char.codePointAt(0)!) !== 1) || !/^\S/.test(next)) return null
    const width = cells(line)
    if (width === wrap) path += next
    else if (width < wrap && width + 1 + cells(/^\S+/.exec(next)![0]) > wrap) path += ` ${next}`
    else return null
  }
  return path
}

/** At most this many ways a folder's row may be joined: two at each of its full rows, so eight full rows (#6166). A row
 *  has up to ROW_WRAPS lines under it, so a folder of full rows would make 4,096 joins at each read, in the core: past
 *  this, the row is read as not whole. */
const SCOPE_JOINS = 256

/**
 * Every way Claude Code's rows of a folder's "always allow" row [rows] join (as wrappedPath reads them) that is that row
 * (CLAUDE_SCOPE_RE), and its words before the first row full to [wrap], where the folder may read two ways (#6166). A
 * full row broke at a space Claude Code dropped there or inside a word, and the two are told apart only where one join
 * alone is its row. No join for a row wrappedPath can't read, or past SCOPE_JOINS.
 */
function scopeJoins(rows: Array<{ line: string, text: string }>, wrap: number): { joins: string[], before: string | null } {
  let joins = [rows[0].text], before: string | null = null
  for (let k = 0; k + 1 < rows.length; k++) {
    const line = rows[k].line.trimEnd()
    const next = rows[k + 1].text
    if ([...line, ...next].some((char) => cellAdvance(char.codePointAt(0)!) !== 1) || !/^\S/.test(next)) return { joins: [], before }
    const width = cells(line)
    if (width === wrap) {
      before ??= joins[0]
      joins = joins.flatMap((join) => [join + next, `${join} ${next}`])
    } else if (width < wrap && width + 1 + cells(/^\S+/.exec(next)![0]) > wrap) joins = joins.map((join) => `${join} ${next}`)
    else return { joins: [], before }
    if (joins.length > SCOPE_JOINS) return { joins: [], before }
  }
  return { joins: joins.filter((join) => CLAUDE_SCOPE_RE.test(join) && !join.includes('  ')), before }
}

/** Whether an address's host is written as it is reached, capitals aside: a name before it (`a@b` is b's), a letter of
 *  another script (`xn--…`) or a number (`2130706433` is 127.0.0.1) reads as another place. */
function written(url: string): boolean {
  const as = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i.exec(url)?.[1]
  return as !== undefined && as.toLowerCase() === new URL(url).host
}

/** An address's host as a browser reads it (`a@b` is b's), or undefined for one that isn't an address. */
function hostOf(url: string | null): string | undefined {
  try { return url === null ? undefined : new URL(url).hostname } catch { return undefined }
}

/** The command of a Claude Code command dialog whose first row is at `start`, or null for any other dialog. Its marks, a
 *  command heading under its frame, or a dashed rule with `Do you want to proceed?` last over its rows, make it a command
 *  card: one that can't be read row by row isn't whole. */
function claudeCommand(lines: string[], start: number, raw: string[], engine?: PlacedEngine): ReadCommand | null {
  const floor = earlierDialogEnd(lines, start, 25)
  // Its own frame is the nearest over its rows, and its dashed rules are under it: an earlier dialog's are not its.
  let top = -1
  for (let i = start - 1; i > floor; i--) if (CLAUDE_FRAME_RE.test(lines[i])) { top = i; break }
  const rules: number[] = []
  for (let i = Math.max(top, floor) + 1; i < start; i++) if (DASHED_RULE_RE.test(lines[i])) rules.push(i)
  // Claude Code before 2.1.347 draws no dashed rule: no command is read off it, and its yes is the computer's.
  if (rules.length === 0) return null
  const asked = lines.slice(0, start).findLast((line) => line.trim())
  const asks = asked !== undefined && PROCEED_RE.test(asked)
  const heading = top >= 0 ? lines[top + 1].trim() : ''
  const isCommand = COMMAND_HEADER_RE.test(heading)
  // Read as Claude Code's, a dialog a subject names is carded by it; other engines' readers keep their card.
  const subject = engine === 'claude' && top >= 0 && !isCommand ? claudeSubject(lines, raw, heading, top, rules, start) : null
  if (subject) return subject
  if (!isCommand && !asks) return null
  if (top < 0) {
    // The heading is out of the pane, and with it the command's start: what shows is its tail, never the command.
    const closing = rules.at(-1)!, opening = rules.length > 1 ? rules.at(-2)! + 1 : floor + 1
    const tail = trimmedRows(raw.slice(opening, closing)).map((row) => unfilled(GUTTER_RE.test(row) ? row.replace(GUTTER_RE, '') : row.replace(/^ /, '')))
    return { header: 'Bash command', command: tail.join('\n'), whole: false }
  }
  const header = heading || 'Bash command'
  const box = rules.length === 2 ? raw.slice(rules[0] + 1, rules[1]) : []
  const command = claudeBox(box) ?? (engine === 'claude' ? oneLine(box, cells(lines[rules[0]].trimEnd()) - 2) : null)
  if (command === null || !isCommand || !asks) return { header, command: command ?? '\u2026', whole: false }
  // Under its box Claude Code speaks, never the model: its ordinary rows, wrapped as they may be, behind its gutter or
  // not, keep the yes; a warning (`Dangerous rm operation …`) or a row the reader doesn't know gives it on the computer.
  const said = engine === 'claude' ? range(rules[1] + 1, start).filter((i) => lines[i].trim()).slice(0, -1) : []
  const plain = said.map((i) => lines[i].trim().replace(/^\u2502 /, '')).join(' ').replace(CLAUDE_ORDINARY_RE, '').trim() === ''
  return { header, command, whole: !command.endsWith('\u2026') && !CLAUDE_UNSHOWN_RE.test(command.replace(/\s+/g, ' ')) && (plain || askRule(lines, said)) }
}

// Why Claude Code asks when a rule of the person's settings says to (2.1.358, engines/claude/__fixtures__/permission-ask-rule-*):
// `Rule <rule> from <source> says to ask.`, behind a gutter where it is long, then `/permissions to update rules` but for
// managed settings, under a command's or a fetch's box and at the end of a tool's tail. The rule is the settings' own
// text, a project's shared settings may write it: it is read only to tell its end, and a rule holding a question, a
// numbered row, a mark of a dialog or a line Claude Code draws reads as rows of their own. Nothing of it goes on a card.
const ASK_RULE_RE = /^Rule (\S.*) from (user settings|shared project settings|project local settings|enterprise managed settings) says to ask\.$/
const ASK_RULE_UPDATE = ' /permissions to update rules'
const ASK_RULE_FOREIGN_RE = /[?\u276f\u2500-\u257f\u26a0]|\d+\.\s+(?:Yes|No)\b|says to ask|\/permissions|Do you want|esc to cancel|tab to amend|Dangerous|can't be checked|requires approval|automatically block|cannot be (?:reviewed|shown)/i
/** At most this many letters of a rule, and rows of its paragraph: a longer one is not read. */
const ASK_RULE_MOST = 256
const ASK_RULE_ROWS = 16

/** Whether the rows [at] are an ask rule's paragraph alone, one after another, as Claude Code draws it. */
function askRule(lines: string[], at: number[]): boolean {
  if (at.length === 0 || at.length > ASK_RULE_ROWS || at.some((i, k) => k > 0 && i !== at[k - 1] + 1)) return false
  const rows = at.map((i) => lines[i].trimEnd())
  const update = rows.at(-1) === ASK_RULE_UPDATE
  const said = update ? rows.slice(0, -1) : rows
  const gutter = said.length > 0 && GUTTER_RE.test(said[0])
  if (said.length === 0 || !said.every((row) => (gutter ? /^ \u2502 \S/ : /^ [^\s\u2502]/).test(row))) return false
  const rule = ASK_RULE_RE.exec(said.map((row) => row.slice(gutter ? 3 : 1)).join(' '))
  return rule !== null && update === (rule[2] !== 'enterprise managed settings')
    && rule[1].replace(/\s/g, '').length <= ASK_RULE_MOST && !ASK_RULE_FOREIGN_RE.test(rule[1])
}

/** The rows of a tool's tail [tail] (row numbers, its blank rows left out) that are an ask rule's paragraph, or null: its
 *  last block, after a blank row or the box's closing rule at [closing], with only its `This tool` row after it, a blank
 *  row between. What comes before it is the server's description, read as before. */
function toolRule(lines: string[], tail: number[], closing: number): number[] | null {
  const tool = tail.length > 0 && /^ \u2502 This tool: /.test(lines[tail.at(-1)!]) ? 1 : 0
  const end = tail.length - 1 - tool
  if (end < 0 || (tool && (tail[end] + 2 !== tail[end + 1] || lines[tail[end] + 1].trim()))) return null
  let start = end
  while (start > 0 && tail[start - 1] === tail[start] - 1) start--
  const above = tail[start] - 1
  const block = tail.slice(start, end + 1)
  return (above === closing || !lines[above].trim()) && askRule(lines, block) ? block : null
}

/** Why Claude Code asks, under a command's box (2.1.357's binary, the last three as its captures draw them): what in
 *  the command it can't check. They name nothing the card doesn't show, the command being whole on it. */
const CLAUDE_REASONS = [
  'This command requires approval',
  "A bracket word or a ( ) list in this command can't be checked before it runs",
  "A file named by a variable or nested command can't be checked before it runs",
  "A group of commands in parentheses or braces can't be checked before it runs",
  "A path in this command can't be checked before it runs",
  "A quote after an opening brace in this command can't be checked before it runs",
  "A shell keyword or opening brace in this command can't be checked before it runs",
  "A variable or command inside double quotes in this command can't be checked before it runs",
  "A variable set in front of a declaration inside a branch or loop can't be checked before it runs",
  "A variable set in this command can't be checked before it runs",
  "A $ followed by non-ASCII text in this command can't be checked before it runs",
  "A backslash before a space or line break in this command can't be checked before it runs",
  "A nested command in this command can't be checked before it runs",
  "A .NET method or property in this command can't be checked before it runs",
  "The parts of this pipe can't be checked one by one, so the command needs approval",
  "Code in parentheses in this command can't be checked before it runs",
  "A variable or loop in this command can't be checked before it runs",
  "Quoted text in square brackets in this command may run as code that can't be checked before it runs",
  "Text in or next to a brace pattern in this command can't be checked before it runs",
  "This command changes folder, so the files it uses can't be checked before it runs",
  "This command changes folder, so what it may create, change or delete can't be checked before it runs",
  "This command changes folder, so where it saves its output can't be checked before it runs",
  "Words after a redirect in this command can't be checked before it runs",
  "The variables set in front of declarations in this command can't be checked before it runs",
  "Text after an = sign in this command's options can't be checked before it runs",
  "Text after a # in a for or select list in this command can't be checked before it runs",
  "Text after a # inside [ ] or [[ ]] in this command can't be checked before it runs",
  "Text right after an = inside [[ ]] in this command can't be checked before it runs",
  "A variable in this command can't be checked before it runs",
  "A variable in braces in this command can't be checked before it runs",
  "Quoted text in this command can't be checked before it runs",
]
/** The rows Claude Code draws under a command's box with nothing to warn of: a reason, whole, and the clock of a request
 *  it will block for a session no one attends. */
const CLAUDE_ORDINARY_RE = new RegExp([...CLAUDE_REASONS.map((reason) => reason.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  '\u26a0 Claude Code will automatically block this request in \\d+(?::\\d\\d){1,2}, to avoid holding up an unattended session'].join('|'), 'g')

// Codex asks `Would you like to run the following command?`, then its environment and the reason (the reason's own rows
// following it), each after a blank row, then `$ <command>` to its rows, indented two; a command taller than the pane is
// drawn `[\u2026 12 lines] ^a view all` (0.180.0). Whole only with one title in the pane, one `$ `, and nothing else above it.
const CODEX_RUN = 'Would you like to run the following command?'
const CODEX_NO = 'No, and tell Codex what to do differently (esc)'
/** Row `i`, over a dialog's first, and the one under it as one: a narrow pane draws Codex's own rows over two lines (#6253). */
const twoRows = (lines: string[], i: number): string => `${lines[i].trimEnd()} ${lines[i + 1].trimStart()}`
/** How many rows Codex's own [words] take from row `i`, a title after two blanks or a choice after its number: one, or two
 *  in the one column, their words to the letter. 0 for any other. */
function ownRows(lines: string[], i: number, words: string): number {
  const [, lead, first] = /^([\u203a ] \d\. | {2})(.*)$/.exec(lines[i].trimEnd()) ?? ['', '', '']
  if (first === words) return 1
  return words.startsWith(`${first} `) && lines[i + 1]?.trimEnd() === `${' '.repeat(lead.length)}${words.slice(first.length + 1)}` ? 2 : 0
}
const CODEX_HIDDEN_RE = /^\s*\[\u2026 \d+ lines?\]/
const CODEX_DOLLAR_RE = /^\s*\$(?: |$)/
const CODEX_APPROVAL_ROW_RE = /^\s*(?:\u203a\s*)?\d+\. No, and tell Codex what to do differently\b/
const CODEX_NAMED_RE = /don't\s+ask\s+again\s+for\s+commands\s+that\s+start\s+with\s+`([^`]*)`/
// Codex names no heading for a command.
const CODEX_HEADER = 'Shell command'

// Codex's mark on row 1, in the pane's first column, where no row of its command stands: the rows from it down are Codex's.
// With the mark further down, a low pane may have row 1 out of sight, and rows of the command, blank ones too, in its
// place (low-command-rows-touch-*): a command's or edits' yes is the computer's then.
const CODEX_MARK_RE = /^\u203a 1\. /

/** Whether a row over a Codex dialog's answers may run on over the rows under it, its command's among them (RUNS_ON): a
 *  reason, a description or a reply. */
const runsOver = (lines: string[], start: number): boolean => lines.slice(0, start).some((line) => RUNS_ON.test(line))

/** Whether the rows between a Codex title and its `$ ` are only those Codex draws there. */
function codexAbove(rows: string[]): boolean {
  let environment = false, reason = false, inReason = false
  for (const row of rows.map((line) => line.trim())) {
    if (!row) inReason = false
    else if (inReason) continue
    else if (!environment && !reason && row.startsWith('Environment: ')) environment = true
    else if (!reason && row.startsWith('Reason: ')) reason = inReason = true
    else return false
  }
  return true
}

/** The command of a Codex command approval whose first row is at `start`, or null for any other dialog. Its `once` is for
 *  Codex's own screen alone. */
function codexCommand(lines: string[], start: number, raw: string[], engine?: PlacedEngine): ReadCommand | null {
  const floor = earlierDialogEnd(lines, start, 25)
  // Its title and its approval rows are its marks. Under its own rows the title is found past an earlier dialog's end too,
  // which may be a row of the command (then it isn't whole); with its title out of the pane, its command can't be read.
  const own = lines.slice(start, start + 8).some((line, i) => CODEX_APPROVAL_ROW_RE.test(line) || ownRows(lines, start + i, CODEX_NO) > 0)
  let title = -1, asks = false
  for (let i = start - 1; i > (own ? -1 : floor) && start - i <= 25; i--) {
    if ([lines[i], twoRows(lines, i)].some((row) => row.trim() === CODEX_RUN)) { title = i; break }
    asks ||= codexTitle(lines, i)
  }
  if (title < 0 && own) { const edits = codexEdits(lines, start, raw); if (edits) return edits }
  if (title < 0) return own && !asks ? { header: CODEX_HEADER, command: '\u2026', whole: false } : null
  const dollars = lines.slice(title + 1, start).flatMap((line, i) => CODEX_DOLLAR_RE.test(line) ? [title + 1 + i] : [])
  // Its title in its own column, its own rows under it, and no other title in the pane: a command's rows or the
  // conversation may draw one, a column in or not, over any of Codex's dialogs; Codex keeps its own on screen as it cuts
  // a command short.
  const titled = ownRows(lines, title, CODEX_RUN)
  const sure = title > floor && titled > 0 && own && codexTitles(lines, start).length === 1
    && dollars.length === 1
    && codexAbove(lines.slice(title + titled, dollars[0]))
  if (dollars.length === 0) return { header: CODEX_HEADER, command: '\u2026', whole: false }
  let whole = sure
  const rows = trimmedRows(raw.slice(dollars[0], start).map((line, i) => {
    if (CODEX_HIDDEN_RE.test(line)) { whole = false; return '\u2026' }
    return unfilled(i === 0 ? line.replace(CODEX_DOLLAR_RE, '') : line.replace(/^ {2}/, ''))
  }))
  // Its `don't ask again` row names the command's start, its words quoted as Codex quotes them (`'…'` for `"…"`): one
  // whose words the command doesn't begin with is another's. The row wraps at a space, which its wrap's indent stands for;
  // broken after a `/` or a `-`, it is read only as `codexNamed` joins it, since its label would show a blank there (#6253).
  // Over a command of more rows than one, whose choice keeps its label as it was read, nothing joins it so, and Codex's own
  // words count on one row alone: nothing there says what stands at its breaks.
  const command = rows.join('\n'), many = rows.length > 1
  const named = lines.slice(start).join('\n').match(CODEX_NAMED_RE)?.[1]
  // One with a quote in its `"…"` is read by `codexNamed` and `codexOnce` alone, to the letter.
  const exact = /(?<!\\)(?:\\\\)*"(?:[^"\\]|\\[^"])*\\"/.test(command)
  const begins = named === undefined
    || startsWithWords(command, (many ? undefined : codexNamed(lines, start, command)?.start) ?? (exact ? '' : named.replace(/\n\s*/g, ' ')))
  const plain = !many || (titled === 1 && lines.slice(start, start + 8).some((line) => CODEX_APPROVAL_ROW_RE.test(line)))
  // No row of it is sure to be its own where one over it may run on over it.
  const alone = !runsOver(lines, start)
  return { header: CODEX_HEADER, command, whole: whole && rows.length > 0 && begins && plain && alone, held: !CODEX_MARK_RE.test(lines[start]),
    once: engine === 'codex' && whole && alone && many ? codexOnce(raw, start, command) ?? (plain && codexAsDrawn(raw, start, command) ? { command } : null) : null }
}

/** Whether the rows of a card's command [drawn] are [command] to the letter. The pane ends a row at a space it doesn't draw,
 *  or inside a word: only there may blanks be missing or more. */
function drawnAs(drawn: string, command: string): boolean {
  let at = 0
  const blanks = () => { while (/[ \t\n]/.test(command[at] ?? '')) at++ }
  for (const row of drawn.split('\n')) {
    blanks()
    const said = row.trim()
    if (!command.startsWith(said, at)) return false
    at += said.length
    // A row that ends in a backslash reads as going on in the next one: a blank after it, not drawn, makes that untrue.
    if (said.endsWith('\\') && /[ \t]/.test(command[at] ?? '')) return false
  }
  blanks()
  return at === command.length
}

/** Whether [less]'s letters, blanks aside, are all in [more] in their order. */
function lettersOf(less: string, more: string): boolean {
  const letters = less.replace(/\s/g, '')
  let at = 0
  for (const letter of more) if (letter === letters[at]) at++
  return at === letters.length
}

/** [command] without the blanks around it, but for one its last backslash keeps. */
function unblanked(command: string): string {
  const blank = (at: number) => ' \t\n'.includes(command[at])
  let from = 0, to = command.length
  while (from < to && blank(from)) from++
  while (to > from && blank(to - 1)) to--
  return command.slice(from, command[to - 1] === '\\' ? to + 1 : to)
}

/** Which of the commands open the card's rows [drawn] are: one alone or, beside others, one no other could be drawn as. */
function recorded(drawn: string, commands: readonly string[]): boolean {
  // Only what a shell takes for a blank is one: any other is a letter.
  const open = [...new Set(commands.map(unblanked))]
  const own = open.filter((command) => drawnAs(drawn, command))
  return own.length === 1 && !UNSEEN.test(own[0].replaceAll('\t', ' ')) && open.every((command) => command === own[0]
    || !(UNSEEN.test(command) || miscounted(command) || lettersOf(command, own[0]) || lettersOf(own[0], command)))
}

/**
 * [view] beside the commands its engine's own record says are open now ([commands], facets/live.ts), null where that isn't
 * known. A command's card read whole keeps its yes only where its rows are one of them. Else its words stay, and with them its
 * id, and its yes is the computer's. The same view where nothing changes: Codex's commands alone are held to it.
 */
export function besideRecord(engine: string | undefined, view: PaneView, commands: readonly string[] | null | undefined): PaneView {
  if (engine !== 'codex' || view?.kind !== 'question' || view.command === undefined || view.whole !== true
    || !view.question.startsWith(`Approve ${CODEX_HEADER}: `) || (commands && recorded(view.command, commands))) return view
  const own = declining(view.rows)
  return { ...view, whole: false, rows: view.rows.map((row) => row === own ? row : { ...row, onComputer: true as const }) }
}

export const CODEX_ALWAYS = "Yes, and don't ask again for commands that start with"
const CODEX_ALWAYS_RE = new RegExp(`^[\u203a ] (\\d)\\. ${CODEX_ALWAYS} \`([^\`]*)\` \\(p\\)$`.replace(/ (?=[a-z\`\\])/g, '(?: |\\n {5})'), 'm')

const codexAlways = (lines: string[], start: number) => CODEX_ALWAYS_RE.exec(lines.slice(start).map((line) => line.trimEnd()).join('\n'))

// What says that a blank may be a word's own or that its quotes can't be told: a backslash, `$`, a backtick, `(`, `[`, a
// comment, a here-document, a quote left open. Codex too names such a command as it was written.
const BLANK_UNSURE_RE = /[\\$`([#'"]|<</
/** [text] with each `'…'` and `"…"` taken out but what a shell reads in a `"…"`: a `$`, a backtick, a lone backslash. */
const outsideQuotes = (text: string) => text.replace(/'[^']*'|"((?:[^"\\]|\\[\s\S])*)"/g,
  (_quoted, words = '') => words.replace(/\\["\\$`]/g, '').replace(/[^\\$`]/g, ''))

/** Whether the shell Codex runs a command in, the person's, reads one blank between two words as it reads more. */
function blanksAlike(): boolean {
  try { return /(?:^|\/)(?:ba|z)?sh$/.test(userInfo().shell ?? '') } catch { return false }
}

/** [command] on one row, where Codex's `don't ask again` row says it too and the two settle every break: letter by letter
 *  with the blanks before each, where one breaks the other says what stands there. Null where both break at one place, or
 *  they differ but in the quotes Codex puts there, `'…'` for `"…"`. Codex says one blank between two words for any
 *  number: null too where that isn't the same command to its shell for sure. [row]: that row's number (#6253). */
function codexOnce(lines: string[], start: number, command: string): { command: string; row: string } | null {
  const [one, other] = [command, codexAlways(lines, start)?.[2] ?? ''].map((text) => [...text.matchAll(/(\s*)(\S)/gu)])
  if (one.length !== other.length) return null
  let text = '', said = '', joined = false, between = false
  for (const [i, [, gap, letter]] of one.entries()) {
    const [, beside, same] = other[i], blanks = gap.includes('\n') ? beside : gap
    if ((letter !== same && !(letter === '"' && same === "'")) || blanks.includes('\n') || (beside !== blanks && !beside.includes('\n'))) return null
    if (gap.includes('\n') && blanks !== '') { joined = true; between ||= shellWords(said) !== null }
    text += blanks + letter
    said += blanks + same
  }
  if ((joined && BLANK_UNSURE_RE.test(outsideQuotes(text))) || (between && !blanksAlike())) return null
  // The two are the same words read as a shell reads them, as on one row.
  const row = startsWithWords(text, said) ? codexNamed(lines, start, text) : null
  return row && { command: text, row: row.number }
}

/** Whether the `don't ask again` row has its own words over two rows and names the start of [command], its pane's breaks in
 *  it, but for blanks and quotes: such a card is whole as it always was, where the mask cuts nothing of it. Nothing says
 *  that row's words for sure, so it is then the computer's (engines/codex/screen.ts). */
function codexAsDrawn(lines: string[], start: number, command: string): boolean {
  const row = codexAlways(lines, start), bare = (text: string) => text.replace(/[\s'"\\]/g, '')
  return row !== null && !row[0].includes(`${CODEX_ALWAYS} `) && shellWords(row[2]) !== null && bare(command).startsWith(bare(row[2]))
}

/** Codex's `don't ask again` row under line `start`, its number and the start of [command] it names, letter for letter but
 *  for its `'…'` where the command has `"…"`, where [command] shows that start on one row; null for any other. A pane
 *  breaks the row at a blank, dropped there, or after a `/` or a `-`: [command] says which (#6253). */
function codexNamed(lines: string[], start: number, command: string): { number: string; start: string } | null {
  const row = codexAlways(lines, start)
  if (!row) return null
  const said = row[2].split(/\n {5}/).reduce((text, part) => `${text}${command[text.length] === ' ' ? ' ' : ''}${part}`)
  const same = [...said].every((letter, i) => letter === command[i] || (letter === "'" && command[i] === '"'))
  return same && /^(?:\s|$)/.test(command.slice(said.length)) ? { number: row[1], start: said } : null
}

// Codex's edits: its title alone in the pane, in its own column, and its three rows to the letter; the card
// names its `Destination:`, on its row or the rows under it (approval-patch-0.178.0-*).
const CODEX_EDITS = 'Would you like to make the following edits?'
const CODEX_EDITS_HEADER = 'edits'
const CODEX_EDITS_SAID = 'Description: Apply proposed file edits'
const CODEX_EDITS_ROWS = ['Yes, proceed (y)', "Yes, and don't ask again for these files (a)", CODEX_NO]

/** The card of Codex's edits whose first row is at `start`, or null for any other dialog. A destination over more rows than
 *  one is joined as `wrappedPath` reads them, and whole where it can and each of Codex's own rows stands on one; where one
 *  takes two, on a narrow pane, only a destination on one row is whole (#6253). */
function codexEdits(lines: string[], start: number, raw: string[]): ReadCommand | null {
  const titles = codexTitles(lines, start)
  const titled = titles.length === 1 ? ownRows(lines, titles[0], CODEX_EDITS) : 0
  if (titled === 0) return null
  const under = titles[0] + titled
  // Where its three rows end, or -1: one of them isn't there.
  const ended = CODEX_EDITS_ROWS.reduce((i, words) => { const rows = i < 0 ? 0 : ownRows(lines, i, words); return rows ? i + rows : -1 }, start)
  const between = lines.slice(under, start)
  const at = between.flatMap((line, i) => /^ {2}Destination:/.test(line) ? [under + i] : [])
  // Its rows: a description, then its destination; a row of any other kind is not its.
  const described = between.slice(0, at[0] === undefined ? 0 : at[0] - under).filter((line) => line.trim())
  const layout = ended > 0 && !lines[ended]?.trim()
    && (described.length <= 1 ? described.every((line) => /^ {2}Description: \S/.test(line)) : described.length === ownRows(described, 0, CODEX_EDITS_SAID))
    && !lines[under].trim() && at.length === 1 && !between.some((line) => CODEX_DOLLAR_RE.test(line) || CODEX_HIDDEN_RE.test(line))
  if (at.length !== 1) return { header: CODEX_EDITS_HEADER, command: '\u2026', whole: false }
  let end = at[0] + 1
  while (end < start && lines[end].trim()) end++
  // Its path on the Destination row or under it, over as many rows as it wraps onto: Codex wraps two cells short of the
  // pane, as wide as its capture's rows (it keeps their trailing spaces).
  const first = unfilled(raw[at[0]]).replace(/^ {2}Destination:\s*/, '')
  const parts = [...(first ? [{ line: lines[at[0]], text: first }] : []),
    ...range(at[0] + 1, end).map((i) => ({ line: lines[i], text: unfilled(raw[i]).replace(/^ {2}(?=\S)/, '') }))]
  const indented = range(at[0] + 1, end).every((i) => /^ {2}\S/.test(raw[i]))
  const path = indented ? wrappedPath(parts, Math.max(...lines.map(cells)) - 2) : null
  const after = lines.slice(end, start).every((line) => !line.trim())
  const plain = titled === 1 && described.length <= 1 && ended - start === CODEX_EDITS_ROWS.length
  return { header: CODEX_EDITS_HEADER, command: path ?? (parts.map((part) => part.text.trim()).join('') || '\u2026'),
    whole: layout && after && !runsOver(lines, start) && (plain || parts.length === 1) && path !== null && path !== '' && !path.endsWith('\u2026'), held: !CODEX_MARK_RE.test(lines[start]) }
}

/** A shell text's words, its quotes taken off as a shell takes them; null where a quote is left open. */
function shellWords(text: string): string[] | null {
  const words: string[] = []
  let word: string | null = null
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (/\s/.test(c)) { if (word !== null) words.push(word); word = null; continue }
    word ??= ''
    if (c === '\\') { if (++i < text.length) word += text[i]; continue }
    if (c === "'" || c === '"') {
      let end = i + 1
      while (end < text.length && text[end] !== c) end += c === '"' && text[end] === '\\' ? 2 : 1
      if (end >= text.length) return null
      word += c === '"' ? text.slice(i + 1, end).replace(/\\([\\"$`])/g, '$1') : text.slice(i + 1, end)
      i = end
      continue
    }
    word += c
  }
  if (word !== null) words.push(word)
  return words
}

/** Whether [command]'s words begin with [start]'s. */
function startsWithWords(command: string, start: string): boolean {
  const all = shellWords(command), first = shellWords(start)
  return all !== null && first !== null && first.length > 0 && first.every((word, k) => all[k] === word)
}

/** The engines whose approvals offer a yes from afar only where the reader knows the dialog (#6063). */
export type PlacedEngine = 'claude' | 'codex'

// The question that leaves plan mode, under its own frame of `\u2594` (2.1.357, permission-exit-plan-2.1.357-100x30.txt).
const CLAUDE_PLAN_FRAME_RE = /^\u2594{6,}\s*$/
const CLAUDE_PLAN_RE = /^ {3}Exit plan mode\?\s*$/
const CLAUDE_READY_RE = /^ (?:Claude has written up a plan and is ready to execute\. )?Would you like to proceed\?\s*$/
const TEAMMATE_RE = / \u00b7 from the \S+ agent$/

/** Whether the dialog whose first row is at `start` is Claude Code's plan, which no subject names: the question it asks
 *  is the card's. */
function claudeKnown(lines: string[], start: number): boolean {
  const floor = earlierDialogEnd(lines, start, 60)
  let top = -1
  for (let i = start - 1; i > floor; i--) if (CLAUDE_FRAME_RE.test(lines[i]) || CLAUDE_PLAN_FRAME_RE.test(lines[i])) { top = i; break }
  if (top < 0 || top + 1 >= start) return false
  if (CLAUDE_PLAN_FRAME_RE.test(lines[top])) return CLAUDE_PLAN_RE.test(lines[top + 1])
  // A plan ready to run: its question under a frame of its own, the plan's dialog headed `Ready to code?` over it.
  if (CLAUDE_READY_RE.test(lines[top + 1])) {
    let plan = -1
    for (let i = top - 1; i > floor; i--) if (CLAUDE_FRAME_RE.test(lines[i])) { plan = i; break }
    return plan >= 0 && /^ Ready to code\?\s*$/.test(lines[plan + 1])
  }
  return false
}

// Codex's approvals but a command's that keep their yes from afar, each by its title and its own rows to the letter, one
// a line, which no command's dialog has (0.178.0 fixtures, the same words in 0.180.0's binary). The plan's row 2 is
// gone when no plan was approved.
const CODEX_KNOWN: { title: RegExp; rows: RegExp; under?: RegExp }[] = [
  { title: /^ {2}Implement this plan\?\s*$/,
    rows: /^Yes, implement this plan\b.*(?:\nYes, clear context and implement\b.*)?\nNo, stay in Plan mode\b.*$/ },
  // An MCP server's tool, named with its server, right under its `Field n/m` (mcp-tool-approval-0.178.0).
  { title: /^ {2}Allow the \S.* MCP server to run tool ".+"\?\s*$/, rows: /^Allow\b.*\nAllow for this session\b.*\nAlways allow\b.*\nCancel\b.*$/,
    under: /^ {2}Field \d+\/\d+\s*$/ },
]
/** Where each Codex title over line `start` is, in the whole pane: a footer's words may be a command's, so no dialog's
 *  end above it is trusted to set an earlier title aside. */
function codexTitles(lines: string[], start: number): number[] {
  return range(0, start).filter((i) => codexTitle(lines, i))
}
/** Whether line `i` starts a title of Codex's, one over two rows too, in any column (#6253). */
function codexTitle(lines: string[], i: number): boolean {
  return /\S/.test(lines[i]) && CODEX_TITLE_RE.test(`${twoRows(lines, i)} `)
}
const CODEX_EDITS_RE = /^\s*Would you like to make the following edits\?/
// Every title Codex asks an approval under, by its own first words (0.178.0 and 0.180.0 captures, and its source): a pane
// with two is not read as either, whoever drew the other. A model's own `Do you want to …?` is none.
const CODEX_TITLE_RE = /^\s*(?:Would you like to (?:run the following command\?|make the following edits\?|grant these permissions\?|send input to\b)|Do you want to approve network access to\b|Implement this plan\?|Allow the \S.* MCP server to )/

/** The title a known dialog of Codex's whose first row is at `start` is carded by, alone on its pane, or null for any
 *  other: its own words, never a row the model's text may draw over it. */
function codexKnown(lines: string[], start: number, rows: QuestionRow[]): string | null {
  const titles = codexTitles(lines, start)
  if (titles.length !== 1) return null
  const known = CODEX_KNOWN.find((dialog) => dialog.title.test(lines[titles[0]]))
  // Its title is its card: one with a letter drawn as nothing names another server or tool than it reads.
  if (known === undefined || UNSEEN.test(lines[titles[0]]) || miscounted(lines[titles[0]]) || runsOver(lines, start) || !known.rows.test(rows.map((row) => row.label).join('\n'))
    || lines.slice(titles[0] + 1, start).some((line) => CODEX_DOLLAR_RE.test(line) || CODEX_HIDDEN_RE.test(line))) return null
  // Its `Field n/m` row is the one above its rows, its title right under it: a title of its own that wraps isn't read as
  // one, and the conversation's can't stand in.
  const fields = known.under ? lines.slice(0, start).flatMap((line, i) => known.under!.test(line) ? [i] : []) : []
  if (known.under && !(fields.length === 1 && fields[0] === titles[0] - 1)) return null
  return lines[titles[0]].trim()
}

/**
 * An approval of Claude Code or Codex offers its yes from afar only where the reader knows the dialog: a command read
 * whole, a dialog whose subject is read whole (claudeSubject, codexEdits), or one claudeKnown or CODEX_KNOWN knows. Any other is the computer's to approve, and only its No is free: what
 * the reader can't place, it can't say runs (Builder09's review of #6063).
 */
function placeApproval(found: FoundDialog, lines: string[], engine: PlacedEngine): FoundDialog {
  const { view, at, start } = found
  if (view.kind !== 'question' || view.command !== undefined) return { view, at }
  // Under a title of Codex's it approves, whatever its rows say: they may be a tool's values, touching its own.
  const titled = engine === 'codex' && start !== undefined && !view.enterSubmits && codexTitles(lines, start).some((i) => i > earlierDialogEnd(lines, start, 25))
  if (!titled && !approves(view)) return { view, at }
  // The model's own question, with the row to type an answer in (Claude Code) or its Enter to submit (Codex): a row of it
  // answers the model and runs nothing.
  if (view.typeRow || view.enterSubmits) return { view, at }
  if (start !== undefined && engine === 'claude' && claudeKnown(lines, start)) return { view, at }
  const question = start !== undefined && engine === 'codex' ? codexKnown(lines, start, view.rows) : null
  if (question !== null) return { view: { ...view, question }, at }
  return { view: approvalOnComputer(view, declining(view.rows)?.number), at }
}

/** An approval whose reader can't place it, as every engine's card gives it (placeApproval, lib/questionPane.ts): each
 *  row is answered on the computer but [declineRow], the one that declines, which stays free. */
export function approvalOnComputer(view: QuestionView, declineRow: string | undefined): QuestionView {
  return { ...view, unplaced: true, rows: view.rows.map((row) => row.number === declineRow ? row : { ...row, onComputer: true }) }
}

// A row that says yes to something, wherever it sits: Codex's hooks review offers `Trust all and continue` second.
const SAYS_YES_RE = /^(?:yes|allow|approve|trust|always)\b/i

/** Whether [view] is an approval: one that says it is, or with a row that says yes. */
export function approves(view: QuestionView): boolean {
  return isApprovalDialog(view) || offersApproval(view.rows) || view.rows.some((row) => SAYS_YES_RE.test(row.label))
}

/** Keep a synthesised title inside the device's `text[200]` buffer, with the tail marked as cut. */
function clipTitle(value: string): string {
  return value.length <= 160 ? value : `${value.slice(0, 159)}\u2026`
}

/**
 * What is being approved, as one line: `Approve <header>: <argument>`, the form amp's parser already
 * produces so the two read alike on the device.
 *
 * The frame's opening rule is the only reliable top \u2014 the prose under it varies per engine AND per tool.
 * Below the rule sit the header (`Bash command`, `Edit file`, `Execute Shell Command`) and then the
 * argument: the command, the file, or the sentence naming it.
 */
function permissionTitle(lines: string[], start: number): string {
  // The header must be THIS dialog's: never read past the end of an earlier one still in scrollback.
  const floor = earlierDialogEnd(lines, start, 25)
  const top = frameTop(lines, start, floor)
  // No frame above the rows (codex draws none): the nearest text is the dialog's own question, which
  // names the command outright. Better than inventing a header that is not on screen.
  if (top < 0) {
    for (let i = start - 1; i > floor && start - i <= 4; i--) {
      const line = lines[i].trim()
      if (line) return clipTitle(line)
    }
    return 'Approval required'
  }
  let header = ''
  let arg = ''
  for (let i = top + 1; i < start; i++) {
    const line = lines[i].trim()
    if (!line || ANY_RULE_RE.test(line)) continue
    if (!header) { header = line; continue }
    if (PERMISSION_PROSE_RE.test(line)) continue
    arg = line
    break
  }
  if (!header) return 'Approval required'
  return clipTitle(arg ? `Approve ${header}: ${arg}` : `Approve ${header}`)
}

/** How many lines may hang under one choice: a folder of about 400 letters at a phone's 43 columns (#6172). As far as
 *  `inRow` looks, and well within the lines `wrapsAbove` looks over. */
const ROW_WRAPS = 12
/** Past this many, only key hints under the rows are a footer: a list's long item reaches it too, and an answer's next
 *  sentence may name a key (`Press Esc to stop me`). */
const LONG_ROW = 3

/**
 * The permission prompt on screen, with the index of its first row so the caller can rank it against the
 * other anchors.
 *
 * Only the LOWEST numbered block on the pane is considered, and it is rejected outright if it is not an
 * approval. Digging further up would find an answered prompt in the scrollback and re-announce it \u2014 the
 * live dialog is always the bottom-most thing on screen, so there is nothing below it to miss.
 */
export function parsePermissionPane(lines: string[], raw: string[] = lines, engine?: PlacedEngine): { view: QuestionView; index: number } | null {
  let end = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (parseRow(lines[i])) { end = i; break }
  }
  if (end < 0) return null

  // Walk up the rows to the one numbered 1, 12 rows at most. A permission dialog never interleaves prose with its
  // options, while assistant output that happens to be numbered does, so no line comes between two rows but the upper
  // row's own: its wrap, or a line drawn under it. `ROW_WRAPS` at most, each starting at or right of that row's label; a
  // blank line (empty, or spaces alone as a capture keeps a row's drawn blanks), a line at the edge or one left of the
  // label ends the walk. Read as rows that touch, a teammate's prompt in its lead's pane, whose `2. Yes, and always allow
  // access to <folder> from this project` wraps, was no prompt and rang nothing (#5622).
  const at: number[] = []
  let start = -1
  let under = 0
  let long = false
  let indent = Infinity
  for (let i = end; i >= 0 && at.length < 12; i--) {
    const row = parseRow(lines[i])
    if (!row || wrapsAbove(lines, i)) {
      if (!lines[i].trim() || ++under > ROW_WRAPS) break
      long ||= under > LONG_ROW
      indent = Math.min(indent, cells(/^\s*/.exec(lines[i])![0]))
      continue
    }
    if (indent < labelColumn(lines[i])) break
    at.unshift(i)
    under = 0
    indent = Infinity
    if (row.number === '1') { start = i; break }
  }
  // Rows run 1, 2, 3: any other run is not a dialog's own rows, and its digits press others.
  if (start < 0 || at.length < 2 || at.some((line, k) => parseRow(lines[line])!.number !== String(k + 1))) {
    return engine === 'claude' ? lowPermission(lines, raw, at) : null
  }
  // Each label with its wrap. Claude Code wraps a row a cell short of its own frame, so a row's next line had no room
  // there one cell sooner than at the pane's edge: at 60 columns `…auto mode handles` | `these prompts for you` (#6166).
  const frame = engine === 'claude' ? range(0, start).findLast((i) => CLAUDE_FRAME_RE.test(lines[i])) : undefined
  const width = frame === undefined ? widthOf(lines) : () => cells(lines[frame].trimEnd()) - 1
  const rows = at.map((i) => readRow(lines, i, width)!)
  if (!offersApproval(rows)) return engine === 'claude' && !rows.some((row) => REJECT_RE.test(row.label)) ? lowPermission(lines, raw, at) : null
  // Its last row at the pane's edge: more are under it, whatever the ones in sight say.
  if (engine === 'claude' && EDGE_ROW_RE.test(lines[at.at(-1)!])) return lowPermission(lines, raw, at)

  let hinted = false
  // Key hints from the row they start on, with the rows a narrow pane wraps them onto.
  let hints = ''
  for (let i = end + 1; i < lines.length && i - end <= 4; i++) {
    hints = lines[i].trim() && (hints || HINT_START_RE.test(lines[i])) ? `${hints} ${lines[i].trim()}` : ''
    if (PERMISSION_FOOTER_RE.test(long ? hints : lines[i])) { hinted = true; break }
  }
  if (!hinted) return null

  // Single-select, and no free-text row: every option here is a choice to be TAPPED. Verified on live
  // panes for claude, codex, devin and grok \u2014 one digit selects and submits, exactly as `rowKeys` assumes.
  return {
    view: { kind: 'question', permission: true, ...commandCard(engine === 'codex' ? null : claudeCommand(lines, start, raw, engine), rows, permissionTitle(lines, start)), multi: false, typeRow: null, dialog: permissionDialog(lines, start, end) },
    index: start,
  }
}

/** Every line of the dialog, untruncated: from its opening rule (or, with no frame, up to 12 lines above
 *  the rows) to its last row — never reaching back past the end of an earlier dialog. */
function permissionDialog(lines: string[], start: number, end: number): string {
  const floor = earlierDialogEnd(lines, start, 25)
  const rule = frameTop(lines, start, floor)
  const top = rule >= 0 ? rule + 1 : Math.max(0, start - 12, floor + 1)
  return lines.slice(top, end + 1).map((line) => line.trimEnd()).filter((line) => !ANY_RULE_RE.test(line)).join('\n').trim()
}

/** Whether line `i` is a row's or its wrap's: its words are a label's (a folder named `enter to confirm`), never a footer. */
function inRow(lines: string[], i: number): boolean {
  for (let j = i; j >= 0 && i - j <= 12 && lines[j].trim(); j--) {
    if (parseRow(lines[j]) && (j === i || !wrapsAbove(lines, j))) return j === i || cells(/^\s*/.exec(lines[i])![0]) >= labelColumn(lines[j])
  }
  return false
}

export function parseQuestionPane(capture: string): PaneView {
  return locateQuestionPane(capture)?.view ?? null
}

/** `parseQuestionPane`, with the line its dialog was anchored on. With [engine], read as that engine's alone: another's
 *  marks mean nothing on it, and an approval it doesn't know offers its yes on the computer only (`placeApproval`). */
export function locateQuestionPane(capture: string, engine?: PlacedEngine): FoundDialog | null {
  // A no-break space reads as a plain one to every rule below, as engines draw one in their chrome; a command's rows are
  // read as drawn (`raw`), where one is no word break to a shell, so the card shows it and is not whole (#6063).
  const raw = stripAnsi(capture).split('\n')
  const lines = raw.map((line) => line.replace(/\u00a0/g, ' '))
  const found = findDialog(lines, raw, engine, capture)
  if (!found) return null
  if (found.view.kind === 'question' && hidesAnswers(found.view)) {
    // Named by its words alone, not by the answers in sight.
    const { permission, question, multi } = found.view
    return permission ? found : { ...found, view: { ...found.view, mark: requestMark(JSON.stringify([question, null, multi])), place: null } }
  }
  const asks = found.view.kind === 'question' && found.start !== undefined && !found.view.typeRow && !found.view.enterSubmits
    && (found.view.command !== undefined || (engine && approves(found.view)))
  const linked = asks ? linksOf(found.view as QuestionView, lines, raw, capture, found.start!, engine) : null
  if (!engine) return { view: linked === null ? found.view : heldCard(found.view as QuestionView, linked), at: found.at }
  const { view, at, spaced } = looseRows(placeApproval(found, lines, engine), lines, found.start, engine)
  const kept = { ...(spaced && { spaced }), ...(linked !== null && { linked }) }
  const own = ownQuestion(found, lines, engine)
  const exact = exactRows(found, lines, raw, engine), words = exact?.words ?? own
  if (words === null || view.kind !== 'question') return { view, at, start: found.start, ...kept }
  const mark = requestMark(words), once = found.once && looseRows(found.once, lines, found.start, engine)
  // Which of its call's questions it is, the engine's own reader reads (`place`).
  return { view: { ...view, mark, ...(own === null ? {} : { place: null }) }, at, start: found.start, ...kept, drawn: exact?.drawn,
    ...(once && { once: { ...once, view: { ...once.view as QuestionView, mark } } }) }
}



/**
 * An approval whose row has words hanging under it that weren't read as its own (a scope wrapped where the pane's width
 * can't tell a wrap from a line of its own) shows that row cut: it is answered on the computer, its No still free; a
 * command card with one isn't whole.
 */
function looseRows(found: FoundDialog, lines: string[], start: number | undefined, engine: PlacedEngine): FoundDialog {
  const { view, at } = found
  if (start === undefined || view.kind !== 'question' || view.typeRow || view.enterSubmits
    || !(view.command !== undefined || approves(view))) return found
  const loose = new Set<string>()
  const scoped = new Map<string, string>()
  // A folder's row that reads two ways (#6166): its every join, and its label cut where it may part.
  const doubt = new Map<string, { joins: string[], label: string }>()
  let row: QuestionRow | undefined, column = 0, twoColumns = false, text = '', said = ''
  // Codex's own choice, over two rows too, and the one that names the start of the command its whole card shows (#6253).
  const always = engine === 'codex' && view.command !== undefined && readWhole(view) ? codexNamed(lines, start, view.command) : null
  // Claude Code's row naming a folder: whole only with its folder, one wrapped joined as a path (`wrappedPath`), and in
  // its own words around it. A wrap that reads as a row is the folder's.
  const scope = (i: number, first: string): void => {
    if (engine === 'codex' && row) {
      if (view.command?.includes('\n')) return
      const label = always?.number === row.number ? `${CODEX_ALWAYS} \`${always.start}\` (p)` : CODEX_EDITS_ROWS.find((words) => ownRows(lines, i, words) > 0)
      if (label !== undefined) { scoped.set(row.number, label); text = label }
      return
    }
    if (!row || !CLAUDE_SCOPE_START_RE.test(first)) return
    let end = i + 1
    while (end < lines.length && lines[end].trim() && (!parseRow(lines[end]) || wrapsAbove(lines, end))
      && cells(/^\s*/.exec(lines[end])![0]) === column) end++
    const { joins, before } = scopeJoins([{ line: lines[i], text: first },
      ...range(i + 1, end).map((j) => ({ line: lines[j], text: lines[j].trim() }))], wrap)
    if (joins.length === 1) { scoped.set(row.number, joins[0]); text = joins[0] }
    else if (joins.length > 1 && before !== null) {
      // Cut before the run the row broke at, as a mask drops a run a pane broke: no letter of the folder past where it
      // may part, and none of a key that may stand there. Every join ends in the same words (CLAUDE_SCOPE_RE), and its
      // words before begin with that row's own (`Yes, …`), so a space is there.
      const space = before.lastIndexOf(' ')
      doubt.set(row.number, { joins, label: `${before.slice(0, space)}\u2026 ${/(?:during this session|from this project)$/.exec(joins[0])![0]}` })
      text = joins[0]
    } else loose.add(row.number)
  }
  // Claude Code wraps a cell short of its own frame, whatever the talk above it draws.
  const frame = range(0, start).findLast((i) => CLAUDE_FRAME_RE.test(lines[i]))
  const wrap = frame === undefined ? 0 : cells(lines[frame].trimEnd()) - 1
  // Its rows end at its footer, unless those words hang in a row.
  for (let i = start; i < lines.length && !(QUESTION_FOOTER_RE.test(lines[i]) && !inRow(lines, i)); i++) {
    const parsed = wrapsAbove(lines, i) ? null : parseRow(lines[i])
    if (parsed) {
      row = view.rows.find((r) => r.number === parsed.number); column = labelColumn(lines[i]); text = row?.label ?? ''; said = parsed.label
      scope(i, parsed.label)
      // A row with a second column (Codex's plan and MCP tool: a short label, then what it does): what hangs under it is
      // the dialog's own, that column's wrap or a row it draws disabled, unnumbered. A command's rows have none: two
      // spaces in one cut it.
      const second = / {2,}\S/.test(lines[i].slice(column).trimStart())
      twoColumns = view.command === undefined && second
      if (view.command !== undefined && second && row) loose.add(row.number)
      continue
    }
    const hang = /^(\s*)(\S.*?)\s*$/.exec(lines[i])
    if (!row || !hang || cells(hang[1]) < column) { if (hang) row = undefined; continue }
    // What hangs under a row that declines or asks for words (a plan's `Tell Claude what to change` and its hint) gives
    // no yes. Under any other, it is the label's next words, in order, or the row is cut.
    if (twoColumns || DECLINE_RE.test(text) || /^tell\b/i.test(text)) continue
    const next = view.command !== undefined && / {2}/.test(hang[2]) ? undefined
      : [`${said} ${hang[2]}`, `${said}${hang[2]}`].find((joined) => text.startsWith(joined))
    if (next === undefined) loose.add(row.number)
    else said = next
  }
  // A letter drawn as nothing in a row (a folder read as another) cuts it, as it does a command.
  for (const r of view.rows) {
    const read = doubt.get(r.number)?.joins ?? [scoped.get(r.number) ?? r.label]
    if (read.some((label) => UNSEEN.test(label) || miscounted(label)) && !DECLINE_RE.test(r.label)) loose.add(r.number)
  }
  // A row that reads two ways is the computer's alone: Yes once and No say nothing of its folder.
  const joined = { ...view, rows: view.rows.map((r) => scoped.has(r.number) ? { ...r, label: scoped.get(r.number)! }
    : doubt.has(r.number) ? { ...r, label: doubt.get(r.number)!.label, onComputer: true as const, letters: lettersMark(doubt.get(r.number)!.joins[0]) } : r) }
  // A folder's row read one way only was broken at spaces alone: no key of it is cut there (#6166).
  if (loose.size === 0) return scoped.size === 0 && doubt.size === 0 ? found : { view: joined, at, spaced: new Set(scoped.keys()) }
  // A command card's rows go to the computer by its being not whole alone: the mask makes it again keeping each row's
  // own mark (recardCommand), and a card made again is never more whole.
  if (view.command !== undefined) return { view: recardCommand({ ...joined, command: view.command }, view.command, false), at }
  return { view: { ...joined, rows: joined.rows.map((r) => loose.has(r.number) && !DECLINE_RE.test(r.label) ? { ...r, onComputer: true } : r) }, at }
}

/** A row the pane cuts at its bottom (`↓ 2. Postgres`, Claude Code 2.1.339): the dialog's other rows are under its edge. */
const CUT_BELOW_RE = /^\s*↓\s*\d+\.\s/
/** The keys Claude Code's question names in its footer. Its other dialogs write theirs small (`enter to confirm`). */
const ANSWER_KEYS_RE = /Enter to select|Space to toggle/

/** The model's own question by its words, its boxes ticked or not, or null for any other dialog: Claude Code's has a row to
 *  type an answer in, on the pane or under its edge, and Codex's an Enter to submit. It is named by which asking it is
 *  (lib/questionController.ts `namedByWords`). */
function ownQuestion({ view, at }: FoundDialog, lines: string[], engine: PlacedEngine): string | null {
  if (view.kind !== 'question') return null
  const cutBelow = () => ANSWER_KEYS_RE.test(lines[at]) && CUT_BELOW_RE.test(lines.slice(0, at).findLast((line) => parseRow(line)) ?? '')
  if (!(engine === 'codex' ? view.enterSubmits : view.typeRow || cutBelow())) return null
  // Codex draws what an option does beside its label, two spaces on, and how much of it was read hangs on the lines above.
  return JSON.stringify([view.question, view.rows.map((row) => engine === 'codex' ? row.label.split(/\s{2,}/)[0] : row.label), view.multi])
}

const CURSOR_RE = /^\s*[❯›>↑↓]?\s*(?=\d+\. )/
/** A rule as a pane draws one across it, a plan's a few cells in: never dashes of a command's or a text's. */
const DRAWN_RULE_RE = /^\s*([\u2500\u2594\u254c])\1{5,}\s*$/
const CLOCK_RE = /(⚠ [^⚠\n]*(?:\n[^⚠\n]*)?\bin)\s+\d+(?::\d\d){1,2}\b/g

/**
 * An approval of Claude Code or Codex as it is drawn, every row of it from its own top, or null for a question (one with boxes to tick too), and where
 * its top is not on the pane (its yes is the computer's then). What a pane draws of its own accord is left out: its cursor,
 * the width of its rules, where it wraps a choice, and in the engine's notes under Claude Code's last dashed rule, where
 * they wrap and the clock of `⚠ Claude Code will automatically block this request in 1:55, …`. [words] is what its mark is
 * made of. [drawn] is the same with every break of a row left in, so it can be compared with a pane of another width (#6172);
 * Codex's without its choices, as whether its last one is read as its footer hangs on where it wraps, and null for its edits,
 * whose diff and path don't say whether a row broke at a blank (#6255).
 */
function exactRows({ view, at, start }: FoundDialog, lines: string[], raw: string[], engine: PlacedEngine): { words: string; drawn: string | null } | null {
  if (start === undefined || view.kind !== 'question' || view.multi || !approves(view)) return null
  const top = engine === 'codex' ? range(0, start).findLast((i) => codexTitle(lines, i)) ?? -1 : claudeTop(lines, start)
  if (top < 0) return null
  // Its choices end at its footer, or at the empty row over it.
  let end = start
  while (end < lines.length && lines[end].trim() && !(at > start && end >= at) && !PERMISSION_FOOTER_RE.test(lines[end])) end++
  const rule = engine === 'claude' ? lines.slice(top, start).findLastIndex((line) => DASHED_RULE_RE.test(line)) : -1
  const notes = rule < 0 ? start : top + rule + 1
  // A lower pane drops Claude Code's blank rows outside its dashed box: those aren't in its mark.
  const box = lines.slice(top, notes).findIndex((line) => DASHED_RULE_RE.test(line))
  const asked = raw.slice(top, notes).filter((row, i) => row.trim() || (box >= 0 && i > box) || rule < 0)
    .map((row) => /^[─━═▔╌]{6,}\s*$/.test(row) ? row[0] : row.replace(/ +$/, ''))
  // Trimmed: a redraw pads its rows to the pane's width (2.1.358, after a scroll), and the same dialog keeps its mark (#6144).
  const noted = raw.slice(notes, start).map((row) => row.replace(/^\s*│(?= )/, '').trimEnd())
  const choices = raw.slice(start, end).map((row) => row.replace(CURSOR_RE, '').trim())
  // A dialog of before 2.1.347 draws no dashed rule: its yes is the computer's, but for a plan's.
  const words = [rule < 0 ? asked.join('\n').replace(CLOCK_RE, '$1') : asked.join('\n'),
    noted.join(' ').replace(/\s+/g, ' ').trim().replace(CLOCK_RE, '$1'), choices.join(' ')].join('\n')
  // A rule of its own reaches the frame's end, a plan's two cells short of it; its gutter stands before two rows or more, or one over 80 cells.
  const edge = cells(lines[top].trimEnd()) - 2
  const barred = (row = '') => GUTTER_RE.test(row)
  const drawn = [...asked, noted.join('\n').replace(CLOCK_RE, '$1'), ...engine === 'claude' ? choices : []].join('\n').split('\n')
    .map((row, i, rows) => barred(rows[i - 1]) || barred(rows[i + 1]) || longRow(row) ? row.replace(GUTTER_RE, '')
      : cells(row) >= edge ? row.replace(DRAWN_RULE_RE, '$1') : row).join('\n')
  return { words, drawn: engine === 'codex' && CODEX_EDITS_RE.test(twoRows(lines, top)) ? null : drawn }
}

/** The frame of the Claude Code dialog whose first row is at `start`, or -1: a plan ready to run has its question under a
 *  frame of its own, below the plan's. */
export function claudeTop(lines: string[], start: number): number {
  const above = (end: number) => lines.slice(0, Math.max(0, end)).findLastIndex((line) => CLAUDE_FRAME_RE.test(line) || CLAUDE_PLAN_FRAME_RE.test(line))
  const top = above(start)
  if (top < 0 || !CLAUDE_READY_RE.test(lines[top + 1])) return top
  const plan = above(top)
  return plan < 0 ? top : plan
}

/** The one row of a card whose dialog hides some of its answers (#6258), as a screen whose rows aren't known has one
 *  (claude/screen.ts SHOWN_CHOICES): it is chosen on the computer. No few answers read as all there are. Row 0 has a
 *  walk, or the reader's protocol refuses the whole screen (worker/screenProtocol.ts). */
export const HIDDEN_ROW: QuestionRow = { number: '0', label: 'Choose', checked: false, walk: 'down', onComputer: true }
const hidesAnswers = (view: QuestionView): boolean => view.rows[0]?.label === HIDDEN_ROW.label && view.rows[0].number === HIDDEN_ROW.number

// Claude Code 2.1.358 under the answers it has room for: `  +2 more options`, ` ↑ 1 more line · +4 more options`, in its own
// column, where no answer's words stand (claude/__fixtures__/low-*). Read by its first mark, so one the pane cuts or wraps
// is it too; `↑ 2 more lines` alone hides no answer, and `↑/↓` starts the footer.
const MORE_ANSWERS_RE = /^ {0,2}(?:\+|[↑↓] )/
/** A row at the edge of the answers drawn: more of them are past it. */
const EDGE_ROW_RE = /^\s*[↑↓]\s*\d+\.\s/
// Codex's place in its question's answers, under them, with how many there are: drawn too when all are in sight (0.180.0).
const CODEX_ANSWERS_RE = /^ {2}option \d+\/(\d+)\b/
const CODEX_ASK_TOP_RE = /^ {2}(?:Question \d+\/\d+|page \d+\/\d+ · Q\d+\/\d+)/

/** Whether the numbered rows on the lines [at], over the footer at [footer], are not all the answers their dialog has. */
function someHidden(lines: string[], at: number[], footer: number, engine: PlacedEngine): boolean {
  const numbers = at.map((i) => parseRow(lines[i])!.number)
  if (numbers.some((number, k) => number !== String(k + 1))) return true
  if (engine === 'codex') {
    const total = lines.slice(at.at(-1)! + 1, footer + 1).flatMap((line) => CODEX_ANSWERS_RE.exec(line)?.[1] ?? []).at(-1)
    return total !== undefined && Number(total) !== at.length
  }
  return at.some((i) => EDGE_ROW_RE.test(lines[i]))
    || lines.slice(at.at(-1)! + 1, footer).some((line) => MORE_ANSWERS_RE.test(line) && !SCROLLED_RE.test(line))
}

/** The rows of a card that hides some of [rows]' dialog's: an approval keeps the one that declines, where it is drawn. */
function hiddenRows(rows: QuestionRow[], approval: boolean): QuestionRow[] {
  const declines = approval ? declining(rows) : undefined
  return [HIDDEN_ROW, ...(declines ? [declines] : [])]
}

const codexAsks = (lines: string[], start: number): number[] =>
  range(0, start).filter((i) => /^ {2}(?:Would you like to|Do you want to|Allow the) /.test(lines[i]))

/** What Codex asks an approval under, over the rows its pane wraps it onto: only in the words it asks a command, an edit or
 *  more access in, which name nothing. A reason or the talk may start a row as a title does, so any other, or two, is told
 *  by none of its words. */
function codexAsked(lines: string[], start: number): string {
  const titles = codexAsks(lines, start)
  const rows = lines.slice(titles[0] ?? start, start)
  const end = rows.findIndex((line) => !line.trim())
  const title = rows.slice(0, end < 0 ? rows.length : end).map((line) => line.trim()).join(' ')
  return titles.length === 1 && /^Would you like to (?:run the following command|make the following edits|grant these permissions)\?$/.test(title)
    ? title : 'Approval required'
}

/** What Claude Code asks right over an approval's rows. */
const CLAUDE_ASKS_RE = /^ (?:Do you want to|Would you like to) /
/** A row of that approval, in its own column: a hidden row's folder may end over the first one drawn, and read as a No. */
const CLAUDE_CHOICE_RE = /^ [ ❯›>↑↓] \d+\. /

/**
 * Claude Code's approval in a pane too low for its rows, the ones on the lines [at] being those it draws, or null for any
 * other. It never says how many it hides: at 80x10 its No is gone, at 80x8 every row but the first (2.1.358). Read as no
 * prompt, a permission that waited was told closed to every client. Told by its place: its question over its rows, and
 * its key hints the last text on the pane.
 */
function lowPermission(lines: string[], raw: string[], at: number[]): { view: QuestionView; index: number } | null {
  const start = at[0]
  if (start === undefined || !at.every((i) => CLAUDE_CHOICE_RE.test(lines[i]))) return null
  let top = start - 1
  while (top > 0 && start - top < 6 && lines[top].trim() && !CLAUDE_ASKS_RE.test(lines[top])) top--
  const under = lines.slice(at.at(-1)! + 1)
  const hints = under.findIndex((line) => /^ {0,2}\S/.test(line) && HINT_START_RE.test(line))
  // Over its hints, only its last row's wrap and the mark of what it hides: rows over its question are the command's.
  if (!CLAUDE_ASKS_RE.test(lines[top] ?? '') || hints < 0 || under.slice(0, hints).some((line) => /^ {0,2}\S/.test(line) && !SCROLLED_RE.test(line))
    || under.some((line, i) => i > hints && /^ {3}/.test(line) && line.trim())
    || !PERMISSION_FOOTER_RE.test(under.slice(hints).map((line) => line.trim()).join(' '))) return null
  const rows = at.map((i) => parseRow(lines[i])!)
  if (!rows.some((row) => SAYS_YES_RE.test(row.label) || DECLINE_RE.test(row.label))) return null
  // With its frame off the pane, its question is all there is to name it by, over the rows it wraps onto.
  const title = frameTop(lines, start, earlierDialogEnd(lines, start, 25)) < 0
    ? clipTitle(lines.slice(top, start).map((line) => line.trim()).join(' ')) : permissionTitle(lines, start)
  // `dialog` without its rows: which are drawn moves with an arrow key, and the permission is the same.
  return { view: { kind: 'question', permission: true, ...commandCard(claudeCommand(lines, start, raw, 'claude'), hiddenRows(rows, true), title),
    multi: false, typeRow: null, dialog: permissionDialog(lines, start, start - 1) }, index: start }
}

/** The column an approval's words start at, at the least, its wrap with them: no row's number is there. Codex's rows stand
 *  at 2, a server's tool's at 4; Claude Code's at 3, its plan mode's at 5. */
const wrapColumn = (engine: PlacedEngine): number => (engine === 'codex' ? 5 : 6)
/** At most this many lines over its keys: Codex's `don't ask again` row repeats a long command's words. */
const BLOCK_LINES = 200

/** The live dialog, with the line of its first row where it has one. */
function findDialog(lines: string[], raw: string[], engine: PlacedEngine | undefined, capture: string): FoundDialog | null {
  // Each CLI words its own footer, and OpenCode rewords it PER SCREEN — `enter submit` on a single
  // question, `enter toggle` on a multi-select, `enter confirm` on a step of a multi-question. They all
  // mark the same thing: the bottom of a live dialog.
  // `enter to submit answer` is Codex's request_user_input dialog (plan mode; captured live in
  // __fixtures__/question-codex.txt). Without it that dialog was never a question at all here: the dial
  // showed nothing while the pane waited, and a question it DID show could never be closed, because
  // the watcher had no fingerprint to notice leaving.
  const footer = lines.findLastIndex((l, i) => QUESTION_FOOTER_RE.test(l) && !inRow(lines, i))
  // The review screen paints no footer and puts its rows BELOW the prompt, so it needs its own anchor.
  // Whichever anchor is LOWER on screen is the live one (the other is scrollback from an earlier step).
  const review = lines.findLastIndex((l) => /Ready to submit your answers/i.test(l))
  // Command Code's review screen has neither Claude's "Ready to submit your answers" line nor a footer:
  // it is a "Submit"/"Cancel" pair under a summary that is itself numbered. Anchor on that PAIR — the two
  // rows adjacent, in that order — because the summary lines above are numbered too and reading them as
  // options is how the device answered everything and then sat there, never submitting. Claude Code's own had neither
  // from 2.1.327 until its `Ask` line.
  const submit = engine === 'claude' ? findSubmitTab(capture, lines) : engine ? null : findSubmitPair(lines)
  // Command Code paints the SAME dialog with no footer at all — the pane simply ends at the last option.
  // Its tab bar is the only thing above the rows that is unmistakably part of the dialog, so it anchors
  // that dialog, read DOWNWARD. Nothing else on either CLI's screen looks like "● X | ◯ Y" followed by a
  // numbered list, which is what keeps ordinary numbered output from being read as a question.
  const tabBar = engine ? -1 : findTabBarDialog(lines)
  // A permission prompt is one more anchor, and every anchor is ranked the same way: whichever sits
  // lowest on screen is the live dialog, the others are scrollback. That ordering is what keeps the two
  // apart in both directions — codex and hermes draw an approval whose footer the question anchor also
  // matches, and there the footer is BELOW the rows, so the question path (which reads a better title off
  // the same block) still wins. And a footer-less dialog under an answered one is the live one: anchored
  // on the answered one's footer instead, Command Code's question was announced as the OLD question.
  const permission = parsePermissionPane(lines, raw, engine)
  if (permission && permission.index > Math.max(footer, review, submit?.index ?? -1, tabBar)) {
    return { view: permission.view, at: permission.index, start: permission.index }
  }
  if (tabBar > Math.max(footer, review, submit?.index ?? -1)) {
    const view = parseDownward(lines, tabBar)
    return view && { view, at: tabBar }
  }
  if (review > footer && review > (submit?.index ?? -1)) {
    for (let i = review + 1; i < lines.length && i - review <= 10; i++) {
      const row = parseRow(lines[i])
      if (row && /^submit answers$/i.test(row.label)) return { view: { kind: 'review', submitRow: row.number }, at: review }
    }
    return null
  }
  if (submit && submit.index > footer) return { view: { kind: 'review', submitRow: submit.row }, at: submit.index }
  if (footer < 0) return null

  // Rows belonging to this dialog: the numbered rows just above the footer, back to the row numbered 1 —
  // and never from above an earlier dialog's end, which is where a dialog whose top is scrolled out of
  // the pane would otherwise borrow its first rows.
  const rows: QuestionRow[] = []
  let checkbox = false   // `[ ]` / `[✔]` on a row ⇒ this question is multi-select
  let start = -1
  const enterSubmits = /enter to submit (?:answer|all)\b/i.test(lines[footer])
  // The top of the model's own question, over which no row is its: a reply may number its lines. One answered before this
  // dialog may still be drawn over it.
  const asked = engine === 'claude' ? askBarEnd(lines, footer)
    : engine === 'codex' && enterSubmits ? lines.slice(0, footer).findLastIndex((line) => CODEX_ASK_TOP_RE.test(line)) : -1
  const floor = Math.max(earlierDialogEnd(lines, footer, 40), asked)
  // The model's own question, told by its keys. Any other dialog's rows are one block right over its keys, each in the
  // engine's own column with its wrap under its words: numbered lines over that block are a command's or the talk's (#6258).
  const own = asked >= 0 || enterSubmits || (engine === 'claude' && /enter to select|space to toggle/i.test(lines[footer]))
  const block = engine !== undefined && !own ? wrapColumn(engine) : undefined
  let within = false
  const at: number[] = []
  const width = widthOf(lines)
  for (let i = footer - 1; i > floor && footer - i <= (block === undefined ? 40 : BLOCK_LINES); i--) {
    if (block !== undefined) {
      const wrap = lines[i].trim() !== '' && cells(/^\s*/.exec(lines[i])![0]) >= block
      const placed = !wrap && parseRow(lines[i]) !== null && numberColumn(lines[i]) < block
      if (within && !wrap && !placed) break
      within ||= wrap || placed
      if (!placed) continue
    }
    const row = readRow(lines, i, width)
    if (!row || wrapsAbove(lines, i)) continue
    rows.unshift(row)
    at.unshift(i)
    if (BOX_ROW.test(lines[i])) checkbox = true
    if (row.number === '1') { start = i; break }
  }
  // Codex's form takes one choice a question: a label that opens with a bracket is no box (#6262).
  if (enterSubmits) checkbox = false
  const answerable = rows.filter((r) => !CHAT_ROW.test(r.label) && !TYPE_ROW.test(r.label))
  // Codex's approvals have no row to type in: one that reads so is a command's.
  const typeRow = engine === 'codex' && !own ? null : rows.find((r) => TYPE_ROW.test(r.label)) ?? null
  // Row 1 out of the pane: the dialog is open, but its question is gone. Codex's request_user_input keeps its footer while a
  // short pane cuts its top; Claude Code's fullscreen renderer keeps no history, so a dialog taller than its pane loses its
  // question and row 1 (2.1.327-2.1.337, #4872), and 2.1.339 may show none of its rows at all, only an option's
  // description under the `↑ 26 more lines` it scrolled past (engines/claude/__fixtures__/question-huge-2.1.339-60x12.txt).
  // Its footer counts only at the pane's bottom, Codex's too: an answered dialog whose top left the history stays in the
  // scrollback over the prompt box that came back, and read as open it held that pane, and rang as a cut question
  // (#6154). Under Codex's live one is only its `esc to interrupt`.
  const cut = (): FoundDialog => ({ view: { kind: 'question', partial: true, ...(enterSubmits ? { enterSubmits } : {}), question: '', rows: answerable, multi: checkbox, typeRow }, at: footer })
  // Its question in sight, some of its answers not: a card of its words, answered on the computer (#6258). An approval
  // has a row that declines it, so one without has more; the model's own question needs none.
  const noDecline = engine !== undefined && !own && /^(?:Yes|Allow)\b/.test(rows[0]?.label ?? '') && !rows.some((row) => REJECT_RE.test(row.label))
  // Claude Code asks for a fetch under a question's footer, in an approval's shape.
  const low = engine === 'claude' && !own && (start < 0 || noDecline) ? lowPermission(lines, raw, at) : null
  if (low) return { view: low.view, at: footer, start: low.index }
  // Codex's, with rows over the ones drawn out of sight.
  const lastRows = engine === 'codex' && !own && rows.some((row) => SAYS_YES_RE.test(row.label) || DECLINE_RE.test(row.label)) && codexAsks(lines, at[0]).length > 0
  const hides = engine !== undefined && rows.length > 0 && footerAtBottom(lines, footer) && (asked >= 0 || start >= 0 || lastRows)
    && (noDecline || someHidden(lines, at, footer, engine))
  if (hides && start < 0) start = at[0]
  if (start < 0 && (rows.length || scrolledAbove(lines, footer)) && footerAtBottom(lines, footer)) return cut()
  if (start < 0 || rows.length === 0) return null
  // A live dialog's rows are the lowest on its pane: numbered rows under this footer are another dialog's, and the footer
  // the words of one (a command's row), whose digits press that dialog's rows. And they run 1, 2, 3: any other run holds
  // a label's words that read as a row.
  if (engine && (lines.slice(footer + 1).some((line) => parseRow(line)) || (!(hides && (asked >= 0 || lastRows)) && rows.some((row, k) => row.number !== String(k + 1))))) return null

  // Claude Code's Submit tab since 2.1.339, which has a footer and no "Ready to submit your answers" (#6158). By its open tab
  // and its row together: a model may name an option, or a header, either way.
  const submitRow = engine === 'claude' ? rows.find((row) => /^submit answers$/i.test(row.label)) : undefined
  if (submitRow && askBar(capture.split('\n'), start)?.open === 'submit') {
    return { view: { kind: 'review', submitRow: submitRow.number }, at: footer }
  }

  // The question is the nearest real text line above the rows. The dialog paints it between its header
  // and its rows — `[tab bar | header chip] · blank · question · blank · rows` — so those, and a rule,
  // are the TOP of this frame. Stop there, never skip past: mid-repaint the question line can be blank
  // for one capture, and walking on would pick up the PREVIOUS question still sitting in scrollback and
  // pair a stale title with the live options. An empty result just means "look again next tick". The
  // end of an earlier dialog is a top too: its footer is not this dialog's question. So is Claude Code's `Ask` line.
  let question = engine === 'claude' ? gutteredQuestion(lines, start) ?? '' : ''
  const top = Math.max(earlierDialogEnd(lines, start, 12), engine === 'claude' ? askBarEnd(lines, start) : -1)
  for (let i = start - 1; i > top && start - i <= 12 && !question; i--) {
    const line = lines[i].trim()
    if (!line) continue
    if (/[←→]/.test(line) || /^[☐☒✔✓]/.test(line) || /^[─━-]{6,}$/.test(line)) break
    // Hermes's batch panel marks the active question with `▸`; that marker is chrome, not the question.
    question = line.replace(/^▸\s*/, '')
    break
  }
  if (hides && question) {
    // One of several rows whose frame is off the pane: which are its first can't be told, so its words aren't. Nor is the
    // end of a hidden answer, in an answer's column, its question.
    if ((engine === 'claude' && question.startsWith('│')) || (own && /^ {3}/.test(lines.slice(0, start).findLast((line) => line.trim()) ?? ''))) return cut()
    const approval = lastRows || (!own && approves({ kind: 'question', question, rows, multi: false, typeRow }))
    return { view: { kind: 'question', ...(approval ? { permission: true } : {}), ...(enterSubmits ? { enterSubmits } : {}),
      question: (noDecline && engine === 'codex') || lastRows ? codexAsked(lines, start) : question, rows: hiddenRows(rows, approval), multi: false, typeRow: null,
      dialog: dialogAbove(lines, start, start, top) }, at: footer, start }
  }

  const command = engine === 'claude' ? claudeCommand(lines, start, raw, engine) : codexCommand(lines, start, raw, engine)
  const found = (read: ReadCommand | null, rows: QuestionRow[]): FoundDialog => ({
    view: {
      kind: 'question',
      ...(enterSubmits ? { enterSubmits } : {}),
      ...commandCard(read, rows, question),
      multi: checkbox,
      typeRow,
      dialog: dialogAbove(lines, start, footer, top),
    },
    at: footer,
    start,
  })
  const once = command?.once
  return { ...found(command, answerable), ...(once && { once: found({ ...command, command: once.command, whole: true },
    answerable.map((row) => row.number === once.row ? { ...row, onComputer: true } : row)) }) }
}

/** A row of Claude Code's question behind its gutter. */
const QUESTION_GUTTER_RE = /^ {2}\u2502 /

/**
 * The question of Claude Code's dialog whose first row is at [start], where it wraps: 2.1.357 draws each of its lines
 * behind a `│ ` gutter, from the row under its `Ask` line's blank to the row over row 1 (#6166). The gutter is the
 * frame's by that place: two rows at least (one line has none), every row between them behind it. Its words joined as
 * Claude Code wrapped them, at a space; a row full to its wrap, two cells short of the frame (78 of 80, 41 of 43), may
 * have broken a word, a key too, so the question is cut before that row's last run. Null for any other.
 */
function gutteredQuestion(lines: string[], start: number): string | null {
  const blank = askBarEnd(lines, start)
  if (blank < 0 || start - blank - 1 < 2 || range(blank + 1, start).some((i) => !QUESTION_GUTTER_RE.test(lines[i]))) return null
  const rule = lines.slice(0, start).findLastIndex((line) => CLAUDE_FRAME_RE.test(line))
  const wrap = cells(lines[rule].trimEnd()) - 2
  let words = ''
  for (const i of range(blank + 1, start)) {
    words = `${words}${words ? ' ' : ''}${lines[i].trimEnd().replace(QUESTION_GUTTER_RE, '')}`
    if (i + 1 < start && cells(lines[i].trimEnd()) >= wrap) return `${words.slice(0, Math.max(0, words.lastIndexOf(' ')))}\u2026`
  }
  return words
}

/** The blank row under the `Ask` line (`askBar`) of the dialog whose first row is at [start], or -1. What stands over it is
 *  none of the question: its tabs change as its call's others are answered, and wrap with the pane (#6153). */
function askBarEnd(lines: string[], start: number): number {
  const rule = lines.slice(0, start).findLastIndex((line) => CLAUDE_FRAME_RE.test(line))
  if (rule < 0 || !/^ {2}Ask /.test(lines[rule + 1])) return -1
  return lines.slice(0, start).findIndex((line, i) => i > rule && !line.trim())
}

/** The mark Claude Code puts over its footer when a short pane hides part of a dialog: `↑ 26 more lines` (2.1.337 on), a
 *  row of its own. */
export const SCROLLED_RE = /^\s*[↑↓] (?:\d+|\d{1,3}(?:,\d{3})+) more lines?\s*$/

/** Whether the nearest text over the footer at `footer` is the dialog's scroll mark. */
function scrolledAbove(lines: string[], footer: number): boolean {
  for (let i = footer - 1; i >= 0; i--) if (lines[i].trim()) return SCROLLED_RE.test(lines[i])
  return false
}

/** Whether nothing but blank rows and the footer's own wrapped hints (`Esc to cancel` under `… ctrl+g to edit in Vim ·`
 *  at 60 columns, Claude Code 2.1.337) sits under the footer at `footer`. */
function footerAtBottom(lines: string[], footer: number): boolean {
  return lines.slice(footer + 1).every((line) => !line.trim() || HINT_START_RE.test(line))
}

/**
 * A footer-anchored dialog, whole: up to 12 lines above its rows — stopping at a rule, a tab bar, the
 * agent's own output (a `•`/`⏺` bullet) or [floor], the end of an earlier dialog — down to its last row. Codex puts
 * the command it asks about here (`$ …`, wrapped over as many lines as it takes), with its reason and
 * environment. Its live line above is drawn with `•` or `◦`, whichever it is at a redraw: with `◦` read as the
 * dialog's, the same approval had a second id (#6124).
 */
function dialogAbove(lines: string[], start: number, footer: number, floor: number): string {
  let top = start
  for (let i = start - 1; i > floor && start - i <= 12; i--) {
    const line = lines[i].trim()
    if (/^[•◦⏺●]/.test(line) || /[←→]/.test(line) || /^[─━═-]{6,}$/.test(line)) break
    top = i
  }
  return lines.slice(top, footer).map((line) => line.trimEnd()).join('\n').trim()
}

/**
 * A dialog that asks to RUN or CHANGE something (an approval), whichever parser read it: a framed
 * permission prompt, or a footer dialog whose first row approves, whose rows include a rejection, and
 * which declines by an engine's decline row (`DECLINE_ACTION_RE`), names a command (`$ …`), asks "would you like
 * to run / make …", or carries the title Hermes or Copilot gives an approval that boxes its command with neither:
 * Hermes's `Dangerous Command`, Copilot's `Copilot is attempting to access the following URL:` (words read from
 * lib/__fixtures__/permission-hermes.txt and permission-copilot.txt). What the pair's floor treats as a permission
 * prompt (pair/classify.ts), the screen's `permission_open`, and a question's `permission` notice. A title more than
 * 12 lines above the rows is out of the dialog, so a rule that must never miss an approval also asks offersApproval
 * (lib/questionController.ts `keepsIdByWords`).
 */
export function isApprovalDialog(view: QuestionView): boolean {
  if (view.permission) return true
  if (!offersApproval(view.rows)) return false
  if (view.rows.some((row) => DECLINE_ACTION_RE.test(row.label))) return true
  const text = view.dialog ?? view.question
  return /(^|\n)\s*\$ /.test(text) || /would you like to (run|make|apply|execute|edit|write)/i.test(text)
    || /(^|\n)\W*Dangerous Command\b/.test(text) || /\bis attempting to [^:\n]{0,60}:/i.test(text)
}

/** The row by which an engine declines an action it asked to take, `No, and tell <engine> what to do differently`,
 *  which Claude Code and Copilot draw too. Every approval Codex draws (a command, edits, network access, input to a
 *  terminal) ends on it, a request for permissions on `No, continue without permissions` (0.178.0 captures, #5623).
 *  Codex's titles vary (`Do you want to approve network access…`, `Would you like to send input…`, `…grant these
 *  permissions?`) and sit above the reason the model wrote, which at 60 columns pushes the title past the 12 lines
 *  read above the rows; the rows are always on screen. */
const DECLINE_ACTION_RE = /^no, (and tell \S+ what to do differently|continue without permissions)\b/i

/** Match an answer to a row. The device stores option labels in an 80-byte buffer, so a long label comes
 *  back truncated — prefix matches count, in both directions. */
/**
 * The keystrokes that commit one row.
 *
 * Every engine but Amp numbers its options, so the digit both selects and submits in one press. Amp
 * draws an unnumbered list navigated with the arrow keys, so its rows carry an index and are reached by
 * walking down to them.
 */

/**
 * The keys that select a row of a dialog that numbers nothing: walk to it from the first row, then commit. The
 * row's `number` carries its index there (facets/screen.ts `walk`). Amp stacks its rows (`down`); Kilo, and
 * OpenCode's permission prompt that Kilo inherited, lay them side by side (`right`). Returned as a list because
 * `sendKey` sends exactly one tmux key name per call.
 */
export function walkKeys(walk: NonNullable<QuestionRow['walk']>, row: QuestionRow): string[] {
  const index = Number(row.number)
  const steps = Number.isFinite(index) && index > 0 ? index : 0
  return [...Array(steps).fill(walk === 'right' ? 'Right' : 'Down'), 'Enter']
}
