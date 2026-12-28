import type { Prisma } from '@prisma/client'
import { ACCOUNT_TURN_RANGES, ACCOUNT_VOICE_LENGTHS, DIAL_USAGE_HOSTS } from '../types/dialUsage.js'
import { logger } from '../utils/logger.js'
import { accountUsageFrom, accountUsageOf } from './accountUsage.js'
import { prisma } from './prisma.js'

/** Reading a dial's use by account (#6375), for the few people the backend names (ACCOUNT_USAGE_READERS; the route checks). Every reading
 *  is saved with who, when, what and why before a row is read. It changes no row, and tells an account by its id alone. */
const DAY = 86_400_000
const READ_LOG_DAYS = 396
const LIST_DAYS = 28
const PAGE = 200
/** The last connected first, or those who stopped first. */
type Order = 'recent' | 'stopped'
type Stage = Prisma.InputJsonObject

/** No log, no answer: this throws before anything is read. */
async function logReading(reader: string, reading: { reason: string; account?: string; order?: Order; after?: string }, now: Date): Promise<void> {
  await prisma.accountUsageRead.create({ data: { ...reading, reader, at: now, expiresAt: new Date(now.getTime() + READ_LOG_DAYS * DAY) } })
  // The account read and the reason are in the collection alone.
  logger.info('[account-usage] read by account', { reader, what: reading.account ? 'account' : 'list' })
}

/** One account's rows as they are kept; none for one that has sharing off, has not started or is gone. */
export async function readAccount(reader: string, { reason, account }: { reason: string; account: string }, now = new Date()) {
  await logReading(reader, { reason, account }, now)
  const from = (await accountUsageFrom(account))?.toISOString().slice(0, 10)
  if (!from) return { days: [], dials: [], more: false }
  const { days, dials, more } = await accountUsageOf(account)
  // What is from before the start day waits for the daily pass to remove it (lib/accountUsageSweep.ts).
  return { days: days.filter(({ day }) => day >= from), dials: dials.filter(({ firstDay }) => firstDay >= from), more }
}

export interface AccountLine {
  account: string; boards: string[]; firstDay: string; lastDay: string
  /** One of its dials was there before the counts began, so firstDay is not its first ever. */
  hadBefore: boolean
  /** Of the last 28 whole UTC days, like all below: a dial was used. */
  daysUsed: number
  voice: { delivered: number; failed: number } & Record<typeof ACCOUNT_VOICE_LENGTHS[number], number>
  /** Days in each range of turns, by the busiest of its computers. */
  turnDays: Partial<Record<typeof ACCOUNT_TURN_RANGES[number], number>>
  /** Agents counted once a day each. */
  agentsByApp: Partial<Record<typeof DIAL_USAGE_HOSTS[number], number>>
}
type Head = Pick<AccountLine, 'account' | 'boards' | 'firstDay' | 'lastDay' | 'hadBefore'>

const OPTIONS = { maxTimeMS: 15_000, allowDiskUse: false }
const dayOf = (field: string) => ({ $dateToString: { date: field, format: '%Y-%m-%d', timezone: 'UTC' } })
const at = (day: string) => ({ $date: `${day}T00:00:00.000Z` })
/** One value over a row's dials or engines, each `{ k, v }`. */
const over = (field: string, name: string) => ({ $map: { input: { $objectToArray: field }, in: `$$this.v.${name}` } })

