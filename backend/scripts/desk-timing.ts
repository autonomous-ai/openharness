/**
 * What a full desk costs (#5612): 24 tabs of N panes, as apps make them and with the longest ids the schema takes, against a
 * throwaway local replica set and the real routes (routes/desk.ts). For each: the seed's time and body, the median and p95
 * of GET /api/desk and of a POST /api/desk/ops that changes the desk (a rename, so every write reads, applies and writes
 * the whole row), the answer's bytes and the stored row's BSON bytes.
 *
 *   npx tsx scripts/desk-timing.ts [panes…]       (default 20 64 128)
 *
 * Presets are written for every count 2..N (List), arrangements are 16 of min(N, 20) tiles, so a desk of the same N is
 * the same shape on any backend this runs against.
 */
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MongoMemoryReplSet } from 'mongodb-memory-server-core'

const SAMPLES = 200
const TABS = 24
const counts = process.argv.slice(2).map(Number).filter(n => n > 0)
const paneCounts = counts.length ? counts : [20, 64, 128]

const replica = await MongoMemoryReplSet.create({ binary: { version: '7.0.24', downloadDir: join(tmpdir(), 'harness-super-tab-mongodb-binaries') },
  replSet: { count: 1, ip: '127.0.0.1', storageEngine: 'wiredTiger' } })
const uri = replica.getUri(`desk_timing_${randomUUID().replaceAll('-', '_')}`)
// Set before the routes load: lib/prisma.ts reads it once. Redis points nowhere, so the change notice is dropped, unawaited.
process.env.DATABASE_URL = uri
process.env.REDIS_URL = 'redis://127.0.0.1:1'
process.env.HARNESS_BILLING_ENABLED = 'false'
await promisify(execFile)(join(process.cwd(), 'node_modules/.bin/prisma'), ['db', 'push', '--skip-generate'], { env: { ...process.env, DATABASE_URL: uri }, timeout: 60000 })
const { default: Fastify } = await import('fastify')
const { deskRoutes } = await import('../src/routes/desk.js')
const { prisma } = await import('../src/lib/prisma.js')

type Shape = 'realistic' | 'longest'
type Tile = [number, number, number, number]
const third = 1 / 3
const fraction = 0.0000012345678901234567

function desk(shape: Shape, panes: number) {
  const longest = shape === 'longest'
  return Array.from({ length: TABS }, (_, t) => ({
    id: longest ? `t${t}`.padEnd(64, 'x') : `t${String(t).padStart(31, '0')}`,
    name: `Tab ${t}`.padEnd(80, 'x'),
    nameIsCustom: true,
    panes: Array.from({ length: panes }, (_, p) => longest
      ? { machineId: `m${p}`.padEnd(128, 'x'), agentId: `a${p}`.padEnd(160, 'x') }
      : { machineId: `m${p % 4}`.padEnd(32, 'f'), agentId: `${String(p).padStart(8, '0')}-0000-4000-8000-${String(t).padStart(12, '0')}` }),
    layout: {
      presets: Object.fromEntries(Array.from({ length: panes - 1 }, (_, i) => [String(i + 2), longest ? 'p'.repeat(32) : 'list'])),
      sizes: Object.fromEntries(Array.from({ length: 16 }, (_, s) => [longest ? `${s}:`.padEnd(80, 'x') : `${s + 5}:mainAndGrid`,
        Array.from({ length: Math.min(panes, 20) }, (): Tile => longest ? [fraction, fraction, fraction, fraction] : [third, third, third, third])])),
      ...(longest ? { tmux: 'x'.repeat(4096) } : {}),
    },
  }))
}

const pct = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!
const ms = (n: number) => n.toFixed(2)

const app = Fastify({ bodyLimit: 1024 * 1024 })
let userId = ''
app.decorateRequest('user', null)
app.addHook('onRequest', async (req) => { (req as unknown as { user: { sub: string } }).user = { sub: userId } })
await app.register(deskRoutes)
await app.ready()

const rows: string[] = []
try {
  for (const panes of paneCounts) {
    for (const shape of ['realistic', 'longest'] as Shape[]) {
      userId = randomUUID().replaceAll('-', '').slice(0, 24)
      const seed = desk(shape, panes)
      const body = JSON.stringify({ ops: [{ op: 'seed', tabs: seed }] })
      const post = (payload: string) => app.inject({ method: 'POST', url: '/api/desk/ops', headers: { 'content-type': 'application/json' }, payload })
      const seedStarted = performance.now()
      const seeded = await post(body)
      const seedMs = performance.now() - seedStarted
      const got = await app.inject({ method: 'GET', url: '/api/desk' })
      const kept = (got.json() as { data?: { tabs: Array<{ panes: unknown[] }> }; tabs?: Array<{ panes: unknown[] }> })
      const tabs = (kept.data ?? kept).tabs ?? []
      const keptPanes = tabs.reduce((sum, t) => sum + t.panes.length, 0)
      const [size] = await prisma.desk.aggregateRaw({ pipeline: [{ $match: { userId } }, { $project: { _id: 0, bytes: { $bsonSize: '$$ROOT' } } }] }) as unknown as Array<{ bytes: number }>
      const gets: number[] = []
      const posts: number[] = []
      for (let i = 0; i < 20; i++) await app.inject({ method: 'GET', url: '/api/desk' })
      for (let i = 0; i < SAMPLES; i++) {
        let started = performance.now()
        await app.inject({ method: 'GET', url: '/api/desk' })
        gets.push(performance.now() - started)
        started = performance.now()
        const res = await post(JSON.stringify({ ops: [{ op: 'tab.rename', id: seed[0]!.id, name: `Renamed ${i}`, nameIsCustom: true }] }))
        posts.push(performance.now() - started)
        if (res.statusCode !== 200) throw new Error(`rename answered ${res.statusCode}`)
      }
      rows.push([`${panes}`, shape, `${seeded.statusCode}`, `${keptPanes}/${TABS * panes}`, ms(seedMs), `${Buffer.byteLength(body)}`,
        `${got.rawPayload.length}`, `${size?.bytes ?? 0}`, ms(pct(gets, 0.5)), ms(pct(gets, 0.95)), ms(pct(posts, 0.5)), ms(pct(posts, 0.95))].join(' | '))
      process.stdout.write(`| ${rows.at(-1)} |\n`)
    }
  }
} finally {
  await app.close()
  await prisma.$disconnect()
  await replica.stop()
}
process.stdout.write(`\n| panes | ids | seed status | panes kept | seed ms | seed body B | GET body B | row B | GET p50 ms | GET p95 ms | POST p50 ms | POST p95 ms |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n${rows.map(r => `| ${r} |`).join('\n')}\n`)
process.exit(0)
