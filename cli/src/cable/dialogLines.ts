import type { PersonDialog } from '../engines/facets/screen.js'
import { DIALOG_LINES } from '../lib/dialogLines.js'

/** [kind]'s fixed line, from the one table the core also sends (#5694). Read directly, not by `lineOf`: these lines
 *  fill no slot, and the known-line check does not walk the core's files, so the table could not be its argument. */
export function dialogLine(kind: PersonDialog): string {
  return DIALOG_LINES[kind]
}

/** A code another process sent is a dialog only when this table names it: own keys alone, so `toString` is none. */
export function isPersonDialog(value: unknown): value is PersonDialog {
  return typeof value === 'string' && Object.hasOwn(DIALOG_LINES, value)
}
