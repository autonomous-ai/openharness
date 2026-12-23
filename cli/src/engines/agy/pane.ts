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
/** The box's bottom rule with the context used in it, an opt-in setting: `ctx 42%`. By agy's changelog, not a capture. */
const USAGE_RULE = /^─+ ?ctx [^─]+─*$/
const HINT = /^\? for shortcuts(?:\s|$)/
const REWIND_HINT = /^ {2}press esc again to rewind$/
/** A background task's row when it is picked, in a tray of its own under the box: `>` right under a rule, but no box. */
const PICKED_TASK = /^> ● \[\d\d:\d\d:\d\d\] .*\brunning$/
/** The keys of a list or a dialog of agy's own. A picker's are headed `Keyboard:`. */
const KEYS = /^\s*(?:Keyboard: )?↑\/↓ Navigate\b/
const LIST_KEYS = /^\s*↑\/↓ Navigate\b/
/** A row of a list or of the tray, `>` on the one picked: never at the edge, as a dialog's words are. */
const LIST_ROW = /^(?:> |  )/

interface Box { shell: boolean; text: string; placeholder: boolean; tray: string[]; footer: string; list: boolean }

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
    activity: box.tray.length ? { label: 'background task', indicator: box.tray.join(' ') } : null,
  }
}

/** The last box on screen with only its own rows under it, or null: a dialog drawn there, or a shell's prompt once agy has
 *  ended, leaves a box that nothing may be typed into. */
function liveBox(lines: string[], raw: string[]): Box | null {
  for (let top = lines.length - 3; top >= 0; top--) {
    if (!RULE.test(lines[top]) || !/^[>!](?: |$)/.test(lines[top + 1]) || PICKED_TASK.test(lines[top + 1])) continue
    const closes = (row: string) => row === lines[top] || USAGE_RULE.test(row)
    const bottom = lines.findIndex((line, index) => index > top + 1 && line !== '' && !line.startsWith('  '))
    if (bottom < 0 || !closes(lines[bottom])) continue
    const text = [lines[top + 1].slice(1), ...lines.slice(top + 2, bottom)].join('\n').trim()
    const under = lines.slice(bottom + 1).filter(Boolean)
    if (REWIND_HINT.test(under[0] ?? '')) under.shift()
    // What runs behind the conversation is in a tray, closed by one more rule: a task as captured, and by agy's changelog a
    // subagent or a swarm.
    const trayEnd = under.findIndex((row) => !LIST_ROW.test(row))
    const tray = trayEnd > 0 && closes(under[trayEnd]) ? under.splice(0, trayEnd + 1).slice(0, -1).map((row) => row.slice(2)) : []
    // An open `/` or `@` list ends on its keys, over the footer.
    const keys = under.findIndex((row) => LIST_KEYS.test(row))
    const list = /(?:^|\s)[/@]/.test(text) && keys >= 0 && keys >= under.length - 2 && under.slice(0, keys).every((row) => LIST_ROW.test(row))
    // The footer is one row, whatever it says: a person can put a status line of their own there.
    if (!list && (under.length > 1 || KEYS.test(under[0] ?? '') || under[0]?.startsWith('>'))) return null
    return { shell: lines[top + 1].startsWith('!'), text, placeholder: allColoured(raw.slice(top + 1, bottom)), tray, footer: under.at(-1) ?? '', list }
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
