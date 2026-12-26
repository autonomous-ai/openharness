import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import type { PrismaClient } from '@prisma/client'

// A fresh loopback replica set, created here; nothing reads an existing database. The clock reads 6 November, 03:00 UTC:
// reports of the 4th, 5th and 6th are accepted, and the 3rd closed at midnight.
let replica: MongoMemoryReplSet
let db: PrismaClient
let usage: typeof import('../src/lib/productUsage.js')
let sweep: typeof import('../src/lib/productUsageReceiptSweep.js')

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ binary: { version: '7.0.24', downloadDir: join(tmpdir(), 'harness-super-tab-mongodb-binaries') },
    replSet: { count: 1, ip: '127.0.0.1', storageEngine: 'wiredTiger' } })
  const uri = replica.getUri(`product_usage_receipts_${randomUUID().replaceAll('-', '_')}`)
  await promisify(execFile)(join(process.cwd(), 'node_modules/.bin/prisma'), ['db', 'push', '--skip-generate'], {
    env: { ...process.env, DATABASE_URL: uri }, timeout: 60000,
  })
  process.env.DATABASE_URL = uri
  vi.resetModules()
  db = (await import('../src/lib/prisma.js')).prisma
  usage = await import('../src/lib/productUsage.js')
  sweep = await import('../src/lib/productUsageReceiptSweep.js')
  // The rule an earlier release installed where it could: every receipt written here must carry its life.
  await db.$runCommandRaw({ collMod: 'product_usage_receipts', validator: { $jsonSchema: { required: ['life'] } }, validationLevel: 'strict',
    validationAction: 'error' })
}, 120000)
afterAll(async () => {
  await db?.$disconnect()
  await replica?.stop()
})

const DAY = 86_400_000
const now = new Date('2026-11-06T03:00:00Z')
const at = (day: string, days: number, ms = 0) => new Date(Date.parse(day) + days * DAY + ms)
const DAYS = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06']
const ids = (style: string, day: string, count: number) => Array.from({ length: count }, (_, n) => `${style}-${day}-${n}`)
/** Each report day's receipts that expire exactly at midnight, 30 a day; and three spread over the day after, at both its ends too. */
const midnight = (day: string) => ids('midnight', day, 30)
const spread = (day: string) => ids('spread', day, 3)
const EVERY = DAYS.flatMap(day => [...midnight(day), ...spread(day)])
const without = (...days: string[]) => EVERY.filter(id => !days.some(day => id.startsWith(`midnight-${day}`))).sort()

beforeEach(async () => {
  // Totals a test left waiting in memory must not land in the next test's database.
  await usage.flushRelayUsage().catch(() => {})
  await db.productUsageReceipt.deleteMany()
  await db.productUsageTotal.deleteMany()
  await db.productUsageReceipt.createMany({ data: DAYS.flatMap(day => [
    ...midnight(day).map(id => ({ id, expiresAt: at(day, 4), life: 4 })),
    ...spread(day).map((id, n) => ({ id, expiresAt: at(day, 4, [1, DAY / 2, DAY - 1][n]), life: 4 })),
  ]) })
})

const pass = (when = now) => sweep.sweepMidnightReceipts(db, () => when, { chunk: 10, chunks: 2, pauseMs: 0 })
const drain = async (when = now) => { while ((await pass(when)).removed) { /* the next chunks */ } }
const left = async () => (await db.productUsageReceipt.findMany({ select: { id: true } })).map(r => r.id).sort()

it('removes the closed day\'s midnight receipts, a few a pass, and no other day\'s nor a spread one', async () => {
  expect(await pass()).toEqual({ removed: 20, done: false })
  expect(await pass()).toEqual({ removed: 10, done: false })
  expect(await pass()).toEqual({ removed: 0, done: false })
  // The 2nd's expired this midnight: Mongo's expiry removes them, not the sweep.
  expect(await left()).toEqual(without('2026-11-03'))
})

it('removes nothing in the first hour of the day', async () => {
  expect(await pass(new Date('2026-11-06T00:59:59.999Z'))).toEqual({ removed: 0, done: false })
  expect(await left()).toEqual(without())
  expect(await pass(new Date('2026-11-06T01:00:00Z'))).toMatchObject({ removed: 20 })
})

it('takes each day on its last day, and is done only once no midnight receipt is left', async () => {
  for (const [when, closed] of [['2026-11-06', 1], ['2026-11-07', 2], ['2026-11-08', 3]] as const) {
    await drain(new Date(`${when}T03:00:00Z`))
    expect(await pass(new Date(`${when}T03:00:00Z`))).toEqual({ removed: 0, done: false })
    expect(await left()).toEqual(without(...DAYS.slice(1, closed + 1)))
  }
  const last = new Date('2026-11-09T03:00:00Z')
  expect(await pass(last)).toEqual({ removed: 20, done: false })
  expect(await pass(last)).toEqual({ removed: 10, done: true })
  expect(await left()).toEqual(without(...DAYS.slice(1)))
})

