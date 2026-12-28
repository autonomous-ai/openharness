import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { plan, planDatabase, profiled } from './plans.test-support.js'

// The daily report's section by account (#6375, part E), on a fresh loopback database with made-up rows. Never DATABASE_URL.
const DAY = 86_400_000
const NOW = new Date('2027-03-20T09:00:00Z')
const day = (ago: number) => new Date(NOW.getTime() - ago * DAY).toISOString().slice(0, 10)
const date = (ago: number) => new Date(day(ago))
const LATER = new Date('2099-01-01')

let replica: MongoMemoryReplSet, prisma: PrismaClient
let review: typeof import('../src/analytics/dailyAccountReview.js')

beforeAll(async () => {
  const made = await planDatabase('daily_account_review')
  replica = made.replica
  await made.db.$disconnect()
  vi.stubEnv('DATABASE_URL', made.uri)
  prisma = (await import('../src/lib/prisma.js')).prisma as unknown as PrismaClient
  review = await import('../src/analytics/dailyAccountReview.js')
}, 120_000)
afterAll(async () => { await prisma?.$disconnect(); await replica?.stop() })
beforeEach(async () => {
  for (const collection of ['users', 'product_usage_preferences', 'account_usage_days', 'account_usage_dials']) {
    await prisma.$runCommandRaw({ delete: collection, deletes: [{ q: {}, limit: 0 }] })
  }
})

let made = 0
/** An account that shares, its counts started 70 days ago. */
async function account(email = `p${++made}@example.com`) {
  const { id } = await prisma.user.create({ data: { externalId: email, email, autonomousEnv: 'prod' } })
  await prisma.productUsagePreference.create({ data: { userId: id, enabled: true, revision: 0, accountUsageFrom: date(70) } })
  return id
}
const dial = (userId: string, first: number, last: number, more: object = {}) =>
  prisma.accountUsageDial.create({ data: { userId, dial: `${++made}`.padStart(16, '0'), board: 'pro', firstDay: date(first), lastDay: date(last), earlier: false, expiresAt: LATER, ...more } })
const row = (userId: string, ago: number, counts: Record<string, number> = { connected: 1, used: 1 }, more: object = {}) =>
  prisma.accountUsageDay.create({ data: { userId, computer: 'c1', dayUtc: date(ago), system: 'macos', cli: '0.9.0', turns: 0, agents: {}, expiresAt: LATER,
    dials: { '00aa11bb22cc33dd': { board: 'pro', firmware: '0.1.61', ...counts } }, ...more } })
const section = async () => await review.dailyAccountReview(prisma, NOW)
const line = (rows: Array<{ name: string }>, name: string) => rows.find(one => one.name === name)

it('sums everybody in the report by day, 7 and 28 days, the team apart, few as "<5", and names no account', async () => {
  const people: string[] = []
  for (let i = 0; i < 6; i++) people.push(await account())
  const team = await account('One@Autonomous.ai'), lookalike = await account('two@notautonomous.ai')
  for (const who of [...people, team, lookalike]) { await dial(who, 20, 1); await row(who, 1, { connected: 1, used: 1, voice_delivered: 2 }, { agents: { claude: { iterm: 2 } } }) }
  for (const who of people.slice(0, 5)) await row(who, 6, { connected: 1, voice_delivered: 10 }, { turns: 3 })
  await row(people[0]!, 28, { press_reply: 7 }); await row(people[0]!, 29, { press_deny: 7 }); await row(people[0]!, 0, { press_allow: 7 })
  const { outsideTeam, team: ours } = await section()
  expect(line(outsideTeam.counts, 'connected')).toEqual({ name: 'connected', accounts: { day: 7, d7: 7, d28: 7 }, total: { day: 7, d7: 12, d28: 12 } })
  expect(line(outsideTeam.counts, 'voice_delivered')).toEqual({ name: 'voice_delivered', accounts: { day: 7, d7: 7, d28: 7 }, total: { day: 14, d7: 64, d28: 64 } })
  expect(line(outsideTeam.counts, 'press_reply')).toEqual({ name: 'press_reply', accounts: { day: '<5', d7: '<5', d28: '<5' }, total: { day: '<5', d7: '<5', d28: '<5' } })
  for (const name of ['press_deny', 'press_allow']) expect(line(outsideTeam.counts, name)).toBeUndefined()
  expect(outsideTeam.agents).toEqual([{ name: 'claude in iterm', accounts: { day: 7, d7: 7, d28: 7 }, total: { day: 14, d7: 14, d28: 14 } }])
  // By an account's busiest day of the 28.
  expect(outsideTeam.turns).toEqual([{ name: 'none', accounts: '<5', usedInLast7: '<5' }, { name: '50_up', accounts: 5, usedInLast7: 5 }])
  expect(line(ours.counts, 'connected')).toEqual({ name: 'connected', accounts: { day: '<5', d7: '<5', d28: '<5' }, total: { day: '<5', d7: '<5', d28: '<5' } })
  const told = JSON.stringify(await section())
  for (const who of [...people, team, lookalike]) expect(told).not.toContain(who)
  expect(told).not.toMatch(/@/)
})

