import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { DIAL_USAGE_ENGINES, DIAL_USAGE_HOSTS, type AccountUsageDay } from '../src/types/dialUsage.js'
import { plan, planDatabase, profiled, reads } from './plans.test-support.js'

// A dial's days by account (#6375), on a fresh loopback database: what is written, refused and removed. Never DATABASE_URL.
const DAY = 86_400_000
const NOW = new Date('2027-03-20T09:00:00Z')
const day = (ago: number) => new Date(NOW.getTime() - ago * DAY).toISOString().slice(0, 10)
const date = (ago: number) => new Date(day(ago))
const DIAL = '00aa11bb22cc33dd', OTHER_DIAL = 'ff00ff00ff00ff00'

// Signing the person's sockets out goes through Redis, which this suite has none of.
vi.mock('../src/lib/harnessAuthCache.js', async (actual) => ({ ...await actual<object>(), signInsChanged: async () => {} }))

let replica: MongoMemoryReplSet, prisma: PrismaClient
let usage: typeof import('../src/lib/accountUsage.js')
let product: typeof import('../src/lib/productUsage.js')
let sweep: typeof import('../src/lib/accountUsageSweep.js')

beforeAll(async () => {
  const made = await planDatabase('account_usage')
  replica = made.replica
  await made.db.$disconnect()
  vi.stubEnv('DATABASE_URL', made.uri)
  vi.stubEnv('ACCOUNT_USAGE_ON', 'true')
  prisma = (await import('../src/lib/prisma.js')).prisma as unknown as PrismaClient
  usage = await import('../src/lib/accountUsage.js')
  product = await import('../src/lib/productUsage.js')
  sweep = await import('../src/lib/accountUsageSweep.js')
}, 120_000)
afterAll(async () => { await prisma?.$disconnect(); await replica?.stop() })
beforeEach(async () => {
  for (const collection of ['users', 'machines', 'product_usage_preferences', 'account_usage_days', 'account_usage_dials']) {
    await prisma.$runCommandRaw({ delete: collection, deletes: [{ q: {}, limit: 0 }] })
  }
})

let made = 0
/** An account with a computer of its own; [from]: how many days ago its counts may start, none when absent. */
async function account(from?: number) {
  const n = ++made, machineId = `machine-${n}`
  const { id } = await prisma.user.create({ data: { externalId: `u${n}`, email: `u${n}@example.com`, autonomousEnv: 'prod' } })
  const machine = await prisma.machine.create({ data: { machineId, userId: id, apiKey: machineId, managerId: 'fixture', autonomousEnv: 'prod', authMode: 'remote' } })
  if (from !== undefined) await prisma.productUsagePreference.create({ data: { userId: id, enabled: true, revision: 0, accountUsageFrom: date(from) } })
  return { id, machineId, computer: machine.id }
}
const aDay = (ago: number, change: Partial<AccountUsageDay> = {}): AccountUsageDay => ({ day: day(ago), system: 'macos', cli: '0.9.0', turns: 1,
  dials: { [DIAL]: { board: 'pro', firmware: '0.1.61', counts: { connected: 1, used: 1, voice_delivered: 3 } } }, agents: { claude: { iterm: 2 } }, ...change })
const send = (who: { id: string; machineId: string }, days: AccountUsageDay[], revision = 0, now = NOW, on = true) =>
  usage.acceptAccountDays(who.id, { revision, machineId: who.machineId, days }, now, on)
const left = async (userId?: string) => [await prisma.accountUsageDay.count({ where: { userId } }), await prisma.accountUsageDial.count({ where: { userId } })]

it('writes nothing with the backend\'s switch off, not even a start day', async () => {
  const fresh = await account(), started = await account(5)
  expect(await send(fresh, [aDay(0)], 0, NOW, false)).toEqual({ accepted: false, reason: 'OFF' })
  expect(await send(started, [aDay(0)], 0, NOW, false)).toEqual({ accepted: false, reason: 'OFF' })
  expect(await prisma.productUsagePreference.findUnique({ where: { userId: fresh.id } })).toBeNull()
  expect(await left()).toEqual([0, 0])
})

