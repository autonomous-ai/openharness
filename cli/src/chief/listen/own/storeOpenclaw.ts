/** OpenClaw's store: rows written whole, in windows that a rewind copies and a rewrite takes back (storeRead.ts). */
import { openclawMessagesToEvents } from '../../../engines/openclaw/normalizer.js'
import { ACTIVE, eventsPage, idsPage, openclawRecord, type OpenclawEvent } from '../../../engines/openclaw/reader.js'
import { object, str } from '../../../engines/opencode/normalizer.js'
import { builtinSqlite } from '../../../lib/sqliteBuiltin.js'
import type { SqliteRow } from '../../../lib/sqliteRead.js'
import { ask, FIRST_MS, leftOut, notOf, pages, StoreUnanswered, textOf, type Changed, type LeftOut, type StoreReader } from './storeAsk.js'
import { rowPlace, type Since } from './storeRows.js'
import type { StoreConversation } from './types.js'

/** Windows followed back, as its own reader does. */
const WINDOWS_MOST = 64
/** An event's own id, which a compressed one has beside it. */
const EVENT_ID = idsPage('').columns[0].sql
const LIVE = 't.session_id = ?'

export function openclawRows({ store: db, session, place, first: its }: StoreConversation, now: () => number, left: LeftOut): Since<OpenclawEvent> {
  const from = rowPlace(place), first = its?.since ?? now() - FIRST_MS
  let most = its?.most
  /** Read to [seq] of window [w], in its rewrite [g]. Null: the conversation is read whole. */
  let cursor = from?.w === undefined || from.r ? null : { w: from.w, seq: from.from ?? from.at, g: from.g ?? null }
  let hasBegun = from !== null
  /** Rows of this window up to this one were told. */
  let toldTo = from && { w: from.w, at: from.at }
  /** The last row met, to find where to go on in a conversation given whole. */
  let last = from

  /** The events of window [w] after [after], in a read that has [used] bytes already. */
  const eventsAfter = async (w: string, where: string, after: number, used: number) => {
    const page = eventsPage(where, [w])
    const found = await ask(db, `SELECT t.seq AS at, t.created_at AS written, ${page.size} AS bytes FROM transcript_events t WHERE ${where} AND t.seq > ? ORDER BY t.seq`, [w, after])
    const { start, big, out, bytes } = leftOut(found, used, most), end = found.at(-1)
    const rows = start + big.length === found.length ? [] : await pages(db, { ...page, where: `${where} AND t.seq <= ?${notOf('t.seq', big)}`,
      params: [w, Number(end!.at), ...big.map((row) => Number(row.at))] }, [start ? Number(found[start - 1].at) : after])
    const events: OpenclawEvent[] = [], broken: SqliteRow[] = [], times = new Map(found.map((row) => [row.at, row.written]))
    for (const row of rows) {
      const record = openclawRecord(row), seq = Number(row.seq)
      if (typeof record === 'string') broken.push({ at: seq, written: times.get(seq) })
      else if (record) events.push({ windowId: w, seq, record })
    }
    return { events, big: out, broken, bytes, isFull: start > 0, end: end ? Number(end.at) : after }
  }

  /** The active branch of window [w] and of those before it, the newest that one read takes. A window that copied an
   *  earlier one's rows owns them: of the earlier one only those are taken that no later one has. */
  const eventsWhole = async (w: string): Promise<Awaited<ReturnType<typeof eventsAfter>>> => {
    const all = await eventsAfter(w, ACTIVE, -1, 0), later = new Set<unknown>(), chain = [w]
    while (!all.isFull && chain.length < WINDOWS_MOST) {
      const before = textOf((await ask(db, 'SELECT previous_session_id AS w FROM session_windows WHERE session_id = ?', [chain.at(-1)!]))[0]?.w)
      if (!before || chain.includes(before)) break
      for (const { id } of await pages(db, idsPage(chain.at(-1)!), [-1])) if (id !== null) later.add(id)
      chain.push(before)
      const { events, big, broken, bytes, isFull } = await eventsAfter(before, ACTIVE, -1, all.bytes)
      all.events.unshift(...events.filter(({ record }) => !later.has(record.id)))
      all.big.push(...big)
      all.broken.push(...broken)
      Object.assign(all, { bytes, isFull })
    }
    return all
  }

  return async () => {
    // The sqlite3 CLI mangles its compressed rows.
    if (!builtinSqlite()) throw new StoreUnanswered()
    const [node] = await ask(db, `SELECT n.current_session_id AS w, g.generation AS g,
        (SELECT max(t.seq) FROM transcript_events t WHERE t.session_id = n.current_session_id${hasBegun ? '' : ' AND t.created_at < ?'}) AS at
      FROM session_nodes n LEFT JOIN transcript_rewrite_watermarks g ON g.session_id = n.current_session_id WHERE n.session_key = ?`, hasBegun ? [session] : [first, session])
    if (!node) return { came: [] }
    const w = String(node.w), g = textOf(node.g)
    let end = Number(node.at ?? -1)
    if (!hasBegun) {
      // A window that is younger than the last day has the rest of it in the ones before: the whole is read then.
      if (node.at !== null) cursor = { w, seq: end, g }
      hasBegun = true
    }
    if (cursor && (cursor.w !== w || cursor.g !== g)) cursor = null
    // The last row met is another one: so is the store, and the conversation is read whole.
    const known = last?.w !== undefined ? { w: last.w, at: last.at } : cursor && cursor.seq >= 0 ? { w: cursor.w, at: cursor.seq } : null
    if (cursor && known) {
      const [row] = await ask(db, `SELECT ${EVENT_ID} AS i FROM transcript_events t WHERE t.session_id = ? AND t.seq = ?`, [known.w, known.at])
      if (!row || (last?.i !== undefined && row.i !== last.i)) cursor = null
    }
    const whole = cursor === null, got = cursor ? await eventsAfter(w, LIVE, cursor.seq, 0) : await eventsWhole(w)
    most = undefined
    // A row off the active branch is not read after it either.
    end = whole ? Math.max(end, got.end) : got.end
    cursor = { w, seq: end, g }
    if (whole) toldTo = null
    const timeOf = ({ record }: OpenclawEvent): number => Date.parse(str(record.timestamp)) || 0
    // Another window, or a rewrite: a rewind copies each old row, id, time and all. What comes after the last one met is new,
    // or, where that one was taken back, what is later. By its time too: a row left in the old window comes before the copies.
    const met = last, metAt = whole && met ? got.events.findIndex(({ record }) => record.id === met.i) : -1
    const wasTold = (window: string, seq: number): boolean => toldTo?.w === window && seq <= toldTo.at
    const isNew = (event: OpenclawEvent, index: number): boolean => {
      if (!whole) return !wasTold(event.windowId, event.seq)
      if (!met) return timeOf(event) >= first
      return metAt >= 0 ? index > metAt && timeOf(event) >= met.t : timeOf(event) > met.t
    }
    // They have no time of their own that is read: when they were written.
    const fresh = (rows: SqliteRow[]): number => rows.filter((row) => whole ? Number(row.written) > (met?.t ?? first) : !wasTold(w, Number(row.at))).length
    left(fresh(got.big), 'too much to read')
    left(fresh(got.broken), 'broken')
    const came = got.events.map((event, index) => ({ row: event, time: timeOf(event), isNew: isNew(event, index), place: {
      at: event.seq, w: event.windowId, t: timeOf(event), ...(typeof event.record.id === 'string' ? { i: event.record.id } : {}),
      ...(event.windowId === w && g !== null ? { g } : {}), ...(whole ? { r: true as const } : {}) } }))
    last = came.at(-1)?.place ?? last
    return { came, whole }
  }
}

