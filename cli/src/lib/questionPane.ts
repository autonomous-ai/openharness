import type { AgentEngine } from '../engines/types.js'
import type { FoundDialog, PaneView, QuestionView } from '../engines/facets/screen.js'
import { approvalOnComputer, approves, declines, HIDDEN_ROW, recardCommand, locateQuestionPane, parseQuestionPane, parseRow } from '../engines/kit/questionPane.js'
import { stripAnsi, stripColours } from '../engines/kit/pane.js'
import { earlierDialogEnd } from './dialogEnd.js'
import { isOwnQuestion, unfoldKeys } from './ownQuestion.js'
import { locateMuseQuestion } from '../engines/muse/askQuestion.js'
import { parseAmpQuestionPane } from '../engines/amp/askQuestion.js'
import { locateKiloQuestion, parseKiloQuestionPane, permissionTitle } from '../engines/kilo/askQuestion.js'
import { parseCursorPermissionPane } from '../engines/cursor/askQuestion.js'
import { locateDevinPermission, locateDevinQuestion } from '../engines/devin/askQuestion.js'
import { parseGrokQuestionPane } from '../engines/grok/askQuestion.js'
import { parseAgyQuestionPane } from '../engines/agy/askQuestion.js'
import { withCopilotSubject } from '../engines/copilot/askQuestion.js'
function permissionView(view: PaneView): PaneView {
  return view?.kind === 'question' ? { ...view, permission: true } : view
}

function asPermission(found: FoundDialog | null): FoundDialog | null {
  return found && { ...found, view: permissionView(found.view) as QuestionView }
}

/**
 * The LOWEST dialog any reader found: the live one. A pane keeps an answered dialog in its scrollback, and
 * an engine with two readers (a question and an approval, say) must never let the first reader's hit on
 * that one shadow the second reader's hit on the dialog under it: devin's approval under its answered
 * question, muse's approval under a question, opencode's question under an approval. A tie is one dialog
 * read twice, and the earlier reader, the engine's own, keeps it.
 */
function lowest(...found: Array<FoundDialog | null>): PaneView {
  let best: FoundDialog | null = null
  for (const f of found) if (f && (!best || f.at > best.at)) best = f
  return best?.view ?? null
}

/**
 * The dialog on screen, as `engineDialog` reads it, with the one rule Claude Code's, Codex's and agy's permission cards
 * keep (#6251), at the one place every engine read here goes through, so that an engine added later has it too. An
 * approval, by its words or by a row that says yes (`approves`), is told as a permission; a card whose reader does not
 * know its command whole answers its approving rows on the computer. agy's reader makes its own card by the same rule
 * (`permissionCard`). The row that declines stays free where it is the one row that does; else no row is pressed from
 * afar. The agent's own question, known by how its engine draws one (`isOwnQuestion`), is no approval, whatever its
 * choices say.
 */
export function parseEngineQuestionPane(engine: AgentEngine, capture: string, waiting?: readonly string[] | null): PaneView {
  const view = engineDialog(engine, capture, waiting)
  if (engine === 'agy' || view?.kind !== 'question') return view
  // One row that approves is enough: the row that declines may not be read, or the list be two read as one.
  if (!approves(view) || isOwnQuestion(engine, capture, view)) return view
  // The rows as read, with no mark of where they are answered: the rule marks each.
  const rows = view.rows.map(({ onComputer: _, ...row }) => row)
  const card = view.command === undefined ? { ...view, rows } : { ...recardCommand({ ...view, command: view.command }, view.command, false), rows }
  const numbers = new Set(view.rows.map((row) => row.number))
  const declining = view.rows.filter((row) => declines(row.label))
  // One row that declines, each number once, no row to type in, which an approval has none of, and a reader that left
  // some row to be answered from afar.
  const held = view.rows.every((row) => row.onComputer)
  const sure = !held && !view.typeRow && numbers.size === view.rows.length && declining.length === 1
  return approvalOnComputer({ ...card, permission: true, typeRow: null }, sure ? declining[0].number : undefined)
}

/**
 * The dialog on screen, read the way `engine` paints it: the LAST one on the pane, and nothing of it from
 * above an earlier dialog's end (`dialogEnd.ts`).
 *
 * Claude and Command Code share one shape (see parseQuestionPane); devin draws a different one and gets
 * its own parser rather than more branches in here.
 *
 * [waiting]: the commands the engine's own record says wait for the person, once it was asked.
 */
