import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import type { PrismaClient } from '@prisma/client'
import { planDatabase, plan, profiled, reads } from './plans.test-support.js'

// What a send-only lane reads (#5597, security recheck): the machines it may send to, at most 16, and a machine it sends
// to alone, by its id. Each through an index, and only its owner's machines examined. A fresh loopback replica set; the
// app's own Prisma client is pointed at it before anything imports it. Never DATABASE_URL.
let replica: MongoMemoryReplSet
let db: PrismaClient
let deviceService: typeof import('../src/services/DeviceService.js')['deviceService']
const owner = randomUUID().replaceAll('-', '').slice(0, 24)
const other = randomUUID().replaceAll('-', '').slice(0, 24)
// More of its owner's machines than a lane holds, and another user's.
const OWNED = 30
// The owner's machines, the one seen last first.
let owned: string[] = []

beforeAll(async () => {
  let uri: string
  ({ replica, db, uri } = await planDatabase('send_lane_plans'))
  process.env.DATABASE_URL = uri
  deviceService = (await import('../src/services/DeviceService.js')).deviceService
  const machine = (userId: string, i: number) => ({ machineId: `m-${randomUUID()}`, userId, apiKey: randomUUID(), managerId: 'remote',
    autonomousEnv: 'prod', authMode: 'remote', billingStatus: 'not_required', sessionKind: 'computer', lastSeenAt: new Date(Date.now() - i * 60_000) })
  const mine = Array.from({ length: OWNED }, (_, i) => machine(owner, i))
  owned = mine.map((m) => m.machineId)
  // Not in the order they were seen, so the read's own order is what picks them.
  await db.machine.createMany({ data: [
    ...mine.reverse(),
    ...Array.from({ length: 50 }, (_, i) => machine(other, i)),
  ] })
})
afterAll(async () => {
  await (await import('../src/lib/prisma.js')).prisma.$disconnect()
  await db?.$disconnect()
  await replica?.stop()
})

describe('a send-only lane', () => {
  it('reads the 16 of its owner\'s machines seen last, examining only its owner\'s', async () => {
    let listed: Awaited<ReturnType<typeof deviceService.machinesForUser>> = []
    const entries = await profiled(db, async () => { listed = await deviceService.machinesForUser(owner, 'prod', 16) })
    const rows = reads(entries, 'machines', ['userId'])
    expect(rows, JSON.stringify(plan(rows))).toHaveLength(1)
    expect(rows[0]!.planSummary, JSON.stringify(plan(rows))).toMatch(/IXSCAN \{ userId: 1/)
    expect(rows[0]!.nreturned).toBe(16)
    expect(rows[0]!.docsExamined, JSON.stringify(plan(rows))).toBeLessThanOrEqual(OWNED)
    expect(listed.map((m) => m.machineId).sort()).toEqual(owned.slice(0, 16).sort())
  })

  it('reads a machine it sends to by its id alone, and none of another user\'s', async () => {
    const theirs = (await db.machine.findFirst({ where: { userId: other } }))!.machineId
    const mine = (await db.machine.findFirst({ where: { userId: owner } }))!.machineId
    const entries = await profiled(db, async () => {
      expect(await deviceService.machineForUser(owner, mine, 'prod')).toMatchObject({ machineId: mine })
      expect(await deviceService.machineForUser(owner, theirs, 'prod')).toBeNull()
    })
    const rows = reads(entries, 'machines', ['machineId'])
    expect(rows, JSON.stringify(plan(rows))).toHaveLength(2)
    for (const row of rows) {
      expect(row.planSummary, JSON.stringify(plan(rows))).toMatch(/IXSCAN \{ machineId: 1/)
      expect(row.docsExamined, JSON.stringify(plan(rows))).toBeLessThanOrEqual(1)
    }
    expect(rows.map((r) => r.nreturned)).toEqual([1, 0])
  })
})
