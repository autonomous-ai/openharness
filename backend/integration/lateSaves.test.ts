import { randomUUID } from 'node:crypto'
import net from 'node:net'
import type { PrismaClient } from '@prisma/client'
import Fastify from 'fastify'
import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { POOL_DEFAULTS } from '../src/lib/databaseUrl.js'
import { replicaSetOf } from './replicaSet.test-support.js'

// The last choice a person made stands, also when a connection hangs. A fresh loopback replica set behind a proxy whose
// connections can go silent: nothing passes on them any more, and nobody closes them. Never the environment's DATABASE_URL.
let database: MongoMemoryReplSet, proxy: net.Server, url: string
/** The first message this matches is lost, and every connection goes silent with it. */
let cutAt: ((message: Buffer) => boolean) | null = null
/** While set, the messages with its mark are kept here instead of passed on. */
let kept: { mark: string; passOn: Array<() => void> } | null = null
interface Pair { near: net.Socket; far: net.Socket; silent: boolean; lost: Buffer[] }
const pairs = new Set<Pair>()
const silence = () => { for (const pair of pairs) pair.silent = true }
const stops: Array<() => unknown> = []

beforeAll(async () => {
  database = await replicaSetOf([1])
  const target = database.servers[0]!.instanceInfo!.port
  proxy = net.createServer((near) => {
    const pair: Pair = { near, far: net.connect(target, '127.0.0.1'), silent: false, lost: [] }
    pairs.add(pair)
    near.on('data', (data) => {
      if (cutAt?.(data)) { cutAt = null; silence() }
      if (pair.silent) pair.lost.push(data)
      else if (kept && data.includes(kept.mark)) kept.passOn.push(() => pair.far.write(data))
      else pair.far.write(data)
    }).on('error', () => {}).on('close', () => pair.far.destroy())
    pair.far.on('data', (data) => { if (!pair.silent) near.write(data) }).on('error', () => {}).on('close', () => { if (!pair.silent) near.destroy() })
  })
  await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', resolve) })
  url = `mongodb://127.0.0.1:${(proxy.address() as net.AddressInfo).port}/late_${randomUUID().replaceAll('-', '_')}?directConnection=true`
}, 120_000)
afterEach(async () => {
  cutAt = kept = null
  // First: a client only closes once its queries have ended, and those on a silent connection end with it.
  for (const { near, far } of pairs) { near.destroy(); far.destroy() }
  for (const stop of stops.splice(0)) await stop()
  pairs.clear()
  vi.unstubAllEnvs()
})
afterAll(async () => { proxy?.close(); await database?.stop() })

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** The silent connections end. */
const endLate = async (silent: Pair[]) => {
  for (const pair of silent) pair.near.destroy()
  await pause(3_000)
}
/** What was sent on them is passed on. */
const arriveLate = async (silent: Pair[]) => {
  for (const pair of silent) for (const data of pair.lost) pair.far.write(data)
  await pause(1_000)
}
/** As many reads as the pool has connections. */
const reads = (db: PrismaClient, mark = '') => Array.from({ length: POOL_DEFAULTS.maxPoolSize }, () => db.user.findRaw({ filter: { $where: `'${mark}' || true` } }))
/** Opens the whole pool: no read is passed on before each has come, so each on a connection of its own. With one still to open,
 *  that one would come after the silence and rightly carry what is saved then. The mark tells them from the reads of the test
 *  before, which its client asks again once their connections end. */
const openPool = async (db: PrismaClient) => {
  const mark = randomUUID(), passOn: Array<() => void> = []
  kept = { mark, passOn }
  const all = Promise.all(reads(db, mark))
  await Promise.race([all, vi.waitFor(() => expect(passOn).toHaveLength(POOL_DEFAULTS.maxPoolSize), { timeout: 20_000 })])
  kept = null
  for (const pass of passOn) pass()
  await all
}
/** A process with its whole pool open, whose hung queries fail after 6 s, later than a save's own limit. */
const process = async () => {
  vi.stubEnv('DATABASE_URL', url)
  vi.resetModules()
  const renewing = await import('../src/lib/renewingClient.js')
  Object.assign(renewing.REQUEST_LIMITS, { hungMs: 6_000, checkMs: 250 })
  const { prisma } = await import('../src/lib/prisma.js')
  stops.push(() => prisma.$disconnect())
  await openPool(prisma)
  stops.unshift(renewing.startRenewing())
  return prisma
}

it('a switch is saved in time or not at all, and the last choice stands', async () => {
  const prisma = await process()
  const { setProductUsageChoice, productUsageChoice } = await import('../src/lib/productUsage.js')
  const { setExperimentalSetting, readExperimentalSettings } = await import('../src/lib/experimentalSettings.js')
  await setProductUsageChoice('one', false)
  await setExperimentalSetting('one', 'devices_tab', false)
  const before = [...pairs]
  silence()
  const hung = Promise.allSettled(reads(prisma))
  await pause(200)
  const older = await Promise.allSettled([setProductUsageChoice('one', true), setExperimentalSetting('one', 'devices_tab', true)])
  expect(older.map(({ status }) => status)).toEqual(['rejected', 'rejected'])
  await hung
  await setProductUsageChoice('one', false)
  await setExperimentalSetting('one', 'devices_tab', false)
  await endLate(before)
  expect((await productUsageChoice('one')).enabled).toBe(false)
  expect((await readExperimentalSettings('one')).features.devices_tab).toBe(false)
}, 60_000)

