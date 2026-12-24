import { stripVTControlCharacters } from 'node:util'

/**
 * Real captures as a pane no capture was taken in shows them. `capture-pane -e` writes each row's SGR as a change from what
 * came before it (lib/sgrCarry.ts), so cutting a row or dropping the rows under it keeps every kept row's colours.
 */

/** [capture] in a pane [columns] wide, narrower than the app drew it: each row runs on into the next every [columns]. */
export function narrowPane(capture: string, columns: number): string {
  return capture.split('\n').flatMap((line) => {
    const rows: string[] = []
    let row = '', width = 0
    for (const [part] of line.matchAll(/\x1b\[[0-?]*[ -/]*[@-~]|./gsu)) {
      const shown = !part.startsWith('\x1b')
      if (shown && width === columns) {
        rows.push(row)
        row = ''
        width = 0
      }
      row += part
      if (shown) width++
    }
    return [...rows, row]
  }).join('\n')
}

/** [capture] scrolled back [rows] rows: its last [rows] drawn rows (the blank ones under them left out) are off screen. */
export function scrolledBack(capture: string, rows: number): string {
  const lines = capture.split('\n')
  while (lines.length && !stripVTControlCharacters(lines.at(-1)!).trim()) lines.pop()
  return lines.slice(0, -rows).join('\n')
}
