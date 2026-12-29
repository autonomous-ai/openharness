import { stripVTControlCharacters } from 'node:util'
import { SgrCarry } from '../lib/sgrCarry.js'

/**
 * A dialog taller than its pane loses its top in Claude Code's fullscreen renderer, which keeps no history (#4872). 8 rows
 * cuts every dialog the captures read through this hold; Desktop's floor is 12 rows.
 */
export const SHORT_PANE_ROWS = 8

/**
 * [capture] as a pane [rows] tall shows it: a TUI draws down from the top of a taller pane, so the blank rows under what it
 * drew are dropped, and a shorter pane shows the last [rows] of those. `capture-pane -e` writes each row's SGR as a change
 * from the row before (lib/sgrCarry.ts): the first row kept starts with the state the dropped rows left, as tmux writes the
 * first row of a pane that short.
 */
export function shortPane(capture: string, rows = SHORT_PANE_ROWS): string {
  const lines = capture.split('\n')
  while (lines.length && !stripVTControlCharacters(lines.at(-1)!).trim()) lines.pop()
  const at = Math.max(0, lines.length - rows)
  const sgr = new SgrCarry()
  for (const row of lines.slice(0, at)) sgr.feed(row)
  const shown = lines.slice(at)
  if (shown.length) shown[0] = sgr.restore + shown[0]
  return shown.join('\n')
}
