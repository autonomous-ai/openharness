import type { PaneInspection } from '../facets/screen.js'
import { footerTurn } from '../kit/footerTurn.js'
import { inspectPane } from '../kit/pane.js'

/** The placeholder of Kilo's empty box, by its words and the colour it is drawn in. */
const PLACEHOLDER = /\u001b\[(38;[0-9;]+)mAsk anything\.\.\. "[^\u001b]*"/

/**
 * Kilo's pane (7.8.40, `__fixtures__/`): OpenCode's `┃` box, but for two things.
 * - Its placeholder is a warm grey the kit does not know for one. It is the grey of the `·` in the box's own status strip,
 *   which nothing a person types is drawn in.
 * - A turn at work shows only as `esc interrupt` right under the box (kit/footerTurn.ts).
 */
export function inspectKiloPane(capture: string): PaneInspection {
  const placeholder = PLACEHOLDER.exec(capture)
  const empty = placeholder && capture.includes(`\u001b[${placeholder[1]}m·`) ? capture.replace(placeholder[0], '') : capture
  const pane = inspectPane('opencode', empty)
  return { ...pane, idle: pane.idle && !footerTurn(capture)?.drawn }
}
