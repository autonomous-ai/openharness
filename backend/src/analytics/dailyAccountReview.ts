import type { Prisma, PrismaClient } from '@prisma/client'
import { ACCOUNT_DIAL_COUNTS, ACCOUNT_DISCONNECT_CAUSES, ACCOUNT_TURN_RANGES, DIAL_OTHER_APPS } from '../types/dialUsage.js'

/** The `accounts` section of usage:daily (#6375): a dial's use by account, everybody's added up in the database. No account id leaves this
 *  module. */
type Count = number | '<5' | 'hidden'
type Cells = { day: Count; d7: Count; d28: Count }
type Counted = { name: string; accounts: Cells; total: Cells }
type Side = {
  counts: Counted[]; agents: Counted[]; others: Counted[]
  turns: Array<{ name: string; accounts: Count; usedInLast7: Count }>
  lastConnected: Array<{ name: string; accounts: Count }>
  newAccounts: Array<{ name: string; accounts: Count; again: Count }>
}
type Stage = Prisma.InputJsonObject
type Sums = Record<string, number>

const DAY = 86_400_000
const SPAN = { day: 1, d7: 7, d28: 28 } as const
type Column = keyof typeof SPAN
const COLUMNS = Object.keys(SPAN) as Column[]
const RETURN_DAYS = [1, 7, 28] as const
// As the dial's section (dailyDialReview.ts): a smaller cell is a person.
const FEWEST = 5
const count = (n = 0): Count => n < FEWEST ? '<5' : n
/** Counts that add up to others printed beside them, or nearly, and which small cells that would give away. The languages add up to
 *  delivered, the failures to failed, the answers to rings, the causes to disconnects; the lengths, of every message sent, to
 *  delivered, queued and no_turn. */
const SUMS = [/^voice_lang_/, /^voice_failed_/, /^answered_/, /^disconnected_/].map(parts => ({ parts, small: parts }))
  .concat({ parts: /^voice_(short|middle|long)$/, small: /^voice_(short|middle|long|delivered|queued|failed_no_turn)$/ })
/** The disconnects whose cause is not known: no count of its own, but what an account's causes leave of its disconnects. */
const NOT_KNOWN = 'disconnected_not_known'
const LAST_CAUSE = `disconnected_${ACCOUNT_DISCONNECT_CAUSES.at(-1)!}`
const REPORTED: string[] = ACCOUNT_DIAL_COUNTS.flatMap(name => name === LAST_CAUSE ? [name, NOT_KNOWN] : [name])
/** A name behind the Other page, as summed beside the counts. */
const behind = (name: string) => `behind_${name}`
const SUMMED: string[] = [...REPORTED, ...DIAL_OTHER_APPS.map(behind)]
const TEAM_EMAIL = /@autonomous\.ai$/.source

