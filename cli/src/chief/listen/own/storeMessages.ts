/** OpenCode's and Kilo's stores: a message filled in after its row was written (storeRead.ts). */
import type { HistoryEvent } from '../../../agentClient/model.js'
import { OC_V2_TURN_TYPES, object, ocMessageFromV2, str, type OcMessage, type OcPart } from '../../../engines/opencode/normalizer.js'
import { utf8Bytes, type PageColumn } from '../../../lib/sqlitePage.js'
import type { SqliteParam, SqliteRow } from '../../../lib/sqliteRead.js'
import { isWord, saidIn, type Said } from '../history.js'
import { ask, FIRST_MS, iso, isCount, jsonOf, leftOut, notOf, pages, parsed, type Changed, type LeftOut, type Rows, type StoreReader, type Waiting } from './storeAsk.js'
import type { Place, StoreConversation } from './types.js'
import { scheduledIn } from './whose.js'

/** What a part's names and numbers add to a message as a page sizes it (sqlitePage.ts `fixed`), and more. */
const PART_BYTES = 1_024
/** A prompt's parts are written one after another: it is whole once none came for this long, or the agent began its step. */
const PROMPT_MS = 250

/** After the message [id] of [tc]; [seq] only in OpenCode 2's table. [d]: what was told of the messages after it, by a
 *  letter alone, as a search goes through a place too (kept.ts `Reached`). */
interface MessagePlace { tc: number; id: string; seq?: number; d?: Record<string, string[]> }

function messagePlace(place: Place | undefined): MessagePlace | null {
  const value = parsed(place)
  if (!value || !isCount(value.tc) || typeof value.id !== 'string' || (value.seq !== undefined && !isCount(value.seq))) return null
  const told = Object.entries(object(value.d) ?? {}).filter((entry): entry is [string, string[]] => Array.isArray(entry[1]))
  return { tc: value.tc, id: value.id, ...(value.seq === undefined ? {} : { seq: value.seq }), d: Object.fromEntries(told) }
}

const stateOf = (part: OcPart): Record<string, unknown> => object(part.data.state) ?? {}
/** Its input is not there yet: OpenCode writes a call's row as its first letter comes. */
const isPending = (part: OcPart): boolean => part.type === 'tool' && !['running', 'completed', 'error'].includes(str(stateOf(part).status))
const isRunning = (part: OcPart): boolean => part.type === 'tool' && !['completed', 'error'].includes(str(stateOf(part).status))

/** [written]: when its last part was written; 0 where its row has them all. */
type Filled = OcMessage & { written: number }

/** Whether nothing more is written into [messages]' one at [index]: its step ended with every call, or the next began, as
 *  after a crash. */
function isOver(messages: readonly Filled[], index: number, now: number): boolean {
  const { role, data, parts, written } = messages[index]
  if (messages.findLastIndex((later) => later.role === 'assistant') > index) return true
  // Either way: a clock set back would hold it for as long.
  if (role !== 'assistant') return parts.length > 0 && Math.abs(now - written) >= PROMPT_MS
  const hasEnded = Boolean(object(data.time)?.completed) || Boolean(data.finish) || Boolean(data.error) || parts.some((part) => part.type === 'step-finish')
  return hasEnded && !parts.some(isRunning)
}

interface Told { mark: string; said: Said[]; time: unknown }

/** What can be told of [message] now, each by a mark that stays its own while the rest is filled in. */
function tellable(message: OcMessage, over: boolean, saidOf: (messages: OcMessage[]) => Said[]): Told[] {
  if (message.role !== 'assistant') return over ? [{ mark: '', said: saidOf([message]), time: null }] : []
  return message.parts.flatMap((part, index) => {
    if (isPending(part)) return []
    const state = stateOf(part), time = object(part.type === 'tool' ? state.time : part.data.time)
    // Words are whole once their end is written, or, where no times are, once something follows them.
    if (part.type === 'text' && !over && !(time ? time.end : index < message.parts.length - 1)) return []
    const said = saidOf([{ ...message, parts: [part] }])
    const by = (from: (one: Said) => boolean, mark: string, when: unknown): Told[] => {
      const some = said.filter(from)
      return some.length ? [{ mark: `${part.id}${mark}`, said: some, time: when }] : []
    }
    // A question and its answer are one part, told at two times.
    return [
      ...by((one) => one.from === 'tool', '/call', time?.start),
      ...by((one) => one.from !== 'tool' && one.from !== 'person', '', part.type === 'tool' ? time?.start : time?.end),
      ...by((one) => one.from === 'person', '/answer', time?.end),
    ]
  })
}

