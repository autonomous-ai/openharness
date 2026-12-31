/**
 * Muse Code's input box (as 1.5.5 draws it), read off a terminal's screen, so the dial's words are typed there only while
 * it stands empty and Muse waits. The rules are those of harness-pty's reader on Windows (pty/src/typing.rs `muse_box`),
 * and both are held to the same recorded screens (pty/tests/muse-screens): a rule changes in both. What it does not know
 * is `unread`, never empty.
 */

/** A window's screen: its width in cells, every row from the top, and the cursor, counted from 0. */
export interface Shown {
  columns: number
  rows: readonly string[]
  cursor: { row: number; column: number; shown: boolean }
}
/** What stands in the box, '' when it is empty; `working` while a turn is under way; `unread` when it is not the known box. */
export type MuseBox = { text: string } | { refused: 'working' | 'unread' }

const UNREAD: MuseBox = { refused: 'unread' }
const WORKING: MuseBox = { refused: 'working' }
/** The least window in which the row of a turn under way surely shows whole: narrower it wraps or is cut, shorter it may
 *  stand above the top. */
const LEAST_COLUMNS = 60
const LEAST_ROWS = 15
/** The cells that stand free at the status row's right where Muse is not in vim's normal mode, whose sign it writes there
 *  and drops where fewer than 6 are free: letters typed in normal mode are commands. */
const VIM_ROOM = 8
/** The hints Muse shows in its empty box, in grey with the cursor before them. */
const HINTS: ReadonlySet<string> = new Set(['Type @ to search and insert workspace file paths'])
/** The box's upper rule: dashes alone, or with the words it is known to carry (the voice key, `⌥ + v` on a Mac; the key
 *  that unfolds tool output). */
const UPPER_RULE = /^(?:─{20,}|── (?:Voice input \((?:Alt\+V|⌥ \+ v) to start\)(?: · ctrl\+o to expand)?|ctrl\+o to expand) ─{2,})$/
const LOWER_RULE = /^─{20,}$/
/** How the status row under the box ends: the approval mode Muse runs in. */
const STATUS = /^ {2}(?! )(?!.* {3}).* · (?:Auto-review|Launch overrides|Read only|Ask me|YOLO)$/
/** The first row of the list of sub-agents under the box, while none is picked or looked into: with a draft, `main` alone. */
const AGENTS = /^main(?: · ↓ to select)?$/
/** A sub-agent's row in it, behind the sign Muse draws there (on Windows ◊, · and ♦ for ◇, ◈ and ◆). Its words are the
 *  model's and may say anything. */
const AGENT = /^├ [◇◈◆◊·♦] /
const LAST_AGENT = /^└ [◇◈◆◊·♦] /
/** A row that offers a numbered choice behind a pointer, as Muse's questions do. */
const CHOICE = /^\s*[>❯›⟩]\s*\d{1,2}[.) ]/
/** A row that names the Enter or Esc key, as a question's hint does. */
const KEY = /(?<![\p{Alphabetic}\p{N}])(?:enter|esc)(?![\p{Alphabetic}\p{N}])/iu
/** The line being typed, and the person's prompts above it. */
const TYPED = /^[❯>](?: |$)/
/** A row of Muse's own. */
const ANSWER = /^[◆♦] /
/** A command's row once it ended. Its description is the model's and may say anything, "Running the tests…" too. */
const FINISHED = /^[◆♦] Ran command · .* · [✓√✗×] · [\d.]+s · ctrl\+o$/
/** What Muse shows while a turn is under way, a question is open, input is queued or it checks itself, over all rows above
 *  the box joined without their spaces, so a row wrapped onto the next is seen too. */
