import type { ComposerState, PaneInspection, ScreenReading } from '../facets/screen.js'
import { screenLines } from '../kit/composer.js'

/**
 * agy's pane, read by its own box (1.6.3, `__fixtures__/`): `>` at the screen's edge between two rules as wide as each
 * other, a draft's further rows indented under it.
 *
 *     ──────────────────────────────
 *     >
 *     ──────────────────────────────
 *     ? for shortcuts      Gemini 4 Neon · high
 *
 * The `>` alone says nothing: a sent message is drawn with it under a shorter rule, and so is the row picked in a
 * question, a dialog or a list. Nor does an empty box: agy's stays empty with a message queued behind a turn. What says
 * idle is agy's `? for shortcuts` right under it, which it takes away for a draft, a list, a turn, a queued message and at
 * its end, when the box itself stays above the shell's prompt. The person's own status line is drawn under that row, or in
 * place of it: there an empty box can't be told from one an ended agy left, so it is not idle.
 *
 * Idle needs that hint; typing needs only the box. In a turn agy queues what is entered, one row a message right over the
 * box, and reads it when the turn ends, or at its next step once the key its last row names is pressed:
 *
 *     ▸ wait for the deploy (alt+m to send immediately)
 */
export const RULE = /^─{8,}$/
/** The box's bottom rule with the context used in it, an opt-in setting: ` ctx 0% ──`. */
const USAGE_RULE = /^─+ ?ctx [^─]+─*$/
const HINT = /^\? for shortcuts(?:\s|$)/
const REWIND_HINT = /^ {2}press esc again to rewind$/
/** The row of a background task or a sub-agent when it is picked, in a tray under the box: `>` right under a rule, but no box. */
const PICKED_IN_TRAY = /^> ● (?:\[\d\d:\d\d:\d\d\] .*\brunning$|Agent\()/
/** What the tray says still runs, its two columns taken off: a command, a timer or a daemon command, and a sub-agent that
 *  waits for its own, by the words agy ends its row with. A sub-agent at work has its model's own summary there: one that ends
 *  in exactly those words can't be told from agy's, and is taken for a wait, as only the word shown for the agent depends on it. */
const RUNNING_ROW = /^● \[\d\d:\d\d:\d\d\] .* running$/
const WAITING_HELPER = /^● Agent\(.* {2}Waiting for (\d{1,3}) background tasks? · [\dhms ]+$/
/** The keys of a list or a dialog of agy's own. A picker's are headed `Keyboard:`. */
const KEYS = /^\s*(?:Keyboard: )?↑\/↓ Navigate\b/
const LIST_KEYS = /^\s*↑\/↓ Navigate\b/
/** A row of a list or of the tray, `>` on the one picked: never at the edge, as a dialog's words are. */
const LIST_ROW = /^(?:> |  )/
/** agy's own row under its box, always the first there. */
const OWN_ROW = /^(?:\? for shortcuts|esc to cancel)(?:\s|$)/
/** agy's own row under an empty box while a turn runs, the second with messages queued. A narrow pane cuts its end. */
const WORKING_ROW = /^(?:esc to cancel(?:\s|$)| {2}Press up to edit queued)/
/** A queued message's row: of one with more, its first line and `...`. */
const QUEUED = /^▸(?: |$)/
const QUEUE_KEY = / \((\S+) to send immediately\)$/
/** Under a queued message whose key was pressed, until the agent reads it. */
const SENDING = /^ {2}⎿ {2}Sending to agent\.\.\.$/
/** agy's spinner, drawn over its box while a turn runs, at the edge as no answer's row is. */
const SPINNER = /^[\u2800-\u28ff] /
/** What agy draws over its queue: the spinner's row, and a tip under it. */
const OVER_QUEUE = /^(?:[\u2800-\u28ff]|└) /
/** agy's own first row in a box too short for its text: the count of the rows over those it shows. */
const ROWS_ABOVE = /^> ↑ (\d+) more lines$/
/** The most rows read as a footer: agy's own, and a status line of the person's. */
const FOOTER_ROWS = 5

/** One row of agy's queue: its text as drawn, cut or whole, and the key its hint names (`alt+m`), null when it names none. */
export interface AgyQueued { text: string; key: string | null }
/** agy's box: its own text, trimmed, '' when it is empty or shows agy's placeholder, and the messages that wait over it, null
 *  when what waits can't be told. */
export interface AgyBox { text: string; queue: AgyQueued[] | null; tall?: AgyTall }
/** A box too short for its text: how many rows are over the last ones it shows, as agy counts them, and how wide the box is. */
export interface AgyTall { above: number; rows: string[]; columns: number }
/** `top`: the row of its top rule. `text`: '' for agy's placeholder. */
interface Box { top: number; bottom: number; shell: boolean; text: string; tall?: AgyTall; tray: string[]; footer: string; list: boolean }

/** [background]: what runs on with no turn at work ([leftRunning]). [waiting]: messages wait in its queue. [turn]: whether a
 *  turn is drawn at work, whatever the box holds; none with no box on screen. */
export function readAgyPane(capture: string): { pane: PaneInspection; composer: ComposerState; activity: ScreenReading['activity']; working: boolean; background?: number; waiting?: true; turn?: ScreenReading['turn'] } {
  const { lines, raw } = screenLines(capture)
  const box = liveBox(lines, raw)
  if (!box) return { pane: { idle: false, plan: false, dialog: dialogOpen(lines), draft: false }, composer: 'absent', activity: null, working: false }
  const draft = box.shell || box.text !== ''
  const background = leftRunning(lines, box)
  // Under an open list its `esc to cancel` closes the list, in a turn or not.
  const idle = HINT.test(box.footer) && !draft
  const drawn = (WORKING_ROW.test(box.footer) && !box.list && !box.shell) || spins(lines, box)
  return {
    pane: { idle, plan: false, dialog: false, draft },
    // Shell mode's box is no composer: a message typed there would run as a command.
    composer: box.list ? 'popup' : box.shell ? 'absent' : 'ready',
    activity: box.tray.length ? { label: 'background task', indicator: box.tray.join(' ') } : null,
    working: !draft && WORKING_ROW.test(box.footer),
    ...(background > 0 && { background }),
    // One being sent too: until the agent reads it, a Stop puts it back in the box.
    ...(drawn && over(lines, box).some((row) => QUEUED.test(row)) && { waiting: true as const }),
    turn: { drawn, ...(!drawn && (box.tray.some((row) => row.startsWith('● Agent(')) ? { agents: true as const } : idle && { empty: true as const })) },
  }
}

/** agy's spinner right over its box: a turn at work, also where a status line of the person's takes the place of its own row. */
function spins(lines: string[], box: Box): boolean {
  return over(lines, box).some((row) => SPINNER.test(row))
}

/** The rows right over its box, down from the last blank one. */
function over(lines: string[], box: Box): string[] {
  const above = lines.slice(0, box.top)
  return above.slice(above.lastIndexOf('') + 1)
}

/** How many commands the tray says run on after the turn, a waiting sub-agent's among them (#6127). 0 too where that can't
 *  be said: a turn at work, by agy's own row or, with a status line of the person's in its place, by its spinner; or a row
 *  that is neither, a sub-agent at work among them. Nor is a folded tray counted: past 4 rows, 2 in a short pane, agy ends it
 *  `↓ 7 more`, and what is folded may be a sub-agent at work. */
function leftRunning(lines: string[], box: Box): number {
  if (WORKING_ROW.test(box.footer) || spins(lines, box)) return 0
  const counts = box.tray.map((row) => RUNNING_ROW.test(row) ? 1 : Number(WAITING_HELPER.exec(row)?.[1] ?? 0))
  return counts.includes(0) ? 0 : counts.reduce((sum, count) => sum + count, 0)
}

/** agy's box and its queue, or null: no box on screen, or shell mode's, where a message would run as a command. */
export function agyBox(capture: string): AgyBox | null {
  const { lines, raw } = screenLines(capture)
  const box = liveBox(lines, raw)
  return box && !box.shell ? { text: box.text, queue: queued(lines.slice(0, box.top)), tall: box.tall } : null
}

/** The rows of words typed in agy's box as it draws them, each without the marker or the indent before it; null with no such box, one
 *  too short for them, or its words drawn as a hint, which reads like them. */
export function typedRows(capture: string): string[] | null {
  const { lines, raw } = screenLines(capture)
  const box = liveBox(lines, raw)
  if (!box || box.shell || box.tall || allColoured(raw.slice(box.top + 1, box.bottom))) return null
  return lines.slice(box.top + 1, box.bottom).map((row) => row.slice(2))
}

/** The messages that wait at the end of [above], the rows over the box: down from what agy draws over them. A queue taken for one
 *  message alone, when another waits in it, would have the key send the person's own words early. So a row of any other shape
 *  counts as one more, with no key; and with neither agy's spinner nor its tip over it, null: a pane too short for all agy draws
 *  shows the end of it alone, and the queue's first rows may be off its top. */
function queued(above: string[]): AgyQueued[] | null {
  const block = above.slice(above.lastIndexOf('') + 1)
  const first = block.findIndex((row) => QUEUED.test(row))
  if (first < 0) return []
  const over = block.slice(0, first).findLastIndex((row) => OVER_QUEUE.test(row))
  if (over < 0) return null
  const rows = block.slice(over + 1)
  const sent = (index: number) => QUEUED.test(rows[index] ?? '') && SENDING.test(rows[index + 1] ?? '')
  return rows.flatMap((row, index) => {
    if (sent(index) || sent(index - 1)) return []
    if (!QUEUED.test(row)) return [{ text: row.trim(), key: null }]
    return [{ text: row.slice(1).replace(QUEUE_KEY, '').trim(), key: QUEUE_KEY.exec(row)?.[1] ?? null }]
  })
}

/** The last box on screen with only its own rows under it, or null: over a dialog, or what agy says as it ends, it is a box
 *  that nothing may be typed into. Over a shell's prompt alone it is a box: whether agy still runs is asked before the screen
 *  is read (core/input.ts). */
export function liveBox(lines: string[], raw: string[]): Box | null {
  for (let top = lines.length - 3; top >= 0; top--) {
    if (!RULE.test(lines[top]) || !/^[>!](?: |$)/.test(lines[top + 1]) || PICKED_IN_TRAY.test(lines[top + 1])) continue
    const closes = (row: string) => row === lines[top] || USAGE_RULE.test(row)
    const bottom = lines.findIndex((line, index) => index > top + 1 && line !== '' && !line.startsWith('  '))
    if (bottom < 0 || !closes(lines[bottom])) continue
    const typed = [lines[top + 1].slice(1), ...lines.slice(top + 2, bottom)].join('\n').trim()
    const under = lines.slice(bottom + 1)
    if (REWIND_HINT.test(under[0] ?? '')) under.shift()
    // What runs behind the conversation, a task or a sub-agent, is in a tray, closed by one more rule.
    const trayEnd = under.findIndex((row) => !LIST_ROW.test(row))
    const tray = trayEnd > 0 && closes(under[trayEnd]) ? under.splice(0, trayEnd + 1).slice(0, -1).map((row) => row.slice(2)) : []
    // An open `/` or `@` list ends on its keys, over the footer.
    const keys = under.findIndex((row) => LIST_KEYS.test(row))
    const list = /(?:^|\s)[/@]/.test(typed) && keys >= 0 && under.slice(0, keys).every((row) => row === '' || LIST_ROW.test(row))
    const footer = list ? under.slice(keys + 1) : under
    if (!isFooter(footer)) return null
    const text = HINT.test(footer[0] ?? '') && allColoured(raw.slice(top + 1, bottom)) ? '' : typed
    // A person can write that row too, but agy alone draws it in a colour.
    const above = allColoured([raw[top + 1]]) ? ROWS_ABOVE.exec(lines[top + 1]) : null
    const tall = above ? { above: Number(above[1]), rows: lines.slice(top + 2, bottom).map((row) => row.slice(2)), columns: lines[top].length } : undefined
    return { top, bottom, shell: lines[top + 1].startsWith('!'), text, tall, tray, footer: footer[0] ?? '', list }
  }
  return null
}

/** Whether [rows], all that is under a box or a dialog's keys, can be its footer: one unbroken block, whatever the person's own rows in it say,
 *  with nothing of a dialog, a list or a box in it. */
export function isFooter(rows: string[]): boolean {
  return rows.length <= FOOTER_ROWS && rows.every((row, index) => row !== '' && !row.startsWith('>') && !RULE.test(row) && !USAGE_RULE.test(row)
    && !KEYS.test(row) && !(index > 0 && OWN_ROW.test(row)))
}

/** Whether a dialog of agy's own waits on the person: its keys, with nothing under them but its indented rows and agy's
 *  footer. A shell's prompt is drawn at the edge. */
function dialogOpen(lines: string[]): boolean {
  const keys = lines.findLastIndex((line) => KEYS.test(line))
  return keys >= 0 && lines.slice(keys + 1).every((line) => line === '' || /^(?:\s|esc to cancel\b)/.test(line))
}

/** Whether all of the box's text is drawn in a colour of its own, as a placeholder is, whichever the theme gives it. What a
 *  person types is in the terminal's default, but for a command's name. */
function allColoured(rows: string[]): boolean {
  let coloured = false
  const text = rows.join('\n').split('>').slice(1).join('>')
  for (const [, sgr, words] of text.matchAll(/(?:\u001b\[([0-9;:]*)m)?([^\u001b]*)/g)) {
    if (sgr !== undefined) coloured = foreground(sgr.split(';'), coloured)
    if (words.trim() && !coloured) return false
  }
  return true
}

/** Whether a foreground colour is in force after an SGR. A colour's own numbers are never read as codes. */
function foreground(params: string[], coloured: boolean): boolean {
  for (let index = 0; index < params.length; index++) {
    const code = params[index].split(':')[0]
    if (code === '' || code === '0' || code === '39') coloured = false
    else if (/^(?:3[0-8]|9[0-7])$/.test(code)) coloured = true
    if (/^[345]8$/.test(params[index])) index += params[index + 1] === '5' ? 2 : params[index + 1] === '2' ? 4 : 0
  }
  return coloured
}
