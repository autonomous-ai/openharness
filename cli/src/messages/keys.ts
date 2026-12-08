/**
 * The keys a tab's leader presses in a teammate's pane with `harness keys` (docs/plans/2026-12-08-leader-sends-keys-design.md):
 * which keys, how many, how often, and the words each refusal says. Keys only, never text: Enter for a held message, Esc
 * for a popup, one digit for a dialog's option, an arrow, Tab, Ctrl-C for a turn. No I/O here: the sending and the
 * receiving computer both judge a command by these rules.
 */
import { isMessageId, parseMessage, type Message, type Recipient, type Sender } from './model.js'

export const KEY_NAMES = ['Enter', 'Esc', 'Up', 'Down', 'Left', 'Right', 'Tab',
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'C-c'] as const
export type KeyName = typeof KEY_NAMES[number]

/** The keys as a refusal and the command's help list them. */
export const KEYS_LIST = 'Enter, Esc, Up, Down, Left, Right, Tab, 0-9, C-c'

/** At most 16 keys a command and one digit (a digit picks an option; two would type a code), 60 keys a minute a
 *  sender (the spec's "Limits"). */
export const KEYS_LIMITS = { perCommand: 16, digits: 1, perMinute: 60, windowMs: 60_000 } as const

/** How long each side of a command may take, from when the command reached it, so no side gives up while a press may
 *  still happen: the teammate's computer reaches its key door by `press`, which then answers within `door`; the
 *  leader's computer asks it, waiting `ask` (both of those, and the relay there and back), only while `ask` is left of
 *  its own `send`; the command line waits `wait`, past `send`. `send` stays inside the daemon's wait for Agent Messages'
 *  answer (30 s, core/serviceLinks.ts), past which the command line hears SERVICE_UNAVAILABLE, a retry, while a press
 *  may still happen. */
export const KEYS_TIMES = { press: 10_000, door: 5_000, ask: 20_000, send: 28_000, wait: 40_000 } as const

export type KeysCode = 'USAGE' | 'BAD_KEY' | 'ONE_DIGIT' | 'TOO_MANY_KEYS' | 'RATE_LIMITED' | 'NOT_LEADER'
  | 'NOT_IN_TAB' | 'NOT_YOURS' | 'FOREIGN_TAB' | 'THEIR_TAB' | 'TOO_OLD' | 'CHANGED' | 'OFFLINE' | 'UNCONFIRMED'
  | 'NOT_RUNNING' | 'KEY_NOT_TAKEN' | 'PANE_BUSY' | 'TEAMMATE_OFF' | 'DIRECTORY_UNAVAILABLE'

/** Key names read in any case (`enter`, `ESC`, `c-C`), named as listed (PM, 2026-12-08). */
const BY_LOWER = new Map<string, KeyName>(KEY_NAMES.map((key) => [key.toLowerCase(), key]))
const isDigit = (key: KeyName): boolean => key >= '0' && key <= '9'

/** A command's keys, checked whole before any is pressed: nothing is pressed in part. */
export function checkKeys(raw: unknown): { keys: KeyName[] } | { code: 'USAGE' | 'BAD_KEY' | 'ONE_DIGIT' | 'TOO_MANY_KEYS'; key?: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { code: 'USAGE' }
  // The count first: what another machine hands over is read no further than the limit.
  if (raw.length > KEYS_LIMITS.perCommand) return { code: 'TOO_MANY_KEYS' }
  const keys: KeyName[] = []
  for (const typed of raw) {
    if (typeof typed !== 'string') return { code: 'USAGE' }
    const key = BY_LOWER.get(typed.toLowerCase())
    if (!key) return { code: 'BAD_KEY', key: typed }
    keys.push(key)
  }
  if (keys.filter(isDigit).length > KEYS_LIMITS.digits) return { code: 'ONE_DIGIT' }
  return { keys }
}

/** The name the core's key door takes (`LEGACY_KEYS`, lib/terminalBackendCoordinator.ts): tmux's `Escape` for Esc,
 *  every other key as listed. */
export function terminalKey(key: KeyName): string {
  return key === 'Esc' ? 'Escape' : key
}

/** One line the sender can act on, naming the teammate by this computer's name for it. */
export function keysRefusal(code: KeysCode, said: { name?: string; key?: string; retryIn?: number }): string {
  const name = said.name ?? 'the teammate'
  switch (code) {
    case 'USAGE': return 'harness keys <teammate> <key> [<key>...]'
    case 'BAD_KEY': return `${said.key ?? 'that'} is not a key harness keys sends: ${KEYS_LIST}`
    case 'ONE_DIGIT': return 'one digit per command'
    case 'TOO_MANY_KEYS': return `at most ${KEYS_LIMITS.perCommand} keys`
    case 'RATE_LIMITED': return `${KEYS_LIMITS.perMinute} keys a minute: try again in ${said.retryIn ?? 60} s`
    case 'NOT_LEADER': return 'not the tab\'s leader'
    case 'NOT_IN_TAB': return `${name} is not in this tab`
    case 'NOT_YOURS': return `${name} is on a computer shared with you, not yours`
    // Another account's harness, in a tab of the person's own that account shares.
    case 'FOREIGN_TAB': return `${name} is on another account's computer, not yours`
    // The person's own harness, listed with the leader only in a tab another account owns.
    case 'THEIR_TAB': return `${name} is in another account's tab, not yours`
    case 'TOO_OLD': return `${name}'s Harness is too old for keys`
    case 'CHANGED': return `${name} changed, ask again`
    case 'OFFLINE': return `${name}'s computer is offline`
    // The keys may have gone in before the answer was lost: pressing again could answer the next dialog too.
    case 'UNCONFIRMED': return `${name} may have taken the keys: read it with harness show before pressing again`
    case 'NOT_RUNNING': return `${name} is not running`
    // Never a key's name: one named after others went in would invite pressing those again.
    case 'KEY_NOT_TAKEN': return `${name}'s terminal did not take the keys`
    case 'PANE_BUSY': return `${name}'s pane is busy: try again`
    case 'TEAMMATE_OFF': return `Agent Messages are off on ${name}'s computer`
    case 'DIRECTORY_UNAVAILABLE': return 'Harness could not read who is in which tab. Try again in a moment.'
  }
}

