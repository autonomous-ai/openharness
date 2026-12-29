import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import type { PrismaClient } from '@prisma/client'
import { planDatabase, plan, profiled, reads } from './plans.test-support.js'

// Roadmap Phase 3.7: the worker's hourly people rollup and minute billing sync read through an index that bounds them. A
// fresh loopback replica set; the app's own Prisma client is pointed at it before anything imports it. Never DATABASE_URL.
let replica: MongoMemoryReplSet
let db: PrismaClient
let rollupPeople: typeof import('../src/services/ProductUsagePeopleRollupService.js')['rollupPeople']
let billing: typeof import('../src/services/MachineBillingWorkerService.js')['machineBillingWorkerService']
const DAY = 86_400_000
const NOW = Date.parse('2026-10-29T08:00:00Z')
const today = Math.floor(NOW / DAY) * DAY

beforeAll(async () => {
  let uri: string
  ({ replica, db, uri } = await planDatabase('worker_index_plans_test'))
  process.env.DATABASE_URL = uri
  rollupPeople = (await import('../src/services/ProductUsagePeopleRollupService.js')).rollupPeople
  billing = (await import('../src/services/MachineBillingWorkerService.js')).machineBillingWorkerService
})
afterAll(async () => {
  await (await import('../src/lib/prisma.js')).prisma.$disconnect()
  await db?.$disconnect()
  await replica?.stop()
})

