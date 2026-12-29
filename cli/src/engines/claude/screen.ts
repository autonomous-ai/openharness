import { activity, backgroundCommands, backgroundTasks, chosenLevel, ownTurn } from './activity.js'
import type { EngineScreen, FoundDialog, PaneTakeover, PaneView, QuestionView } from '../facets/screen.js'
import { claudeBox, claudeBoxBottom, inspectPane, paneModal as readModal, ruled, stripAnsi, stripColours } from '../kit/pane.js'
import { approves, askBar, cells, claudeTop, heldCard, isApprovalDialog, leastCells, locateQuestionPane, mostCells, offersApproval, parseRow, SCROLLED_RE } from '../kit/questionPane.js'
import { requestMark } from '../kit/requestMark.js'
import { assembleScreen, personDialogOf } from '../kit/screen.js'
import { earlierDialogEnd } from '../../lib/dialogEnd.js'
import { cutFolder, maskPaneView, shownWords } from '../../lib/paneQuestionMask.js'
import { SgrCarry } from '../../lib/sgrCarry.js'
import { composerState } from './composer.js'
import { policy } from './submissionPolicy.js'

/** Every heading recorded over a permission its lead asks, 2.1.209 to 2.1.358 (__fixtures__/). What a tool, a server, a file
 *  or a host is called stands on the rows under it. Never `Network request outside of sandbox`: 2.1.209 names no agent there,
 *  and one call can ask for a host more than once.
 *  It rests on Claude Code drawing no row of a command or a text at the pane's first column (2.1.209 to 2.1.358). */
const LEAD_HEADINGS: ReadonlySet<string> = new Set(['Bash command', 'PowerShell command', 'Edit file', 'Create file', 'Overwrite file',
  'Edit notebook', 'Read file', 'Fetch', 'Tool use', 'Exit plan mode?', 'Ready to code?', 'Run a dynamic workflow?'])
/** A name after the heading, should a pane wrap it onto the next row. */
const NAMES_AGENT_RE = /^\s*(?:· |from the )/

/** [capture]'s rows as they read: no colour, a no-break space as a plain one. */
const plainRows = (capture: string): string[] => stripAnsi(capture).replace(/\u00a0/g, ' ').split('\n')

/** The frame of the dialog whose first row is at [start], its heading on the next row, or -1. One cut by its pane, a scroll
 *  mark under its rows, shows neither: the frame over it is an earlier dialog's. */
const ownTop = (lines: string[], start: number): number =>
  lines.slice(start).some((line) => SCROLLED_RE.test(line)) ? -1 : claudeTop(lines, start)

/** How wide the permission whose first row is at [start] is drawn, or 0 where it isn't known for the lead's own. Claude Code
 *  writes a subagent's name into its heading (`Bash command · from the worker agent`), so the row under its frame is, whole, a
 *  heading of the lead's. */
function leadsWidth(capture: string, start: number): number {
  const lines = plainRows(capture), top = ownTop(lines, start)
  return top >= 0 && LEAD_HEADINGS.has(lines[top + 1].trim()) && !NAMES_AGENT_RE.test(lines[top + 2])
    ? cells(lines[top].trimEnd()) : 0
}

/** How many rows of a dialog stand over its pane, by its scroll mark. A row that begins with that arrow, set in by two at
 *  most, says that some do, in whatever words; `\u2191/\u2193` begins the footer. */
const OVER_PANE_RE = /\u2191 ([\d,]+) more/, SAYS_OVER_RE = /^ {0,2}\u2191(?!\/)/

/** A rule from the pane's first column on, its rows' own edge. */
const DRAWN_RULE_RE = /^([\u2500\u2594\u254c])\1+$/

/** How wide a pane the permission whose first row is at [start] is drawn for, its frame's width, and whether it is still to be
 *  drawn anew: a letter stands in the last column, which Claude Code leaves free (#6247). Only its frame, its rules and its
 *  boxes start in the first. Whether nothing stands there, not a blank: no row under its frame is a cut one. How many rows
 *  the capture has from that frame on, and how many of them its pane is to show, where a mark under its rows says how many
 *  stand over it. None of them where its frame is off the pane, or where a mark's words aren't known. */
function drawnFor(capture: string, start: number): Pick<QuestionView, 'frame' | 'tall' | 'inPane' | 'undrawn' | 'uncut'> {
  const lines = plainRows(capture), top = claudeTop(lines, start)
  if (top < 0) return {}
  const frame = cells(lines[top].trimEnd())
  const full = lines.slice(top + 1).some((line) => line.startsWith(' ') && leastCells(line.trimEnd()) >= frame)
  const uncut = lines.slice(top + 1).every((line) => DRAWN_RULE_RE.test(line) || mostCells(line) < frame)
  const under = lines.slice(start), unread = under.some((line) => SAYS_OVER_RE.test(line) && !SCROLLED_RE.test(line))
  const over = under.filter((line) => SCROLLED_RE.test(line)).map((line) => OVER_PANE_RE.exec(line)).findLast(Boolean)
  const inPane = unread ? 0 : over ? Math.max(0, lines.findLastIndex((line) => line.trim()) + 1 - top - Number(over[1]!.replaceAll(',', ''))) : null
  return { frame, tall: lines.length - top - (lines.at(-1) === '' ? 1 : 0), ...(inPane !== null && { inPane }), ...(full && { undrawn: true }), ...(uncut && { uncut: true }) }
}

/** Whether row [i] holds a link: put on one row or without its count, a heading would lose it. */
const linked = (drawn: string, i: number): boolean => { const row = drawn.split('\n')[i]; return stripAnsi(row) !== stripColours(row) }

/** The first row of a heading its pane has no room for (2.1.358 at 43 cells, __fixtures__/permission-subagent-*): in two
 *  columns, `Bash        · from the general-purpose` over `command     agent`, or its kind whole and only the agent's name
 *  broken, `Edit file · from the general-purpose` over `agent` in the `·`'s column. */
const BROKEN_RE = /^( \S.*\S +)(· from the(?: \S+)?)$/

/**
 * [drawn] with the heading over the row at [start] on one row, as a wider pane draws it, and the row under it blank; null
 * where it isn't broken so. Only a kind of heading known from the lead and an agent's whole name are joined: one broken
 * inside a word, or over a third row, stays as drawn, and its yes on the computer (#6172).
 */
function oneRowHeading(drawn: string, start: number): string | null {
  const lines = plainRows(drawn), top = ownTop(lines, start)
  const broken = top < 0 ? null : BROKEN_RE.exec(lines[top + 1].trimEnd())
  if (!broken) return null
  if (linked(drawn, top + 1) || linked(drawn, top + 2)) return null
  const at = broken[1].length, next = lines[top + 2].trimEnd(), first = broken[1].trim(), rest = next.slice(0, at).trim()
  const kind = `${first} ${rest}`.trim(), whose = `${broken[2]} ${next.slice(at)}`
  // Two blanks or more before the `·` are a column's, with the rest of the kind under it.
  if (broken[1].endsWith('  ') !== (rest !== '') || !next.slice(0, at).endsWith(' ') || !LEAD_HEADINGS.has(kind)
    || !/^· from the \S+ agent$/.test(whose) || /^ {2,}[^ ]/.test(lines[top + 3])) return null
  return drawn.split('\n').with(top + 1, ` ${kind} ${whose}`).with(top + 2, '').join('\n')
}

