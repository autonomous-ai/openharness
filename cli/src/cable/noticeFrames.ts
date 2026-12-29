// The cards between computers of one account (docs/plans/2026-12-17-notify-across-machines-design.md §4), and beside them
// each computer's own Needs you rows (#5683, docs/plans/2026-12-18-remote-needs-rows-design.md): who may send them, and
// each frame and answer another computer sends, read here before any other code sees it. A field past its bound refuses
// the whole frame and is never cut, so a host shows what the card's or row's home wrote or nothing. A row of a kind this
// CLI does not know, a later one's, is left out alone.

import type { Asker } from '../core/api.js'
import { NOTICE_CARD_ID, NOTICE_FULL_MAX_BYTES, NOTICE_LINE_MAX_BYTES, type NoticeKind } from '../lib/dialNotice.js'
import type { DialRemoteRowKind } from '../lib/dialUsageContract.js'
import { dialText, noticeSummary } from './dialText.js'
import { isMenuKey, type MenuKey, type MenuOpt } from './limitMenu.js'
import { QUOTA_ROW_ID, WHERE_MAX } from './needs.js'
import type { SaidTime } from './quotaStop.js'
import { roundDrawable } from './roundGlyphs.js'

/** A post's cards and its rows, a sync's ids, a close's ids and an answer's: the devices keep forty cards (notices.ts
 *  NOTICES_PENDING_MAX), and a computer posts forty of its rows at most. */
export const NOTICE_CARDS_MAX = 40
/** An agent's name, in letters. */
export const NOTICE_NAME_MAX = 64
export const NOTICE_REPLY_MAX_BYTES = 16_384

export interface NoticePostCard {
  id: string; kind: NoticeKind; line: string; full?: string; sound: boolean
  agent: { id: string; name: string; engine?: 'claude' | 'codex'; pane: boolean }
}

export type RowKind = DialRemoteRowKind
/** One of a computer's own Needs you rows (needs.ts): a wait's `w`, a pane question's or the menu's `q`, a dialog's `d`, a
 *  quota stop's `u` or a stopped turn's `s`, and 8 hex. Never a card's id, nor another computer's row shown here (`r`). */
export const ROW_CARD_ID = /^[wqdus][0-9a-f]{8}$/
/** The menu's choices a dial keeps (firmware needs.h HT_NEED_OPTS). */
export const ROW_OPTS_MAX = 3
/** A choice's label a dial keeps (firmware HT_NEED_LABEL, 42 with its end). */
export const ROW_LABEL_MAX_BYTES = 41
/** The limit's reset and the time Claude Code's own menu waits for. */
export const ROW_TIMES_MAX = 2
/** A time as a row says it (quotaStop.ts resetWhen), and the latest a Date can be. */
const SAID = /^(?:[A-Z][a-z]{2} (?:\d{1,2} )?)?\d{1,2}:\d{2}(?: [ap]m)?$/
const DATE_MAX_MS = 8e15
/** A menu row's line and choices together, as JSON writes them: the widest line of any other row alone (dialText.ts), so
 *  eight menus fit a dial's frame as eight other rows do (needs.ts NeedsDial.frame). A computer's own take half of it. */
const MENU_JSON_MAX_BYTES = 2 * NOTICE_LINE_MAX_BYTES
/** A row's kind, in letters: longer is no kind of any CLI's. */
const ROW_KIND_MAX = 32
/** Logged once for a frame that left rows of a later CLI's kind out, with nothing they held. */
export const ROWS_SKIPPED = '[device] notice · row · unknown kind'
/** A computer's own Needs you row as its post carries it to a dial host (#5683): its line and place as the row holds
 *  them, its buttons, and for the usage-limit menu its choices and the quota row it took the place of (#5326). */