/** What changes with any write to a message or to one of its parts, with no payload read: when it was last written and how
 *  long it is, then how many parts it has, how long they are, and when one was last written. */
const markOf = (parts: string | null): string => `t.time_updated || ':' || ${utf8Bytes('t.data')} || ':' || ${parts
  ? `(SELECT count(*) || ':' || coalesce(sum(${utf8Bytes('p.data')}), 0) || ':' || coalesce(max(p.time_updated), 0) FROM ${parts} p WHERE p.message_id = t.id)` : "'0:0:0'"}`
const TABLES = "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('message', 'session_message', 'part', 'session_part')"

const TURNS = `t.type IN (${OC_V2_TURN_TYPES.map((type) => `'${type}'`).join(', ')})`

/** The messages after [after] in OpenCode 2's table, where it has a `seq`, else in the first ones, but for the [big]. */
async function messagesAfter(db: string, session: string, after: MessagePlace, big: SqliteRow[], hasParts: boolean): Promise<Filled[]> {
  const isSecond = after.seq !== undefined, id: PageColumn = { as: 'id', sql: 't.id' }
  const rows = await pages(db, {
    table: isSecond ? 'session_message' : 'message', where: `t.session_id = ?${isSecond ? ` AND ${TURNS}` : ''}${notOf('t.id', big)}`, params: [session, ...big.map((row) => String(row.id))],
    key: [{ as: 'tc', sql: 't.time_created' }, isSecond ? { as: 'seq', sql: 't.seq' } : id],
    columns: [...(isSecond ? [id, { as: 'type', sql: 't.type' }] : []), { as: 'data', sql: 't.data' }],
    ...(hasParts ? { parts: { table: isSecond ? 'session_part' : 'part', on: 'p.message_id = t.id', order: isSecond ? ['nth'] : ['written', 'nth'],
      columns: [{ as: 'nth', sql: isSecond ? 'p.ordinal' : 'p.id' }, { as: 'written', sql: 'p.time_created' }, { as: 'part', sql: 'p.data' }] } } : {}),
  }, [after.tc, isSecond ? after.seq! : after.id])
  const found: Array<{ row: SqliteRow; parts: SqliteRow[] }> = []
  for (const row of rows) {
    if (Number(row.page_part)) found.at(-1)!.parts.push(row)
    // One that grew past what is read since it was sized is left out by the next read, which that write brings.
    else if (!Number(row.page_big)) found.push({ row, parts: [] })
  }
  return found.flatMap(({ row, parts }): Filled[] => {
    const own = { id: String(row.id), timeCreated: Number(row.tc) }, data = jsonOf(row.data)
    if (isSecond) {
      // 2.4 keeps a step's words and calls in rows of their own, and leaves its `content` empty.
      const content = Array.isArray(data.content) && data.content.length ? data.content : parts.map(({ part }) => jsonOf(part))
      const message = ocMessageFromV2({ ...own, type: str(row.type), seq: Number(row.seq), data: { ...data, content } })
      return message ? [{ ...message, written: 0 }] : []
    }
    const all: OcPart[] = parts.map(({ nth, part }) => { const data = jsonOf(part); return { id: String(nth), type: str(data.type), data } })
    // A turn the person ended has no `step-finish` of its own: only this error says so.
    if (object(data.error)?.name === 'MessageAbortedError') all.push({ id: `${own.id}:stop`, type: 'step-finish', data: { type: 'step-finish', reason: 'stop', aborted: true } })
    return [{ ...own, role: str(data.role), data, parts: all, written: Math.max(0, ...parts.map(({ written }) => Number(written))) }]
  })
}

