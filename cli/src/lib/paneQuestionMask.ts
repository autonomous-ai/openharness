/**
 * A pane's question as every client is shown it. A key in a question, an option or a command an agent asks to run
 * would show on the phone's and the desktop's notification, the dial and `harness wait`, so it is masked as `[secret]`
 * where the pane is read, before the core shapes the question (spec Decision 6). The core answers by those words and
 * keys the row by its number, so an answer goes in by keystroke, never by typing the masked words.
 */
import type { PaneView } from '../engines/facets/screen.js'
import { maskSecrets } from './secretMask.js'

/**
 * How the core reads a label when it matches an answer to a row (lib/questionController.ts `norm`, `matchRow`). Kept
 * here: importing questionController.ts would load the engines' contracts into every engine worker.
 */
function norm(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').replace(/[.…]+$/, '').trim()
}

/**
 * [view] with its question and every label masked; `dialog` stays as painted, since an approval's id and the pair's
 * floor rest on it (spec Decision 8). The core takes the first row an answer's words match, so options that read alike
 * once masked, but not before, gain their place (`Use [secret] (2)`), or the second would select the first. A question
 * that masked a key gains [tab], its place among its dialog's questions: the core keys an answer to a question by its
 * words, and the reading sees one question at a time, so two masked alike would read as one.
 */
export function maskPaneView(view: PaneView, tab: number | null = null): PaneView {
  if (view?.kind !== 'question') return view
  const masked = view.rows.map((row) => maskSecrets(row.label).text)
  const read = masked.map(norm)
  const raw = view.rows.map((row) => norm(row.label))
  const question = maskSecrets(view.question)
  return {
    ...view,
    question: question.count > 0 && tab !== null ? `${question.text} (${tab})` : question.text,
    rows: view.rows.map((row, i) => ({
      ...row,
      label: read.some((other, j) => other === read[i] && raw[j] !== raw[i]) ? `${masked[i]} (${i + 1})` : masked[i],
    })),
    typeRow: view.typeRow && { ...view.typeRow, label: maskSecrets(view.typeRow.label).text },
  }
}
