/**
 * Claude Code's and Codex's reading of a prompt typed into their composer, in their engine worker. The core's
 * session input judged the composer from its last prompt marker down and the Device's route from Claude Code's
 * `❯` or Codex's `›` alone; both readings moved here (sessionInput.ts, deviceInput.ts), and where the engine's own
 * reader finds its box both read the box's rows instead (#6110, [nativeSubmission]).
 */
import { createHash } from 'node:crypto'
import type { BoxPictures, SubmissionReading } from '../facets/submission.js'
import type { AgentEngine } from '../types.js'
import { cellAdvance } from '../../lib/cellAdvance.js'
import { screenLines } from './composer.js'
import { claudeCappedRule, hasPlaceholderSgr, inspectPane, pastIdeLabels } from './pane.js'
import { ANY_PICTURE, DRAWN_LABEL, composerHolds, composerShown, picturesBehind, splitPictures, visibleTerminal } from './submission.js'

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

/** Of the pane's columns, those Codex's words never take: two before them and one behind (0.175-0.180, `__fixtures__/`). */
const CODEX_FREE = 3

/** Text compared without spaces: a row wraps inside a word too. */
const bare = (text: string): string => visibleTerminal(text).replace(/\s+/g, '')

/** What [rows] of a box hold, every space out: an IDE's label is a part of it only where the [prompt] begins with one too. */
function heldIn(engine: AgentEngine, rows: string[], prompt: string): string {
  const drawn = bare(rows.join('')), typed = bare(prompt)
  return engine === 'claude' && pastIdeLabels(typed) === typed ? pastIdeLabels(drawn) : drawn
}
/** The end of an IDE label whose first row is out of sight in a capped box. */
const LABEL_END = /^[^[\]]*\](?=.)/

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
  if (box === 'empty') return { marks: [], rest: '' }
  const held = heldIn(engine, found.rows, '')
  const marks: number[] = []
  for (const [, number] of held.matchAll(MARK)) {
    if (marks.length === MOST_MARKS) return null
    marks.push(Number(number))
  }
  const rest = held.replace(MARK, '')
  return { marks, rest: rest && createHash('sha256').update(rest).digest('hex').slice(0, 16) }
}

/** What [shown], every space out, holds before a command's marks, and the command's words ([picturesBehind]); null for any other. */
function beforeMarks(prompt: string, shown: string): { held: string; words: string } | null {
  const command = picturesBehind(prompt), end = command && new RegExp(`(?:\\[Image#\\d{1,15}\\]){${command.count}}$`).exec(shown)
  return end ? { held: shown.slice(0, end.index), words: command.words } : null
}

