/**
 * Amp's ask-the-user dialog — which is a PERMISSION prompt, not a question tool.
 *
 * Amp ships no ask-the-user tool at all (measured: 33 tools in a real session's `system/init`, none of
 * them asks anything). The only time it blocks on a person is when a permission rule says `ask`, and it
 * draws this, captured live:
 *
 *   ╭─ Approval Required ───────────────────────────────────╮
 *   │                                                       │
 *   │ shell_command:                                      █ │   ← the tool, then its arguments as
 *   │   {                                                 █ │     pretty-printed JSON, in a scroll box
 *   │     "command": "echo probe123",                     █ │
 *   │     "workdir":                                      █ │   ← long values WRAP mid-string, which is
 *   │ "/private/tmp/…/amp-probe"                          █ │     why the JSON is never re-parsed here
 *   │   }                                                 █ │
 *   │                                                       │
 *   │ ‣ Allow Once                                          │   ← selection is a MARKER, not a number
 *   │   Reject with feedback                                │
 *   │   Allow All for This Session                          │
 *   │   Allow All for Every Session                         │
 *   ╰──── ↑/↓/j/k move · Enter select · Esc cancel ─────────╯
 *
 * Three things separate it from every other engine's dialog:
 *
 *   - **The options are not numbered.** Nothing can be answered by pressing a digit; the caller has to
 *     walk the list with `Down` and commit with `Enter`. `number` therefore carries the row's INDEX, and
 *     `ampSelectionKeys` turns it into that walk.
 *   - **The options are fixed**, so the row list is the same for every approval.
 *   - **Nothing records it.** The thread log logs an approval queue with a COUNT and no content, and the
 *     server export has no trace of a pending approval. The pane is the only place it exists.
 *
 * `Reject with feedback` is deliberately KEPT even though it opens a free-text editor the device cannot
 * type into. Dropping it — the rule the other engines' "None of the above" follows — would leave a device
 * user with four ways to say yes and none to say no.
 */

import type { PaneView, QuestionRow } from '../../lib/askQuestion.js'
import { stripAnsi } from '../kit/pane.js'
import { cells, walkKeys } from '../kit/questionPane.js'
import { contract } from './contract.js'

/** The dialog's own keys, on its box's bottom edge. `Enter select` is the stable half; a narrow pane truncates from the end. */
const FOOTER_RE = /enter select|↑\/↓\/j\/k move/i
/** The title on the box's top edge, from its left corner to its right one, which a narrow pane may cut. */
const TITLE_RE = /╭─+ Approval Required\b[^╭╮\n]*╮?/gi
/** How many columns off a box's edge may be read: a pane draws some signs wider or narrower than they are counted. */
const SLACK = 8
/** The most titles looked under. */
const MOST_TITLES = 32
/** `‣` marks the highlighted row; the rest are indented by the same amount. */
const ROW_RE = /^\s*([‣>›])?\s{0,3}([A-Z][\w ]{2,60}?)\s*$/
/** `"command": "echo hi"` — one complete pair on one line. A wrapped value simply does not match. */
const ARG_RE = /"(?:command|path|file_path|name|query|url)"\s*:\s*"([^"]{1,120})"/

/**
 * The pane is read from `capture-pane -e`, which keeps the SGR attributes tmux already rendered, so every
 * styled run arrives as `ESC [ … m`. The ESC must be PART OF THE MATCH, as it is in the six other copies
 * (`kit/pane`, `kit/runtime`, `kit/questionPane`, devin, grok, cursor): without it the parameters are
 * dropped and a BARE ESC is left standing where the colour was, which no `^\s*`-anchored row pattern can
 * see past. Measured against the captured dialogs in `lib/__fixtures__` — 23 of the 23 that carry SGR
 * disagree with that consensus, by up to 505 stray ESC characters each.
 *
 * The same commit that introduced this regex added the same note in `lib/askQuestion.ts` `unframe`, where
 * a missing strip left hermes reading as "no dialog open" with its dialog plainly on screen.
 */
/**
 * Peel the box border AND the scrollbar column so the contents read as plain lines.
 *
 * The scrollbar is a separate trailing glyph inside the border (`… █ │`), so one pass that strips a
 * single trailing character is not enough — it left `shell_command:            █`, which then matched
 * nothing and cost the dialog its question text.
 */
function unbox(line: string): string {
  const inside = line.replace(/^[^│┃|]*[│┃|]/, '').trimEnd()
  // Walked from the end: a regex for it tries again at every glyph of a line full of them.
  let end = inside.length
  while (end > 0 && '│┃|█▌▐▁▂▃▄▅▆▇ '.includes(inside[end - 1])) end--
  return inside.slice(0, end)
}

/** The columns [text] takes: a mark over a letter, or a joiner, takes none. */
const width = (text: string): number => cells(text.replace(/[\p{M}\u200d]/gu, ''))

