import { stripVTControlCharacters } from 'node:util'
import { cells } from '../engines/kit/questionPane.js'

/**
 * Real captures as a pane no capture was taken in shows them. `capture-pane -e` writes each row's SGR as a change from what
 * came before it (lib/sgrCarry.ts), so dropping the rows under a row keeps every kept row's colours.
 */

/**
 * [capture] with its last [rows] drawn rows (the blank ones under them left out) cut off: the box's lower rows are not in
 * the capture. Not copy mode, which a capture never reflects: `capture-pane` reads the pane's own screen.
 */
export function scrolledBack(capture: string, rows: number): string {
  const lines = capture.split('\n')
  while (lines.length && !stripVTControlCharacters(lines.at(-1)!).trim()) lines.pop()
  return lines.slice(0, -rows).join('\n')
}

/** [capture] in a pane made [cols] wide and not drawn anew yet (tmux 3.8, the alternate screen), its colours dropped. */
export function narrowed(capture: string, cols: number): string {
  return stripVTControlCharacters(capture).split('\n').map((line) => {
    let row = ''
    for (const letter of line) {
      if (cells(row + letter) > cols) break
      row += letter
    }
    return row.trimEnd()
  }).join('\n')
}