export async function dailyAccountReview(db: PrismaClient, now: Date) {
  const today = Math.floor(now.getTime() / DAY) * DAY
  const ago = (days: number) => ({ $date: new Date(today - days * DAY).toISOString() })
  const read = async <T>(collection: 'accountUsageDay' | 'accountUsageDial', pipeline: object[], hint?: object): Promise<T[]> =>
    await (db[collection] as PrismaClient['accountUsageDay']).aggregateRaw({ pipeline: pipeline as Stage[], options: { maxTimeMS: 15_000, allowDiskUse: false, ...hint ? { hint: hint as Stage } : {} } }) as unknown as T[]
  const BY_DAY = { dayUtc: 1, userId: 1, computer: 1 }

  // Whose rows are the team's, and whose are nobody's to read: sharing off, not started or deleted, their removal up to a day away.
  const apart = await read<{ _id: string; team: boolean; shares: boolean }>('accountUsageDial', [
    { $project: { userId: 1 } }, { $unionWith: { coll: 'account_usage_days', pipeline: [{ $match: { dayUtc: { $gte: ago(28), $lt: ago(0) } } }, { $project: { userId: 1 } }] } },
    { $group: { _id: '$userId' } },
    { $lookup: { from: 'product_usage_preferences', localField: '_id', foreignField: 'userId', as: 'choice' } },
    { $set: { key: { $convert: { input: '$_id', to: 'objectId', onError: null, onNull: null } } } },
    { $lookup: { from: 'users', localField: 'key', foreignField: '_id', as: 'user', pipeline: [{ $project: { _id: 0, team: { $regexMatch: { input: { $ifNull: ['$email', ''] }, regex: TEAM_EMAIL, options: 'i' } } } }] } },
    { $project: { team: { $in: [true, '$user.team'] }, shares: { $and: [{ $ne: ['$user', []] }, { $in: [true, '$choice.enabled'] }, { $gt: [{ $max: '$choice.accountUsageFrom' }, null] }] } } },
    { $match: { $or: [{ team: true }, { shares: false }] } },
  ])
  const hidden = apart.filter(({ shares }) => !shares).map(({ _id }) => _id), staff = apart.filter(({ team, shares }) => team && shares).map(({ _id }) => _id)
  const shown = { userId: { $nin: hidden } }
  const team = (field: string) => ({ $in: [field, staff] })
  const days = (from: number) => ({ $match: { dayUtc: { $gte: ago(from), $lt: ago(0) }, ...shown } })
  const dialSum = (name: string) => ({ $sum: { $map: { input: { $objectToArray: '$dials' }, in: `$$this.v.${name}` } } })
  const some = (value: unknown) => ({ $sum: { $cond: [{ $gt: [value, 0] }, 1, 0] } })
  type Two<T> = { _id: { team: boolean } & T }

  // One read a column, one after another: the report never asks for more than one at a time.
  const byColumn = {} as Record<Column, Array<Two<object> & Sums>>
  for (const column of COLUMNS) byColumn[column] = await read('accountUsageDay', [
    days(SPAN[column]),
    // The dials once as a list: opened again for each name, 280,000 rows took over 15 s.
    { $project: { userId: 1, others: 1, dials: { $map: { input: { $objectToArray: '$dials' }, in: '$$this.v' } } } },
    { $project: { userId: 1, ...Object.fromEntries(ACCOUNT_DIAL_COUNTS.map(name => [name, { $sum: `$dials.${name}` }])),
      ...Object.fromEntries(DIAL_OTHER_APPS.map(name => [behind(name), `$others.${name}`])) } },
    { $group: { _id: '$userId', ...Object.fromEntries([...ACCOUNT_DIAL_COUNTS, ...DIAL_OTHER_APPS.map(behind)].map(name => [name, { $sum: `$${name}` }])) } },
    { $set: { [NOT_KNOWN]: { $max: [0, { $subtract: ['$disconnects', { $add: ACCOUNT_DISCONNECT_CAUSES.map(cause => `$disconnected_${cause}`) }] }] } } },
    { $group: { _id: { team: team('$_id') }, ...Object.fromEntries(SUMMED.flatMap(name => [[`n_${name}`, some(`$${name}`)], [`s_${name}`, { $sum: `$${name}` }]])) } },
  ], BY_DAY)
  const inColumn = (column: Column) => ({ $sum: { $cond: [{ $gte: ['$dayUtc', ago(SPAN[column])] }, '$app.v', 0] } })
  const pairs = await read<Two<{ engine: string; app: string }> & Sums>('accountUsageDay', [
    days(28), { $project: { userId: 1, dayUtc: 1, engine: { $objectToArray: '$agents' } } }, { $unwind: '$engine' },
    { $project: { userId: 1, dayUtc: 1, engine: '$engine.k', app: { $objectToArray: '$engine.v' } } }, { $unwind: '$app' },
    { $group: { _id: { userId: '$userId', engine: '$engine', app: '$app.k' }, ...Object.fromEntries(COLUMNS.map(column => [column, inColumn(column)])) } },
    { $group: { _id: { team: team('$_id.userId'), engine: '$_id.engine', app: '$_id.app' }, ...Object.fromEntries(COLUMNS.flatMap(column => [[`n_${column}`, some(`$${column}`)], [`s_${column}`, { $sum: `$${column}` }]])) } },
    { $sort: { s_d28: -1, _id: 1 } },
  ], BY_DAY)
  const turns = await read<Two<{ top: number }> & { accounts: number; used: number }>('accountUsageDay', [
    days(28), { $group: { _id: '$userId', top: { $max: '$turns' }, used: { $max: { $cond: [{ $gte: ['$dayUtc', ago(7)] }, dialSum('used'), 0] } } } },
    { $group: { _id: { team: team('$_id'), top: '$top' }, accounts: { $sum: 1 }, used: some('$used') } },
  ], BY_DAY)
  const heads = [{ $match: shown }, { $group: { _id: '$userId', firstDay: { $min: '$firstDay' }, lastDay: { $max: '$lastDay' }, earlier: { $max: '$earlier' } } }]
  const last = await read<Two<object> & Sums>('accountUsageDial', [
    ...heads, { $group: { _id: { team: team('$_id') }, week: { $sum: { $cond: [{ $gte: ['$lastDay', ago(7)] }, 1, 0] } },
      month: { $sum: { $cond: [{ $and: [{ $lt: ['$lastDay', ago(7)] }, { $gte: ['$lastDay', ago(28)] }] }, 1, 0] } }, before: { $sum: { $cond: [{ $lt: ['$lastDay', ago(28)] }, 1, 0] } } } },
  ])
  // New: its first dial's day N is known, and N+L is one of the last 28 whole days. Back: a dial was used on exactly N+L.
  const due = (after: number) => ({ $and: [{ $gte: ['$firstDay', ago(28 + after)] }, { $lt: ['$firstDay', ago(after)] }] })
  const back = await read<Two<object> & Sums>('accountUsageDial', [
    ...heads, { $match: { earlier: false, firstDay: { $gte: ago(56), $lt: ago(1) } } },
    { $lookup: { from: 'account_usage_days', localField: '_id', foreignField: 'userId', as: 'used', let: { first: '$firstDay' }, pipeline: [
      { $match: { $expr: { $in: ['$dayUtc', RETURN_DAYS.map(after => ({ $add: ['$$first', after * DAY] }))] } } },
      { $project: { _id: 0, dayUtc: 1, used: dialSum('used') } }, { $match: { used: { $gt: 0 } } }] } },
    { $group: { _id: { team: team('$_id') }, ...Object.fromEntries(RETURN_DAYS.flatMap(after => [
      [`new_${after}`, { $sum: { $cond: [due(after), 1, 0] } }],
      [`again_${after}`, { $sum: { $cond: [{ $and: [due(after), { $in: [{ $add: ['$firstDay', after * DAY] }, '$used.dayUtc'] }] }, 1, 0] } }]])) } },
  ])

  const side = (ours: boolean): Side => {
    const mine = <T extends { _id: { team: boolean } }>(rows: T[]) => rows.filter(({ _id }) => _id.team === ours)
    /** Few accounts hide the total beside them too. */
    const counted = (name: string, accounts: (column: Column) => number, total: (column: Column) => number): Counted[] => accounts('d28') === 0 ? [] : [{ name,
      accounts: Object.fromEntries(COLUMNS.map(column => [column, count(accounts(column))])) as Cells,
      total: Object.fromEntries(COLUMNS.map(column => [column, accounts(column) < FEWEST ? '<5' : total(column)])) as Cells }]
    const sums = Object.fromEntries(COLUMNS.map(column => [column, mine(byColumn[column])[0]])) as unknown as Record<Column, Sums | undefined>
    const summed = (name: string, key = name) => counted(name, column => sums[column]?.[`n_${key}`] ?? 0, column => sums[column]?.[`s_${key}`] ?? 0)
    const counts = REPORTED.flatMap(name => summed(name)), others = DIAL_OTHER_APPS.flatMap(name => summed(name, behind(name)))
    const hideLeast = (parts: Counted[], column: Column) => {
      const least = parts.filter(({ total }) => typeof total[column] === 'number').sort((a, b) => Number(a.total[column]) - Number(b.total[column]))[0]
      if (least) least.total[column] = 'hidden'
    }
    // What few accounts did is their sum less the other parts: the smallest of those goes too.
    for (const { parts, small } of SUMS) for (const column of COLUMNS) {
      if (!counts.some(({ name, accounts }) => small.test(name) && accounts[column] === '<5' && sums[column]?.[`n_${name}`])) continue
      hideLeast(counts.filter(({ name }) => parts.test(name)), column)
    }
    // The names behind Other add up to the agents in it, of every engine: few on either side are the other side's sum less the rest.
    const inOther = mine(pairs).filter(({ _id }) => _id.app === 'other')
    for (const column of COLUMNS) {
      const accounts = [...DIAL_OTHER_APPS.map(name => sums[column]?.[`n_${behind(name)}`] ?? 0), ...inOther.map(row => row[`n_${column}`]!)]
      if (accounts.some(n => n > 0 && n < FEWEST)) hideLeast(others, column)
    }
    const seen = mine(last)[0], returned = mine(back)[0]
    return {
      counts, others,
      agents: mine(pairs).flatMap(row => counted(`${row._id.engine} in ${row._id.app}`, column => row[`n_${column}`]!, column => row[`s_${column}`]!)),
      turns: ACCOUNT_TURN_RANGES.flatMap((name, i) => mine(turns).filter(({ _id }) => _id.top === i).map(({ accounts, used }) => ({ name, accounts: count(accounts), usedInLast7: count(used) }))),
      lastConnected: seen ? [{ name: 'in the last 7 days', accounts: count(seen.week) }, { name: '8 to 28 days ago', accounts: count(seen.month) }, { name: 'before that', accounts: count(seen.before) }] : [],
      newAccounts: returned ? RETURN_DAYS.map(after => ({ name: `used again on day ${after}`, accounts: count(returned[`new_${after}`]), again: count(returned[`again_${after}`]) })) : [],
    }
  }
  return {
    limits: [
      'Accounts that share, had a dial and whose Harness counts by account; the rest are in the dial section alone. Never add the two.',
      'accounts are different accounts in the whole column, never account-days; any cell of fewer than 5, none too, and the total beside it, shows "<5".',
      'hidden: this total would give away a "<5" beside it, as the voice languages, lengths and failures, the answers and the disconnect causes add up to another count, and the names in others to the agents in other.',
      'day is the last whole UTC day; d7 and d28 the 7 and 28 before today. A computer sends a few times a day, up to 14 days late, so the last days fill in.',
      'agents: an agent counts once a day, so its total is agent-days.',
      'others: what is behind the agents in other: a product, or how one was started where no app is known. A CLI older than these names sends none.',
      "turns: accounts by one computer's busiest day of the 28, and how many of them used a dial in the last 7.",
      'disconnected_sleep: only a sleep of 3 minutes or more is seen; a shorter one is under another cause or not known.',
      'disconnected_link: the dial kept running; one on battery whose cable was pulled is here too.',
      'disconnected_not_known: no cause was read: the dial did not come back, dropped again first or could not say, or Harness restarted meanwhile. Every disconnect of a CLI from before the causes is in it.',
      'voice_lang: the language set on the dial, not the one spoken.',
      'lastConnected: by the last day any of its dials was connected, today included, kept for 13 months.',
      'newAccounts: a first dial that the computer did not have before the counts began. Used again on exactly that day, not within so many days; day 28 fills in as the weeks pass.',
      'One dial on two computers counts as two in the sums, and once in accounts.',
    ],
    outsideTeam: side(false), team: side(true),
  }
}