export interface NoticeRowCard {
  id: string; kind: RowKind; line: string; where: string
  act: '' | 'v' | 'm'; opts?: MenuOpt[]; pick?: boolean; replaces?: string
  /** The times its line and labels say, for the host to say in its own clock (#5661); none from a CLI older than them. */
  times?: SaidTime[]
  sound: boolean; agent: NoticePostCard['agent']
}
export interface NoticePost {
  kind: 'post'; machineId: string; restored: boolean; cards: NoticePostCard[]
  /** The sender's own rows: none from a computer older than them. */
  rows: NoticeRowCard[]
  /** It carried rows of a kind this CLI does not know, left out of [rows]. */
  skipped?: true
  /** The post names every row of its sender's: the host closes the sender's other rows. A computer that started again
   *  holds none of the rows it posted before, so its first post says so, empty when it holds none. */
  all?: true
}
/** [heldRows]: this computer's rows the host holds; absent from one older than them, which holds none. */
export interface NoticeSync { kind: 'sync'; machineId: string; held: string[]; heldRows?: string[] }
export interface NoticePostAnswer { taken: string[]; limited: string[]; dial: boolean }
/** Its post is always restored: a sync's cards and rows show and never ring. Its post names no `all`: [goneRows] closes
 *  the rows the host holds that are gone. */
export interface NoticeSyncAnswer { post: NoticePost; gone: string[]; goneRows: string[] }
/** A sync's answer as it was sent: no [goneRows] from a computer older than rows, which holds none of those it posted
 *  before, and an empty list from one that holds every row the sync named. */
export type NoticeSyncAnswerRead = Omit<NoticeSyncAnswer, 'goneRows'> & { goneRows?: string[] }
/** A Reply or ✕ on a card or a row, or a pick of the menu's choice on a row. */
export type NoticeAnswer = { id: string; reply: string } | { id: string; close: true } | { id: string; pick: MenuKey }
/** What became of a host's answer to a card of the card's home: its words sent, held for a busy agent, not sent, or the
 *  card closed. The host shows it as a Reply on its own dial. */
export interface NoticeAnswerOutcome { outcome: 'sent' | 'held' | 'not sent' | 'closed'; message?: string }
export interface NoticeClose { machineId: string; ids: string[] }
export type NoticeRefusal = 'local' | 'guest' | 'not_owner' | 'no_machine' | 'unlisted' | 'unpinned' | 'self'
  | 'malformed' | 'mismatch'

type Refused<K extends NoticeRefusal> = { refused: K }
const MALFORMED: Refused<'malformed'> = { refused: 'malformed' }
const MISMATCH: Refused<'mismatch'> = { refused: 'mismatch' }

const KINDS: ReadonlySet<unknown> = new Set<NoticeKind>(['waiting', 'proceeding', 'plain'])
const OUTCOMES: ReadonlySet<unknown> = new Set<NoticeAnswerOutcome['outcome']>(['sent', 'held', 'not sent', 'closed'])
const ENGINES: ReadonlySet<unknown> = new Set(['claude', 'codex'])
/** An agent's id as the dial sends it back (hosts/types.ts `HostAgent.id`): Harness's `randomUUID` and the observed
 *  sources' name-based UUIDs alike. */
const AGENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * The machine a `notice_*` frame came from, or why it is refused, checked in this order. Only another computer of this
 * account whose key this one pinned: `owner` alone is also a verified share, and a device's session is neither owner,
 * so `accountOwner` decides; the machine is the core's, from the gateway's pairing record, never the payload's.
 */
