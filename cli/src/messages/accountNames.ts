import { SHOWN_LONG_MAX, shownPart } from '../lib/knownLine.js'
import type { Member } from './directory.js'
import { MessageError, NAME_MAX } from './model.js'
import { cleanName } from './roster.js'

/** How much of its agent id a harness's name carries (`api-1a2b`), more only where two would read the same. */
export const NAME_ID_CHARS = 4
/** The name of a harness whose computer has not told it yet (a computer away, a stopped harness). */
export const UNKNOWN_NAME = 'harness'
/** How many harnesses an ambiguous name's refusal names, and the most of each name it shows: one line an agent reads,
 *  not the whole account. Ten names of 80 and their tail fit in `SHOWN_LONG_MAX`, so the list is never cut there and
 *  `…and N more` always reaches the line (#5378). */
export const AMBIGUOUS_SHOWN = 10
export const AMBIGUOUS_NAME_MAX = 80

/** `name`: the display name, '' when not known; `account`: another account's label (`bob`), set for another account's
 *  harness only. */
export interface NameEntry { member: Member; name: string; account?: string }

/** A whole CSI sequence: `cleanName` takes out its ESC alone and would leave `[2J` in the name of a harness another
 *  account's roster names `\x1b[2Japi`. */
const ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/gu
/** A name told, as names are made and matched: with no escape sequence or other control character. One cleaner for both,
 *  so a bare name is the start of the one name (service.ts `bareName`). */
export const plainName = (value: string): string => cleanName(value.replace(ESCAPE, ''))
const key = (m: Member): string => `${m.machineId}/${m.agentId}`
/** The start of an id, as a name or a suffix shows it, and as another account is named where its roster names it nothing.
 *  A shared tab's roster is another account's word, and its ids may hold any character: `\x1b[2J\x1b[H` fits in eight
 *  and would clear the terminal it is shown in (review of B1). */
export const idStart = (id: string): string => cleanName(id).slice(0, 8) || '?'

/** The most of its id a name carries: a UUID's length, as Harness gives its harnesses ids, so any two of those are told
 *  apart. Ids alike past that, which only another account's roster can make (up to 160 characters), read as one name,
 *  refused as ambiguous: a name never runs past `NAME_MAX`, and room for a whole id never takes a label's (`fit`). */
const ID_MAX = 36
/** The most of an account's label a name carries (`<label>/`): an address's local part at its longest. */
const LABEL_MAX = 64

/** `text` cut to `max`, never between the two halves of a character. */
const cutTo = (text: string, max: number): string => {
  const cut = text.slice(0, Math.max(0, max))
  return /[\uD800-\uDBFF]$/u.test(cut) && cut.length < text.length ? cut.slice(0, -1) : cut
}

/** `<label>/<name>` (`<name>` alone for one of the account's own), cut so that with `-<id>` it fits `NAME_MAX` with as
 *  much of the id as a collision can add (`ID_MAX`), so names stay unique. Only the name is cut: the label, at most
 *  LABEL_MAX, always stays, and another account's harness never reads as one of the account's own. */
const fit = (name: string, id: string, label?: string): string => {
  const prefix = label === undefined ? '' : `${cutTo(label, LABEL_MAX)}/`
  return prefix + cutTo(name, NAME_MAX - 1 - Math.min(id.length, ID_MAX) - prefix.length)
}

