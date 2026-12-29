/**
 * A shared agent's chat, read for a guest (#5676): the turns since the guest's grant began, as the phone's Chat draws
 * them, read from the owner's daemon over Share's own chat lines (`session_get`, chatLinks.ts).
 *
 * - **A turn is the unit.** History events carry no time, so a grant's start is a place in the transcript: its mark, the
 *   newest turn's cursor when the grant began (grants.ts). The core pages a transcript a turn at a time, from a turn's
 *   first line (lib/transcriptPages.ts `pageBefore`), so `session_get {limit: 1}` is one turn and its `oldestCursor`
 *   names that turn. A read walks back a turn at a time and stops at the mark, which it leaves out: the turn that was
 *   running when the grant began is never shown, however it grows (Q1: the turns since the grant began).
 * - **`before` is never trusted.** Whichever cursor a page starts from, the walk still ends at the mark, and a walk that
 *   reaches the session's start without meeting it shows nothing: it began older than the mark (a cursor of another
 *   session), or the transcript is no longer the one the mark was read in. Share hands a guest only cursors it gave
 *   (chatLive.ts), so a forged one never reaches the core.
 * - **No cursor, no Chat.** Share tells a turn after the mark from one before it by the cursor alone, so a session whose
 *   engine gives none shows nothing, and a turn with none ends a page (A6). Claude Code and Codex give cursors. A
 *   session with no turn yet needs none: it is its start, whatever its page names (a session just after `/clear`
 *   names none, #5676).
 * - **A cut ends a walk.** The core cuts a turn too long for one page inside it and says so (`clipped`): the cut page's
 *   cursor names no turn's start, so the mark's own turn grown past a page, or a mark taken at a cut no page names once
 *   its turn grew, would never be met, and the walk would read on into the turns before the grant. A walk ends at a
 *   cut as at the mark, showing none of it: it meets the cut no later than the mark's turn, so all it holds is after.
 */
import { ChatUnavailable, type ChatRequests } from './chatLinks.js'
import type { ChatMark } from './grants.js'

/** A page's bounds (A2): one frame to the guest's phone, read in a time the phone waits for. */
export const CHAT_PAGE_TURNS = 40
export const CHAT_PAGE_MAX_BYTES = 256 * 1024
export const CHAT_TEXT_MAX_BYTES = 64 * 1024
export const CHAT_PAGE_DEADLINE_MS = 10_000
/** The mark's bound on a cursor (grants.ts): a longer one could not be saved as a mark, so it is no cursor. */
const CURSOR_MAX = 256
/** As the phone sums a tool's input (mobile chat_transcript.dart `toolInputSummary`). */
const SUMMARY_KEYS = ['command', 'cmd', 'file_path', 'path', 'pattern', 'query', 'url', 'description', 'prompt']
const SUMMARY_MAX = 160

export interface ChatEvent {
  type: 'user_message' | 'text_delta' | 'tool_start' | 'tool_end' | 'turn_started' | 'turn_ended'
  payload: Record<string, unknown>
}
/** `cut`: the page starts inside a turn too long for one page; its events are none (see the top). */
export interface Turn { cursor: string; events: ChatEvent[]; hasMore: boolean; cut?: true }
export interface ChatPage { events: ChatEvent[]; before?: string; more: boolean }

export const NO_CURSOR = 'no_cursor'
/** What a history page holds outside any turn (engines/kit/events.ts): the replay's closing `done`, which the core
 *  leaves on the newest page alone, and a compaction's notice. */
const OUTSIDE_TURNS = new Set<unknown>(['done', 'context_compact'])

/**
 * What a guest gets of a history event: the fields the phone's Chat draws, and nothing else. Thinking, images, tool
 * output, compaction and the rest stay on the owner's computer.
 */
export function chatEvent(event: unknown): ChatEvent | null {
  const { type, payload } = (event ?? {}) as { type?: unknown; payload?: unknown }
  const p = (payload ?? {}) as Record<string, unknown>
  switch (type) {
    case 'user_message':
      return typeof p.content === 'string' ? { type, payload: { content: clip(p.content) } } : null
    case 'text_delta':
      return typeof p.content === 'string'
        ? { type, payload: { content: clip(p.content), ...(p.commentary === true ? { commentary: true } : {}) } } : null
    case 'tool_start':
      return isTool(p) ? { type, payload: { id: p.id, tool: p.tool, input: toolSummary(p.input) } } : null
    case 'tool_end':
      return isTool(p) ? { type, payload: { id: p.id, tool: p.tool, isError: p.isError === true } } : null
    default:
      return null
  }
}

/** What a tool was given, in a line: the command, the file, the search, whichever it has. Ported from the phone, so a
 *  guest's row reads as the owner's does. */
export function toolSummary(input: unknown): string {
  const cut = (text: string) => {
    const line = text.trim().split('\n')[0]
    return line.length > SUMMARY_MAX ? `${line.slice(0, SUMMARY_MAX - 1)}…` : line
  }
  if (typeof input === 'string') return cut(input)
  if (!input || typeof input !== 'object' || Array.isArray(input)) return ''
  const fields = input as Record<string, unknown>
  for (const key of SUMMARY_KEYS) {
    const value = fields[key]
    if (typeof value === 'string' && value.trim()) return cut(value)
    if (Array.isArray(value) && value.length) return cut(value.join(' '))
  }
  for (const value of Object.values(fields)) if (typeof value === 'string' && value.trim()) return cut(value)
  return ''
}

