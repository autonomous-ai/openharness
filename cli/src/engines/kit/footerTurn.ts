import type { ScreenReading } from '../facets/screen.js'
import { screenLines } from './composer.js'

/**
 * OpenCode's and Kilo's own turn as a Stop reads it (ScreenReading.turn, #6216), by the footer right under their `┃` box
 * alone: `esc interrupt` while a turn runs, words in the box or not, and `esc again to interrupt` for a few seconds after one
 * Esc. A status before it can break it onto two rows. Its other words are there at rest too: a footer without them, or with
 * another key, is one not known, and so is a dialog in the box's place. At work the footer ends the screen, so a box's end
 * written in the conversation over a dialog is not taken for it.
 */
export function footerTurn(capture: string): ScreenReading['turn'] {
  const { lines } = screenLines(capture)
  const bottom = lines.findLastIndex((line) => /^ *╹▀/.test(line))
  if (bottom < 0) return undefined
  const under = lines.slice(bottom + 1), blank = under.indexOf('')
  const footer = `${under.slice(0, blank < 0 ? 3 : Math.min(blank, 3)).join('\n')}\n`
  if (!/\sinterrupt\s/.test(footer)) return /\scommands\s/.test(footer) ? { drawn: false } : undefined
  if (under.length > 3 || !/\sesc(?=\s)[^]*\sinterrupt\s/.test(footer)) return undefined
  return { drawn: true, ...(/\sesc(?=\s)[^]*\sagain\s/.test(footer) && { again: true as const }) }
}