/** How many characters two strings share from their start. */
const common = (a: string, b: string): number => {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

/** How much of its id each of `group` carries: NAME_ID_CHARS, or up to the shortest start of its id no other of the
 *  group shares. Ids are sorted, so that is one more than the longest start a neighbour shares: the directory holds up
 *  to 24 tabs of 64 panes, and comparing every pair of one name would be 1,536² reads. */
function idLengths<G extends { id: string }>(group: readonly G[]): Map<G, number> {
  const ids = group.map((g) => g.id.toLowerCase())
  const order = ids.map((_, i) => i).sort((a, b) => (ids[a] < ids[b] ? -1 : ids[a] > ids[b] ? 1 : 0))
  const lengths = new Map<G, number>()
  order.forEach((at, i) => {
    const shared = Math.max(i > 0 ? common(ids[at], ids[order[i - 1]]) : 0, i + 1 < order.length ? common(ids[at], ids[order[i + 1]]) : 0)
    lengths.set(group[at], Math.max(NAME_ID_CHARS, Math.min(ids[at].length, shared + 1, ID_MAX)))
  })
  return lengths
}

/**
 * Each entry's name, `<name>-<id4>` (another account's `<account>/<name>-<id4>`), by `${machineId}/${agentId}`, its
 * `<name>` cut to fit `NAME_MAX` (`fit`), never its `<account>/`. A name is told apart by its id alone, so one name
 * reads the same in every command, list and error: two harnesses whose names read the same in any case and whose ids
 * share their first 4 characters both get more (`idLengths`). An entry with `account` is another account's whatever
 * that label is, `?/` where nothing is left of it: unprefixed, it would read as one of the account's own. One of the
 * account's own is told apart from the account's others alone, so another account's harness never lengthens its name,
 * whatever that harness is called or its id; another account's is told apart from every harness of its name, the
 * account's own included, so it carries more of its id rather than read as one of them, and is marked where all of its
 * id is not enough.
 */
export function nameAll(entries: readonly NameEntry[]): Map<string, string> {
  const groups = new Map<string, Array<{ member: Member; base: string; id: string; theirs: boolean }>>()
  for (const e of entries) {
    const name = plainName(e.name) || UNKNOWN_NAME
    const id = plainName(e.member.agentId) || '?'
    const theirs = e.account !== undefined
    // Cut before grouping: two long titles that differ only past the cut then share a group and differ by their ids.
    const base = fit(name, id, theirs ? plainName(e.account!) || '?' : undefined)
    const group = groups.get(base.toLowerCase()) ?? []
    group.push({ member: e.member, base, id, theirs })
    groups.set(base.toLowerCase(), group)
  }
  const names = new Map<string, string>()
  const others: Member[] = []
  for (const group of groups.values()) {
    const own = idLengths(group.filter((g) => !g.theirs)), all = idLengths(group)
    for (const g of group) {
      names.set(key(g.member), `${g.base}-${g.id.slice(0, (g.theirs ? all : own).get(g)!)}`)
      if (g.theirs) others.push(g.member)
    }
  }
  // Another account's harness never has a name one of the account's own has, which would leave that one reachable by
  // its name no more: told apart by all of its id and still the same (its whole id the start of the own one's), or
  // named as an own title shaped as a name reads, it is marked `~` (security review, 2026-12-11).
  const owns = new Set(entries.filter((e) => e.account === undefined).map((e) => names.get(key(e.member))!.toLowerCase()))
  for (const m of others) names.set(key(m), unlike(names.get(key(m))!, owns))
  return names
}

/** `name`, marked with `~` as many times as it takes, within NAME_MAX, to be none of `taken` (names in lower case). */
function unlike(name: string, taken: ReadonlySet<string>): string {
  let marked = name
  for (let n = 1; n <= NAME_MAX && taken.has(marked.toLowerCase()); n++) marked = `${cutTo(name, NAME_MAX - n)}${'~'.repeat(n)}`
  return marked
}

/** Whether `wanted` is the whole of a name the engine cut short: Codex titles its terminal with the folder cut to fit
 *  ("claude-code-2026-10-1..."), and an agent that wrote the folder out in full was told no teammate had that name
 *  (a fresh Mac, 2026-10-12). Both arguments in lower case. */
export const cutShort = (name: string, wanted: string): boolean => {
  const stem = name.replace(/\s*(?:\.{3}|…)$/u, '')
  return stem !== name && stem.length >= 3 && wanted.startsWith(stem)
}

/** Whether `wanted` starts `name`, `<base>-<the start of agentId>`, past its `<base>`: into the part that tells it apart
 *  by its id. Both in lower case. */
function intoId(name: string, agentId: string, wanted: string): boolean {
  if (!name.startsWith(wanted)) return false
  const id = (plainName(agentId) || '?').toLowerCase()
  for (let shown = Math.min(id.length, name.length - 1); shown > 0; shown--) {
    if (name.endsWith(`-${id.slice(0, shown)}`)) return wanted.length > name.length - shown - 1
  }
  return false
}

/** A name's shape, `<x>-<s>`: `s`, NAME_ID_CHARS or more, may be the start of the id its harness was named by. */
const SHAPED = new RegExp(`-([^-]{${NAME_ID_CHARS},})$`, 'u')
/** One of the account's own harnesses: `account` is set for another account's only. */
const own = (m: { account?: string }): boolean => m.account === undefined

/**
 * The harnesses `wanted` could be. The full name first, in any case; then a bare name only one of the account's own
 * harnesses has, so `web` still reaches the account's one `web` whatever another account in a shared tab calls its own
 * (the leader's decisions 4 and 6: sharing works as before); with none of the account's, another account's harness only
 * one has; then the start of a name, full or bare (`bob/d`, a cut-short title); last, the start of an own harness's id,
 * 6 characters or more: a name is the session's title until someone names it, and a title can hold a comma, which the recipient
 * list splits on. `name` is the harness's full name (`api-1a2b`); `bare`, its display name in lower case; `account`,
 * set for another account's harness only.
 *
 * A bare name is that one harness only where it is no start of another's: of another harness's full name into its id
 * (`api-9f3c`, the name one `api` had before a second whose id also starts 9f3c named both `api-9f3c1` and `api-9f3c2`),
 * or, at 6 characters or more, of one of the account's own ids. Otherwise it is each of them: a harness titled so,
 * another account's above all, would take what was meant for the one that name or id is.
 *
 * A name shaped as one, `<x>-<s>`, is also each of the account's own harnesses whose id `s` starts: the one named so
 * before its title changed, or before it had one (`harness-1a2b`). Another account's harness is that name only by its
 * full name, or the start of it: its title and its id are its account's word, and either could be shaped as an own
 * harness's name or id is.
 *
 * Another account's harness found by any other name is also each of the account's own whose computer has not told its
 * name (`unheard`): that one may have the name, and the message meant for it would leave the account. Its full name,
 * `<account>/…`, still reaches it.
 */
export function matchNamed<M extends { member: Member; name: string; bare?: string; account?: string; unheard?: boolean }>(wanted: string, mates: readonly M[]): M[] {
  const lower = wanted.toLowerCase()
  const full = mates.filter((m) => m.name.toLowerCase() === lower)
  if (full.length) return full
  const shaped = SHAPED.exec(lower)?.[1]
  const byId = shaped === undefined ? [] : mates.filter((m) => own(m) && m.member.agentId.toLowerCase().startsWith(shaped))
  const found = byName(lower, mates, shaped !== undefined)
  const all = [...found, ...byId.filter((m) => !found.includes(m))]
  const unsure = all.some((m) => !own(m) && !m.name.toLowerCase().startsWith(lower))
  return unsure ? [...all, ...mates.filter((m) => m.unheard && !all.includes(m))] : all
}

/** `matchNamed` past the full name and the ids a shaped name starts. `shaped`: `lower` is shaped as a name, and another
 *  account's harness is taken by its full name, or the start of it, alone. */
function byName<M extends { member: Member; name: string; bare?: string; account?: string }>(lower: string, mates: readonly M[], shaped: boolean): M[] {
  const bare = (found: M[]): M[] => [...found, ...mates.filter((m) => !found.includes(m) && (intoId(m.name.toLowerCase(), m.member.agentId, lower)
    || (lower.length >= 6 && own(m) && m.member.agentId.toLowerCase().startsWith(lower))))]
  const mine = mates.filter((m) => m.bare === lower && own(m))
  if (mine.length === 1) return bare(mine)
  const theirs = mine.length || shaped ? [] : mates.filter((m) => m.bare === lower)
  if (theirs.length === 1) return bare(theirs)
  const starts = (n: string | undefined): boolean => n !== undefined && (n.startsWith(lower) || cutShort(n, lower))
  const prefix = mates.filter((m) => starts(m.name.toLowerCase()) || ((own(m) || !shaped) && starts(m.bare)))
  return prefix.length || lower.length < 6 ? prefix : mates.filter((m) => own(m) && m.member.agentId.toLowerCase().startsWith(lower))
}

/** The refusal of a name more than one harness could be: `"x" could be A-1a2b or A-9f3c.`, naming at most
 *  `AMBIGUOUS_SHOWN`, each name cut at `AMBIGUOUS_NAME_MAX`. Every name is shown without what could redraw the asking
 *  agent's terminal: a candidate's is another computer's word (#5378). */
export function ambiguousRecipient(wanted: string, found: ReadonlyArray<{ name: string }>): MessageError {
  const names = found.slice(0, AMBIGUOUS_SHOWN).map((f) => shownPart(f.name, AMBIGUOUS_NAME_MAX))
  const more = found.length - names.length
  const list = more ? `${names.join(', ')} …and ${more} more` : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
  return new MessageError('ambiguous_recipient', { name: shownPart(wanted), names: shownPart(list, SHOWN_LONG_MAX) })
}

/** `ambiguousRecipient`'s line, for the callers #5378 has not moved yet. */
export function ambiguousText(wanted: string, found: ReadonlyArray<{ name: string }>): string {
  return ambiguousRecipient(wanted, found).message
}