/** A heading with the count of the requests that wait at its end: `Bash command`, blanks, `1 of 2` (2.1.358,
 *  __fixtures__/permission-count-*). */
const COUNTED_RE = /^( \S.*?) {2,}([1-9]\d?) of ([1-9]\d?)$/

/**
 * The count Claude Code writes at the end of the heading over the row at [start], a cell short of its frame, while more than
 * one request waits, and [drawn] without it; null where it draws none. It comes to a dialog already open, so it is no word
 * of what is asked (#6172).
 */
function requestCount(drawn: string, start: number): { capture: string; nth: number; waiting: number } | null {
  const lines = plainRows(drawn), top = ownTop(lines, start)
  const heading = top < 0 ? '' : lines[top + 1].trimEnd()
  const count = COUNTED_RE.exec(heading)
  if (!count || linked(drawn, top + 1) || cells(heading) !== cells(lines[top].trimEnd()) - 1) return null
  const nth = Number(count[2]), waiting = Number(count[3]), rows = drawn.split('\n')
  return waiting < 2 || nth > waiting ? null
    : { capture: rows.with(top + 1, stripAnsi(rows[top + 1]).slice(0, count[1].length)).join('\n'), nth, waiting }
}

export function questionPane(drawn: string, cols?: number): PaneView {
  // Claude Code's walked screens first, by their own rows: the shared parser reads numbered rows only, and read auto
  // mode's setup review, cut at its top, as a question with no rows (2.1.351, #5640).
  const walked = walkedChoice(drawn)
  const first = walked ?? locateQuestionPane(drawn, 'claude')
  const count = first?.start === undefined ? null : requestCount(drawn, first.start)
  const capture = count?.capture ?? (first?.start === undefined ? null : oneRowHeading(drawn, first.start)) ?? drawn
  const found = walked ?? goalProposal(capture, capture === drawn ? first : locateQuestionPane(capture, 'claude'))
  if (!found) return null
  // Claude Code draws a live dialog in its prompt box's place, nothing ruled under it. A footer over a box is an answered
  // dialog's, left in the scrollback; one inside the box, between its `❯` row and its bottom rule, is a draft quoting a
  // dialog, which was announced as a question and held every message (#4872).
  const rows = capture.split('\n')
  if (claudeBoxBottom(rows) > found.at || composerState(rows.slice(found.at + 1).join('\n')) !== 'absent') return null
  // A pane that starts at the dialog's row 1 has cut its question line, as Claude Code's fullscreen renderer cuts a dialog
  // taller than its pane (#4872): open, and too little to announce. Under the dialog's own rule a blank question is a
  // repaint, read again at the next look (lib/askQuestion.spec.ts), so only the cut one is partial.
  const view = cutFolder(found.view?.kind === 'question' && !found.view.question && startsAtRowOne(capture) ? { ...found.view, partial: true } : found.view, drawn, cols)
  // A walked screen's title and rows are fixed, none of the pane's words, so there is nothing to mask. Masked, a pane
  // whose widest line was a row, its title and rule pushed out by computer use's apps, cut that row as a broken key
  // (`Deny, and tell Claude what to do…`, 2.1.351, #5640).
  if (walked) {
    const under = rows.slice(rows.findLastIndex((row) => ruled(stripAnsi(row))) + 1).filter((row) => stripAnsi(row) !== stripColours(row))
    return view?.kind === 'question' && approves(view) && under.length > 0 ? heldCard(view, JSON.stringify(under)) : view
  }
  // As drawn: a key is broken at the pane's edge, which a heading put on one row may reach past.
  const shown = maskPaneView(view, drawn, questionTab(capture, found.at), found.spaced, cols)
  const read = found.linked !== undefined && shown?.kind === 'question' ? heldCard(shown, found.linked) : shown
  if (read?.kind === 'review') return unansweredTab(capture, found.at) ? { ...read, unanswered: true } : read
  if (read?.kind !== 'question') return read
  // Two that read alike, one after the other, differ in the count's first number alone, so from the second on the mark
  // holds it; the first is drawn with no count until another waits.
  const masked = !count ? read
    : { ...read, waiting: count.waiting, ...(count.nth > 1 && { mark: requestMark(JSON.stringify([read.mark, count.nth])) }) }
  // The model's own question has a place, or null, by now.
  if (masked.place === undefined && (isApprovalDialog(masked) || offersApproval(masked.rows))) {
    const width = found.start === undefined ? 0 : leadsWidth(capture, found.start)
    // As drawn, too: a heading put on one row may reach the last column.
    const card = { ...masked, ...(first?.start !== undefined && drawnFor(drawn, first.start)) }
    if (!width) return { ...card, place: null }
    // Nor one the mask changed: its card doesn't show all of it, so at another width it is told anew.
    const hidden = view?.kind !== 'question' || shownWords(view) !== shownWords(read)
    return hidden || found.drawn === undefined || (count && count.nth > 1) ? card : { ...card, drawn: { width, rows: found.drawn } }
  }
  return masked.multi && onSubmitRow(capture, found.at) ? { ...masked, atSubmit: true } : masked
}

// A question with boxes to tick, asked alone, draws its Submit as an unnumbered row under its choices, and with the cursor
// on it the footer asks for Enter (2.1.339 on, __fixtures__/ticks-*): the answer is sent there (#6158).
const SUBMIT_ROW_RE = /^\s*❯\s+Submit\s*$/ // the cursor as 2.1.339 on draws it, dark and light
const CONFIRM_FOOTER_RE = /\benter to confirm\b/i // `Enter to confirm` on 2.1.339

/** Whether the tab bar over the review at [at] draws a question unanswered: no ` ✔` on its tab from 2.1.339 (askBar), a `☐`
 *  until 2.1.337 (__fixtures__/gap-*). A header's own `☐` only keeps the form from going in. */
function unansweredTab(capture: string, at: number): boolean {
  const bar = askBar(capture.split('\n'), at)
  if (bar) return bar.answered.includes(false)
  const lines = stripAnsi(capture).split('\n')
  for (let i = Math.min(at, lines.length - 1); i >= 0 && !ruled(lines[i]); i--) {
    if (/^\s*←.*→\s*$/.test(lines[i])) return lines[i].includes('☐')
  }
  return false
}

/** Whether the cursor stands on that Submit row: the row right over the dialog's footer at [at]. */
function onSubmitRow(capture: string, at: number): boolean {
  const lines = stripAnsi(capture).split('\n')
  if (!CONFIRM_FOOTER_RE.test(lines[at] ?? '')) return false
  const above = lines.slice(0, at).findLast((line) => line.trim())
  return above !== undefined && SUBMIT_ROW_RE.test(above)
}

/** A Claude Code question whose rows are its own words, stacked and numbered by nothing (2.1.351, #5640). */
interface WalkedChoice {
  /** Its own title, fixed: a screen taller than its pane has its title out of it. */
  title: string
  rows: ReadonlyArray<{ label: string; drawn: RegExp; onComputer?: true }>
  footer: RegExp
}

/** A row as offered, and as drawn whole ([drawn], a pattern's source; else the label, escaped): the cursor's `❯` (`›` or
 *  `>` where the terminal draws no `❯`) or its indent, the row, and any description two spaces or more after it. */
const walkedRow = (label: string, drawn = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) =>
  ({ label, drawn: new RegExp(`^\\s*(?:([❯›>])\\s*)?${drawn}(?: {2,}\\S.*)?\\s*$`) })
