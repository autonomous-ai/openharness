/**
 * Read-only SQLite access for the engines that keep their conversation in a store instead of a
 * transcript file (opencode, kilo, hermes, devin) and for the session-repair branch that looks them up.
 *
 * Two ways in, tried in this order:
 *
 *  1. `node:sqlite` (`sqliteBuiltin.ts`, eagerly available for hook admission) — built into the Node the installers ship (24.22, see `runtime/current-node`; `node:sqlite` and `busy_timeout` probed on 22.23.2 and 24.22.2),
 *     and into any Node ≥ 22.13 without a flag. In-process, parameterised, no JSON round-trip: the
 *     query that hung the `sqlite3` CLI for good on one machine (an opencode session with a ~7.5 MB
 *     row) finishes here in tens of milliseconds. The binding is SYNCHRONOUS — it blocks the event
 *     loop for the length of the query — so the busy timeout is kept short: a contended read returns
 *     `transient` and the caller polls again next tick, exactly as a locked CLI read did before. The core
 *     runs it on its read threads instead (`sqliteThread.ts`, #1906), never on its own.
 *  2. The `sqlite3` CLI — for a daemon on a Node without the binding (`engines.node >= 20`). Same
 *     invocation the readers always used, plus a hard timeout: a CLI that never answers used to hold
 *     the caller (and, at boot, the whole daemon) forever.
 *
 * Neither present ⇒ `missing`, which the readers report once and stop on, as they did for a missing CLI.
 *
 * Every store this reads is WAL (measured: opencode, kilo, hermes), so a reader never blocks the
 * engine's writer and is rarely blocked by it; `busy_timeout` only covers the checkpoint window.
 */

import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { builtinSqlite, idleWalStore, NATIVE_READER, readBuiltin } from './sqliteBuiltin.js'
import { offThreadSqliteActive, readOffThread } from './sqliteThread.js'

export { idleWalStore }

const execFileAsync = promisify(execFile)

export type SqliteRow = Record<string, unknown>
export type SqliteParam = string | number | null

export interface SqliteReadOptions {
  /** How long the built-in binding may wait on a lock. Short on purpose: on the caller's thread it blocks the event loop. */
  busyTimeoutMs?: number
  /** Hard bound on a read off the caller's thread: the CLI fallback's process, or the core's read thread's answer. */
  timeoutMs?: number
  /** Cap on the rows a read off the caller's thread returns: the CLI's stdout, or the read thread's reply. */
  maxBuffer?: number
  /** Native identity reads above the inline input budget must be killable, with no synchronous fallback. */
  isolate?: boolean
  /** Maximum rows an isolated reader may materialize. */
  maxRows?: number
}

export type SqliteReadResult =
  | { ok: true; rows: SqliteRow[]; via: 'builtin' | 'cli' }
  /** `missing`: no way to read SQLite on this machine. `transient`: locked, mid-write, unreadable — retry. */
  | { ok: false; reason: 'missing' | 'transient'; error?: Error }

/** The engines that keep a conversation in a store; here, not beside the binding, for the handoff. */
export { STORE_ENGINES as SQLITE_BACKED_ENGINES } from '../engines/otherEngines.js'

const DEFAULT_BUSY_TIMEOUT_MS = 250
const DEFAULT_TIMEOUT_MS = 5_000
const DEFAULT_MAX_BUFFER = 32 * 1024 * 1024

