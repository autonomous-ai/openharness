/**
 * A pane's question as every client is shown it. A key in a question, an option or a command an agent asks to run
 * would show on the phone's and the desktop's notification, the dial and `harness wait`, so it is masked as `[secret]`
 * where the pane is read, before the core shapes the question (spec Decision 6). The core answers by those words and
 * keys the row by its number, so an answer goes in by keystroke, never by typing the masked words.
 */
import type { PaneView, QuestionRow, QuestionView } from '../engines/facets/screen.js'
import { offersApproval, parseRow, recardCommand, stripAnsi } from '../engines/kit/questionPane.js'
import { requestMark } from '../engines/kit/requestMark.js'
import { maskSecrets } from './secretMask.js'
import { maskCut } from './secretMaskCut.js'

/**
 * How the core reads a label when it matches an answer to a row (lib/questionController.ts `norm`, `matchRow`). Kept
 * here: importing questionController.ts would load the engines' contracts into every engine worker.
 */
function norm(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').replace(/[.…]+$/, '').trim()
}

/** The dial keeps a label to this many bytes, and an answer by label is matched by its start (spec Decision 8). */
const DIAL_LABEL_BYTES = 80
const dialCut = (label: string) => Buffer.from(label).subarray(0, DIAL_LABEL_BYTES).toString()

/**
 * Whether the core could take an answer meant for one label as the other's (lib/questionController.ts `matchRow`): the
 * same words up to the dial's cut, or one the start of the other. Both are read by `norm`.
 */
function alike(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a) || dialCut(a) === dialCut(b)
}

/** The number a row is shown under: its own, or for a row the pane walks to, which shows none, its place from 1. */
const rowPlace = (row: QuestionRow) => (row.walk ? String(Number(row.number) + 1) : row.number)

/**
 * A permission's title as Claude Code's reading cuts it (engines/kit/questionPane.ts `clipTitle`): 159 characters and
 * `…`. Its last run may be part of a key no shape matches any more.
 */
const TITLE_CUT = 160

/** `Question 2/3`: a question's place among its call's questions, as Codex paints it over the question and agy heads it. */
const COUNTER = /^Question\s+(\d+)\s*\/\s*(\d+)\b/
/** How many lines a question may run under its counter: as far up as engines/kit/questionPane.ts reads a question. */
const COUNTER_REACH = 12

/**
 * Fewest characters of a run at the pane's edge taken as part of a key the pane broke there: a word that long ends at
 * the edge by chance only now and then, and a shorter piece says little of a key.
 */
const FRAGMENT = 8
/**
 * How far short of the pane's widest line (a rule spans it) text the pane wrapped may end: the engines keep a margin on
 * their right (Codex wraps a 48-column pane at 47, Claude Code its prompt on 120 at 117).
 */
const EDGE = 3

/** The capture's lines as shown: no escape sequences (an OSC 8 link's address is not on screen), no trailing spaces. */
function screenLines(capture: string): string[] {
  return stripAnsi(capture).replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '').replace(/\u00a0/g, ' ').split('\n')
    .map((line) => line.trimEnd())
}

/**
 * Whether the pane may have broken [line]'s last run at its right edge, as it breaks a key longer than the pane is wide:
 * the line reaches the edge, and its last run is FRAGMENT long and ends in a character a key holds (a letter, a number,
 * `-_+/=`), so a sentence's end or a rule at the edge is never taken for one.
 */
function brokenAtEnd(line: string | undefined, width: number): boolean {
  if (line === undefined || line.length < width - EDGE) return false
  const last = lastRun(line)
  return last.length >= FRAGMENT && /[\w+/=-]$/.test(last)
}

/** [line]'s last run of non-white-space, in one pass from its end: `/\S*$/` retries from every position of a long run
 *  before it, quadratic on a minified bundle `tmux capture-pane -J` keeps on one line. */
function lastRun(line: string): string {
  let start = line.length
  while (start > 0 && !/\s/.test(line[start - 1])) start--
  return line.slice(start)
}

/**
 * The lines the reading took [row]'s label from when it joined lines the pane wrapped (engines/kit/questionPane.ts
 * `readRow`): the row's own line and each line after it, the label being their words joined with a space. Null for a
 * label of one line. The lowest row of its number is the live dialog's.
 */
function wrappedLines(lines: string[], row: QuestionRow): string[] | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!ROW_START.test(lines[i])) continue
    const first = parseRow(lines[i])
    if (first?.number !== row.number) continue
    if (!row.label.startsWith(`${first.label} `)) return null
    const own = [lines[i]]
    let rest = row.label.slice(first.label.length + 1)
    for (let j = i + 1; j < lines.length && rest !== ''; j++) {
      const words = lines[j].trim()
      if (words === '' || !(rest === words || rest.startsWith(`${words} `))) return null
      own.push(lines[j])
      rest = rest.slice(words.length + 1)
    }
    return rest === '' ? own : null
  }
  return null
}
/** How a row's line starts (engines/kit/questionPane.ts `parseRow`), anchored so a long line that is no row costs nothing,
 *  and with no two white-space runs side by side to backtrack across. */