/** A row answered on the computer (facets/screen.ts `onComputer`): one that installs software or changes a lasting
 *  setting. A dial answers only a one-session allow or a decline (#5647, #5640). */
const onComputer = (label: string) => ({ ...walkedRow(label), onComputer: true as const })

const WALKED_CHOICES: readonly WalkedChoice[] = [
  // The iTerm2-or-tmux choice in the lead's pane, as a teammate opens in iTerm2 without the `it2` CLI
  // (teammate-setup-2.1.351-*), each row over a description of its own. `Install it2 now` installs a package, and `Use
  // tmux instead` sets the teammate mode, not a one-session allow: both answered on the computer.
  { title: 'Set up iTerm2 split panes', footer: /^\s*↑\/↓ to navigate · enter to select\b/,
    rows: [onComputer('Install it2 now'), onComputer('Use tmux instead'), walkedRow('Cancel')] },
  // Auto mode's setup review, its first step (auto-mode-setup-review-2.1.351-*): the scan's proposal, saved into the
  // person's settings on the computer, or not.
  { title: 'Review proposed auto-mode setup', footer: /^\s*enter to confirm · esc to cancel\s*$/,
    rows: [onComputer('Looks good — save it'), walkedRow('Discard and exit')] },
  // Its second step, when the proposal removes allow rules (auto-mode-setup-review-flagged-2.1.351-*). `Pick which to
  // remove` opens a pick of the rules no capture shows, which nothing reads. Both change the person's settings, on the
  // computer.
  { title: 'Review rules that skip checks', footer: /^\s*enter to confirm · esc to skip\s*$/,
    rows: [onComputer('Remove them all'), onComputer('Pick which to remove'), walkedRow('Leave them')] },
  // The offer to make auto mode the default, at the launch (auto-mode-default-offer-*2.1.351-*); once a paste is dropped
  // its footer starts `Not answered yet`. Its No row names the current mode, one of Claude Code's own: read by its start
  // and offered without it. Yes writes the default, on the computer.
  { title: 'Make auto mode your default permission mode?',
    footer: /^\s*(?:enter to confirm|Not answered yet · ↑\/↓ to choose) · esc to decline\s*$/,
    rows: [onComputer('Yes, set auto mode as my default permission mode'), walkedRow('No, keep current mode', 'No, keep \\S.*')] },
  // Computer use's approval of a `request_access` call, drawn in the pane during the turn (computer-use-approval-2.1.351-
  // from-source.txt): the title (88131673) and Deny (88131239) from the dialog's own strings, Allow (87903589) a shared
  // string, assumed. Its body names the person's apps, never read. Allow is for this session alone: the dial answers both.
  { title: 'Claude wants these permissions', footer: /^\s*enter to confirm · esc to cancel\s*$/,
    rows: [walkedRow('Allow for this session'), walkedRow('Deny, and tell Claude what to do differently')] },
  // The hooks question `claude --cloud` asks in the local pane before its cloud session starts (cloud-launch-question-
  // 2.1.351-from-source.txt): the title (88307876) and rows (88308527, 88307785; `Not now` shared). Its body lists the
  // person's hook commands, never read. The other launch questions share its shape with rows of their own: none is read.
  // Yes runs those hooks for every cloud session started here, a lasting setting answered on the computer.
  { title: "Run this machine's hooks for cloud sessions?", footer: /^\s*enter to confirm · esc to cancel\s*$/,
    rows: [onComputer('Yes, run hooks for cloud sessions'), walkedRow("No, don't run hooks for cloud sessions"), walkedRow('Not now')] },
  // Computer use's on/off choice, drawn in the pane as computer use is enabled from `/mcp` or a mod asks for it
  // (computer-use-toggle-2.1.351-from-source.txt, #5648): the title (linux-x64 103556300), `Turn off computer use in all
  // projects` (103565851), `Turn on` and `Not now` shared, in the wait line's order (103549266). Its body says what
  // computer use may do, never read. Turn on writes the person's settings and Turn off reaches every project on the
  // machine: both answered on the computer, Not now from the dial.
  { title: 'Turn on computer use?', footer: /^\s*enter to confirm · esc to cancel\s*$/,
    rows: [onComputer('Turn on'), onComputer('Turn off computer use in all projects'), walkedRow('Not now')] },
  // Remote Control's offer, drawn in the pane when `/send-to-project` finds it off (remote-control-send-choice-2.1.351-
  // from-source.txt, #5648): the title (linux-x64 102786204, its apostrophe U+2019) and `Turn on Remote Control and send`
  // (102786173); `Not now` from the wait line (102455079). Its body line (102786343) may be the confirm step's, so
  // nothing here reads it. Turning Remote Control on is a lasting setting that sends the session out: answered on the
  // computer, Not now from the dial.
  { title: 'Remote Control is off, so this session can\u2019t be sent', footer: /^\s*enter to confirm · esc to cancel\s*$/,
    rows: [onComputer('Turn on Remote Control and send'), walkedRow('Not now')] },
]

/** A Claude Code question read by one fixed line of its own and its footer alone (#5648): its rows are unknown, so none
 *  is read, and its reading offers fixed rows, each answered on the computer. It rings, and the dial sends nothing. */
interface ShownChoice {
  title: string
  /** The line that tells it apart, matched at the start of the text under the screen's rule, or under [title] there. */
  shownBy: string
  footer: RegExp
  rows: readonly string[]
}

const SHOWN_CHOICES: readonly ShownChoice[] = [
  // Ultraplan's choice to run in the cloud, drawn in the pane as a prompt runs `/ultraplan` (ultraplan-cloud-choice-
  // 2.1.351-from-source.txt, #5648): the title (linux-x64 106323881). `/ultraplan` is held back by a server-side gate and
  // no string names its rows, so their number, words and order are unknown (Leader01's ruling): one fixed row, `Choose`.
  { title: 'Run ultraplan in the cloud?', shownBy: 'Run ultraplan in the cloud?', footer: /^\s*enter to confirm · esc to cancel\s*$/,
    rows: ['Choose'] },
  // Computer use's on/off choice in a pane too small for it (computer-use-toggle-too-small-2.1.351-from-source.txt,
  // #5648): the notice (linux-x64 103556053), one fixed string, read whole. That form is unseen and which rows it draws
  // is unknown, so none is read (Leader01's ruling): the full form's three, each answered on the computer, so nothing is
  // sent over rows the person cannot see. Read before the full form, whose rows it may draw under the notice.
  { title: 'Turn on computer use?',
    shownBy: 'This terminal is too small to show the whole question. Make it larger or the font smaller to turn computer use on.',
    footer: /^\s*enter to confirm · esc to cancel\s*$/, rows: ['Turn on', 'Turn off computer use in all projects', 'Not now'] },
]

/**
 * Claude Code's questions whose rows are its own words, stacked and numbered by nothing (2.1.351, #5640): the teammate
 * setup, auto mode's setup review in its two steps, its offer to become the default, computer use's approval, the
 * cloud session's launch question, computer use's on/off choice and Remote Control's send (#5648); and, first,
 * ultraplan's cloud choice (#5648), read by its title alone, and computer use's notice at a short pane, read whole
 * (SHOWN_CHOICES), so each line wins over rows drawn under it. The shared parser reads numbered rows only:
 * before, the `❯` row read as a draft, every message was held as a hidden prompt and nothing rang.
 * Each row is walked to with Down from the first, where the screen opens its cursor, and numbered by its index from 0,
 * as every row walked to is. With the cursor moved, an answer would land on another row: open, and partial.
 * The question is the screen's own title, fixed, so a screen taller than its pane still rings, and no line of its body
 * (the model's proposal, the person's allow rules) is ever read. Read only below the prompt box and the screen's last
 * rule, with its footer the screen's last line and the block over it, past the mark a short pane draws, its rows alone
 * and whole: so its words in a draft, the scrollback or over Windows' `>` box are no question.
 */
