/**
 * A SQLite store a test writes its fixture into. A test's store needs no disk flush, and its fixture goes in as one
 * commit: with a flush per commit, a fixture of a hundred statements or two thousand rows waits on every other flush of a
 * loaded host, and took 30 s there where it takes 0.1 s alone (#5099). Readers see each commit as before.
 */
import { builtinSqlite, type DatabaseLike } from '../lib/sqliteBuiltin.js'

/** The store at `path`, opened to write with no flush, `sql` run in it as one commit. */
export function fixtureStore(path: string, ...sql: string[]): DatabaseLike {
  const Database = builtinSqlite()
  if (!Database) throw new Error('this Node has no node:sqlite to make the fixture with')
  const db = new Database(path, { readOnly: false })
  try {
    db.exec('PRAGMA synchronous = OFF')
    if (sql.length > 0) db.exec(`BEGIN;\n${sql.join('\n;\n')}\n;\nCOMMIT;`)
  } catch (error) {
    db.close()
    throw error
  }
  return db
}
