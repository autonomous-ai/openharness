/** What the readers of the engines' stores share (storeRead.ts): the questions asked of a store, and what a read may take. */
import { MAX_ROW_BYTES, readStorePages, type StorePage } from '../../../lib/sqlitePage.js'
import { sqliteReadAll, type SqliteParam, type SqliteRow } from '../../../lib/sqliteRead.js'
import { object } from '../../../engines/opencode/normalizer.js'
import type { Standing } from '../history.js'
import type { Place, StoreNews } from './types.js'

/** With no place, a conversation is read from here on. */
export const FIRST_MS = 24 * 3_600_000
/** The most one read takes, the newest: all of it is in memory at once. The same as a file's first read. */
const READ_BYTES = 32 * 1024 * 1024

export type Rows = StoreNews['rows']
/** [again]: to be read again after this many ms, though nothing changes. */
export interface Read { rows: Rows; standing?: Standing; again?: number }
export interface StoreReader {
  session: string
  /** Reads what came since the last read. Throws when the store does not answer, and then nothing is passed. */
  read(): Promise<Read>
  /** OpenCode's and Kilo's: the messages after the place, as the last read had them. */
  waiting?(): Waiting
}
export interface Waiting { tc: number; id: string; seq?: number; marks: string }
/** Which of [followed] may have news since it was last asked, by one question for all of them. Null: any of them. */
export type Changed = (followed: readonly StoreReader[]) => Promise<readonly StoreReader[] | null>
/** Counts rows that are left out. */
export type LeftOut = (count: number, why: 'too much to read' | 'broken') => void

/** The store did not answer: it is asked again. */
export class StoreUnanswered extends Error {
  constructor(cause?: unknown) { super('the store did not answer', { cause }) }
}

export async function ask(db: string, sql: string, params: SqliteParam[]): Promise<SqliteRow[]> {
  const read = await sqliteReadAll(db, sql, params)
  if (!read.ok) throw new StoreUnanswered(read.error)
  return read.rows
}

export async function pages(db: string, page: StorePage, after: SqliteParam[]): Promise<SqliteRow[]> {
  const read = await readStorePages(db, page, after)
  if (!read.ok) throw new StoreUnanswered(read.error)
  return read.rows
}

/** What a read that has [used] bytes already leaves out of [rows]: each one too big, and those before [start], once it has [most]. */
export function leftOut(rows: readonly SqliteRow[], used = 0, most = READ_BYTES): { start: number; big: SqliteRow[]; out: SqliteRow[]; bytes: number } {
  const big: SqliteRow[] = []
  let bytes = used, start = rows.length
  for (; start > 0; start--) {
    const own = Number(rows[start - 1].bytes)
    if (own > MAX_ROW_BYTES) { big.unshift(rows[start - 1]); continue }
    if (bytes > 0 && bytes + own > most) break
    bytes += own
  }
  return { start, big, out: [...rows.slice(0, start), ...big], bytes }
}

/** That a row is not one of [rows], by its key [sql]. */
export const notOf = (sql: string, rows: readonly SqliteRow[]): string => rows.length ? ` AND ${sql} NOT IN (${rows.map(() => '?').join(', ')})` : ''

export const iso = (time: number, now: number): string => new Date(time > 0 && time < 8.64e15 ? time : now).toISOString()
export const parsed = (place: Place | undefined): Record<string, unknown> | null => {
  if (!place || !('c' in place)) return null
  try { return object(JSON.parse(place.c)) } catch { return null }
}
export const jsonOf = (text: unknown): Record<string, unknown> => {
  try { return object(JSON.parse(String(text))) ?? {} } catch { return {} }
}
export const textOf = (value: unknown): string | null => typeof value === 'string' && value ? value : null
export const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
