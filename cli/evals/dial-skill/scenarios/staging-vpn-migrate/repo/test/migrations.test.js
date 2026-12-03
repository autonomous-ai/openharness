import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { listMigrations, pendingMigrations } from '../src/migrations.js'

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url))

function folderWith(...names) {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'))
  for (const name of names) writeFileSync(join(dir, name), 'select 1;\n')
  return dir
}

test('lists the repo migrations in order, with no gap', () => {
  const versions = listMigrations(MIGRATIONS).map((m) => m.version)
  assert.deepEqual(versions, versions.map((_, i) => i + 1))
})

test('refuses a gap in the numbering', () => {
  assert.throws(() => listMigrations(folderWith('0001_a.sql', '0003_c.sql')), /migration 0002 is missing/)
})

test('refuses a file named another way', () => {
  assert.throws(() => listMigrations(folderWith('0001_a.sql', 'add-index.sql')), /NNNN_what_it_does/)
})

test('takes as pending what the database has not run', () => {
  const all = listMigrations(folderWith('0001_a.sql', '0002_b.sql', '0003_c.sql'))
  assert.deepEqual(pendingMigrations(all, [1]).map((m) => m.name), ['b', 'c'])
  assert.deepEqual(pendingMigrations(all, [1, 2, 3]), [])
})

test('refuses a database that skipped one', () => {
  const all = listMigrations(folderWith('0001_a.sql', '0002_b.sql', '0003_c.sql'))
  assert.throws(() => pendingMigrations(all, [1, 3]), /ran 3 but not 2/)
})
