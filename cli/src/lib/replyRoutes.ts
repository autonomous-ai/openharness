import type { HourlyCounts } from './hourlyCounts.js'
import { PLATE_RESULT, rpcResultType } from './relayFrames.js'

/** Every client's own wait is 20-30 s, so a record older than 10 minutes waits for nothing; 1,024 bounds one relay
 *  entry's map whatever its clients send (#5299). */
export const REPLY_RECORDS_MAX = 1_024
export const REPLY_RECORD_AGE_MS = 10 * 60_000
/** Every real id is under 100 characters (Desktop dsk_ + 32 hex, UUIDs, sharedTabs' op:machine/agent) and every real
 *  type under 40; past these a frame is not recorded and its reply goes to every client, as an unrecorded one does.
 *  They keep one record small: a frame's id and type may each be up to LOCAL_JSON_MAX_BYTES. */
export const REPLY_ID_MAX_CHARS = 128
export const REPLY_TYPE_MAX_CHARS = 64
/** The largest real set is terminal_open's: terminal_open_result, terminal_ready, terminal_error. */
export const REPLY_TYPES_MAX = 3

export type ReplyCount = 'routed' | 'unrecorded' | 'gone' | 'evicted'
/** In the order of the hourly line, whose prefix is '[relay] replies hour'. */
export const REPLY_COUNTS: readonly ReplyCount[] = ['routed', 'unrecorded', 'gone', 'evicted']

export type ReplyRoute<C> = { kind: 'to'; clients: C[] } | { kind: 'drop' } | { kind: 'all' }

type ReplyRecord<C> = { clients: Set<C>; types: Set<string>; at: number }

/** The holder of the records whose askers have all left. */
const GONE = Symbol('asker gone')
type Holder<C> = C | typeof GONE

const TERMINAL_OPEN_REPLIES = ['terminal_ready', 'terminal_error']

function replyTypes(type: string): string[] {
  const result = rpcResultType(type)
  return type === 'terminal_open' ? [result, ...TERMINAL_OPEN_REPLIES] : [result]
}

function replyShaped(type: string): boolean {
  return type.endsWith('_result') || type === PLATE_RESULT || TERMINAL_OPEN_REPLIES.includes(type)
}

/** Which client of a relay entry asked for each reply, so a reply reaches its asker alone and no other window reads
 *  it (#5299: an idle Desktop got every agent_messages_result the messages service asked for). */
export class ReplyRoutes<C> {
  /** Insertion order is age order: a record asked again moves to the end with a new time. */
  private readonly records = new Map<string, ReplyRecord<C>>()
  /** Each client's record ids, oldest first, and GONE's: whom the cap takes from. */
  private readonly held = new Map<Holder<C>, Set<string>>()

  constructor(
    private readonly counts: HourlyCounts<ReplyCount>,
    private readonly now: () => number,
  ) {}

  /** `client` sent a `type` request carrying `requestId`. Its reply types are rpcResultType(type), and for
   *  terminal_open also terminal_ready and terminal_error, at most REPLY_TYPES_MAX for one id. An id or type past its
   *  bound is not recorded. Records 10 minutes old are dropped first; at REPLY_RECORDS_MAX a new id first drops the
   *  oldest record of the largest holder; each one counted `evicted`. The same id again adds the client and moves the
   *  record to the newest. */
  record(client: C, type: string, requestId: string): void {
    if (requestId.length > REPLY_ID_MAX_CHARS || type.length > REPLY_TYPE_MAX_CHARS) return
    const at = this.now()
    for (const [id, record] of this.records) {
      if (at - record.at < REPLY_RECORD_AGE_MS) break
      this.evict(id)
    }
    let record = this.records.get(requestId)
    if (record) {
      this.records.delete(requestId)
      if (record.clients.size === 0) this.release(GONE, requestId)
    } else {
      // The largest holder, never the oldest record of all: a client that floods the entry is the largest, so it
      // pushes out its own records and never another client's, whose replies would then reach every client (#5299
      // review). A client that holds none still records. Asker-gone records are one holder, so a flooder that left
      // is taken from too. The walk is over the entry's clients, and only when the records are full.
      if (this.records.size >= REPLY_RECORDS_MAX) this.evict(this.oldestOfLargest())
      record = { clients: new Set<C>(), types: new Set<string>(), at }
    }
    record.clients.add(client)
    this.hold(client, requestId)
    // Bounded so one id sent again with ever new types cannot grow; the refreshed time keeps a record only of its own
    // client's, which the cap takes from that client first.
    for (const t of replyTypes(type)) if (record.types.size < REPLY_TYPES_MAX) record.types.add(t)
    record.at = at
    this.records.set(requestId, record)
  }

  /** A frame from the machine. Of a recorded reply type for its id: 'to' the record's clients, or 'drop' when it
   *  has none left (counted routed / gone); the record goes either way. Anything else: 'all', the record kept; a
   *  reply-shaped frame with a string id and no record is counted unrecorded. */
  route(type: string, requestId: unknown): ReplyRoute<C> {
    if (typeof requestId !== 'string') return { kind: 'all' }
    const record = this.records.get(requestId)
    if (!record) {
      // Today's fan-out: never a lost reply to a client still waiting whose record the cap or the age took.
      if (replyShaped(type)) this.counts.count('unrecorded')
      return { kind: 'all' }
    }
    // Never by id alone: commander_question_close carries the id the TUI's question_response sent, and every
    // window needs that close.
    if (!record.types.has(type)) return { kind: 'all' }
    this.remove(requestId)
    if (record.clients.size === 0) {
      // Its asker has gone: broadcasting the late reply would hand it to the clients this map keeps it from.
      this.counts.count('gone')
      return { kind: 'drop' }
    }
    this.counts.count('routed')
    return { kind: 'to', clients: [...record.clients] }
  }

  /** `client` left the entry (detached, or its socket refused a frame): out of every record. A record left with no
   *  client stays as "asker gone" until its reply, 10 minutes or the cap. */
  left(client: C): void {
    const ids = this.held.get(client)
    if (!ids) return
    this.held.delete(client)
    for (const id of ids) {
      const record = this.records.get(id)
      if (!record) continue
      record.clients.delete(client)
      if (record.clients.size === 0) this.hold(GONE, id)
    }
  }

  get size(): number {
    return this.records.size
  }

  private evict(requestId: string): void {
    this.remove(requestId)
    this.counts.count('evicted')
  }

  private remove(requestId: string): void {
    const record = this.records.get(requestId)
    if (!record) return
    this.records.delete(requestId)
    if (record.clients.size === 0) this.release(GONE, requestId)
    for (const client of record.clients) this.release(client, requestId)
  }

  /** Moves `requestId` to the newest of `holder`'s. */
  private hold(holder: Holder<C>, requestId: string): void {
    let ids = this.held.get(holder)
    if (!ids) this.held.set(holder, ids = new Set())
    ids.delete(requestId)
    ids.add(requestId)
  }

  private release(holder: Holder<C>, requestId: string): void {
    const ids = this.held.get(holder)
    if (!ids) return
    ids.delete(requestId)
    if (ids.size === 0) this.held.delete(holder)
  }

  private oldestOfLargest(): string {
    let largest: Set<string> | undefined
    for (const ids of this.held.values()) if (!largest || ids.size > largest.size) largest = ids
    return largest!.values().next().value as string
  }
}
