import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtinSqlite, closeSqliteHandles, overrideBuiltinSqlite, readBuiltin, type DatabaseConstructor, type DatabaseLike } from './sqliteBuiltin.js'
import { idleWalStore, inlineSqlParams, sqliteReadAll, sqliteValueLimit } from './sqliteRead.js'
import { enableOffThreadSqlite, resetOffThreadSqlite } from './sqliteThread.js'
import { LARGE_INO, NEAR_INO, withIno } from '../testing/largeFileId.js'

// Passed through, so a case can give one store another file id.
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, statSync: vi.fn(actual.statSync) }
})
const actual = await vi.importActual<typeof import('node:fs')>('node:fs')

const hasCli = (() => {
  try { execFileSync('sqlite3', ['-version'], { stdio: 'ignore' }); return true } catch { return false }
})()
const hasBuiltin = builtinSqlite() !== null
// Node 22's node:sqlite has no limits: a test of the value limit runs where one is enforced (#5328).
const valueLimit = sqliteValueLimit()
const NEEDS_VALUE_LIMIT = ' (needs node:sqlite limits, Node 24)'

function run(db: string, sql: string): void {
  execFileSync('sqlite3', [db, sql], { stdio: ['ignore', 'ignore', 'inherit'] })
}

/** [Database] as Node 22's `node:sqlite` is: a connection with no `limits`. */
function withoutLimits(Database: DatabaseConstructor): DatabaseConstructor {
  return class {
    private readonly db: DatabaseLike
    constructor(path: string | URL, options: { readOnly: boolean }) { this.db = new Database(path, options) }
    prepare(sql: string) { return this.db.prepare(sql) }
    exec(sql: string) { this.db.exec(sql) }
    close() { this.db.close() }
  }
}

describe('inlineSqlParams', () => {
  it('quotes strings, doubles embedded quotes, passes numbers and NULL through', () => {
    expect(inlineSqlParams('SELECT ? , ?, ?, ?', ["it's", 42, 1.5, null]))
      .toBe("SELECT 'it''s' , 42, 1.5, NULL")
  })

  it('refuses a mismatch between placeholders and parameters either way', () => {
    expect(() => inlineSqlParams('SELECT ?, ?', ['a'])).toThrow(/more placeholders/)
    expect(() => inlineSqlParams('SELECT ?', ['a', 'b'])).toThrow(/more parameters/)
  })

  it("leaves a ? inside the SQL's own string literals alone", () => {
    expect(inlineSqlParams("SELECT json_extract(d, '$.why?') FROM t WHERE id = ? AND note = 'it''s ?'", [7]))
      .toBe("SELECT json_extract(d, '$.why?') FROM t WHERE id = 7 AND note = 'it''s ?'")
  })

  it('refuses what a literal cannot carry', () => {
    expect(() => inlineSqlParams('SELECT ?', ['a\0b'])).toThrow(/NUL/)
    expect(() => inlineSqlParams('SELECT ?', [Number.NaN])).toThrow(/non-finite/)
  })
})

describe('builtinSqlite', () => {
  // A Node that still announces the binding must not put that line in harness.log. Node 24.22.2 no longer announces
  // it, which left the filter unrun in the core gate (#4982), so the warnings are emitted here.
  it('drops only the SQLite ExperimentalWarning and hands every other warning on', async () => {
    const original = process.listeners('warning')
    const seen: string[] = []
    process.removeAllListeners('warning')
    process.on('warning', (warning) => seen.push(warning.message))
    try {
      overrideBuiltinSqlite(undefined)
      builtinSqlite()
      process.emitWarning('SQLite is an experimental feature and might change at any time', 'ExperimentalWarning')
      // Of the same kind, so a filter that dropped every ExperimentalWarning would fail here.
      process.emitWarning('Some other feature is experimental', 'ExperimentalWarning')
      // emitWarning emits on the next tick.
      await new Promise((resolve) => setImmediate(resolve))
      expect(seen).toEqual(['Some other feature is experimental'])
    } finally {
      process.removeAllListeners('warning')
      for (const listener of original) process.on('warning', listener)
      overrideBuiltinSqlite(undefined)
    }
  })
})