function engineDialog(engine: AgentEngine, capture: string, waiting?: readonly string[] | null): PaneView {
  if (engine === 'claude' || engine === 'codex') throw new Error('Native screen reader must be injected')
  // Devin's two dialogs are told apart by one word in the footer (`↵ select` vs `↵ confirm`), so they can
  // never both match the same dialog; but an answered one of either kind can sit above the live one.
  if (engine === 'devin') return lowest(locateDevinQuestion(capture), asPermission(locateDevinPermission(capture)))
  // Cursor has no ask-the-user tool, so its permission prompt is the ONLY dialog it ever draws — and it
  // numbers nothing, stating each row's key in the row instead.
  if (engine === 'cursor') return permissionView(parseCursorPermissionPane(capture))
  // Muse pairs each option with a description on the same line and floats a live Preview box above the
  // rows — both confuse the shared parser, so it reads its own. Its PERMISSION prompt is a different
  // dialog entirely (`Would you like to allow this network access?` over `1. Yes, proceed (y)` rows under
  // a `Press enter to confirm` footer, `__fixtures__/permission-muse.txt`) and that one the shared parser
  // reads exactly, so it is read by both and the lower wins.
  if (engine === 'muse') return lowest(locateMuseQuestion(capture), locateQuestionPane(capture))
  // Amp's is a permission prompt with unnumbered rows — nothing the shared parser can anchor on.
  if (engine === 'amp') return permissionView(parseAmpQuestionPane(capture))
  // Kilo's is the same kind of prompt but laid out HORIZONTALLY, sharing its line with the key hints —
  // it is a fork of opencode that did not keep opencode's dialog.
  if (engine === 'kilo') return permissionView(parseKiloQuestionPane(capture))
  // Grok tells its approval from its questionnaire itself, by the live dialog's own footer.
  if (engine === 'grok') return parseGrokQuestionPane(capture)
  // agy reads all its dialogs itself: the shared parser takes one row of a command and offers a plain yes to it (#6060).
  if (engine === 'agy') return parseAgyQuestionPane(capture, waiting)
  // Hermes, OpenCode and Copilot paint the dialog inside a box; peel the border and the shared parser
  // fits. Measured on Copilot: framed it returns null, unframed it reads the question, the three
  // options AND spots `4. Other (type your answer)` as the free-text row rather than an option.
  if (engine === 'hermes') return hermesDialog(capture)
  // Copilot boxes its dialog the same way, but names the SUBJECT of a permission prompt above the
  // question — "attempting to access the following URL:" over a boxed value. Without it the device
  // shows "Do you want to allow this access?" and a bare "Yes", with nothing to judge.
  if (engine === 'copilot') {
    const found = locateQuestionPane(questionText(engine, capture))
    if (!found) return null
    // Its box scrolls, and its edge, from the pane's first column, is the last line drawn: with none there, its own
    // rows may be under the pane's end.
    const whole = /^╰─+╯$/.test(stripAnsi(capture).trimEnd().split('\n').at(-1)!)
    return withCopilotSubject(whole ? found.view : onComputerWhole(found.view), capture, found.at)
  }
  if (engine === 'opencode') {
    // OpenCode's PERMISSION prompt is the horizontal one kilo inherited from it — same `△ Permission
    // required` title, same `⇆ select · enter confirm` footer, same unnumbered rows. Measured: the live
    // capture in `permission-opencode.txt` parses through kilo's parser unchanged, so it is shared rather
    // than copied. Listed FIRST because that dialog numbers nothing: on its own dialog the shared parser
    // still matches the `enter confirm` footer and walks up into whatever numbered rows are above, and
    // the tie goes to kilo's reader.
    const plain = unfoldKeys(questionText(engine, capture))
    const permission = asPermission(locateKiloQuestion(capture)), raw = stripAnsi(capture).split('\n')
    // In a permission's rail, any other dialog is answered on the computer.
    const held = (found: FoundDialog | null) => found && permissionTitle(raw, found.at, true) >= 0
      ? { ...found, view: onComputerWhole(found.view) } : found
    return lowest(permission, held(locateOpencodeReview(plain)), held(locateQuestionPane(plain)))
  }
  if (engine === 'commandcode') {
    const found = locateQuestionPane(capture)
    // Its permission's rows and then its keys are drawn last: with them under the dialog read, that one is the computer's.
    const under = found ? stripAnsi(capture).split('\n').slice(found.at + 1) : []
    const keys = under.findLastIndex((line) => /^\s*↑\/↓ navigate · enter\b/.test(line))
    const over = under.some((line, i) => i < keys && parseRow(line)?.number === '1')
    return found && (over ? onComputerWhole(found.view) : found.view)
  }
  return parseQuestionPane(capture)
}

