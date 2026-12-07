/**
 * A pane's question as every client is shown it. A key in a question, an option or a command an agent asks to run
 * would show on the phone's and the desktop's notification, the dial and `harness wait`, so it is masked as `[secret]`
 * where the pane is read, before the core shapes the question (spec Decision 6). The core answers by those words and
 * keys the row by its number, so an answer goes in by keystroke, never by typing the masked words.
 */
import type { PaneView, QuestionRow } from '../engines/facets/screen.js'
import { stripAnsi } from '../engines/kit/questionPane.js'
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
 * The place, from 1, of [view]'s question among its call's questions, from the `Question n/m` counter on the question's
 * own line or the lines right above it: null with no counter there, or a counter of fewer than two questions.
 */
export function questionCounter(capture: string, view: PaneView): number | null {
  if (view?.kind !== 'question' || !view.question) return null
  const lines = stripAnsi(capture).replace(/\u00a0/g, ' ').split('\n').map((line) => line.trim())
  const at = lines.findLastIndex((line) => line.endsWith(view.question))
  for (let i = at; i >= 0 && at - i <= COUNTER_REACH && lines[i]; i--) {
    const counter = COUNTER.exec(lines[i])
    if (counter) return Number(counter[2]) >= 2 ? Number(counter[1]) : null
  }
  return null
}

/**
 * [view] with its question and every label masked; `dialog` stays as painted, since an approval's id and the pair's
 * floor rest on it (spec Decision 8). The core takes the first row an answer's words match, so options that read alike
 * once masked, but not before, gain their row's number (`(2) Use [secret]`), or the second would select the first. The
 * number goes first: the dial keeps a label to 80 bytes and answers by its start. A question that masked a key gains
 * [place], its place among its dialog's questions (Claude Code's tab, or `questionCounter`): the core keys an answer to
 * a question by its words, and the reading sees one question at a time, so two masked alike would read as one.
 */
export function maskPaneView(view: PaneView, place: number | null = null): PaneView {
  if (view?.kind !== 'question') return view
  const masked = view.rows.map((row) => maskSecrets(row.label).text)
  const read = masked.map(norm)
  const raw = view.rows.map((row) => norm(row.label))
  const cut = view.permission && view.question.length === TITLE_CUT && view.question.endsWith('\u2026')
  const question = cut ? maskCut(view.question, { tail: true }) : maskSecrets(view.question)
  return {
    ...view,
    question: question.count > 0 && place !== null ? `(${place}) ${question.text}` : question.text,
    rows: view.rows.map((row, i) => ({
      ...row,
      label: read.some((other, j) => alike(other, read[i]) && !alike(raw[j], raw[i])) ? `(${rowPlace(row)}) ${masked[i]}` : masked[i],
    })),
    typeRow: view.typeRow && { ...view.typeRow, label: maskSecrets(view.typeRow.label).text },
  }
}