/** What the box holds, against the prompt: its marks one by one, then its words as any message's. */
function readBox(engine: AgentEngine, capture: string, found: Box | null, prompt: string): SubmissionReading['box'] {
  if (!found) return 'unreadable'
  const { rows, cut } = found, shown = heldIn(engine, rows, prompt)
  if (!shown || (rows.slice(1).every((row) => !row.trim()) && !inspectPane(engine, capture).draft)) return 'empty'
  const cutLabel = engine === 'claude' && rows[0]!.includes(']') && claudeCappedRule(capture.split('\n')) >= 0
  const rest = cutLabel ? shown.replace(LABEL_END, '') : shown
  // A command's words come first, its marks behind them (#6162).
  const command = beforeMarks(prompt, rest)
  if (command) return readWords(engine, command.held, command.words)
  const { marks, words } = ofPictures(engine, shown, prompt), { drawn, behind } = marksFirst(rest, cut)
  // A text of the person's own may begin with a mark they wrote: it stands there as typed, or a numbered one is folded into one
  // label with it.
  if (!marks.length || (!cut && (shown === bare(prompt) || (!drawn.length && !marks.includes(ANY_PICTURE))))) {
    const read = readWords(engine, shown, prompt)
    return read === 'other' && rest !== shown && bare(prompt).includes(rest) ? 'maybe' : read
  }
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

/** The columns [text] takes: a mark, a joiner or a variation selector none, a wide character two. */
const cells = (text: string): number => {
  let n = 0
  for (const ch of text) n += /[\p{M}\u200d\ufe0f]/u.test(ch) ? 0 : cellAdvance(ch.codePointAt(0)!)
  return n
}
/**
 * The characters of [text] an engine may count two columns wide where [cells] counts one: the symbols' blocks, arrows to
 * dingbats (U+2190-U+27BF, 2.1.339 drew `→` as two), but for the box drawing and block rows its own rules are drawn with.
 * A letter, an accented one too, is one column everywhere.
 */
const unsure = (text: string): number => [...text].filter((ch) => {
  const point = ch.codePointAt(0)!
  return point >= 0x2190 && point <= 0x27bf && !(point >= 0x2500 && point <= 0x259f) && cellAdvance(point) === 1
}).length

/**
 * The box's rows as typed, to the letter: each row's indent under the marker's off, and nothing after a row's last letter, which
 * a screen does not show. Every break between two rows is a newline of the prompt's, or, in a box that wraps at [wrapsAt]
 * columns, a wrap its own words make there: at a space, its next word too wide for what is left of the row, the space not
 * drawn (or, the row full, drawn at the next row's start); inside a word, a row full. Widths an engine may count otherwise are
 * given the benefit of the doubt: a break they might explain is taken as one.
 */
function exactly(drawn: string[], prompt: string, wrapsAt?: number): boolean {
  if (!prompt) return false
  const rows = drawn.map((row, i) => visibleTerminal(i ? row.replace(/^ {2}/, '') : row).trimEnd())
  let at = 0
  for (const [i, row] of rows.entries()) {
    if (!prompt.startsWith(row, at)) return false
    at += row.length
    if (i === rows.length - 1) break
    if (prompt[at] === '\n') { at++; continue }
    if (wrapsAt === undefined || cells(row) > wrapsAt) return false
    const next = rows[i + 1], lead = next.length - next.trimStart().length, widest = cells(row) + unsure(row)
    let spaces = 0
    while (prompt[at + spaces] === ' ') spaces++
    if (!spaces) {
      if (widest < wrapsAt) return false
      continue
    }
    if (spaces < lead || (lead && widest < wrapsAt)) return false
    at += spaces - lead
    const word = /^\S*/.exec(prompt.slice(at + lead))![0]
    if (widest + spaces + cells(word) <= wrapsAt) return false
  }
  return at === prompt.length
}

/** Whether any of a box's [count] rows, from its marker's down, is drawn as a hint, which reads like words typed there: a suggestion
 *  over two rows is no draft either, nor is an ending offered behind words that are. Null with no marker in sight. */
function hinted(capture: string, count: number): boolean | null {
  const { lines, raw } = screenLines(capture), first = lines.findLastIndex((line) => /^[❯›»>](?:\s|$)/.test(line))
  return first < 0 ? null : raw.slice(first, first + count).some(hasPlaceholderSgr)
}

/** Whether a box in sight whole, [shown] with every space out, that may be the prompt is no more than a draft: letters the prompt
 *  happens to hold, with no label or mark that stands for others; or Claude Code's label for as many lines, which it opens at the
 *  same paste, so the prompt pasted again is there once (`paste again to expand`, 2.1.358). */
const onlyDraft = (engine: AgentEngine, shown: string): boolean =>
  engine === 'claude' && CLAUDE_LABEL.test(shown) || !DRAWN_LABEL.test(shown) && shown.search(MARK) < 0

/** Where in [held], every space out, the marks of [prompt] with its words, or Codex's label for them, end: behind its marks, or a
 *  command's marks behind its words (#6162). */
function picturesEnd(engine: AgentEngine, held: string, prompt: string): number[] {
  const command = picturesBehind(prompt)
  const { marks, words } = command ? { marks: Array<string>(command.count).fill(ANY_PICTURE), words: command.words } : ofPictures(engine, held, prompt)
  if (!marks.length) return []
  const run = marks.map((mark) => mark === ANY_PICTURE ? '\\[Image#\\d+\\]' : `\\[Image#${/\d+/.exec(mark)![0]}\\]`).join('')
  const behind = [bare(words), ...(engine === 'codex' ? [codexLabel(words)] : [])]
  return Array.from(held.matchAll(new RegExp(`(?=(${run}))`, 'g')), (match) => [match.index, match.index + match[1]!.length] as const)
    .flatMap(([start, at]) => command ? behind.some((text) => held.slice(0, start).endsWith(text)) ? [at] : []
      : behind.filter((text) => held.startsWith(text, at)).map((text) => at + text.length))
}

/**
 * Whether [held], every space out, has [prompt] in it, whatever stands before it. `followed`: one with pictures, before its words
 * or behind a command's, has another behind it, not of its own words, which its Enter would send too (#6162).
 */
function holdsPrompt(engine: AgentEngine, held: string, prompt: string): 'held' | 'followed' | null {
  const typed = bare(prompt)
  const whole = typed ? [typed, ...(engine === 'codex' ? [codexLabel(prompt)] : [])].filter((text) => held.includes(text)) : []
  if (!splitPictures(prompt).marks.length && !picturesBehind(prompt)) return whole.length ? 'held' : null
  const ends = [...whole.map((text) => held.lastIndexOf(text) + text.length), ...picturesEnd(engine, held, prompt)]
  if (!ends.length) return null
  return held.slice(Math.max(...ends)).search(MARK) < 0 ? 'held' : 'followed'
}

/**
 * A box as its engine's reader finds it: its rows, the screen's rows under them where nothing drawn ends it, and the columns its
 * rows wrap at where its reader knows them. [whole]: false where rows of its words may be hidden, so none is exact. [cut], where
 * it shows only part of what it holds.
 */
interface Box { rows: string[]; under: string[]; wrapsAt?: number; whole?: boolean; cut?: boolean }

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
  return (capture: string, prompt: string, columns?: number): SubmissionReading => {
    const found = composerRows(capture), box = readBox(engine, capture, found, prompt), composer = composerShown(capture)
    if (!found) return { draft: composerHolds(capture, prompt), composer, nativeDraft: nativeDraft(capture, prompt), box, pictures: null }
    const shown = heldIn(engine, found.rows, prompt), typed = bare(prompt), held = heldIn(engine, [...found.rows, ...found.under], prompt)
    const pictures = boxPictures(engine, box, found)
    const hint = hinted(capture, found.rows.length)
    // A box cut above its marker has the last message's in its place, which says nothing of a hint.
    const unsure = box !== 'own' && box !== 'maybe' ? {} : hint && !found.cut ? { unsure: 'hint' as const }
      : box === 'maybe' && hint === false && pictures && found.whole !== false && onlyDraft(engine, shown) ? { unsure: 'draft' as const } : DRAWN_LABEL.test(prompt) ? { unsure: 'label' as const } : {}
    // Nor is one exact of which rows may be hidden, or drawn under it, or as a hint.
    const exact = pictures && found.whole !== false && exactly(found.rows, prompt, found.wrapsAt ?? (columns && columns > CODEX_FREE ? columns - CODEX_FREE : undefined))
      && hint === false ? { exact: true as const } : {}
    if (box === 'own' && pictures) return { draft: true, composer, nativeDraft: 'pending', box, pictures, ...exact, ...unsure }
    const there = box === 'empty' ? null : holdsPrompt(engine, held, prompt), holds = there === 'held'
    // Of a message with pictures, the end of its words behind the marks in sight, or before a command's; marks alone are its end
    // only where the box is cut.
    const command = box === 'maybe' ? beforeMarks(prompt, shown) : null
    const last = command ? command.held : box === 'maybe' && ofPictures(engine, shown, prompt).marks.length ? marksFirst(shown, found.cut).behind : shown
    const end = box === 'maybe' && (last ? (command ? bare(command.words) : typed).endsWith(last) : !!found.cut)
    return { draft: holds, composer, nativeDraft: holds ? 'pending' : there || end ? 'unreadable' : 'clear', box, pictures, ...unsure }
  }
}
