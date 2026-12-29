import type { PaneInspection, ScreenReading } from '../facets/screen.js'
import { ALLOWS, footerTurn } from '../kit/footerTurn.js'
import { inspectPane, stripAnsi } from '../kit/pane.js'

/** The placeholder of Kilo's empty box, by its words and the colour it is drawn in. */
const PLACEHOLDER = /\u001b\[(38;[0-9;]+)mAsk anything\.\.\. "[^\u001b]*"/

/**
 * Kilo's pane (7.8.40, `__fixtures__/`): OpenCode's `┃` box, but for two things.
 * - Its placeholder is a warm grey the kit does not know for one. It is the grey of the `·` in the box's own status strip,
 *   which nothing a person types is drawn in.
 * - A turn at work shows only as `esc interrupt` right under the box, its words broken onto two rows when they do not fit.
 */
export function inspectKiloPane(capture: string): PaneInspection {
  const placeholder = PLACEHOLDER.exec(capture)
  const empty = placeholder && capture.includes(`\u001b[${placeholder[1]}m·`) ? capture.replace(placeholder[0], '') : capture
  const pane = inspectPane('opencode', empty)
  const rows = capture.split('\n')
  const bottom = rows.findLastIndex((row) => row.includes('╹'))
  const working = /\besc\b[^]*\binterrupt\b/.test(stripAnsi(rows.slice(bottom + 1, bottom + 4).join('\n')))
  return { ...pane, idle: pane.idle && !working }
}

/** Kilo's own turn as a Stop reads it: OpenCode's, but that `asks` is its permission, or what it asks once that is rejected
 *  (`Reject permission`, with a box for words), which Esc doesn't end (KILO_STOP). */
export function kiloTurn(capture: string): ScreenReading['turn'] {
  return footerTurn(capture, false, (rows) => ALLOWS.test(rows.at(-2)!)
    || (/ enter confirm {2,}esc cancel(?: {4}|$)/.test(rows.at(-2)!) && /^ *┃ {2}△ Reject permission(?: {4}|$)/.test(rows.find((row) => /^ *┃ {1,3}\S/.test(row)) ?? '')))
}