export function messagesReader(one: StoreConversation, now: () => number, left: LeftOut, eventsOf: (messages: OcMessage[]) => HistoryEvent[]): StoreReader {
  const { store: db, session } = one
  let { first } = one
  // An id no message has, before every other of its moment.
  let after: MessagePlace = messagePlace(one.place) ?? { tc: first?.since ?? now() - FIRST_MS, id: '0' }
  /** By message, what was told of the ones after the place. */
  const told = new Map(Object.entries(after.d ?? {}).map(([id, marks]) => [id, new Set(marks)]))
  const saidOf = (messages: OcMessage[]): Said[] => saidIn(eventsOf(messages), now()).said

  /** What the last read found after the place it ends at. */
  let marks = ''
  /** Those too big that were counted, as one that is the last stays after the place. */
  const counted = new Set<string>()

  /** The rows after the place, in OpenCode 2's table once the conversation is there. */
  const since = async (): Promise<{ found: SqliteRow[]; hasParts: boolean }> => {
    const tables = new Set((await ask(db, TABLES, [])).map((row) => row.name))
    const has = async (table: string, more = ''): Promise<boolean> =>
      tables.has(table) && (await ask(db, `SELECT 1 AS found FROM ${table} t WHERE t.session_id = ?${more} LIMIT 1`, [session])).length > 0
    const wasSecond = after.seq !== undefined
    const isSecond = one.engine === 'opencode' && (await has('session_message', ` AND ${TURNS}`) || (wasSecond && !await has('message')))
    if (isSecond !== wasSecond) {
      // OpenCode 2 took it over, or a store of before that was put back: what came later than the place, as rows that were
      // copied keep their time. An id after every message's.
      after = { tc: after.tc, ...(isSecond ? { id: after.id, seq: Number.MAX_SAFE_INTEGER } : { id: 'zzzz' }) }
      told.clear()
    }
    const key = isSecond ? 't.seq' : 't.id', parts = isSecond ? 'session_part' : 'part', hasParts = tables.has(parts)
    if (!tables.has(isSecond ? 'session_message' : 'message')) return { found: [], hasParts }
    const found = await ask(db, `SELECT t.id AS id, t.time_created AS tc${isSecond ? ', t.seq AS seq' : ''}, ${markOf(hasParts ? parts : null)} AS mark
      FROM ${isSecond ? 'session_message' : 'message'} t WHERE t.session_id = ?${isSecond ? ` AND ${TURNS}` : ''} AND (t.time_created, ${key}) > (?, ?) ORDER BY t.time_created, ${key}`,
    [session, after.tc, isSecond ? after.seq! : after.id])
    return { hasParts, found: found.map((row) => {
      const [, own = 0, count = 0, theirs = 0] = String(row.mark).split(':').map(Number)
      return { ...row, bytes: own + theirs + (count + 1) * PART_BYTES }
    }) }
  }

  const read: StoreReader['read'] = async () => {
    const { found, hasParts } = await since()
    if (!found.length) { marks = ''; return { rows: [] } }
    const { start, big, out } = leftOut(found, 0, first?.most)
    first = undefined
    const from = start ? { tc: Number(found[start - 1].tc), id: String(found[start - 1].id), ...(after.seq === undefined ? {} : { seq: Number(found[start - 1].seq) }) } : after
    const messages = await messagesAfter(db, session, from, big, hasParts), fresh = out.filter(({ id }) => !counted.has(String(id))).length
    after = from
    for (const { id } of big) counted.add(String(id))
    left(fresh, 'too much to read')

    const rows: Rows = [], open: OcMessage[] = [], ids = new Set(found.map(({ id }) => String(id)))
    let again: number | undefined
    for (const id of told.keys()) if (!ids.has(id)) told.delete(id)
    const place = (): Place => {
      // What a call that asks nothing said is not in the place: that it ran may be told again, and a step can have a hundred.
      const some = [...told].map(([id, all]) => [id, [...all].filter((mark) => !mark.endsWith('/call'))] as const).filter(([, all]) => all.length)
      return { c: JSON.stringify({ tc: after.tc, id: after.id, seq: after.seq, ...(some.length ? { d: Object.fromEntries(some) } : {}) }) }
    }
    for (const [index, message] of messages.entries()) {
      const over = isOver(messages, index, now()), done = told.get(message.id) ?? new Set<string>()
      const news = tellable(message, over, saidOf).filter(({ mark }) => !done.has(mark))
      if (!over) open.push(message)
      if (!over && message.role !== 'assistant' && message.parts.length) again = PROMPT_MS
      const passes = (): void => {
        if (!over || open.length) return
        after = { tc: message.timeCreated, id: message.id, ...(message.seq === undefined ? {} : { seq: message.seq }) }
        told.delete(message.id)
      }
      for (const [at, { mark, said, time }] of news.entries()) {
        told.set(message.id, done.add(mark))
        if (at === news.length - 1) passes()
        const words = said.filter(isWord), scheduled = scheduledIn(said)
        if (said.length) rows.push({ said: words, at: iso(Number(time) || message.timeCreated, now()), place: place(), ...(words.length < said.length ? { hasCalled: true } : {}), ...(scheduled.length ? { scheduled } : {}) })
      }
      passes()
    }
    const { standing } = saidIn(eventsOf(open.filter(({ role }) => role === 'assistant').map((message) => ({ ...message, parts: message.parts.filter((part) => !isPending(part)) }))), now())
    const isAfter = ({ tc, id, seq }: SqliteRow): boolean => Number(tc) > after.tc || (Number(tc) === after.tc && (after.seq === undefined ? String(id) > after.id : Number(seq) > after.seq))
    marks = marksOf(found.filter(isAfter))
    return { rows, ...(standing ? { standing } : {}), ...(again ? { again } : {}) }
  }
  return { session, read, waiting: () => ({ tc: after.tc, id: after.id, ...(after.seq === undefined ? {} : { seq: after.seq }), marks }) }
}

