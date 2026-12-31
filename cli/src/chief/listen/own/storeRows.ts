/** Stores whose rows are written whole: Hermes's and Devin's, numbered as they come, and what OpenClaw's share with them (storeRead.ts). */
import type { HistoryEvent } from '../../../agentClient/model.js'
import type { DvMessage } from '../../../engines/devin/normalizer.js'
import type { HmMessage } from '../../../engines/hermes/normalizer.js'
import { object, str } from '../../../engines/opencode/normalizer.js'
import { utf8Bytes } from '../../../lib/sqlitePage.js'
import type { SqliteRow } from '../../../lib/sqliteRead.js'
import { isWord, saidIn, type Said } from '../history.js'
import { ask, FIRST_MS, iso, isCount, leftOut, notOf, pages, parsed, textOf, type Changed, type LeftOut, type Rows, type StoreReader } from './storeAsk.js'
import type { Place, StoreConversation } from './types.js'
import { scheduledIn } from './whose.js'

/** Open calls kept to be read again before each new row: in the recorded samples 3 at most. */
const OPEN_MOST = 64
const OPEN_BYTES = 1024 * 1024
/** Devin's message ids known at once. It writes the chain of an inference again whole, so the newest rows have all that can come again. */
const IDS_MOST = 10_000
const IDS_PAGE = 500

/** The last row told, with its own time [t], and the row before the oldest open call. [c]: when Devin wrote the row, where
 *  that is not its own time. OpenClaw's rows are of a window [w], in its rewrite [g], and have an id of their own [i], by
 *  which, with its time, one is known in another window. [r]: it came as the whole
 *  conversation was read, and is gone on from by reading that again, as a rewound window holds the rows it took back too.
 *  Letters for names: a search goes through a place too (kept.ts `Reached`). */
export interface RowPlace { at: number; t: number; from?: number; c?: number; w?: string; g?: string; i?: string; r?: true }

export function rowPlace(place: Place | undefined): RowPlace | null {
  const value = parsed(place)
  if (!value || !isCount(value.at) || typeof value.t !== 'number' || (value.from !== undefined && !isCount(value.from))) return null
  const { at, t, from, c, w, g, i, r } = value
  return { at, t, ...(from === undefined ? {} : { from }), ...(typeof c === 'number' ? { c } : {}), ...(typeof w === 'string' ? { w } : {}), ...(typeof g === 'string' ? { g } : {}),
    ...(typeof i === 'string' ? { i } : {}), ...(r === true ? { r } : {}) }
}

/** One row as it came. Not [isNew]: read again for an open call, or told before, so nothing of it is told. */
export interface Came<R> { row: R; place: RowPlace; time: number; isNew: boolean }
/** What came since the last read. [whole]: read from an earlier start again, with the rows of the open calls. */
export type Since<R> = () => Promise<{ came: Array<Came<R>>; whole?: boolean }>

interface Kept<R> {
  row: R
  place: RowPlace
  bytes: number
  /** Its calls with no result yet. */
  calls: Set<string>
  /** The calls' rows this has results of. It is kept as long as one of them: without it, an answered call would stand again. */
  of: Array<Kept<R>>
  /** The person has written since. */
  isOld: boolean
  /** It opened a run whose rows its engine hides, OpenClaw's heartbeat, which is not over yet. */
  hides: boolean
}

export function rowsReader<R>(now: () => number, since: Since<R>, eventsOf: (rows: R[]) => HistoryEvent[], isHiding: (rows: R[]) => boolean = () => false, isMarked: (row: R) => boolean = () => false): StoreReader['read'] {
  let kept: Array<Kept<R>> = []

  /** What [row] says, after the rows whose calls are open: an answer is known as one only after its question. */
  const feed = (row: R, place: RowPlace): Said[] => {
    const before = kept.map((other) => other.row), after = [...before, row]
    const was = eventsOf(before).filter(({ type }) => type !== 'done'), is = eventsOf(after).filter(({ type }) => type !== 'done')
    const own = is.slice(was.length), ids = (type: string): string[] => own.filter((event) => event.type === type).map((event) => String(event.payload?.id))
    // The agent went on after the person's next message: a call from before it gets no result any more, as Esc can leave none.
    if (own.some(({ type }) => type === 'text_delta' || type === 'tool_start')) kept = kept.filter((other) => !other.isOld)
    if (own.some(({ type }) => type === 'user_message')) for (const other of kept) other.isOld = true
    const of = new Set<Kept<R>>()
    for (const id of ids('tool_end')) {
      for (const other of kept) {
        // Hermes has a call that starts several sub-agents as one each, `<call>#<n>`, and answers the call.
        for (const call of other.calls) if (call === id || call.startsWith(`${id}#`)) { other.calls.delete(call); of.add(other) }
      }
    }
    const calls = new Set(ids('tool_start')), hiding = isHiding(after), hides = hiding && !kept.some((other) => other.hides)
    if (calls.size || of.size || hides) kept.push({ row, place, bytes: JSON.stringify(row).length, calls, of: [...of], isOld: false, hides })
    const isOpen = (other: Kept<R>): boolean => other.calls.size > 0 || (other.hides && hiding)
    kept = kept.filter((other) => isOpen(other) || other.of.some((call) => kept.includes(call) && isOpen(call)))
    while (kept.length > OPEN_MOST || (kept.length > 1 && kept.reduce((sum, other) => sum + other.bytes, 0) > OPEN_BYTES)) kept.shift()
    return saidIn(is, now()).said.slice(saidIn(was, now()).said.length)
  }

  return async () => {
    const { came, whole } = await since(), rows: Rows = []
    if (whole) kept = []
    for (const { row, place, time, isNew } of came) {
      const said = feed(row, place)
      if (!isNew || !said.length) continue
      const words = said.filter(isWord), scheduled = scheduledIn(said), oldest = kept.find((other) => other.place.w === place.w)
      rows.push({ said: words, at: iso(time, now()), place: { c: JSON.stringify({ ...place, ...(oldest ? { from: oldest.place.at - 1 } : {}) }) },
        ...(words.length < said.length ? { hasCalled: true } : {}), ...(scheduled.length ? { scheduled } : {}), ...(isMarked(row) ? { isMarked: true } : {}) })
    }
    const { standing } = saidIn(eventsOf(kept.map((other) => other.row)), now())
    return { rows, ...(standing ? { standing } : {}) }
  }
}

