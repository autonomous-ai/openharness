/**
 * Whether a dialog is the agent's own question, by how its engine draws one, never by what its choices say (#6251).
 *
 * An engine ends the list of its own question with a row for words of one's own, and under that row it draws the
 * question's keys and nothing else of a dialog. Whatever an agent writes in a permission stands over that permission's
 * own rows, which are drawn last: so what stands under the row is the engine's, and it is read whole, to the pane's end.
 * Anything there not known here, and the dialog is no question of the agent's (lib/questionPane.ts holds it).
 *
 * As drawn in the captures of engines/<engine>/__fixtures__ and lib/__fixtures__ (`question-…`).
 */
import type { AgentEngine } from '../engines/types.js'
import type { QuestionView } from '../engines/facets/screen.js'
import { stripAnsi } from '../engines/kit/pane.js'
import { parseRow } from '../engines/kit/questionPane.js'

interface Drawn {
  /** The row for words of one's own, its number in the first group where it has one. */
  own: RegExp
  /** Whether the rows under it, each without its frame, are all this engine draws there. */
  under(rows: string[]): boolean
  /** What else its question has: [at] is the row's line. */
  also?(lines: string[], at: number): boolean
}

/** Rows read as one text, since a narrow pane wraps the keys. */
const asOne = (text: RegExp) => (rows: string[]) => text.test(rows.join(' ').replace(/\s+/g, ' '))
const RULE = /^─{6,}$/

const DRAWN: Partial<Record<AgentEngine, Drawn>> = {
  opencode: {
    own: /^\s*┃\s*(\d+)\.\s(?:\[.\]\s)?\s*Type your own answer$/,
    under: asOne(/^(?:⇆ tab )?↑↓ select enter (?:submit|confirm|toggle) esc dismiss$/),
  },
  copilot: {
    own: /^\s*│[\s❯]*(\d+)\. Other \(type your answer\)\s*│$/,
    under: asOne(/^↑\/↓ to select · enter to confirm · esc to cancel ╰─+╯$/),
  },
  // Its one question has no keys under it, and one with boxes to tick a row that goes on; its tabs stand first in its frame.
  commandcode: {
    own: /^[\s❯]*(\d+)\. (?:\[.\] )?Type something\.\.\.$/,
    under: asOne(/^(?:(?:❯ )?(?:Submit|Next))? ?(?:Enter to select \| Arrow keys to navigate \| [\w |-]*\| Esc to cancel)?$/),
    also(lines, at) {
      const first = lines.findLastIndex((line, i) => i < at && parseRow(line)?.number === '1')
      const frame = lines.findLastIndex((line, i) => i < first && RULE.test(line.trim()))
      return frame >= 0 && /^\s*[●◯✔] .+ \| /.test(lines.slice(frame + 1, first).find((line) => line.trim()) ?? '')
    },
  },
  grok: {
    own: /^\s*[┃|]\s*z \([^)]*\) Type your answer here$/,
    under: asOne(/^(?:↑\/↓|up\/down) navigate [^()]*Enter:submit Tab:next answer(?: [│|] [\w+]+:\w+)*$/),
  },
  // Its box is titled by who asks, and may hold its other questions under this row. Under the box are its keys, the line
  // that says what it waits for, its message box, whose prompt is `?` for a question alone, and its status line.
  hermes: {
    own: /^\s*│[\s❯]*(\d+)\. (?:\[.\] )?Other \(type your answer\)\s*│$/,
    under(rows) {
      const below = rows.slice(rows.findIndex((row) => /^╰─+╯$/.test(row)) + 1)
      return below.some((row) => /^↑\/↓ to select, Enter to (?:lock|confirm)\b/.test(row)) && below.some((row) => /^\?(?: ❯.*)?$/.test(row))
        && below.every((row) => RULE.test(row) || /^(?:↑\/↓ to select, |\?(?: ❯.*)?$|(?:── \S+ )?❓ |[☤⚕] )/.test(row))
    },
    also(lines, at) {
      const top = lines.findLastIndex((line, i) => i < at && !/^\s*│.*│$/.test(line))
      return /^\s*╭─ .+ needs your input ─+╮$/.test(lines[top] ?? '')
    },
  },
  devin: {
    own: /^\s*(?:[❭❯›>·□■☑✔]\s+)?(?:\d+\s+)?Other \(type your own\)$/,
    under: asOne(/^─+ ↑↓ navigate · (?:[^·❭─]+ · )*esc cancel(?: \? Not ready to answer, help me out!)?$/),
  },
  // Under its keys is its message box, in whose place its permission stands, and its status line.
  muse: {
    own: /^\s*[›>]?\s*(\d+)\. None of the above\b/,
    under(rows) {
      const box = rows.findIndex((row) => /^─{2,}/.test(row))
      const [top, typed, bottom, status, ...more] = rows.slice(box)
      return box > 0 && /^Enter to select · ↑\/↓ to move(?: ·|$)/.test(rows.slice(0, box).join(' ')) && /^── Voice input \([^)]*\) ─+$|^─{6,}$/.test(top)
        && /^⟩/.test(typed ?? '') && RULE.test(bottom ?? '') && / · /.test(status ?? '') && more.length === 0
    },
  },
}

