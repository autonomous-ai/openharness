/** Fresh, complete evidence from every declared native store; no optional reader or home cache. */
import { lstatSync, statSync, type BigIntStats } from 'node:fs'
import { lstat, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { utf8Bytes } from '../../lib/sqlitePage.js'
import { sqliteReadAll, sqliteValueLimit, type SqliteParam, type SqliteRow } from '../../lib/sqliteRead.js'
import { identityEntries, IdentityReadUnavailable, listingHeldSync, mtimeMsUp } from './identityScan.js'
import { nativeFileKey } from './nativePaths.js'
import type { StoreHomes } from './storeHomes.js'

interface Evidence {
  path: string; stamp: string | null; file: boolean
  listing?: { names: readonly string[]; mtimeMs: number | null; stampedAt: number }
}
interface Store { home: string; aliases: string[]; path: string; files: Evidence[] }
export interface StorePoolRow { home: string; aliases: readonly string[]; row: SqliteRow }
/**
 * DB + WAL + journal bytes of the distinct stores. Set by memory: a seek loads the key it compares whole, so the
 * bench's case (d) peaked at 613 MiB at 512 MiB and 1,057 MiB at 1 GiB, against 1 GiB per read, and two read threads
 * can hold two. Time is bounded by MAX_SCAN_BYTES, not the file size (#5291). It holds only where each read's value
 * limit is enforced (`sqliteValueLimit`, #5328).
 */
const MAX_POOL_BYTES = 512 * 1024 * 1024
/** The ceiling where no read can refuse a value (Node 22's binding, the sqlite3 CLI): the one before #5291 (#5328). */
const MAX_UNFENCED_POOL_BYTES = 64 * 1024 * 1024
/** WAL + rollback journal bytes of the distinct stores: opening a store reads its WAL (#5291). */
const MAX_JOURNAL_BYTES = 64 * 1024 * 1024
/**
 * Stored bytes of the rows one lookup's scans may walk, summed across the pool's stores, since one lookup reads them
 * one after another. Hermes's schema 17 stores system_prompt before started_at and cwd, so the repair scan walks
 * every prompt. On the Windows Dell the worst lookup at 48 MiB took 394 to 561 ms quiet and 588 to 620 ms under
 * background load (Windows Search indexing, a running daemon): load adds about 150 ms or more. 32 MiB (about 190 ms
 * of walk plus about 150 ms fixed, near 340 ms quiet) keeps the worst under the 500 ms rule with room for that load;
 * repair of a lost binding then holds from about 1,000 sessions with 30 KB prompts (#5291). Point reads walk only
 * what their key finds, and have none.
 */
const MAX_SCAN_BYTES = 32 * 1024 * 1024
const MAX_POOL_ROWS = 8192

// Bigint stats: NTFS gives file ids above 2^53, which a Number stat rounds, so two stores read as one (#5007).
function stamp(info: BigIntStats): string {
  return `${nativeFileKey(info)}:${info.mode}:${info.nlink}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}
function unavailable(reason: string): never { throw new IdentityReadUnavailable(reason) }
/**
 * Whether a declared type gives a column REAL affinity: SQLite's rule (sqlite.org/datatype3.html §3.1), whose INT,
 * then CHAR, CLOB or TEXT, then BLOB win over REAL, FLOA or DOUB. octet_length loads such a column's value whole
 * (measured, #5291), so the walk leaves it out.
 */
function realAffinity(type: string): boolean {
  return /REAL|FLOA|DOUB/i.test(type) && !/INT|CHAR|CLOB|TEXT|BLOB/i.test(type)
}
function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === 'ENOENT' }

/** A final bounded metadata check has no await between the last query and returning its authority. */
function verify(evidence: readonly Evidence[]): void {
  for (const item of evidence) {
    let current: string | null
    try { current = stamp(item.file ? lstatSync(item.path, { bigint: true }) : statSync(item.path, { bigint: true })) }
    catch (error) {
      if (!missing(error)) unavailable('a native store could not be verified')
      current = null
    }
    // A folder's stamp cannot prove no entry was added while its mtime is inside the racy window: on Windows its size
    // is 0 and its times move per ~15.6 ms tick, so a new profile can leave it unchanged (#4924). Only the profiles
    // folder carries a listing, listed again only then.
    const { listing } = item
    if (current !== item.stamp
      || (listing && !listingHeldSync(item.path, listing.names, listing.mtimeMs, listing.stampedAt))) {
      unavailable('the native store pool changed during lookup')
    }
  }
}

/**
 * Missing stores count as evidence too: a profile's first DB may appear while another DB is read.
 * Directory stamps fence added/removed profiles; DB, WAL and rollback-journal stamps fence changed
 * query results and atomic replacement. Work is bounded, not an atomic multi-file snapshot. Any
 * observed change holds this poll, and the next poll starts from a new pool.
 */
export async function readStorePool(
  declared: StoreHomes,
  defaultHome: string,
  query: {
    /** The statement, or one built from the store's own (non-hidden) columns: the stores of a pool may differ. */
    sql: string | ((columns: ReadonlySet<string>) => string)
    params: SqliteParam[]; maxRows: number; maxBuffer: number;
    columns: readonly string[]; pointKey?: string; knownHome?: string;
    /** Retain only for this authority operation, then recheck synchronously after its awaits. */
    capture?: (verify: () => void) => void },
): Promise<StorePoolRow[]> {
  const deadline = performance.now() + 2_000
  const remaining = (): number => {
    const ms = Math.floor(deadline - performance.now())
    if (ms <= 0) unavailable('the native store lookup deadline was reached')
    return ms
  }
  const evidence: Evidence[] = []
  const inspect = async (path: string, kind: 'file' | 'directory' | 'entry'): Promise<BigIntStats | null> => {
    remaining()
    let info: BigIntStats | null
    try { info = kind === 'file' ? await lstat(path, { bigint: true }) : await stat(path, { bigint: true }) }
    catch (error) {
      if (!missing(error)) unavailable('a native store path could not be inspected')
      info = null
    }
    if (info && ((kind === 'file' && !info.isFile()) || (kind === 'directory' && !info.isDirectory()))) {
      unavailable('a native store path has an unexpected file type')
    }
    // SQLite resolves file symlinks and names journals beside the target; hard links may have a
    // journal beside another name. Neither can prove complete WAL evidence from this path.
    if (info && kind === 'file' && info.nlink !== 1n) unavailable('a native store has multiple file links')
    evidence.push({ path, stamp: info ? stamp(info) : null, file: kind === 'file' })
    return info
  }
  await inspect(defaultHome, 'directory')
  const profiles = join(defaultHome, declared.profiles)
  // The stamp's own time, taken just before the stat that makes it (#4924).
  const stampedAt = Date.now()
  const profilesInfo = await inspect(profiles, 'directory')
  const profilesEvidence = evidence[evidence.length - 1]
  const homes = [defaultHome]
  const entries = []
  for await (const entry of identityEntries(profiles, { remaining: declared.max + 1 })) entries.push(entry)
  profilesEvidence.listing = { names: entries.map(entry => entry.name), mtimeMs: profilesInfo ? mtimeMsUp(profilesInfo) : null, stampedAt }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const home = join(profiles, entry.name)
    const info = await inspect(home, 'entry')
    if (!info) unavailable('a profile disappeared during lookup')
    if (info.isDirectory()) homes.push(home)
  }
  if (query.knownHome && !homes.includes(query.knownHome)) {
    await inspect(query.knownHome, 'directory')
    homes.push(query.knownHome)
  }
  const stores: Store[] = []
  const seen = new Map<string, Store>()
  const maxPoolBytes = sqliteValueLimit() ? MAX_POOL_BYTES : MAX_UNFENCED_POOL_BYTES
  let bytes = 0, journalBytes = 0
  for (const home of homes) {
    const path = declared.store(home)
    const start = evidence.length
    const main = await inspect(path, 'file')
    const wal = await inspect(`${path}-wal`, 'file')
    const journal = await inspect(`${path}-journal`, 'file')
    if (!main) {
      if (wal || journal) unavailable('a native store is missing beside its journal')
      continue
    }
    const identity = [main, wal, journal].map(info => info ? nativeFileKey(info) : '-').join('/')
    const alias = seen.get(identity)
    if (alias) { alias.aliases.push(home); continue }
    journalBytes += Number((wal?.size ?? 0n) + (journal?.size ?? 0n))
    bytes += Number(main.size + (wal?.size ?? 0n) + (journal?.size ?? 0n))
    if (journalBytes > MAX_JOURNAL_BYTES) unavailable('the native store journals exceed the 64 MiB read limit')
    if (bytes > maxPoolBytes) unavailable(`the native store pool exceeds the ${maxPoolBytes / 1024 / 1024} MiB read limit`)
    const store = { home, aliases: [home], path, files: evidence.slice(start) }
    seen.set(identity, store)
    stores.push(store)
  }
  verify(evidence)
  const found: StorePoolRow[] = []
  let walked = 0
  for (const store of stores) {
    const read = async (sql: string, params: SqliteParam[], maxBuffer: number): Promise<SqliteRow[]> => {
      const budget = remaining()
      verify(store.files)
      // A value past the reply cap could never be answered, so SQLite refuses it instead of loading it (#5291). Where no
      // read can refuse one (Node 22's binding, the sqlite3 CLI), the 64 MiB ceiling bounds it instead (#5328).
      const result = await sqliteReadAll(store.path, sql, params, {
        busyTimeoutMs: Math.min(250, budget), timeoutMs: budget, maxBuffer, maxValueBytes: maxBuffer,
      })
      if (!result.ok) unavailable('a native store query is unavailable')
      verify(store.files)
      return result.rows
    }
    // A view, virtual table or generated control column can execute unrelated, unbounded work.
    // Repair scans a bounded prefix of this ordinary table, with no full-table sort. Point reads
    // require the declared key to lead the primary index. The walk budget bounds the bytes a scan walks, and the
    // pool's ceiling the rest (a key a seek compares, a column the walk's sum leaves out); the column guards and the
    // read's value limit bound what it loads (#5291).
    // An oversized statement reads as NULL without being loaded: substr loads it whole, which the probe's value limit
    // refuses (#5291). A string the guard lets through is never longer than 16,384 UTF-16 units either. On a 64 KiB
    // page, one kept on its row's own page fails the read instead (see the walk below): held all the same.
    // The guards here and the walk's sum size through `utf8Bytes`: the sqlite3 CLI may be older than `octet_length`
    // (3.43), so there they size through `CAST`, which loads each value, bounded by the ceiling, as before #5291.
    const schema = await read(`SELECT type, CASE WHEN ${utf8Bytes('sql')} <= 16384 THEN sql END AS sql FROM sqlite_schema WHERE name = ? LIMIT 2`, ['sessions'], 20_000)
    if (schema.length !== 1 || schema[0].type !== 'table' || typeof schema[0].sql !== 'string'
      || !/^CREATE\s+TABLE\s/i.test(schema[0].sql)) unavailable('the native session table schema is unavailable')
    const columns = await read('SELECT name, type, hidden, pk FROM pragma_table_xinfo(?) LIMIT 257', ['sessions'], 32_768)
    if (columns.length > 256 || query.columns.some(name => !columns.some(column => column.name === name && column.hidden === 0))
      || (query.pointKey && !columns.some(column => column.name === query.pointKey && column.pk === 1))) {
      unavailable('the native session table has unsupported control columns')
    }
    if (!query.pointKey) {
      // The stored bytes of the rows the scan reads, from their headers alone: octet_length skips a large value
      // instead of loading it. The sum is per row inside the LIMIT subquery, which SQLite materializes under the
      // aggregate: one number a row, never the row. The 65,536 cap covers a value kept on its row's own page, which
      // SQLite checks against the value limit even when octet_length skips it, up to a 64 KiB page (#5291).
      // Left out, though the scan may walk them: a REAL column, whose value octet_length would load, and a generated
      // one. Hermes keeps only numbers in its REAL columns and declares no generated one; the ceiling bounds a store
      // built otherwise.
      const terms = columns.filter(column => column.hidden === 0 && !realAffinity(String(column.type)))
        .map(column => `ifnull(${utf8Bytes(`"${String(column.name).replaceAll('"', '""')}"`)}, 0)`)
      const [sum] = await read(`SELECT ifnull(sum(walked), 0) AS walked FROM (SELECT ${['0', ...terms].join(' + ')} AS walked FROM sessions LIMIT ?)`,
        [query.maxRows + 1], 65_536)
      walked += Number(sum.walked)
      // Not `>`: a sum that is not a number refuses too.
      if (!(walked <= MAX_SCAN_BYTES)) unavailable(`the native session scan exceeds the ${MAX_SCAN_BYTES / 1024 / 1024} MiB read limit`)
    }
    const sql = typeof query.sql === 'string' ? query.sql
      : query.sql(new Set(columns.filter(column => column.hidden === 0).map(column => String(column.name))))
    const result = { rows: await read(sql, query.params, query.maxBuffer) }
    if (result.rows.length > query.maxRows) unavailable('a native store query exceeded its row limit')
    if (found.length + result.rows.length > MAX_POOL_ROWS) unavailable('the native store pool exceeded its row limit')
    for (const row of result.rows) found.push({ home: store.home, aliases: store.aliases, row })
  }
  remaining()
  // Recheck negative claims and directory membership before the selected store's metadata.
  const selected = found.length === 1 ? declared.store(found[0].home) : null
  const otherEvidence = evidence.filter(item => item.path !== selected && item.path !== `${selected}-wal` && item.path !== `${selected}-journal`)
  const selectedEvidence = selected ? evidence.filter(item => item.path === selected || item.path === `${selected}-wal` || item.path === `${selected}-journal`) : []
  const verifyResult = () => { remaining(); verify(otherEvidence); verify(selectedEvidence) }
  verifyResult()
  query.capture?.(verifyResult)
  return found
}
