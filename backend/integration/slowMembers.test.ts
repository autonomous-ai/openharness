import { MongoClient } from 'mongodb'
import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { replicaSetOf } from './replicaSet.test-support.js'

// Writes that wait for members that are behind aren't lost connections: a new client would wait as well, on more of them.
// A fresh loopback set of three, never the environment's DATABASE_URL.
let database: MongoMemoryReplSet
let others: MongoClient[] = []
let ask: typeof import('../src/lib/prisma.js')
const held = new Set<MongoClient>()
/** It answers and applies nothing more. A member that has just joined refuses this until it has caught up. */
const hold = async (member: MongoClient) => {
  await vi.waitFor(() => member.db('admin').command({ fsync: 1, lock: true }), { timeout: 20_000, interval: 200 })
  held.add(member)
}
const release = async () => { for (const member of held) await member.db('admin').command({ fsyncUnlock: 1 }); held.clear() }

beforeAll(async () => {
  database = await replicaSetOf([1, 0, 0])
  vi.stubEnv('DATABASE_URL', database.getUri('slow_members'))
  vi.resetModules()
  ask = await import('../src/lib/prisma.js')
  await ask.prisma.user.create({ data: { externalId: 'one', email: 'one@example.com', autonomousEnv: 'prod' } })
  others = await Promise.all(database.servers.slice(1).map((server) =>
    MongoClient.connect(`mongodb://127.0.0.1:${server.instanceInfo!.port}/`, { directConnection: true })))
  await vi.waitFor(async () => {
    for (const member of others) expect((await member.db('admin').command({ hello: 1 })).secondary).toBe(true)
  }, { timeout: 30_000 })
  // Each follows the first member, never one that a test holds.
  for (const member of others) await member.db('admin').command({ replSetSyncFrom: `127.0.0.1:${database.servers[0]!.instanceInfo!.port}` })
}, 120_000)
afterEach(release)
afterAll(async () => {
  vi.unstubAllEnvs()
  for (const member of others) await member.close()
  await ask?.prisma.$disconnect()
  await ask?.prismaPing.$disconnect()
  await database?.stop()
})

it('writes land while one member is behind', async () => {
  await hold(others[0]!)
  await vi.waitFor(() => ask.writesLand(), { timeout: 20_000 }) // The other one may have to catch up first.
})

it('and do not while both are, though the database answers', async () => {
  for (const member of others) await hold(member)
  await ask.pingDatabase()
  await expect(ask.writesLand()).rejects.toThrow()
  await release()
  await vi.waitFor(() => ask.writesLand(), { timeout: 20_000 })
})