it('says who stopped, and who of the new came back on exactly the 1st, 7th and 28th day', async () => {
  for (let i = 0; i < 6; i++) {
    const who = await account()
    await dial(who, 29, i < 5 ? 1 : 9)
    if (i < 5) { await row(who, 28); await row(who, 1) }
    await row(who, 22, i < 5 ? { connected: 1 } : { connected: 1, used: 1 })
  }
  const old = await account(); await dial(old, 29, 29, { earlier: true }); await row(old, 28)
  const gone = await account(); await dial(gone, 90, 60)
  const { outsideTeam } = await section()
  expect(outsideTeam.lastConnected).toEqual([{ name: 'in the last 7 days', accounts: 5 }, { name: '8 to 28 days ago', accounts: '<5' }, { name: 'before that', accounts: '<5' }])
  expect(outsideTeam.newAccounts).toEqual([
    { name: 'used again on day 1', accounts: 6, again: 5 }, { name: 'used again on day 7', accounts: 6, again: '<5' }, { name: 'used again on day 28', accounts: 6, again: 5 }])
})

it('leaves an account with sharing off out of the report, and answers an empty database', async () => {
  expect((await section()).outsideTeam).toEqual({ counts: [], agents: [], turns: [], lastConnected: [], newAccounts: [] })
  for (let i = 0; i < 5; i++) { const who = await account(); await dial(who, 9, 1); await row(who, 1); if (!i) await prisma.productUsagePreference.update({ where: { userId: who }, data: { enabled: false } }) }
  expect(line((await section()).outsideTeam.counts, 'connected')).toMatchObject({ accounts: { day: '<5' } })
})

it('writes nothing, and reads the days by their index alone', async () => {
  const ids = Array.from({ length: 400 }, (_, i) => i.toString(16).padStart(24, '0'))
  await prisma.productUsagePreference.createMany({ data: ids.map(userId => ({ userId, enabled: true, revision: 0, accountUsageFrom: date(70) })) })
  await prisma.accountUsageDial.createMany({ data: ids.map(userId => ({ userId, dial: '0'.repeat(16), board: 'pro', firstDay: date(60), lastDay: date(1), earlier: false, expiresAt: LATER })) })
  await prisma.accountUsageDay.createMany({ data: ids.flatMap(userId => [1, 2, 40, 50, 60].map(ago => ({ userId, computer: 'c', dayUtc: date(ago), system: 'macos', cli: '0.9.0', turns: 0, dials: {}, agents: {}, expiresAt: LATER }))) })
  const entries = await profiled(prisma, section)
  expect(entries.filter(entry => ['insert', 'update', 'remove'].includes(entry.op))).toEqual([])
  const found = plan(entries.filter(entry => entry.ns.endsWith('.account_usage_days')))
  expect(found.length).toBeGreaterThan(4)
  for (const entry of found) {
    expect(entry.plan, JSON.stringify(entry)).toMatch(/^IXSCAN \{ dayUtc: 1, userId: 1, computer: 1 \}/)
    expect(entry.docsExamined, JSON.stringify(entry)).toBeLessThanOrEqual(800)
  }
})
