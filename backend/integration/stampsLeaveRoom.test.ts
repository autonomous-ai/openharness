import { randomUUID } from 'node:crypto'
import { MongoClient } from 'mongodb'
import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { replicaSetOf } from './replicaSet.test-support.js'

// The process's own client (lib/prisma.ts) on a fresh loopback replica set; never the environment's DATABASE_URL.
let database: MongoMemoryReplSet
let admin: MongoClient
let clients: typeof import('../src/lib/prisma.js')
let tracking: typeof import('../src/lib/dailyTracking.js')
beforeAll(async () => {
  database = await replicaSetOf([1])
  vi.stubEnv('DATABASE_URL', database.getUri(`stamps_${randomUUID().replaceAll('-', '_')}`))
  vi.stubEnv('PRODUCT_USAGE_SUBJECT_KEY', 'k'.repeat(32))
  vi.resetModules()
  clients = await import('../src/lib/prisma.js')
  tracking = await import('../src/lib/dailyTracking.js')
  admin = await MongoClient.connect(database.getUri())
}, 120_000)
afterAll(async () => { vi.unstubAllEnvs(); await admin?.close(); await clients?.prisma.$disconnect(); await database?.stop() })

it('requests still read while the last-seen stamps and activity marks of many computers wait on slow writes', async () => {
  const { prisma } = clients
  const people = await Promise.all(Array.from({ length: 60 }, async (_, i) => {
    const user = await prisma.user.create({ data: { externalId: `fixture-${i}`, email: `fixture-${i}@example.com`, autonomousEnv: 'prod' } })
    await prisma.machine.create({ data: { machineId: `machine-${i}`, apiKey: `key-${i}`, managerId: '', userId: user.id } })
    return user
  }))
  const now = new Date()
  // Every write now waits, and reads do not.
  await admin.db('admin').command({ fsync: 1, lock: true })
  let stamps: Promise<unknown>
  try {
    stamps = Promise.all(people.map((user, i) => Promise.all([
      tracking.touchMachineOnlineDay(user.id, `machine-${i}`, now, { isNewConnection: false, stampAfterMs: 0 }),
      tracking.touchUserOnlineDay(user.id, `machine-${i}`, now, { isNewConnection: false }),
    ])))
    await new Promise(resolve => setTimeout(resolve, 500))
    const answered = await Promise.race([prisma.user.findUnique({ where: { id: people[0]!.id } }).then(() => true),
      new Promise<false>(resolve => setTimeout(() => resolve(false), 3_000))])
    expect(answered).toBe(true)
  } finally { await admin.db('admin').command({ fsyncUnlock: 1 }) }
  await stamps
  // None was lost on the way.
  expect(await prisma.machine.count({ where: { lastSeenAt: now } })).toBe(60)
  await expect.poll(() => prisma.productUsageActivity.count(), { timeout: 10_000 }).toBe(60)
})
