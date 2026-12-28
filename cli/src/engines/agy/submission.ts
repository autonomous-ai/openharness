import { cellAdvance } from '../../lib/cellAdvance.js'
import { submitContent } from '../../lib/submitTiming.js'
import type { EngineSubmission, SubmissionReading } from '../facets/submission.js'
import { screenLines } from '../kit/composer.js'
import { DRAWN_LABEL } from '../kit/submission.js'
import { AGY_SUBMISSION } from './contract.js'
import { agyBox, typedRows, type AgyBox, type AgyQueued, type AgyTall } from './pane.js'

/**
 * agy's reading of a message Harness typed, and the key that comes after its Enter (1.6.3, `__fixtures__/`). In a turn agy
 * queues what is entered; Alt+M, named by the last queued row, sends the queue to be read at the turn's next step.
 *
 * That key sends every queued message, the person's too, so it is named only for one row that is ours. No key is always safe:
 * the message waits in agy's queue, is read when the turn ends, and nobody else's words are sent.
 */
const SEND_NOW = 'alt+m'
/** The fewest columns of a cut row that say whose it is: a 42-column pane leaves 9 of the message, one less where a wide
 *  character did not fit. Fewer is a word many messages start with. */
const FEWEST_SHOWN = 8
/** agy's label for a long paste in its box: `[Pasted text #1 +31 lines]`, every line counted, the first too, or
 *  `[Pasted text #1 1188 chars]` for one long line. Its queue never shows a label, but the message's start. */
