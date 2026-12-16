import type { PaneView, QueuedReading } from '../facets/screen.js'
import type { QueuedKey } from '../facets/questionControl.js'
import { locateQuestionPane, parseRow, stripAnsi } from '../kit/questionPane.js'
import { QUESTION_FOOTER_RE } from '../../lib/dialogEnd.js'
import { maskSecrets } from '../../lib/secretMask.js'
import { SUBMITTED_HEADER } from './activity.js'
import { QUEUED_OF, QUEUED_OPTIONS, QUEUED_SENT, QUEUED_SUBMITTED, queuedText } from '../worker/screenProtocol.js'

/**
 * A question Codex queues under its working line while the turn goes on (`request_user_input_async`, #5520), as its
 * pane draws it on 0.174.0 and 0.175.0, on macOS and Windows (__fixtures__/async-question-*). Only the block between the last working line
 * and the composer is read, and every line of it must be one the captures show: anything else reads as no block, so
 * a Codex that draws it another way gets no row and nothing typed.
 */

/** Codex's working line, as activity.ts reads it: its spinner and colours animate, so only the words count. The
 *  `Messages to be submitted…` header also ends `(press esc to interrupt …)`, and is never the working line. Codex
 *  adds its status after the `)`: `· Running hook(s)` while the hook runs (the Windows captures, where it runs slower),
 *  `· 1 background terminal running · /ps to view · /stop to close` while a command runs, cut with `…` at the pane's
 *  edge (the background-terminal captures), anywhere: `)…` one column wider than the line. */
const WORKING = /^\s*[•◦⠁-⣿]\s+.{1,60}?\s+\([^\n]*\besc to interrupt\b[^\n]*\)(?: ?[·…][^\n]*)?\s*$/i
/** The composer under the block: `›` at the left edge, never the opened view's own row `  › 1. …`. */
const COMPOSER = /^[›»](?:\s|$)/
const RULE = /^\s*─+\s*$/
const QUEUED_HEADER = /^• Queued follow-up inputs$/
/** The submitted header (activity.ts SUBMITTED_HEADER) whole, as every capture words it once its wraps are joined. */
const SUBMITTED_WORDS = '• Messages to be submitted after next tool call (press esc to interrupt and send immediately)'
/** The rest of that header where a narrow pane wraps it, two columns in (80 columns wraps `immediately)`). */
const HEADER_WRAP = /^ {2}(?!↳ )\S/
const QUESTIONS = /^ {2}\? \d+ questions?$/
const ANSWER_HINT = /^ {4}(\S.*?) to answer$/
const EDIT_HINT = /^ {4}\S.*? edit last queued message$/
/** An entry under either header: `↳ > <title>` a question answered, `↳ <text>` a message. */
const ENTRY = /^ {2}↳ (.*)$/
/** A further line of an entry: the wrap of its text, or the answer under it. */
const UNDER_ENTRY = /^ {4}\S/
const OF = /^ {2}(\d+) of (\d+)$/
/** A row up to its label's first column, where a line it wraps onto starts: `  › 1. `. */
const ROW_LABEL = /^\s*›?\s*\d+\.\s+/
/** An answer Codex sent to the model at once: `↪ Re: <title>` in the transcript over the working line, a blank line
 *  under it, then the answer (0.174.0 on Windows). */
const SENT = /^↪ Re: (\S.*)$/
/** A line of the opened view's title, two columns in. */
const TITLE = /^ {2}\S/
const VIEW_FOOTER = /^ {2}enter submit\b/
/** The footer's segments that only the opened view draws: what keeps it from reading as a stopping question. */
const VIEW_SEGMENTS = /\b(?:skip|main prompt|next question|prev question)\b/
/** Codex draws a key as `⇧←` on macOS and `shift+←` or `shift + ←` elsewhere; a remapped key reads as none. */
const SHIFT_LEFT = /^(?:⇧|shift ?\+ ?)←$/
const SHIFT_RIGHT = /^(?:⇧|shift ?\+ ?)→$/

/** The labels Codex draws its options with: a description after two spaces is not the label. */
export function withCodexLabels(view: PaneView): PaneView {
  if (!view || view.kind !== 'question') return view
  return {
    ...view,
    rows: view.rows.map((r) => ({ ...r, label: r.label.split(/\s{2,}/)[0].trim() || r.label })),
  }
}

/** Whether the pane shows the opened view: never then a stopping question. */
export function isQueuedView(capture: string): boolean {
  return viewFooter(paneLines(capture)) >= 0
}