describe('the hourly people rollup', () => {
  it('reads only the activity marks of the days it counts, by the day index', async () => {
    const mark = (subject: string, day: number) => ({ subject, dayUtc: new Date(day), expiresAt: new Date(day + 40 * DAY), surfaces: ['cli'], worked: true,
      signupDay: new Date(day), staff: false })
    // Marks of days long past, which a read not bounded by day examines too.
    await db.productUsageActivity.createMany({ data: [
      ...Array.from({ length: 20 }, (_, i) => mark(`old-${i}`, today - 30 * DAY)),
      mark('recent-a', today - DAY), mark('recent-b', today - 2 * DAY), mark('recent-c', today - 3 * DAY),
    ] })
    const entries = await profiled(db, () => rollupPeople(new Date(NOW)))
    const rows = reads(entries, 'product_usage_activity', ['dayUtc'])
    expect(rows, JSON.stringify(plan(rows))).toHaveLength(1)
    expect(rows[0]!.nreturned).toBe(3)
    expect(rows[0]!.docsExamined, JSON.stringify(plan(rows))).toBeLessThanOrEqual(3)
    expect(rows[0]!.planSummary, JSON.stringify(plan(rows))).toMatch(/IXSCAN \{ dayUtc: 1/)
  })
})

describe('an activity mark written while Swarms ran', () => {
  it('counts its person active, and working only where they worked: the retired hosting mark counts for nothing', async () => {
    const day = new Date(today - 5 * DAY)
    const fields = { dayUtc: { $date: day.toISOString() }, surfaces: ['cli'], signupDay: { $date: day.toISOString() }, staff: false,
      expiresAt: { $date: new Date(day.getTime() + 40 * DAY).toISOString() } }
    await db.$runCommandRaw({ insert: 'product_usage_activity', documents: [
      { ...fields, subject: 'worked', worked: true },
      { ...fields, subject: 'hosted', worked: false, hosting: true },
    ] })
    await rollupPeople(new Date(NOW))
    const total = async (metric: string) => (await db.productUsageTotal.findUnique({ where: { dayUtc_metric: { dayUtc: day, metric } } }))?.value
    expect(await total('people_hosting')).toBeUndefined()
    expect(await total('people_working')).toBe(1)
    expect(await total('people_active')).toBe(2)
  })
})

describe('the minute billing sync', () => {
  // The (billingStatus, externalSubscriptionStatus, externalSubscriptionEndAt) index serves it although the status is not in the
  // filter: Mongo seeks to each status's end-time range, so it reads only the subscriptions it returns, and a few keys per
  // status. Another index on machines, rewritten on every 15 s report, would cost more than those keys (roadmap Phase 3.7).
  it('reads only the active subscriptions ending near now, by an index bounding the end time', async () => {
    const machine = (endAt: number, fields: Record<string, unknown> = {}) => ({ machineId: `m-${randomUUID()}`, userId: randomUUID().replaceAll('-', '').slice(0, 24),
      apiKey: `k-${randomUUID()}`, managerId: 'fixture', autonomousEnv: 'prod', authMode: 'remote', billingStatus: 'active', externalSubscriptionId: `s-${randomUUID()}`,
      externalSubscriptionEndAt: new Date(endAt), externalSubscriptionStatus: 2, deletedAt: null, ...fields })
    await db.machine.createMany({ data: [
      // Active subscriptions ending next month, of several provider statuses: a read the end time does not bound examines them.
      ...Array.from({ length: 20 }, (_, i) => machine(Date.now() + 30 * DAY, { externalSubscriptionStatus: i % 4 })),
      machine(Date.now() + 5 * 60_000), machine(Date.now() - 10 * 60_000, { externalSubscriptionStatus: 3 }),
    ] })
    const entries = await profiled(db, () => (billing as unknown as { findSyncCandidates(): Promise<unknown[]> }).findSyncCandidates())
    const rows = reads(entries, 'machines', ['externalSubscriptionEndAt', 'billingStatus'])
    expect(rows, JSON.stringify(plan(rows))).toHaveLength(1)
    expect(rows[0]!.nreturned).toBe(2)
    expect(rows[0]!.docsExamined, JSON.stringify(plan(rows))).toBeLessThanOrEqual(2)
    // Four statuses among these machines: at most one key past each status's range, and one at each range's start.
    expect(rows[0]!.keysExamined, JSON.stringify(plan(rows))).toBeLessThanOrEqual(2 + 2 * 4)
    expect(rows[0]!.planSummary).toMatch(/externalSubscriptionEndAt/)
  })
})

describe('the usage-receipt sweep (lib/productUsageReceiptSweep.ts)', () => {
  const now = new Date('2026-11-02T03:00:00Z')
  const midnight = (days: number) => new Date(Date.parse('2026-11-02') + days * DAY)
  /** What one pass of one chunk of 10 sends: its finds, in order, and its deletes. */
  const onePass = async () => {
    const { sweepMidnightReceipts } = await import('../src/lib/productUsageReceiptSweep.js')
    const rows = reads(await profiled(db, () => sweepMidnightReceipts(db, () => now, { chunk: 10, chunks: 1, pauseMs: 0 })),
      'product_usage_receipts', ['expiresAt'])
    return { finds: rows.filter(r => r.op === 'query'), deletes: rows.filter(r => r.op === 'remove'), all: JSON.stringify(plan(rows)) }
  }

  it('reads only the receipts it removes and one that is left, by the product_usage_expiry index, and deletes by _id', async () => {
    // Midnight receipts of this day and the next three, and spread ones: a read the index does not bound examines them all.
    await db.productUsageReceipt.createMany({ data: Array.from({ length: 120 }, (_, i) => [
      { id: `midnight-${i}`, expiresAt: midnight(1 + i % 4), life: 4 }, { id: `spread-${i}`, expiresAt: new Date(midnight(i % 5).getTime() + 1 + i * 60_000), life: 4 },
    ]).flat() })
    const { finds, deletes, all } = await onePass()
    expect(finds.map(r => r.nreturned), all).toEqual([10, 1])
    for (const row of finds) {
      expect(row.planSummary, all).toMatch(/IXSCAN \{ expiresAt: 1/)
      expect(row.docsExamined, all).toBeLessThanOrEqual(row.nreturned!)
      expect(row.keysExamined, all).toBeLessThanOrEqual(row.nreturned! + 1)
    }
    expect(deletes, all).toHaveLength(1)
    expect(deletes[0]!.planSummary, all).toMatch(/_id/)
    expect(deletes[0]!.docsExamined, all).toBeLessThanOrEqual(10)
  })

  it('reads no receipt to see that none is left, only a key or two for each midnight', async () => {
    await db.productUsageReceipt.deleteMany({ where: { id: { startsWith: 'midnight-' } } })
    const { finds, deletes, all } = await onePass()
    expect(finds.map(r => [r.nreturned, r.docsExamined]), all).toEqual([[0, 0], [0, 0]])
    expect(finds[1]!.keysExamined, all).toBeLessThanOrEqual(2 * 4)
    expect(deletes, all).toEqual([])
  })
})