/** Rows a question may have under its own-words row: its keys, a box's edge, a message box. More is another dialog's. */
const UNDER_ROWS = 14
/** Past this many cells of nothing, a line's words are of the column OpenCode draws beside its dialog. */
const BESIDE = / {30,}\S.*$/

/** OpenCode's question's keys on one row: a narrow pane folds a key's second word under its first (`enter` over `confirm`). */
export function unfoldKeys(text: string): string {
  return text.replace(/^([ \t]*(?:┃[ \t]*)?(?:⇆|↑↓) [^\n]*\besc\b[^\n]*)\n[ \t]*┃?(?:[ \t]*\b(?:tab|select|submit|confirm|toggle|dismiss)\b)+[ \t]*$/gm,
    (both, keys: string) => [...both.slice(keys.length + 1).matchAll(/[a-z]+/g)].reverse().reduce((row, { 0: word, index }) => {
      const first = /^\S*/.exec(row.slice(index))![0]
      return `${row.slice(0, index)}${first} ${word}${row.slice(index + first.length)}`
    }, keys) + '\n')
}

export function isOwnQuestion(engine: AgentEngine, capture: string, view: QuestionView): boolean {
  const drawn = DRAWN[engine]
  // A permission by its reader, or a dialog it left to the computer, is no question here.
  if (!drawn || view.permission || view.rows.some((row) => row.onComputer)) return false
  const plain = stripAnsi(capture).replace(/\u00a0/g, ' ')
  const lines = (engine === 'opencode' ? unfoldKeys(plain) : plain).split('\n')
    .map((line) => (engine === 'opencode' ? line.trimEnd().replace(BESIDE, '') : line.trimEnd()))
  const at = lines.findLastIndex((line) => drawn.own.test(line))
  if (at < 0) return false
  // The list read is the one this row ends: 1, 2, 3 and then its own number.
  const number = drawn.own.exec(lines[at])![1]
  if (!view.rows.every((row, i) => row.number === String(i + 1)) || (number && Number(number) !== view.rows.length + 1)) return false
  // Only Grok has a frame of `|`: between Command Code's keys it is theirs.
  const frame = engine === 'grok' ? /^\s*[┃|](?= |$)/ : /^\s*[│┃](?= |$)/
  const under = lines.slice(at + 1).map((line) => line.replace(frame, '').replace(/(?<= )[│┃]$/, '').trim()).filter(Boolean)
  return under.length <= UNDER_ROWS && drawn.under(under) && (drawn.also?.(lines, at) ?? true)
}