/** Every account that has a dial's record and shares, a page at a time. [after]: the `next` of the page before. */
export async function readAccountList(reader: string, { reason, order, after }: { reason: string; order: Order; after?: string }, now = new Date()):
  Promise<{ accounts: AccountLine[]; next: string | null }> {
  await logReading(reader, { reason, order, after }, now)
  const [lastDay, last] = after?.split(':') ?? []
  const past = order === 'recent' ? '$lt' : '$gt'
  const found = await prisma.accountUsageDial.aggregateRaw({ pipeline: [
    // Every record, in the account index's order: grouped as they come. At most 32 small ones an account.
    { $sort: { userId: 1, dial: 1 } },
    { $group: { _id: '$userId', boards: { $addToSet: '$board' }, firstDay: { $min: '$firstDay' }, lastDay: { $max: '$lastDay' }, hadBefore: { $max: '$earlier' } } },
    ...lastDay && last ? [{ $match: { $or: [{ lastDay: { [past]: at(lastDay) } }, { lastDay: at(lastDay), _id: { $gt: last } }] } }] : [],
    { $sort: { lastDay: order === 'recent' ? -1 : 1, _id: 1 } },
    // Off, not started or deleted: its rows may wait a moment for their removal, and are nobody's to read.
    { $lookup: { from: 'product_usage_preferences', localField: '_id', foreignField: 'userId', as: 'choice' } },
    { $match: { choice: { $elemMatch: { enabled: true, accountUsageFrom: { $ne: null } } }, $expr: { $gte: ['$lastDay', { $first: '$choice.accountUsageFrom' }] } } },
    { $limit: PAGE + 1 },
    { $project: { _id: 0, account: '$_id', boards: 1, firstDay: dayOf('$firstDay'), lastDay: dayOf('$lastDay'), hadBefore: 1 } },
  ] as Stage[], options: { ...OPTIONS, hint: { userId: 1, dial: 1 } } }) as unknown as Head[]
  const page = found.slice(0, PAGE), sums = await sumsOf(page.map(({ account }) => account), now)
  const end = page.at(-1)
  return {
    accounts: page.map(head => {
      const sum = sums.get(head.account) ?? {}, n = (name: string) => sum[name] ?? 0
      const some = (names: readonly string[], prefix: string) => Object.fromEntries(names.flatMap(name => n(prefix + name) ? [[name, n(prefix + name)]] : []))
      return { account: head.account, boards: head.boards.sort(), firstDay: head.firstDay, lastDay: head.lastDay, hadBefore: head.hadBefore, daysUsed: n('used'),
        voice: { delivered: n('delivered'), failed: n('failed'), short: n('short'), middle: n('middle'), long: n('long') },
        turnDays: some(ACCOUNT_TURN_RANGES, 'turns_'), agentsByApp: some(DIAL_USAGE_HOSTS, 'app_') }
    }),
    next: found.length > PAGE && end ? `${end.lastDay}:${end.account}` : null,
  }
}

/** The page's rows of the last 28 whole days, added up in the database: a day on two computers is one day. */
async function sumsOf(accounts: string[], now: Date): Promise<Map<string, Record<string, number>>> {
  if (!accounts.length) return new Map()
  const today = Math.floor(now.getTime() / DAY) * DAY
  const sums: Record<string, object> = Object.fromEntries([...['delivered', 'failed', ...ACCOUNT_VOICE_LENGTHS].map(name => [name, { $sum: over('$dials', `voice_${name}`) }]),
    ...DIAL_USAGE_HOSTS.map(app => [`app_${app}`, { $sum: over('$agents', app) }])])
  const added = Object.fromEntries(Object.keys(sums).map(name => [name, { $sum: `$${name}` }]))
  const rows = await prisma.accountUsageDay.aggregateRaw({ pipeline: [
    { $match: { userId: { $in: accounts }, dayUtc: { $gte: { $date: new Date(today - LIST_DAYS * DAY).toISOString() }, $lt: { $date: new Date(today).toISOString() } } } },
    { $project: { userId: 1, dayUtc: 1, turns: 1, used: { $max: over('$dials', 'used') }, ...sums } },
    { $group: { _id: { userId: '$userId', dayUtc: '$dayUtc' }, turns: { $max: '$turns' }, used: { $max: '$used' }, ...added } },
    { $group: { _id: '$_id.userId', used: { $sum: '$used' }, ...added,
      ...Object.fromEntries(ACCOUNT_TURN_RANGES.map((name, i) => [`turns_${name}`, { $sum: { $cond: [{ $eq: ['$turns', i] }, 1, 0] } }])) } },
    // By account: the index by day would read everybody's 28 days.
  ] as Stage[], options: { ...OPTIONS, hint: { userId: 1, dayUtc: 1 } } }) as unknown as Array<{ _id: string } & Record<string, number>>
  return new Map(rows.map(({ _id, ...sum }) => [_id, sum as Record<string, number>]))
}