it('starts an account on the day it first asks, once, and takes no day from before it', async () => {
  const who = await account()
  expect(await send(who, [aDay(0), aDay(1)])).toEqual({ accepted: true, from: day(0), taken: [day(0)] })
  const later = new Date(NOW.getTime() + 2 * DAY)
  expect(await send(who, [aDay(1), aDay(-1), aDay(-2)], 0, later)).toEqual({ accepted: true, from: day(0), taken: [day(-1), day(-2)] })
  expect(await left(who.id)).toEqual([3, 1])
  expect(await product.productUsageChoice(who.id)).toEqual({ enabled: true, revision: 0 })
})

it('a sharing choice saved on before the first question starts that day too', async () => {
  const who = await account(), { revision } = await product.setProductUsageChoice(who.id, true)
  expect(await send(who, [aDay(0)], revision)).toEqual({ accepted: true, from: day(0), taken: [day(0)] })
})

it('off and on again on the first day starts on the next one', async () => {
  const who = await account()
  await send(who, [aDay(0)])
  await product.setProductUsageChoice(who.id, false)
  const { revision } = await product.setProductUsageChoice(who.id, true)
  expect(await send(who, [aDay(0)], revision)).toEqual({ accepted: true, from: day(-1), taken: [] })
  expect(await left(who.id)).toEqual([0, 0])
})

it('rows erased with sharing left on do not come back from a computer that still holds the day', async () => {
  const who = await account()
  await send(who, [aDay(0)])
  await usage.eraseAccountUsage(who.id)
  expect(await send(who, [aDay(0)])).toEqual({ accepted: true, from: day(-1), taken: [] })
  expect(await left(who.id)).toEqual([0, 0])
})

it('keeps the larger of two numbers, so a day sent twice or late counts once', async () => {
  const who = await account(5)
  const more = aDay(0, { turns: 2, agents: { claude: { iterm: 1, zellij: 4 } }, dials: { [DIAL]: { board: 'pro', firmware: '0.1.62', counts: { connected: 1, voice_delivered: 9, rings: 2 } } } })
  await send(who, [aDay(0)]); await send(who, [more]); await send(who, [aDay(0)]); await send(who, [more])
  const rows = await prisma.accountUsageDay.findMany()
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ userId: who.id, computer: who.computer, dayUtc: date(0), system: 'macos', turns: 2, agents: { claude: { iterm: 2, zellij: 4 } },
    dials: { [DIAL]: { board: 'pro', firmware: '0.1.62', connected: 1, used: 1, voice_delivered: 9, rings: 2 } } })
  const life = rows[0]!.expiresAt.getTime() - date(0).getTime()
  expect(life).toBeGreaterThanOrEqual(70 * DAY)
  expect(life).toBeLessThan(71 * DAY)
})

it('keeps a dial\'s first and last day connected, and whether it was there before', async () => {
  const who = await account(9)
  const old = { [DIAL]: { board: 'max' as const, firmware: '0.1.0', earlier: true as const, counts: { connected: 1 } } }
  await send(who, [aDay(3, { dials: old })]); await send(who, [aDay(7, { dials: old }), aDay(1)])
  await send(who, [aDay(0, { dials: { [DIAL]: { board: 'max', firmware: '0.1.0', counts: { answered_none: 1 } } } })])
  const [dial] = await prisma.accountUsageDial.findMany()
  expect(dial).toMatchObject({ userId: who.id, dial: DIAL, firstDay: date(7), lastDay: date(1), earlier: true })
  expect(dial!.expiresAt.getTime() - date(1).getTime()).toBeGreaterThanOrEqual(396 * DAY)
  expect(dial!.expiresAt.getTime() - date(1).getTime()).toBeLessThan(397 * DAY)
})

it('takes days 14 days back, none older and none to come', async () => {
  const who = await account(30)
  expect(await send(who, [aDay(14), aDay(13), aDay(0), aDay(-1)])).toMatchObject({ taken: [day(13), day(0)] })
})