function walkedChoice(capture: string): FoundDialog | null {
  // The gate, as the reader runs at every look: the capture's last line, or its last two as one, the only ones stripped
  // of their colour, against each screen's footer, which footerLine requires there too. So the gate never misses a screen
  // the reader would read, and needs no word of a row, which a theme colouring word by word splits (#5640).
  const ends = lastLines(capture)
  const endsWith = (footer: RegExp) => ends.some(line => footer.test(line))
  let lines: string[] | undefined
  for (const choice of SHOWN_CHOICES) {
    if (!endsWith(choice.footer)) continue
    lines ??= stripAnsi(capture).replace(/\u00a0/g, ' ').split('\n')
    const found = shownRows(lines, choice)
    if (found) return found
  }
  for (const choice of WALKED_CHOICES) {
    if (!endsWith(choice.footer)) continue
    lines ??= stripAnsi(capture).replace(/\u00a0/g, ' ').split('\n')
    const found = walkedRows(lines, choice)
    if (found) return found
  }
  return null
}

/** Lines a narrow pane wrapped, as the one line they are. */
const unwrapped = (lines: string[]): string => lines.map((line, index) => index ? line.trim() : line.trimEnd()).join(' ')

/** The capture's last line with any text, stripped of its colour, read back from the end: the screen's footer, if any;
 *  and with the line right over it, a footer a phone's width wrapped (#6250). */
function lastLines(capture: string): string[] {
  let last: string | undefined
  for (let end = capture.length; end > 0;) {
    const start = capture.lastIndexOf('\n', end - 1) + 1
    const line = stripAnsi(capture.slice(start, end)).replace(/\u00a0/g, ' ')
    if (last !== undefined) return line.trim() ? [last, unwrapped([line, last])] : [last]
    if (line.trim()) last = line
    end = start - 1
  }
  return last === undefined ? [] : [last]
}

/** The line [footer] starts on, the screen's last from [from] on: whole, or over two lines (lastLines). -1 with none. */
function footerLine(lines: string[], from: number, footer: RegExp): number {
  const end = lines.findLastIndex(line => line.trim())
  if (end < from) return -1
  if (footer.test(lines[end])) return end
  return end > from && lines[end - 1].trim() && footer.test(unwrapped([lines[end - 1], lines[end]])) ? end - 1 : -1
}

/** [choice] read by its own line under the screen's last rule, with its footer the last line: no row, cursor or count is
 *  read, so nothing is sent from it. The line counts only directly under the rule, or under the choice's own title there:
 *  as it is read before every other question, lower down it was another screen's body, as the condition of a goal the
 *  model proposes, read under this title with no row the dial could send (#5648). With no rule, a pane too short for the
 *  screen has cut its top, and its first line left may be any line of another screen's body: there the line is read only
 *  whole, under nothing but the choice's own title and over nothing but its rows. It is read on across the lines under
 *  it, as a pane under about 58 columns wraps the notice, and the notice is drawn where the terminal is small. */
function shownRows(lines: string[], choice: ShownChoice): FoundDialog | null {
  const from = Math.max(claudeBoxBottom(lines), lines.findLastIndex(ruled)) + 1
  const footer = footerLine(lines, from, choice.footer)
  if (footer < 0) return null
  const text = lines.slice(from, footer).map(line => line.trim()).filter(Boolean)
  const top = choice.shownBy !== choice.title && text[0] === choice.title ? text.slice(1) : text
  if (from === 0) {
    const drawnRow = (line: string) => choice.rows.includes(line.replace(/^[❯›>]\s*/, ''))
    while (top.length && drawnRow(top[top.length - 1])) top.pop()
    if (top.join(' ') !== choice.shownBy) return null
  } else if (!top.join(' ').startsWith(choice.shownBy)) return null
  const rows = choice.rows.map((label, index) =>
    ({ number: String(index), label, checked: false, walk: 'down' as const, onComputer: true as const }))
  return { view: { kind: 'question', question: choice.title, rows, multi: false, typeRow: null }, at: footer }
}

/** [choice]'s rows as [block] draws them, all of it and nothing else: each on a line of its own, or over the lines a
 *  narrow pane wrapped it to (#6250), whole. Null for anything else. */
function drawnRows(block: string[], choice: WalkedChoice): RegExpExecArray[] | null {
  const drawn: RegExpExecArray[] = []
  let at = 0
  for (const row of choice.rows) {
    // It ends at the first line that makes it whole, so a line left over is no row's: none is read.
    let end = at, read: RegExpExecArray | null = null
    while (!read && end < block.length) read = row.drawn.exec(unwrapped(block.slice(at, ++end)))
    if (!read) return null
    drawn.push(read)
    at = end
  }
  return at === block.length ? drawn : null
}

function walkedRows(lines: string[], choice: WalkedChoice): FoundDialog | null {
  const from = Math.max(claudeBoxBottom(lines), lines.findLastIndex(ruled)) + 1
  const footer = footerLine(lines, from, choice.footer)
  if (footer < 0) return null
  let last = footer - 1
  while (last >= from && (!lines[last].trim() || SCROLLED_RE.test(lines[last]))) last--
  let first = last + 1
  while (first > from && lines[first - 1].trim()) first--
  // Never right under the rule: there a draft's rows stand, its box's bottom not drawn.
  if (first === from && from > 0) return null
  const drawn = drawnRows(lines.slice(first, last + 1), choice)
  if (!drawn || drawn.filter(row => row[1]).length !== 1) return null
  // The cursor on another row, as a person picks in the terminal: open still, and no walk starts from there, so it is told
  // as one not whole in view (#6250).
  const partial = !drawn[0][1]
  const rows = choice.rows.map(({ label, onComputer }, index) =>
    ({ number: String(index), label, checked: false, walk: 'down' as const, ...onComputer && { onComputer } }))
  return { view: { kind: 'question', question: choice.title, rows, multi: false, typeRow: null, ...partial && { partial } }, at: footer }
}

/** The session goal proposal's one row, in the new form and the replace form, and the title each draws over its body
 *  (2.1.351, #5640; from source: 88141620 under 88141181, 88141229 under 88141350). */
const GOAL_TITLES: Record<string, string> = {
  'Set this goal': 'Claude proposes a goal',
  'Replace the goal': 'Claude proposes replacing the goal',
}

/**
 * Claude Code's session goal proposal (2.1.351, #5640; session-goal-proposal-2.1.351-from-source.txt), the model's
 * SetGoal tool asking the person: one numbered row under a body of the model's condition, and in the replace form the
 * person's earlier goal after `Current goal:`. The shared parser reads its row, but took the line over it, a line of
 * the body, as its question, which could be either of those. So the question is the screen's title, named by the row,
 * which reads no line of the body and holds when a long condition pushes the title out of the pane: read as cut there,
 * it was held and rang nothing, as only a hook's question announces a cut view and SetGoal sends none. The body is
 * never carried. Read only with its footer the screen's last line, as the live screen draws it: a draft that typed it
 * whole with its rule, or the conversation over the transcript view quoting it, read as an open question before, and
 * as nothing now.
 */
