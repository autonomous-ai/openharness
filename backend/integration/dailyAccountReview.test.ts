import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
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

let uri = '', replica: MongoMemoryReplSet, prisma: PrismaClient
let review: typeof import('../src/analytics/dailyAccountReview.js')

beforeAll(async () => {
  const made = await planDatabase('daily_account_review')
  replica = made.replica
  uri = made.uri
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
/** So many accounts at once, all sharing. */
async function many(n: number) {
  const ids = Array.from({ length: n }, () => (++made).toString(16).padStart(24, '0'))
  await prisma.user.createMany({ data: ids.map(id => ({ id, externalId: id, email: `${id}@example.com`, autonomousEnv: 'prod' })) })
  await prisma.productUsagePreference.createMany({ data: ids.map(userId => ({ userId, enabled: true, revision: 0, accountUsageFrom: date(70) })) })
  return ids
}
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

it('holds each column to its whole days, today left out', async () => {
  for (const who of await many(5)) {
    await dial(who, 60, 1)
    for (const [ago, rings] of [[0, 100_000], [1, 1], [7, 10], [8, 100], [28, 1_000], [29, 10_000]] as const) await row(who, ago, { rings })
  }
  expect(line((await section()).outsideTeam.counts, 'rings')).toEqual({ name: 'rings', accounts: { day: 5, d7: 5, d28: 5 }, total: { day: 5, d7: 55, d28: 5_555 } })
})

it('holds who stopped, who is new and who used a dial to their days', async () => {
  for (const last of [7, 8, 28, 29]) for (const who of await many(last === 8 ? 6 : 5)) await dial(who, 69, last)
  // How many are new on each day: a window a day off adds up to another number.
  for (const [first, n] of [[1, 5], [2, 6], [7, 7], [8, 8], [28, 9], [29, 10], [30, 11], [35, 12], [36, 13], [56, 14], [57, 15]] as const) {
    await prisma.accountUsageDial.createMany({ data: (await many(n)).map(userId => ({ userId, dial: '0'.repeat(16), board: 'pro', firstDay: date(first), lastDay: date(1), earlier: false, expiresAt: LATER })) })
  }
  const [now, before] = [await many(5), await many(6)]
  for (const who of now) { await dial(who, 69, 1); await row(who, 7) }
  for (const who of before) { await dial(who, 69, 1); await row(who, 8); await row(who, 1, { connected: 1 }) }
  const { outsideTeam } = await section()
  expect(outsideTeam.lastConnected).toEqual([{ name: 'in the last 7 days', accounts: 126 }, { name: '8 to 28 days ago', accounts: 11 }, { name: 'before that', accounts: 5 }])
  expect(outsideTeam.newAccounts.map(({ accounts }) => accounts)).toEqual([40, 50, 60])
  expect(outsideTeam.turns).toEqual([{ name: 'none', accounts: 11, usedInLast7: 5 }])
})

it('leaves out an account with sharing off, not started or deleted, also a deleted one of the team', async () => {
  expect((await section()).outsideTeam).toEqual({ counts: [], agents: [], others: [], turns: [], lastConnected: [], newAccounts: [] })
  const [off, idle, gone, staff] = [await account(), await account(), await account(), await account('gone@autonomous.ai')]
  for (const who of [...await many(5), off, idle, gone, staff]) { await dial(who, 9, 1); await row(who, 1) }
  await prisma.productUsagePreference.update({ where: { userId: off }, data: { enabled: false } })
  await prisma.productUsagePreference.update({ where: { userId: idle }, data: { accountUsageFrom: null } })
  // Their rows and choices wait for the daily pass.
  await prisma.user.deleteMany({ where: { id: { in: [gone, staff] } } })
  const { outsideTeam, team } = await section()
  expect(line(outsideTeam.counts, 'connected')).toMatchObject({ accounts: { day: 5 } })
  expect(outsideTeam.lastConnected[0]).toMatchObject({ accounts: 5 })
  expect(team.counts).toEqual([])
})

it.each([['voice_lang_en', 'voice_lang_fr', 'voice_lang_vi'], ['voice_failed_no_turn', 'voice_failed_refused', 'voice_failed_no_speech'],
  ['voice_short', 'voice_middle', 'voice_long'], ['disconnected_link', 'disconnected_power', 'disconnected_crash'], ['answered_none', 'answered_dial_under_30s', 'answered_elsewhere_under_30s']])('lets nobody take %s and %s from their sum to get at %s', async (most, less, few) => {
  const people = await many(10)
  for (const who of people) { await dial(who, 9, 1); await row(who, 1, { [most]: 9, [less]: 2 }) }
  await row(people[0]!, 2, { [few]: 20 })
  const { counts } = (await section()).outsideTeam
  expect(line(counts, few)).toMatchObject({ accounts: { d7: '<5' }, total: { d7: '<5' } })
  expect(line(counts, most)).toMatchObject({ total: { day: 90, d7: 90, d28: 90 } })
  // The smallest beside it goes too, its accounts stay. On the last day there was nothing to hide.
  expect(line(counts, less)).toEqual({ name: less, accounts: { day: 10, d7: 10, d28: 10 }, total: { day: 20, d7: 'hidden', d28: 'hidden' } })
})

it('sums the names behind the Other page, an older CLI\'s days without them', async () => {
  for (const who of await many(6)) {
    await dial(who, 9, 1)
    await row(who, 1, {}, { agents: { claude: { other: 3 } }, others: { program: 2, ssh: 1 } })
    await row(who, 6, {}, { agents: { claude: { other: 1 } } })
  }
  const { others, agents } = (await section()).outsideTeam
  expect(others).toEqual([{ name: 'program', accounts: { day: 6, d7: 6, d28: 6 }, total: { day: 12, d7: 12, d28: 12 } },
    { name: 'ssh', accounts: { day: 6, d7: 6, d28: 6 }, total: { day: 6, d7: 6, d28: 6 } }])
  expect(line(agents, 'claude in other')).toMatchObject({ total: { day: 18, d7: 24 } })
})

// The names add up to the agents in Other, over every engine: either side's few would be the other's sum less the rest.
it.each([['a name', { claude: { other: 20 } }, { ssh: 20 }], ['an engine in Other', { codex: { other: 20 } }, { program: 20 }]])(
  'lets nobody take the names behind Other from the agents in it to get at %s of few', async (_, agents, others) => {
    const people = await many(10)
    for (const who of people) { await dial(who, 9, 1); await row(who, 1, {}, { agents: { claude: { other: 11 } }, others: { program: 9, unlisted: 2 } }) }
    await row(people[0]!, 2, {}, { agents, others })
    const side = (await section()).outsideTeam
    const few = 'ssh' in others ? line(side.others, 'ssh') : line(side.agents, 'codex in other')
    expect(few).toMatchObject({ accounts: { d7: '<5' }, total: { d7: '<5' } })
    expect(line(side.others, 'program')).toMatchObject({ total: { day: 90 } })
    expect(line(side.others, 'unlisted')).toEqual({ name: 'unlisted', accounts: { day: 10, d7: 10, d28: 10 }, total: { day: 20, d7: 'hidden', d28: 'hidden' } })
  })

it('says how many disconnects have no cause known, an older CLI\'s among them', async () => {
  for (const who of await many(6)) {
    await dial(who, 9, 1)
    await row(who, 1, { disconnects: 9, disconnected_crash: 1, disconnected_sleep: 1, disconnected_power: 1, disconnected_restart: 1, disconnected_link: 2 })
    await row(who, 2, { disconnects: 4 }) // an older CLI's: it names no cause
  }
  for (const who of await many(5)) { await dial(who, 9, 1); await row(who, 1, { disconnects: 1, disconnected_link: 1 }) }
  const { counts } = (await section()).outsideTeam
  expect(counts.map(({ name }) => name)).toEqual(['disconnects', 'disconnected_crash', 'disconnected_sleep', 'disconnected_power', 'disconnected_restart',
    'disconnected_link', 'disconnected_not_known'])
  expect(line(counts, 'disconnects')).toMatchObject({ total: { day: 59, d7: 83, d28: 83 } })
  expect(line(counts, 'disconnected_link')).toMatchObject({ accounts: { day: 11 }, total: { day: 17, d7: 17, d28: 17 } })
  // Accounts whose every disconnect has its cause are not among these.
  expect(line(counts, 'disconnected_not_known')).toEqual({ name: 'disconnected_not_known', accounts: { day: 6, d7: 6, d28: 6 }, total: { day: 18, d7: 42, d28: 42 } })
})

it('never lets causes past an account\'s disconnects take from another\'s unknown ones', async () => {
  const people = await many(6)
  for (const who of people) { await dial(who, 9, 1); await row(who, 1, { disconnects: 2 }) }
  for (const who of await many(5)) { await dial(who, 9, 1); await row(who, 1, { disconnects: 1, disconnected_link: 5 }) }
  expect(line((await section()).outsideTeam.counts, 'disconnected_not_known')).toMatchObject({ accounts: { day: 6 }, total: { day: 12 } })
})

it('lets nobody take the causes from the disconnects to get at the few with none known', async () => {
  const people = await many(10)
  for (const who of people) { await dial(who, 9, 1); await row(who, 1, { disconnects: 11, disconnected_link: 9, disconnected_power: 2 }) }
  await row(people[0]!, 2, { disconnects: 20 })
  const { counts } = (await section()).outsideTeam
  expect(['disconnects', 'disconnected_link', 'disconnected_power', 'disconnected_not_known'].map(name => line(counts, name))).toMatchObject([
    { total: { day: 110, d7: 130 } }, { total: { day: 90, d7: 90 } }, { total: { day: 20, d7: 'hidden' } }, { total: { d7: '<5' } }])
})

// A length is counted for each message sent, so the three add up to delivered, queued and no_turn.
it.each(['voice_queued', 'voice_failed_no_turn'])('lets nobody take the delivered from the voice lengths to get at %s', async few => {
  const people = await many(10)
  for (const who of people) { await dial(who, 9, 1); await row(who, 1, { voice_delivered: 11, voice_short: 6, voice_middle: 3, voice_long: 2 }) }
  await row(people[0]!, 2, { [few]: 12, voice_short: 12 })
  const { counts } = (await section()).outsideTeam
  expect(['voice_delivered', 'voice_short', 'voice_middle', 'voice_long', few].map(name => line(counts, name))).toMatchObject([
    { total: { d7: 110 } }, { total: { d7: 72 } }, { total: { d7: 30 } }, { total: { day: 20, d7: 'hidden' } }, { total: { d7: '<5' } }])
})

it('writes nothing, and reads the days by their index alone', async () => {
  const ids = await many(400)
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

it('prints the rest of the daily report when this section can\'t be read, and says so', async () => {
  const report = () => new Promise<{ status: unknown; stdout: string; stderr: string }>(done => execFile(process.execPath, ['--import', 'tsx', 'src/productUsageReport.ts'],
    { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, DATABASE_URL: uri }, timeout: 25_000 }, (error, stdout, stderr) => done({ status: error?.code ?? 0, stdout, stderr })))
  const whole = await report()
  expect([whole.status, whole.stderr]).toEqual([0, ''])
  expect(JSON.parse(whole.stdout).accounts).toMatchObject({ outsideTeam: { counts: [] } })
  // Without the index its reads name, the database refuses them. It stays away: this test is the file's last.
  await prisma.$runCommandRaw({ dropIndexes: 'account_usage_days', index: { dayUtc: 1, userId: 1, computer: 1 } })
  const part = await report()
  expect(part.status).toBe(1)
  expect(JSON.parse(part.stdout)).toMatchObject({ dial: {}, accounts: null })
  expect(part.stderr.trim()).toBe('The accounts section could not be read. The rest is whole.')
}, 60_000)