it('refuses another account\'s computer and one that is not there', async () => {
  const who = await account(5), other = await account(5)
  expect(await send({ id: who.id, machineId: other.machineId }, [aDay(0)])).toEqual({ accepted: false, reason: 'NOT_YOURS' })
  expect(await send({ id: who.id, machineId: 'none' }, [aDay(0)])).toEqual({ accepted: false, reason: 'NOT_YOURS' })
  for (const data of [{ deletedAt: new Date() }, { deletedAt: null, billingStatus: 'pending' }]) {
    await prisma.machine.update({ where: { machineId: who.machineId }, data })
    expect(await send(who, [aDay(0)])).toEqual({ accepted: false, reason: 'NOT_YOURS' })
  }
  expect(await left()).toEqual([0, 0])
})

it('keeps at most 4 dials in a row and 32 for an account', async () => {
  const who = await account(13)
  const dials = (from: number) => Object.fromEntries(Array.from({ length: 4 }, (_, i) =>
    [(from + i).toString(16).padStart(16, '0'), { board: 'pro' as const, firmware: '0.1.61', counts: { connected: 1 } }]))
  await send(who, [aDay(0, { dials: dials(0) })]); await send(who, [aDay(0, { dials: dials(4) })])
  expect(Object.keys((await prisma.accountUsageDay.findFirst())!.dials as object)).toEqual(Object.keys(dials(0)))
  for (let i = 1; i < 12; i++) await send(who, [aDay(i, { dials: dials(i * 4) })])
  expect(await prisma.accountUsageDial.count()).toBeLessThanOrEqual(32)
})

it('keeps the larger number of each name behind the Other page, beside a day of an older CLI that has none', async () => {
  const who = await account(5)
  await send(who, [aDay(0)])
  expect((await usage.accountUsageOf(who.id)).days[0]).not.toHaveProperty('others')
  await send(who, [aDay(0, { others: { program: 3, ssh: 1 } })]); await send(who, [aDay(0, { others: { program: 2, unknown: 4 } })]); await send(who, [aDay(0)])
  const own = await usage.accountUsageOf(who.id)
  expect(own.days).toMatchObject([{ agents: { claude: { iterm: 2 } }, others: { program: 3, ssh: 1, unknown: 4 } }])
  await product.setProductUsageChoice(who.id, false)
  expect(await left(who.id)).toEqual([0, 0])
})

it('keeps at most 40 pairs of an engine and an app in a row', async () => {
  const who = await account(5)
  const pairs = (engines: readonly string[]) => Object.fromEntries(engines.map(engine => [engine, Object.fromEntries(DIAL_USAGE_HOSTS.map(app => [app, 1]))]))
  await send(who, [aDay(0, { agents: pairs(['claude', 'codex']) })]); await send(who, [aDay(0, { agents: pairs(['codex', 'cursor']) })])
  expect((await prisma.accountUsageDay.findFirst())!.agents).toEqual(pairs(['claude', 'codex']))
})

it('keeps every limit when an account\'s sends come at the same moment', async () => {
  const who = await account(5)
  const pairs = DIAL_USAGE_ENGINES.flatMap(engine => DIAL_USAGE_HOSTS.map(app => [engine, app] as const))
  const agents = (from: number) => pairs.slice(from, from + 40).reduce<Record<string, Record<string, number>>>((all, [engine, app]) => { (all[engine] ??= {})[app] = 1; return all }, {})
  await Promise.all(Array.from({ length: 8 }, (_, n) => send(who, Array.from({ length: 5 }, (_, ago) => aDay(ago, { agents: agents(n * 40),
    dials: Object.fromEntries(Array.from({ length: 4 }, (_, i) => [(n * 100 + ago * 10 + i).toString(16).padStart(16, '0'), { board: 'pro' as const, firmware: '0.1.61', counts: { connected: 1 } }])) })))))
  const rows = await prisma.accountUsageDay.findMany()
  expect(rows).toHaveLength(5)
  for (const row of rows) {
    expect(Object.keys(row.dials as object)).toHaveLength(4)
    expect(Object.values(row.agents as Record<string, object>).flatMap(apps => Object.keys(apps))).toHaveLength(40)
  }
  expect(await prisma.accountUsageDial.count()).toBe(32)
})