const marksOf = (rows: readonly SqliteRow[]): string => rows.map(({ id, mark }) => `${id} ${mark}`).sort().join()

/** By the marks of the messages after each place: few, as a place is before the step that is being written. */
export function messagesChanged(db: string, engine: string): Changed {
  /** The store's tables, as of its schema's version: an upgrade adds some while it is read. */
  let tables: Set<unknown> | null = null, version: unknown
  return async (followed) => {
    if (!tables) {
      const rows = await ask(db, `${TABLES} UNION ALL SELECT schema_version FROM pragma_schema_version`, [])
      version = rows.pop()?.name
      tables = new Set(rows.map((row) => row.name))
      return null
    }
    const all = followed.map((one, n) => ({ n, session: one.session, ...one.waiting!() } satisfies Waiting & { n: number; session: string }))
    const first = all.filter(({ seq }) => seq === undefined), second = all.filter(({ seq }) => seq !== undefined)
    const field = (name: string): string => `json_extract(f.value, '$.${name}')`
    const asks = ['SELECT -1 AS n, NULL AS id, schema_version AS mark FROM pragma_schema_version'], params: SqliteParam[] = []
    const add = (some: typeof all, sql: string): void => {
      if (!some.length) return
      asks.push(sql)
      params.push(JSON.stringify(some.map(({ marks: _marks, ...rest }) => rest)))
    }
    if (tables.has('message')) {
      add(first, `SELECT ${field('n')}, t.id, ${markOf(tables.has('part') ? 'part' : null)} FROM json_each(?) f CROSS JOIN message t
        WHERE t.session_id = ${field('session')} AND (t.time_created, t.id) > (${field('tc')}, ${field('id')})`)
    }
    if (engine === 'opencode' && tables.has('session_message')) {
      add(second, `SELECT ${field('n')}, t.id, ${markOf(tables.has('session_part') ? 'session_part' : null)} FROM json_each(?) f CROSS JOIN session_message t
        WHERE t.session_id = ${field('session')} AND ${TURNS} AND (t.time_created, t.seq) > (${field('tc')}, ${field('seq')})`)
      // One that OpenCode 2 took over.
      add(first, `SELECT ${field('n')}, '', '' FROM json_each(?) f WHERE EXISTS (SELECT 1 FROM session_message t WHERE t.session_id = ${field('session')} AND ${TURNS})`)
    }
    const known = tables
    tables = null
    const rows = await ask(db, asks.join(' UNION ALL '), params)
    if (rows.find(({ n }) => Number(n) === -1)?.mark !== version) return null
    tables = known
    return followed.filter((_one, n) => marksOf(rows.filter((row) => Number(row.n) === n)) !== all[n].marks)
  }
}