export function noticeSender(asker: Asker, check: {
  self: string; listed(machineId: string): boolean; linked(machineId: string): boolean
}): { machineId: string } | Refused<NoticeRefusal> {
  if (asker.local) return { refused: 'local' }
  if (asker.guest !== undefined) return { refused: 'guest' }
  if (asker.accountOwner !== true) return { refused: 'not_owner' }
  const machineId = asker.machine?.machineId
  if (!machineId) return { refused: 'no_machine' }
  if (machineId === check.self) return { refused: 'self' }
  if (!check.listed(machineId)) return { refused: 'unlisted' }
  // An unpinned machine would be answered in plain text (device/deviceLink.ts).
  if (!check.linked(machineId)) return { refused: 'unpinned' }
  return { machineId }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A card's id or a row's: what a close, a take and an answer may name. */
const ANY_ID = [NOTICE_CARD_ID, ROW_CARD_ID]

/** [value] as [min] to forty ids, each once and each of one of [patterns]; null for anything else. */
function idsOf(value: unknown, min: number, ...patterns: RegExp[]): string[] | null {
  if (!Array.isArray(value) || value.length < min || value.length > NOTICE_CARDS_MAX) return null
  if (!value.every((id) => typeof id === 'string' && patterns.some((pattern) => pattern.test(id)))) return null
  return new Set(value).size === value.length ? value as string[] : null
}

/** [value] cleaned as Notices cleans a local line, then within [max] bytes; null when it is not text, empty or longer. */
function textOf(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const text = roundDrawable(value)
  return text !== '' && Buffer.byteLength(text) <= max ? text : null
}

function agentOf(value: unknown): NoticePostCard['agent'] | null {
  if (!isObject(value)) return null
  const { id, name, engine, pane } = value
  if (typeof id !== 'string' || !AGENT_ID.test(id) || typeof name !== 'string') return null
  if ((engine !== undefined && !ENGINES.has(engine)) || typeof pane !== 'boolean') return null
  const cleaned = roundDrawable(name)
  if ([...cleaned].length > NOTICE_NAME_MAX) return null
  return { id, name: cleaned, ...(engine !== undefined && { engine: engine as 'claude' | 'codex' }), pane }
}

function cardOf(value: unknown): NoticePostCard | null {
  if (!isObject(value)) return null
  const { id, kind, sound } = value
  const line = textOf(value.line, NOTICE_LINE_MAX_BYTES)
  const full = value.full === undefined ? undefined : textOf(value.full, NOTICE_FULL_MAX_BYTES)
  const agent = agentOf(value.agent)
  if (typeof id !== 'string' || !NOTICE_CARD_ID.test(id) || !KINDS.has(kind) || typeof sound !== 'boolean') return null
  if (line === null || full === null || agent === null) return null
  return { id, kind: kind as NoticeKind, line, ...(full !== undefined && { full }), sound, agent }
}

/** Each row kind's id letter (needs.ts), the buttons its row may carry and the `pick` it may name: Reply only on a quota
 *  row whose words reach its agent, the menu's pick on the menu, none elsewhere (P19, #5640); `pick` true only on the
 *  menu, for a dial that picks, and false only on the quota row it stands for on the others (#5326). A map, as the kind
 *  is another computer's text and an object's lookup would find `constructor`. */
const ROW_KINDS = new Map<unknown, { letter: string; acts: readonly unknown[]; pick?: boolean }>(Object.entries({
  wait: { letter: 'w', acts: [''] },
  question: { letter: 'q', acts: [''] },
  menu: { letter: 'q', acts: ['m'], pick: true },
  dialog: { letter: 'd', acts: [''] },
  quota: { letter: 'u', acts: ['', 'v'], pick: false },
  stopped: { letter: 's', acts: [''] },
} satisfies Record<RowKind, { letter: string; acts: readonly NoticeRowCard['act'][]; pick?: boolean }>))

/** [value] as the menu's 1 to 3 choices, each key once and each label as a dial keeps it; null for anything else. */
function optsOf(value: unknown): MenuOpt[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > ROW_OPTS_MAX) return null
  const opts: MenuOpt[] = []
  for (const each of value) {
    if (!isObject(each) || !isMenuKey(each.key)) return null
    const { key, label } = each
    if (typeof label !== 'string' || label === '' || dialText(label, ROW_LABEL_MAX_BYTES) !== label) return null
    opts.push({ key, label })
  }
  return new Set(opts.map(({ key }) => key)).size === opts.length ? opts : null
}

/** [value] as the 1 to 2 times a row says; null for anything else. */
function timesOf(value: unknown): SaidTime[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > ROW_TIMES_MAX) return null
  const times: SaidTime[] = []
  for (const each of value) {
    if (!isObject(each) || !Number.isSafeInteger(each.at) || Math.abs(each.at as number) > DATE_MAX_MS) return null
    if (typeof each.said !== 'string' || !SAID.test(each.said)) return null
    times.push({ at: each.at as number, said: each.said })
  }
  return times
}

