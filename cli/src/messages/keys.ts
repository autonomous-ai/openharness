/**
 * The keys any harness of the account presses with `harness keys` in another harness of the account
 * (docs/plans/2026-12-10-account-agent-messages-design.md, docs/plans/2026-12-11-remove-tab-leader-design.md): which keys,
 * how many, how often, and the words each refusal says. Keys only, never text: Enter for a held message, Esc for a popup,
 * one digit for a dialog's option, an arrow, Tab. No I/O here: the sending and the receiving computer both judge a
 * command by these rules.
 */
import { type Fill, lineOf, shownPart } from '../lib/knownLine.js'
import type { LogTab } from './logTabs.js'
import { MESSAGE_LINES, type MessageLineKind } from './messageLines.js'
import { isMessageId, MessageError, parseMessage, type Message, type Recipient, type Sender } from './model.js'

/** No `C-c`, from any harness (Ken, 2026-12-10, #5104): an older sender's `C-c` is refused here as any key not listed. */
export const KEY_NAMES = ['Enter', 'Esc', 'Up', 'Down', 'Left', 'Right', 'Tab',
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as const
export type KeyName = typeof KEY_NAMES[number]

/** The keys as a refusal and the command's help list them. */
export const KEYS_LIST = 'Enter, Esc, Up, Down, Left, Right, Tab, 0-9'

/** At most 16 keys a command and one digit (a digit picks an option; two would type a code), 60 keys a minute a
 *  sender (the spec's "Limits"). */
export const KEYS_LIMITS = { perCommand: 16, digits: 1, perMinute: 60, windowMs: 60_000 } as const

/** How long each side of a command may take, from when the command reached it, so no side gives up while a press may
 *  still happen: the teammate's computer reaches its key door by `press`, which then answers within `door`; the
 *  sender's computer asks it, waiting `ask` (both of those, and the relay there and back), only while `ask` is left of
 *  its own `send`; the command line waits `wait`, past `send`. `send` stays inside the daemon's wait for Agent Messages'
 *  answer (30 s, core/serviceLinks.ts), past which the command line hears SERVICE_UNAVAILABLE, a retry, while a press
 *  may still happen. */
export const KEYS_TIMES = { press: 10_000, door: 5_000, ask: 20_000, send: 28_000, wait: 40_000 } as const

export type KeysCode = 'USAGE' | 'BAD_KEY' | 'ONE_DIGIT' | 'TOO_MANY_KEYS' | 'RATE_LIMITED' | 'NOT_IN_ACCOUNT'
  | 'UNKNOWN_RECIPIENT' | 'OTHER_ACCOUNT' | 'THEIR_TAB' | 'NOT_YOURS' | 'TOO_OLD' | 'CHANGED' | 'OFFLINE'
  | 'UNCONFIRMED' | 'NOT_RUNNING' | 'KEY_NOT_TAKEN' | 'PANE_BUSY' | 'TEAMMATE_OFF' | 'DIRECTORY_UNAVAILABLE'

/** Key names read in any case (`enter`, `ESC`, `tAb`), named as listed (PM, 2026-12-08). */
const BY_LOWER = new Map<string, KeyName>(KEY_NAMES.map((key) => [key.toLowerCase(), key]))
/** The keys a history entry may hold: `C-c` was sent before #5104, and an entry from then still reads. */
export type LoggedKey = KeyName | 'C-c'
const LOGGED_BY_LOWER = new Map<string, LoggedKey>([...BY_LOWER, ['c-c', 'C-c']])
const isDigit = (key: string): boolean => key >= '0' && key <= '9'

type KeysChecked<K> = { keys: K[] } | { code: 'USAGE' | 'BAD_KEY' | 'ONE_DIGIT' | 'TOO_MANY_KEYS'; key?: string }

function readKeys<K extends string>(raw: unknown, names: ReadonlyMap<string, K>): KeysChecked<K> {
  if (!Array.isArray(raw) || raw.length === 0) return { code: 'USAGE' }
  // The count first: what another machine hands over is read no further than the limit.
  if (raw.length > KEYS_LIMITS.perCommand) return { code: 'TOO_MANY_KEYS' }
  const keys: K[] = []
  for (const typed of raw) {
    if (typeof typed !== 'string') return { code: 'USAGE' }
    const key = names.get(typed.toLowerCase())
    if (!key) return { code: 'BAD_KEY', key: typed }
    keys.push(key)
  }
  if (keys.filter(isDigit).length > KEYS_LIMITS.digits) return { code: 'ONE_DIGIT' }
  return { keys }
}

/** A command's keys, checked whole before any is pressed: nothing is pressed in part. */
export function checkKeys(raw: unknown): KeysChecked<KeyName> {
  return readKeys(raw, BY_LOWER)
}

/** The name the core's key door takes (`LEGACY_KEYS`, lib/terminalBackendCoordinator.ts): tmux's `Escape` for Esc,
 *  every other key as listed. */
export function terminalKey(key: KeyName): string {
  return key === 'Esc' ? 'Escape' : key
}

/** What a refusal's line names. A code that may be TOO_OLD comes with the computer: the person updates a computer, and
 *  "Update Harness on undefined." would tell them none. */
export type RefusalSaid<C extends KeysCode> = { name?: string; key?: string; retryIn?: number; computer?: string }
  & ('TOO_OLD' extends C ? { computer: string } : unknown)

/** Each code's line in the messages table (messageLines.ts). Its comments say why the line is what it is. */
export const KEYS_KIND: Readonly<Record<KeysCode, MessageLineKind>> = {
  USAGE: 'keys_usage_line',
  BAD_KEY: 'bad_key',
  ONE_DIGIT: 'ONE_DIGIT',
  TOO_MANY_KEYS: 'too_many_keys',
  RATE_LIMITED: 'keys_rate_limited',
  // A sender in none of the account's own tabs, one its computer keeps out of the account (a guest's, or one working in
  // another account's tab), or one on a computer that has not said it judges by the account's rules.
  NOT_IN_ACCOUNT: 'NOT_IN_ACCOUNT',
  UNKNOWN_RECIPIENT: 'unknown_recipient',
  // Another account's harness, or one on a computer another account owns or shares with this one.
  OTHER_ACCOUNT: 'other_account',
  // The person's own harness, which a tab another account owns lists.
  THEIR_TAB: 'their_tab',
  // The relay's record of the asking computer is not the one the request names: `tell`, `started` and `handed` say it too.
  NOT_YOURS: 'NOT_YOURS',
  TOO_OLD: 'too_old',
  CHANGED: 'changed',
  OFFLINE: 'offline',
  // The keys may have gone in before the answer was lost: pressing again could answer the next dialog too.
  UNCONFIRMED: 'keys_unconfirmed',
  NOT_RUNNING: 'keys_not_running',
  // Never a key's name: one named after others went in would invite pressing those again.
  KEY_NOT_TAKEN: 'key_not_taken',
  PANE_BUSY: 'pane_busy',
  TEAMMATE_OFF: 'teammate_off',
  DIRECTORY_UNAVAILABLE: 'DIRECTORY_UNAVAILABLE',
}

/** What a refusal's line is filled with: the harness by this computer's name for it, the computer by its name, each
 *  shown without what could redraw the sender's terminal (#5378). A key that cleans to nothing is named as none was. */
export function keysFill<C extends KeysCode>(code: C, said: RefusalSaid<C>): Fill {
  switch (code) {
    case 'BAD_KEY': return { name: shownPart(said.key) || shownPart('That') }
    case 'TOO_OLD': return { name: shownPart(said.computer) }
    case 'TOO_MANY_KEYS': return { count: KEYS_LIMITS.perCommand }
    case 'RATE_LIMITED': return { count: KEYS_LIMITS.perMinute, wait: said.retryIn ?? 60 }
    default: return { name: shownPart(said.name ?? 'the teammate') }
  }
}

/** One line the sender can act on: a sentence each, but the usage, which is a command to type. */
export function keysRefusal<C extends KeysCode>(code: C, said: RefusalSaid<C>): string {
  return lineOf(MESSAGE_LINES, KEYS_KIND[code], keysFill(code, said))
}

/** The refusal itself, its code the key code. */
export function keysError<C extends KeysCode>(code: C, said: RefusalSaid<C>): MessageError {
  return new MessageError(KEYS_KIND[code], keysFill(code, said))
}

/** What Show Agent Messages lists for a command: key names are not content. */
export function keysLabel(keys: readonly KeyName[]): string {
  return `keys: ${keys.join(' ')}`
}

/** One log line a command: the count of keys and their kinds, and the result. A digit is logged as `digit`, as the
 *  option it picked is the person's business; no name and no id of a harness, a tab or a person. */
export function keysLogLine(side: 'sent' | 'pressed', keys: readonly KeyName[], result: 'ok' | KeysCode | string): string {
  const kinds = [...new Set(keys.map((key) => (isDigit(key) ? 'digit' : key)))].join(', ')
  const count = `${keys.length} ${keys.length === 1 ? 'key' : 'keys'}`
  return `[agent-keys] ${count} (${kinds}) · ${result === 'ok' ? side : `not ${side} · ${result}`}`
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

/** A key command as the tab's history keeps it; `tabs`, the tabs it is logged under here (logTabs.ts), which the store
 *  keeps beside the message. */
export interface KeysEntry { id: string; tabId: string; from: Sender; to: Recipient; keys: KeyName[]; at: number; tabs?: readonly LogTab[] }

/** A key command's entry as the history keeps it: one teammate, keys `harness keys` sends. */
export function keysMessage(entry: KeysEntry): Message {
  return { id: entry.id, tabId: entry.tabId, from: entry.from, to: [entry.to], text: '', at: entry.at, keys: entry.keys }
}

/** A key command's entry read back, checked field by field as a message is (its sender, its one recipient) and its keys
 *  as a command's, `C-c` of before included; null when it is not one. */
export function parseKeysEntry(value: unknown): Message | null {
  const v = value as Record<string, unknown> | null
  if (!v || typeof v !== 'object' || !Array.isArray(v.to) || v.to.length !== 1) return null
  const checked = readKeys(v.keys, LOGGED_BY_LOWER)
  if (!('keys' in checked)) return null
  // `parseMessage` takes no empty text: a stand-in lets it check the rest, and the entry keeps its own.
  const message = parseMessage({ id: v.id, tabId: v.tabId, from: v.from, to: v.to, text: '-', at: v.at })
  return message ? { ...message, text: '', keys: checked.keys } : null
}
