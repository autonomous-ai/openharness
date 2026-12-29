import { randomUUID } from 'node:crypto'
import net from 'node:net'
import { PrismaClient } from '@prisma/client'
import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { PING_POOL } from '../src/lib/databaseUrl.js'
import { createDrain, createReadiness } from '../src/lib/readiness.js'
import { PING_LIMITS, type RenewLimits, renewingClient, startRenewing } from '../src/lib/renewingClient.js'
import { replicaSetOf } from './replicaSet.test-support.js'

// A fresh loopback replica set, never the environment's DATABASE_URL. Most of a case is waiting, so they run side by side, each
// through a proxy and a database name of its own. The database runs as many reads at once as they ask for together: left alone it
// runs about one for each core, and a query on a connection that is well then waited past the limit behind the slow pool's reads.
let database: MongoMemoryReplSet
const ends: Array<() => void> = []
beforeAll(async () => { database = await replicaSetOf([1], ['--setParameter', 'storageEngineConcurrentReadTransactions=128']) }, 120_000)
afterAll(async () => {
  for (const end of ends) end()
  await database?.stop()
})

/** A way to the database whose connections can go silent: nothing passes on them any more, and nobody closes them. */
async function way() {
  const target = database.servers[0]!.instanceInfo!.port
  const pairs = new Set<{ near: net.Socket; far: net.Socket; silent: boolean }>()
  const state = { url: '',
    /** Connections made during a cut are silent as well, and stay so. New ones work otherwise. */
    cut: false,
    /** The connections still open that pass data go silent: all of them, or all but the last `kept`. */
    silence(kept = 0) {
      const passing = [...pairs].filter((pair) => !pair.silent && !pair.near.destroyed)
      for (const pair of passing.slice(0, passing.length - kept)) pair.silent = true
    } }
  const proxy = net.createServer((near) => {
    const pair = { near, far: net.connect(target, '127.0.0.1'), silent: state.cut }
    pairs.add(pair)
    near.on('data', (data) => { if (!pair.silent) pair.far.write(data) }).on('error', () => {}).on('close', () => pair.far.destroy())
    pair.far.on('data', (data) => { if (!pair.silent) near.write(data) }).on('error', () => {}).on('close', () => { if (!pair.silent) near.destroy() })
  })
  await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', resolve) })
  ends.push(() => { for (const { near, far } of pairs) { near.destroy(); far.destroy() } proxy.close() })
  state.url = `mongodb://127.0.0.1:${(proxy.address() as net.AddressInfo).port}/hung_${randomUUID().replaceAll('-', '_')}?directConnection=true`
  return state
}

const LIMITS: RenewLimits = { queries: 5, hungMs: 4_000, floorMs: 60_000, laterFloorMs: null, checkMs: 250 }
async function client(limits = LIMITS, pool = 20) {
  const net = await way(), made = vi.fn()
  let newest!: PrismaClient
  const db = renewingClient('test', (send) => { made(); newest = new PrismaClient({ datasources: { db: { url: `${net.url}&maxPoolSize=${pool}` } } })
    return newest.$extends({ query: { $allOperations: ({ args, query }) => send(() => query(args)) } }) as unknown as PrismaClient }, limits)
  /** The client in use now has started its engine and connected. A busy computer may take longer over that than these short
   *  limits, so it is asked past `send`: a query that counts would be called hung. */
  const started = () => newest.$runCommandRaw({ ping: 1 })
  await started()
  await db.$runCommandRaw({ create: 'users' })
  /** One person is saved and every connection of the pool is open, asked past `send` as well: a case that cuts some of them starts here. */
  const filled = async (name: string) => { await person(newest, name); await Promise.all(reads(newest, 60, 100)) }
  ends.push(startRenewing())
  return { net, made, db, started, filled }
}
/** Reads of `ms` each, enough at once to use every connection of the pool. */
const reads = (db: PrismaClient, n: number, ms: number) => Array.from({ length: n }, () => db.user.findRaw({ filter: { $where: `sleep(${ms}) || true` } }))
const person = (db: PrismaClient, name: string) => db.user.create({ data: { externalId: name, email: `${name}@example.com`, autonomousEnv: 'prod' } })
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

it.concurrent('requests are answered again after every connection went silent, and the ones that hung fail', async () => {
  const { net, db, made, started, filled } = await client()
  await filled('all')
  net.silence()
  const hung = Promise.allSettled(reads(db, 30, 1))
  await vi.waitFor(() => expect(made).toHaveBeenCalledTimes(2), { timeout: 15_000 })
  await started()
  expect(await db.user.count()).toBe(1)
  expect((await hung).filter(({ status }) => status === 'rejected').length).toBeGreaterThanOrEqual(LIMITS.queries)
}, 40_000)