/** A row card from another computer, or null when any field is past its bound. Its line and place are taken only as
 *  that computer's row holds them, cut as a dial keeps them, and never cleaned again here: a pane question with a glyph
 *  the round dial lacks reads as it does on its own computer. */
export function parseRowCard(value: unknown): NoticeRowCard | null {
  if (!isObject(value)) return null
  const { id, kind, line, where, act, pick, replaces, sound } = value
  const rule = ROW_KINDS.get(kind)
  if (rule === undefined || typeof id !== 'string' || !ROW_CARD_ID.test(id) || id[0] !== rule.letter) return null
  if (typeof line !== 'string' || line === '' || noticeSummary(line) !== line) return null
  if (typeof where !== 'string' || dialText(where, WHERE_MAX) !== where) return null
  if (!rule.acts.includes(act) || typeof sound !== 'boolean') return null
  if (pick !== undefined && pick !== rule.pick) return null
  const menu = kind === 'menu'
  if (replaces !== undefined && !(menu && typeof replaces === 'string' && QUOTA_ROW_ID.test(replaces))) return null
  const opts = menu ? optsOf(value.opts) : undefined
  const times = value.times === undefined ? undefined : timesOf(value.times)
  const agent = agentOf(value.agent)
  if (times === null || opts === null || (!menu && value.opts !== undefined) || agent === null) return null
  if (opts && Buffer.byteLength(JSON.stringify(line) + JSON.stringify(opts)) > MENU_JSON_MAX_BYTES) return null
  return {
    id, kind: kind as RowKind, line, where, act: act as NoticeRowCard['act'], ...(opts && { opts }),
    ...(pick !== undefined && { pick: pick as boolean }), ...(replaces !== undefined && { replaces: replaces as string }),
    ...(times && { times }), sound, agent,
  }
}

/** [value] as [min] to forty of what [read] reads, each id once; null for anything else. */
function listOf<T extends { id: string }>(value: unknown, min: number, read: (each: unknown) => T | null): T[] | null {
  if (!Array.isArray(value) || value.length < min || value.length > NOTICE_CARDS_MAX) return null
  const items: T[] = []
  for (const each of value) {
    const one = read(each)
    if (!one) return null
    items.push(one)
  }
  return new Set(items.map(({ id }) => id)).size === items.length ? items : null
}

/** A row of a kind a later CLI made: only its kind is read, as its other fields are that CLI's own. */
const ofLaterKind = (value: unknown): boolean => isObject(value) && typeof value.kind === 'string' && value.kind !== ''
  && value.kind.length <= ROW_KIND_MAX && !ROW_KINDS.has(value.kind)

/** [value] as 0 to forty row cards, but for those of a later CLI's kinds: none when a computer older than rows left it
 *  out. */
function rowsOf(value: unknown): Pick<NoticePost, 'rows' | 'skipped'> | null {
  if (value === undefined) return { rows: [] }
  if (!Array.isArray(value) || value.length > NOTICE_CARDS_MAX) return null
  const known = value.filter((each) => !ofLaterKind(each))
  const rows = listOf(known, 0, parseRowCard)
  return rows && { rows, ...(known.length < value.length && { skipped: true }) }
}

/** A `notice_post` from [sender], the machine `noticeSender` accepted, each naming [sender] as its machine: a post of 0
 *  to 40 cards and 0 to 40 rows, at least one card when it has no row and names no `all`, or a sync of 0 to 40 held
 *  card ids and 0 to 40 held row ids. `all` comes only on a post that is not restored and carries no card. */
