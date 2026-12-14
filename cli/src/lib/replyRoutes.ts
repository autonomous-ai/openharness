import type { HourlyCounts } from './hourlyCounts.js'
import { PLATE_RESULT, rpcResultType } from './relayFrames.js'

/** Every client's own wait is 20-30 s, so a record older than 10 minutes waits for nothing; 1,024 bounds one relay
 *  entry's map whatever its clients send (#5299). */
export const REPLY_RECORDS_MAX = 1_024
export const REPLY_RECORD_AGE_MS = 10 * 60_000

export type ReplyCount = 'routed' | 'unrecorded' | 'gone' | 'evicted'
/** In the order of the hourly line, whose prefix is '[relay] replies hour'. */
export const REPLY_COUNTS: readonly ReplyCount[] = ['routed', 'unrecorded', 'gone', 'evicted']

export type ReplyRoute<C> = { kind: 'to'; clients: C[] } | { kind: 'drop' } | { kind: 'all' }

type ReplyRecord<C> = { clients: Set<C>; types: Set<string>; at: number }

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

  constructor(
    private readonly counts: HourlyCounts<ReplyCount>,
    private readonly now: () => number,
  ) {}

  /** `client` sent a `type` request carrying `requestId`. Its reply types are rpcResultType(type), and for
   *  terminal_open also terminal_ready and terminal_error. Records 10 minutes old are dropped first, then the oldest
   *  past REPLY_RECORDS_MAX, each one counted `evicted`. The same id again adds the client and moves the record to
   *  the newest. */
  record(client: C, type: string, requestId: string): void {
    const at = this.now()
    for (const [id, record] of this.records) {
      if (at - record.at < REPLY_RECORD_AGE_MS) break
      this.evict(id)
    }
    const record = this.records.get(requestId)
    if (record) this.records.delete(requestId)
    const next = record ?? { clients: new Set<C>(), types: new Set<string>(), at }
    next.clients.add(client)
    for (const t of replyTypes(type)) next.types.add(t)
    next.at = at
    this.records.set(requestId, next)
    if (this.records.size > REPLY_RECORDS_MAX) this.evict(this.records.keys().next().value as string)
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
    this.records.delete(requestId)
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
    // A walk over at most REPLY_RECORDS_MAX records, once a client leaves: no index to keep on every request.
    for (const record of this.records.values()) record.clients.delete(client)
  }

  get size(): number {
    return this.records.size
  }

  private evict(requestId: string): void {
    this.records.delete(requestId)
    this.counts.count('evicted')
  }
}
