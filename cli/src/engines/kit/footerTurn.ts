import type { ScreenReading } from '../facets/screen.js'
import { screenLines } from './composer.js'

/** The rows a permission of theirs offers. */
export const ALLOWS = /^ *┃ +Allow once {2,}Allow always {2,}Reject(?: |$)/

/**
 * OpenCode's and Kilo's own turn as a Stop reads it (ScreenReading.turn, #6216), by the footer right under their `┃` box
 * alone, which ends the screen once there is a conversation: `esc interrupt` while a turn runs, words in the box or not, and
 * `esc again to interrupt` for a few seconds after one Esc. A status before it can break it onto more rows, and a narrow pane
 * wraps it in columns, words run into each other: there the bar of eight cells before `esc` stays whole. Over is said by a
 * whole footer with its words at rest and none of these. Any other is not known, and so is anything drawn under the footer: the
 * conversation can show a box as well. A question of its own in the box's place, the last thing on the screen, is its turn's
 * too, and with [permission] its permission: Esc closes it with the turn. [asks]: of one of the engine's own that Esc doesn't end,
 * by the dialog's rows (Kilo's permission). Past 120 columns another column stands beside them,
 * four blanks on.
 */
export function footerTurn(capture: string, permission: boolean, asks?: (rows: string[]) => boolean): ScreenReading['turn'] {
  const { lines } = screenLines(capture)
  if (/^ *┃(?: {4,}\S.*)?$/.test(lines.at(-1) ?? '')) {
    if (asks?.(lines.slice(lines.findLastIndex((line) => !/^ *┃/.test(line)) + 1))) return { drawn: true, asks: true }
    if (/^ *┃ .* esc dismiss(?: {4}|$)/.test(lines.at(-2)!) || (permission && ALLOWS.test(lines.at(-2)!))) return { drawn: true }
  }
  const bottom = lines.findLastIndex((line) => /^ *╹▀/.test(line)), edge = lines[bottom] ?? ''
  const column = edge.indexOf('╹'), end = edge.lastIndexOf('▀') + 1
  const top = lines.findLastIndex((line, index) => index < bottom && line.indexOf('┃') !== column) + 1
  const under = lines.slice(bottom + 1).map((line) => line.slice(end, end + 4) === '    ' ? line.slice(0, end).trimEnd() : line), footer = `${under.join('\n')}\n`
  // Its words, the mode and model under them.
  if (bottom < 0 || bottom - top < 2 || !under.length || under.includes('')) return undefined
  if (/^ *[⬝■]{8} +esc/.test(footer) || /\sesc(?=\s)[^]*\sinterrupt\s/.test(footer)) return { drawn: true, ...(/\sesc[^]*\sagain\s/.test(footer) && { again: true as const }) }
  if (under.length > 3 || under.some((line) => line.length > end) || !/\scommands\s/.test(footer) || /[⬝■]|\sesc?\s|\sinterrupt\s/.test(footer)) return undefined
  const words = lines.slice(top, bottom).map((line) => line.slice(column + 1, end).trim()).filter(Boolean)
  return { drawn: false, ...(words.length < 2 && { empty: true as const }) }
}