// Large identity stores do not fit the synchronous reader's input budget. A read thread's deadline
// only stops waiting: it cannot interrupt native SQLite. These children can actually be killed.
// No waiting queue: a busy caller retries on its next poll. Identical reads share the same child.
const MAX_ISOLATED_READS = 2
const MAX_ISOLATED_REQUEST = 64 * 1024
const isolated = new Map<string, { answer: Promise<SqliteReadResult>; shorten(deadline: number): void }>()
const ISOLATED_READER = String.raw`
const fs = require('node:fs')
const url = require('node:url')
let size = 0
const chunks = []
process.stdin.on('data', chunk => {
  size += chunk.length
  if (size > 65536) process.exit(1)
  chunks.push(chunk)
})
process.stdin.on('end', () => {
  let db
  try {
    const { path, sql, params, busyTimeoutMs, maxBuffer, maxRows } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const Database = process.getBuiltinModule('node:sqlite').DatabaseSync
    // Share the ordinary reader's WAL rules: an idle read must create no engine files.
    const reader = (function(fs, url, Database) {${NATIVE_READER}})(fs, url, Database)
    if (!fs.statSync(path).isFile()) throw new Error('not a regular store')
    const location = url.pathToFileURL(path)
    location.search = 'immutable=1'
    db = new Database(reader.idleWalStore(path) ? location : path, { readOnly: true })
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA mmap_size=0; PRAGMA cache_size=-2048; PRAGMA busy_timeout=' + busyTimeoutMs)
    let rows = 0, bytes = 2
    const statement = db.prepare(sql)
    // One content-free byte distinguishes reaching native iteration from timing out during startup.
    fs.writeSync(2, 'R')
    fs.writeSync(1, '[')
    for (const row of statement.iterate(...params)) {
      if (++rows > maxRows) throw new Error('row limit')
      const text = JSON.stringify(row)
      bytes += Buffer.byteLength(text) + (rows > 1 ? 1 : 0)
      if (bytes > maxBuffer) throw new Error('reply limit')
      fs.writeSync(1, (rows > 1 ? ',' : '') + text)
    }
    fs.writeSync(1, ']')
  } catch { process.exitCode = 1 }
  finally { if (db) db.close() }
})
`

function readIsolated(dbPath: string, sql: string, params: SqliteParam[], options: SqliteReadOptions): Promise<SqliteReadResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER
  const maxRows = options.maxRows ?? 8193
  const busyTimeoutMs = Math.min(Math.max(0, Math.trunc(options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS)), timeoutMs)
  const unavailable = (): SqliteReadResult => ({ ok: false, reason: 'transient' })
  if (![timeoutMs, maxBuffer, maxRows, busyTimeoutMs].every(Number.isSafeInteger)
    || timeoutMs <= 0 || timeoutMs > 5000 || maxBuffer < 2 || maxBuffer > 40 * 1024 * 1024
    || maxRows <= 0 || maxRows > 8193) return Promise.resolve(unavailable())
  const request = JSON.stringify({ path: dbPath, sql, params, busyTimeoutMs, maxBuffer, maxRows })
  if (Buffer.byteLength(request) > MAX_ISOLATED_REQUEST) return Promise.resolve(unavailable())
  const key = request
  const deadline = performance.now() + timeoutMs
  const pending = isolated.get(key)
  if (pending) { pending.shorten(deadline); return pending.answer }
  if (isolated.size >= MAX_ISOLATED_READS) return Promise.resolve(unavailable())
  let shorten = (_deadline: number): void => {}
  const answer = new Promise<SqliteReadResult>(resolve => {
    const chunks: Buffer[] = []
    let bytes = 0, failed = false, until = deadline
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(process.execPath, ['--no-warnings', '--input-type=commonjs', '-e', ISOLATED_READER],
        { shell: false, windowsHide: true, env: {}, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch { resolve(unavailable()); return }
    const stop = (): void => { failed = true; child.kill('SIGKILL') }
    let timer = setTimeout(stop, Math.max(0, until - performance.now()))
    shorten = next => {
      if (next >= until) return
      until = next
      clearTimeout(timer)
      timer = setTimeout(stop, Math.max(0, until - performance.now()))
    }
    child.stdout!.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > maxBuffer) stop()
      else if (!failed) chunks.push(chunk)
    })
    let readinessBytes = 0
    child.stderr!.on('data', (chunk: Buffer) => {
      readinessBytes += chunk.length
      if (readinessBytes > 1 || chunk.toString() !== 'R') stop()
    })
    child.on('error', () => { failed = true })
    child.stdin!.on('error', stop)
    // Keep the slot charged until close: killing is asynchronous, and partial/late output is never authority.
    child.once('close', code => {
      clearTimeout(timer)
      if (failed || code !== 0 || readinessBytes !== 1 || performance.now() >= until) { resolve(unavailable()); return }
      try {
        const rows: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(Array.isArray(rows) && rows.length <= maxRows
          ? { ok: true, rows: rows as SqliteRow[], via: 'builtin' } : unavailable())
      } catch { resolve(unavailable()) }
    })
    child.stdin!.end(request)
  })
  isolated.set(key, { answer, shorten: next => shorten(next) })
  void answer.then(() => { isolated.delete(key) })
  return answer
}

