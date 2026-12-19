import { localOffsetMin } from './dialClock.js'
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
 * Pure: no daemon state and no clock of its own. The devices make it a Needs you card the person picks a row on.
 */

export type MenuKey = 'stop' | 'wait' | 'upgrade'
export const isMenuKey = (key: unknown): key is MenuKey => key === 'stop' || key === 'wait' || key === 'upgrade'
/** The menu as read: each row's label in the pane's own words, as the core types a row only when the pane reads the same
 *  again (lib/questionController.ts), and the wait row's reset, an epoch in ms, when it names one that reads. */
export interface LimitMenu { labels: Record<MenuKey, string>; resets?: number }
export interface MenuOpt { key: MenuKey; label: string }

/** The lines a pick leaves on the card. Each fits the Pro's 600 px. */
export const MENU_LINES = {
  upgrade: 'Upgrade on your computer.',
  closed: 'Not sent: the menu closed on your computer.',
} as const

const QUESTION = /^What do you want to do\?$/
// The first and last rows tell the menu: another dialog's question may be the same words, and the middle row carries a
// time that changes. A wrapped row reaches here with its lines joined, so spaces are read as any run of white space.
const STOP = /^Stop and wait for (?:the )?limit to reset\b/i
const UPGRADE = /^Upgrade your plan\b/i
/** The answer that closes the menu: its question, and how its first row begins in each wording. With no request id the core
 *  types it only into a dialog of this very question (lib/questionController.ts). */
export const LIMIT_MENU_STOP: Readonly<Record<string, string>> = { 'What do you want to do?': 'Stop and wait for' }
const WAIT = /^Wait here, then continue\b/i
/** The answer that has Claude Code wait there and go on by itself: the second of the menu's [rows], as they were read. Null: they
 *  are no such menu's. It names every row, so the core types it only where the pane shows those very ones. By that row's
 *  beginning alone, it would be typed into an agent's own question of the same words that takes any text. */
export function limitMenuWait(rows: readonly string[]) {
  const q = 'What do you want to do?', labels = limitMenu({ q, options: rows }, 0)?.labels
  if (!labels || !WAIT.test(plain(labels.wait))) return null
  return { answers: { [q]: labels.wait }, expectedQuestions: [{ key: q, q, options: [...rows], multi: false }] }
}
const WAIT_AT = /\bcontinue automatically at (.+?)\.?$/i

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The menu, or null for any other question: exactly three rows, the first to stop and the last to upgrade. */
export function limitMenu(question: { q: string; options: readonly string[] }, now: number,
  offsetMin: (atMs: number) => number = localOffsetMin): LimitMenu | null {
  const { options } = question
  if (!QUESTION.test(plain(question.q)) || options.length !== 3) return null
  const [stop, wait, upgrade] = options as [string, string, string]
  if (!STOP.test(plain(stop)) || !UPGRADE.test(plain(upgrade))) return null
  const labels = { stop, wait, upgrade }
  const when = WAIT_AT.exec(plain(wait))?.[1]
  // The row names the reset Claude Code's error line above it names, in its words (`Dec 17 at 3:50pm`): read as that line,
  // it is the reset the quota row and the dial's clock name (#5343).
  const resets = when === undefined ? undefined : quotaStop(`You've hit your limit · resets ${when}`, now, offsetMin)?.resets
  return resets === undefined ? { labels } : { labels, resets }
}

/** The card's choices, short to fit the Pro, and its line: the quota row's, which it stands for. */
export function menuCard(menu: LimitMenu, now: number, clock: { h24: boolean; offsetMin(atMs: number): number }):
  { opts: MenuOpt[]; line: string } {
  const wait = menu.resets === undefined ? 'Wait, then continue' : `Wait, then continue at ${resetWhen(menu.resets, now, clock)}`
  return {
    opts: [{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: wait }, { key: 'upgrade', label: 'Upgrade' }],
    line: quotaLine({ kind: 'usage', ...(menu.resets !== undefined && { resets: menu.resets }) }, now, clock),
  }
}
