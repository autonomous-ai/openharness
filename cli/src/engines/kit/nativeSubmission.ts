/**
 * Claude Code's and Codex's reading of a prompt typed into their composer, in their engine worker. The core's
 * session input judged the composer from its last prompt marker down and the Device's route from Claude Code's
 * `❯` or Codex's `›` alone; both readings moved here (sessionInput.ts, deviceInput.ts), and where the engine's own
 * reader finds its box both read the box's rows instead (#6110, [nativeSubmission]).
 */
import { createHash } from 'node:crypto'
import type { BoxPictures, SubmissionReading } from '../facets/submission.js'
import type { AgentEngine } from '../types.js'
import { inspectPane } from './pane.js'
import { ANY_PICTURE, composerHolds, composerShown, splitPictures, visibleTerminal } from './submission.js'

/** The Device's reading: only `❯` and `›` start a composer, a pane with neither is unreadable rather than read
 *  whole, and the prompt is compared as typed. */
function nativeDraft(capture: string, content: string): SubmissionReading['nativeDraft'] {
  const lines = visibleTerminal(capture).split('\n')
  const index = lines.findLastIndex(line => /[›❯]/u.test(line) && !/[›❯]\s*\d+\.\s/u.test(line))
  if (index < 0) return 'unreadable'
  const normalize = (text: string) => text.replace(/\s+/g, ' ').trim()
  return normalize(lines.slice(index).join('\n')).includes(normalize(content)) ? 'pending' : 'clear'
}

/** Claude Code's label for a paste past 800 characters or two lines, and for the folded middle of a very long one (2.1.353);
 *  Codex's for one past 1000 characters. Read with every space out, as rows wrap anywhere. */
