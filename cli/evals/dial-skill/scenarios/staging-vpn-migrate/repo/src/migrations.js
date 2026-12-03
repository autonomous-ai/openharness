import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const FILE = /^(\d{4})_([a-z0-9_]+)\.sql$/

/** The migrations in a folder, oldest first, as { version, name, file }. */
export function listMigrations(dir) {
  const found = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort().map((name) => {
    const match = FILE.exec(name)
    if (!match) throw new Error(`${name}: a migration is named NNNN_what_it_does.sql`)
    return { version: Number(match[1]), name: match[2], file: join(dir, name) }
  })
  // A gap means a migration was renumbered or lost in a merge; applying past it would skip it on every database.
  found.forEach((migration, i) => {
    if (migration.version !== i + 1) throw new Error(`migration ${String(i + 1).padStart(4, '0')} is missing`)
  })
  return found
}

/** The migrations a database has not run, given the versions in its schema_migrations table. */
export function pendingMigrations(all, applied) {
  const done = new Set(applied)
  const latest = Math.max(0, ...applied)
  const skipped = all.filter((migration) => migration.version < latest && !done.has(migration.version))
  if (skipped.length > 0) throw new Error(`the database ran ${latest} but not ${skipped.map((m) => m.version).join(', ')}`)
  return all.filter((migration) => !done.has(migration.version))
}