/** By each one's window, its rewrite and its last row. */
export function openclawChanged(db: string): Changed {
  let marks = new WeakMap<StoreReader, unknown>()
  return async (followed) => {
    const rows = await ask(db, `SELECT f.key AS n, n.current_session_id || ':' || coalesce(g.generation, '') || ':' ||
        coalesce((SELECT t.seq || ':' || t.created_at FROM transcript_events t WHERE t.session_id = n.current_session_id ORDER BY t.seq DESC LIMIT 1), '') AS mark
      FROM json_each(?) f CROSS JOIN session_nodes n ON n.session_key = f.value LEFT JOIN transcript_rewrite_watermarks g ON g.session_id = n.current_session_id`,
    [JSON.stringify(followed.map(({ session }) => session))])
    const found = new Map(rows.map((row) => [Number(row.n), row.mark])), was = marks
    marks = new WeakMap(followed.map((one, n) => [one, found.get(n)]))
    return followed.filter((one, n) => !was.has(one) || was.get(one) !== found.get(n))
  }
}

/** Whether OpenClaw's own row says that no person wrote it. It names the person's too (`external_user`). */
export function isSystems({ record }: OpenclawEvent): boolean {
  const kind = object(object(record.message)?.provenance)?.kind
  return kind !== undefined && kind !== 'external_user'
}

const RESULT: OpenclawEvent = { windowId: '', seq: 0, record: { type: 'message', message: { role: 'toolResult', toolCallId: '-' } } }
/** Whether what follows [rows] is OpenClaw's own heartbeat, which its history hides: it would hide a result too. */
export const inHeartbeat = (rows: OpenclawEvent[]): boolean => !openclawMessagesToEvents([...rows, RESULT]).some(({ type, payload }) => type === 'tool_end' && payload.id === '-')
