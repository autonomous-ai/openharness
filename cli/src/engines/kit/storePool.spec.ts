/** Real private SQLite pools and controlled native races. No owner daemon, engine or home. */
import { execFileSync } from 'node:child_process'
import { linkSync, mkdirSync, mkdtempSync, opendirSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { removeLink } from '../../lib/removePath.js'
import { sqliteValueLimit } from '../../lib/sqliteRead.js'
import { LARGE_INO, NEAR_INO, withIno } from '../../testing/largeFileId.js'

const control = vi.hoisted(() => ({
  failures: new Map<string, string>(),
  afterQuery: undefined as undefined | ((path: string) => void | Promise<void>),
  afterStat: undefined as undefined | ((path: string) => void),
  /** A frozen path answers every stat with its first one, as a Windows folder does within one clock tick (#4924). */
  frozen: new Map<string, import('node:fs').Stats | import('node:fs').BigIntStats | undefined>(),
  /** A listed path's every stat answers this file id, as NTFS gives one above 2^53 (#5007). */
  ids: new Map<string, bigint>(),
  /** A listed path's every stat answers this size, so a store past the ceiling needs no such file (NTFS allocates one). */
  sizes: new Map<string, bigint>(),
  result: undefined as undefined | import('../../lib/sqliteRead.js').SqliteReadResult,
  now: undefined as number | undefined,
  queries: [] as Array<{ path: string; options: import('../../lib/sqliteRead.js').SqliteReadOptions }>,
  /** Every statement read, the pool's own probes included. */
  statements: [] as string[],
  /** Lets the sqlite3 CLI run, for the test that reads without node:sqlite. */
  cli: false,
  /** The reads the sqlite3 CLI ran. */
  cliReads: 0,
  processes: [] as import('../../lib/processTable.js').ProcessRow[],
}))
vi.mock('../../lib/processTable.js', async original => ({ ...await original<object>(), processRows: async () => control.processes }))
vi.mock('../../lib/processEvidence.js', async () => {
  const { nativeConversationFixture } = await import('../../testing/nativeConversationEvidence.js')
  return { readProcessEvidence: (...args: Parameters<typeof import('../../lib/processEvidence.js')['readProcessEvidence']>) =>
    nativeConversationFixture(async () => [], async () => control.processes).processes(...args) }
})
vi.mock('../../lib/deleteAgentFallback.js', () => ({ checkPidRuntime: vi.fn(), terminateDeletedAgent: vi.fn(async () => 'gone') }))
vi.mock('../../core/engines/cursorTasks.js', () => ({ removePendingCursorTasks: vi.fn(async () => {}) }))
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual,
    execFile: (command: string, args: string[], options: import('node:child_process').ExecFileOptions, done: (error: Error | null, value: unknown) => void) => {
      // The sqlite3 CLI is the reader itself on a Node without node:sqlite: only the test that reads through it.
      if (command === 'sqlite3' && control.cli) {
        control.cliReads++
        actual.execFile(command, args, options, (error, stdout, stderr) => done(error, { stdout, stderr }))
        return
      }
      if (command !== 'ps' || JSON.stringify(args) !== JSON.stringify(['-p', String(process.pid), '-o', 'lstart='])) {
        throw new Error('Native identity tests must not launch a host binary')
      }
      queueMicrotask(() => done(null, 'fixture-start'))
    },
  }
})
vi.mock('../inProcess.js', () => ({ loadEngine: () => { throw new Error('Session control must remain eager') } }))
vi.mock('node:perf_hooks', async original => {
  const actual = await original<typeof import('node:perf_hooks')>()
  return { ...actual, performance: { now: () => control.now ?? actual.performance.now() } }
})
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs,
    lstat: async (...args: Parameters<typeof fs.lstat>) => {
      const path = String(args[0])
      const code = control.failures.get(`lstat:${path}`)
      if (code) throw Object.assign(new Error('controlled file inspection failure'), { code })
      return withStat(path, await fs.lstat(...args))
    },
    stat: async (...args: Parameters<typeof fs.stat>) => {
      const path = String(args[0])
      const code = control.failures.get(`stat:${path}`)
      if (code) throw Object.assign(new Error('controlled inspection failure'), { code })
      const answer = control.frozen.get(path) ?? withStat(path, await fs.stat(...args))
      if (control.frozen.has(path)) control.frozen.set(path, answer)
      control.afterStat?.(path)
      return answer
    },
    opendir: async (...args: Parameters<typeof fs.opendir>) => {
      const code = control.failures.get(`opendir:${args[0]}`)
      if (code) throw Object.assign(new Error('controlled listing failure'), { code })
      return fs.opendir(...args)
    },
  }
})
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  const guarded = (name: 'statSync' | 'lstatSync') => (...args: Parameters<typeof fs.statSync>) => {
    const path = String(args[0])
    const code = control.failures.get(`${name}:${path}`)
    if (code) throw Object.assign(new Error('controlled verification failure'), { code })
    return control.frozen.get(path) ?? withStat(path, fs[name](...args))
  }
  return { ...fs, statSync: guarded('statSync'), lstatSync: guarded('lstatSync'), opendirSync: vi.fn(fs.opendirSync) }
})
// One binding for the file. The reader's mock below is built once, and vi.resetModules does not rebuild it: without this,
// each test's own copy of the binding (its override, and the SQL sqlitePage writes for it) is not the one it reads with.
vi.mock('../../lib/sqliteBuiltin.js', async original => original())
vi.mock('../../lib/sqliteRead.js', async original => {
  const sqlite = await original<typeof import('../../lib/sqliteRead.js')>()
  return { ...sqlite, sqliteReadAll: async (...args: Parameters<typeof sqlite.sqliteReadAll>) => {
    control.statements.push(args[1])
    if (args[1].includes('sqlite_schema') || args[1].includes('pragma_table_xinfo') || args[1].includes('AS walked')) {
      return sqlite.sqliteReadAll(...args)
    }
    control.queries.push({ path: args[0], options: args[3] ?? {} })
    const answer = control.result ?? await sqlite.sqliteReadAll(...args)
    await control.afterQuery?.(args[0])
    return answer
  } }
})

