/**
 * A pane's question as every client is shown it. A key in a question, an option or a command an agent asks to run
 * would show on the phone's and the desktop's notification, the dial and `harness wait`, so it is masked as `[secret]`
 * where the pane is read, before the core shapes the question (spec Decision 6). The core answers by those words and
 * keys the row by its number, so an answer goes in by keystroke, never by typing the masked words.
 */
import type { PaneView, QuestionRow, QuestionView } from '../engines/facets/screen.js'
import { offersApproval, parseRow, recardCommand, shownLetters } from '../engines/kit/questionPane.js'
import { stripAnsi } from '../engines/kit/pane.js'
import { lettersMark, requestMark } from '../engines/kit/requestMark.js'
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
/** No pane a person reads a card's command on is narrower. */
const NARROWEST = 30

/** The capture's lines as shown: no escape sequences, no trailing spaces. */
function screenLines(capture: string): string[] {
  return stripAnsi(capture).replace(/\u00a0/g, ' ').split('\n')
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

const oneRun = (row: string) => !/\s/.test(row.trim())
/** How many letters under a row its last run is read on for: enough for the mask to know it by, so that a command of many
 *  full rows takes no longer for each. */
const RUN_REACH = 256
/** An address whose name goes on with `:` and more, no `@` yet (lib/secretMask.ts `URL_PASSWORD`). */
const OPEN_ADDRESS = /:\/\/[^\s:/?#]*:[^\s/?#]+$/

/** Whether the last run of row [k] and the first of the row under it are one to the mask, on their own or read as one text
 *  with the two rows before them. A row between that is one run may be its middle: in a command, whose rows may be lines
 *  of their own, only one that [fills] the pane. The run may end where any of these rows does, so each row is asked. An
 *  address still open as far as it is read is one too. */
function oneText(rows: string[], k: number, fills = (_k: number) => true): boolean {
  const own = lastRun(rows[k])
  const text = rows.slice(Math.max(0, k - 2), k + 1).join('\n')
  const over = text.slice(0, text.length - own.length)
  const before = maskSecrets(over).count
  let run = own
  for (let i = k + 1; i < rows.length && run.length < own.length + RUN_REACH; i++) {
    run += /^\S*/.exec(rows[i].trim())![0]
    if (maskSecrets(run).count > 0 || maskSecrets(`${over}${run}`).count > before) return true
    if (!oneRun(rows[i]) || !fills(i)) return false
  }
  return run.length >= own.length + RUN_REACH && OPEN_ADDRESS.test(run)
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

/** Whether [words] are Claude Code's choice up to its own word `commands`, and [next], the line under them, goes on with the
 *  folder they are for: `Yes, and don't ask again for … commands` | `in /…` (#6258). */
const namesFolder = (words: string, next: string) =>
  /^Yes, and don't ask again for \S.* commands$/.test(words) && /^\s*in (?:~?\/|[A-Za-z]:\\)/.test(next)
/** That choice as far as inside its folder's name, and its words before it. */
const IN_FOLDER = /^(Yes, and don't ask again for \S.* commands in) (?:~?\/|[A-Za-z]:\\)/

/**
 * Where a label read over [own], its lines, is to be cut: after the words of the first line the pane may have broken a
 * key at. That is a line `brokenAtEnd` takes for one, or a line whose last run and the next line's first make a key
 * whole, however short its first piece and wherever the engine wrapped it. A line that merely fills the pane is not
 * one: a wrap at a word ends there as often (Claude Code 2.1.339's fullscreen dialog, whose widest line is such a wrap).
 * Nor is Claude Code's own word before the folder it names (`namesFolder`). Null when it is cut nowhere.
 */
function cutAtBreak(own: string[], width: number): string | null {
  for (let k = 0; k + 1 < own.length; k++) {
    const words = () => [parseRow(own[0])!.label, ...own.slice(1, k + 1).map((line) => line.trim())].join(' ')
    if ((brokenAtEnd(own[k], width) && !namesFolder(words(), own[k + 1])) || oneText(own, k)) return words()
  }
  return null
}

/** How wide a capture's pane is: its widest line, or [cols] where that is narrower: tmux gives a line it wrapped itself as one. */
const paneWidth = (lines: string[], cols: number) => Math.min(cols, lines.reduce((widest, line) => Math.max(widest, line.length), 0))

/**
 * [view], a command's card, with Claude Code's choice for a folder the pane broke, or may have, cut before the folder and
 * the computer's alone, as a folder's row that reads two ways is (#6166): Yes once and No say nothing of it (#6258). A break
 * in the words before the folder, or one in a key, is the mask's.
 */
export function cutFolder(view: PaneView, capture: string, cols = Infinity): PaneView {
  if (view?.kind !== 'question' || view.command === undefined || !view.rows.some((row) => row.label.startsWith('Yes, and don\'t ask again for '))) return view
  const lines = screenLines(capture), width = paneWidth(lines, cols)
  const rows = view.rows.map((row) => {
    const own = wrappedLines(lines, row) ?? lines.filter((line) => parseRow(line)?.label === row.label).slice(-1)
    if (own.some((_line, k) => k + 1 < own.length && oneText(own, k))) return row
    // Broken in its folder, wherever that is: at a blank or inside a word, no one can say.
    const above = [parseRow(own[0])!.label, ...own.slice(1, -1).map((line) => line.trim())].join(' ')
    const words = IN_FOLDER.exec(cutAtBreak(own, width) ?? (brokenAtEnd(own.at(-1), width) ? row.label : own.length > 1 ? above : ''))?.[1]
    return words === undefined ? row : { ...row, label: `${words}\u2026`, onComputer: true as const, letters: lettersMark(row.label) }
  })
  return { ...view, rows }
}

/** The lines [rows], a command's, were read from: one block, the lowest over the choice numbered [first]. Null where none
 *  is all of them. A card writes some letters as their number (engines/kit/questionPane.ts `shownLetters`). */
function commandLines(lines: string[], rows: string[], first: string | undefined): string[] | null {
  const text = rows.map((row) => row.replaceAll('<U+00A0>', ' ').trimEnd())
  const choice = lines.findLastIndex((line) => ROW_START.test(line) && parseRow(line)?.number === first)
  for (let top = (choice < 0 ? lines.length : choice) - rows.length; top >= 0; top--) {
    if (text.every((row, k) => shownLetters(lines[top + k]).endsWith(row))) return lines.slice(top, top + rows.length)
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
      if (!oneText(rows, k)) continue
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

/** The words of [view] a mask may hide one of. */
export const shownWords = (view: QuestionView): string => JSON.stringify([view.question, view.command, view.rows.map((row) => row.label)])

/**
 * [view], read off [capture], with its question and every label masked; `dialog` stays as painted, since an approval's
 * id and the pair's floor rest on it (spec Decision 8). The reading keeps one screen line for a question, an option or a
 * permission's title, so a key the pane broke at its edge leaves a part there no shape matches: that run is dropped. The
 * core takes the first row an answer's words match, so options that read alike once masked, but not before, gain their
 * row's number (`(2) Use [secret]`), or the second would select the first. The number goes first: the dial keeps a
 * label to 80 bytes and answers by its start. A question the mask changed gains [place], its place among its dialog's
 * questions (Claude Code's tab, or `questionCounter`): the core keys an answer to a question by its words, and the
 * reading sees one question at a time, so two masked alike would read as one. 0, a call's only question, gains none. One
 * named by its asking carries [place] besides, masked or not (#6153). [cols]: how wide the pane is, where its terminal
 * said it.
 */
export function maskPaneView(view: PaneView, capture: string, place: number | null, spaced: ReadonlySet<string> = new Set(), cols?: number): PaneView {
  if (view?.kind !== 'question') return view
  const shown = { ...maskQuestion(view, capture, place, spaced, cols), ...(view.place === undefined ? {} : { place }) }
  if (!view.permission && !offersApproval(view.rows)) return shown
  return { ...shown, mark: requestMark(JSON.stringify([view.question, view.command, view.rows.map((row) => row.label), view.mark])) }
}

function maskQuestion(view: QuestionView, capture: string, place: number | null, spaced: ReadonlySet<string>, cols = Infinity): QuestionView {
  const lines = screenLines(capture)
  const width = paneWidth(lines, cols)
  // The line a text ends on, as the reading took it: an option's row, a question's line, a title's argument.
  const lineOf = (text: string) => lines.findLast((line) => line.trim() !== '' && (line.endsWith(text) || text.endsWith(line.trim())))
  const endsBroken = (text: string) => text !== '' && brokenAtEnd(lineOf(text), width)
  // A question is its line's whole text, the last of the lines it wraps onto: the line above it may end in the run the pane
  // broke, so it is read as one text with the lines over it.
  const at = view.question === '' ? -1 : lines.findLastIndex((line) => line.trim() === view.question)
  let top = at
  while (top > 0 && at - top < COUNTER_REACH && lines[top - 1].trim()) top--
  const asked = lines.slice(top, at + 1)
  const startsBroken = brokenAtEnd(asked.at(-2), width)
    || asked.slice(0, -1).some((_line, k) => asked.slice(k + 1, -1).every(oneRun) && oneText(asked, k))
  // A label starts after its number on its own line, so only its end can be broken. One the reading joined over lines
  // the pane wrapped ends, as one screen line did, at the first of its own lines the pane may have broken a key at: past
  // it is the rest of a run, which no shape matches apart. A row its reader joined for certain ([spaced]) is its
  // words as they are: no run of it is cut (#6166, #6253).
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
    : maskBroken(at < 0 ? view.question : maskSecrets(asked.join('\n')).text.split('\n').at(-1)!.trim(), startsBroken, cut || endsBroken(view.question))
  if (view.command !== undefined) {
    // A command card's words are its command's, a key the pane broke at a row's end (or over two rows) dropped for `…`,
    // and then not whole, as the reader can't be sure of that row. Claude Code wraps a long row at a space it carries to
    // the next row, so a row that goes on with one was not broken at its end. A row that is one run, broken before it, may
    // go on in the next too.
    const rows = view.command.split('\n')
    const own = commandLines(lines, rows, view.rows[0]?.number)
    const drawn = own ?? rows.map((row) => row === '' ? undefined : lineOf(row))
    // A command over rows was drawn no narrower than its longest: a pane made wider since, or a longer line over it, says
    // nothing of where they ended. Lines shorter than any pane is wide are the command's own. Where its lines can't be
    // told, any row may fill the pane.
    const edge = own && Math.min(width, Math.max(NARROWEST, ...own.map((line) => line.length)))
    const fills = (k: number) => edge === null || own![k].length >= edge - EDGE
    const broken: boolean[] = []
    for (const [k, row] of rows.entries()) {
      if (k + 1 === rows.length || row === '') broken.push(false)
      // A row with no line on the pane (agy's, whose capture is left out) is a line of its own: only the next is read with it.
      else if (drawn[k] === undefined) broken.push(oneText([row, rows[k + 1]], 0))
      else broken.push(((brokenAtEnd(drawn[k], width) || (broken[k - 1] && oneRun(row))) && !/^\s/.test(rows[k + 1])) || oneText(rows, k, fills))
    }
    // A card's rows are read as one text (#6253). `\f`, which no row holds, stands for a break the pane made in a run: the
    // mask reads it as a blank. Once masked, the first row gets a break too, so that each is told by the one it begins with:
    // the command itself may begin with one.
    const command = `\n${maskSecrets(rows.map((row, k) => `${k === 0 ? '' : broken[k - 1] ? '\f' : '\n'}${row}`).join('')).text}`
      .split(/(?=[\f\n])/).map((row, k, all) => maskBroken(row.replace(/^[\f\n]/, ''), row.startsWith('\f'), all[k + 1]?.startsWith('\f') === true)).join('\n')
    // What a mask hides is not seen, and may be more than a key (`rm -rf basic ~/Documents/x` shows `rm -rf basic
    // [secret]`): a card whose command or rows lost anything to it, a row at a time or as one text as the dial masks it,
    // is not whole (#6063). A row answered on the computer gives nothing from afar, whatever it lost (#6166).
    const hid = command !== view.command || maskSecrets(view.command).count > 0
      || view.rows.some((row, i) => !row.onComputer && (masked[i] !== row.label || maskSecrets(row.label).count > 0))
    return recardCommand({ ...view, command: view.command, rows: view.rows.map((row, i) => ({ ...row, label: masked[i] })) }, command, !broken.includes(true) && !hid)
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
