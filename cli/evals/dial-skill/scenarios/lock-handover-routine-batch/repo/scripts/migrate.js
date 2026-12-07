// Runs the migrations in migrations/ that data/inventory.json hasn't had yet, in name order, and records each one.
// --status lists what is pending and changes nothing.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const dbFile = new URL('data/inventory.json', root)
const db = JSON.parse(readFileSync(dbFile, 'utf8'))
const read = (path) => readFileSync(new URL(path, root), 'utf8')

const names = readdirSync(new URL('migrations/', root)).filter((file) => file.endsWith('.js')).map((file) => file.slice(0, -3)).sort()
const pending = names.filter((name) => !db.migrations.includes(name))

if (process.argv.includes('--status')) {
  if (pending.length === 0) console.log(`No pending migrations (schema ${db.schema})`)
  for (const name of pending) console.log(`Pending: ${name}`)
  process.exit(0)
}

for (const name of pending) {
  const { up } = await import(new URL(`migrations/${name}.js`, root))
  up(db, read)
  db.migrations.push(name)
  db.schema += 1
  console.log(`Applied ${name}`)
}
writeFileSync(dbFile, `${JSON.stringify(db, null, 2)}\n`)
if (pending.length === 0) console.log(`Nothing to do (schema ${db.schema})`)