const ROW_START = /^\s*(?:[❯›>↑↓]\s*)?\d+\.\s/

/**
 * Where a label read over [own], its lines, is to be cut: after the words of the first line the pane may have broken a
 * key at. That is a line `brokenAtEnd` takes for one, or a line whose last run and the next line's first make a key
 * whole, however short its first piece and wherever the engine wrapped it. A line that merely fills the pane is not
 * one: a wrap at a word ends there as often (Claude Code 2.1.339's fullscreen dialog, whose widest line is such a wrap).
 * Null when it is cut nowhere.
 */
function cutAtBreak(own: string[], width: number): string | null {
  for (let k = 0; k + 1 < own.length; k++) {
    const run = lastRun(own[k])
    const next = /\S+/.exec(own[k + 1])![0]
    if (brokenAtEnd(own[k], width) || maskSecrets(`${run}${next}`).count > 0) {
      return [parseRow(own[0])!.label, ...own.slice(1, k + 1).map((line) => line.trim())].join(' ')
    }
  }
  return null
}

/** A row of Claude Code's question behind its gutter (engines/kit/questionPane.ts `gutteredQuestion`). */
const QUESTION_GUTTER = /^ {2}\u2502 /

/**
 * [question] as its reader joined it from rows behind Claude Code's `│ ` gutter, cut before a row's last run that the
 * next row's first completes as one the mask hides, as a command's rows are (#6166): joined at a space, the mask would
 * see neither half. Its reader's own cut (`…`, at a row full to the wrap) is such a question too, and only the breaks
 * before it are its words'. Null where it has no such rows, or no such run.
 */
function gutterCut(lines: string[], question: string): string | null {
  for (let end = lines.length - 1; end > 0; end--) {
    if (!QUESTION_GUTTER.test(lines[end])) continue
    let start = end
    while (start > 0 && QUESTION_GUTTER.test(lines[start - 1])) start--
    const rows = lines.slice(start, end + 1).map((line) => line.trimEnd().replace(QUESTION_GUTTER, ''))
    const shown = question.endsWith('\u2026') ? question.slice(0, -1) : question
    if (rows.length < 2 || (rows.join(' ') !== question && !(shown !== question && rows.join(' ').startsWith(shown)))) { end = start; continue }
    for (let k = 0, at = rows[0].length; k + 1 < rows.length && at <= shown.length; at += 1 + rows[++k].length) {
      if (maskSecrets(`${lastRun(rows[k])}${/^\S*/.exec(rows[k + 1])![0]}`).count === 0) continue
      const words = rows.slice(0, k + 1).join(' ')
      return `${words.slice(0, Math.max(0, words.lastIndexOf(' ')))}\u2026`
    }
    return null
  }
  return null
}

/** [text] masked, with the run at each end the pane broke ([head], [tail]) dropped for `…`, unless it ends in a mask. */
function maskBroken(text: string, head: boolean, tail: boolean): string {
  if (!head && !tail) return maskSecrets(text).text
  return maskCut(`${head ? '\u2026' : ''}${text}${tail && !text.endsWith('\u2026') ? '\u2026' : ''}`, { head, tail }).text
}

/**
 * The place, from 1, of [view]'s question among its call's questions, from the `Question n/m` counter on the question's
 * own line or the lines right above it: 0 for its call's only one, null with no counter there.
 */
export function questionCounter(capture: string, view: PaneView): number | null {
  if (view?.kind !== 'question' || !view.question) return null
  const lines = screenLines(capture).map((line) => line.trim())
  const at = lines.findLastIndex((line) => line.endsWith(view.question))
  for (let i = at; i >= 0 && at - i <= COUNTER_REACH && lines[i]; i--) {
    const counter = COUNTER.exec(lines[i])
    if (counter) return Number(counter[2]) >= 2 ? Number(counter[1]) : 0
  }
  return null
}

/**
 * [view], read off [capture], with its question and every label masked; `dialog` stays as painted, since an approval's
 * id and the pair's floor rest on it (spec Decision 8). The reading keeps one screen line for a question, an option or a
 * permission's title, so a key the pane broke at its edge leaves a part there no shape matches: that run is dropped. The
 * core takes the first row an answer's words match, so options that read alike once masked, but not before, gain their
 * row's number (`(2) Use [secret]`), or the second would select the first. The number goes first: the dial keeps a
 * label to 80 bytes and answers by its start. A question the mask changed gains [place], its place among its dialog's
 * questions (Claude Code's tab, or `questionCounter`): the core keys an answer to a question by its words, and the
 * reading sees one question at a time, so two masked alike would read as one. 0, a call's only question, gains none. One
 * named by its asking carries [place] besides, masked or not (#6153).
 */
