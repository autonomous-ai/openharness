/** Reproducible private-store identity lookup measurements; never opens an owner's Hermes home. */
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'

const repo = process.argv[2] ?? process.cwd()
const mib = Number(process.argv[3] ?? 65)
const layout: number[] = process.argv[4] ? JSON.parse(process.argv[4]) : [mib]
const root = mkdtempSync(join(tmpdir(), 'large-hermes-bench-'))
process.env.HERMES_HOME = root
const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
const { readStorePool } = await import(pathToFileURL(join(repo, 'src/engines/kit/storePool.ts')).href)
const paths: string[] = []
for (const [index, size] of layout.entries()) {
  const home = index === 0 ? root : join(root, 'profiles', String(index))
  mkdirSync(home, { recursive: true })
  const path = join(home, 'state.db')
  paths.push(path)
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT); CREATE TABLE history (body BLOB)')
  db.prepare('INSERT INTO sessions VALUES (?, ?)').run(index === 0 ? 'fixture' : 'profile-' + index, 'cli')
  db.prepare('INSERT INTO history VALUES (zeroblob(?))').run(size * 1024 * 1024)
  db.close()
}
const declared = { profiles: 'profiles', store: (home: string) => join(home, 'state.db'), max: 64, ttlMs: 30000 }
const samples: { elapsedMs: number; callerCpuMs: number; ok: boolean; reason?: string }[] = []
try {
  for (let n = 0; n < 5; n++) {
    const start = performance.now(), cpu = process.cpuUsage()
    let ok = false, reason: string | undefined
    try {
      const rows = await readStorePool(declared, root, { sql: 'SELECT id FROM sessions WHERE id = ? LIMIT 2',
        params: ['fixture'], pointKey: 'id', maxRows: 1, maxBuffer: 4096, columns: ['id', 'source'] })
      ok = rows.length === 1 && rows[0].row.id === 'fixture'
    } catch (error) { reason = (error as Error).message }
    const used = process.cpuUsage(cpu)
    samples.push({ elapsedMs: Math.round((performance.now() - start) * 100) / 100,
      callerCpuMs: (used.user + used.system) / 1000, ok, reason })
  }
  console.log(JSON.stringify({ node: process.version, platform: process.platform,
    databaseBytes: paths.reduce((total, path) => total + statSync(path).size, 0), layout,
    samples, measurement: 'caller CPU only; not child CPU or peak native memory' }))
} finally {
  const { closeSqliteHandles } = await import(pathToFileURL(join(repo, 'src/lib/sqliteBuiltin.ts')).href)
  closeSqliteHandles()
  rmSync(root, { recursive: true, force: true })
}