it('a full row still counts up what it holds', async () => {
  const who = await account(5), ids = ['a', 'b', 'c', 'd', 'e'].map(c => c.repeat(16))
  const dials = (some: string[], rings: number) => Object.fromEntries(some.map(id => [id, { board: 'pro' as const, firmware: '0.1.61', counts: { rings } }]))
  await send(who, [aDay(0, { dials: dials(ids.slice(0, 4), 1) })]); await send(who, [aDay(0, { dials: dials(ids.slice(1), 5) })])
  expect(Object.entries((await prisma.accountUsageDay.findFirst())!.dials as Record<string, { rings: number }>).map(([id, { rings }]) => [id[0], rings])).toEqual([['a', 1], ['b', 5], ['c', 5], ['d', 5]])
})

it('takes no new row from an account at its limit', async () => {
  const who = await account(5)
  await send(who, [aDay(0)])
  await prisma.accountUsageDay.createMany({ data: Array.from({ length: usage.ROWS_AN_ACCOUNT - 1 }, (_, i) => ({ userId: who.id, computer: `c${i}`, dayUtc: date(1), system: 'macos',
    cli: '0.9.0', turns: 0, dials: {}, agents: {}, expiresAt: new Date('2099-01-01') })) })
  expect(await send(who, [aDay(1)])).toMatchObject({ accepted: true, taken: [] })
  expect((await left(who.id))[0]).toBe(usage.ROWS_AN_ACCOUNT)
  await prisma.accountUsageDay.deleteMany({ where: { computer: 'c0' } })
  await Promise.all([1, 2, 3].map(ago => send(who, [aDay(ago)])))
  expect((await left(who.id))[0]).toBe(usage.ROWS_AN_ACCOUNT)
})

it('off removes the rows and records at once, and refuses what comes later, also once sharing is on again', async () => {
  const who = await account(5), other = await account(5)
  await send(who, [aDay(0), aDay(1)]); await send(other, [aDay(0)])
  const off = await product.setProductUsageChoice(who.id, false)
  expect(await left(who.id)).toEqual([0, 0])
  expect(await left(other.id)).toEqual([1, 1])
  expect(await send(who, [aDay(0)])).toEqual({ accepted: false, reason: 'CHOICE_CHANGED', ...off })
  expect(await send(who, [aDay(0)], off.revision)).toEqual({ accepted: false, reason: 'CHOICE_CHANGED', ...off })
  const on = await product.setProductUsageChoice(who.id, true)
  expect(await send(who, [aDay(0)])).toEqual({ accepted: false, reason: 'CHOICE_CHANGED', ...on })
  expect(await send(who, [aDay(0), aDay(1)], on.revision)).toEqual({ accepted: true, from: day(-1), taken: [] })
  expect(await left(who.id)).toEqual([0, 0])
})

it('sharing saved on again while it is on keeps the start day and the rows', async () => {
  const who = await account(5)
  await send(who, [aDay(0)])
  const { revision } = await product.setProductUsageChoice(who.id, true)
  expect(await send(who, [aDay(1)], revision)).toMatchObject({ from: day(5), taken: [day(1)] })
  expect(await left(who.id)).toEqual([2, 1])
})

it('off deletes the rows after it is saved, so a send just before it leaves none', async () => {
  const who = await account(5)
  const real = prisma.$transaction.bind(prisma)
  const spy = vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (save: never) => { await send(who, [aDay(0)]); return real(save) }) as never)
  await product.setProductUsageChoice(who.id, false)
  spy.mockRestore()
  expect(await left(who.id)).toEqual([0, 0])
})

it('refuses a send made under an older choice, though sharing is on', async () => {
  const who = await account(5), { revision } = await product.setProductUsageChoice(who.id, true)
  expect(await send(who, [aDay(0)], revision - 1)).toEqual({ accepted: false, reason: 'CHOICE_CHANGED', enabled: true, revision })
  expect(await left(who.id)).toEqual([0, 0])
})

/** Runs [change] once the choice was read as on and the computer found, before the start day is made. */
async function beforeStart(change: () => Promise<unknown>, run: () => Promise<unknown>) {
  const real = prisma.machine.findFirst.bind(prisma.machine)
  const spy = vi.spyOn(prisma.machine, 'findFirst').mockImplementationOnce(((args: never) => (async () => { const found = await real(args); await change(); return found })()) as never)
  try { return await run() } finally { spy.mockRestore() }
}