export function maskPaneView(view: PaneView, capture: string, place: number | null, spaced: ReadonlySet<string> = new Set()): PaneView {
  if (view?.kind !== 'question') return view
  const shown = { ...maskQuestion(view, capture, place, spaced), ...(view.place === undefined ? {} : { place }) }
  if (!view.permission && !offersApproval(view.rows)) return shown
  return { ...shown, mark: requestMark(JSON.stringify([view.question, view.command, view.rows.map((row) => row.label), view.mark])) }
}

function maskQuestion(view: QuestionView, capture: string, place: number | null, spaced: ReadonlySet<string>): QuestionView {
  const lines = screenLines(capture)
  const width = lines.reduce((widest, line) => Math.max(widest, line.length), 0)
  // The line a text ends on, as the reading took it: an option's row, a question's line, a title's argument.
  const endsBroken = (text: string) => text !== '' && brokenAtEnd(lines.findLast((line) => line.trim() !== ''
    && (line.endsWith(text) || text.endsWith(line.trim()))), width)
  // A question is its line's whole text: the line above it ends in the run the pane broke.
  const startsBroken = (text: string) => text !== ''
    && brokenAtEnd(lines[lines.findLastIndex((line) => line.trim() === text) - 1], width)
  // A label starts after its number on its own line, so only its end can be broken. One the reading joined over lines
  // the pane wrapped ends, as one screen line did, at the first of its own lines the pane may have broken a key at: past
  // it is the rest of a run, which no shape matches apart. A row its reader proved broke at spaces alone ([spaced]) is
  // its words as they are: no run of it is cut (#6166).
  const masked = view.rows.map((row) => {
    if (spaced.has(row.number)) return maskBroken(row.label, false, false)
    const own = wrappedLines(lines, row)
    const cut = own && cutAtBreak(own, width)
    return cut === null ? maskBroken(row.label, false, endsBroken(row.label)) : maskBroken(cut, false, true)
  })
  const read = masked.map(norm)
  const raw = view.rows.map((row) => norm(row.label))
  const cut = view.permission && view.question.length === TITLE_CUT && view.question.endsWith('\u2026')
  const guttered = gutterCut(lines, view.question)
  const question = guttered !== null ? maskSecrets(guttered).text
    : maskBroken(view.question, startsBroken(view.question), cut || endsBroken(view.question))
  if (view.command !== undefined) {
    // A command card's words are its command's: masked a row at a time, a key the pane broke at a row's end (or over two
    // rows) dropped for `…`, and then not whole, as the reader can't be sure of that row. Claude Code wraps a long row at
    // a space it carries to the next row, so a row that goes on with one was not broken at its end.
    const rows = view.command.split('\n')
    const broken = rows.map((row, k) => k + 1 < rows.length && row !== '' && ((endsBroken(row) && !/^\s/.test(rows[k + 1]))
      || maskSecrets(`${lastRun(row)}${/\S*/.exec(rows[k + 1].trimStart())![0]}`).count > 0))
    const command = rows.map((row, k) => maskBroken(row, k > 0 && broken[k - 1], broken[k])).join('\n')
    // What a mask hides is not seen, and may be more than a key (`rm -rf basic ~/Documents/x` shows `rm -rf basic
    // [secret]`): a card whose command or rows lost anything to it, a row at a time or as one text as the dial masks it,
    // is not whole (#6063). A row answered on the computer gives nothing from afar, whatever it lost (#6166).
    const hid = command !== view.command || maskSecrets(view.command).count > 0
      || view.rows.some((row, i) => !row.onComputer && (masked[i] !== row.label || maskSecrets(row.label).count > 0))
    return recardCommand({ ...view, command: view.command, rows: view.rows.map((row, i) => ({ ...row, label: masked[i] })) }, command, view.whole === true && !broken.includes(true) && !hid)
  }
  return {
    ...view,
    question: question !== view.question && place ? `(${place}) ${question}` : question,
    rows: view.rows.map((row, i) => ({
      ...row,
      label: read.some((other, j) => alike(other, read[i]) && !alike(raw[j], raw[i])) ? `(${rowPlace(row)}) ${masked[i]}` : masked[i],
    })),
    typeRow: view.typeRow && { ...view.typeRow, label: maskSecrets(view.typeRow.label).text },
  }
}
