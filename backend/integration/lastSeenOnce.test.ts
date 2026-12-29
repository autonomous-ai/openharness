import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { MongoClient, type ClientSession, type Db } from 'mongodb'
import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { replicaSetOf } from './replicaSet.test-support.js'

// Two API processes (two copies of the modules) with one real MongoDB and one Redis between them. A computer's sockets go
// through the real upgrade, node role and stamps; sign-in and Redis are stood in for. Never the environment's DATABASE_URL.
const redis = vi.hoisted(() => ({ away: false, keys: new Map<string, number>() }))
const seams = vi.hoisted(() => ({ user: '' }))
vi.mock('ioredis', async original => {
  const real = await original<typeof import('ioredis')>()
  class SharedRedis extends real.Redis {
    override connect(): Promise<void> { return Promise.reject(new Error('no server')) }
    // Only what a write's key needs; every other command is answered with nothing.
    override sendCommand(command: any): any {
      const [name, args] = [String(command.name).toLowerCase(), command.args.map(String) as string[]]
      // Away, a subscription waits for it (bus.ts), and every other command fails at once.
      if (redis.away && !name.endsWith('subscribe')) { command.reject(new Error('Redis is away')); return command.promise }
      if (name === 'set' && args.includes('NX')) {
        const free = (redis.keys.get(args[0]!) ?? 0) <= Date.now()
        if (free) redis.keys.set(args[0]!, Date.now() + Number(args[args.indexOf('EX') + 1]) * 1000)
        command.resolve(free ? 'OK' : null)
      } else command.resolve(name === 'eval' ? 1 : null)
      return command.promise
    }
  }
  return { ...real, Redis: SharedRedis, default: SharedRedis }
})
vi.mock('../src/lib/ssoAuth.js', async original => ({ ...await original<typeof import('../src/lib/ssoAuth.js')>(),
  authenticateAccessToken: async () => ({ sub: seams.user, email: 'owner@example.com', role: 'user', autonomousEnv: 'prod' }) }))
vi.mock('../src/lib/wsServer.js', async original => {
  const real = await original<typeof import('../src/lib/wsServer.js')>()
  return { ...real, createWss: (...args: Parameters<typeof real.createWss>) => {
    const handleUpgrade = vi.fn((_r: unknown, socket: { ws: Socket }, _h: unknown, done: (ws: Socket) => void) => done(socket.ws))
    return Object.assign(real.createWss(...args), { handleUpgrade })
  } }
})

class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0
  send = vi.fn(); ping = vi.fn()
  close(code = 1005) { if (this.readyState === 1) { this.readyState = 2; setImmediate(() => { this.readyState = 3; this.emit('close', code) }) } }
  terminate() { this.close(1006) }
}
interface Api { adapter: typeof import('../src/lib/adapterWs.js'); db: typeof import('../src/lib/prisma.js'); lane: typeof import('../src/lib/stampLane.js') }

let database: MongoMemoryReplSet, admin: MongoClient, db: Db, apis: Api[], open: Socket[] = []
const OLD = new Date(Date.now() - 60 * 60_000)
// Each test has computers of its own: the processes remember what they wrote for five minutes.
let round = 0
const machineOf = (i: number) => `m-${round}-${i}`
const computerOf = (i: number) => `a${round.toString(16).padStart(3, '0')}${i.toString(16).padStart(28, '0')}`

beforeAll(async () => {
  database = await replicaSetOf([1])
  const name = `seen_${randomUUID().replaceAll('-', '_')}`
  vi.stubEnv('DATABASE_URL', database.getUri(name))
  const load = async (): Promise<Api> => {
    vi.resetModules()
    return { adapter: await import('../src/lib/adapterWs.js'), db: await import('../src/lib/prisma.js'), lane: await import('../src/lib/stampLane.js') }
  }
  apis = [await load(), await load()]
  admin = await MongoClient.connect(database.getUri())
  db = admin.db(name)
  await db.collection('machines').createIndex({ machineId: 1 }, { unique: true })
  await db.collection('machines').createIndex({ userId: 1, computerId: 1 })
  await db.collection('users').insertOne({ externalId: 'e', email: 'owner@example.com', autonomousEnv: 'prod', createdAt: OLD, updatedAt: OLD })
  seams.user = String((await db.collection('users').findOne({}))!._id)
}, 120_000)
afterAll(async () => { vi.unstubAllEnvs(); for (const api of apis ?? []) await api.db.prisma.$disconnect(); await admin?.close(); await database?.stop() })
beforeEach(() => { round++; redis.away = false; redis.keys.clear() })
afterEach(async () => { for (const ws of open) ws.close(); open = []; await settled(); await db.collection('machines').deleteMany({}) })

