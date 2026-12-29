import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import { backendReadinessChecks, createDrain, createReadiness } from '../src/lib/readiness.js'
import { replicaSetOf } from './replicaSet.test-support.js'

// The process's own clients (lib/prisma.ts) on a fresh loopback replica set; never the environment's DATABASE_URL.
let database: MongoMemoryReplSet
let clients: typeof import('../src/lib/prisma.js')
beforeAll(async () => {
  database = await replicaSetOf([1])
  vi.stubEnv('DATABASE_URL', database.getUri(`ready_${randomUUID().replaceAll('-', '_')}`))
  vi.resetModules()
  clients = await import('../src/lib/prisma.js')
}, 120_000)
afterAll(async () => { vi.unstubAllEnvs(); await clients?.prisma.$disconnect(); await clients?.prismaPing.$disconnect(); await database?.stop() })

const readiness = () => createReadiness(backendReadinessChecks({}, { mongo: clients.pingDatabase, redis: () => 'PONG' }), { cacheMs: 0, drain: createDrain() })

it('stays ready while its requests use their whole pool: it is busy, not unready', async () => {
  const { prisma, pingDatabase } = clients
  await prisma.user.create({ data: { externalId: `fixture-${randomUUID()}`, email: `${randomUUID()}@example.com`, autonomousEnv: 'prod' } })
  await pingDatabase()
  // 200 reads of 300 ms each: the last ones wait about 3 s for a connection.
  let left = 200
  const reads = Promise.all(Array.from({ length: left }, () => prisma.user.findRaw({ filter: { $where: 'sleep(300) || true' } }).finally(() => { left-- })))
  const probe = readiness(), reports = []
  for (let i = 0; i < 5; i++) reports.push(await probe.probe())
  // The five answers came while reads still waited.
  expect(left).toBeGreaterThan(0)
  expect(reports).toEqual(Array.from({ length: 5 }, () => ({ ready: true, draining: false, checks: { mongo: 'ok' } })))
  await reads
})

it('is not ready once the database is gone', async () => {
  await database.stop()
  expect((await readiness().probe()).ready).toBe(false)
})