/** Where on a pane a box's title stands: its line, and the columns of its corners. */
type Title = { top: number; left: number; right: number }

/** What [line] draws of the box under [title], from its left edge to its right one, each the edge glyph nearest its
 *  column within [slack]; null where its left edge is not there. */
function between(line: string, title: Title, slack: number): string | null {
  let at = 0, index = 0, start = -1, off = slack + 1
  const edges: Array<{ at: number; index: number }> = []
  for (const char of line) {
    if ('│╰╯'.includes(char)) edges.push({ at, index })
    at += width(char)
    index += char.length
  }
  for (const edge of edges) if (Math.abs(edge.at - title.left) < off) { off = Math.abs(edge.at - title.left); start = edge.index }
  if (start < 0) return null
  let end = line.length
  off = slack + 1
  for (const edge of edges) if (edge.index > start && Math.abs(edge.at - title.right + 1) < off) { off = Math.abs(edge.at - title.right + 1); end = edge.index + 1 }
  return line.slice(start, end)
}

/** The lines of the box under [title], to its bottom edge, or null where no box with the dialog's keys is there. */
function insideBox(raw: string[], title: Title, slack: number): string[] | null {
  const lines: string[] = []
  for (const line of raw.slice(title.top + 1, title.top + 60)) {
    const inside = between(line, title, slack)
    if (inside?.startsWith('╰')) return FOOTER_RE.test(inside) ? lines : null
    if (!inside?.startsWith('│')) return null
    lines.push(unbox(inside))
  }
  return null
}

/**
 * The keystrokes that select one row: walk down to it, then commit.
 *
 * The walk is the row's index from the first row, where the reader saw the highlight (else its rows are answered on
 * the computer). The walk is the kit's, and Amp
 * declares its direction (contract.ts), so that answering its dialog loads none of this file.
 */
export function ampSelectionKeys(row: QuestionRow): string[] {
  return walkKeys(contract.questionWalk, row)
}

export function parseAmpQuestionPane(capture: string): PaneView {
  const raw = stripAnsi(capture).split('\n')
  // The dialog is a box Amp lays over its talk, which may stand on every side of it: only what is between its corners'
  // columns is the dialog's. Its title is one with an edge under it, unbroken down to its keys. The LAST such box: an
  // approval already answered stays in the scrollback above it.
  const titles = raw.flatMap((line, i) => [...line.matchAll(TITLE_RE)].map((title) => {
    const left = width(line.slice(0, title.index))
    return { top: i, left, right: title[0].endsWith('╮') ? left + width(title[0]) : Infinity }
  })).slice(-MOST_TITLES)
  const box = (slack: number) => titles.reduce<string[] | null>((last, title) => insideBox(raw, title, slack) ?? last, null)
  // A box found only near its columns is the dialog all the same, and is answered on the computer.
  const exact = box(0), lines = exact ?? box(SLACK)
  if (!lines) return null

  // Options are the LAST run of label lines before the footer. Walking up from the bottom stops at the
  // JSON body, whose lines are punctuation-led (`{`, `"command": …`, `}`) and never match a label.
  const labels: string[] = []
  const marked: boolean[] = []
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line.trim()) { if (labels.length) break; continue }
    const match = ROW_RE.exec(line)
    if (!match) break
    labels.unshift(match[2].trim())
    marked.unshift(!!match[1])
  }
  if (labels.length < 2) return null
  // A walk starts where the highlight is: from afar only with it seen on the first row alone, under the one title there is (#6251).
  const fromFirst = !!exact && titles.length === 1 && marked[0] && marked.filter(Boolean).length === 1

  const rows: QuestionRow[] = labels.map((label, index) => ({
    number: String(index),
    label,
    checked: false,
    walk: 'down' as const,
    ...!fromFirst && { onComputer: true as const },
  }))

  // What is being approved. The tool is the line ending in `:` above the JSON; the argument preview is
  // whichever recognised key survived on a single line. Both are best-effort — the row list is what the
  // answer actually depends on.
  let tool = ''
  let arg = ''
  for (const line of lines) {
    const trimmed = line.trim()
    if (!tool) {
      const match = /^([a-zA-Z_][\w]*):$/.exec(trimmed)
      if (match) { tool = match[1]; continue }
    }
    if (!arg) {
      const match = ARG_RE.exec(trimmed)
      if (match) arg = match[1]
    }
  }
  const question = tool
    ? (arg ? `Approve ${tool}: ${arg}` : `Approve ${tool}?`)
    : 'Approval required'

  // Single-select: one Enter commits the highlighted row. `typeRow` stays null — "Reject with feedback"
  // is an option to be CHOSEN, not a free-text row to be typed into from here.
  return { kind: 'question', question, rows, multi: false, typeRow: null }
}
