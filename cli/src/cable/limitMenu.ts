import { localOffsetMin } from './dialClock.js'
import { dialText } from './dialText.js'
import { quotaLine, quotaStop, resetWhen } from './quotaStop.js'

/**
 * Claude Code's own menu after a turn that ended on a usage limit (#5326), read from the pane question the core announces
 * as the turn ends (#5324's captures: `engines/claude/__fixtures__/usage-limit-menu-2.1.346-*.txt`):
 *
 *   What do you want to do?
 *   ❯ 1. Stop and wait for limit to reset
 *     2. Wait here, then continue automatically at Dec 17 at 3:50pm
 *     3. Upgrade your plan
 *
 * Its first two rows are always these; what comes after them is the account's (#6018). Seen drawn: `Upgrade your plan`
 * (2.1.346, 2.1.351), `Switch to usage credits` (#6018's pane) and `Add funds to continue with usage credits`
 * (`usage-limit-menu-funds-2.1.357-*`). So the menu is known by its question and its first two rows alone, with up to six
 * more rows after them, as Claude Code 2.1.357's binary names six other choices.
 *
 * Pure: no daemon state and no clock of its own. The devices make it a Needs you card the person picks a row on.
 */

/** A pick on the menu's card. `upgrade` is the card's last choice, whatever the menu's rows after its first two say: the
 *  one key a released dial knows for it (firmware needs.c `ht_need_keys`: stop, wait, upgrade; an unknown key loses the
 *  card all its choices), and done on the computer alone. */
export type MenuKey = 'stop' | 'wait' | 'upgrade'
export const isMenuKey = (key: unknown): key is MenuKey => key === 'stop' || key === 'wait' || key === 'upgrade'
/** The menu as read: its first two rows' labels in the pane's own words, as the core types a row only when the pane reads
 *  the same again (lib/questionController.ts), the rows after them, and the wait row's reset, an epoch in ms, when it names
 *  one that reads. */
export interface LimitMenu { labels: { stop: string; wait: string }; others: string[]; resets?: number }
export interface MenuOpt { key: MenuKey; label: string }

/** The lines a pick leaves on the card. Each fits the Pro's 600 px. The last choice spends nothing from the dial: what it
 *  offers (a plan, usage credits, funds) is chosen on the computer. */
export const MENU_LINES = {
  upgrade: 'Choose on your computer.',
  closed: 'Not sent: the menu closed on your computer.',
} as const

const QUESTION = /^What do you want to do\?$/
// The first two rows tell the menu: another dialog's question may be the same words, and the second carries a time that
// changes. A wrapped row reaches here with its lines joined, so spaces are read as any run of white space.
const STOP = /^Stop and wait for (?:the )?limit to reset\b/i
const WAIT = /^Wait here, then continue\b/i
/** Stop, wait and the six other choices Claude Code's binary names. */
const ROWS_MAX = 8
/** The answer that picks [key] of the menu's [rows], as they were read: its first has Claude Code stop, its second wait there
 *  and go on by itself. Null: they are no such menu's, or [key] is neither, as Harness never picks a row after them: each
 *  spends or asks for money, or changes the agent's model (#6018). It names every row, so the core types it only where the
 *  pane shows those very ones (lib/questionController.ts). By that row's beginning alone, it would be typed into an agent's
 *  own question of the same words. */
export function limitMenuAnswer(rows: readonly string[], key: 'stop' | 'wait') {
  const q = 'What do you want to do?', labels = limitMenu({ q, options: rows }, 0)?.labels
  if (!labels || (key !== 'stop' && key !== 'wait')) return null
  return { answers: { [q]: labels[key] }, expectedQuestions: [{ key: q, q, options: [...rows], multi: false }] }
}
const WAIT_AT = /\bcontinue automatically at (.+?)\.?$/i

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The menu, or null for any other question: its question, its first row to stop, its second to wait, and at most eight.
 *  One that takes typed text or several rows is an agent's own (AskUserQuestion always offers `Type something.`), in
 *  whatever words (#6018). */
export function limitMenu(question: { q: string; options: readonly string[]; multi?: unknown; canText?: unknown }, now: number,
  offsetMin: (atMs: number) => number = localOffsetMin): LimitMenu | null {
  const { options } = question
  if (question.multi === true || question.canText === true) return null
  if (!QUESTION.test(plain(question.q)) || options.length < 2 || options.length > ROWS_MAX) return null
  const [stop, wait, ...others] = options as [string, string, ...string[]]
  if (!STOP.test(plain(stop)) || !WAIT.test(plain(wait))) return null
  const when = WAIT_AT.exec(plain(wait))?.[1]
  // The row names the reset Claude Code's error line above it names, in its words (`Dec 17 at 3:50pm`): read as that line,
  // it is the reset the quota row and the dial's clock name (#5343).
  const resets = when === undefined ? undefined : quotaStop(`You've hit your limit · resets ${when}`, now, offsetMin)?.resets
  const menu = { labels: { stop, wait }, others }
  return resets === undefined ? menu : { ...menu, resets }
}

/** Whether [answers] to [questions], as a dial was shown them, pick a row of the menu after its first two. A dial that picks
 *  no menu's row (the round dial) reads the menu as the question it is, every row in it, and Harness never types one of
 *  those rows for it: on the credits form, that row spends (#6018). */
export function picksPastLimitMenu(questions: unknown, answers: Readonly<Record<string, string>>): boolean {
  return Array.isArray(questions) && questions.some((asked: unknown) => {
    const { key, q, options, multi, canText } = (asked ?? {}) as Record<string, unknown>
    if (typeof key !== 'string' || typeof q !== 'string' || !Array.isArray(options) || !options.every((o) => typeof o === 'string')) return false
    const labels = limitMenu({ q, options, multi, canText }, 0)?.labels, answer = answers[key]
    return labels !== undefined && answer !== undefined && answer !== labels.stop && answer !== labels.wait
  })
}

/** A choice's label a dial keeps (firmware HT_NEED_LABEL; noticeFrames.ts `ROW_LABEL_MAX_BYTES`, which imports this file). */
const LABEL_MAX_BYTES = 41
/** The rows seen drawn, in the card's short words. */
const SHORT: Array<[RegExp, string]> = [
  [/^Upgrade your plan\b/i, 'Upgrade'],
  [/^Switch to usage credits\b/i, 'Use credits'],
  [/^Add funds\b/i, 'Add funds'],
]
/** The card's last choice: what the one row after the first two says, short to fit the Pro, or one for several. */
function otherLabel(others: readonly string[]): string {
  const row = others.length === 1 ? plain(others[0]!) : ''
  const own = SHORT.find(([form]) => form.test(row))?.[1] ?? row
  return own !== '' && dialText(own, LABEL_MAX_BYTES) === own ? own : 'Other choices'
}

/** The card's choices, short to fit the Pro, and its line: the quota row's, which it stands for. */
export function menuCard(menu: LimitMenu, now: number, clock: { h24: boolean; offsetMin(atMs: number): number }):
  { opts: MenuOpt[]; line: string } {
  const wait = menu.resets === undefined ? 'Wait, then continue' : `Wait, then continue at ${resetWhen(menu.resets, now, clock)}`
  return {
    opts: [{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: wait },
      ...menu.others.length ? [{ key: 'upgrade' as const, label: otherLabel(menu.others) }] : []],
    line: quotaLine({ kind: 'usage', ...(menu.resets !== undefined && { resets: menu.resets }) }, now, clock),
  }
}
