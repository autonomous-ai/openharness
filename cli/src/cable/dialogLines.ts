import type { PersonDialog } from '../engines/facets/screen.js'
import { DIALOG_LINES } from '../lib/dialogLines.js'
import { lineOf } from '../lib/knownLine.js'

/** [kind]'s fixed line, from the one table the core also sends (#5694), by `lineOf`, as the known-line check reads it. */
export function dialogLine(kind: PersonDialog): string {
  return lineOf(DIALOG_LINES, kind)
}

/** A code another process sent is a dialog only when the table names it: own keys alone, so `toString` is none. */
export function isPersonDialog(value: unknown): value is PersonDialog {
  return typeof value === 'string' && Object.hasOwn(DIALOG_LINES, value)
}
