/**
 * A pane's visible screen, read to find a startup dialog of an agent outside a pane that no hook has told of yet
 * (#5624). The text is the person's: it never leaves the function that read it, in a log line, an error, a record, a
 * row or a count.
 */
import { stripAnsi } from '../../engines/kit/pane.js'
import type { Pane } from './adapter.js'

/** How much of a screen one read keeps, and how long its command may take. */
export interface ScreenBounds { rows: number; bytes: number; timeoutMs: number }

/** The spec's bounds (#5624): a startup dialog is drawn at the bottom of the visible screen, so the rest is cut before
 *  matching, and a host that does not answer in 2 s holds no other read up. */
export const SCREEN_BOUNDS: ScreenBounds = { rows: 60, bytes: 65_536, timeoutMs: 2_000 }

/** The last [bounds.rows] rows that show (trailing blank rows dropped, as a host pads the screen below the cursor), at
 *  most [bounds.bytes] of UTF-8 in whole rows from the end; a single row longer than that keeps its last bytes on a
 *  character boundary. ANSI is kept: the engines' screen readers read the colours. */
export function cutScreen(text: string, bounds: ScreenBounds): string {
  const rows = text.split('\n')
  let end = rows.length
  while (end > 0 && stripAnsi(rows[end - 1]).trim() === '') end--
  const kept = rows.slice(Math.max(0, end - bounds.rows), end)
  const sizes = kept.map((row) => Buffer.byteLength(row, 'utf8'))
  // Each row but the last carries its newline.
  let total = sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, kept.length - 1)
  let first = 0
  while (total > bounds.bytes && first < kept.length - 1) total -= sizes[first++] + 1
  const cut = kept.slice(first)
  if (total <= bounds.bytes) return cut.join('\n')
  const row = Buffer.from(cut[0], 'utf8')
  let start = row.length - bounds.bytes
  // A UTF-8 continuation byte (10xxxxxx) is inside a character: start at the next character's first byte.
  while (start < row.length && (row[start] & 0xc0) === 0x80) start++
  return row.subarray(start).toString('utf8')
}

/** An engine process the look found on a terminal: its pid, its tty as `ps` names it (`ttys004`, `pts/2`), the process
 *  just below the terminal's maker in its parent chain, and the maker with those of its next three parents that run the
 *  maker's own program (dialogLook.ts MAKERS): a kitty's parent kitty, never another program's socket. */
export interface DialogFound { pid: number; tty: string; window: number; makers: readonly number[] }

/** Why a found process's pane is not read; each a fixed cause the look logs. */
export type DialogMiss = 'no pane' | 'not read' | 'no socket' | 'harness'

/** A host the look reads startup dialogs through. `panes` makes at most one host listing for all of [found], keyed by
 *  `found.pid`; `read` answers the pane's screen cut by `cutScreen`, or null when it was not read; `focus` brings the
 *  pane forward at a tap on its row. */
export interface DialogHost {
  panes(found: readonly DialogFound[]): Promise<ReadonlyMap<number, Pane | DialogMiss>>
  read(pane: Pane): Promise<string | null>
  focus(pane: Pane): Promise<boolean | 'refused'>
}
