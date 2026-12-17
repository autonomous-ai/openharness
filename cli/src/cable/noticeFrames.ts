// The cards between computers of one account (docs/plans/2026-12-17-notify-across-machines-design.md §4): who may send
// them, and each frame and answer another computer sends, read here before any other code sees it. A field past its bound
// refuses the whole frame and is never cut, so a host shows what the card's home wrote or nothing.

import type { Asker } from '../core/api.js'
import { NOTICE_CARD_ID, NOTICE_FULL_MAX_BYTES, NOTICE_LINE_MAX_BYTES, type NoticeKind } from '../lib/dialNotice.js'
import { roundDrawable } from './roundGlyphs.js'

/** A post's cards, a sync's ids, a close's ids and an answer's: the devices keep forty cards (notices.ts
 *  NOTICES_PENDING_MAX). */
export const NOTICE_CARDS_MAX = 40
/** An agent's name, in letters. */
export const NOTICE_NAME_MAX = 64
export const NOTICE_REPLY_MAX_BYTES = 16_384

export interface NoticePostCard {
  id: string; kind: NoticeKind; line: string; full?: string; sound: boolean
  agent: { id: string; name: string; engine?: 'claude' | 'codex'; pane: boolean }
}
export interface NoticePost { kind: 'post'; machineId: string; restored: boolean; cards: NoticePostCard[] }
export interface NoticeSync { kind: 'sync'; machineId: string; held: string[] }
export interface NoticePostAnswer { taken: string[]; limited: string[]; dial: boolean }
/** Its post is always restored: a sync's cards show and never ring. */
export interface NoticeSyncAnswer { post: NoticePost; gone: string[] }
export type NoticeAnswer = { id: string; reply: string } | { id: string; close: true }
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

/** [value] as [min] to forty card ids, each once; null for anything else. */
function idsOf(value: unknown, min: number): string[] | null {
  if (!Array.isArray(value) || value.length < min || value.length > NOTICE_CARDS_MAX) return null
  if (!value.every((id) => typeof id === 'string' && NOTICE_CARD_ID.test(id))) return null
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

/** [value] as [min] to forty cards, each id once; null for anything else. */
function cardsOf(value: unknown, min: number): NoticePostCard[] | null {
  if (!Array.isArray(value) || value.length < min || value.length > NOTICE_CARDS_MAX) return null
  const cards: NoticePostCard[] = []
  for (const each of value) {
    const card = cardOf(each)
    if (!card) return null
    cards.push(card)
  }
  return new Set(cards.map(({ id }) => id)).size === cards.length ? cards : null
}

/** A `notice_post` from [sender], the machine `noticeSender` accepted: a post of 1 to 40 cards or a sync of 0 to 40
 *  held ids, each naming [sender] as its machine. */
export function parseNoticePost(payload: Record<string, unknown>, sender: string): NoticePost | NoticeSync | Refused<'malformed' | 'mismatch'> {
  const { kind, machineId, restored } = payload
  if (kind !== 'post' && kind !== 'sync') return MALFORMED
  if (machineId !== sender) return MISMATCH
  if (kind === 'sync') {
    const held = idsOf(payload.held, 0)
    return held ? { kind, machineId: sender, held } : MALFORMED
  }
  const cards = cardsOf(payload.cards, 1)
  return cards && typeof restored === 'boolean' ? { kind, machineId: sender, restored, cards } : MALFORMED
}

/** A host's answer to a post; null for anything else, an error included, which is never a take. */
export function parseNoticePostAnswer(payload: Record<string, unknown>): NoticePostAnswer | null {
  const taken = idsOf(payload.taken, 0)
  const limited = idsOf(payload.limited, 0)
  const { dial } = payload
  return taken && limited && typeof dial === 'boolean' ? { taken, limited, dial } : null
}

/** The answer of [from] to a sync: its open cards as a restored post from it, 0 to 40, and 0 to 40 ids it no longer
 *  holds; null for anything else. */
export function parseNoticeSyncAnswer(payload: Record<string, unknown>, from: string): NoticeSyncAnswer | null {
  const { post } = payload
  if (!isObject(post) || post.kind !== 'post' || post.machineId !== from || post.restored !== true) return null
  const cards = cardsOf(post.cards, 0)
  const gone = idsOf(payload.gone, 0)
  return cards && gone ? { post: { kind: 'post', machineId: from, restored: true, cards }, gone } : null
}

/** A host's Reply or ✕ on a card: its words, 1 to 16,384 bytes, or the close, never both; null for anything else. */
export function parseNoticeAnswer(payload: Record<string, unknown>): NoticeAnswer | null {
  const { id, reply, close } = payload
  if (typeof id !== 'string' || !NOTICE_CARD_ID.test(id)) return null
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

/** A card's home closing 1 to 40 of its cards, naming [sender] as its machine. */
export function parseNoticeClose(payload: Record<string, unknown>, sender: string): NoticeClose | Refused<'malformed' | 'mismatch'> {
  if (payload.machineId !== sender) return MISMATCH
  const ids = idsOf(payload.ids, 1)
  return ids ? { machineId: sender, ids } : MALFORMED
}