/**
 * The turn before [before] (else the newest), as a guest gets it. Null where nothing lies before: a stale cursor, or a
 * page with no turn in it and none behind it, whatever cursor it names: an empty session's newest page holds the
 * replay's `done` alone. A page with anything of a turn, a guest's or not, or with turns behind it, is a turn all the
 * same: taken for the session's start, it would make a mark from which the guest reads every turn before the grant.
 */
export async function turnBefore(requests: ChatRequests, sessionId: string, before?: string,
  within?: number): Promise<Turn | null | typeof NO_CURSOR> {
  const reply = await requests.request('session_get', { sessionId, limit: 1, ...(before === undefined ? {} : { before }) }, within)
  // The daemon's code is not said: the guest is told only that Chat is unavailable.
  if (reply.error) throw new ChatUnavailable('Harness could not read the history.')
  const events: unknown[] = Array.isArray(reply.events) ? reply.events : []
  const hasMore = reply.hasMore === true
  const turnless = events.every((event) => OUTSIDE_TURNS.has((event as { type?: unknown } | null)?.type))
  if (reply.staleCursor === true || (turnless && !hasMore)) return null
  const cursor = reply.oldestCursor
  if (typeof cursor !== 'string' || !cursor.length || cursor.length > CURSOR_MAX) return NO_CURSOR
  if (reply.clipped === true) return { cursor, events: [], hasMore, cut: true }
  return { cursor, events: events.map(chatEvent).filter((event) => event !== null), hasMore }
}

/** Where [sessionId]'s transcript stands now: its newest turn, or its start when it has none (A5). Null while its newest
 *  turn has no cursor (A6): taken as the session's start, the mark would show the guest every turn before the grant
 *  once the engine gives cursors, so none is saved and a later pass takes it. */
export async function markOf(requests: ChatRequests, sessionId: string | null): Promise<ChatMark | null> {
  if (sessionId === null) return { sessionId: null, cursor: null }
  const newest = await turnBefore(requests, sessionId)
  return newest === NO_CURSOR ? null : { sessionId, cursor: newest?.cursor ?? null }
}

/**
 * A page of [at.sessionId]'s turns after the mark, newest first, its events oldest first, from [at.before] when given.
 * The mark's session reads back to the mark; a later session is live-only: the page is empty, and only says where live
 * begins (A4).
 */
export async function chatPage(requests: ChatRequests,
  at: { sessionId: string; mark: ChatMark; before?: string }, now: () => number = Date.now): Promise<ChatPage> {
  const { sessionId, mark, before } = at
  const inMark = sessionId === mark.sessionId
  // A null cursor is the session's start: it was empty when the grant began (A5).
  const stopAt = inMark ? mark.cursor : null
  const started = now()
  const kept: ChatEvent[][] = []
  let oldest: string | undefined
  // The JSON of the page's events: its brackets, and a comma or bracket counted with each event.
  let used = 1
  let more = false
  let reachedStart = false
  for (let asked = before, first = true; ; asked = oldest, first = false) {
    let turn: Turn | null | typeof NO_CURSOR
    try {
      // Each read gets only what is left of the page's time (A2), its wait for a read slot counted (chatLive.ts).
      turn = await turnBefore(requests, sessionId, asked, CHAT_PAGE_DEADLINE_MS - (now() - started))
    } catch (error) {
      // A later read that fails or runs out of time ends the page with the turns it has; with none, the page fails.
      if (first) throw error
      more = true
      break
    }
    if (turn === NO_CURSOR) {
      if (first) return { events: [], more: false }
      break
    }
    if (turn === null) { reachedStart = true; break }
    if (!inMark || turn.cursor === stopAt || turn.cut) break
    const fit = newestThatFit(turn.events, CHAT_PAGE_MAX_BYTES - used)
    if (fit.events.length < turn.events.length) {
      // A turn too large for a page alone gives its newest events; any other waits for the next page.
      if (first) { kept.push(fit.events); oldest = turn.cursor }
      more = true
      break
    }
    kept.push(turn.events)
    used += fit.bytes
    oldest = turn.cursor
    if (!turn.hasMore) { reachedStart = true; break }
    if (kept.length >= CHAT_PAGE_TURNS || now() - started >= CHAT_PAGE_DEADLINE_MS) { more = true; break }
  }
  if (reachedStart && stopAt !== null) return { events: [], more: false }
  return { events: kept.reverse().flat(), ...(oldest === undefined ? {} : { before: oldest }), more }
}

function isTool(p: Record<string, unknown>): p is { id: string; tool: string } & Record<string, unknown> {
  return typeof p.id === 'string' && typeof p.tool === 'string'
}

/** [text] cut to 64 KiB of UTF-8, back to a character's first byte so none is cut in half. */
function clip(text: string): string {
  if (Buffer.byteLength(text) <= CHAT_TEXT_MAX_BYTES) return text
  const bytes = Buffer.from(text)
  let end = CHAT_TEXT_MAX_BYTES
  while ((bytes[end] & 0xc0) === 0x80) end--
  return bytes.subarray(0, end).toString()
}

/** The newest of [events] whose JSON fits in [room] bytes, each counted with its comma. */
function newestThatFit(events: ChatEvent[], room: number): { events: ChatEvent[]; bytes: number } {
  let bytes = 0
  let start = events.length
  while (start > 0) {
    const size = Buffer.byteLength(JSON.stringify(events[start - 1])) + 1
    if (bytes + size > room) break
    bytes += size
    start--
  }
  return { events: events.slice(start), bytes }
}