it('an activity mark that arrives after sharing was turned off is refused', async () => {
  vi.stubEnv('PRODUCT_USAGE_SUBJECT_KEY', 'k'.repeat(32))
  const prisma = await process()
  const { markActivity, setProductUsageChoice } = await import('../src/lib/productUsage.js')
  const { id } = await prisma.user.create({ data: { externalId: 'late', email: 'late@example.com', autonomousEnv: 'prod' } })
  await setProductUsageChoice(id, true)
  await markActivity(id, new Date(), { surface: 'desktop' })
  expect(await prisma.productUsageActivity.count()).toBe(1)
  const before = [...pairs]
  cutAt = (message) => message.includes('product_usage_activity')
  const mark = markActivity(id, new Date(), { worked: true })
  await vi.waitFor(() => expect(cutAt).toBeNull())
  const hung = Promise.allSettled(reads(prisma))
  await mark; await hung
  await setProductUsageChoice(id, false)
  await pause(5_000) // more than ten seconds after it was sent
  await arriveLate(before)
  expect(await prisma.productUsageActivity.count()).toBe(0)
}, 60_000)

it('a usage day by account that arrives after sharing was turned off is refused', async () => {
  const prisma = await process()
  const { acceptAccountDays } = await import('../src/lib/accountUsage.js')
  const { setProductUsageChoice } = await import('../src/lib/productUsage.js')
  const { id } = await prisma.user.create({ data: { externalId: 'late-days', email: 'late-days@example.com', autonomousEnv: 'prod' } })
  await prisma.machine.create({ data: { machineId: 'late-days', userId: id, apiKey: 'late-days', managerId: 'fixture', autonomousEnv: 'prod', authMode: 'remote' } })
  const day = new Date().toISOString().slice(0, 10)
  await prisma.productUsagePreference.create({ data: { userId: id, enabled: true, revision: 1, accountUsageFrom: new Date(day) } })
  const send = (n: number) => acceptAccountDays(id, { revision: 1, machineId: 'late-days', days: [{ day, system: 'macos', cli: '0.9.0', turns: n, agents: {},
    dials: { '00aa11bb22cc33dd': { board: 'pro', firmware: '0.1.61', counts: { connected: 1, rings: n } } } }] }, new Date(), true)
  expect(await send(1)).toMatchObject({ taken: [day] })
  const rows = async () => [await prisma.accountUsageDay.count(), await prisma.accountUsageDial.count()]
  expect(await rows()).toEqual([1, 1])
  const before = [...pairs]
  cutAt = (message) => message.includes('account_usage_dials') && message.includes('updates')
  const late = send(2).catch(() => 'failed')
  await vi.waitFor(() => expect(cutAt).toBeNull())
  const hung = Promise.allSettled(reads(prisma))
  expect(await late).toBe('failed'); await hung
  await setProductUsageChoice(id, false)
  await pause(5_000) // more than ten seconds after it was sent
  await arriveLate(before)
  expect(await rows()).toEqual([0, 0])
}, 60_000)

it.each([['harness-shares', 'permission', 'write', 'read'], ['harness-links', 'visibility', 'public', 'private']])(
  'the last choice of %s stands', async (path, field, first, last) => {
    vi.doMock('../src/lib/bus.js', () => ({ publishShareChanged: async () => 0, publishDeviceMachineListChanged: async () => 0, getAgentPresenceMany: async () => new Map() }))
    stops.push(() => vi.doUnmock('../src/lib/bus.js'))
    const prisma = await process()
    const { harnessShareRoutes } = await import('../src/routes/harnessShares.js')
    const { harnessLinkRoutes } = await import('../src/routes/harnessLinks.js')
    const machineId = randomUUID(), id = randomUUID(), owner = '6a0000000000000000000a01'
    await prisma.machine.create({ data: { machineId, userId: owner, apiKey: machineId, managerId: 'fixture', autonomousEnv: 'prod', authMode: 'remote' } })
    const app = Fastify()
    stops.push(() => app.close())
    app.addHook('onRequest', async (request) => { request.user = { sub: owner, email: 'owner@acme.dev', autonomousEnv: 'prod', role: 'user' } as never })
    await app.register(harnessShareRoutes)
    await app.register(harnessLinkRoutes)
    const put = async (value: string) => (await app.inject({ method: 'PUT', url: `/api/${path}/${id}`, payload: { machineId, agentId: 'a1', name: 'Work', engine: 'codex',
      ownerPublicKey: Buffer.alloc(32, 1).toString('base64'), [field]: value,
      ...path === 'harness-shares' && { recipientEmail: 'guest@acme.dev', expiresAt: new Date(Date.now() + 86_400_000).toISOString() } } })).statusCode
    expect(await put(last)).toBe(200)
    const before = [...pairs]
    cutAt = (message) => message.includes('$set') && message.includes('ownerPublicKey')
    const older = put(first)
    await vi.waitFor(() => expect(cutAt).toBeNull())
    const hung = Promise.allSettled(reads(prisma))
    expect(await older).toBe(500)
    await hung
    expect(await put(last)).toBe(200)
    await endLate(before)
    const row = path === 'harness-shares' ? await prisma.harnessShare.findUnique({ where: { id } }) : await prisma.harnessLink.findUnique({ where: { id } })
    expect((row as Record<string, unknown>)[field] ?? 'read').toBe(last)
  }, 60_000)