function goalProposal(capture: string, found: FoundDialog | null): FoundDialog | null {
  if (!found) return null
  const view = found.view
  // The one row first: a question of any other rows costs nothing more at each look.
  if (view?.kind !== 'question' || view.permission || view.typeRow || view.rows.length !== 1
    || !Object.hasOwn(GOAL_TITLES, view.rows[0].label)) return found
  const lines = stripAnsi(capture).replace(/\u00a0/g, ' ').split('\n')
  if (lines.slice(found.at + 1).some(line => line.trim())) return null
  const { dialog: _body, ...asked } = view
  return { ...found, view: { ...asked, question: GOAL_TITLES[view.rows[0].label] } }
}

function startsAtRowOne(capture: string): boolean {
  const first = stripAnsi(capture).replace(/\u00a0/g, ' ').split('\n').find((line) => line.trim())
  return parseRow(first ?? '')?.number === '1'
}

/** The tab bar over a dialog of several questions, one tab each (`☐` open, `☒` answered), then Submit:
 *  `←  ☒ Deploy  ☐ Rotate  ✔ Submit  →` (lib/__fixtures__/question-tabs.txt). */
const TAB_BAR = /^←\s.*\s→$/
/** How far above the line its dialog is anchored on a tab bar can be: the dialog's rows (40 lines) and its question
 *  (12), as kit/questionPane.ts reads them. */
const TAB_BAR_REACH = 52
/** The key to the other questions in the footer of a dialog with that bar (to 2.1.337). A dialog's only question names just
 *  the keys up and down its rows. 2.1.339 draws the `Ask` line over a footer that still writes `Esc`: of its keys a narrow
 *  pane drops those of the rows first, then the switch, so the first without the second is one question. The later ones write
 *  `esc`, and are told by their line alone. */
const TABS_KEY = /Tab\/Arrow keys/, ROW_KEYS = /↑\/↓ to navigate/, SWITCH_KEYS = /←\/→/, OLDER = /Esc to cancel/

/**
 * The place, from 1, of the question on screen among its dialog's questions, 0 for its only one, null when the screen
 * doesn't say. The line over it says it since 2.1.339 (kit/questionPane.ts `askBar`). An older dialog's tab bar may be cut by
 * the pane, but its footer, always on screen, names no key to another question where there is none. It paints the current
 * tab on a background, as it paints a lone question's (`ESC[48;5;153m ☐ Drink ESC[49m`,
 * lib/__fixtures__/question-single.txt); the glyphs cannot tell it, since a person may go back to an answered tab. A
 * capture's SGR is a diff (lib/sgrCarry.ts), so the rows above the bar are read for the state it starts in.
 */