it.each(DAYS.slice(1))('is not done while the receipts of %s are the only midnight ones left', async day => {
  await db.productUsageReceipt.deleteMany({ where: { id: { startsWith: 'midnight-' }, NOT: { id: { startsWith: `midnight-${day}` } } } })
  expect((await pass()).done).toBe(false)
})

it('two workers at once (a rolling deploy) remove each receipt once and nothing else', async () => {
  let removed = 0
  for (let round = 0; round < 3; round++) for (const p of await Promise.all([pass(), pass(), pass()])) removed += p.removed
  expect(removed).toBe(30)
  expect(await left()).toEqual(without('2026-11-03'))
})

/** The worker's sweep, at once and with every line it logs. */
function started(client: PrismaClient, when: Date) {
  const lines: string[] = []
  const log = { info: (message: string) => lines.push(message), warn: (message: string) => lines.push(message) }
  return { lines, stop: sweep.startReceiptSweep(client, { everyMs: 20, chunk: 10, chunks: 2, pauseMs: 0, now: () => when, log }) }
}

it('the worker\'s sweep logs each pass that removed some, and stops by itself once none is left', async () => {
  const { lines, stop } = started(db, new Date('2026-11-09T03:00:00Z'))
  try {
    await vi.waitFor(() => expect(lines.at(-1)).toMatch(/done/), { timeout: 5000 })
  } finally { stop() }
  expect(lines).toEqual(['[usage-receipts] pass', '[usage-receipts] pass', '[usage-receipts] done: no receipt left that expires at midnight'])
  expect(await left()).toEqual(without('2026-11-06'))
})

it('a pass cut in the middle is logged, and the next carries on from what is left', async () => {
  let calls = 0
  // The database refuses the third command only, the second chunk's find, as a lost connection would.
  const flaky = new Proxy(db, { get: (target, key) => key === '$runCommandRaw'
    ? (command: never) => ++calls === 3 ? Promise.reject(new Error('connection closed')) : target.$runCommandRaw(command)
    : Reflect.get(target, key) })
  const { lines, stop } = started(flaky, new Date('2026-11-09T03:00:00Z'))
  try {
    await vi.waitFor(() => expect(lines.at(-1)).toMatch(/done/), { timeout: 5000 })
  } finally { stop() }
  expect(lines[0]).toMatch(/pass failed; retrying next pass/)
  expect(await left()).toEqual(without('2026-11-06'))
})

const account = '6a0000000000000000000c01'
const newReport = (day: string) => ({ schemaVersion: 1 as const, revision: 0, id: randomUUID() as string, day,
  context: { surface: 'cli', release: '0.4.92', platform: 'macos', channel: 'production' } as const, counters: { turns_ended: 2 } })
// A report's totals wait in memory until the minute's flush; the flush is part of counting it.
const signedIn = async (report: ReturnType<typeof newReport>) => {
  const answer = await usage.ingestProductUsage(account, report, now)
  await usage.flushRelayUsage()
  return answer
}
const turnsEnded = async (day: string) =>
  (await db.productUsageTotal.findUnique({ where: { dayUtc_metric: { dayUtc: new Date(day), metric: 'turns_ended' } } }))?.value

it('a report of a day still accepted, sent again after the sweep, counts once', async () => {
  // The oldest day accepted, its receipt as the release before wrote it.
  const report = newReport('2026-11-04')
  expect(await signedIn(report)).toEqual({ accepted: true })
  await db.productUsageReceipt.update({ where: { id: report.id }, data: { expiresAt: at(report.day, 4) } })
  await drain()
  expect(await signedIn(report)).toEqual({ accepted: true })
  expect(await turnsEnded(report.day)).toBe(2)
})

it('a report of the closed day is refused, so removing its receipt counts nothing twice', async () => {
  await drain()
  const report = { ...newReport('2026-11-03'), id: midnight('2026-11-03')[0]! }
  expect(await db.productUsageReceipt.findUnique({ where: { id: report.id } })).toBeNull()
  expect(await signedIn(report)).toEqual({ accepted: false, reason: 'EXPIRED' })
  expect(await db.productUsageTotal.count()).toBe(0)
})

it('receipts of one report day expire spread over the day after their life, and a report sent again counts once', async () => {
  const reports = Array.from({ length: 200 }, () => newReport('2026-11-05'))
  for (const copies of [1, 2]) {
    expect(await Promise.all(reports.map(signedIn)), `copy ${copies}`).toEqual(reports.map(() => ({ accepted: true })))
  }
  expect(await turnsEnded('2026-11-05')).toBe(400)
  const stored = await db.productUsageReceipt.findMany({ where: { id: { in: reports.map(r => r.id) } } })
  expect(stored).toHaveLength(200)
  const from = Date.parse('2026-11-09T00:00:00Z')
  const offsets = stored.map(r => r.expiresAt.getTime() - from)
  expect(Math.min(...offsets)).toBeGreaterThanOrEqual(0)
  expect(Math.max(...offsets)).toBeLessThan(DAY)
  // 200 at random leave hardly an hour of the 24 empty; half of them is far below what chance gives.
  expect(new Set(offsets.map(ms => Math.floor(ms / 3_600_000))).size).toBeGreaterThanOrEqual(12)
})