/** A table whose rows are numbered as they come, for good unless the store is another one. */
interface Table {
  table: string
  id: string
  /** When a row was written, in ms. */
  time: string
  columns: string[]
}
export const HERMES: Table = { table: 'messages', id: 'id', time: 't.timestamp * 1000', columns: ['role', 'content', 'tool_call_id', 'tool_calls', 'tool_name', 'finish_reason', 'reasoning'] }
export const DEVIN: Table = { table: 'message_nodes', id: 'row_id', time: 't.created_at * 1000', columns: ['chat_message'] }

interface Turned<R> {
  /** Before the rows after [at] are turned. */
  ready?(at: number, whole: boolean): Promise<void>
  /** Null for one that nothing is told of. [time]: its own, where that is not when it was written. */
  turn(row: SqliteRow): { row: R; time?: number } | null | 'broken'
}

function numberedRows<R>({ store: db, session, place, first }: StoreConversation, now: () => number, left: LeftOut, { table, id, time, columns }: Table, { ready, turn }: Turned<R>): Since<R> {
  const from = rowPlace(place)
  /** Read to here. Null: from the last day on. */
  let cursor = from && (from.from ?? from.at)
  /** Rows up to this one were told, */
  let toldTo = from?.at ?? 0
  /** and, once the store was another one, those no later than this. */
  let toldBy = -Infinity
  /** The last row met, by which the store is known as the same one, and the latest time of all of them. */
  let met = from && { at: from.at, written: from.c ?? from.t }, latest = from?.t ?? first?.since ?? now() - FIRST_MS
  const sizes = (after: number): Promise<SqliteRow[]> => ask(db, `SELECT t.${id} AS at, ${time} AS written, ${columns.map((name) => `coalesce(${utf8Bytes(`t.${name}`)}, 0)`).join(' + ')} AS bytes
    FROM ${table} t WHERE t.session_id = ? AND t.${id} > ? ORDER BY t.${id}`, [session, after])

  return async () => {
    let after = cursor ?? 0, last = met
    // With the last row met, to see that it is the same still.
    let found = cursor === null ? [] : await sizes(met ? Math.min(after, met.at - 1) : after)
    if (cursor !== null && met && !found.some((row) => Number(row.at) === met!.at && Number(row.written) === met!.written)) { cursor = null; toldTo = 0; toldBy = latest; met = null }
    const whole = cursor === null
    if (whole) {
      const [row] = await ask(db, `SELECT t.${id} AS at, ${time} AS written FROM ${table} t WHERE t.session_id = ? AND ${time} < ? ORDER BY t.${id} DESC LIMIT 1`,
        [session, Math.min(first?.since ?? now() - FIRST_MS, latest)])
      after = row ? Number(row.at) : 0
      last = row ? { at: after, written: Number(row.written) } : null
      found = await sizes(after)
    }
    found = found.filter((row) => Number(row.at) > after)
    const { start, big, out } = leftOut(found, 0, first?.most), end = found.at(-1)
    first = undefined
    if (start) after = Number(found[start - 1].at)
    // No row past those sized: the next read has it, which its write brings.
    const rows = start + big.length === found.length ? [] : await pages(db, {
      table, where: `t.session_id = ? AND t.${id} <= ?${notOf(`t.${id}`, big)}`, params: [session, Number(end!.at), ...big.map((row) => Number(row.at))],
      key: [{ as: 'at', sql: `t.${id}` }], columns: [{ as: 'written', sql: time }, ...columns.map((name) => ({ as: name, sql: `t.${name}` }))],
    }, [after])
    await ready?.(after, whole)

    const isNew = (at: number, when: number): boolean => at > toldTo && when > toldBy
    let broken = 0
    const came = rows.flatMap((row): Array<Came<R>> => {
      const turned = turn(row), at = Number(row.at), written = Number(row.written)
      if (turned === 'broken' && isNew(at, written)) broken++
      if (!turned || turned === 'broken') return []
      const own = turned.time ?? written
      return [{ row: turned.row, time: own, isNew: isNew(at, own), place: { at, t: own, ...(own === written ? {} : { c: written }) } }]
    })
    left(out.filter((row) => isNew(Number(row.at), Number(row.written))).length, 'too much to read')
    left(broken, 'broken')
    for (const one of came) latest = Math.max(latest, one.time)
    cursor = end ? Number(end.at) : after
    met = end ? { at: cursor, written: Number(end.written) } : last
    return { came, whole }
  }
}