const FOLDED = /^\[Pasted text #\d+ (?:\+(\d+) lines|(\d+) chars)\]$/

/** Compared with every space out, as rows are cut and wrapped inside a word. */
const bare = (text: string): string => text.replace(/\s+/g, '')
const columns = (text: string): number => [...text].reduce((sum, char) => sum + cellAdvance(char.codePointAt(0)!), 0)

/** Whether [row], the only one queued on a pane [width] wide, is [message]. agy shows a message of one line whole, and of
 *  several the first line and `...`; one too long for its row is cut there, with `...` too, right at the pane's edge. So a
 *  row that ends before the edge shows a whole line, and only one that reaches it may be a part of ours. */
function isOurs({ text, key }: AgyQueued, message: string, width: number): boolean {
  const lines = message.split('\n')
  const shown = text.replace(/\.\.\.$/, '')
  // Cut to nothing, or a message of dots alone, which reads the same.
  if (!bare(shown)) return false
  if (lines.length === 1 && bare(text) === bare(message)) return true
  if (shown === text) return false
  if (lines.length > 1 && bare(shown) === bare(lines[0])) return true
  // One column short of the edge where a wide character did not fit.
  const cut = columns(`▸ ${text} (${key} to send immediately)`) >= width - 1
  return cut && columns(shown) >= FEWEST_SHOWN && bare(lines[0]).startsWith(bare(shown))
}

const LETTERS = new Intl.Segmenter('und', { granularity: 'grapheme' })
/** What was never typed into a real agy, so how wide it is and whether a row breaks there is not known: other scripts, other
 *  spaces, letters that are not drawn, half a flag, a sign that is an emoji only where the terminal says so. */
const UNTRIED = /[^\p{sc=Common}\p{sc=Inherited}\p{sc=Latin}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]|(?![ \u00a0\u3000])\s|(?!\u200d)[\p{C}\p{Me}\p{RI}\ufe0e]/u

/** The columns agy gives one visible [letter], its marks and joined parts included, or null where that is not known. */
function letterColumns(letter: string): number | null {
  if (/^[ -~]$/.test(letter)) return 1
  if (/\ufe0f|^\p{RI}{2}$/u.test(letter)) return 2
  const wide = Math.max(...[...letter].map((char) => cellAdvance(char.codePointAt(0)!)))
  return UNTRIED.test(letter) || (wide === 1 && /\p{Extended_Pictographic}/u.test(letter)) ? null : wide
}

/** The rows agy wraps [line] into, [room] columns each, or null where that is not known. A word goes on a row with the one space
 *  behind it, which alone breaks; one longer than a row starts its own, and is cut where that is full. */
function wrapped(line: string, room: number): string[] | null {
  // No letter takes more than two columns, so all of it fits.
  if (line.length * 2 <= room) return [line]
  const rows = ['']
  let word = '', wide = 0, used = 0
  const put = (fits: boolean) => {
    if (!fits) { rows.push(''); used = 0 }
    rows[rows.length - 1] += word
    used += wide
    word = ''
    wide = 0
  }
  for (const { segment: letter } of LETTERS.segment(line)) {
    const columns = letterColumns(letter)
    if (columns === null) return null
    const breaks = letter === ' ' || letter === '\u3000'
    if (!breaks && wide + columns > room) put(!used)
    word += letter
    wide += columns
    if (breaks) put(used + wide <= room)
    else if (wide === room) put(!used)
  }
  put(used + wide <= room)
  return rows
}

/** What a box too short for its text holds of [message]: its own only when the rows shown are the last ones of ours, and those
 *  over them as many as ours has. */
function tallHolds({ above, rows, columns }: AgyTall, message: string): SubmissionReading['box'] {
  const shown = rows.join('\n')
  if (!bare(shown) || !bare(message).endsWith(bare(shown))) return 'other'
  // Its text is set in by two columns, and one stays free at its right. A tab is four spaces to agy, a hard space read as any.
  const ours = message.replaceAll('\t', '    ').split('\n').map((line) => wrapped(line, columns - 3))
  if (ours.includes(null)) return 'maybe'
  const last = ours.flat().slice(above).map((row) => row!.replaceAll('\u00a0', ' ').trimEnd())
  return last.join('\n') === shown ? 'own' : 'other'
}

/** What agy's box holds of [message]. */
function boxHolds({ text, tall }: AgyBox, message: string): SubmissionReading['box'] {
  if (!text) return 'empty'
  if (tall) return tallHolds(tall, message)
  if (bare(text) === bare(message)) return 'own'
  const folded = FOLDED.exec(text)
  if (!folded) return 'other'
  const [, lines, chars] = folded
  // Whole characters are counted, and the space typed after a message whose end opens the list, which a folded paste keeps.
  const spaces = AGY_SUBMISSION.opensList!.test(message) ? 1 : 0
  return (lines ? Number(lines) === message.split('\n').length : Number(chars) === [...message].length + spaces) ? 'maybe' : 'other'
}

/** Whether [rows], those of agy's box, are [message] to the letter, each line of it wrapped as agy wraps one in a pane of
 *  [columns]; not known, on one row each. */
function exactly(rows: string[] | null, message: string, columns = Infinity): boolean {
  const ours = message.split('\n').map((line) => wrapped(line, columns - 3))
  return !!rows && !ours.includes(null) && ours.flat().map((row) => row!.trimEnd()).join('\n') === rows.join('\n')
}

const NATIVE_DRAFT = { own: 'pending', maybe: 'unreadable', empty: 'clear', other: 'clear', unreadable: 'unreadable' } as const

export function agySubmission({ platform = process.platform }: { platform?: NodeJS.Platform } = {}): EngineSubmission {
  return {
    policy: AGY_SUBMISSION,
    read(capture, prompt, columns) {
      const shown = agyBox(capture)
      const message = submitContent(prompt), box = shown ? boxHolds(shown, message) : 'unreadable'
      const rows = typedRows(capture), holds = box === 'own' || box === 'maybe'
      // Its own box, none of it out of sight, and no typed row: all of it is a hint. A picture's mark is a label too: agy names none.
      const unsure = !holds ? {} : !rows && !shown!.tall ? { unsure: 'hint' as const }
        : DRAWN_LABEL.test(message) || /\[image/i.test(message) ? { unsure: 'label' as const } : {}
      return { draft: box === 'own', composer: shown !== null, nativeDraft: NATIVE_DRAFT[box], box,
        ...(box === 'own' && exactly(rows, message, columns) ? { exact: true as const } : {}), ...unsure }
    },
    /** agy records the message as it was typed. */
    echo: (recorded) => ({ start: 0, end: recorded.length }),
    nextKey(capture, text) {
      // Alt+M is ESC and `m`. Windows' ConPTY may hand them to agy apart, and ESC alone cuts the turn. It stays so until a
      // real run there shows the key arriving whole.
      if (platform === 'win32') return null
      const shown = agyBox(capture)
      // Words in the box are ours before agy took their Enter, or the person's: the key was measured with an empty box alone.
      if (!shown || shown.text || shown.queue?.length !== 1) return null
      const [row] = shown.queue
      // Every rule of the box is as wide as the pane, its tray's too.
      const width = screenLines(capture).lines.findLast((line) => /^─{8,}$/.test(line))!.length
      return row.key === SEND_NOW && isOurs(row, submitContent(text), width) ? 'alt-m' : null
    },
  }
}

export const submission: EngineSubmission = agySubmission()
