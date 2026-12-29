import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { closeSqliteHandles, overrideBuiltinSqlite } from '../../lib/sqliteBuiltin.js'
import { utf8Bytes } from '../../lib/sqlitePage.js'
import { sqliteReadAll, sqliteValueLimit } from '../../lib/sqliteRead.js'
import {
  HERMES_INTERFACE, HERMES_RECORD_SINCE, HERMES_SANDBOX_HOLD, HERMES_TERMINAL_RECORD, HERMES_TERMINAL_SAID, HERMES_VERSION,
  hermesCreatedSourceSql, hermesIdSql, hermesSourceSql, hermesTextSql,
} from './contract.js'

const hasSqlite3 = (() => { try { execFileSync('sqlite3', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()
const READERS = hasSqlite3 ? ['builtin', 'cli'] as const : ['builtin'] as const
// Node 22's node:sqlite has no limits: the binding's case tests a value limit only a binding with limits enforces (#5328).
const valueLimit = sqliteValueLimit()

describe('Hermes contract', () => {
  it('reads the three numbers of a Hermes version, and none of an unknown one', () => {
    expect(HERMES_VERSION.output.exec('Hermes Agent v0.23.1 (2026.11.11)')?.slice(1, 4)).toEqual(['0', '23', '1'])
    expect(HERMES_VERSION.output.exec('Hermes Agent v0.21.6 (2026.9.24) · upstream 1a2b3c4')?.slice(1, 4)).toEqual(['0', '21', '6'])
    expect(HERMES_VERSION.output.exec('Hermes Agent vunknown (2026.9.24)')).toBeNull()
    expect(HERMES_VERSION.output.exec('1.0.0')).toBeNull()
    expect(HERMES_RECORD_SINCE).toEqual([0, 21, 6])
  })

  it('declares the record Hermes keeps per terminal', () => {
    expect(HERMES_TERMINAL_RECORD).toMatchObject({ directory: 'terminal-sessions', maxBytes: 4096, keep: 120, session: 'session_id', time: 'ts' })
    expect(HERMES_TERMINAL_RECORD.names).toEqual([{ of: 'tty', prefix: 'tty-' }, { of: 'tmuxPane', prefix: 'tmux_pane-' }])
    expect('dev/pts/3'.replace(HERMES_TERMINAL_RECORD.unsafe, '-')).toBe('dev-pts-3')
    expect(HERMES_TERMINAL_RECORD.id.test('local-' + 'a'.repeat(64))).toBe(true)
  })

  it('declares where a home says which interface it starts', () => {
    expect(HERMES_INTERFACE).toEqual({ file: 'config.yaml', section: 'display', key: 'interface', tui: 'tui', maxBytes: 1 << 20 })
  })

  it('says what the spec says', () => {
    expect(HERMES_SANDBOX_HOLD).toBe('Hermes runs in a sandbox whose folder Harness cannot see')
    expect(HERMES_TERMINAL_SAID.sandbox).toBe('hermes runs in a sandbox · followed from its terminal record')
    expect(HERMES_TERMINAL_SAID.fallback).toBe('hermes keeps no terminal record · its session switches are not followed')
    expect(HERMES_TERMINAL_SAID.ignored('malformed')).toBe('hermes terminal record ignored · malformed')
  })

  // The pool reads under a value limit (#5291): through the binding, a guard that loaded the value to measure it would
  // fail the read. The sqlite3 CLI takes no value limit and may be older than octet_length (3.43): there each guard
  // sizes a value by loading it, as before #5291. Skipped where there is no sqlite3 CLI (Windows), as sqlitePage's CLI
  // case is.
  it.for(READERS.map(via => [via, via === 'builtin' ? ' (needs node:sqlite limits, Node 24)' : ''] as const))(
    'reads a value past its guard as NULL through %s%s', async ([via], { skip }) => {
    if (via === 'builtin' && !valueLimit) skip()
    const dir = mkdtempSync(join(tmpdir(), 'hermes-guards-'))
    onTestFinished(() => { overrideBuiltinSqlite(undefined); closeSqliteHandles(); rmSync(dir, { recursive: true, force: true }) })
    const path = join(dir, 'state.db')
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; prepare(sql: string): { run(...args: unknown[]): void }; close(): void }
    }
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE t (id TEXT, source TEXT, created_source TEXT, cwd TEXT)')
    const insert = db.prepare('INSERT INTO t VALUES (?, ?, ?, ?)')
    insert.run('a'.repeat(128), 'cli', null, 'c'.repeat(4096))
    insert.run('b'.repeat(129), 's'.repeat(129), 'd'.repeat(129), 'c'.repeat(4097))
    // Past one 4 KiB page and the limit, so SQLite keeps it off the row's page and a guard can skip it.
    const large = 'x'.repeat(16_384)
    insert.run(large, large, large, large)
    insert.run('e\0f', 'cli\0tool', 'tui\0x', '/w\0x')
    db.close()
    if (via === 'cli') overrideBuiltinSqlite(null)
    const sql = `SELECT ${hermesIdSql(utf8Bytes)} AS id, ${hermesSourceSql(utf8Bytes)} AS source,`
      + ` ${hermesCreatedSourceSql(utf8Bytes)} AS created_source, ${hermesTextSql('cwd', 4096, utf8Bytes)} AS cwd FROM t ORDER BY rowid`
    expect(sql.includes('octet_length')).toBe(via === 'builtin')
    const read = await sqliteReadAll(path, sql, [], { maxValueBytes: 8192 })
    const none = { id: null, source: null, created_source: null, cwd: null }
    expect(read).toEqual({ ok: true, via, rows: [
      { id: 'a'.repeat(128), source: 'cli', created_source: '', cwd: 'c'.repeat(4096) }, none, none, none,
    ] })
  })
})