it('makes no start day for a choice turned off meanwhile', async () => {
  const who = await account()
  expect(await beforeStart(() => product.setProductUsageChoice(who.id, false), () => send(who, []))).toEqual({ accepted: false, reason: 'CHOICE_CHANGED', enabled: false, revision: 1 })
  expect(await prisma.productUsagePreference.findUnique({ where: { userId: who.id } })).toMatchObject({ enabled: false, accountUsageFrom: null })
})

it('a removed account keeps no choice, and a send under way makes it none', async () => {
  const { userService } = await import('../src/services/UserService.js')
  const choice = (who: { id: string }) => prisma.productUsagePreference.findUnique({ where: { userId: who.id } })
  const chosen = await account(5)
  await userService.remove(chosen.id)
  expect(await choice(chosen)).toBeNull()
  const before = await account()
  expect(await beforeStart(() => userService.remove(before.id), () => send(before, []))).toMatchObject({ accepted: false })
  expect(await choice(before)).toBeNull()
  // Removed after the start day's transaction looked, and before it was saved.
  const amid = await account(), real = prisma.$transaction.bind(prisma)
  const spy = vi.spyOn(prisma, '$transaction').mockImplementationOnce(((save: (tx: never) => Promise<unknown>) =>
    real(async tx => { const made = await save(tx as never); await userService.remove(amid.id); return made })) as never)
  expect(await send(amid, [])).toMatchObject({ accepted: false })
  spy.mockRestore()
  expect(await choice(amid)).toBeNull()
})

it('an off choice outlives the account, so a connection still open counts nothing', async () => {
  const { userService } = await import('../src/services/UserService.js')
  const who = await account(5), totals = () => prisma.productUsageTotal.count()
  const before = await totals()
  await product.setProductUsageChoice(who.id, false)
  await userService.remove(who.id)
  product.resetRelayUsageForTests()
  await product.recordRelayUsage(who.id, NOW, 'relay_desktop_opens'); await product.flushRelayUsage()
  expect(await totals()).toBe(before)
  // One that shares is counted: the count above was not missing for another reason.
  await product.recordRelayUsage((await account(5)).id, NOW, 'relay_desktop_opens'); await product.flushRelayUsage()
  expect(await totals()).toBeGreaterThan(before)
})

it('two first sends of a day at once are both kept: the one that lost the row runs again', async () => {
  const who = await account(5), real = prisma.$runCommandRaw.bind(prisma)
  let lost = 0
  const spy = vi.spyOn(prisma, '$runCommandRaw').mockImplementation(((command: Record<string, unknown>) => (async () =>
    command.update === 'account_usage_days' && !lost++ ? { ok: 1, writeErrors: [{ code: 11000 }] } : real(command as never))()) as never)
  expect(await send(who, [aDay(0)])).toMatchObject({ accepted: true, taken: [day(0)] })
  spy.mockRestore()
  expect(lost).toBe(2)
  expect(await left(who.id)).toEqual([1, 1])
})

/** Runs [change] after the days are written and before the choice is read again. */
async function during(change: () => Promise<unknown>, run: () => Promise<unknown>) {
  const real = prisma.$runCommandRaw.bind(prisma)
  const spy = vi.spyOn(prisma, '$runCommandRaw').mockImplementation(((command: Record<string, unknown>) => (async () => {
    const answer = await real(command as never)
    if (command.update === 'account_usage_days') { spy.mockRestore(); await change() }
    return answer
  })()) as never)
  try { return await run() } finally { spy.mockRestore() }
}

it('off while a send is under way leaves no row and no record', async () => {
  const who = await account(5)
  expect(await during(async () => {
    // The choice alone: its own deletion ran before the send's write arrived.
    await prisma.productUsagePreference.update({ where: { userId: who.id }, data: { enabled: false, revision: 1, accountUsageFrom: null } })
  }, () => send(who, [aDay(0)]))).toEqual({ accepted: false, reason: 'CHOICE_CHANGED', enabled: false, revision: 1 })
  expect(await left(who.id)).toEqual([0, 0])
})

