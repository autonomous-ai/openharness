/**
 * OpenClaw's transcript reader: its live tail and its history.
 *
 * OpenClaw keeps every conversation in its agent database (`openclaw-agent.sqlite`, schema 27), written by the
 * Gateway. A key (`agent:<id>:<key>`) points at its current window (`session_nodes.current_session_id`), and a
 * window's rows are `transcript_events`, keyed `(session_id, seq)`, each as JSON text or zstd-compressed JSON. This
 * reader polls every second, as `OpencodeReader` does, through `sqliteReadAll` on the cached read-only `node:sqlite`
 * handle: in the core, on its read threads (lib/sqliteThread.ts), never on its own thread (#4066). A poll that finds
 * the store's files as the last read left them reads nothing, so a bound idle pane costs a stat a second. There is no
 * `sqlite3` CLI fallback: the CLI's `-json` output mangles the compressed blobs. Rows are read a page at a time, the
 * page bounded by bytes as well as rows (lib/sqlitePage.ts, #4188), so a read holds one page, a poll reads up to 500
 * rows, a long backlog drains over a few polls, and a row over the row cap is stepped past, said once.
 *
 * What the recorded fixtures (`__fixtures__/`, OpenClaw 2026.11.2) taught it:
 *  - Rewind makes a new window and copies every old row into it, ids and all. A new window is read from its start
 *    and an event whose id was already emitted is dropped, so a copied row is never emitted twice.
 *  - `/reset` keeps the window and appends a `reset` event, so the tail simply continues.
 *  - A rewrite inside a window bumps `transcript_rewrite_watermarks.generation`. Then the active branch
 *    (`session_transcript_active_events`) is read again and only what it has not emitted is emitted: rows the
 *    rewrite left off the branch never are.
 *  - Hidden rows (the system prompt's tool catalog, runtime context, cache bookkeeping) carry their custom type in
 *    `navigation_custom_type`, or, on a compressed row, in `navigation_json`, so they are dropped in SQL before
 *    any decompression. A plain row may carry it in neither, so a parsed record is checked again.
 *
 * The live tail follows `seq`, not the active-events table: OpenClaw can rebuild that projection after the row is
 * written, and a cursor over it would step past a row that becomes active later. It owns no turn state: that is
 * the normalizer's (normalizer.ts), which it hands what was there at attach, and the key's status.
 */
import { statSync } from 'node:fs'
import * as zlib from 'node:zlib'
import { errorKind, sid } from '../../lib/log.js'
import { builtinSqlite } from '../../lib/sqliteBuiltin.js'
import { PAGE_ROWS, readStorePage, readStorePages, utf8Bytes, type StorePage } from '../../lib/sqlitePage.js'
import { sqliteReadAll, type SqliteParam, type SqliteRow } from '../../lib/sqliteRead.js'
import { OPENCLAW_COLUMNS } from './contract.js'

/** One transcript row: the window it was read from, its place there and the event OpenClaw wrote. */
export type OpenclawEvent = { windowId: string; seq: number; record: Record<string, unknown> }

/**
 * Why OpenClaw's store cannot be read. `missing`: this Node has no `node:sqlite` or no zstd (OpenClaw needs Node
 * 24, Harness ships it). `unsupported`: a column the reader reads is gone, a version it does not read yet.
 * `transient`: locked, mid-checkpoint or replaced; read again on the next poll.
 */
class OpenclawReadError extends Error {
  constructor(readonly reason: 'missing' | 'unsupported' | 'transient', options?: ErrorOptions) {
    super(`openclaw store ${reason}`, options)
  }
}

const POLL_MS = 1_000
/** A store whose files did not change is read this often all the same: a write a file's stamp could miss is late, never lost. */
const QUIET_READ_MS = 10_000
/** How long a read waits on a lock: kept short, as in sqliteRead, for a read on the caller's thread. */
const BUSY_TIMEOUT_MS = 250
/** Windows followed back through `previous_session_id`, and the guard against a cycle. */
const MAX_WINDOWS = 64
/**
 * The store's bound on a compressed row (its CHECK on `event_utf8_bytes`), so a corrupt frame cannot inflate without
 * limit. It bounds no plain row: OpenClaw writes an event over 4 MiB as plain `event_json`, with no bound at all.
 */
