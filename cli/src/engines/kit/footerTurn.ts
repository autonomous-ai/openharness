import type { ScreenReading } from '../facets/screen.js'
import { screenLines } from './composer.js'

/**
 * OpenCode's and Kilo's own turn as a Stop reads it (ScreenReading.turn, #6216), by the footer right under their `┃` box
 * alone, which ends the screen once there is a conversation: `esc interrupt` while a turn runs, words in the box or not, and
 * `esc again to interrupt` for a few seconds after one Esc. A status before it can break it onto more rows. Over is said by a
 * whole footer with its words at rest and none of these. Any other is not known, and so is a dialog in the box's place, or
 * anything drawn under the footer: the conversation can show a box as well.
 */
export function footerTurn(capture: string): ScreenReading['turn'] {
  const { lines } = screenLines(capture)
  const bottom = lines.findLastIndex((line) => /^ *╹▀/.test(line)), edge = lines[bottom] ?? ''
  const column = edge.indexOf('╹'), end = edge.lastIndexOf('▀') + 1
  const top = lines.findLastIndex((line, index) => index < bottom && line.indexOf('┃') !== column) + 1
  const under = lines.slice(bottom + 1), footer = `${under.join('\n')}\n`
  // Its words, the mode and model under them.
  if (bottom < 0 || bottom - top < 2 || !under.length || under.includes('')) return undefined
  if (/\sesc(?=\s)[^]*\sinterrupt\s/.test(footer)) return { drawn: true, ...(/\sesc(?=\s)[^]*\sagain\s/.test(footer) && { again: true as const }) }
  if (under.length > 3 || under.some((line) => line.length > end) || !/\scommands\s/.test(footer) || /[⬝■]|\sesc?\s|\sinterrupt\s/.test(footer)) return undefined
  const words = lines.slice(top, bottom).map((line) => line.slice(column + 1, end).trim()).filter(Boolean)
  return { drawn: false, ...(words.length < 2 && { empty: true as const }) }
}