/** What Show Agent Messages lists for a command: key names are not content. */
export function keysLabel(keys: readonly KeyName[]): string {
  return `keys: ${keys.join(' ')}`
}

/** One log line a command: the tab, the count of keys and their kinds, and the result. A digit is logged as `digit`,
 *  as the option it picked is the person's business; no name and no id of a harness or a person. */
export function keysLogLine(side: 'sent' | 'pressed', tabId: string, keys: readonly KeyName[], result: 'ok' | KeysCode | string): string {
  const kinds = [...new Set(keys.map((key) => (isDigit(key) ? 'digit' : key)))].join(', ')
  const count = `${keys.length} ${keys.length === 1 ? 'key' : 'keys'}`
  return `[agent-keys] tab ${tabId} · ${count} (${kinds}) · ${result === 'ok' ? side : `not ${side} · ${result}`}`
}

/** 60 keys a minute per sender. Only the last minute is kept, pruned on each use, so a sender that went quiet costs
 *  nothing and no timer runs. */
export class KeyRate {
  private readonly taken = new Map<string, Array<{ at: number; count: number }>>()

  private prune(now: number): void {
    for (const [sender, list] of this.taken) {
      const kept = list.filter((t) => now - t.at < KEYS_LIMITS.windowMs)
      if (kept.length) this.taken.set(sender, kept)
      else this.taken.delete(sender)
    }
  }

  /** 0 when `count` more keys fit in the minute; else the whole seconds until enough of the oldest have left it. */
  wait(sender: string, count: number, now: number): number {
    this.prune(now)
    const list = this.taken.get(sender) ?? []
    let over = list.reduce((sum, t) => sum + t.count, 0) + count - KEYS_LIMITS.perMinute
    for (const t of list) {
      if (over <= 0) break
      over -= t.count
      if (over <= 0) return Math.ceil((t.at + KEYS_LIMITS.windowMs - now) / 1000)
    }
    return over > 0 ? Math.ceil(KEYS_LIMITS.windowMs / 1000) : 0
  }

  take(sender: string, count: number, now: number): void {
    this.prune(now)
    this.taken.set(sender, [...(this.taken.get(sender) ?? []), { at: now, count }])
  }
}

/** A command as the sending computer hands it to the teammate's: `engine` is the teammate's engine as the sender knew
 *  it, so the receiver can tell the pane now holds another harness ("changed, ask again"). */
export interface KeyPressRequest { id: string; from: Sender; to: Recipient; keys: KeyName[]; engine?: string }
export type KeyPressResult = { state: 'sent' } | { error: KeysCode }

/** A press request as another machine handed it over, checked field by field; null when it is not one. Its sender and
 *  recipient are checked by the very rules a message's are (`parseMessage`), so the two never drift apart. */
export function parseKeyPress(payload: Record<string, unknown>): KeyPressRequest | null {
  const checked = checkKeys(payload.keys)
  const engine = payload.engine
  if (!isMessageId(payload.id) || !('keys' in checked)
    || (engine !== undefined && (typeof engine !== 'string' || engine.length === 0 || engine.length > 40))) return null
  const message = parseMessage({ id: payload.id, tabId: '-', from: payload.from, to: [payload.to], text: '-', at: 0 })
  if (!message) return null
  return { id: payload.id, from: message.from, to: message.to[0]!, keys: checked.keys, ...(engine !== undefined ? { engine } : {}) }
}

/** A key command as the tab's history keeps it. */
export interface KeysEntry { id: string; tabId: string; from: Sender; to: Recipient; keys: KeyName[]; at: number }

/** A key command's entry as the history keeps it: one teammate, keys `harness keys` sends. */
export function keysMessage(entry: KeysEntry): Message {
  return { id: entry.id, tabId: entry.tabId, from: entry.from, to: [entry.to], text: '', at: entry.at, keys: entry.keys }
}

/** A key command's entry read back, checked field by field as a message is (its sender, its one recipient) and its keys
 *  as a command's; null when it is not one. */
export function parseKeysEntry(value: unknown): Message | null {
  const v = value as Record<string, unknown> | null
  if (!v || typeof v !== 'object' || !Array.isArray(v.to) || v.to.length !== 1) return null
  const checked = checkKeys(v.keys)
  if (!('keys' in checked)) return null
  // `parseMessage` takes no empty text: a stand-in lets it check the rest, and the entry keeps its own.
  const message = parseMessage({ id: v.id, tabId: v.tabId, from: v.from, to: v.to, text: '-', at: v.at })
  return message ? { ...message, text: '', keys: checked.keys } : null
}