// Node 22's node:sqlite has no limits (`engines` allows 22.15), and the sqlite3 CLI takes none: there the native store
// pool keeps its 64 MiB ceiling (#5328). Each lookup asks, on the hook path: the binding is probed once a process, and
// a no said once, by name, with no path.
describe('sqliteValueLimit', () => {
  const cases: Array<[string, RegExp, (Database: DatabaseConstructor) => DatabaseConstructor | null]> = [
    ['the sqlite3 CLI', /^\[sqlite\] the sqlite3 CLI has no value limit: native store pools keep the 64 MiB ceiling$/, () => null],
    ...(hasBuiltin ? [['node:sqlite without limits',
      /^\[sqlite\] node:sqlite on Node v[\d.]+ has no value limit: native store pools keep the 64 MiB ceiling$/, withoutLimits]] as typeof cases : []),
  ]
  it.each(cases)('says once that %s has no value limit, over two lookups and at most one probe', async (_via, said, binding) => {
    // A fresh module, so this process has probed nothing and said nothing yet.
    vi.resetModules()
    const fresh = await import('./sqliteBuiltin.js')
    const { sqliteValueLimit } = await import('./sqliteRead.js')
    const Database = binding(fresh.builtinSqlite()!)
    let opened = 0
    fresh.overrideBuiltinSqlite(Database && class extends Database {
      constructor(...args: ConstructorParameters<DatabaseConstructor>) { super(...args); opened++ }
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect([sqliteValueLimit(), sqliteValueLimit()]).toEqual([false, false])
      expect(warn.mock.calls).toEqual([[expect.stringMatching(said)]])
      expect(String(warn.mock.calls[0][0])).not.toMatch(/[\\/]/)
      expect(opened).toBe(Database ? 1 : 0)
    } finally {
      warn.mockRestore()
      fresh.overrideBuiltinSqlite(undefined)
    }
  })
})

// The CLI seeds the fixture store, so both paths need it; the built-in path additionally needs this
// Node to carry node:sqlite (the installers' Node does; CI's may not).
const withCli = hasCli ? describe : describe.skip

withCli('sqliteReadAll', () => {
  let dir = ''
  let db = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sqlite-read-'))
    db = join(dir, 'store.db')
    run(db, 'CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);'
      + "INSERT INTO message VALUES ('m1','ses_a',1,'{\"role\":\"user\"}');"
      + "INSERT INTO message VALUES ('m2','ses_a',2,'{\"role\":\"assistant\"}');"
      + "INSERT INTO message VALUES ('m3','ses_b',3,'{\"role\":\"user\"}');")
  })
  afterEach(() => {
    closeSqliteHandles()
    overrideBuiltinSqlite(undefined)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  // The core reads on its read threads (sqliteThread.ts): the same answers, from the same reader source.
  const paths: Array<['builtin' | 'cli', string, () => void]> = [
    ['cli', 'the CLI', () => overrideBuiltinSqlite(null)],
    ...(hasBuiltin ? [
      ['builtin', 'the binding', () => overrideBuiltinSqlite(undefined)],
      ['builtin', 'the core\'s read threads', () => { overrideBuiltinSqlite(undefined); enableOffThreadSqlite() }],
    ] as Array<['builtin', string, () => void]> : []),
  ]
  const withBuiltin = hasBuiltin ? it : it.skip

  withBuiltin('applies each caller deadline to a cached native handle', async () => {
    overrideBuiltinSqlite(undefined)
    for (const busyTimeoutMs of [250, 7, 250]) {
      expect(await sqliteReadAll(db, 'PRAGMA busy_timeout;', [], { busyTimeoutMs })).toEqual({
        ok: true, via: 'builtin', rows: [{ timeout: busyTimeoutMs }],
      })
    }
  })

  for (const [via, name, select] of paths) {
    describe(`via ${name}`, () => {
      beforeEach(select)
      afterEach(() => resetOffThreadSqlite())

      it('binds parameters in order and returns rows as plain objects', async () => {
        const result = await sqliteReadAll(db,
          'SELECT id, time_created AS tc, data FROM message WHERE session_id = ? AND time_created > ? ORDER BY id;',
          ['ses_a', 1])
        expect(result).toEqual({ ok: true, via, rows: [{ id: 'm2', tc: 2, data: '{"role":"assistant"}' }] })
      })

      it('returns no rows, not an error, for an unknown session', async () => {
        const result = await sqliteReadAll(db, 'SELECT id FROM message WHERE session_id = ?;', ['nope'])
        expect(result).toEqual({ ok: true, via, rows: [] })
      })

      // A value with a quote in it must reach SQLite as data. The readers validate ids with a regex
      // before this, but the repair path passes directory names straight through.
      it('carries a quote inside a parameter as data', async () => {
        run(db, "INSERT INTO message VALUES ('m4','it''s',4,'{}');")
        const result = await sqliteReadAll(db, 'SELECT id FROM message WHERE session_id = ?;', ["it's"])
        expect(result).toEqual({ ok: true, via, rows: [{ id: 'm4' }] })
      })

      // The row that hung the sqlite3 CLI for good on one machine was ~7.5 MB. Whatever path is in use,
      // a row that size must come back whole, and quickly — this is the regression that blocked the app.
      it('reads a multi-megabyte row whole', async () => {
        const big = 'x'.repeat(8 * 1024 * 1024)
        writeFileSync(join(dir, 'big.sql'), `INSERT INTO message VALUES ('m5','ses_big',5,'${big}');`)
        execFileSync('sh', ['-c', `sqlite3 "${db}" < "${join(dir, 'big.sql')}"`])
        const started = Date.now()
        const result = await sqliteReadAll(db, 'SELECT data FROM message WHERE session_id = ?;', ['ses_big'])
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect((result.rows[0].data as string).length).toBe(big.length)
        expect(Date.now() - started).toBeLessThan(5_000)
      })

      // The native store pool asks each read for a value limit (#5291); its handle is cached and shared with every other
      // read of the store, which asks none and must read at SQLite's default.
      it.skipIf(via === 'builtin' && !valueLimit)(`refuses a value past the read's value limit, and the next read that asks none reads it whole${
        via === 'builtin' ? NEEDS_VALUE_LIMIT : ''}`, async () => {
        run(db, "INSERT INTO message VALUES ('m6','ses_big',6,printf('%.*c',16384,'x'));")
        const query = 'SELECT data FROM message WHERE id = ?;'
        // A limited read that succeeds leaves its cached handle at the lowered limit.
        expect(await sqliteReadAll(db, 'SELECT id FROM message WHERE id = ?;', ['m1'], { maxValueBytes: 8192 }))
          .toEqual({ ok: true, via, rows: [{ id: 'm1' }] })
        const whole = await sqliteReadAll(db, query, ['m6'])
        expect(whole.ok && (whole.rows[0].data as string).length).toBe(16384)
        const limited = await sqliteReadAll(db, query, ['m6'], { maxValueBytes: 8192 })
        // The CLI takes no value limit: the guards alone bound what it loads (#5291).
        if (via === 'cli') { expect(limited.ok).toBe(true); return }
        expect(limited).toMatchObject({ ok: false, reason: 'transient' })
        expect((limited as { error: Error }).error.message).toMatch(/string or blob too big/)
      })

      // The pool takes its ceiling from sqliteValueLimit, and the value-limit specs run on its answer (#5328): a no
      // where reads refuse would keep the shipped Node's pools at 64 MiB and skip those specs, unseen.
      it('refuses a value past the read\'s value limit exactly where sqliteValueLimit says one is enforced', async () => {
        run(db, "INSERT INTO message VALUES ('m6','ses_big',6,printf('%.*c',16384,'x'));")
        const limited = await sqliteReadAll(db, 'SELECT data FROM message WHERE id = ?;', ['m6'], { maxValueBytes: 8192 })
        expect(limited.ok).toBe(!sqliteValueLimit())
      })

      // A fresh handle parses the store's schema as it prepares its first statement: a CREATE longer than the read's
      // value limit (an FTS table, a long trigger) must not fail that parse (#5291).
      it('reads a store whose schema is longer than the value limit, on a handle it opens', async () => {
        const wide = join(dir, 'wide.db') // never opened: a fresh handle on every path
        run(wide, `CREATE TABLE wide (${Array.from({ length: 1000 }, (_, i) => `column_with_a_long_name_${i} TEXT`).join(', ')});`
          + "CREATE TABLE message (id TEXT PRIMARY KEY); INSERT INTO message VALUES ('m1');")
        expect(await sqliteReadAll(wide, 'SELECT id FROM message;', [], { maxValueBytes: 8192 })).toEqual({ ok: true, via, rows: [{ id: 'm1' }] })
      })

      // An engine's idle store must come back exactly as it was: no -wal or -shm made beside it (they
      // would be the daemon's, in the engine's folder, and a held handle keeps the engine from tidying).
      it('reads an idle WAL store without creating anything beside it, and a live one live', async () => {
        run(db, 'PRAGMA journal_mode=WAL;')
        expect(existsSync(`${db}-wal`)).toBe(false)
        expect(idleWalStore(db)).toBe(true)
        const idle = await sqliteReadAll(db, 'SELECT count(*) AS n FROM message;', [])
        expect(idle).toEqual({ ok: true, via, rows: [{ n: 3 }] })
        expect(existsSync(`${db}-wal`)).toBe(false)
        expect(existsSync(`${db}-shm`)).toBe(false)
        if (!hasBuiltin) return
        // Its engine opens it and writes: the next read is live, and sees the new row.
        // The engine's own connection, whichever way this test reads.
        type Writer = { exec(sql: string): void; close(): void }
        const sqlite = (process as unknown as { getBuiltinModule(id: string): { DatabaseSync: new (path: string) => Writer } })
          .getBuiltinModule('node:sqlite')
        const writer = new sqlite.DatabaseSync(db)
        try {
          writer.exec("INSERT INTO message VALUES ('m9','ses_c',9,'{}')")
          expect(existsSync(`${db}-wal`)).toBe(true)
          expect(idleWalStore(db)).toBe(false)
          expect(await sqliteReadAll(db, 'SELECT count(*) AS n FROM message;', [])).toEqual({ ok: true, via, rows: [{ n: 4 }] })
        } finally {
          writer.close()
        }
      })

      withBuiltin('sees a WAL write that finishes between reads, without leaving sidecars', async () => {
        run(db, 'PRAGMA journal_mode=WAL;')
        const query = "SELECT time_created AS time FROM message WHERE id = 'm1';"
        expect(await sqliteReadAll(db, query)).toEqual({ ok: true, via, rows: [{ time: 1 }] })
        expect(await sqliteReadAll(db, query)).toEqual({ ok: true, via, rows: [{ time: 1 }] })
        // The engine starts, updates an existing row, checkpoints, and closes before the next poll.
        // There is no WAL left to tell a cached immutable reader that its snapshot is stale.
        type Writer = { exec(sql: string): void; close(): void }
        const sqlite = (process as unknown as { getBuiltinModule(id: string): { DatabaseSync: new (path: string) => Writer } })
          .getBuiltinModule('node:sqlite')
        const writer = new sqlite.DatabaseSync(db)
        try {
          writer.exec("UPDATE message SET time_created = 9 WHERE id = 'm1'")
        } finally {
          writer.close()
        }
        expect(existsSync(`${db}-wal`)).toBe(false)
        expect(existsSync(`${db}-shm`)).toBe(false)
        expect(await sqliteReadAll(db, query)).toEqual({ ok: true, via, rows: [{ time: 9 }] })
        expect(existsSync(`${db}-wal`)).toBe(false)
        expect(existsSync(`${db}-shm`)).toBe(false)
      })

      it('reports a missing store as transient, and creates nothing', async () => {
        const result = await sqliteReadAll(join(dir, 'absent.db'), 'SELECT 1;', [])
        expect(result.ok).toBe(false)
        if (result.ok) return
        expect(result.reason).toBe('transient')
        expect(() => execFileSync('ls', [join(dir, 'absent.db')], { stdio: 'ignore' })).toThrow()
      })
    })
  }

  // The handle is cached per path for the pollers' sake; a store rebuilt under the same name must
  // not keep answering from the file that was there before.
  withBuiltin('follows a store replaced on disk', async () => {
    overrideBuiltinSqlite(undefined)
    const first = await sqliteReadAll(db, 'SELECT count(*) AS n FROM message;', [])
    expect(first).toEqual({ ok: true, via: 'builtin', rows: [{ n: 3 }] })
    const fresh = join(dir, 'fresh.db')
    run(fresh, "CREATE TABLE message (id TEXT PRIMARY KEY); INSERT INTO message VALUES ('only');")
    renameSync(fresh, db)
    const second = await sqliteReadAll(db, 'SELECT count(*) AS n FROM message;', [])
    expect(second).toEqual({ ok: true, via: 'builtin', rows: [{ n: 1 }] })
  })

  // A Node whose `node:sqlite` has no `limits` (`engines` allows 22.15): a pool read works as before (#5291).
  withBuiltin('reads under a value limit on a binding without limits, as the guards alone bound it', async () => {
    run(db, "INSERT INTO message VALUES ('m6','ses_big',6,printf('%.*c',16384,'x'));")
    overrideBuiltinSqlite(withoutLimits(builtinSqlite()!))
    const read = await sqliteReadAll(db, 'SELECT data FROM message WHERE id = ?;', ['m6'], { maxValueBytes: 8192 })
    expect(read.ok && (read.rows[0].data as string).length).toBe(16384)
  })

  it('never reads a store in the older journal mode, or no store, as idle', () => {
    expect(idleWalStore(db)).toBe(false)
    expect(idleWalStore(join(dir, 'absent.db'))).toBe(false)
    writeFileSync(join(dir, 'short.db'), 'tiny')
    expect(idleWalStore(join(dir, 'short.db'))).toBe(false)
  })

  // A store in a folder a sandboxed agent controls may be anything: a FIFO's open waits for a writer, on the core's
  // read thread or its own, for good. What is not a regular file is never opened as a store.
  it('never opens a store that is not a regular file', () => {
    const opened: string[] = []
    const Recording = class { constructor(path: string | URL) { opened.push(String(path)) } } as unknown as DatabaseConstructor
    mkdirSync(join(dir, 'folder.db'))
    expect(readBuiltin(Recording, join(dir, 'folder.db'), 'SELECT 1;', [], 0)).toMatchObject({ ok: false, reason: 'transient' })
    expect(opened).toEqual([])
  })

  it.runIf(process.platform !== 'win32')('tells a FIFO is no idle store without waiting for a writer', async () => {
    const fifo = join(dir, 'fifo.db')
    execFileSync('mkfifo', [fifo])
    // In a process of its own: a read that waits would hold this one for good.
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
      `const { idleWalStore } = await import(${JSON.stringify(new URL('./sqliteRead.ts', import.meta.url).href)}); console.log(idleWalStore(process.argv[1]))`, fifo],
    { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString() })
    const answered = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(false) }, 10_000)
      child.on('exit', () => { clearTimeout(timer); resolve(true) })
    })
    expect(answered).toBe(true)
    expect(out.trim()).toBe('false')
  }, 15_000)

  it('reports missing when neither reader exists', async () => {
    overrideBuiltinSqlite(null)
    const realPath = process.env.PATH
    const empty = mkdtempSync(join(tmpdir(), 'no-sqlite-'))
    process.env.PATH = empty
    try {
      const result = await sqliteReadAll(db, 'SELECT 1;', [])
      expect(result).toMatchObject({ ok: false, reason: 'missing' })
    } finally {
      process.env.PATH = realPath
      rmSync(empty, { recursive: true, force: true })
    }
  })

  // The bound that was missing: a CLI that never answers used to hold its caller forever.
  it('gives up on a CLI that hangs', async () => {
    overrideBuiltinSqlite(null)
    const realPath = process.env.PATH
    const shim = mkdtempSync(join(tmpdir(), 'slow-sqlite-'))
    // `exec`, so the SIGKILL lands on the sleep itself rather than orphaning it under a dead shell.
    writeFileSync(join(shim, 'sqlite3'), '#!/bin/sh\nexec sleep 30\n')
    chmodSync(join(shim, 'sqlite3'), 0o755)
    process.env.PATH = shim
    try {
      const started = Date.now()
      const result = await sqliteReadAll(db, 'SELECT 1;', [], { timeoutMs: 300 })
      expect(result).toMatchObject({ ok: false, reason: 'transient' })
      expect(Date.now() - started).toBeLessThan(5_000)
    } finally {
      process.env.PATH = realPath
      rmSync(shim, { recursive: true, force: true })
    }
  })
})