/** A dialog answered on the computer whole: no row of it is pressed from afar, and nothing is typed. A form's last
 *  screen is told so, its rows not known. */
function onComputerWhole(view: NonNullable<PaneView>): QuestionView {
  return view.kind === 'question' ? { ...view, typeRow: null, rows: view.rows.map((row) => ({ ...row, onComputer: true as const })) }
    : { kind: 'question', permission: true, question: 'Permission required', rows: [HIDDEN_ROW], multi: false, typeRow: null }
}

/**
 * Hermes's dialog, a box: its list is the one its highlight is on. Its rows are answered from afar only where one
 * numbered row in a box is highlighted over the dialog's keys, that box is whole on the pane, and the list read holds
 * it; else each is answered on the computer (#6251).
 */
function hermesDialog(capture: string): PaneView {
  const text = questionText('hermes', capture)
  const found = locateQuestionPane(text)
  if (!found) return null
  if (found.view.kind !== 'question') return onComputerWhole(found.view)
  const raw = stripAnsi(capture).split('\n').slice(0, found.at), lines = stripAnsi(text).split('\n').slice(0, found.at)
  const marked = lines.flatMap((line, i) => /^\s*│\s*[❯›>]/.test(raw[i]) && parseRow(line) ? [i] : [])
  const edge = (from: number, step: 1 | -1) => {
    let i = from
    while (/^\s*│.*│\s*$/.test(raw[i] ?? '')) i += step
    return raw[i] ?? ''
  }
  // The list read starts at the lowest row numbered 1.
  const own = marked.length === 1 && marked[0] >= lines.findLastIndex((line) => parseRow(line)?.number === '1')
    && /^\s*╭.*╮\s*$/.test(edge(marked[0], -1)) && /^\s*╰.*╯\s*$/.test(edge(marked[0], 1))
  return own ? found.view : onComputerWhole(found.view)
}

function locateOpencodeReview(plain: string): FoundDialog | null {
  const lines = stripAnsi(plain).split('\n')
  const footer = lines.findLastIndex((l) => /enter\s+submit/i.test(l))
  if (footer < 0) return null
  const floor = earlierDialogEnd(lines, footer, 14)
  let sawReview = false
  for (let i = footer - 1; i > floor && footer - i <= 14; i--) {
    if (parseRow(lines[i])) return null            // rows above ⇒ still a question, not the review
    if (/^\s*review\s*$/i.test(lines[i])) { sawReview = true; break }
  }
  return sawReview ? { view: { kind: 'review', submitRow: 'Enter' }, at: footer } : null
}

/** The engines that paint their dialog inside a box, read with its border peeled. */
const BOXED: ReadonlySet<AgentEngine> = new Set(['hermes', 'copilot', 'opencode'])

/** The text `engine`'s dialog is read from (`parseEngineQuestionPane`): the capture, unframed for a boxed engine. Its
 *  masking reads the same text (lib/paneQuestionMask.ts), so it finds the lines an option was read from. */
export function questionText(engine: AgentEngine, capture: string): string {
  return BOXED.has(engine) ? unframe(capture) : capture
}

function unframe(capture: string): string {
  // stripAnsi FIRST: on a real capture the border is preceded by SGR codes, so matching `^│` against the
  // raw text silently never fired — hermes read as "no dialog open" with the dialog plainly on screen.
  return stripColours(capture)
    .split('\n')
    .map((line) => {
      const left = line.replace(/^(\s*)[│┃|]\s?/, '$1')
      // An unanchored whitespace regex retries at every column on blank rows.
      // Inspect the last non-space character once; keep unframed lines intact.
      const right = left.trimEnd()
      return /[│┃|]$/.test(right) ? right.slice(0, -1).trimEnd() : left
    })
    .join('\n')
}

/** How this engine's multi-select dialog is submitted once the boxes are ticked. */