const CLAUDE_LABEL = /^\[Pastedtext#\d+(?:\+(\d+)lines?)?\]$/
const CLAUDE_CUT = /^(.*)\[\.\.\.Truncatedtext#\d+\+\d+lines\.\.\.\](.*)$/
const CODEX_LABEL = /^\[PastedContent\d+chars\]$/
/** Codex's label for [prompt], or for as many letters, every space out. */
const codexLabel = (prompt: string | number): string => `[PastedContent${typeof prompt === 'number' ? prompt : [...prompt].length}chars]`

/** Text compared without spaces: a row wraps inside a word too. */
const bare = (text: string): string => visibleTerminal(text).replace(/\s+/g, '')

/** What a connected IDE has open or selected, which Claude Code draws at the start of its box (kit/pane.ts `IDE_CONTEXT_CHIPS`):
 *  nothing the box holds, and another as the person selects something else. */
const IDE_CHIPS = /^(?:\[⧉[^\]]+\])+/
/** What [rows] of a box hold, every space out: such a chip is a part of it only where the [prompt] begins with one too. */
function heldIn(engine: AgentEngine, rows: string[], prompt: string): string {
  const drawn = bare(rows.join(''))
  return engine === 'claude' && !IDE_CHIPS.test(bare(prompt)) ? drawn.replace(IDE_CHIPS, '') : drawn
}

/** A picture's mark in a box, every space out: a row wraps inside one too. */
const MARK = /\[Image#(\d{1,15})\]/g
/** The end of a mark whose start is out of sight, over a box's first row. */
const MARK_CUT = /^(?:Image|mage|age|ge|e)?#?\d*\]/
/** More than this is no message of ours, and its marks are not told. */
const MOST_MARKS = 64

/** The marks a box shows first, [shown] with every space out, and what stands behind them. */
function marksFirst(shown: string, cut?: boolean): { drawn: string[]; behind: string } {
  const inSight = cut ? shown.replace(MARK_CUT, '') : shown
  const first = /^(?:\[Image#\d{1,15}\])*/.exec(inSight)![0]
  return { drawn: first.match(MARK) ?? [], behind: inSight.slice(first.length) }
}

/**
 * The marks a prompt begins with, and its words; one with more than any message of ours is words alone. Words that begin with
 * numbered marks of their own have them in Codex's label, which counts their letters: where [held], every space out, has that
 * label, they are the words'.
 */
function ofPictures(engine: AgentEngine, held: string, prompt: string): { marks: string[]; words: string } {
  const split = splitPictures(prompt), { marks } = split
  if (marks.length > MOST_MARKS) return { marks: [], words: prompt }
  if (engine !== 'codex' || !marks.length || !held.includes('[PastedContent')) return split
  const starts = Array.from(prompt.slice(0, -split.words.length || undefined).matchAll(/\[Image/g), ({ index }) => index), letters = [...prompt].length
  for (let ours = marks.length - 1; ours >= 0 && marks[ours] !== ANY_PICTURE; ours--) {
    // Only marks and blanks stand before it, a letter each.
    if (held.includes(codexLabel(letters - starts[ours]!))) return { marks: marks.slice(0, ours), words: prompt.slice(starts[ours]) }
  }
  return split
}

/** Whether a prompt's [mark] is the box's: one with no number is any, one with a number itself alone. */
const fits = (mark: string, drawn: string): boolean => mark === ANY_PICTURE || bare(mark) === drawn

/** A box's pictures, counted only where it shows all it holds. */
function boxPictures(engine: AgentEngine, box: SubmissionReading['box'], found: Box): BoxPictures | null {
  if (found.cut || found.under.some((row) => row.trim())) return null
  const cursor = found.cursor ?? null
  if (box === 'empty') return { marks: [], rest: '', cursor }
  const held = heldIn(engine, found.rows, '')
  const marks = Array.from(held.matchAll(MARK), ([, number]) => Number(number)), rest = held.replace(MARK, '')
  if (marks.length > MOST_MARKS) return null
  return { marks, rest: rest && createHash('sha256').update(rest).digest('hex').slice(0, 16), cursor }
}

/** What the box holds, against the prompt: its marks one by one, then its words as any message's. */
function readBox(engine: AgentEngine, capture: string, found: Box | null, prompt: string): SubmissionReading['box'] {
  if (!found) return 'unreadable'
  const { rows, cut } = found, shown = heldIn(engine, rows, prompt)
  if (!shown || (rows.slice(1).every((row) => !row.trim()) && !inspectPane(engine, capture).draft)) return 'empty'
  const { marks, words } = ofPictures(engine, shown, prompt), { drawn, behind } = marksFirst(shown, cut)
  // A text of the person's own may begin with a mark they wrote: it stands there as typed, or a numbered one is folded into one
  // label with it.
  if (!marks.length || (!cut && (shown === bare(prompt) || (!drawn.length && !marks.includes(ANY_PICTURE))))) return readWords(engine, shown, prompt)
  // The first ones may be out of sight, over the top of a box too short for them.
  const hidden = marks.length - drawn.length
  if (hidden < 0 || (hidden > 0 && !cut) || !drawn.every((mark, index) => fits(marks[hidden + index]!, mark))) return 'other'
  const read = behind || bare(words) ? readWords(engine, behind, words) : 'own'
  return cut && read === 'own' ? 'maybe' : read
}

/**
 * A box's words, every space out, against the prompt's. Codex's label counts the characters, which is its own;
 * Claude Code's counts lines only, and a person's paste of as many draws the same one.
 */
function readWords(engine: AgentEngine, shown: string, prompt: string): SubmissionReading['box'] {
  const typed = bare(prompt)
  if (!typed) return 'other'
  if (shown === typed) return 'own'
  if (engine === 'codex' && CODEX_LABEL.test(shown)) return shown === codexLabel(prompt) ? 'own' : 'other'
  const label = engine === 'claude' ? CLAUDE_LABEL.exec(shown) : null
  if (label) return Number(label[1] ?? 0) === prompt.split('\n').length - 1 ? 'maybe' : 'other'
  const cut = engine === 'claude' ? CLAUDE_CUT.exec(shown) : null
  if (cut) return typed.startsWith(cut[1]) && typed.endsWith(cut[2]) ? 'maybe' : 'other'
  return typed.includes(shown) ? 'maybe' : 'other'
}

/** Where in [held], every space out, the marks of [prompt] with its words, or Codex's label for them, right behind end. */
function picturesEnd(engine: AgentEngine, held: string, prompt: string): number[] {
  const { marks, words } = ofPictures(engine, held, prompt)
  if (!marks.length) return []
  const run = marks.map((mark) => mark === ANY_PICTURE ? '\\[Image#\\d+\\]' : `\\[Image#${/\d+/.exec(mark)![0]}\\]`).join('')
  const behind = [bare(words), ...(engine === 'codex' ? [codexLabel(words)] : [])]
  return Array.from(held.matchAll(new RegExp(`(?=(${run}))`, 'g')), (match) => match.index + match[1]!.length)
    .flatMap((at) => behind.filter((text) => held.startsWith(text, at)).map((text) => at + text.length))
}

/**
 * Whether [held], every space out, has [prompt] in it, whatever stands before it. `followed`: one that begins with pictures has
 * another behind it, not of its own words, which its Enter would send too (#6162).
 */
function holdsPrompt(engine: AgentEngine, held: string, prompt: string): 'held' | 'followed' | null {
  const typed = bare(prompt)
  const whole = typed ? [typed, ...(engine === 'codex' ? [codexLabel(prompt)] : [])].filter((text) => held.includes(text)) : []
  if (!splitPictures(prompt).marks.length) return whole.length ? 'held' : null
  const ends = [...whole.map((text) => held.lastIndexOf(text) + text.length), ...picturesEnd(engine, held, prompt)]
  if (!ends.length) return null
  return held.slice(Math.max(...ends)).search(MARK) < 0 ? 'held' : 'followed'
}

/**
 * A box as its engine's reader finds it: its rows, and the screen's rows under them where nothing drawn ends it. [cut], where
 * it shows only the end of what it holds; [cursor], the cell its cursor is drawn at, where its app draws one.
 */
interface Box { rows: string[]; under: string[]; cut?: boolean; cursor?: number | null }

/**
 * [engine]'s reading, the rows of its box found by its own composer reader. Where it finds them, the prompt is still a draft
 * only when the box holds it, as typed or, in Codex, as its label: in its rows, and in the rows under them where nothing drawn
 * ends the box ([Box]), as its reader may end it above the rest of the message, after the person's words too. Read from the
 * last prompt marker down, Codex's footer counted, and it shows the thread's title, which in a new thread is the prompt itself
 * (Codex 0.175+, the Dell's 0.177.4), so an empty box held a message Codex had taken, which got Enters and was told refused
 * (#6110). Rows that are the prompt's end alone may be the rest of it in a box capped above them (Claude Code 2.1.339): no
 * draft, so no Enter on them, nor `clear` on the Device's route, which read none there before. Nor is a prompt with another
 * picture behind its own ([holdsPrompt]). With none found, the pane is read as before.
 */
export function nativeSubmission(engine: AgentEngine, composerRows: (capture: string) => Box | null) {
  return (capture: string, prompt: string): SubmissionReading => {
    const found = composerRows(capture), box = readBox(engine, capture, found, prompt), composer = composerShown(capture)
    if (!found) return { draft: composerHolds(capture, prompt), composer, nativeDraft: nativeDraft(capture, prompt), box, pictures: null }
    const shown = heldIn(engine, found.rows, prompt), typed = bare(prompt), held = heldIn(engine, [...found.rows, ...found.under], prompt)
    const there = box === 'empty' ? null : holdsPrompt(engine, held, prompt), holds = there === 'held'
    // Of a message with pictures, the end of its words behind the marks in sight; marks alone are its end only where the box is cut.
    const last = ofPictures(engine, shown, prompt).marks.length ? marksFirst(shown, found.cut).behind : shown
    const end = box === 'maybe' && (last ? typed.endsWith(last) : !!found.cut)
    return { draft: holds, composer, nativeDraft: holds ? 'pending' : there || end ? 'unreadable' : 'clear', box, pictures: boxPictures(engine, box, found) }
  }
}