const computers = (count: number, lastSeenAt: Date | null = OLD) => db.collection('machines').insertMany(Array.from({ length: count }, (_, i) => ({
  machineId: machineOf(i), apiKey: `k-${i}`, managerId: '', userId: seams.user, computerId: computerOf(i), authMode: 'remote', autonomousEnv: 'prod',
  billingStatus: 'not_required', sessionKind: 'computer', hostname: 'mac', name: 'mac', clientVersion: '1.0.0', createdAt: OLD, ...(lastSeenAt ? { lastSeenAt } : {}),
})))
const connect = (api: Api, computer: number, version = '1.0.0'): Socket => {
  const ws = new Socket(); open.push(ws)
  api.adapter.handleAdapterUpgrade({ url: `/api/adapter-ws?computer=${computerOf(computer)}&label=mac&v=${version}&autonomousEnv=prod`, headers: { 'sec-websocket-protocol': 'token' } } as never,
    { ws, write: vi.fn(), destroy: vi.fn() } as never, Buffer.alloc(0))
  return ws
}
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
/** Every socket is attached or gone, and no stamp is under way. */
const settled = async () => { await pause(300); for (const api of apis) await api.lane.stampsWritten(); await pause(100) }
/** What `work` cost the database (rows written, write commands it was sent, writes it undid), and the longest an ordinary
 *  read waited meanwhile: shown and not judged, as it is the computer's speed too. A read that fails fails the test. */
const costOf = async (work: () => Promise<void>) => {
  const log = admin.db('local').collection('oplog.rs'), ns = `${db.databaseName}.`
  const from = (await log.find().sort({ $natural: -1 }).limit(1).next())!.ts
  const counts = async () => {
    const s = await db.admin().serverStatus()
    return { asked: Number(s.metrics.commands.update.total) + Number(s.metrics.commands.findAndModify.total), aborted: Number(s.transactions.totalAborted) }
  }
  const before = await counts()
  let done = false, longestReadMs = 0
  const reading = (async () => {
    while (!done) {
      const started = Date.now()
      await apis[0]!.db.prisma.user.findUnique({ where: { id: seams.user } })
      longestReadMs = Math.max(longestReadMs, Date.now() - started)
      await pause(10)
    }
  })()
  await work(); await settled()
  done = true; await reading
  const after = await counts()
  const entries = await log.find({ ts: { $gt: from } }).toArray()
  const writes = entries.flatMap(e => e.op === 'c' ? e.o.applyOps ?? [] : [e]).filter(e => ['u', 'i'].includes(e.op) && e.ns.startsWith(ns)).length
  const cost = { writes, asked: after.asked - before.asked, aborted: after.aborted - before.aborted, longestReadMs }
  console.info(`${expect.getState().currentTestName}: ${JSON.stringify(cost)}`)
  return cost
}
const row = (i = 0) => db.collection('machines').findOne({ machineId: machineOf(i) })

it.each([['with Redis', false], ['with Redis away', true]])('one computer that opens 40 connections at once over two processes is stamped once, %s', async (_, away) => {
  redis.away = away
  await computers(1)
  const cost = await costOf(async () => { for (let i = 0; i < 40; i++) connect(apis[i % 2]!, 0) })
  expect(cost).toMatchObject({ writes: 1, asked: away ? 2 : 1, aborted: 0 }) // without Redis each process asks the database once
  expect((await row())!.lastSeenAt.getTime()).toBeGreaterThan(OLD.getTime())
})

it('4,000 computers that connect at the same moment are each stamped once, while ordinary requests are answered', async () => {
  await computers(4_000)
  const cost = await costOf(async () => {
    for (let i = 0; i < 4_000; i++) connect(apis[i % 2]!, i)
    await expect.poll(() => db.collection('machines').countDocuments({ lastSeenAt: { $gt: OLD } }), { timeout: 60_000, interval: 200 }).toBe(4_000)
  })
  expect(cost).toMatchObject({ writes: 4_000, asked: 4_000, aborted: 0 })
}, 90_000)

it('a row that another write holds costs no aborted write and no request its answer, and is not tried again at once', async () => {
  await computers(1)
  const holding: ClientSession = admin.startSession()
  holding.startTransaction()
  await db.collection('machines').updateOne({ machineId: machineOf(0) }, { $set: { hostMachineId: 'held' } }, { session: holding })
  try {
    const cost = await costOf(async () => { for (let i = 0; i < 40; i++) connect(apis[i % 2]!, 0); await pause(7_000) })
    expect(cost).toMatchObject({ writes: 0, asked: 1, aborted: 0 })
  } finally { await holding.abortTransaction(); await holding.endSession() }
  // The row is free again, and the failed stamp waits for its next key.
  expect(await costOf(async () => { connect(apis[0]!, 0) })).toMatchObject({ asked: 0, aborted: 0 })
})