const MAX_EVENT_BYTES = 4 * 1024 * 1024
/** Unreadable rows remembered so each is logged once; forgotten past this many. */
const MAX_LOGGED = 1_000
/**
 * Event ids a reader remembers (about 50 B each). Past this many the oldest are forgotten: a rewind of a conversation
 * that long could show its oldest copied rows again, which beats a reader whose memory grows for the pane's life.
 */
const MAX_EMITTED = 100_000

/** Rows the model sees but a person never does (recorded in every scenario's fixture). */
const HIDDEN = ['openclaw.system-prompt', 'openclaw.runtime-context', 'openclaw.cache-ttl', 'openclaw:bootstrap-context:full']
const HIDDEN_SQL = `coalesce(t.navigation_custom_type, CASE WHEN json_valid(t.navigation_json) THEN json_extract(t.navigation_json, '$.navigation.customType') END) IN (${HIDDEN.map((type) => `'${type}'`).join(', ')})`
/** A page of a window's rows; a hidden one comes back without its payload, so only the cursor moves past it. */
export const eventsPage = (where: string, params: SqliteParam[]): StorePage => ({
  table: 'transcript_events', where, params, key: [{ as: 'seq', sql: 't.seq' }],
  columns: [{ as: 'hidden', sql: HIDDEN_SQL },
    { as: 'event_json', sql: `CASE WHEN ${HIDDEN_SQL} THEN NULL ELSE t.event_json END` },
    { as: 'event_zstd', sql: `CASE WHEN ${HIDDEN_SQL} THEN NULL ELSE t.event_zstd END` }],
  // A plain row weighs its text. A compressed one weighs what it inflates to, never less than its blob: the store's
  // CHECK bounds both at 4 MiB, and nothing ties event_utf8_bytes to a plain row's length. The stored size counts
  // at most what `decode` inflates: a size past the CHECK (2^62, on an edited store) would put a row that inflates
  // within 4 MiB over the row cap, never read. Summed with `sum() OVER`, two such sizes overflowed and failed the page
  // on every read.
  size: `CASE WHEN ${HIDDEN_SQL} THEN 0 ELSE coalesce(${utf8Bytes('t.event_json')}, max(min(coalesce(t.event_utf8_bytes, 0), ${MAX_EVENT_BYTES}), length(t.event_zstd))) END`,
})
const LIVE = 't.session_id = ?'
/** The window's header (seq 0) and its active branch, in order: an ancestor is always written before its child. */
export const ACTIVE = 't.session_id = ? AND (t.seq = 0 OR EXISTS (SELECT 1 FROM session_transcript_active_events a WHERE a.session_id = t.session_id AND a.event_seq = t.seq))'
/** Every event id of a window, for the windows before it to leave out. */
export const idsPage = (windowId: string): StorePage => ({
  table: 'transcript_events', where: 't.session_id = ?', params: [windowId], key: [{ as: 'seq', sql: 't.seq' }],
  columns: [{ as: 'id', sql: "CASE WHEN json_valid(t.event_json) THEN json_extract(t.event_json, '$.id') WHEN json_valid(t.navigation_json) THEN json_extract(t.navigation_json, '$.navigation.id') END" }],
  // An id is part of one of these two texts: their length bounds it without parsing either twice.
  size: `coalesce(${utf8Bytes('t.event_json')}, 0) + coalesce(${utf8Bytes('t.navigation_json')}, 0)`,
})
const NODE_SQL = 'SELECT n.current_session_id AS window_id, n.status AS status, w.generation AS generation FROM session_nodes n ' +
  'LEFT JOIN transcript_rewrite_watermarks w ON w.session_id = n.current_session_id WHERE n.session_key = ?'
