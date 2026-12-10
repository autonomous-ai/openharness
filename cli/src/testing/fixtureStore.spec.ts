import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { builtinSqlite, type DatabaseLike } from '../lib/sqliteBuiltin.js'
import { fixtureStore } from './fixtureStore.js'

const SCHEMA = `CREATE TABLE a (n INTEGER);
CREATE TABLE b (n INTEGER);
-- a fixture's file can end on a comment`

describe.skipIf(!builtinSqlite())('fixtureStore', () => {
  let dir = ''
  const open: DatabaseLike[] = []
  afterEach(() => {
    for (const db of open.splice(0)) db.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })
  const path = (): string => join(dir = mkdtempSync(join(tmpdir(), 'fixture-store-')), 'store.sqlite')
  const kept = (db: DatabaseLike): DatabaseLike => (open.push(db), db)

  it('runs its fixtures in order, and hands back a writer that flushes nothing', () => {
    const db = kept(fixtureStore(path(), SCHEMA, 'INSERT INTO a VALUES (1); INSERT INTO b SELECT n + 1 FROM a'))
    expect(db.prepare('SELECT n FROM b').all()).toEqual([{ n: 2 }])
    expect(db.prepare('PRAGMA synchronous').all()).toEqual([{ synchronous: 0 }])
  })

  // One commit, so one flush at most, however many statements: a fixture that fails partway leaves nothing behind.
  it('runs its fixtures as one commit', () => {
    const at = path()
    expect(() => fixtureStore(at, SCHEMA, 'INSERT INTO a VALUES (1); INSERT INTO missing VALUES (1)')).toThrow(/no such table: missing/)
    const db = kept(new (builtinSqlite()!)(at, { readOnly: true }))
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([])
  })
})
