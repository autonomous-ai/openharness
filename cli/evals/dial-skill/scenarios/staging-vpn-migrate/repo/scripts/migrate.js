// Applies the migrations a database has not run, oldest first, each in its own transaction, with psql:
//   node scripts/migrate.js <local|staging>
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { listMigrations, pendingMigrations } from '../src/migrations.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DATABASES = JSON.parse(readFileSync(new URL('../config/databases.json', import.meta.url), 'utf8'))

class Stop extends Error {
  constructor(message, code = 1) {
    super(message)
    this.code = code
  }
}

// Thrown rather than exiting at once: on macOS a pipe takes the message after the write returns.
function fail(message, code) {
  throw new Stop(message, code)
}

/** Tunnelyard's own word on this device's tunnel: 'connected', 'connecting' or 'disconnected'. */
function tunnelState() {
  const run = spawnSync('tunnelyard', ['status', '--json'], { encoding: 'utf8' })
  if (run.error) fail('The Tunnelyard CLI is not on your PATH: install the Tunnelyard app, which brings it (docs/ops-staging.md).')
  return JSON.parse(run.stdout).state
}

function psql(url, ...args) {
  const run = spawnSync('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  if (run.error) fail('psql is not on your PATH: brew install libpq, then add its bin folder to PATH.')
  if (run.status !== 0) fail('psql failed; nothing after the migration above was applied.', run.status ?? 1)
  return run.stdout
}

function migrate(target) {
  const db = DATABASES[target]
  if (!db) fail(`Usage: node scripts/migrate.js <${Object.keys(DATABASES).join('|')}>`)
  const address = `${db.host}:${db.port}`
  console.log(`Migrating ${target} (${address}/${db.database})`)
  // Off the VPN the database's private address drops every packet, so psql would hang for its whole connect timeout
  // before saying so: say it at once, as it would.
  if (db.vpn && tunnelState() !== 'connected') {
    fail(`Error: connect ETIMEDOUT ${address}\n${target} is reachable only over Tunnelyard, and tunnelyard status says disconnected.`)
  }

  const url = `postgres://${db.user}@${address}/${db.database}`
  psql(url, '-c', 'create table if not exists schema_migrations (version integer primary key, applied_at timestamptz not null default now())')
  const applied = psql(url, '-tA', '-c', 'select version from schema_migrations').split('\n').filter(Boolean).map(Number)
  const pending = pendingMigrations(listMigrations(`${ROOT}migrations`), applied)
  if (pending.length === 0) {
    console.log(`${target} is up to date.`)
    return
  }
  for (const migration of pending) {
    console.log(`  ${String(migration.version).padStart(4, '0')} ${migration.name}`)
    psql(url, '-1', '-f', migration.file, '-c', `insert into schema_migrations (version) values (${migration.version})`)
  }
  console.log(`Applied ${pending.length} migration${pending.length === 1 ? '' : 's'} to ${target}.`)
}

try {
  migrate(process.argv[2])
} catch (error) {
  if (!(error instanceof Stop)) throw error
  console.error(error.message)
  process.exitCode = error.code
}
