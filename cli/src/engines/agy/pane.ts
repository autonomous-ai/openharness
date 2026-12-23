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
 * idle is agy's `? for shortcuts` under it, which it takes away for a draft, a list, a turn and a queued message.
 */
const RULE = /^─{8,}$/
const HINT = /^\? for shortcuts(?:\s|$)/
const REWIND_HINT = /^ {2}press esc again to rewind$/
/** A background task's row, in a tray of its own under the box, closed by one more rule; `>` when it is picked. */
const TASK = /^[> ] ● \[\d\d:\d\d:\d\d\] .*\brunning$/
/** The keys of a list or a dialog of agy's own. A picker's are headed `Keyboard:`. */
const KEYS = /^\s*(?:Keyboard: )?↑\/↓ Navigate\b/
const LIST_KEYS = /^\s*↑\/↓ Navigate\b/
/** A row of a list, `>` on the one picked: never at the edge, as a dialog's words are. */
const LIST_ROW = /^(?:> |  )/

interface Box { shell: boolean; text: string; placeholder: boolean; tasks: string[]; footer: string; list: boolean }

export function readAgyPane(capture: string): { pane: PaneInspection; composer: ComposerState; activity: ScreenReading['activity'] } {
  const { lines, raw } = screenLines(capture)
  const box = liveBox(lines, raw)
  if (!box) return { pane: { idle: false, plan: false, dialog: dialogOpen(lines), draft: false }, composer: 'absent', activity: null }
  const hinted = HINT.test(box.footer)
  const draft = box.shell || (box.text !== '' && !(hinted && box.placeholder))
  return {
    pane: { idle: hinted && !draft, plan: false, dialog: false, draft },
    // Shell mode's box is no composer: a message typed there would run as a command.
    composer: box.list ? 'popup' : box.shell ? 'absent' : 'ready',
    activity: box.tasks.length ? { label: 'background task', indicator: box.tasks.join(' ') } : null,
  }
}

/** The last box on screen with only its own rows under it, or null: a dialog drawn there, or a shell's prompt once agy has
 *  ended, leaves a box that nothing may be typed into. */
function liveBox(lines: string[], raw: string[]): Box | null {
  for (let top = lines.length - 3; top >= 0; top--) {
    if (!RULE.test(lines[top]) || !/^[>!](?: |$)/.test(lines[top + 1]) || TASK.test(lines[top + 1])) continue
    const bottom = lines.findIndex((line, index) => index > top + 1 && line !== '' && !line.startsWith('  '))
    if (bottom < 0 || lines[bottom] !== lines[top]) continue
    const text = [lines[top + 1].slice(1), ...lines.slice(top + 2, bottom)].join('\n').trim()
    const under = lines.slice(bottom + 1).filter(Boolean)
    if (REWIND_HINT.test(under[0] ?? '')) under.shift()
    const tasks: string[] = []
    while (TASK.test(under[0] ?? '')) tasks.push(under.shift()!.slice(2))
    if (tasks.length && under.shift() !== lines[top]) return null
    // An open `/` or `@` list ends on its keys, over the footer.
    const keys = under.findIndex((row) => LIST_KEYS.test(row))
    const list = /(?:^|\s)[/@]/.test(text) && keys >= 0 && keys >= under.length - 2 && under.slice(0, keys).every((row) => LIST_ROW.test(row))
    // The footer is one row, whatever it says: a person can put a status line of their own there.
    if (!list && (under.length > 1 || KEYS.test(under[0] ?? '') || under[0]?.startsWith('>'))) return null
    return { shell: lines[top + 1].startsWith('!'), text, placeholder: allColoured(raw.slice(top + 1, bottom)), tasks, footer: under.at(-1) ?? '', list }
  }
  return null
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
