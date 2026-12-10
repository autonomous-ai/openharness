import type { Member } from './directory.js'
import { shown } from './model.js'
import { cleanName } from './roster.js'

/** How much of its agent id a harness's name carries (`api-1a2b`), more only where two would read the same. */
export const NAME_ID_CHARS = 4
/** The name of a harness whose computer has not told it yet (a computer away, a stopped harness). */
export const UNKNOWN_NAME = 'harness'
/** How many harnesses an ambiguous name's refusal names; one line an agent reads, not the whole account. */
export const AMBIGUOUS_SHOWN = 6
/** The longest name a message's sender and recipient hold (model.ts `parseMessage`): a longer one is refused by the
 *  receiving computer and leaves the sender's own kept copy unread at its next start. */
export const NAME_MAX = 200

/** `name`: the display name, '' when not known; `account`: another account's label (`bob`). */
export interface NameEntry { member: Member; name: string; account?: string }

/** A whole CSI sequence: `cleanName` takes out its ESC alone and would leave `[2J` in the name of a harness another
 *  account's roster names `\x1b[2Japi`. */
const ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/gu
const clean = (value: string): string => cleanName(value.replace(ESCAPE, ''))
const key = (m: Member): string => `${m.machineId}/${m.agentId}`

/** `base` cut so `<base>-<id>` fits `NAME_MAX` with the whole id, the most a collision can add, so the id is never cut
 *  and names stay unique; never between the two halves of a character. */
const fit = (base: string, id: string): string => {
  const cut = base.slice(0, Math.max(0, NAME_MAX - 1 - id.length))
  return /[\uD800-\uDBFF]$/u.test(cut) && cut.length < base.length ? cut.slice(0, -1) : cut
}

/** How many characters two strings share from their start. */
const common = (a: string, b: string): number => {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

/**
 * Each entry's name, `<name>-<id4>` (another account's `<account>/<name>-<id4>`), by `${machineId}/${agentId}`, its
 * `<name>` (with `<account>/`) cut to fit `NAME_MAX`. A name is told apart by its id alone, so one name reads the same
 * in every command, list and error: two harnesses whose
 * names read the same in any case and whose ids share their first 4 characters both get more, each up to the shortest
 * start of its id no other of that name shares. Ids are sorted, so that is one more than the longest start a neighbour
 * shares: the directory holds up to 24 tabs of 64 panes, and comparing every pair of one name would be 1,536² reads.
 */
export function nameAll(entries: readonly NameEntry[]): Map<string, string> {
  const groups = new Map<string, Array<{ member: Member; base: string; id: string }>>()
  for (const e of entries) {
    const name = clean(e.name) || UNKNOWN_NAME
    const id = clean(e.member.agentId) || '?'
    // Cut before grouping: two long titles that differ only past the cut then share a group and differ by their ids.
    const base = fit(e.account ? `${clean(e.account)}/${name}` : name, id)
    const group = groups.get(base.toLowerCase()) ?? []
    group.push({ member: e.member, base, id })
    groups.set(base.toLowerCase(), group)
  }
  const names = new Map<string, string>()
  for (const group of groups.values()) {
    const ids = group.map((g) => g.id.toLowerCase())
    const order = ids.map((_, i) => i).sort((a, b) => (ids[a] < ids[b] ? -1 : ids[a] > ids[b] ? 1 : 0))
    order.forEach((at, i) => {
      const shared = Math.max(i > 0 ? common(ids[at], ids[order[i - 1]]) : 0, i + 1 < order.length ? common(ids[at], ids[order[i + 1]]) : 0)
      const length = Math.max(NAME_ID_CHARS, Math.min(ids[at].length, shared + 1))
      names.set(key(group[at].member), `${group[at].base}-${group[at].id.slice(0, length)}`)
    })
  }
  return names
}

/** Whether `wanted` is the whole of a name the engine cut short: Codex titles its terminal with the folder cut to fit
 *  ("claude-code-2026-10-1..."), and an agent that wrote the folder out in full was told no teammate had that name
 *  (a fresh Mac, 2026-10-12). Both arguments in lower case. */
export const cutShort = (name: string, wanted: string): boolean => {
  const stem = name.replace(/\s*(?:\.{3}|…)$/u, '')
  return stem !== name && stem.length >= 3 && wanted.startsWith(stem)
}

/**
 * The harnesses `wanted` could be. The full name first, in any case; then a bare name only one of the account's own
 * harnesses has, so `web` still reaches the account's one `web` whatever another account in a shared tab calls its own
 * (the leader's decisions 4 and 6: sharing works as before); with none of the account's, another account's harness only
 * one has; then the start of a name, full or bare (`bob/d`, a cut-short title); last, the start of its id, 6 characters
 * or more: a name is the session's title until someone names it, and a title can hold a comma, which the recipient
 * list splits on. `name` is the harness's full name (`api-1a2b`); `bare`, its display name in lower case; `account`,
 * set for another account's harness only.
 */
export function matchNamed<M extends { member: Member; name: string; bare?: string; account?: string }>(wanted: string, mates: readonly M[]): M[] {
  const lower = wanted.toLowerCase()
  const full = mates.filter((m) => m.name.toLowerCase() === lower)
  if (full.length) return full
  const own = mates.filter((m) => m.bare === lower && m.account === undefined)
  if (own.length === 1) return own
  const theirs = own.length ? [] : mates.filter((m) => m.bare === lower)
  if (theirs.length === 1) return theirs
  const starts = (n: string | undefined): boolean => n !== undefined && (n.startsWith(lower) || cutShort(n, lower))
  const prefix = mates.filter((m) => starts(m.name.toLowerCase()) || starts(m.bare))
  return prefix.length || lower.length < 6 ? prefix : mates.filter((m) => m.member.agentId.toLowerCase().startsWith(lower))
}

/** The refusal of a name more than one harness could be: `"x" could be A-1a2b or A-9f3c.`, naming at most
 *  `AMBIGUOUS_SHOWN`. `wanted` is shown without what could redraw the asking agent's terminal. */
export function ambiguousText(wanted: string, found: ReadonlyArray<{ name: string }>): string {
  const names = found.slice(0, AMBIGUOUS_SHOWN).map((f) => f.name)
  const more = found.length - names.length
  const list = more ? `${names.join(', ')} or ${more} more` : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
  return `"${shown(wanted)}" could be ${list}.`
}