// NTFS gives file ids above 2^53, which a Number stat rounds: a store rebuilt with a near id read as the old file, and its
// cached handle kept answering from a database nobody writes to. Needs no CLI, so it runs on Windows, where it matters.
;(hasBuiltin ? describe : describe.skip)('the native handle cache', () => {
  let dir = ''
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sqlite-ids-')) })
  afterEach(() => {
    vi.mocked(statSync).mockImplementation(actual.statSync)
    closeSqliteHandles()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  // In the older journal mode, never opened immutable, so the cache is decided by the file id alone.
  function journalStore(folder: string): string {
    const path = join(folder, 'store.db')
    const store = new (builtinSqlite()!)(path, { readOnly: false })
    store.exec('CREATE TABLE message (id TEXT PRIMARY KEY);')
    store.close()
    return path
  }

  it('opens a store again when its id changed, though both ids round to one Number (#5007)', () => {
    const db = journalStore(dir)
    const opened: string[] = []
    const Recording = class extends builtinSqlite()! {
      constructor(...args: ConstructorParameters<DatabaseConstructor>) { super(...args); opened.push(String(args[0])) }
    } as DatabaseConstructor
    const ids = [LARGE_INO, NEAR_INO]
    vi.mocked(statSync).mockImplementation(((path, options) => String(path) === db
      ? withIno(actual.statSync(path, options)!, ids.shift() ?? NEAR_INO) : actual.statSync(path, options)) as typeof statSync)
    expect(readBuiltin(Recording, db, 'SELECT 1;', [], 0)).toMatchObject({ ok: true })
    expect(readBuiltin(Recording, db, 'SELECT 1;', [], 0)).toMatchObject({ ok: true })
    expect(opened).toHaveLength(2)
  })
})
