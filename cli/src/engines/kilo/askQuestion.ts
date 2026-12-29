/**
 * Kilo's ask-the-user dialog — which, like amp's, is a PERMISSION prompt rather than a question tool.
 *
 * This is the one place kilo's pane diverges hardest from the opencode it forked. OpenCode draws Claude's
 * numbered dialog inside a box, so the shared parser fits once the border is peeled. Kilo does not: it
 * lays its options out HORIZONTALLY on a single line, unnumbered, sharing that line with the key hints.
 * Captured live from a real pane (an `external_directory` rule set to `ask`, which is kilo's default for
 * anything outside the project — so this prompt is not an edge case, it is what a web-driven agent hits
 * the first time it reads a path outside its own directory):
 *
 *   ┃  △ Permission required
 *   ┃    ← Access external directory /private/etc
 *   ┃
 *   ┃  Patterns
 *   ┃
 *   ┃  - /private/etc/*
 *   ┃
 *   ┃   Allow once   Allow always   Reject      ctrl+f fullscreen  ⇆ select  enter confirm
 *
 * Four measured properties drive everything below:
 *
 *   - **Options and footer share one line**, separated from each other by runs of spaces. Splitting on
 *     whitespace alone would hand the device `ctrl+f fullscreen` as a selectable answer, so the hint
 *     segments are removed by name before the labels are read.
 *   - **The options are not numbered**, so nothing can be answered by pressing a digit. `number` carries
 *     the row's INDEX and `kiloSelectionKeys` turns it into a walk — with `Right`, not `Down`: the footer
 *     says `⇆ select`, and the layout is horizontal.
 *   - **The selected row is marked only in ANSI.** Verified against the raw capture: `Allow once` is drawn
 *     on the amber accent background (`48;2;204;167;0`) while the others sit on grey. The walk goes from
 *     the first row, so its rows are pressed from afar only where the capture's colours show the highlight
 *     there; else every row is answered on the computer.
 *   - **The box has a left rail only** (`┃`), not a full border, so peeling is one-sided.
 *
 * `Reject` is kept for the same reason amp's `Reject with feedback` is: dropping it would leave a device
 * user two ways to say yes and none to say no. Neither of the "allow" rows is preferred here — choosing
 * between "once" and "always" is a policy decision that belongs to the person, not to this parser.
 */

import type { FoundDialog, PaneView, QuestionRow } from '../../lib/askQuestion.js'
import { stripAnsi, stripLinks } from '../kit/pane.js'
import { walkKeys } from '../kit/questionPane.js'
import { contract } from './contract.js'

/** The title is what proves this is a permission prompt and not another box explaining its own keys: `△ Permission
 *  required`, and `△ Always allow` for the prompt after `Allow always`. No question has the sign. A narrow pane drops
 *  the space after it. */
const TITLE_RE = /^\s*[│┃|]?\s*△\s*\S/
/** Key hints living on the options line. Matched as whole segments so a real label is never eaten. */
const HINT_RE = /^(ctrl\+\w+|esc|tab|enter|⇆|↑|↓|←|→|shift)\b/i
/** An option label: a short capitalised phrase. `Allow once` / `Allow always` / `Reject`, measured. */
const LABEL_RE = /^[A-Z][\w][\w ]{0,38}$/

const RAIL_RE = /^\s*[│┃|]/

/** Peel kilo's left rail and any trailing rail/scrollbar glyphs. */
function unbox(line: string): string {
  const inside = line.replace(/^[^│┃|]*[│┃|]/, '').trimEnd()
  // Walked from the end: a regex for it tries again at every glyph of a line full of them.
  let end = inside.length
  while (end > 0 && '│┃|█▌▐▁▂▃▄▅▆▇'.includes(inside[end - 1])) end--
  return inside.slice(0, end).trimEnd()
}

/**
 * The index of the label drawn on the highlight's background, read off the options line as captured with its colours:
 * the one label whose background is unlike every other's, which share one. Undefined where that is not seen: no
 * colours, fewer than three labels, or no one label apart.
 */
function highlighted(line: string, labels: readonly string[]): number | undefined {
  let text = '', background = ''
  // The background under each UTF-16 unit of [text], so an index `indexOf` gives finds its own letter's.
  const backgrounds: string[] = []
  for (const part of line.split(/(\x1b\[[0-9;:]*[A-Za-z])/)) {
    const sgr = /^\x1b\[([0-9;:]*)m$/.exec(part)
    if (sgr) { background = backgroundAfter(background, sgr[1]); continue }
    if (part.startsWith('\x1b')) continue
    text += part
    for (let unit = 0; unit < part.length; unit++) backgrounds.push(background)
  }
  let from = 0
  const seen = labels.map((label) => {
    const index = text.indexOf(label, from)
    if (index < 0) return null
    from = index + label.length
    return backgrounds[index]
  })
  if (labels.length < 3 || seen.some((bg) => bg === null)) return undefined
  const apart = seen.map((bg, index) => seen.every((other, j) => j === index || other !== bg)
    && seen.every((other, j) => j === index || other === seen[index === 0 ? 1 : 0]))
  return apart.filter(Boolean).length === 1 ? apart.indexOf(true) : undefined
}

/** The background in force after one SGR's parameters: an RGB, a palette or basic colour, reverse video, or none. */
function backgroundAfter(background: string, parameters: string): string {
  const codes = parameters.split(/[;:]/).map(Number)
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]
    if (code === 0 || Number.isNaN(code)) background = ''
    else if (code === 7) background = `${background}|reverse`
    else if (code === 27) background = background.replace('|reverse', '')
    else if (code === 49) background = background.includes('|reverse') ? '|reverse' : ''
    else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) background = `${code}`
    else if (code === 48 || code === 38) {
      const value = codes[i + 1] === 2 ? codes.slice(i + 2, i + 5).join(',') : codes[i + 1] === 5 ? `p${codes[i + 2]}` : ''
      i += codes[i + 1] === 2 ? 4 : codes[i + 1] === 5 ? 2 : 0
      if (code === 48) background = value
    }
  }
  return background
}