/** [info], with the file id and size the test lists for [path]. */
function withStat<T extends import('node:fs').Stats | import('node:fs').BigIntStats | undefined>(path: string, info: T): T {
  if (!info) return info
  const ino = control.ids.get(path), size = control.sizes.get(path)
  const listed = ino === undefined ? info : withIno(info, ino)
  return size === undefined ? listed
    : Object.setPrototypeOf({ ...listed, size: typeof info.size === 'bigint' ? size : Number(size) }, Object.getPrototypeOf(info))
}

let root: string, home: string
let fixtureRegistry: typeof import('../../lib/registry.js')['registry'] | undefined
let pool: typeof import('./storePool.js').readStorePool
let repair: typeof import('../../lib/sessionRepair.js').findLiveSession
let declared: import('./storeHomes.js').StoreHomes
let Database: {
  new(path: string): { exec(sql: string): void; prepare(sql: string): { run(...args: unknown[]): void }; close(): void }
}
const id = '20261009_120000_aaaa', other = '20261009_120001_bbbb'
const MIB = 1024 * 1024
/** The bytes store() writes besides started_at, which is REAL and left out of the walk. */
const fixed = id.length + 'cli'.length + '/fixture/work'.length
const query ={ sql: 'SELECT id FROM sessions WHERE cwd = ? LIMIT 2', params: ['/fixture/work'], maxRows: 2, maxBuffer: 4096, columns: ['id', 'cwd'] }
function store(dir: string, ids: string[] = [id]): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'state.db')
  const db = new Database(path)
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, cwd TEXT, started_at REAL)')
  const insert = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)')
  for (const value of ids) insert.run(value, 'cli', '/fixture/work', Date.parse('2026-10-09T12:00:00Z') / 1000)
  db.close()
  return path
}
function update(path: string, sql: string): void {
  const db = new Database(path)
  db.exec(sql)
  db.close()
}
const read = () => pool(declared, home, query)
const find = () => repair('hermes', '/fixture/work', Date.parse('2026-10-09T11:59:00Z'))
const held = (work: Promise<unknown>) => expect(work).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
// Node 22's node:sqlite has no limits: a test of the value limit, or of the 512 MiB ceiling it fences, runs where one is
// enforced (#5328).
const withValueLimit = it.skipIf(!sqliteValueLimit())
beforeEach(async () => {
  fixtureRegistry = undefined
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hermes-store-pool-')))
  home = join(root, 'hermes')
  for (const name of ['HOME', 'ADAPTER_DATA_DIR', 'ADAPTER_RUNTIME_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_PROJECTS_DIR',
    'CODEX_HOME', 'CURSOR_HOME', 'CURSOR_CONFIG_DIR', 'CURSOR_DATA_DIR', 'COPILOT_HOME', 'GROK_HOME', 'AGY_HOME',
    'AGY_CONFIG_DIR', 'PI_HOME', 'MUSE_HOME', 'COMMANDCODE_HOME', 'AMP_SESSIONS_DIR', 'OPENCODE_DATA_DIR',
    'KILO_DATA_DIR', 'DEVIN_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']) vi.stubEnv(name, join(root, name))
  vi.stubEnv('HERMES_HOME', home)
  vi.resetModules()
  const processChecks = await import('../../lib/deleteAgentFallback.js')
  vi.mocked(processChecks.checkPidRuntime).mockReset().mockResolvedValue({ state: 'gone', reason: 'fixture process ended' })
  vi.mocked(processChecks.terminateDeletedAgent).mockReset().mockResolvedValue('gone')
  Database = (process.getBuiltinModule('node:sqlite') as { DatabaseSync: typeof Database }).DatabaseSync
  pool = (await import('./storePool.js')).readStorePool
  repair = (await import('../../lib/sessionRepair.js')).findLiveSession
  declared = (await import('../hermes/contract.js')).HERMES_HOMES
})
afterEach(async () => {
  await fixtureRegistry?.flush({ exiting: true })
  ;(await import('../../lib/sqliteBuiltin.js')).closeSqliteHandles()
  control.failures.clear(); control.afterQuery = undefined; control.afterStat = undefined; control.frozen.clear()
  control.ids.clear(); control.sizes.clear()
  control.result = undefined; control.now = undefined; control.queries = []; control.statements = []; control.cli = false
  control.cliReads = 0; control.processes = []
  vi.clearAllMocks()
  vi.restoreAllMocks(); vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('builds each store\'s statement from that store\'s own columns', async () => {
  // Hermes 0.23 reconciles created_source onto the stores it opens; a profile an older Hermes last ran may lack it.
  store(home)
  const profile = store(join(home, 'profiles', 'new'), [other])
  update(profile, 'ALTER TABLE sessions ADD COLUMN created_source TEXT')
  const seen: string[][] = []
  const rows = await pool(declared, home, { ...query, sql: columns => {
    seen.push([...columns].filter(name => name === 'created_source'))
    return columns.has('created_source') ? "SELECT id, 'surfaced' AS kind FROM sessions WHERE cwd = ? LIMIT 2" : "SELECT id, 'plain' AS kind FROM sessions WHERE cwd = ? LIMIT 2"
  } })
  expect(seen).toEqual([[], ['created_source']])
  expect(rows.map(({ row }) => [row.id, row.kind])).toEqual([[id, 'plain'], [other, 'surfaced']])
})

it('finds a newly created profile despite a warm optional home cache', async () => {
  store(home, [])
  const { listStoreHomes } = await import('./storeHomes.js')
  expect(await listStoreHomes(declared, home)).toEqual([home])
  const profile = join(home, 'profiles', 'new')
  store(profile)
  expect(await find()).toEqual({ sessionId: id, hermesHome: profile })
  expect(await listStoreHomes(declared, home)).toEqual([home])
})

it('counts every row, including two matches inside a single store beside a unique profile', async () => {
  store(home, [id, other]); store(join(home, 'profiles', 'work'))
  expect(await find()).toBeNull()
  expect(await read()).toHaveLength(3)
})

it('excludes proven unrelated editor/gateway rows without turning malformed matching evidence into absence', async () => {
  const path = store(home)
  update(path, `INSERT INTO sessions VALUES ('editor', 'acp', NULL, NULL), ('unrelated', NULL, '/elsewhere', NULL)`)
  expect(await find()).toEqual({ sessionId: id, hermesHome: home })
  update(path, "UPDATE sessions SET cwd = '/fixture/work' WHERE id = 'unrelated'")
  await held(find())
})

it('proves empty homes without creating stores or loading an optional engine', async () => {
  expect(await read()).toEqual([])
  mkdirSync(join(home, 'profiles', 'unwritten'), { recursive: true })
  expect(await find()).toBeNull()
  expect(control.queries).toEqual([])
})

it.each(['default', 'earlier', 'later'])('holds an unreadable %s store beside a unique healthy claim, then recovers', async where => {
  const good = join(home, 'profiles', 'middle')
  store(good)
  const bad = where === 'default' ? home : join(home, 'profiles', where === 'earlier' ? 'a' : 'z')
  mkdirSync(bad, { recursive: true }); writeFileSync(join(bad, 'state.db'), 'not sqlite')
  await held(find())
  rmSync(join(bad, 'state.db')); store(bad, [])
  expect(await find()).toEqual({ sessionId: id, hermesHome: good })
})

it.each(['stat', 'opendir'])('cannot accept the default answer with incomplete %s evidence', async operation => {
  store(home)
  const target = join(home, 'profiles')
  control.failures.set(`${operation}:${target}`, 'EACCES')
  await held(find())
  control.failures.clear()
  expect(await find()).toEqual({ sessionId: id, hermesHome: home })
})

it('bounds streamed profile entries rather than truncating an allocated directory listing', async () => {
  store(home)
  for (let i = 0; i < 65; i++) mkdirSync(join(home, 'profiles', String(i)), { recursive: true })
  await expect(find()).rejects.toThrow('entry limit')
  expect(control.queries).toHaveLength(0)
  rmSync(join(home, 'profiles', '64'), { recursive: true })
  expect(await find()).toEqual({ sessionId: id, hermesHome: home })
})

it('deduplicates aliases to one physical store but retains all path evidence', async () => {
  const profile = join(home, 'profiles', 'a')
  store(profile)
  symlinkSync(profile, join(home, 'profiles', 'alias'), 'dir')
  expect(await find()).toEqual({ sessionId: id, hermesHome: profile })
  expect(control.queries).toHaveLength(1)
  control.afterQuery = () => { removeLink(join(home, 'profiles', 'alias')); control.afterQuery = undefined }
  await held(find())
})

it('reads two profiles whose store ids round to one Number as two stores (#5007)', async () => {
  store(home, [])
  const a = store(join(home, 'profiles', 'a'), [id]), b = store(join(home, 'profiles', 'b'), [other])
  control.ids.set(a, LARGE_INO); control.ids.set(b, NEAR_INO)
  expect(await read()).toHaveLength(2)
})

it.each(['symlink', 'hardlink'])('holds a database %s whose actual live WAL is outside the declared home', async kind => {
  store(home)
  const target = store(join(root, 'outside'), [])
  const writer = new Database(target)
  try {
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;')
    writer.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(other, 'cli', '/fixture/work', 1791547200)
    const profile = join(home, 'profiles', 'linked')
    mkdirSync(profile, { recursive: true })
    if (kind === 'symlink') symlinkSync(target, join(profile, 'state.db'))
    else linkSync(target, join(profile, 'state.db'))
    await held(find())
    expect(control.queries).toHaveLength(0)
  } finally { writer.close() }
})

it.each(['wal', 'journal'])('holds a linked %s instead of trusting lexical sidecar evidence', async kind => {
  store(home)
  const target = join(root, 'sidecar')
  writeFileSync(target, 'controlled journal')
  symlinkSync(target, join(home, `state.db-${kind}`))
  await held(find())
})

it('fences a regular database changed to a symlink during the query', async () => {
  const path = store(home)
  control.afterQuery = () => {
    control.afterQuery = undefined
    const target = join(root, 'moved.db')
    renameSync(path, target); symlinkSync(target, path)
  }
  await held(find())
})

it.each(['store', 'profile', 'wal', 'journal'])('holds a new %s appearing while another store is queried', async change => {
  store(home)
  const unwritten = join(home, 'profiles', 'unwritten')
  mkdirSync(unwritten, { recursive: true })
  control.afterQuery = () => {
    control.afterQuery = undefined
    if (change === 'store') store(unwritten)
    else if (change === 'profile') store(join(home, 'profiles', 'new'))
    else writeFileSync(join(home, `state.db-${change}`), 'pending native journal')
  }
  await held(find())
})

it('holds a profile added in the same tick as the profiles listing', async () => {
  store(home)
  mkdirSync(join(home, 'profiles', 'unwritten'), { recursive: true })
  // Dated ahead: an mtime ahead of the clock is always inside the racy window, so a stall cannot age the frozen folder out of it (#4924).
  const future = new Date(Date.now() + 60_000); utimesSync(join(home, 'profiles'), future, future)
  control.frozen.set(join(home, 'profiles'), undefined)
  control.afterQuery = () => {
    control.afterQuery = undefined
    store(join(home, 'profiles', 'new'))
  }
  await expect(read()).rejects.toThrow('native store pool changed')
})

it('proves a profiles folder older than the racy window without listing it again', async () => {
  store(home)
  store(join(home, 'profiles', 'one'), [other])
  // A folder last changed before the racy window cannot hide a new entry behind its stamp (#4924).
  const past = new Date(Date.now() - 60_000)
  utimesSync(join(home, 'profiles'), past, past)
  await read()
  expect(vi.mocked(opendirSync).mock.calls.map(([path]) => path)).not.toContain(join(home, 'profiles'))
})

it.each(['selected', 'negative'])('holds a changed %s query while a later store is read', async kind => {
  const first = store(home, kind === 'selected' ? [id] : [])
  const last = store(join(home, 'profiles', 'last'), kind === 'selected' ? [] : [id])
  control.afterQuery = path => {
    if (path !== last) return
    control.afterQuery = undefined
    update(first, kind === 'selected' ? 'DELETE FROM sessions' : `INSERT INTO sessions VALUES ('${other}', 'cli', '/fixture/work', 1791547200)`)
  }
  await held(find())
})

it('holds a replaced database even when the old open handle still answers', async () => {
  const path = store(home)
  control.afterQuery = () => {
    control.afterQuery = undefined
    renameSync(path, join(home, 'old.db')); store(home, [other])
  }
  await held(find())
  expect(await find()).toEqual({ sessionId: other, hermesHome: home })
})

it('fences profile disappearance and replacement during enumeration', async () => {
  store(home)
  const profile = join(home, 'profiles', 'unwritten')
  mkdirSync(profile, { recursive: true })
  control.afterStat = path => {
    if (path !== profile) return
    control.afterStat = undefined
    rmSync(profile, { recursive: true })
  }
  await held(find())
})

it.each(['state.db', 'state.db-wal', 'state.db-journal'])('holds nonregular native %s without asking SQLite', async name => {
  store(join(home, 'profiles', 'good'))
  mkdirSync(join(home, name))
  await held(find())
  expect(control.queries).toEqual([])
})

it('holds an orphan journal instead of treating its missing database as empty', async () => {
  mkdirSync(home)
  writeFileSync(join(home, 'state.db-wal'), 'orphan')
  await held(find())
})

it.each(['missing', 'transient'] as const)('keeps unavailable SQLite %s distinct from a known empty pool', async reason => {
  store(home)
  control.result = { ok: false, reason }
  await held(find())
  control.result = undefined
  expect(await find()).toEqual({ sessionId: id, hermesHome: home })
})

it('holds malformed ids and unexpectedly unbounded query results', async () => {
  store(home)
  for (const value of [null, 42, '../escape', 'x'.repeat(10_000)]) {
    control.result = { ok: true, rows: [{ id: value, source: 'cli', cwd: '/fixture/work', started_at: 1791547200 }], via: 'builtin' }
    await held(find())
  }
  control.result = { ok: true, rows: [{ id }, { id }, { id }], via: 'builtin' }
  await expect(read()).rejects.toThrow('row limit')
})

it('shares one deadline across stores and passes the remaining budget to SQLite', async () => {
  store(home); store(join(home, 'profiles', 'later'), [])
  control.now = 0
  control.afterQuery = () => { control.now = 2_001 }
  await expect(find()).rejects.toThrow('deadline')
  expect(control.queries).toHaveLength(1)
  expect(control.queries[0].options).toEqual({ busyTimeoutMs: 250, timeoutMs: 2000, maxBuffer: 40 * 1024 * 1024, maxValueBytes: 40 * 1024 * 1024 })
})

withValueLimit('holds a value its query loads past the read\'s reply cap, without loading it (needs node:sqlite limits, Node 24)', async () => {
  update(store(home), "ALTER TABLE sessions ADD COLUMN notes TEXT; UPDATE sessions SET notes = printf('%.*c', 16384, 'x')")
  // query.maxBuffer is 4,096: the value limit refuses the 16 KiB value rather than loading it (#5291).
  await expect(pool(declared, home, { ...query, sql: 'SELECT id, notes FROM sessions WHERE cwd = ? LIMIT 2' }))
    .rejects.toThrow('a native store query is unavailable')
})

withValueLimit('holds a large value in a column the store declares REAL, which octet_length cannot skip (needs node:sqlite limits, Node 24)', async () => {
  // A REAL column's affinity step loads the value before octet_length sees it, so no guard skips it; only the value
  // limit bounds it (Review Focus 5, #5291).
  update(store(home), "UPDATE sessions SET started_at = printf('%.*c', 16384, 'x')")
  await expect(pool(declared, home, { ...query,
    sql: 'SELECT id, CASE WHEN octet_length(started_at) <= 64 THEN started_at END AS started_at FROM sessions WHERE cwd = ? LIMIT 2' }))
    .rejects.toThrow('a native store query is unavailable')
})

it('holds a working directory past its guard as invalid discovery evidence, and one past the scan\'s value limit before the scan', async () => {
  // One byte past the 4,096-byte guard: the guard reads it as NULL (#5291).
  const path = store(home)
  update(path, "UPDATE sessions SET cwd = printf('%.*c', 4097, 'x')")
  await expect(find()).rejects.toThrow('invalid discovery evidence')
  // 40 MiB + 1 byte, past the scan's 40 MiB reply cap: the 32 MiB walk budget refuses it before the scan loads it.
  update(path, "UPDATE sessions SET cwd = printf('%.*c', 41943041, 'x')")
  control.queries = []
  await expect(find()).rejects.toThrow('the native session scan exceeds the 32 MiB read limit')
  expect(control.queries).toEqual([])
})

it('holds a sessions schema past 16,384 bytes as unavailable, without loading it', async () => {
  mkdirSync(home, { recursive: true })
  // A CREATE of about 34 KB, past the probe's 20,000-byte value limit: the guard reads it as NULL instead (#5291).
  update(join(home, 'state.db'), `CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, cwd TEXT, started_at REAL, ${
    Array.from({ length: 1000 }, (_, n) => `column_with_a_long_name_${n} TEXT`).join(', ')})`)
  await expect(find()).rejects.toThrow('the native session table schema is unavailable')
  expect(control.queries).toEqual([])
})

it('holds a failed final inspection even after a successful SQL query', async () => {
  const path = store(home)
  control.afterQuery = () => { control.failures.set(`lstatSync:${path}`, 'EACCES') }
  await held(find())
})

/** A store past 64 MiB whose session table is small: its history, 65 MiB, is in another table. */
function pastSixtyFour(): void {
  update(store(home), `CREATE TABLE messages (body BLOB);
    WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM rows WHERE n<65) INSERT INTO messages SELECT zeroblob(1048576) FROM rows`)
}

withValueLimit('reads a pool past 64 MiB whose history is in another table (needs node:sqlite limits, Node 24)', async () => {
  pastSixtyFour()
  expect(await find()).toEqual({ sessionId: id, hermesHome: home })
  expect(await read()).toHaveLength(1)
})

// Node 22's node:sqlite has no limits (`engines` allows 22.15), and the sqlite3 CLI takes none: there no read can refuse
// a value, so the 512 MiB ceiling has no fence and the pool keeps 64 MiB (#5328).
it.each(['node:sqlite without limits', 'the sqlite3 CLI'])('refuses a pool past 64 MiB whose history is in another table, through %s', async via => {
  pastSixtyFour()
  const { overrideBuiltinSqlite } = await import('../../lib/sqliteBuiltin.js')
  const Real = Database as unknown as import('../../lib/sqliteBuiltin.js').DatabaseConstructor
  overrideBuiltinSqlite(via === 'the sqlite3 CLI' ? null : class {
    private readonly db: import('../../lib/sqliteBuiltin.js').DatabaseLike
    constructor(path: string | URL, options: { readOnly: boolean }) { this.db = new Real(path, options) }
    prepare(sql: string) { return this.db.prepare(sql) }
    exec(sql: string) { this.db.exec(sql) }
    close() { this.db.close() }
  })
  onTestFinished(() => overrideBuiltinSqlite(undefined))
  await expect(find()).rejects.toThrow('the native store pool exceeds the 64 MiB read limit')
  await expect(read()).rejects.toThrow('the native store pool exceeds the 64 MiB read limit')
  expect(control.statements).toEqual([])
})

// Written out, not imported: a change to the ceiling fails here first (#5291).
const POOL_LIMIT = 512n * 1024n * 1024n

withValueLimit.each(['main', 'aggregate'])('bounds the pool\'s %s bytes before SQLite executes a query (needs node:sqlite limits, Node 24)', async kind => {
  const path = store(home)
  if (kind === 'main') control.sizes.set(path, POOL_LIMIT + 1n)
  else {
    control.sizes.set(path, POOL_LIMIT / 2n)
    control.sizes.set(store(join(home, 'profiles', 'second'), []), POOL_LIMIT / 2n + 1n)
  }
  await expect(find()).rejects.toThrow('the native store pool exceeds the 512 MiB read limit')
  expect(control.queries).toEqual([])
})

it.each(['wal', 'journal', 'aggregate'])('bounds %s journal bytes before SQLite executes a query', async kind => {
  const path = store(home)
  if (kind === 'aggregate') {
    for (const target of [path, store(join(home, 'profiles', 'second'), [])]) {
      writeFileSync(`${target}-wal`, '')
      truncateSync(`${target}-wal`, 33 * 1024 * 1024)
    }
  } else {
    writeFileSync(`${path}-${kind}`, '')
    truncateSync(`${path}-${kind}`, 65 * 1024 * 1024)
  }
  await expect(find()).rejects.toThrow('the native store journals exceed the 64 MiB read limit')
  expect(control.queries).toEqual([])
})

it.each(['TEXT', 'FLOATING POINT'])('refuses a scan whose session rows pass the 32 MiB walk budget, before the scan runs (%s)', async type => {
  // Hermes's schema 17 stores system_prompt before cwd, so the repair scan walks every prompt (#5291). FLOATING POINT
  // names FLOA but has INTEGER affinity (its INT wins, sqlite.org/datatype3.html §3.1): counted, never left out as REAL.
  const path = store(home)
  update(path, `ALTER TABLE sessions ADD COLUMN system_prompt ${type}; UPDATE sessions SET system_prompt = zeroblob(${32 * MIB - fixed})`)
  expect(await find()).toEqual({ sessionId: id, hermesHome: home })
  // One stored byte more, in a row of its own: rewriting the prompt's row would double the store to 64 MiB.
  update(path, "INSERT INTO sessions (id) VALUES ('x')")
  control.queries = []
  await expect(find()).rejects.toThrow('the native session scan exceeds the 32 MiB read limit')
  expect(control.queries).toEqual([])
})

it('sums the walk across the pool\'s stores and never scans the store that passes it', async () => {
  // One lookup reads its stores one after another, so the budget is the lookup's, not each store's (#5291).
  const prompt = `ALTER TABLE sessions ADD COLUMN system_prompt TEXT; UPDATE sessions SET system_prompt = zeroblob(${16 * MIB})`
  update(store(home), prompt)
  update(store(join(home, 'profiles', 'second'), [other]), prompt)
  await expect(find()).rejects.toThrow('the native session scan exceeds the 32 MiB read limit')
  expect(control.queries.map(q => q.path)).toEqual([join(home, 'state.db')])
})

withValueLimit.each(['REAL', 'FLOAT', 'DOUBLE PRECISION', 'floa'])('leaves a %s column out of the walk, which octet_length would load, and counts a quoted name (needs node:sqlite limits, Node 24)', async type => {
  // Counted, the REAL column's 128 KiB value would be loaded past the walk read's value limit. The TEXT one is counted
  // from its header alone; its name, unquoted or with its quote not doubled, would not parse (Review Focus 6, #5291).
  // Without a value limit nothing refuses the load, and the read passes with the REAL column counted (#5328).
  update(store(home), `ALTER TABLE sessions ADD COLUMN "odd ""real" ${type}; ALTER TABLE sessions ADD COLUMN "odd ""text" TEXT;
    UPDATE sessions SET "odd ""real" = printf('%.*c', 131072, 'x'), "odd ""text" = printf('%.*c', 131072, 'x')`)
  expect(await read()).toHaveLength(1)
})

it('reads the walk of a store with 64 KiB pages', async () => {
  // SQLite checks a value kept on its row's own page against the value limit even when octet_length skips it, so the
  // walk read's limit covers a whole 64 KiB page (#5291).
  mkdirSync(home)
  update(join(home, 'state.db'), `PRAGMA page_size = 65536;
    CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, system_prompt TEXT, cwd TEXT, started_at REAL);
    INSERT INTO sessions VALUES ('${id}', 'cli', printf('%.*c', 40000, 'p'), '/fixture/work', 1791547200)`)
  expect(await find()).toEqual({ sessionId: id, hermesHome: home })
})

it('refuses an oversized unindexed sessions table after a bounded prefix without sorting it', async () => {
  const path = store(home, [])
  update(path, `WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM rows WHERE n<8193)
    INSERT INTO sessions SELECT printf('20261009_120000_%04x', n), 'cli', '/fixture/work', 1791547200 FROM rows`)
  await expect(find()).rejects.toThrow('row limit')
})

it.each(['view', 'virtual', 'generated'])('holds a %s sessions schema before running its control query', async kind => {
  mkdirSync(home)
  const db = new Database(join(home, 'state.db'))
  if (kind === 'view') db.exec("CREATE VIEW sessions AS SELECT 'id' AS id, 'cli' AS source, '/fixture/work' AS cwd, 1791547200 AS started_at")
  else if (kind === 'virtual') db.exec('CREATE VIRTUAL TABLE sessions USING fts5(id, source, cwd, started_at)')
  else db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT GENERATED ALWAYS AS ('cli') VIRTUAL, cwd TEXT, started_at REAL)")
  db.close()
  await held(find())
  expect(control.queries).toEqual([])
})

// Skipped where there is no sqlite3 CLI (Windows), as sqlitePage's CLI case is. A CLI older than 3.43 has no
// octet_length, so a statement naming it fails every Hermes read there and the sessions hold (#5291).
const hasSqlite3 = (() => { try { execFileSync('sqlite3', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()
;(hasSqlite3 ? it : it.skip)('reads the repair scan, the hook\'s source and its pane through the sqlite3 CLI with no octet_length', async () => {
  const path = store(home)
  update(path, `ALTER TABLE sessions ADD COLUMN created_source TEXT; ALTER TABLE sessions ADD COLUMN system_prompt TEXT;
    UPDATE sessions SET system_prompt = 'p'; CREATE TABLE state_meta (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO state_meta VALUES ('gateway.local_policy.v1:${id}', json_object('policy', json_object('client_env_json', '{"TMUX_PANE":"%1"}')))`)
  const { overrideBuiltinSqlite } = await import('../../lib/sqliteBuiltin.js')
  overrideBuiltinSqlite(null)
  onTestFinished(() => overrideBuiltinSqlite(undefined))
  control.cli = true
  const { HERMES_SESSION_PANE, HERMES_SOURCE } = await import('../hermes/contract.js')
  const { storeSourceQuery } = await import('./storeSource.js')
  const { utf8Bytes } = await import('../../lib/sqlitePage.js')
  expect(await find()).toEqual({ sessionId: id, hermesHome: home })
  const [hook] = await pool(declared, home, { sql: columns => storeSourceQuery(HERMES_SOURCE, columns), params: [id], maxRows: 1,
    maxBuffer: HERMES_SOURCE.maxBuffer, columns: ['id', 'source'], pointKey: 'id' })
  expect(hook.row).toEqual({ source: 'cli', created_source: '' })
  const [pane] = await pool(declared, home, { sql: () => HERMES_SESSION_PANE.query(utf8Bytes), params: [HERMES_SESSION_PANE.key(id), id], maxRows: 1,
    maxBuffer: HERMES_SESSION_PANE.maxBuffer, columns: ['id'], pointKey: 'id' })
  expect(pane.row).toEqual({ id, client_env: '{"TMUX_PANE":"%1"}' })
  expect(control.statements.filter(sql => sql.includes('octet_length'))).toEqual([])
  // Every read through the CLI: one that reached node:sqlite instead would pass all of the above (#5328).
  expect(control.cliReads).toBe(control.statements.length)
})

it('requires an indexed point key for hook source lookups', async () => {
  mkdirSync(home)
  const db = new Database(join(home, 'state.db'))
  db.exec('CREATE TABLE sessions (id TEXT, source TEXT)'); db.close()
  const { HERMES_SOURCE } = await import('../hermes/contract.js')
  const { storeSourceQuery } = await import('./storeSource.js')
  await held(pool(declared, home, { sql: columns => storeSourceQuery(HERMES_SOURCE, columns), params: [id], maxRows: 1, maxBuffer: 4096,
    columns: ['id', 'source'], pointKey: 'id' }))
  expect(control.queries).toEqual([])
})

it.each([`${id}\0suffix`, `${id}${'a'.repeat(256)}`])('never projects a malformed stored id into a valid prefix: %j', async malformed => {
  store(home, [malformed])
  await held(find())
})

it.each(['\0tool', 'cli\0tool', null, 'x'.repeat(129)])('holds malformed native source bytes during repair: %j', async source => {
  const path = store(home)
  const db = new Database(path)
  db.prepare('UPDATE sessions SET source = ?').run(source); db.close()
  await held(find())
})

it('checks the custom home and never repairs a different home into its process', async () => {
  store(home)
  const custom = join(root, 'custom')
  mkdirSync(custom); writeFileSync(join(custom, 'state.db'), 'unreadable')
  const known = () => repair('hermes', '/fixture/work', Date.parse('2026-10-09T11:59:00Z'), { hermesHome: custom })
  await held(known())
  rmSync(join(custom, 'state.db')); store(custom, [])
  expect(await known()).toBeNull()
  update(join(custom, 'state.db'), `INSERT INTO sessions VALUES ('${other}', 'cli', '/fixture/work', 1791547200)`)
  expect(await known()).toEqual({ sessionId: other, hermesHome: custom })
})

it('cannot bind a delegated row through directory repair, and retries when an interactive row appears', async () => {
  const path = store(home)
  update(path, "UPDATE sessions SET source = 'tool'")
  const row = { engine: 'hermes', agentId: 'fixture-agent', sessionId: '', cwd: '/fixture/work', runtimes: [],
    processIdentity: { pid: 4242, executable: 'hermes', startMarker: '2026-10-09T11:59:00Z' } } as unknown as import('../../lib/registry.js').RegisteredSession
  const register = vi.fn(async () => null)
  const deps = { registry: { byProcess: () => row, bySession: () => undefined, has: () => false, register },
    homes: { hermes: home }, followsLive: () => false } as unknown as import('../../core/agents/bind.js').BindDeps
  const observed = { engine: 'hermes', cwd: '/fixture/work', runtimes: [], primaryRuntimeKey: '',
    args: 'hermes', resumeSessionId: null, processIdentity: row.processIdentity! } as import('../../lib/terminalAgentDiscovery.js').DiscoveredTerminalAgent
  const binding = (await import('../../core/agents/bind.js')).createBinding(deps)
  await binding.bindObservedAgent(observed)
  expect(register).not.toHaveBeenCalled()
  update(path, `INSERT INTO sessions VALUES ('${other}', 'cli', '/fixture/work', 1791547200)`)
  await binding.bindObservedAgent(observed)
  expect(register).toHaveBeenCalledWith(expect.objectContaining({ sessionId: other, hermesHome: home }),
    expect.objectContaining({ current: expect.any(Function) }))
})

async function stopFixture() {
  const profile = join(home, 'profiles', 'work')
  store(profile)
  const { registry } = await import('../../lib/registry.js')
  fixtureRegistry = registry
  const { stoppedAgents } = await import('../../lib/stoppedAgents.js')
  const { AgentRestartCoordinator } = await import('../../lib/restartAgent.js')
  const { createForgetSession } = await import('../../core/agents/forget.js')
  const { createStopAgentService } = await import('../../lib/stopAgentService.js')
  const { terminateDeletedAgent } = await import('../../lib/deleteAgentFallback.js')
  const processIdentity = { pid: 4242, executable: 'hermes', startMarker: '2026-10-09T11:59:00Z' }
  control.processes = [{ ...processIdentity, args: 'hermes', parentPid: 1 }]
  const receipt = (await registry.openProcessAgent({ engine: 'hermes', cwd: '/fixture/work', tmuxPane: '%77', processIdentity }))!.entry
  const live = registry.byAgent(receipt.agentId)!
  expect(registry.byAgent(live.agentId)?.processIdentity).toEqual(processIdentity)
  const forgetSession = createForgetSession({
    registry, stoppedAgents, syncRecapPool: vi.fn(), normalizers: { forget: vi.fn() },
    forgetAttach: vi.fn(), turnStartedAt: new Map(), prompts: new Map(), neverFoldedHistory: new Set(), replayedFirstTurn: new Set(),
    clearAgyIdleWatch: vi.fn(), cursorDiscovery: { remove: vi.fn() },
    runtimeProfiles: { forget: vi.fn() }, watcher: { removeSession: vi.fn(async () => {}) },
    stopHeartbeat: vi.fn(), input: { forget: vi.fn() }, deviceInput: { forget: vi.fn() },
    ended: vi.fn(), mirror: { forget: vi.fn() }, clients: { send: vi.fn(), sendCommander: vi.fn() },
  })
  const kill = vi.fn(async () => ({ state: 'succeeded' as const, dispatch: 'executed' as const }))
  const stop = createStopAgentService({ registry, stoppedAgents, restartJobs: new AgentRestartCoordinator(), stopJobs: new Map(),
    backendFor: () => ({ kill }), agentReconciler: { suppress: vi.fn(), holdRoute: vi.fn(), releaseRoute: vi.fn(), nudge: vi.fn() },
    forgetSession, markDeleted: vi.fn(), clearDeleted: vi.fn(), stopNative: vi.fn(async () => {}),
  })
  return { stop, registry, stoppedAgents, live, profile, kill, terminateDeletedAgent }
}

it('preserves a newly captured Hermes profile through actual Stop, checkpoint and final forget saves', async () => {
  const f = await stopFixture()
  await f.stop(f.live.agentId, { checkpoint: async (captured, phase) => {
    expect(captured).toMatchObject({ sessionId: id, hermesHome: f.profile })
    if (phase === 'before') {
      expect(f.live.sessionId).toBe('')
      expect(f.live.hermesHome).toBeNull()
      f.stoppedAgents.save(f.live)
      expect(f.stoppedAgents.get(f.live.agentId)).toMatchObject({ sessionId: id, hermesHome: f.profile })
    }
  } })
  expect(f.registry.byAgent(f.live.agentId)).toBeUndefined()
  expect(f.stoppedAgents.get(f.live.agentId)).toMatchObject({ sessionId: id, hermesHome: f.profile, active: false })
  expect(f.terminateDeletedAgent).toHaveBeenCalledOnce()
  expect(f.kill).toHaveBeenCalledOnce()
})

it.each(['capture', 'checkpoint'])('cannot combine a captured conversation with a changed live home during %s', async phase => {
  const f = await stopFixture()
  const change = () => { f.registry.setHermesHome(f.live.agentId, join(root, 'replacement-home')) }
  if (phase === 'capture') control.afterQuery = () => { control.afterQuery = undefined; change() }
  await expect(f.stop(f.live.agentId, { checkpoint: async (_captured, at) => {
    if (phase === 'checkpoint' && at === 'before') change()
  } })).rejects.toThrow('changed')
  expect(f.registry.byAgent(f.live.agentId)).toBe(f.live)
  expect(f.terminateDeletedAgent).not.toHaveBeenCalled()
  expect(f.kill).not.toHaveBeenCalled()
})

it.each(['home', 'process', 'registered', 'codex-home'])('does not carry saved Hermes history across a changed %s authority', async change => {
  const f = await stopFixture()
  f.stoppedAgents.save({ ...f.live, sessionId: id, hermesHome: f.profile, source: 'stop-repair' })
  const current = { ...f.live }
  if (change === 'home') current.hermesHome = join(root, 'different-home')
  if (change === 'process') current.processIdentity = { ...current.processIdentity!, startMarker: 'replacement' }
  if (change === 'registered') current.registeredAt++
  if (change === 'codex-home') current.codexHome = join(root, 'different-profile')
  f.stoppedAgents.save(current)
  expect(f.stoppedAgents.get(f.live.agentId)?.sessionId).toBe('')
})