/** The agent's most recently updated window that has a header (seq 0), by `idx_agent_session_windows_updated_at`. */
const NEWEST_WINDOW_SQL = 'SELECT w.session_id AS window_id FROM session_windows w JOIN transcript_events e ON e.session_id = w.session_id AND e.seq = 0 ORDER BY w.updated_at DESC LIMIT 1'
const PREVIOUS_SQL = 'SELECT previous_session_id AS previous FROM session_windows WHERE session_id = ?'
const LAST_SEQ_SQL = 'SELECT max(seq) AS seq FROM transcript_events WHERE session_id = ?'
const COLUMNS_SQL = 'SELECT name FROM pragma_table_info(?)'
const SCHEMA_SQL = "SELECT schema_version AS version, app_version AS app FROM schema_meta WHERE role = 'agent'"
/** SQLite's own schema cookie: it changes with any change to the store's tables, an OpenClaw upgrade's migration too. */
const COOKIE_SQL = 'SELECT schema_version AS cookie FROM pragma_schema_version'

/**
 * The store's files as they stand: any commit changes the WAL's size or mtime, a checkpoint the database's, a rebuild
 * its inode. Null when they cannot be read, and then the poll reads (and says why it fails).
 */
function storeStamp(db: string): string | null {
  try {
    const main = statSync(db)
    const wal = statSync(`${db}-wal`, { throwIfNoEntry: false })
    return `${main.ino}:${main.size}:${main.mtimeMs}|${wal ? `${wal.size}:${wal.mtimeMs}` : ''}`
  } catch {
    return null
  }
}

const zstd = zlib as typeof zlib & { zstdDecompressSync?: (data: Uint8Array, options?: { maxOutputLength?: number }) => Buffer }

interface KeyNode { windowId: string; status: string | null; generation: string | null }
interface Page { events: OpenclawEvent[]; lastSeq: number | null; full: boolean; rows: number }

/** Before any read. No sqlite3 CLI fallback: its -json output mangles the compressed blobs. */
function ensureReadable(): void {
  if (!builtinSqlite() || typeof zstd.zstdDecompressSync !== 'function') {
    throw new OpenclawReadError('missing')
  }
}

function unanswered(db: string, error: unknown): never {
  // A read that failed may be a store whose columns changed under it: check them again on the next read.
  checked.delete(db)
  // On `cause`, so the line that says it names the store's own code (errorKind reads it there), never a message.
  throw new OpenclawReadError('transient', { cause: error })
}

/** A read of ids and numbers, which sqliteReadAll's own reply limit holds. */
async function query(db: string, sql: string, params: SqliteParam[]): Promise<SqliteRow[]> {
  ensureReadable()
  const result = await sqliteReadAll(db, sql, params, { busyTimeoutMs: BUSY_TIMEOUT_MS })
  return result.ok ? result.rows : unanswered(db, result.error)
}

async function storePage(db: string, page: StorePage, after: SqliteParam[] | null) {
  ensureReadable()
  const read = await readStorePage(db, page, after)
  return read.ok ? read : unanswered(db, read.error)
}

async function storePages(db: string, page: StorePage): Promise<SqliteRow[]> {
  ensureReadable()
  const read = await readStorePages(db, page)
  return read.ok ? read.rows : unanswered(db, read.error)
}

const checked = new Map<string, string[]>()
/** Every column the reader reads is there, checked once per store. The schema version is logged, never refused. */
async function ensureSupported(db: string): Promise<void> {
  let missing = checked.get(db)
  if (!missing) {
    missing = []
    for (const [table, columns] of Object.entries(OPENCLAW_COLUMNS)) {
      const have = new Set((await query(db, COLUMNS_SQL, [table])).map((row) => String(row.name)))
      for (const column of columns) if (!have.has(column)) missing.push(`${table}.${column}`)
    }
    checked.set(db, missing)
    console.error(`[openclaw] agent schema ${await schemaVersion(db)}${missing.length ? ` · unsupported, missing ${missing.join(', ')}` : ''}`)
  }
  if (missing.length) throw new OpenclawReadError('unsupported')
}

