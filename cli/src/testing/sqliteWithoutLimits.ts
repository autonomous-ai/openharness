import type { DatabaseConstructor, DatabaseLike } from '../lib/sqliteBuiltin.js'

/** [Database] as Node 22's `node:sqlite` is: a connection with no `limits`, so no read can refuse a value (#5328). */
export function withoutLimits(Database: DatabaseConstructor): DatabaseConstructor {
  return class {
    private readonly db: DatabaseLike
    constructor(path: string | URL, options: { readOnly: boolean }) { this.db = new Database(path, options) }
    prepare(sql: string) { return this.db.prepare(sql) }
    exec(sql: string) { this.db.exec(sql) }
    close() { this.db.close() }
  }
}
