/** Muse's box as the dial reads it before it types there, on the recorded screens harness-pty's reader is asked too
 *  (pty/tests/muse-screens): both must answer the same. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { type MuseBox, museBox, roomFor, type Shown } from './museBox.js'

const SCREENS = join(import.meta.dirname, '../../../../pty/tests/muse-screens')
interface Changed { why: string; rows?: Record<string, string>; columns?: number; cursor?: Shown['cursor']; box?: MuseBox }
interface Recorded extends Shown { box: MuseBox; changed?: Changed[] }

const screen = (name: string): Recorded => JSON.parse(readFileSync(join(SCREENS, `${name}.json`), 'utf8')) as Recorded

it('answers every recorded screen, and each changed version of one, as harness-pty does', () => {
  let asked = 0
  for (const file of readdirSync(SCREENS)) {
    const recorded = screen(file.replace(/\.json$/, ''))
    expect(museBox(recorded), file).toEqual(recorded.box)
    asked++
    for (const { why, rows = {}, columns = recorded.columns, cursor = recorded.cursor, box } of recorded.changed ?? []) {
      // One for harness-pty's reading of a Muse never prompted alone.
      if (!box) continue
      const changed = { columns, cursor, rows: recorded.rows.map((row, at) => rows[at] ?? row) }
      expect(museBox(changed), `${file}: ${why}`).toEqual(box)
      asked++
    }
  }
  expect(asked).toBeGreaterThanOrEqual(125)
})

// Muse on a Mac names the voice key by the Mac's own sign (1.5.5, recorded).
it("reads the box under a Mac's voice key", () => {
  const { columns, rows, cursor } = screen('idle-empty')
  const upper = rows.slice(0, cursor.row).findLastIndex((row) => row.startsWith('──'))
  const under = (words: string) => museBox({ columns, cursor, rows: rows.map((row, at) => at === upper ? `── ${words} `.padEnd(columns, '─') : row) })
  expect(under('Voice input (⌥ + v to start)')).toEqual({ text: '' })
  expect(under('Voice input (⌥ + v to start) · ctrl+o to expand')).toEqual({ text: '' })
  expect(under('Voice input (⌥ + v to stop)')).toEqual({ refused: 'unread' })
})

it('has room for words that stand whole in the box, and none for more or for letters it may not show as typed', () => {
  const { columns, rows, cursor } = screen('idle-empty')
  const shown = { columns: 60, rows: rows.slice(0, 15), cursor }
  expect(columns).toBe(100)
  expect(roomFor(shown, 'go on with the notes')).toBe('ok')
  // 58 cells a row, 10 rows of words: the box's rules, its status and two more rows stay in view.
  expect(roomFor(shown, Array.from({ length: 10 }, () => 'a'.repeat(58)).join(' '))).toBe('ok')
  expect(roomFor(shown, Array.from({ length: 11 }, () => 'a'.repeat(58)).join(' '))).toBe('long')
  expect(roomFor(shown, Array.from({ length: 11 }, () => '字'.repeat(29)).join(' '))).toBe('long')
  // One word over many rows, a wide letter never split over a row's end.
  expect([580, 581].map((letters) => roomFor(shown, 'a'.repeat(letters)))).toEqual(['ok', 'long'])
  expect([280, 281].map((letters) => roomFor({ ...shown, columns: 59 }, '字'.repeat(letters)))).toEqual(['ok', 'long'])
  expect(roomFor(shown, 'ghi chú tiếng Việt, 日本語')).toBe('ok')
  // The rows of the sub-agents take from it.
  const list = screen('subagents-two-running')
  const rowsOf = (count: number) => Array.from({ length: count }, () => 'a'.repeat(118)).join(' ')
  expect([36, 37].map((count) => roomFor(list, rowsOf(count)))).toEqual(['ok', 'long'])
  for (const word of ['👍', 'e\u0301', 'ไทย', 'שלום']) expect(roomFor(shown, `go ${word}`), word).toBe('unread')
})
