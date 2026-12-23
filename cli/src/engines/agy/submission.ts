import { cellAdvance } from '../../lib/cellAdvance.js'
import { submitContent } from '../../lib/submitTiming.js'
import type { EngineSubmission, SubmissionReading } from '../facets/submission.js'
import { screenLines } from '../kit/composer.js'
import { AGY_SUBMISSION } from './contract.js'
import { agyBox, type AgyBox, type AgyQueued, type AgyTall } from './pane.js'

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

/** The columns of [text] with [each] for a letter outside ASCII: how agy measures one was not seen, but it is none to two. */
const spread = (text: string, each: number): number => [...text].reduce((sum, char) => sum + (char > '~' ? each : 1), 0)
/** The shortest start of a word that a wrap might part from the rest, behind a sign or a letter outside ASCII. agy was seen to
 *  break at spaces alone, but never with room left for such a start. */
const PART = /^.*?(?:\w\W|[-/]|[^\x00-\x7f])(?=.)/u

/** Behind a line's last word stand the cursor and the space typed after a message whose end opens the list: whether they take a
 *  row more at the edge was not seen. */
const EDGE = 2

/** The rows agy wraps [line] into, [room] columns each, or null where its screens don't say for sure. It breaks at a space, and
 *  a row takes every word that fits. */
function wrapped(line: string, room: number): string[] | null {
  // Drawn as something else: a tab, a space of another kind.
  if (/[^\S ]|\p{Cc}/u.test(line)) return null
  if (spread(line, 2) + EDGE <= room) return [line.trimEnd()]
  const words = line.split(' ')
  // Laid as narrow and as wide as it can be, a line that breaks alike breaks so at any width between.
  const lay = (each: number, over: number): string[] | null => {
    const rows: string[] = []
    let left = -1
    for (const [index, word] of words.entries()) {
      const wide = spread(word, each) + (index === words.length - 1 ? over : 0)
      if (!word || wide > room) return null
      if (wide < left) {
        rows[rows.length - 1] += ` ${word}`
        left -= wide + 1
        continue
      }
      const part = PART.exec(word)
      if (part && spread(part[0], each) < left) return null
      rows.push(word)
      left = room - wide
    }
    return rows
  }
  const narrow = lay(0, -1), widest = lay(2, EDGE)
  return narrow && widest && narrow.join('\n') === widest.join('\n') ? narrow : null
}

/** What a box too short for its text holds of [message]: its own only when the rows shown are the last ones of ours, and those
 *  over them as many as ours has. */
function tallHolds({ above, rows, columns }: AgyTall, message: string): SubmissionReading['box'] {
  const shown = rows.join('\n')
  if (!bare(shown) || !bare(message).endsWith(bare(shown))) return 'other'
  // Its text is set in by two columns, and as many stay free at its right.
  const ours = message.split('\n').map((line) => wrapped(line, columns - 4))
  if (ours.includes(null)) return 'maybe'
  const whole = ours.flat()
  return whole.length === above + rows.length && whole.slice(above).join('\n') === shown ? 'own' : 'other'
}

/** What agy's box holds of [message]. */
function boxHolds({ text, tall }: AgyBox, message: string): SubmissionReading['box'] {
  if (!text) return 'empty'
  if (tall) return tallHolds(tall, message)
  const shown = bare(text), ours = bare(message)
  if (shown === ours) return 'own'
  const folded = FOLDED.exec(text)
  if (folded) {
    const [, lines, chars] = folded
    // Whole characters are counted, and the space typed after a message whose end opens the list, which a folded paste keeps.
    const spaces = AGY_SUBMISSION.opensList!.test(message) ? 1 : 0
    return (lines ? Number(lines) === message.split('\n').length : Number(chars) === [...message].length + spaces) ? 'maybe' : 'other'
  }
  // A box that scrolled shows some of its rows. One row alone could be anybody's few words.
  return text.includes('\n') && ours.includes(shown) ? 'maybe' : 'other'
}

const NATIVE_DRAFT = { own: 'pending', maybe: 'unreadable', empty: 'clear', other: 'clear', unreadable: 'unreadable' } as const

export function agySubmission({ platform = process.platform }: { platform?: NodeJS.Platform } = {}): EngineSubmission {
  return {
    policy: AGY_SUBMISSION,
    read(capture, prompt) {
      const shown = agyBox(capture)
      const box = shown ? boxHolds(shown, submitContent(prompt)) : 'unreadable'
      return { draft: box === 'own', composer: shown !== null, nativeDraft: NATIVE_DRAFT[box], box }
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
