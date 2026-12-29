import { dialText } from '../cable/dialText.js'
import { resetWhen, SAID_GROWS, timesSaid, type SaidTime } from '../cable/quotaStop.js'
import { roundDrawable } from '../cable/roundGlyphs.js'
import type { AccountEngine, AccountState, SwitchWhy } from './types.js'

/**
 * What a dial says of an agent at its account's limit, and the buttons it offers (#5661): the Desktop's own words
 * (desktop/lib/accounts/account_lines.dart), within a dial's lines and with no full stop. Pure, with no clock of its own.
 * The row carries these parts and not the words, so a dial of another computer says each time in its own computer's clock.
 */

/** Bytes of a line: the Pro's card has two lines of 600 px for it. */
export const LINE_MAX = 88
/** Bytes of a button's label as every dial keeps it (the firmware's CABLE_NOTIF_OPT_MAX, with its end 42). */
export const LABEL_MAX = 41

const ENGINES: Record<AccountEngine, string> = { claude: 'Claude Code', codex: 'Codex' }
/** As its accounts are called. */
const ACCOUNTS: Record<AccountEngine, string> = { claude: 'Claude', codex: 'Codex' }

/** [from] and [to] are the accounts' names, [computer] the agent's own: none of them where it is not known. */
export interface ChoiceParts extends Pick<AccountState, 'show' | 'why' | 'resetsAt' | 'commands' | 'paused'> {
  engine: AccountEngine
  from?: string
  to?: string
  computer: string
}
/** Claude Code's own limit menu, open in the agent's pane: `resets` is the time it waits for, where it says one. */
export interface ChoiceMenu { resets?: number }
/** [times]: those the line and the labels say. */
export interface ChoiceWords { line: string; opts: { key: 'stop' | 'wait'; label: string }[]; times: SaidTime[] }
/** A switch would only be refused again, may have been made, or goes to one the person keeps out of every next. */
const NO_SWITCH: ReadonlySet<SwitchWhy> = new Set(['signed_out', 'no_room', 'other_copy', 'history_apart', 'unsure', 'paused', 'home_unknown', 'login_expired'])
type Clock = Parameters<typeof resetWhen>[2]

/** Null: nothing to ask. A switch under way needs nobody, and a stopped agent has a row of its own. */
export function choiceWords(parts: ChoiceParts, now: number, clock: Clock, menu?: ChoiceMenu): ChoiceWords | null {
  const { engine, show, why, commands = 0 } = parts
  if (show !== 'choice' && show !== 'none' && show !== 'refused' || why === 'stopped') return null
  const from = said(parts.from), to = said(parts.to), computer = said(parts.computer)
  const when = (at: number): string => resetWhen(at, now, clock)
  const resets = parts.resetsAt === undefined ? '' : when(parts.resetsAt)
  const until = resets && ` (resets ${resets})`
  // Shorter than the app's, so that the Pro's two lines have it whole.
  const ending = commands > 0 ? `${commands} command${commands === 1 ? '' : 's'} will stop` : ''
  const limit = (name: string): string => `${name || 'This account'} hit its limit${until}`
  const signIn = (name: string): string => `Sign in${name && ` to ${name}`}${computer && ` on ${computer}`}`
  const refused: Record<Exclude<SwitchWhy, 'stopped'>, (from: string, to: string) => string> = {
    draft: () => 'Send or clear your text first',
    commands: (from) => `${limit(from)} · ${ending}`,
    other_copy: (_, to) => `${to || 'The other account'} already has another copy of this conversation`,
    two_panes: () => 'This conversation is open somewhere else · Close it first',
    signed_out: (_, to) => signIn(to),
    busy: () => "The agent is still working · Try when it's done",
    asks: () => 'The agent is asking you something · Answer it first',
    waited: () => "Its turn didn't end in 30 minutes · Try again",
    disk: () => 'Not enough disk space to switch',
    went_back: (from, to) => `${to || 'The other account'} did not start · Still on ${from || 'this account'}`,
    no_room: (from, to) => `${limit(to || 'The other account')} · Still on ${from || 'this account'}`,
    unsure: (_, to) => `Couldn't switch${to && ` to ${to}`} · Check the agent`,
    lab_refused: (_, to) => `${ENGINES[engine]} can't continue this conversation on ${to || 'the other account'}`,
    history_apart: (from, to) => `${to || 'The other account'} keeps its own history · Still on ${from || 'this account'}`,
    not_ready: () => "Couldn't switch just now · Try again",
    home_unknown: () => "Can't tell which account this agent is on",
    paused: (_, to) => `${to || 'The other account'} is paused`,
    // Its login no longer works here (#6030): the same as one signed out.
    login_expired: (_, to) => signIn(to),
  }
  const line = show === 'refused' ? refused[why ?? 'unsure']
    : show === 'none' && parts.paused ? (from: string) => `${limit(from)} · Others are paused`
    : show === 'none' ? (_: string, to: string) => `Every ${ACCOUNTS[engine]} account hit its limit${resets && ` · ${to ? `${to} resets` : 'first reset'} ${resets}`}`
      : (from: string, to: string) => [limit(to || why ? from : ENGINES[engine]), why === 'signed_out' ? signIn(to) : ending].filter(Boolean).join(' · ')

  const label = (text: string): string => dialText(text, LABEL_MAX)
  const wait = { key: 'wait' as const, label: !menu ? 'Not now' : label(menu.resets === undefined ? 'Wait' : `Wait till ${when(menu.resets)}`) }
  // A press goes to the account its button names, so one without a name has none.
  const goes = to && show !== 'none' && !(why && NO_SWITCH.has(why))
  return {
    line: fitted(line, from, to, resets),
    times: timesSaid([parts.resetsAt, menu?.resets], now, clock),
    opts: why === 'lab_refused' ? [{ key: 'stop', label: label(`Go back${from && ` to ${from}`}`) }]
      : goes ? [{ key: 'stop', label: label(`Switch to ${to}`) }, wait] : [wait],
  }
}

/** A name as any dial draws it: the round one refuses a whole question over one letter it cannot. */
const said = (name = ''): string => roundDrawable(dialText(name, LINE_MAX))

/** The line within LINE_MAX, also as another computer's clock says its time [resets], the longer name cut a letter at a
 *  time: what it says beside the names is never cut. */
function fitted(line: (from: string, to: string) => string, from: string, to: string, resets: string): string {
  const names = [[...from], [...to]]
  const text = (): string => line(names[0]!.join('').trimEnd(), names[1]!.join('').trimEnd())
  const fits = (said: string): boolean => Buffer.byteLength(said, 'utf8') + (resets && said.includes(resets) ? SAID_GROWS : 0) <= LINE_MAX
  while (!fits(text())) {
    const longer = names[0]!.length >= names[1]!.length ? names[0]! : names[1]!
    if (longer.length <= 1) break
    longer.pop()
  }
  return dialText(text(), LINE_MAX)
}