it('off while a send fails halfway leaves no record', async () => {
  const who = await account(5)
  const real = prisma.$runCommandRaw.bind(prisma)
  const spy = vi.spyOn(prisma, '$runCommandRaw').mockImplementation(((command: Record<string, unknown>) => (async () => {
    if (command.update !== 'account_usage_days') return real(command as never)
    await prisma.productUsagePreference.update({ where: { userId: who.id }, data: { enabled: false, revision: 1, accountUsageFrom: null } })
    throw new Error('connection reset')
  })()) as never)
  await expect(send(who, [aDay(0)])).rejects.toThrow('connection reset')
  spy.mockRestore()
  expect(await left(who.id)).toEqual([0, 0])
})

it('an account removed while a send is under way leaves no row and no record', async () => {
  const who = await account(5)
  await during(() => prisma.user.delete({ where: { id: who.id } }), () => send(who, [aDay(0)]))
  expect(await left(who.id)).toEqual([0, 0])
})

it('removing an account, merging a device\'s temporary one and the older delete each remove the rows', async () => {
  const { userService } = await import('../src/services/UserService.js')
  const removed = await account(5), erased = await account(5)
  await send(removed, [aDay(0)]); await send(erased, [aDay(0)])
  // A send that ends while the account is being deleted: its own check still saw the account.
  const deletion = prisma.user.delete.bind(prisma.user)
  const spy = vi.spyOn(prisma.user, 'delete').mockImplementationOnce(((args: never) => (async () => { await send(removed, [aDay(1)]); return deletion(args) })()) as never)
  await userService.remove(removed.id)
  spy.mockRestore()
  expect(await left(removed.id)).toEqual([0, 0])
  expect(await left(erased.id)).toEqual([1, 1])
  await product.deleteLegacyProductUsage(erased.id)
  expect(await left(erased.id)).toEqual([0, 0])
  // Deleted, with sharing still on: what the computer still holds of those days stays out.
  expect(await send(erased, [aDay(0)])).toMatchObject({ from: day(-1), taken: [] })

  const device = await account(5), person = await account()
  await prisma.user.update({ where: { id: device.id }, data: { externalId: 'device-1', email: 'device-device-1@pending.harness.invalid' } })
  await send(device, [aDay(0)])
  const { email } = (await prisma.user.findUnique({ where: { id: person.id } }))!
  await userService.upsertFromSso({ externalId: 'device-1', email, autonomousEnv: 'prod' })
  expect(await prisma.user.findUnique({ where: { id: device.id } })).toBeNull()
  expect(await left(device.id)).toEqual([0, 0])
})

it('a person reads their own rows alone', async () => {
  const who = await account(5), other = await account(5)
  await send(who, [aDay(1), aDay(0)]); await send(other, [aDay(0)])
  const own = await usage.accountUsageOf(who.id)
  expect(own.days.map(row => [row.day, row.computer])).toEqual([[day(0), who.computer], [day(1), who.computer]])
  expect(own.dials).toEqual([{ dial: DIAL, board: 'pro', firstDay: day(1), lastDay: day(0), earlier: false }])
  expect(own.more).toBe(false)
  expect(JSON.stringify(own)).not.toContain(who.id)
})

it('the daily pass removes what a crash left behind, in small steps, and nobody else\'s', async () => {
  const kept = await account(5), off = await account(5), gone = await account(5), dialOnly = await account(5), again = await account(5), erased = await account(5)
  for (const who of [kept, off, gone, dialOnly, again, erased]) await send(who, [aDay(0), aDay(1)])
  // Off and on again since, and deleted with sharing on: a row from before the new start day was left behind.
  await prisma.productUsagePreference.update({ where: { userId: again.id }, data: { accountUsageFrom: date(0) } })
  await prisma.productUsagePreference.update({ where: { userId: erased.id }, data: { accountUsageFrom: null } })
  await prisma.productUsagePreference.update({ where: { userId: off.id }, data: { enabled: false } })
  await prisma.user.deleteMany({ where: { id: { in: [gone.id, dialOnly.id] } } })
  await prisma.accountUsageDay.deleteMany({ where: { userId: dialOnly.id } })
  const pass = sweep.accountUsagePass(prisma, 2)
  const steps = []
  for (let step = await pass(); ; step = await pass()) { steps.push(step); if (step.done) break }
  expect(Math.max(...steps.map(step => step.accounts))).toBeLessThanOrEqual(2)
  expect(steps.reduce((sum, step) => sum + step.removed, 0)).toBe(12) // rows and records: 3 each of off, gone and erased, 1 of dialOnly, 2 of again
  expect(steps.at(-1)!.rows).toEqual({ account_usage_days: 3, account_usage_dials: 1 })
  expect(await left(kept.id)).toEqual([2, 1])
  expect(await left(again.id)).toEqual([1, 0])
  expect(await left()).toEqual([3, 1])
})