export function readQueued(capture: string): QueuedReading | undefined {
  const lines = paneLines(capture)
  const working = workingLine(lines)
  if (working < 0) return undefined
  const composer = lines.findLastIndex((line) => COMPOSER.test(line))
  let end = composer > working ? composer : lines.length
  while (end > working + 1 && (!lines[end - 1].trim() || RULE.test(lines[end - 1]))) end--
  const reading: QueuedReading = { line: null, message: false, view: null, submitted: [], sent: sentTitles(lines, working) }
  let section: 'queued' | 'submitted' | null = null
  for (let i = working + 1; i < end; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    // Each header once, the submitted one first, as every capture draws them.
    if (QUEUED_HEADER.test(line)) {
      if (section === 'queued') return undefined
      section = 'queued'
    } else if (SUBMITTED_HEADER.test(line)) {
      if (section) return undefined
      const header = [line]
      while (!header.at(-1)!.endsWith(')') && i + 1 < end && HEADER_WRAP.test(lines[i + 1])) header.push(lines[++i].trim())
      if (header.join(' ') !== SUBMITTED_WORDS) return undefined
      section = 'submitted'
    } else if (section === 'submitted' && ENTRY.test(line)) {
      // The title's wrap follows it at once; its answer comes after a blank line, and a message is no title.
      const text = [ENTRY.exec(line)![1]]
      while (i + 1 < end && UNDER_ENTRY.test(lines[i + 1])) text.push(lines[++i])
      if (text[0].startsWith('> ')) reading.submitted.push(shaped(text.join(' ').slice(2)))
      while (i + 1 < end && (!lines[i + 1].trim() || UNDER_ENTRY.test(lines[i + 1]))) i++
    } else if (section === 'queued' && !reading.line && QUESTIONS.test(line) && ANSWER_HINT.test(lines[i + 1] ?? '')) {
      reading.line = { key: key(ANSWER_HINT.exec(lines[++i])![1], SHIFT_LEFT, 'S-Left') }
    } else if (section === 'queued' && ENTRY.test(line)) {
      while (i + 1 < end && UNDER_ENTRY.test(lines[i + 1])) if (EDIT_HINT.test(lines[++i])) reading.message = true
    } else if (section === 'queued' && viewFooter(lines) === end - 1) {
      reading.view = openedView(capture, lines, i, end - 1) ?? null
      if (!reading.view) return undefined
      i = end
    } else return undefined
  }
  const texts = [...reading.view ? [reading.view.title, ...reading.view.options] : [], ...reading.submitted, ...reading.sent]
  // What the core takes of a reading: one past it would refuse the whole screen, so the reader reads no block instead.
  if (!texts.every(queuedText) || reading.submitted.length > QUEUED_SUBMITTED || (reading.line && reading.view)) return undefined
  return reading.line || reading.message || reading.view || reading.submitted.length || reading.sent.length ? reading : undefined
}

/** The titles Codex sent at once this turn, oldest first: up from the working line to the prompt that started the turn
 *  or the last steer, and only the newest the core takes, as older ones only scroll away. One with a line right under
 *  it, as no capture shows (a wrapped title), is not read. */
function sentTitles(lines: string[], working: number): string[] {
  const titles: string[] = []
  for (let i = working - 1; i >= 0 && titles.length < QUEUED_SENT && !COMPOSER.test(lines[i]); i--) {
    const sent = SENT.exec(lines[i])
    if (sent && !lines[i + 1].trim()) titles.unshift(shaped(sent[1]))
  }
  return titles
}

/** The view from its first line at `top` to its footer, laid out as every capture draws it: `k of N` right over the
 *  title, the title (wrapped lines joined), a blank line, the rows numbered from 1, each with the lines it wraps onto,
 *  then the footer. The rows are the shared parser's off the same footer, so an option the pane wraps joins by its rule
 *  (#5529), and it must read as many as the pane draws. */
function openedView(capture: string, lines: string[], top: number, footer: number): QueuedReading['view'] | undefined {
  const of = OF.exec(lines[top])
  let i = of ? top + 1 : top
  const title: string[] = []
  for (; i < footer && TITLE.test(lines[i]) && !parseRow(lines[i]); i++) title.push(lines[i])
  if (!title.length || lines[i].trim()) return undefined
  while (i < footer && !lines[i].trim()) i++
  let rows = 0, column = 0
  for (; i < footer && lines[i].trim(); i++) {
    const row = parseRow(lines[i])
    if (row && Number(row.number) !== ++rows) return undefined
    if (row) column = ROW_LABEL.exec(lines[i])![0].length
    else if (!rows || lines[i].search(/\S/) < column) return undefined
  }
  while (i < footer && !lines[i].trim()) i++
  const found = locateQuestionPane(capture)
  const view = withCodexLabels(found?.view ?? null)
  if (i !== footer || !found || found.at !== footer || view?.kind !== 'question' || view.partial
    || view.rows.length !== rows || rows > QUEUED_OPTIONS) return undefined
  const counted = of && { k: Number(of[1]), n: Number(of[2]) }
  if (counted && (counted.k < 1 || counted.k > counted.n || counted.n > QUEUED_OF)) return undefined
  const prompt = lines[footer].trim().split(/\s{2,}/).map((part) => /^(\S.*?) main prompt$/.exec(part)).find(Boolean)
  return {
    title: shaped(title.join(' ')),
    options: view.rows.map((row) => shaped(row.label)),
    of: counted,
    mainPrompt: prompt ? key(prompt[1], SHIFT_RIGHT, 'S-Right') : null,
  }
}

/**
 * The one rule for the opened view, its footer's line or -1: the pane's last question footer, `enter submit`, worded as
 * only that view words it, or drawn under the queued header below the working line, where a pane too narrow for those
 * words still has it. A view is read only there, and a stopping question never is, so a pane is never both.
 */
function viewFooter(lines: string[]): number {
  const footer = lines.findLastIndex((line) => QUESTION_FOOTER_RE.test(line))
  if (footer < 0 || !VIEW_FOOTER.test(lines[footer])) return -1
  const working = workingLine(lines), header = lines.findLastIndex((line) => QUEUED_HEADER.test(line))
  return VIEW_SEGMENTS.test(lines[footer]) || (working >= 0 && working < header && header < footer) ? footer : -1
}

function workingLine(lines: string[]): number {
  return lines.findLastIndex((line) => WORKING.test(line) && !SUBMITTED_HEADER.test(line))
}

function paneLines(capture: string): string[] {
  return stripAnsi(capture).replace(/ /g, ' ').split('\n').map((line) => line.trimEnd())
}

function key(drawn: string, shape: RegExp, name: QueuedKey): QueuedKey | null {
  return shape.test(drawn) ? name : null
}

/** Folded to one line and masked as the hook shapes the call's words (hook/notify.mjs askedQuestions), so they compare. */
function shaped(text: string): string {
  return maskSecrets(text.replace(/\s+/g, ' ').trim()).text
}