const NOT_READY = /escto|tointerrupt|Entertoselect|Requestuserinput|Doublechecking|messagetoskip|Queuedinput/
/** What a row of the last turn's shows while Muse works, without its spaces. */
const NOT_READY_ROW = /running|working\(|thinking|callingtools|compacting|reconnecting|queued|…/i

const spaceless = (text: string): string => text.replace(/\s/gu, '')

/** A rule of a box's: a row mostly of dashes across the screen. */
function isRule(row: string): boolean {
  const dashes = row.split('─').length - 1
  return row.startsWith('──') && row.endsWith('──') && dashes >= 20 && dashes * 2 >= [...row].length
}

/** What the rows above the box say against typing: that the turn is over the session's log tells, and the screen must not
 *  say otherwise. A prompt with nothing after it is a turn about to begin. */
function against(rows: readonly string[]): MuseBox | null {
  if (NOT_READY.test(spaceless(rows.join('')))) return WORKING
  const signed = (row: string): boolean => /^\S/u.test(row) && !isRule(row)
  const prompt = rows.findLastIndex((row) => TYPED.test(row))
  const turn = rows.slice(prompt + 1)
  if (prompt >= 0 && !turn.some(signed)) return WORKING
  if (turn.some((row) => CHOICE.test(row) || KEY.test(row))) return UNREAD
  return turn.filter(signed).every((row) => ANSWER.test(row) && (FINISHED.test(row) || !NOT_READY_ROW.test(spaceless(row))))
    ? null : WORKING
}

/** How many rows Muse's list of sub-agents takes from row [at] on: none where it is not that list whole. */
function agentsAt(rows: readonly string[], at: number): number {
  if (!AGENTS.test(rows[at] ?? '')) return 0
  let end = at + 1
  while (AGENT.test(rows[end] ?? '')) end++
  return LAST_AGENT.test(rows[end] ?? '') ? end + 1 - at : 0
}

/** The box the cursor stands in, between its two rules: its rows' words with no mark, and where on the screen it is. */
function boxAt({ columns, rows: drawn, cursor: { row, shown } }: Shown): { rows: string[]; upper: number; first: number; text: string } | null {
  if (!shown || row >= drawn.length || columns < LEAST_COLUMNS || drawn.length < LEAST_ROWS) return null
  const rows = drawn.map((each) => each.trimEnd())
  const upper = rows.slice(0, row + 1).findLastIndex((each) => each.startsWith('──'))
  const first = upper + 1
  if (upper < 0 || !UPPER_RULE.test(rows[upper]) || first > row || !TYPED.test(rows[first])) return null
  const wrapped = rows.slice(first + 1, row + 1)
  // A menu or a file list opens inside the box, under the line being typed: Enter would take its row.
  if (wrapped.some((each) => !each.startsWith('  ')) || !LOWER_RULE.test(rows[row + 1] ?? '')) return null
  return { rows, upper, first, text: rows[first].slice(2) + wrapped.map((each) => each.slice(2)).join('') }
}

/** The words in the box, whatever stands around it; null where the cursor is in none. */
export const boxHolds = (shown: Shown): string | null => boxAt(shown)?.text ?? null

/** What stands in the box. It is the live one only where the cursor is shown on its last row, between its two rules, with
 *  its status row alone under them, or that under the sub-agents it lists: a box an agent's words draw, a question, a menu, an editor or a shell is none. */
export function museBox(screen: Shown): MuseBox {
  const box = boxAt(screen)
  if (!box) return UNREAD
  const { rows, upper, first, text } = box
  const { columns, cursor: { row, column } } = screen
  const no = against(rows.slice(0, upper))
  if (no) return no
  const under = rows.slice(row + 2 + agentsAt(rows, row + 2)).filter((each) => each !== '')
  if (under.length !== 1 || !STATUS.test(under[0]) || KEY.test(under[0]) || columns - cellsUsed(under[0]) < VIM_ROOM) return UNREAD
  const atStart = row === first && column === 2
  // Grey words with the cursor before them are Muse's hint, or a draft: their letters alone cannot tell.
  if (atStart && text.trim() !== '') return HINTS.has(text.trim()) ? { text: '' } : UNREAD
  // Blanks typed there are a draft too.
  if (!atStart && text.trim() === '') return UNREAD
  return { text: text.trimEnd() }
}

/** Letters that stand whole in one cell and show back as typed: Latin (Vietnamese among them), Greek, Cyrillic, signs. */
const ONE_CELL = /^[ -~\u00a0-\u02ff\u0370-\u03ff\u0400-\u04ff\u1e00-\u1eff\u2010-\u2027\u2030-\u205e\u20a0-\u20c0\u2100-\u218b\u2190-\u22ff\u2500-\u25ff\uff61-\uffdc]$/
/** The wide letters of Chinese, Japanese and Korean. */
const TWO_CELLS = /^[\u1100-\u115f\u2e80-\u303e\u3041-\u3096\u30a0-\u30ff\u3105-\u312f\u3131-\u318e\u3190-\u4dbf\u4e00-\u9fff\ua960-\ua97c\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]$/

/** How many cells [letter] takes; undefined where a cell may not show it back as typed (an emoji, a combining mark, a
 *  script whose marks join letters). */
const cellsOf = (letter: string): 1 | 2 | undefined => ONE_CELL.test(letter) ? 1 : TWO_CELLS.test(letter) ? 2 : undefined
const cellsUsed = (row: string): number => [...row].reduce((sum, letter) => sum + (cellsOf(letter) ?? 2), 0)

/** Whether the box on [shown] can hold [words] whole and still be read: it wraps them at words, a row of its width less two
 *  cells each, and with its rules, the sub-agents under it, its status row and two rows spare it must stay in the window. */
export function roomFor({ columns, rows, cursor }: Shown, words: string): 'ok' | 'long' | 'unread' {
  const width = Math.max(1, columns - 2)
  let count = 1
  let used = 0
  for (const word of words.split(' ')) {
    const cells = [...word].map(cellsOf)
    if (!cells.every((each) => each !== undefined)) return 'unread'
    const total = cells.reduce<number>((sum, each) => sum + each, 0)
    if (total * 2 <= width) {
      if (used > 0 && used + 1 + total <= width) {
        used += 1 + total
        continue
      }
      if (used > 0) count++
      used = total
      continue
    }
    // Wider than half a row: counted on rows of its own, however it may be broken; a wide letter never splits over a row's
    // end.
    if (used > 0) {
      count++
      used = 0
    }
    for (const cell of cells) {
      if (used + cell > width) {
        count++
        used = 0
      }
      used += cell
    }
    used = width
  }
  return count + 5 + agentsAt(rows.map((each) => each.trimEnd()), cursor.row + 2) <= rows.length ? 'ok' : 'long'
}