function questionTab(capture: string, at: number): number | null {
  const rows = capture.split('\n')
  const ask = askBar(rows, at)
  if (ask) return ask.open === 'submit' ? null : ask.open
  const plain = (row: string) => stripAnsi(row).replace(/\u00a0/g, ' ')
  const footer = plain(rows.slice(at).join(' ')).replace(/\s+/g, ' ')
  // Only this footer stands under such a bar: over any other, one is a message's words or an earlier dialog's.
  if (!TABS_KEY.test(footer)) return OLDER.test(footer) && ROW_KEYS.test(footer) && !SWITCH_KEYS.test(footer) ? 0 : null
  let bar = -1
  for (let i = at; i >= 0 && at - i <= TAB_BAR_REACH; i--) {
    if (TAB_BAR.test(plain(rows[i]).trim())) { bar = i; break }
  }
  if (bar < 0 || (plain(rows[bar]).match(/[☐☒]/g)?.length ?? 0) < 2) return null
  // A bar above an earlier dialog's end is that dialog's, left in the scrollback. Looked for only once a bar is found:
  // read for every dialog, it doubled the time a question takes to read.
  if (earlierDialogEnd(rows.slice(0, at + 1).map(plain), at, at - bar) > bar) return null
  const sgr = new SgrCarry()
  for (const row of rows.slice(0, bar)) sgr.feed(row)
  // The bar's runs of text between its SGR, each painted one way: the first tab in a filled run is the current one.
  let place = 0
  for (const [, code, text] of rows[bar].matchAll(/(\u001b\[[0-9;:]*m)|([^\u001b]+|\u001b)/g)) {
    if (code) { sgr.feed(code); continue }
    const tabs = text.match(/[☐☒]/g)?.length ?? 0
    if (tabs > 0 && sgr.filled) return place + 1
    place += tabs
  }
  return null
}
export const inspectRuntimePane = (capture: string) => inspectPane('claude', capture, takeover)
export const paneModal = (capture: string) => readModal('claude', capture, takeover)
export const screen: EngineScreen = {
  inspect: (capture, cols) => {
    const modal = paneModal(capture)
    // A dialog that waits on the person is never a question to offer a dial, a window or the phone, however its rows are
    // drawn: the account dialog's rows name the person's accounts (#5479), and numbered over a select footer, the shared
    // parser read the fullscreen offer's last bullet as a question (2.1.351, #5622).
    // First: it is known by its own footer at the end, while the readers of any dialog take in the conversation over it.
    const resume = personDialogOf(modal) ? null : resumeQuestion(capture)
    const reading = assembleScreen('claude', capture, inspectRuntimePane(capture), personDialogOf(modal) ? null : resume ?? questionPane(capture, cols),
      modal, composerState(capture), activity(capture), false, policy.typesWhileBusy, backgroundTasks(capture))
    // No turn runs there, whatever the conversation drawn right over it says: a Stop's key would resume it.
    if (resume) return { ...reading, activity: null, busy: false, turn: { drawn: false }, messageHold: 'resume_open', pane: { ...reading.pane, draft: false } }
    // Busy, a turn or a sub-agent is at work, and what runs beside it is not all that goes on (#6127).
    const background = reading.busy ? 0 : backgroundCommands(capture)
    // At a dialog over words, or a plan behind them, the turn is what waits, and the dialog tells it: a row of one before it
    // can stand at the edge.
    const turn = overDraft(capture) ? undefined : ownTurn(capture), chose = chosenLevel(capture, cols)
    return { ...reading, ...(background > 0 && { background }), ...(turn && { turn }), ...(chose !== undefined && { chose }) }
  },
}

/**
 * Claude Code's question on resuming a long idle conversation, in 2.1.358's words (#6257), by its own footer at the
 * screen's end, under the last rule, and one of its rows. A pane too short scrolls the rest away, a row of it too, and says
 * `↑ 3 more lines`; both answers still go in by their numbers. So the card always has both, and the title alone where it is
 * cut, never half of what it costs. Read by the shared parser, it was its last line and the rows in sight.
 *
 * Its hold is its own, as no key but an answer is right there: its Esc resumes, and after one Ctrl-C, for under a second,
 * so does another, over a footer that says so. The marker is `>` on Windows.
 */
const RESUME_FOOTER = /\n\s*(?:enter\s+to\s+confirm\s+·\s+esc\s+to\s+resume|ctrl\+c\s+again\s+to\s+resume)\s*$/
const RESUME_ROW = /(?:^|\n)\s*(?:[❯>]\s*)?(?:1\.\s+Resume\s*(?:\n|$)|2\.\s+Start\b)|(?:^|\n)\s*↑ \d+ more line/
const RESUME_TITLE = 'Resume this conversation?'
function resumeQuestion(capture: string): QuestionView | null {
  const text = belowBox(plainLines(capture)).join('\n').trimEnd(), footer = RESUME_FOOTER.exec(text)
  if (!footer) return null
  const dialog = text.slice(0, footer.index), row = RESUME_ROW.exec(dialog)
  if (!row) return null
  const over = dialog.slice(0, row.index).replace(/\s+/g, ' ').trim()
  return { kind: 'question', question: over.startsWith(RESUME_TITLE) ? over : RESUME_TITLE, multi: false, typeRow: null, dialog: dialog.trim(),
    rows: ['Resume', 'Start a new conversation'].map((label, index) => ({ number: String(index + 1), label, checked: false })) }
}

/**
 * Claude Code's view scrolled up over its permission or question (2.1.358, #6144), the dialog below the edge: its last row
 * says it waits, in its own colours on its own background, drawn over that row's middle. `(click) ↓` once it has seen the
 * mouse, else the key that scrolls (`fn+↓` on a Mac). By a background in effect at the words and the last row only: the
 * agent's words carry no escape and draw on none. Over one of the person's own message rows the notice takes that row's
 * background, set before its words, with no escape of its own (Builder04). Any colour of 256 or of true colour: a light
 * theme and Windows draw others. The row's codes are walked as a terminal does, a colour's numbers skipped: a black
 * foreground (`38;5;0`, `38;2;0;0;0`) is no reset, and a reset with more after it (`0;1`) is one (Builder07).
 */
const SCROLLED_AWAY = / Waiting for your answer (?:\(click\) ↓|· \S{1,12} to scroll) /
function scrolledAway(capture: string): boolean {
  const row = capture.replace(/\n+$/, '').split('\n').at(-1) ?? ''
  const words = SCROLLED_AWAY.exec(row)
  return words !== null && backgroundAt(row.slice(0, words.index))
}

/** Whether the SGR codes of [drawn] leave a background set at its end. */
const backgroundAt = (drawn: string): boolean => colourAt(drawn, BACKGROUND)

/** Whether the SGR codes of [drawn] leave a colour of [ground] set at its end. */
function colourAt(drawn: string, ground: Ground): boolean {
  let set = false
  for (const [, codes] of drawn.matchAll(/\u001b\[([0-9;]*)m/g)) {
    const params = codes!.split(';')
    for (let index = 0; index < params.length; index += 1) {
      const code = params[index]!
      if (code === '38' || code === '48' || code === '58') {
        if (code === ground.own) set = true
        const kind = params[index + 1]
        index += kind === '5' ? 2 : kind === '2' ? 4 : 1
      } else if (code === '' || code === '0' || code === ground.off) set = false
      else if (ground.plain.test(code)) set = true
    }
  }
  return set
}
interface Ground { own: string; off: string; plain: RegExp }
const BACKGROUND: Ground = { own: '48', off: '49', plain: /^(?:4[0-7]|10[0-7])$/ }
const FOREGROUND: Ground = { own: '38', off: '39', plain: /^(?:3[0-7]|9[0-7])$/ }

/**
 * Claude Code's permission or question over a draft in its box (2.1.358, #6173): no row of the dialog is marked, keys go
 * into the box, and in its footer's place it says so (two rows at 40 columns), one row over the box, capped or not. That one
 * row is Claude Code's for its notices, the effort level or a hint, which cut the sentence to one row: what it says is not
 * asked, as wanting it blank left the permission told to nobody (#6218). By the sentence's words, each in a colour of Claude
 * Code's own, under a dialog of its own drawing ([underDialog]), over a box with words in it. A reply can say every word in a
 * code span's colour, but draws nothing at the pane's edge; the person's words are in the box. A pane drawn with no colours
 * (NO_COLOR) reads as no dialog.
 */
const OVER_DRAFT = 'Send or clear your message to answer · ctrl+s to stash'
/** An MCP server's form or URL to open ends it on one key more (#6222). */
const OVER_DRAFT_FORM = `${OVER_DRAFT} · esc to decline`
/** As a narrow pane cuts it, never shorter than this says it. */
const OVER_DRAFT_CUT = /^(Send or clear.*)…$/
function overDraft(capture: string): boolean {
  const raw = capture.split('\n'), box = claudeBox(raw)
  return !!box?.typed && (drawnOver(raw, box.top) || behindDraft(raw, box.top))
}
function drawnOver(raw: string[], top: number): boolean {
  const line = (index: number) => stripAnsi(raw[index]!).replace(/\u00a0/g, ' ')
  const footer: number[] = []
  for (let index = top - 2; index >= 0 && footer.length < 3; index -= 1) {
    if (!/^ {2}\S/.test(line(index))) return false
    footer.unshift(index)
    const words = footer.map((row) => line(row).trim()).join(' '), cut = OVER_DRAFT_CUT.exec(words)
    if (words === OVER_DRAFT || words === OVER_DRAFT_FORM || (cut && OVER_DRAFT_FORM.startsWith(cut[1]!))) {
      return footer.every((row) => inColour(raw[row]!)) && underDialog(index, line)
    }
  }
  return false
}

/**
 * Whether the rows over [end] are a dialog's: the nearest one that begins at the pane's first column is a rule Claude Code
 * draws there, the dialog's own, a command's or the bottom of a cell's frame (2.1.209), or, in a pane too short for the dialog,
 * its ` ↑ 35 more lines` or ` ↓ 7 more lines` stands before any, set in by one. The words in a dialog begin after a space, and
 * a reply's rows after two under the `●` at the edge (2.1.358).
 */
function underDialog(end: number, line: (index: number) => string): boolean {
  for (let index = end - 1; index >= 0; index -= 1) {
    const row = line(index)
    if (/^ \S/.test(row) && SCROLLED_RE.test(row)) return true
    if (/^\S/.test(row)) return /^(?:[─▔╌]{6,}|╰─{6,}╯)\s*$/.test(row)
  }
  return false
}

/**
 * A plan to approve waits behind a draft (2.1.358, #6222): not drawn until the box is empty, one sentence over the notice row
 * says so, wrapped and never cut. By the whole sentence, each of its rows from the pane's first column, where no word of a reply
 * or of the person's stands. A mod's band may stand under it, from that column too, so the place alone says nothing; with all
 * that is under it, it takes half of the pane at most.
 */
const BEHIND_DRAFT = "Claude has a question for you. It shows once you send or clear what you're typing."
function behindDraft(raw: string[], top: number): boolean {
  const highest = Math.floor(raw.length / 2), rows = raw.slice(highest, top - 1).map((row) => stripAnsi(row).trimEnd())
  return rows.some((_, last) => {
    let words = ''
    for (let index = last; index >= 0 && /^\S/.test(rows[index]!) && words.length < BEHIND_DRAFT.length; index -= 1) {
      words = words ? `${rows[index]} ${words}` : rows[index]!
    }
    return words === BEHIND_DRAFT
  })
}

/** Whether every letter of [row] is drawn in a foreground colour. */
function inColour(row: string): boolean {
  let at = 0
  for (const match of row.matchAll(/\u001b\[[0-9;]*m/g)) {
    if (/\S/.test(row.slice(at, match.index)) && !colourAt(row.slice(0, at), FOREGROUND)) return false
    at = match.index + match[0].length
  }
  return !/\S/.test(row.slice(at)) || colourAt(row, FOREGROUND)
}

const plainLines = (capture: string): string[] => stripAnsi(capture).replace(/\u00a0/g, ' ').split('\n')
const belowBox = (lines: string[]): string[] => lines.slice(Math.max(claudeBoxBottom(lines), lines.findLastIndex(ruled)) + 1)

function takeover(capture: string): PaneTakeover | null {
  if (scrolledAway(capture)) return 'scrolled'
  if (overDraft(capture)) return 'draft'
  const lines = plainLines(capture)
  const bottom = lines.filter(line => line.trim()).slice(-3)
  // Below the prompt box's bottom rule, as kit/pane.ts reads Claude Code's other dialogs: with the box not found, under a
  // titled rule (`/rename`, task #2428) or on Windows under its `>` box, the trust question quoted in the transcript read
  // as the trust dialog open, and read from the `❯` row down, a draft quoting it did (#4820). With no box, a dialog is
  // drawn in its place under a rule of its own, the screen's last: read below it. Read from anywhere on the screen, a reply
  // quoting a waiting screen's lines read as that screen over the transcript view, the Rewind menu and a live permission
  // prompt, whose rows it then dropped (#5622).
  const below = belowBox(lines)
  // A row Claude Code wrapped is read whole: with the one or two rows under it, as 28 columns wrap them (#6250).
  // Of the last rows only: a dialog is no taller than the pane, and what stands there with no box found may be long.
  const rows = below.flatMap((line, index) => {
    const [next, last] = index < below.length - WRAPPED_REACH ? [] : [below[index + 1]?.trim(), below[index + 2]?.trim()]
    if (!line.trim() || !next) return [line]
    const two = `${line.trimEnd()} ${next}`
    return last ? [line, two, `${two} ${last}`] : [line, two]
  })
  const shown = (...patterns: RegExp[]) => patterns.every(pattern => rows.some(line => pattern.test(line)))
  const anyTwo = (own: RegExp[]) => own.filter(line => shown(line)).length >= 2
  // The transcript view and the history search first, by their own footer in the screen's last lines: the conversation
  // the view shows may quote any dialog's lines.
  if (bottom.some((line) => CLAUDE_TRANSCRIPT_FOOTER.test(line))) return 'transcript'
  if (bottom.some((line) => CLAUDE_HISTORY_SEARCH.test(line))) return 'search'
  // A permission prompt, by its own footer: the command or diff it shows under its rule is the agent's, and a heredoc
  // writing a waiting screen's lines read as that screen, its rows dropped (#5622). No waiting screen draws that footer.
  if (bottom.some((line) => CLAUDE_PERMISSION_FOOTER.test(line))) return null
  // Two screens mid-session whose bodies are someone else's words (2.1.351, #5622): a message another session sent, and an
  // MCP server's request. Read before the Rewind menu and every other dialog, so a body quoting any of their lines never
  // reads as it; before them, the held message read idle and both held every message as a hidden prompt.
  if (anyTwo(HELD_MESSAGE_LINES)) return 'held_message'
  if (anyTwo(MCP_INPUT_LINES)) return 'mcp_input'
  if (claudeRewindMenuOpen(capture)) return 'rewind'
  // Which account a resumed session goes on with (2.1.347, #5479): the person's to answer, with accounts on its rows.
  // Any two of its own lines: under 40 columns its title wraps, and a pane too short cuts it off, and either way the
  // shared parser read its rows as a question, the accounts on them.
  if (anyTwo(ACCOUNT_LINES)) return 'account'
  // Its two rows, the screen's last: the title and the lines over them are cut off in a pane too short.
  if (TRUST_ROWS.test(below.filter(line => line.trim()).slice(-TRUST_ROWS_REACH).join('\n'))) return 'trust'
  // Whether to trust the MCP servers of a `.mcp.json` the folder brings (one, or several to pick from; 2.1.310): its
  // highlighted `❯ Continue without using this MCP server` was read as a draft in the composer, and `harness wait`
  // waited on it as on an agent about to work (2026-10-26). It is the person's to answer, as the folder's trust is.
  if (shown(/New MCP servers? found in this project/i, /^\s*(?:❯\s*)?Continue without using this MCP server\s*$/)
    || shown(/new MCP servers found in this project/i, /Select any you wish to enable/i)) return 'trust'
  // Whether to load files a CLAUDE.md or .claude/rules imports from outside the folder (2.1.351, #5622): a third trust.
  if (anyTwo(IMPORTS_LINES)) return 'trust'
  if (shown(/^\s*Select login method:\s*$/, /^\s*(?:❯\s*)?1\. Claude account with subscription\b/)) return 'sign_in'
  // The text style, before that sign-in at a home's first start (#6257): the person sets Claude Code up from there.
  if (FIRST_RUN_FOOTER.test(below.join('\n')) && FIRST_RUN_ROWS.every(own => shown(own))) return 'sign_in'
  // Three screens at the launch that wait on the person (2.1.351, #5622), each by any two of its own lines, as the account
  // dialog is: the bypass warning held every message as a hidden prompt, the API key's was read as a permission prompt,
  // which the generic check further on would still read it as, and the fullscreen offer's bullet as a question.
  if (anyTwo(BYPASS_LINES)) return 'bypass'
  if (anyTwo(API_KEY_LINES)) return 'api_key'
  if (anyTwo(RENDERER_LINES)) return 'renderer'
  // Auto mode's safety check out of reach mid-turn, as through a gateway that does not pass it (2.1.351, #5622): it held
  // every message as a hidden prompt.
  if (anyTwo(AUTO_MODE_LINES)) return 'auto_mode'
  // Three no capture reached, read from source (2.1.351, #5622): managed settings to approve at the launch, a resume that
  // re-reads a long idle conversation at a cost to the usage limit, and a model that now runs on usage credits.
  if (anyTwo(ORG_SETTINGS_LINES)) return 'org_settings'
  if (anyTwo(RESUME_LINES) || anyTwo(RESUME_SUMMARY_LINES)) return 'resume'
  if (anyTwo(CREDITS_LINES)) return 'credits'
  // Auto mode's classifier billing notice, from source too (2.1.351, #5640): continuing turns on usage credits, the
  // person's to agree to, which `Stay in auto mode?` would not say. It held every message as a hidden prompt.
  if (anyTwo(BILLING_NOTICE_LINES)) return 'credits'
  return null
}
/** How far up from the screen's end a wrapped row is joined. */
const WRAPPED_REACH = 80
/** The folder's trust, by its No row and its Yes row right under it, then its footer, at the screen's end (#6250). The
 *  title and body have been in other words since 2.1.358, and it asks the same of a repository or worktree, of the home
 *  folder with either, of a folder whose settings an earlier Yes doesn't cover, and of one added to the session, at the
 *  launch (`--add-dir`) or by `/add-dir`. Neither row is numbered and nothing of a question's stands under them, so the
 *  agent's own question in the same words, its options' descriptions too, stays a question. The marker is `>` on Windows,
 *  and a narrow pane wraps a row. */
const TRUST_ROWS = new RegExp([
  /(?:^|\n)\s*(?:[❯>]\s*)?No, (?:exit|continue\s+without|start\s+without\s+it|leave\s+it\s+out)\b[^\n]*(?:\n[^\n]*){0,3}/,
  /\n\s*(?:[❯>]\s*)?Yes, (?:I\s+trust\s+this\s+(?:folder|repository)(?:\s+and\s+(?:its\s+repository|my\s+home\s+folder))?|trust\s+every\s+listed\s+worktree|add\s+it)/,
  /\s*(?:\n\s*enter\s+to\s+confirm\s+·\s+esc\s+to\s+\w+\s*|\n\s*press\s+\S+\s+again\b[^\n]*(?:\n[^\n]*)?)?$/,
].map(part => part.source).join(''), 'i')
/** The most rows it takes: at 28 columns and less, four of No, three of Yes and three of the footer. */
const TRUST_ROWS_REACH = 10
/** The account dialog's title, by its start, and its three rows no other dialog draws, numbered or not (#5479). */
const ACCOUNT_LINES = [
  /^\s*This session belongs\b/,
  /^\s*(?:❯\s*)?(?:\d+\.\s*)?Change login\s*$/,
  /^\s*(?:❯\s*)?(?:\d+\.\s*)?Copy to \S/,
  /^\s*(?:❯\s*)?(?:\d+\.\s*)?Continue, and don['’]t ask again\b/,
]
/** The first start's text styles: two rows whole at every width, over its own footer at the screen's end. `/theme` draws
 *  the rows in a session, over another. The marker is `>` on Windows, and the style in use has a `✔`. */
const FIRST_RUN_ROWS = [/^\s*(?:[❯>]\s*)?(?:✔\s*)?Dark mode\s*$/, /^\s*(?:[❯>]\s*)?(?:✔\s*)?Light mode\s*$/]
const FIRST_RUN_FOOTER = /\benter\s+to\s+continue\s+·\s+ctrl\+t\s+to\s+(?:disable|enable)\s+highlighting\s*$/
/** The waiting screens' own lines (2.1.351, #5622), title first: a title or body line by its start, a row whole, with or
 *  without its `❯` and number. `No, exit` and `Not now` are drawn by other screens too, so they never count. */
const row = (label: string) => new RegExp(`^\\s*(?:❯\\s*)?(?:\\d+\\.\\s*)?${label}\\s*$`)
/** `claude --dangerously-skip-permissions` the first time. */
const BYPASS_LINES = [
  /^\s*WARNING: Claude Code running in Bypass Permissions mode\b/,
  /^\s*By proceeding, you accept all responsibility\b/,
  row('Yes, I accept'),
]
/** An `ANTHROPIC_API_KEY` Claude Code has not been told to use or not. */
const API_KEY_LINES = [
  /^\s*Detected a custom API key in your environment\b/,
  /^\s*Do you want to use this API key\?/,
  row('No \\(recommended\\)'),
]
/** The offer of the fullscreen renderer. */
const RENDERER_LINES = [
  /^\s*Try the new fullscreen renderer\?/,
  row('Yes, try it'),
  /^\s*· Flicker-free output:/,
]
/** A message from another of the person's sessions, held because its permission mode differs. */
const HELD_MESSAGE_LINES = [
  /^\s*Held message from another session\b/,
  row('Deliver this message to Claude'),
  row('Deny — drop it and tell the sender it was declined'),
  /^\s*ctrl\+x a to always deliver\b/,
]
/** An MCP server's form, a URL it wants opened and its wait for the server after that, by the server's name in either
 *  quotes, the buttons wherever the caret is, and the footers of each. A bare `esc to cancel` never counts: the fake
 *  engine's numbered `!elicit` is a question (e2e/hookStatus.e2e.ts). */
const MCP_INPUT_LINES = [
  /^\s*MCP server [“"].*[”"] (?:requests your input|wants to open a URL|— waiting for\b)/,
  row('(?:Accept {2,}(?:❯ )?Decline|Reopen URL {2,}Skip confirmation)'),
  /^\s*↑\/↓ to navigate · (?:backspace to unset\b|esc to cancel\s*$)/,
  /^\s*←\/→ to switch · esc to cancel\b/,
]
/** Auto mode unable to reach its safety check. */
const AUTO_MODE_LINES = [
  /^\s*Auto mode can['’]t check actions in this session\b/,
  /^\s*enter to stay in auto mode\b/,
  /^\s*You can stay in auto mode and approve each action\b/,
]
/** Managed settings that changed since the person last approved them: from source, 2.1.351, 88099536-88099653. */
const ORG_SETTINGS_LINES = [
  /^\s*Managed settings require approval\b/,
  row('Yes, I trust these settings'),
  /^\s*Approving applies:/,
]
/** Resuming a conversation idle past its prompt cache, with what re-reading it costs: from source, 2.1.351,
 *  88100719-88100803. */
const RESUME_LINES = [
  /^\s*Continue this conversation\?/,
  /^\s*This conversation has been inactive for\b/,
  row('Compact, then continue'),
]
/** The same choice where a summary of the conversation was saved: from the strings of 2.1.351 and 2.1.358, both. */
const RESUME_SUMMARY_LINES = [
  row('Resume from summary \\(instant, recommended\\)'),
  row('Resume full session as-is'),
]
/** A model that now runs on usage credits, offered to switch: from source, 2.1.351, 87901923-87902019. The trial-ended
 *  menu's `Add funds to continue with usage credits` is no row of it: that menu is a question. */
const CREDITS_LINES = [
  /^\s*\S.* now runs on usage credits\. Switch models\?/,
  row('Continue with usage credits'),
  row('Stay on \\S.*'),
]
/** Auto mode switched to its billed built-in safety check: from source, 2.1.351, its title (86148919), its body's first
 *  line (86149185) and the usage credits it turns on (81947358). Never its footer, which is assumed. */
const BILLING_NOTICE_LINES = [
  /^\s*Auto mode switched to its built-in safety check\b/,
  /^\s*You can keep working\. The built-in check\b/,
  /^\s*By continuing, you agree to turn on usage credits\b/,
]
/** A CLAUDE.md importing files outside the folder. */
const IMPORTS_LINES = [
  /^\s*Allow external CLAUDE\.md file imports\?/,
  row('Yes, allow external imports'),
  row('No, disable external imports'),
]

/**
 * Claude Code's transcript view (ctrl+o): the prompt is hidden, and the footer row starts
 * `Showing detailed transcript · ctrl+o to toggle`, after `dialog waiting · ` when a dialog sits behind
 * it (2.1.289). It has no Enter, so a message typed there is lost. Esc, q or ctrl+c close it.
 */
const CLAUDE_TRANSCRIPT_FOOTER = /^\s*(?:dialog waiting · )?Showing detailed transcript\b/

/** Claude Code's prompt-history search (ctrl+r), under the prompt: `search prompts: <query>`, or
 *  `no matching prompt: <query>` (2.1.289). */
const CLAUDE_HISTORY_SEARCH = /^\s*(?:search prompts|no matching prompt): /

/** A permission prompt's footer: `Esc to cancel · Tab to amend · ctrl+e to explain` (2.1.232,
 *  lib/__fixtures__/permission-claude.txt), `tab to amend · esc to cancel` (2.1.351). */
const CLAUDE_PERMISSION_FOOTER = /^\s*(?:esc to cancel · )?tab to amend\b/i

const CLAUDE_REWIND_BODY = /^(?:Restore the code\b|Restore and fork\b|Confirm you want to restore\b|Nothing to rewind to\b)/

function claudeRewindMenuOpen(capture: string): boolean {
  const lines = stripAnsi(capture).replace(/\u00a0/g, ' ').split('\n').map((line) => line.trim())
  // The title, with its body a blank line under it, and no rule after it: the prompt the menu hides
  // comes back between two rules once it closes.
  return lines.some((line, index) => line === 'Rewind'
    && lines.slice(index + 1, index + 4).some((next) => CLAUDE_REWIND_BODY.test(next))
    && !lines.slice(index + 1).some((next) => /[─━]{8,}/u.test(next)))
}