it('trims one account by its own index, however many others there are', async () => {
  const row = (userId: string, i: number) => ({ userId, dayUtc: date(i % 60), computer: `c${i}`, system: 'macos', cli: '0.9.0', turns: 0, dials: {}, agents: {}, expiresAt: new Date('2099-01-01') })
  const record = (userId: string, i: number) => ({ userId, dial: i.toString(16).padStart(16, '0'), board: 'pro', firstDay: date(1), lastDay: date(1), earlier: false, expiresAt: new Date('2099-01-01') })
  const { trimAccountUsage } = await import('../src/lib/accountUsageRows.js')
  // The account's own are the oldest: a sort by _id finds its first ones at once, and then walks everybody's.
  for (const [who, from, n] of [['mine', 0, 400], ['others', 0, 5_000]] as const) {
    const user = (i: number) => who === 'mine' ? 'mine' : `other-${i % 500}`
    await prisma.accountUsageDay.createMany({ data: Array.from({ length: n }, (_, i) => row(user(i), from + i)) })
    await prisma.accountUsageDial.createMany({ data: Array.from({ length: n }, (_, i) => record(user(i), from + i)) })
    // While one account is the whole collection either index does, and the database remembers the one it took.
    if (who === 'mine') for (let i = 0; i < 3; i++) await trimAccountUsage('mine', { days: 395, dials: 395 })
  }
  const entries = await profiled(prisma, () => trimAccountUsage('mine', { days: 30, dials: 30 }))
  for (const collection of ['account_usage_days', 'account_usage_dials']) {
    const found = plan(reads(entries, collection, ['userId'], ['_id']))
    expect(found.length, collection).toBeGreaterThan(0)
    for (const entry of found) {
      expect(entry.plan, JSON.stringify(entry)).toMatch(/^IXSCAN \{ userId/)
      expect(entry.docsExamined ?? 0, JSON.stringify(entry)).toBeLessThanOrEqual(400)
    }
  }
  // The first made stay.
  expect((await prisma.accountUsageDay.findMany({ where: { userId: 'mine' } })).map(({ computer }) => Number(computer.slice(1))).sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i))
  expect((await prisma.accountUsageDial.findMany({ where: { userId: 'mine' } })).map(({ dial }) => parseInt(dial, 16)).sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i))
  expect(await left()).toEqual([5_030, 5_030])
})

it('uses an index for every read and write', async () => {
  for (let i = 0; i < 30; i++) await send(await account(5), [aDay(0), aDay(1)])
  const who = await account(5)
  await send(who, [aDay(0), aDay(1)])
  const counted = await prisma.$runCommandRaw({ explain: { count: 'account_usage_days', query: { userId: who.id }, limit: 1_500 } }) as { queryPlanner: { winningPlan: unknown } }
  expect(JSON.stringify(counted.queryPlanner.winningPlan)).toMatch(/COUNT_SCAN|IXSCAN/)
  const entries = await profiled(prisma, async () => {
    await send(who, Array.from({ length: 6 }, (_, i) => aDay(i)))
    await usage.accountUsageOf(who.id)
    await sweep.accountUsagePass(prisma, 5)()
    await usage.eraseAccountUsage(who.id)
  })
  for (const collection of ['account_usage_days', 'account_usage_dials']) {
    const found = reads(entries, collection, ['userId'])
    expect(found.length, collection).toBeGreaterThan(3)
    for (const entry of plan(found)) {
      expect(entry.plan, JSON.stringify(entry)).toMatch(/^IXSCAN/)
      expect(entry.docsExamined ?? 0, JSON.stringify(entry)).toBeLessThanOrEqual(6)
    }
  }
})