it('a changed version is written at the connect although the stamp is not due, and a name is taken as it is', async () => {
  const seen = new Date(Date.now() - 60_000)
  await computers(1, seen)
  await db.collection('machines').updateOne({ machineId: machineOf(0) }, { $unset: { name: 1 } })
  const ws = new Socket(); open.push(ws)
  apis[0]!.adapter.handleAdapterUpgrade({ url: `/api/adapter-ws?computer=${computerOf(0)}&label=${encodeURIComponent('$name')}&v=2.0.0&autonomousEnv=prod`, headers: { 'sec-websocket-protocol': 'token' } } as never,
    { ws, write: vi.fn(), destroy: vi.fn() } as never, Buffer.alloc(0))
  await settled()
  expect(await row()).toMatchObject({ clientVersion: '2.0.0', name: '$name', hostname: '$name', lastSeenAt: seen })
})

it('a stamp never goes back, one that is not due counts as done, and a removed row is told apart', async () => {
  vi.resetModules()
  const { writeSeen } = await import('../src/lib/dailyTracking.js')
  const at = (sec: number) => new Date(OLD.getTime() + sec * 1000)
  await computers(1, at(600))
  await writeSeen('machines', { machineId: machineOf(0) }, at(500), { stampAfterMs: 0 }) // an older connection's close, landing late
  expect((await row())!.lastSeenAt).toEqual(at(600))
  await writeSeen('machines', { machineId: machineOf(0) }, at(630), { stampAfterMs: 60_000 })
  expect((await row())!.lastSeenAt).toEqual(at(600))
  await writeSeen('machines', { machineId: machineOf(0) }, at(660), { stampAfterMs: 60_000 })
  expect((await row())!.lastSeenAt).toEqual(at(660))
  // What the row has now is the answer, so the caller knows when the next one is due.
  expect(await writeSeen('machines', { machineId: machineOf(0) }, at(661), { stampAfterMs: 60_000 })).toEqual(at(660))
  // A second try of a changed fact lands only where nobody has written it since.
  const retry = (foundIn: object) => writeSeen('machines', { machineId: machineOf(0) }, at(661), { changes: { clientVersion: '2.0.0', countryCode: 'VN' }, foundIn })
  await retry({ clientVersion: '0.9.0', countryCode: null })
  expect(await row()).toMatchObject({ clientVersion: '1.0.0', countryCode: 'VN', lastSeenAt: at(660) })
  await retry({ clientVersion: '1.0.0', countryCode: null })
  expect(await row()).toMatchObject({ clientVersion: '2.0.0', countryCode: 'VN' })
  await expect(writeSeen('machines', { machineId: 'gone' }, at(660), { stampAfterMs: 0 })).rejects.toThrow('no such row')
  expect(await db.collection('machines').countDocuments()).toBe(1)
  // A dial's close, the same way.
  const dials = db.collection('device_bindings'), dial = { deviceId: `d-${round}` }
  await dials.insertOne({ ...dial, userId: seams.user, name: 'dial', createdAt: OLD, lastSeenAt: at(600) })
  await writeSeen('device_bindings', dial, at(599), { stampAfterMs: 0 })
  expect((await dials.findOne(dial))!.lastSeenAt).toEqual(at(600))
  await writeSeen('device_bindings', dial, at(601), { stampAfterMs: 0 })
  expect((await dials.findOne(dial))!.lastSeenAt).toEqual(at(601))
  await (await import('../src/lib/prisma.js')).prisma.$disconnect()
})

it('a person who opens on many connections at once, over two processes, has one mark of the day with each surface once', async () => {
  vi.stubEnv('PRODUCT_USAGE_SUBJECT_KEY', 'k'.repeat(32))
  const usage: Array<typeof import('../src/lib/productUsage.js')> = [], clients: Array<typeof import('../src/lib/prisma.js')> = []
  for (let i = 0; i < 2; i++) { vi.resetModules(); usage.push(await import('../src/lib/productUsage.js')); clients.push(await import('../src/lib/prisma.js')) }
  await db.collection('product_usage_activity').createIndex({ subject: 1, dayUtc: 1 }, { unique: true })
  const now = new Date(), marks = () => db.collection('product_usage_activity').find({}).toArray()
  for (const away of [false, true]) {
    redis.away = away; redis.keys.clear(); await db.collection('product_usage_activity').deleteMany({})
    for (const u of usage) await u.deleteActivity(seams.user, 'k'.repeat(32))
    const cost = await costOf(async () => {
      await Promise.all(usage.flatMap(u => Array.from({ length: 20 }, () => [
        u.markActivity(seams.user, now, { surface: 'desktop' }), u.markActivity(seams.user, now, { surface: 'mobile' }), u.markActivity(seams.user, now, { worked: true }),
      ]).flat()))
    })
    expect(cost.aborted).toBe(0)
    const [mark, ...more] = await marks()
    expect(more).toEqual([])
    expect([...mark!.surfaces].sort()).toEqual(['desktop', 'mobile'])
    expect(mark).toMatchObject({ worked: true, staff: false, dayUtc: new Date(Math.floor(now.getTime() / 86_400_000) * 86_400_000) })
    expect(mark!.expiresAt).toBeInstanceOf(Date)
  }
  for (const c of clients) await c.prisma.$disconnect()
})
