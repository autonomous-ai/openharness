import type { MongoMemoryReplSet } from 'mongodb-memory-server-core'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { plan, planDatabase, profiled } from './plans.test-support.js'

// Reading a dial's days by account (#6375, part E): one account, the list and the daily report's section, on a fresh loopback
// database with made-up rows. Never DATABASE_URL.
const DAY = 86_400_000
const NOW = new Date('2027-03-20T09:00:00Z')
const day = (ago: number) => new Date(NOW.getTime() - ago * DAY).toISOString().slice(0, 10)
const date = (ago: number) => new Date(day(ago))
const LATER = new Date('2099-01-01')
const READER = 'f'.repeat(24)
const WHY = 'Why do new dials stop after a week?'

let replica: MongoMemoryReplSet, prisma: PrismaClient
let reads: typeof import('../src/lib/accountUsageReads.js')
let review: typeof import('../src/analytics/dailyAccountReview.js')

beforeAll(async () => {
  const made = await planDatabase('account_usage_reading')
  replica = made.replica
  await made.db.$disconnect()
  vi.stubEnv('DATABASE_URL', made.uri)
  prisma = (await import('../src/lib/prisma.js')).prisma as unknown as PrismaClient
  reads = await import('../src/lib/accountUsageReads.js')
  review = await import('../src/analytics/dailyAccountReview.js')
}, 120_000)
afterAll(async () => { await prisma?.$disconnect(); await replica?.stop() })
beforeEach(async () => {
  for (const collection of ['users', 'product_usage_preferences', 'account_usage_days', 'account_usage_dials', 'account_usage_reads']) {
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
const list = (ask: { order?: 'recent' | 'stopped'; after?: string } = {}) =>
  reads.readAccountList(READER, { reason: WHY, order: 'recent', ...ask }, NOW)

it('lists each account on one line, by its id, summed over its computers and the last 28 whole days', async () => {
  const who = await account()
  await dial(who, 40, 0); await dial(who, 60, 30, { board: 'max', earlier: true })
  await row(who, 1, { connected: 1, used: 1, voice_delivered: 3, voice_failed: 1, voice_short: 2, voice_long: 1 }, { turns: 1, agents: { claude: { iterm: 2 }, codex: { iterm: 1, zellij: 4 } } })
  await row(who, 1, { connected: 1, used: 1, voice_delivered: 2, voice_middle: 2 }, { computer: 'c2', turns: 3, agents: { claude: { iterm: 1 } } })
  await row(who, 28, { connected: 1, voice_failed: 2 })
  await row(who, 29, { connected: 1, used: 1, voice_delivered: 50 }); await row(who, 0, { connected: 1, used: 1, voice_delivered: 50 })
  expect(await list()).toEqual({ accounts: [{ account: who, boards: ['max', 'pro'], firstDay: day(60), lastDay: day(0), hadBefore: true, daysUsed: 1,
    voice: { delivered: 5, failed: 3, short: 2, middle: 2, long: 1 }, turnDays: { none: 1, '50_up': 1 }, agentsByApp: { iterm: 4, zellij: 4 } }], next: null })
})

it('lists a dial nobody used, and says so with zeros', async () => {
  const who = await account()
  await dial(who, 50, 45)
  expect((await list()).accounts).toEqual([{ account: who, boards: ['pro'], firstDay: day(50), lastDay: day(45), hadBefore: false, daysUsed: 0,
    voice: { delivered: 0, failed: 0, short: 0, middle: 0, long: 0 }, turnDays: {}, agentsByApp: {} }])
})

it('goes on in pages of 200, each account once, those who stopped first when asked', async () => {
  const ids: string[] = []
  for (let i = 0; i < 450; i++) ids.push(i.toString(16).padStart(24, '0'))
  await prisma.productUsagePreference.createMany({ data: ids.map(userId => ({ userId, enabled: true, revision: 0, accountUsageFrom: date(70) })) })
  await prisma.accountUsageDial.createMany({ data: ids.map((userId, i) => ({ userId, dial: '0'.repeat(16), board: 'pro', firstDay: date(60), lastDay: date(i % 7), earlier: false, expiresAt: LATER })) })
  for (const order of ['recent', 'stopped'] as const) {
    const seen: Array<{ account: string; lastDay: string }> = []
    let after: string | undefined
    const pages: number[] = []
    do {
      const page = await list({ order, after })
      seen.push(...page.accounts); pages.push(page.accounts.length)
      after = page.next ?? undefined
    } while (after)
    expect(pages).toEqual([200, 200, 50])
    expect(new Set(seen.map(one => one.account)).size).toBe(450)
    const days = seen.map(one => one.lastDay)
    expect(days).toEqual([...days].sort((a, b) => order === 'recent' ? b.localeCompare(a) : a.localeCompare(b)))
  }
  expect(await prisma.accountUsageRead.count()).toBe(6)
})

it('shows no account with sharing off, one that has not started, or one that is gone, also while its rows are still there', async () => {
  const off = await account(), waiting = await account(), gone = await account(), kept = await account()
  for (const who of [off, waiting, gone, kept]) { await dial(who, 9, 1); await row(who, 1) }
  await prisma.productUsagePreference.update({ where: { userId: off }, data: { enabled: false } })
  await prisma.productUsagePreference.update({ where: { userId: waiting }, data: { accountUsageFrom: null } })
  await prisma.user.delete({ where: { id: gone } })
  await prisma.productUsagePreference.delete({ where: { userId: gone } })
  expect((await list()).accounts.map(one => one.account)).toEqual([kept])
  for (const who of [off, waiting, gone]) expect(await reads.readAccount(READER, { reason: WHY, account: who }, NOW)).toEqual({ days: [], dials: [], more: false })
})

it('answers one account as its rows are kept, without those from before its start day', async () => {
  const who = await account(), other = await account()
  await prisma.productUsagePreference.update({ where: { userId: who }, data: { accountUsageFrom: date(5) } })
  await dial(who, 5, 1); await row(who, 1, { connected: 1, rings: 4 }); await row(who, 6); await dial(who, 9, 8); await row(other, 1)
  const read = await reads.readAccount(READER, { reason: WHY, account: who }, NOW)
  expect(read.days.map(one => one.day)).toEqual([day(1)])
  expect(read.days[0]!.dials).toEqual({ '00aa11bb22cc33dd': { board: 'pro', firmware: '0.1.61', connected: 1, rings: 4 } })
  expect(read.dials.map(one => [one.firstDay, one.lastDay])).toEqual([[day(5), day(1)]])
})

it('saves who, when, what and why before it reads, for 13 months', async () => {
  const who = await account()
  await reads.readAccount(READER, { reason: WHY, account: who }, NOW)
  await list({ order: 'stopped', after: `${day(3)}:${who}` })
  const [one, many] = await prisma.accountUsageRead.findMany({ orderBy: { id: 'asc' } })
  expect(one).toMatchObject({ reader: READER, at: NOW, account: who, order: null, after: null, reason: WHY })
  expect(many).toMatchObject({ reader: READER, at: NOW, account: null, order: 'stopped', after: `${day(3)}:${who}`, reason: WHY })
  expect(one!.expiresAt.getTime() - NOW.getTime()).toBe(396 * DAY)
})

it('reads nothing when the log could not be saved', async () => {
  const who = await account()
  await dial(who, 9, 1); await row(who, 1)
  const spy = vi.spyOn(prisma.accountUsageRead, 'create').mockRejectedValue(new Error('no primary'))
  const entries = await profiled(prisma, async () => {
    await expect(reads.readAccount(READER, { reason: WHY, account: who }, NOW)).rejects.toThrow('no primary')
    await expect(list()).rejects.toThrow('no primary')
  })
  spy.mockRestore()
  expect(entries.filter(entry => /account_usage_(days|dials)$/.test(entry.ns))).toEqual([])
})

it('changes no row: its one write is the log', async () => {
  const who = await account()
  await dial(who, 9, 1); await row(who, 1)
  const entries = await profiled(prisma, async () => { await reads.readAccount(READER, { reason: WHY, account: who }, NOW); await list(); await review.dailyAccountReview(prisma, NOW) })
  const writes = entries.filter(entry => ['insert', 'update', 'remove'].includes(entry.op) || (entry.op === 'command' && !entry.command?.aggregate))
  expect(writes.filter(entry => /\.(account_usage|users|product_usage)/.test(entry.ns)).map(entry => [entry.op, entry.ns.split('.').pop()])).toEqual([['insert', 'account_usage_reads'], ['insert', 'account_usage_reads']])
})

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

it('reads by an index, and only the days it sums', async () => {
  const ids = Array.from({ length: 400 }, (_, i) => i.toString(16).padStart(24, '0'))
  await prisma.productUsagePreference.createMany({ data: ids.map(userId => ({ userId, enabled: true, revision: 0, accountUsageFrom: date(70) })) })
  await prisma.accountUsageDial.createMany({ data: ids.map(userId => ({ userId, dial: '0'.repeat(16), board: 'pro', firstDay: date(60), lastDay: date(1), earlier: false, expiresAt: LATER })) })
  await prisma.accountUsageDay.createMany({ data: ids.flatMap(userId => [1, 2, 40, 50, 60].map(ago => ({ userId, computer: 'c', dayUtc: date(ago), system: 'macos', cli: '0.9.0', turns: 0, dials: {}, agents: {}, expiresAt: LATER }))) })
  const of = async (run: () => Promise<unknown>, collection: string) => plan((await profiled(prisma, run)).filter(entry => entry.ns.endsWith(`.${collection}`) && entry.command?.aggregate === collection))
  const days = await of(() => list(), 'account_usage_days')
  expect(days).toHaveLength(1)
  expect(days[0]!.plan).toMatch(/^IXSCAN \{ userId: 1, dayUtc: 1 \}/)
  expect(days[0]!.docsExamined).toBe(400) // 200 accounts, 2 days each in the 28
  for (const entry of await of(() => list(), 'account_usage_dials')) expect(entry.plan, JSON.stringify(entry)).toMatch(/^IXSCAN \{ userId: 1, dial: 1 \}/)
  const everybody = await of(section, 'account_usage_days')
  expect(everybody.length).toBeGreaterThan(3)
  for (const entry of everybody) {
    expect(entry.plan, JSON.stringify(entry)).toMatch(/^IXSCAN \{ dayUtc: 1, userId: 1, computer: 1 \}/)
    expect(entry.docsExamined, JSON.stringify(entry)).toBeLessThanOrEqual(800)
  }
})