async function schemaVersion(db: string): Promise<string> {
  try {
    const row = (await query(db, SCHEMA_SQL, []))[0]
    return row ? `${String(row.version)} (OpenClaw ${String(row.app ?? 'unknown')})` : 'unknown'
  } catch {
    return 'unknown'
  }
}

async function readNode(db: string, key: string): Promise<KeyNode | null> {
  const row = (await query(db, NODE_SQL, [key]))[0]
  if (!row || typeof row.window_id !== 'string') return null
  return {
    windowId: row.window_id,
    status: typeof row.status === 'string' ? row.status : null,
    generation: typeof row.generation === 'string' ? row.generation : null,
  }
}

async function lastSeq(db: string, windowId: string): Promise<number> {
  const seq = (await query(db, LAST_SEQ_SQL, [windowId]))[0]?.seq
  return typeof seq === 'number' ? seq : -1
}

const logged = new Set<string>()
function unreadable(key: string, windowId: string, seq: number, why: string): void {
  const id = `${windowId}:${seq}`
  if (logged.has(id)) return
  if (logged.size >= MAX_LOGGED) logged.clear()
  logged.add(id)
  console.error(`[openclaw] ${sid(key)} seq ${seq} unreadable · ${why}`)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function hiddenRecord(record: Record<string, unknown>): boolean {
  return HIDDEN.includes(String(record.customType)) || (record.type === 'custom_message' && record.display === false)
}

/** A row's event as [eventsPage] returns it; null when it is hidden, and why when it cannot be read. */
export function openclawRecord(row: SqliteRow): Record<string, unknown> | string | null {
  // Over the row cap, the page returned its seq alone.
  if (row.page_big) return 'too big'
  if (row.hidden) return null
  // Each step named in fixed words: zstd's own code is not a code-shaped token, so its kind alone says only Error.
  let text: string
  if (typeof row.event_json === 'string') text = row.event_json
  else {
    try { text = zstd.zstdDecompressSync!(row.event_zstd as Uint8Array, { maxOutputLength: MAX_EVENT_BYTES }).toString('utf8') } catch (error) {
      return `zstd · ${errorKind(error)}`
    }
  }
  let record: unknown
  try { record = JSON.parse(text) } catch (error) { return `json · ${errorKind(error)}` }
  if (!isRecord(record)) return 'not an object'
  return hiddenRecord(record) ? null : record
}

/** The row's event, or null when it is hidden or cannot be read (logged once, and the stream goes on). */
function decode(key: string, windowId: string, row: SqliteRow): Record<string, unknown> | null {
  const record = openclawRecord(row)
  if (typeof record !== 'string') return record
  unreadable(key, windowId, Number(row.seq), record)
  return null
}

async function readPage(db: string, key: string, windowId: string, afterSeq: number, where: string): Promise<Page> {
  const page = await storePage(db, eventsPage(where, [windowId]), [afterSeq])
  const events: OpenclawEvent[] = []
  for (const row of page.rows) {
    const record = decode(key, windowId, row)
    if (record) events.push({ windowId, seq: Number(row.seq), record })
  }
  return { events, lastSeq: page.last ? Number(page.last[0]) : null, full: page.full, rows: page.rows.length }
}

/** A window's header and active branch, every page of it. */
async function readActive(db: string, key: string, windowId: string): Promise<OpenclawEvent[]> {
  const events: OpenclawEvent[] = []
  let after = -1
  for (;;) {
    const page = await readPage(db, key, windowId, after, ACTIVE)
    events.push(...page.events)
    if (!page.full || page.lastSeq === null) return events
    after = page.lastSeq
  }
}

/** The key's window and the ones before it, newest first. */
async function windowChain(db: string, windowId: string): Promise<string[]> {
  const chain = [windowId]
  while (chain.length < MAX_WINDOWS) {
    const previous = (await query(db, PREVIOUS_SQL, [chain[chain.length - 1]]))[0]?.previous
    if (typeof previous !== 'string' || chain.includes(previous)) break
    chain.push(previous)
  }
  return chain
}

/**
 * The active branch across the window chain, oldest first. A window that copied an earlier one's rows (rewind,
 * fork) owns them: an earlier window contributes only events no later window holds, so a row a rewind left off
 * the branch never comes back through the window it was copied from.
 */
async function history(db: string, key: string, node: KeyNode): Promise<OpenclawEvent[]> {
  const chain = await windowChain(db, node.windowId)
  const later = new Set<string>()
  const parts: OpenclawEvent[][] = []
  for (const [index, windowId] of chain.entries()) {
    parts.unshift((await readActive(db, key, windowId)).filter((event) => {
      const id = event.record.id
      return typeof id !== 'string' || !later.has(id)
    }))
    if (index < chain.length - 1) {
      for (const row of await storePages(db, idsPage(windowId))) if (typeof row.id === 'string') later.add(row.id)
    }
  }
  return parts.flat()
}

/** Where a count of a key's rows stopped: its window, the last seq read there, and the window's rewrite generation. */
export interface OpenclawCursor { windowId: string; seq: number; generation: string | null }

/**
 * The key's rows since `after`, for a count kept by cursor (lib/agentTokenUsage.ts). In the same window and rewrite
 * generation that is every row past its seq; otherwise (a first read, a new window, a rewrite) it is the whole
 * conversation again, `whole`, and the count starts over. Hidden rows are left out. Null when the key is not there.
 */
export async function readOpenclawSince(db: string, key: string, after: OpenclawCursor | null): Promise<{ events: OpenclawEvent[]; cursor: OpenclawCursor; whole: boolean } | null> {
  await ensureSupported(db)
  const node = await readNode(db, key)
  if (!node) return null
  if (after?.windowId === node.windowId && after.generation === node.generation) {
    const events: OpenclawEvent[] = []
    let seq = after.seq
    for (;;) {
      const page = await readPage(db, key, node.windowId, seq, LIVE)
      events.push(...page.events)
      if (page.lastSeq !== null) seq = page.lastSeq
      if (!page.full) return { events, cursor: { windowId: node.windowId, seq, generation: node.generation }, whole: false }
    }
  }
  // The last seq first: a row written while the history is read is then counted on the next read, never twice.
  const seq = await lastSeq(db, node.windowId)
  return { events: await history(db, key, node), cursor: { windowId: node.windowId, seq, generation: node.generation }, whole: true }
}

/** The key's conversation as OpenClaw holds it now: the active branch, across the window chain. */
export async function readOpenclawHistory(db: string, key: string): Promise<OpenclawEvent[]> {
  await ensureSupported(db)
  const node = await readNode(db, key)
  return node ? history(db, key, node) : []
}

export interface OpenclawReaderDeps {
  db: string
  key: string
  onEvents(events: OpenclawEvent[]): void
  /**
   * What was there the first time the key was read, read silently, with its `session_nodes.status` then: the
   * normalizer folds it so its turn state is the conversation's, and the status says whether a run is still going.
   * Not called for a key that was not there yet when the reader started: its rows are all new, and come as events.
   */
  onHydrated(events: OpenclawEvent[], status: string | null): void
  /**
   * The key's status on every read that caught up with its window. A run that is aborted, fails or times out writes
   * no closing assistant row, and its status not being `running` is what closes its turn.
   */
  onStatus?(status: string | null): void
  /**
   * The store cannot be read: `missing`, never on this Node (the reader has stopped); `unsupported`, not in this
   * version of OpenClaw (the reader waits for the store to change, and says `onRecovered` once it reads it again).
   */
  onFatal?(reason: 'unsupported' | 'missing'): void
  onRecovered?(): void
  /**
   * The header of the agent's newest window, once, when the key has no rows yet: OpenClaw's workspace is the agent's, so
   * it stands for the key's until the key's own header (seq 0) comes as an event.
   */
  onAgentHeader?(record: Record<string, unknown>): void
  /**
   * While this says so, every poll reads, changed files or not: an open turn is closed by the key's status, which takes
   * a second read to trust (live.ts).
   */
  busy?(): boolean
  pollMs?: number
}

export class OpenclawReader {
  private timer: NodeJS.Timeout | null = null
  private stopped = false
  private polling = false
  private cursor: { windowId: string; seq: number } | null = null
  private generation: string | null = null
  /** Whether the key's rows at attach were handed over silently (or the key was new, and there were none). */
  private hydrated = false
  /** A read found the store but not the key: when it comes, its rows are new, and read live from its start. */
  private born = false
  /** The schema cookie of a store found unsupported; read again only once it changes. */
  private unsupported: number | null = null
  /** Event ids already emitted (or seen at attach): a row a rewind copied into a new window is not emitted again. */
  private readonly emitted = new Set<string>()
  private said: 'absent' | 'failing' | null = null
  /** Whether the agent's newest header was looked for, for a key with no rows yet. */
  private borrowed = false
  /** The store's stamp when the last read left nothing to read again, and when that read was. */
  private settled: string | null = null
  private readAt = 0
  private stamp: string | null = null
  /** How many times a poll found the store's files changed: live.ts asks whether the pane can show anything new. */
  changes = 0
  /**
   * Whether the last read that reached the store found the key's node; false until one does, so also for a store
   * that cannot be opened. live.ts asks it while the pane reads a run: a store that never gets the key is not the
   * Gateway's.
   */
  keyFound = false

  constructor(private readonly deps: OpenclawReaderDeps) {}

  /** The first read (silent), then a poll. */
  async start(): Promise<void> {
    await this.tick()
    if (!this.stopped) this.timer = setInterval(() => { void this.tick() }, this.deps.pollMs ?? POLL_MS)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) { clearInterval(this.timer); this.timer = null }
  }

  private async node(): Promise<KeyNode | null> {
    await ensureSupported(this.deps.db)
    const node = await readNode(this.deps.db, this.deps.key)
    if (!node && this.said !== 'absent') {
      this.said = 'absent'
      console.error(`[openclaw] ${sid(this.deps.key)} is not in its agent database yet`)
    }
    return node
  }

  /** Reads the active branch again, and returns the events it holds that were not emitted yet. */
  private async hydrate(node: KeyNode): Promise<OpenclawEvent[]> {
    // The last seq first: a row written while the history is read is then read again, and dropped by its id.
    const seq = await lastSeq(this.deps.db, node.windowId)
    const fresh = (await history(this.deps.db, this.deps.key, node)).filter((event) => this.remember(event))
    this.cursor = { windowId: node.windowId, seq }
    this.generation = node.generation
    return fresh
  }

  private remember(event: OpenclawEvent): boolean {
    const id = typeof event.record.id === 'string' ? event.record.id : `${event.windowId}:${event.seq}`
    if (this.emitted.has(id)) return false
    if (this.emitted.size >= MAX_EMITTED) this.emitted.delete(this.emitted.values().next().value!)
    this.emitted.add(id)
    return true
  }

  /** A read of the store now, as its poll makes. */
  async tick(): Promise<void> {
    if (this.polling) return
    const stamp = storeStamp(this.deps.db)
    if (stamp !== this.stamp) { this.stamp = stamp; this.changes++ }
    if (stamp !== null && stamp === this.settled && !this.deps.busy?.() && Date.now() - this.readAt < QUIET_READ_MS) return
    this.polling = true
    this.settled = null
    this.readAt = Date.now()
    // A read that failed, or stopped at a full page, reads again on the next poll.
    let settled = false
    try {
      let recovered = false
      if (this.unsupported !== null) {
        if (await schemaCookie(this.deps.db) === this.unsupported) { settled = true; return }
        checked.delete(this.deps.db)
        this.unsupported = null
        recovered = true
      }
      const node = await this.node()
      // Its reads yield (#4066): a reader stopped meanwhile tells its pane nothing more.
      if (this.stopped) return
      this.keyFound = node !== null
      if (recovered) {
        console.error(`[openclaw] ${sid(this.deps.key)} store readable again`)
        this.deps.onRecovered?.()
      }
      settled = true
      if (!node) {
        if (!this.hydrated) this.born = true
        if (!this.borrowed) {
          const newest = (await query(this.deps.db, NEWEST_WINDOW_SQL, []))[0]?.window_id
          // Through `decode`, as any row: a header over the row cap is said once and not borrowed.
          const row = typeof newest === 'string'
            ? (await storePage(this.deps.db, eventsPage('t.session_id = ? AND t.seq = 0', [newest]), null)).rows[0]
            : undefined
          this.borrowed = true
          const header = row ? decode(this.deps.key, String(newest), row) : null
          if (header && !this.stopped) this.deps.onAgentHeader?.(header)
        }
        return
      }
      this.said = null
      if (!this.hydrated) {
        // Attached to a key that already had rows, whether this is the first read or the first good one after a
        // failed one (locked, being replaced): they are history, never live. Hydrated only once every page of it is
        // read: marked before, a hydrate that failed on a later page left no cursor, and the next poll replayed the
        // whole conversation live (#4065).
        if (!this.born) {
          const hydrated = await this.hydrate(node)
          this.hydrated = true
          if (this.stopped) return
          this.deps.onHydrated(hydrated, node.status)
          this.deps.onStatus?.(node.status)
          return
        }
        this.hydrated = true
      }
      let caughtUp: boolean
      if (!this.cursor || node.windowId !== this.cursor.windowId) {
        this.cursor = { windowId: node.windowId, seq: -1 }
        this.generation = node.generation
        caughtUp = await this.readLive()
      } else if (node.generation !== this.generation) {
        const events = await this.hydrate(node)
        if (!this.stopped && events.length) this.deps.onEvents(events)
        caughtUp = true
      } else {
        caughtUp = await this.readLive()
      }
      settled = caughtUp
      if (this.stopped) return
      // A backlog still being read may hold the row that ends the run: the status speaks once it is read.
      if (caughtUp) this.deps.onStatus?.(node.status)
    } catch (error) {
      settled = false
      if (!this.stopped) await this.failed(error)
    } finally {
      if (settled) this.settled = stamp
      this.polling = false
    }
  }

  /**
   * Pages from the cursor, each handed on as it is read, until the poll has read PAGE_ROWS rows or caught up; true
   * once caught up. A new window after a rewind or fork is read from its start, and at one 4 MiB page a poll a
   * 300 MiB window took about 100 s to show anything new (500 rows a poll: about 6 s). A page that fails leaves what
   * was handed on, and the cursor where the last good page left it.
   */
  private async readLive(): Promise<boolean> {
    const cursor = this.cursor!
    for (let rows = 0; rows < PAGE_ROWS;) {
      const page = await readPage(this.deps.db, this.deps.key, cursor.windowId, cursor.seq, LIVE)
      if (this.stopped) return false
      if (page.lastSeq !== null) cursor.seq = page.lastSeq
      const events = page.events.filter((event) => this.remember(event))
      if (events.length) this.deps.onEvents(events)
      if (!page.full) return true
      rows += page.rows
    }
    return false
  }

  /** A transient failure is said once, until a read succeeds; the others are said to the stream. */
  private async failed(error: unknown): Promise<void> {
    if (error instanceof OpenclawReadError && error.reason === 'missing') {
      this.stop()
      this.deps.onFatal?.('missing')
      return
    }
    if (error instanceof OpenclawReadError && error.reason === 'unsupported') {
      this.unsupported = await schemaCookieOr(this.deps.db, -1)
      this.deps.onFatal?.('unsupported')
      return
    }
    if (this.said !== 'failing') {
      this.said = 'failing'
      console.error(`[openclaw] ${sid(this.deps.key)} read failed · ${errorKind(error)}`)
    }
  }
}

async function schemaCookie(db: string): Promise<number> {
  return Number((await query(db, COOKIE_SQL, []))[0]?.cookie ?? -1)
}

async function schemaCookieOr(db: string, fallback: number): Promise<number> {
  try { return await schemaCookie(db) } catch { return fallback }
}