it.concurrent('and when only some of them did, while queries on the others are still answered', async () => {
  const { net, db, made, started, filled } = await client()
  await filled('some')
  net.silence(8)
  const hung = Promise.allSettled(reads(db, 20, 100))
  let answered = 0
  for (let i = 0; made.mock.calls.length < 2 && i < 150; i++) {
    void reads(db, 1, 1)[0]!.then(() => { answered++ }, () => {})
    await pause(100)
  }
  expect(made).toHaveBeenCalledTimes(2)
  expect(answered).toBeGreaterThan(0)
  await started()
  expect(await db.user.count()).toBe(1)
  await hung
}, 40_000)

it.concurrent('a slow pool that still moves keeps its client, however long the line', async () => {
  const { db, made } = await client()
  await person(db, 'slow')
  // 20 at a time, 400 ms each: the last of 500 wait about 10 s, more than twice the limit.
  await Promise.all(reads(db, 500, 400))
  expect(made).toHaveBeenCalledTimes(1)
}, 40_000)

it.concurrent('a transaction that is well when the client changes still ends as it would have', async () => {
  const { net, db, made, started, filled } = await client()
  await filled('before')
  net.silence(6)
  const hung = Promise.allSettled(reads(db, 20, 100))
  // Half the limit: no change can come yet, and the transaction ends well within its own time.
  await pause(2_000)
  const email = 'within@example.com'
  let before = 0
  await db.$transaction(async (tx) => {
    before = made.mock.calls.length
    await tx.user.create({ data: { externalId: email, email, autonomousEnv: 'prod' } })
    // Its own answers, begun a whole limit after the hung reads, are what brings the change.
    while (made.mock.calls.length < 2) { await tx.user.count(); await pause(100) }
    await tx.user.update({ where: { email }, data: { name: 'done' } })
  }, { timeout: 4_000 })
  expect(before).toBe(1)
  expect(made).toHaveBeenCalledTimes(2)
  await started()
  expect((await db.user.findUnique({ where: { email } }))?.name).toBe('done')
  await hung
}, 40_000)

it.concurrent('one query that hangs alone fails for its caller, and the client stays', async () => {
  const { net, db, made } = await client()
  await db.user.count()
  await pause(100)
  net.silence()
  const lone = expect(db.user.count()).rejects.toThrow('went silent')
  await pause(100) // It has the silent connection before the others ask for one.
  for (let i = 0; i < 60; i++) { void db.user.count().catch(() => {}); await pause(100) }
  await lone
  expect(made).toHaveBeenCalledTimes(1)
}, 40_000)

/** As lib/prisma.ts makes the ready check's own. */
const readyCheck = async () => {
  const { net, db } = await client(PING_LIMITS, PING_POOL.maxPoolSize)
  const ping = () => db.$runCommandRaw({ ping: 1 })
  return { net, db, ping, readiness: createReadiness({ mongo: ping }, { cacheMs: 0, drain: createDrain() }) }
}

it.concurrent('the ready check recovers from a cut of three seconds while it is asked all along', async () => {
  const { net, ping, readiness } = await readyCheck()
  await vi.waitFor(async () => expect((await readiness.probe()).ready).toBe(true), { timeout: 10_000 })
  net.cut = true
  net.silence()
  // Asked by several, so that no connection of its pool is left.
  for (let i = 0; i < 12; i++) { void readiness.probe(); void ping().catch(() => {}); await pause(250) }
  net.cut = false
  await vi.waitFor(async () => expect((await readiness.probe()).ready).toBe(true), { timeout: 50_000, interval: 1_000 })
}, 70_000)

it.concurrent('the ready check recovers from its own silent connections', async () => {
  const { net, db, ping, readiness } = await readyCheck()
  await vi.waitFor(async () => expect((await readiness.probe()).ready).toBe(true), { timeout: 10_000 })
  // Every connection it may open is open, goes silent, and has a ping waiting on it.
  await Promise.all(reads(db, 15, 100))
  net.silence()
  for (let i = 0; i < 12; i++) ping().catch(() => {})
  expect((await readiness.probe()).ready).toBe(false)
  await vi.waitFor(async () => expect((await readiness.probe()).ready).toBe(true), { timeout: 30_000, interval: 500 })
}, 70_000)
