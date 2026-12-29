import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import type { PrismaClient } from '@prisma/client'
import { planDatabase, profiled } from './plans.test-support.js'

const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }))
vi.mock('../src/utils/logger.js', () => ({ logger: log }))

// The one-off unset of the tab leader's fields (#5165), against a fresh loopback replica set with this release's schema
// pushed and rows as an older release left them: never DATABASE_URL or a real database. The app's own Prisma client is
// pointed at it before anything imports it.
let replica: MongoMemoryReplSet
let db: PrismaClient
let unsetAgentMessageTabLeaders: typeof import('../src/lib/db/migrate.js')['unsetAgentMessageTabLeaders']
const MARKER = 'agent-message-tab-leaders-unset-v1'

const row = (n: number) => ({ _id: { $oid: `6a00000000000000000000b${n}` }, userId: '6a0000000000000000000a01', tabId: `tab-${n}`,
  enabled: n === 1, revision: n, updatedAt: { $date: `2026-12-0${n}T08:00:00Z` } })
/** A tab with a leader, one an older release created with explicit nulls, and one that never had either field. */
const seeds: Array<ReturnType<typeof row> & { leaderMachineId?: string | null; leaderAgentId?: string | null }> = [
  { ...row(1), leaderMachineId: 'machine-1', leaderAgentId: 'lead' },
  { ...row(2), leaderMachineId: null, leaderAgentId: null },
  row(3),
]
const unset = seeds.map(({ leaderMachineId: _machine, leaderAgentId: _agent, ...rest }) => rest)

const rows = async () => (await db.$runCommandRaw({ find: 'agent_message_tabs', filter: {}, sort: { tabId: 1 } }) as unknown as
  { cursor: { firstBatch: unknown[] } }).cursor.firstBatch
const markers = async () => Number((await db.$runCommandRaw({ count: 'migrations', query: { _id: MARKER } }) as { n: number }).n)

beforeAll(async () => {
  let uri: string
  ({ replica, db, uri } = await planDatabase('agent_message_tab_leaders'))
  process.env.DATABASE_URL = uri
  vi.resetModules()
  unsetAgentMessageTabLeaders = (await import('../src/lib/db/migrate.js')).unsetAgentMessageTabLeaders
  await db.$runCommandRaw({ insert: 'agent_message_tabs', documents: seeds })
}, 120_000)
afterAll(async () => {
  await (await import('../src/lib/prisma.js')).prisma.$disconnect()
  await db?.$disconnect()
  await replica?.stop()
})

describe('unsetting the stored tab leaders', () => {
  it('unsets the two leader fields and nothing else, logs its counts, and does nothing the second time', async () => {
    // The seeds read back as written, so a row compared below differs only by what the run changed.
    expect(await rows()).toStrictEqual(seeds)
    await unsetAgentMessageTabLeaders()
    expect(await rows()).toStrictEqual(unset)
    expect(log.info.mock.calls).toStrictEqual([['agent_message_tabs leader fields unset', { matched: 2, modified: 2 }]])
    expect(log.error).not.toHaveBeenCalled()
    expect(await markers()).toBe(1)

    log.info.mockClear()
    const entries = await profiled(db, () => unsetAgentMessageTabLeaders())
    // The run was profiled: it read its marker, and sent nothing to the tabs.
    expect(entries.filter(e => e.ns.endsWith('.migrations')).length).toBeGreaterThan(0)
    expect(entries.filter(e => e.ns.endsWith('.agent_message_tabs'))).toStrictEqual([])
    expect(await rows()).toStrictEqual(unset)
    expect(log.info).not.toHaveBeenCalled()
  })

  it('a run whose marker was never written finds nothing left', async () => {
    await db.$runCommandRaw({ delete: 'migrations', deletes: [{ q: { _id: MARKER }, limit: 1 }] })
    log.info.mockClear()
    await unsetAgentMessageTabLeaders()
    expect(log.info.mock.calls).toStrictEqual([['agent_message_tabs leader fields unset', { matched: 0, modified: 0 }]])
    expect(log.error).not.toHaveBeenCalled()
    expect(await rows()).toStrictEqual(unset)
    expect(await markers()).toBe(1)
  })
})