// ---- CLI fallback -------------------------------------------------------------------------------

/**
 * The CLI takes no bound parameters, so the values are inlined as SQL literals: strings with their
 * quotes doubled (the only escaping SQLite needs), numbers as finite decimals, null as NULL. A NUL
 * byte cannot be carried in a literal and is refused rather than truncated. A `?` inside a string
 * literal of the SQL itself (`json_extract(data, '$.a?')`) is left alone: only bare ones bind.
 */
export function inlineSqlParams(sql: string, params: SqliteParam[]): string {
  let index = 0
  const out = sql.replace(/'(?:[^']|'')*'|\?/g, (match) => {
    if (match !== '?') return match
    if (index >= params.length) throw new Error('sqlite: more placeholders than parameters')
    const value = params[index++]
    if (value === null) return 'NULL'
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error('sqlite: non-finite number parameter')
      return String(value)
    }
    if (value.includes('\0')) throw new Error('sqlite: NUL byte in string parameter')
    return `'${value.replace(/'/g, "''")}'`
  })
  if (index !== params.length) throw new Error('sqlite: more parameters than placeholders')
  return out
}

/** A path as a `file:` URI body: the three characters SQLite's URI parser would otherwise read as syntax. */
function uriPath(path: string): string {
  return path.replace(/[%?#]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
}

async function readCli(
  dbPath: string,
  sql: string,
  params: SqliteParam[],
  timeoutMs: number,
  maxBuffer: number,
): Promise<SqliteReadResult> {
  let inlined: string
  try {
    inlined = inlineSqlParams(sql, params)
  } catch (err) {
    return { ok: false, reason: 'transient', error: err as Error }
  }
  let stdout: string
  try {
    // `.timeout` is the SILENT dot-command form — `PRAGMA busy_timeout=…` prints a row under -json and
    // would corrupt the single-array parse below. `query_only` is silent and guards against writes.
    // `mode=ro` so a path that does not exist yet is an error, not a freshly created empty store.
    ;({ stdout } = await execFileAsync(
      'sqlite3',
      ['-json', '-cmd', '.timeout 3000', '-cmd', 'PRAGMA query_only=1', `file:${uriPath(dbPath)}?mode=ro${idleWalStore(dbPath) ? '&immutable=1' : ''}`, inlined],
      { maxBuffer, timeout: timeoutMs, killSignal: 'SIGKILL' },
    ))
  } catch (err) {
    const error = err as NodeJS.ErrnoException
    if (error?.code === 'ENOENT') return { ok: false, reason: 'missing', error }
    return { ok: false, reason: 'transient', error }
  }
  const trimmed = stdout.trim()
  if (!trimmed) return { ok: true, rows: [], via: 'cli' }
  try {
    const rows = JSON.parse(trimmed) as unknown
    return { ok: true, rows: Array.isArray(rows) ? rows as SqliteRow[] : [], via: 'cli' }
  } catch (err) {
    return { ok: false, reason: 'transient', error: err as Error }
  }
}

// ---- entry point --------------------------------------------------------------------------------

/**
 * Run one read-only statement against `dbPath` and return its rows. `?` placeholders are bound from
 * `params` in order — build the SQL as a constant and pass the values here, never paste them in.
 */
export async function sqliteReadAll(
  dbPath: string,
  sql: string,
  params: SqliteParam[] = [],
  options: SqliteReadOptions = {},
): Promise<SqliteReadResult> {
  if (options.isolate) return readIsolated(dbPath, sql, params, options)
  const Database = builtinSqlite()
  const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS
  // The core reads on its read threads (#1906): a whole Devin session on a 36 GB store held its thread past the
  // master's heartbeats, and the master killed it again and again.
  if (Database && offThreadSqliteActive()) {
    return readOffThread(dbPath, sql, params, busyTimeoutMs,
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.maxBuffer ?? DEFAULT_MAX_BUFFER)
  }
  if (Database) return readBuiltin(Database, dbPath, sql, params, busyTimeoutMs)
  return readCli(
    dbPath,
    sql,
    params,
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    options.maxBuffer ?? DEFAULT_MAX_BUFFER,
  )
}