/** By the rows that came since, of any conversation: they are read by their number, with no payload. */
export function numberedChanged(db: string, { table, id, time }: Table): Changed {
  let last: SqliteRow | null = null
  const columns = `t.${id} AS at, t.session_id AS session, ${time} AS written`
  return async (followed) => {
    const was: SqliteRow | null = last
    const rows = was ? await ask(db, `SELECT ${columns} FROM ${table} t WHERE t.${id} >= ? ORDER BY t.${id}`, [Number(was.at)])
      : await ask(db, `SELECT ${columns} FROM ${table} t ORDER BY t.${id} DESC LIMIT 1`, [])
    last = rows.at(-1) ?? null
    // The last one is gone, or another: so may the store be.
    if (!was || !rows.length || (['at', 'session', 'written'] as const).some((name) => rows[0][name] !== was[name])) return null
    const changed = new Set(rows.slice(1).map((row) => row.session))
    return followed.filter(({ session }) => changed.has(session))
  }
}

export function hermesRows(one: StoreConversation, now: () => number, left: LeftOut): Since<HmMessage> {
  return numberedRows(one, now, left, HERMES, {
    turn: (row) => ({ row: { id: Number(row.at), role: str(row.role), content: str(row.content), toolCallId: textOf(row.tool_call_id), toolCalls: textOf(row.tool_calls),
      toolName: textOf(row.tool_name), finishReason: textOf(row.finish_reason), reasoning: textOf(row.reasoning) } }),
  })
}

export function devinRows(one: StoreConversation, now: () => number, left: LeftOut): Since<DvMessage> {
  const { store: db, session } = one
  /** The messages up to the last read, the ones met last at the end: Devin writes them again as new rows. */
  let ids: Set<string> | null = null
  const meet = (known: Set<string>, id: string): boolean => {
    const isNew = !known.delete(id)
    known.add(id)
    if (known.size > IDS_MOST) known.delete(known.values().next().value!)
    return isNew
  }
  /** Those of the newest rows up to [at], a page at a time, as each is parsed whole and this thread has others to serve. */
  const idsUpTo = async (at: number): Promise<Set<string>> => {
    const newest: string[] = []
    for (let before = at + 1; newest.length < IDS_MOST;) {
      const page = await ask(db, `SELECT t.row_id AS at, CASE WHEN json_valid(t.chat_message) THEN json_extract(t.chat_message, '$.message_id') END AS id FROM (SELECT row_id FROM message_nodes
        WHERE session_id = ? AND row_id < ? ORDER BY row_id DESC LIMIT ${IDS_PAGE}) c CROSS JOIN message_nodes t ON t.row_id = c.row_id ORDER BY t.row_id DESC`, [session, before])
      for (const { id } of page) newest.push(String(id))
      if (page.length < IDS_PAGE) break
      before = Number(page.at(-1)!.at)
      await new Promise((next) => setImmediate(next))
    }
    return new Set(newest.reverse())
  }
  return numberedRows(one, now, left, DEVIN, {
    ready: async (at, whole) => { if (whole || !ids) ids = await idsUpTo(at) },
    turn: (row) => {
      let message: Record<string, unknown>
      try { message = object(JSON.parse(String(row.chat_message))) ?? {} } catch { return 'broken' }
      const messageId = textOf(message.message_id), role = str(message.role), metadata = object(message.metadata) ?? {}
      if (!messageId || !role || role === 'system' || !meet(ids!, messageId)) return null
      const { content, tool_calls: calls } = message, createdAt = textOf(metadata.created_at)
      return { time: Date.parse(createdAt ?? '') || undefined, row: { rowId: Number(row.at), messageId, role,
        content: typeof content === 'string' ? content : content ? JSON.stringify(content) : '', thinking: textOf(object(message.thinking)?.thinking),
        toolCalls: calls ? JSON.stringify(calls) : null, toolCallId: textOf(message.tool_call_id), finishReason: textOf(metadata.finish_reason), createdAt } }
    },
  })
}