export function parseNoticePost(payload: Record<string, unknown>, sender: string): NoticePost | NoticeSync | Refused<'malformed' | 'mismatch'> {
  const { kind, machineId, restored, all } = payload
  if (kind !== 'post' && kind !== 'sync') return MALFORMED
  if (machineId !== sender) return MISMATCH
  if (kind === 'sync') {
    const held = idsOf(payload.held, 0, NOTICE_CARD_ID)
    const heldRows = payload.heldRows === undefined ? undefined : idsOf(payload.heldRows, 0, ROW_CARD_ID)
    return held && heldRows !== null ? { kind, machineId: sender, held, ...(heldRows && { heldRows }) } : MALFORMED
  }
  const read = rowsOf(payload.rows)
  if (read === null || typeof restored !== 'boolean' || (all !== undefined && (all !== true || restored))) return MALFORMED
  const cards = listOf(payload.cards, read.rows.length === 0 && !read.skipped && all === undefined ? 1 : 0, cardOf)
  if (cards === null || (all === true && cards.length > 0)) return MALFORMED
  return { kind, machineId: sender, restored, cards, ...read, ...(all === true && { all }) }
}

/** A host's answer to a post; null for anything else, an error included, which is never a take. */
export function parseNoticePostAnswer(payload: Record<string, unknown>): NoticePostAnswer | null {
  const taken = idsOf(payload.taken, 0, ...ANY_ID)
  const limited = idsOf(payload.limited, 0, ...ANY_ID)
  const { dial } = payload
  return taken && limited && typeof dial === 'boolean' ? { taken, limited, dial } : null
}

/** The answer of [from] to a sync: its open cards and rows as a restored post from it, 0 to 40 of each, and 0 to 40
 *  card ids and 0 to 40 row ids it no longer holds, none named by a computer older than rows; null for anything else. */
export function parseNoticeSyncAnswer(payload: Record<string, unknown>, from: string): NoticeSyncAnswerRead | null {
  const { post } = payload
  if (!isObject(post) || post.kind !== 'post' || post.machineId !== from || post.restored !== true) return null
  if (post.all !== undefined) return null
  const cards = listOf(post.cards, 0, cardOf)
  const read = rowsOf(post.rows)
  const gone = idsOf(payload.gone, 0, NOTICE_CARD_ID)
  const goneRows = payload.goneRows === undefined ? undefined : idsOf(payload.goneRows, 0, ROW_CARD_ID)
  if (!cards || !read || !gone || goneRows === null) return null
  return { post: { kind: 'post', machineId: from, restored: true, cards, ...read }, gone, ...(goneRows && { goneRows }) }
}

/** A host's Reply or ✕ on a card or a row: its words, 1 to 16,384 bytes, or the close; or its pick of one of the menu's
 *  choices, on a row alone. Exactly one of them; null for anything else. */
export function parseNoticeAnswer(payload: Record<string, unknown>): NoticeAnswer | null {
  const { id, reply, close, pick } = payload
  if (typeof id !== 'string' || !ANY_ID.some((pattern) => pattern.test(id))) return null
  if (pick !== undefined) return ROW_CARD_ID.test(id) && isMenuKey(pick) && reply === undefined && close === undefined ? { id, pick } : null
  if (close === true && reply === undefined) return { id, close: true }
  if (close !== undefined || typeof reply !== 'string' || reply === '' || Buffer.byteLength(reply) > NOTICE_REPLY_MAX_BYTES) return null
  return { id, reply }
}

/** The card's home's answer to a host's Reply or ✕: its outcome, and its words cleaned as a dial draws them, within a
 *  card's line; null for anything else, a refusal included. */
export function parseNoticeAnswerOutcome(payload: Record<string, unknown>): NoticeAnswerOutcome | null {
  const { outcome, message } = payload
  if (!OUTCOMES.has(outcome)) return null
  const told = outcome as NoticeAnswerOutcome['outcome']
  if (message === undefined) return { outcome: told }
  const words = textOf(message, NOTICE_LINE_MAX_BYTES)
  return words === null ? null : { outcome: told, message: words }
}

/** A card's or row's home closing 1 to 40 of its cards and rows, naming [sender] as its machine. */
export function parseNoticeClose(payload: Record<string, unknown>, sender: string): NoticeClose | Refused<'malformed' | 'mismatch'> {
  if (payload.machineId !== sender) return MISMATCH
  const ids = idsOf(payload.ids, 1, ...ANY_ID)
  return ids ? { machineId: sender, ids } : MALFORMED
}