/** Split the options line into segments and keep only the ones that are actually options. */
function labelsFrom(line: string): string[] {
  return line
    .split(/\s{2,}/)
    .map((segment) => segment.trim())
    .filter((segment) => segment && !HINT_RE.test(segment) && LABEL_RE.test(segment))
}

/**
 * The keystrokes that select one row: walk right to it, then commit.
 *
 * The walk is the kit's, and Kilo declares its direction (contract.ts), so that answering its dialog loads
 * none of this file.
 */
export function kiloSelectionKeys(row: QuestionRow): string[] {
  return walkKeys(contract.questionWalk, row)
}

export function parseKiloQuestionPane(capture: string): PaneView {
  return locateKiloQuestion(capture)?.view ?? null
}

/** The answers an options line draws, its rows that allow to `Reject`, without the hints and the column beside them; null
 *  for any other line. Which rows allow is the engine's wording: `Allow always` was `Always allow` by OpenCode 2.5.1. */
function answersOn(line: string): string[] | null {
  if (!line.includes('Reject')) return null
  const labels = labelsFrom(unbox(line))
  const reject = labels.indexOf('Reject')
  return reject > 0 ? labels.slice(0, reject + 1) : null
}

/** The line of the permission title in the rail that line [at] of [raw] stands in, or -1: the first there, as one
 *  over the rail is another dialog's. With [below], one under that line counts too. */
export function permissionTitle(raw: string[], at: number, below = false): number {
  let top = at
  while (top > 0 && RAIL_RE.test(raw[top - 1])) top--
  return raw.findIndex((line, i) => i >= top && (below || i < at) && TITLE_RE.test(line))
}

/** `parseKiloQuestionPane`, with the last line the dialog draws. */
export function locateKiloQuestion(capture: string): FoundDialog | null {
  const raw = stripAnsi(capture).split('\n')
  // Found by its answers, which every width draws: a narrow pane cuts the hints beside them, or wraps them under. The
  // LAST such line: a prompt already answered stays in the scrollback above the live one.
  const at = raw.findLastIndex((line) => answersOn(line))
  if (at < 0) return null
  const labels = answersOn(raw[at])!
  // The dialog stands in the prompt box's place: under its answers are its hints alone, and the column beside it.
  const edge = raw[at].indexOf('Reject') + 'Reject'.length
  let end = at
  for (let i = at + 1; i < raw.length; i++) {
    const start = raw[i].replace(RAIL_RE, (rail) => ' '.repeat(rail.length)).search(/\S/)
    if (start < 0 || start > edge) continue
    if (!HINT_RE.test(raw[i].slice(start))) return null
    end = i
  }
  const title = permissionTitle(raw, at)
  if (title < 0) return null
  // A walk starts where the highlight is: from afar only with it seen on the first row (#6251).
  const fromFirst = highlighted(stripLinks(capture).split('\n')[at], labels) === 0

  // `walk` travels with the row because this same dialog is opencode's — kilo is its fork — and opencode
  // numbers its OTHER dialog. Without it, an opencode permission row would be answered with a digit that
  // the horizontal list does not respond to.
  const rows: QuestionRow[] = labels.map((label, index) => ({
    number: String(index),
    label,
    checked: false,
    walk: 'right' as const,
    ...!fromFirst && { onComputer: true as const },
  }))

  // What is being permitted: the first content line under the title, minus the `←` bullet kilo draws on
  // it. Best-effort — the row list is what the answer actually depends on.
  //
  // Cut at the first run of 2+ spaces, the same way `labelsFrom` cuts the options line. Kilo 7.4.22
  // paints a right-hand status column on the SAME physical line as the dialog text — measured live:
  // `← Access external directory /private/etc      • Personal credits      $0.00` — so without the cut
  // the device is asked to approve something with the user's credit balance stapled to it. 7.4.20 had no
  // such column, which is exactly why the first capture of this dialog looked clean.
  let question = ''
  for (let i = title + 1; i < at; i++) {
    const line = unbox(raw[i]).trim().replace(/^[←→‣>•-]\s*/, '').split(/\s{2,}/)[0].trim()
    if (!line) continue
    question = line
    break
  }

  return { view: { kind: 'question', question: question || 'Permission required', rows, multi: false, typeRow: null }, at: end }
}
