import { env } from '../config/env.js'
import { ACCOUNT_USAGE_DAYS, ACCOUNT_USAGE_DIALS_MAX, ACCOUNT_USAGE_PAIRS_MAX, type AccountUsageDay } from '../types/dialUsage.js'
import type { ProductUsageChoice } from '../types/productUsage.js'
import { agentPairs, deleteAccountUsage, eraseAccountUsage, writeAccountDays } from './accountUsageRows.js'
import { productUsageChoice } from './productUsage.js'
import { prisma } from './prisma.js'
import { saveChoice } from './saveChoice.js'

export { eraseAccountUsage }

const DAY = 86_400_000
/** Dials an account may have records of: ids are made up by its computers, so nothing else bounds them. */
const DIALS_AN_ACCOUNT = 32
/** The account index's own order: without one Prisma sorts a limited read by _id, which reads every account's. */
const BY_DIAL = [{ userId: 'asc' as const }, { dial: 'asc' as const }]
/** A person's own reading: 70 days of seven computers, newest first. */
const OWN_ROWS = 500

const dayName = (at: Date) => at.toISOString().slice(0, 10)

export interface AccountDaysReport { revision: number; machineId: string; days: AccountUsageDay[] }
export type AccountDaysAnswer =
  // from: the first day this account's counts may be kept. taken: the days written; the others will never be.
  | { accepted: true; from: string; taken: string[] }
  | { accepted: false; reason: 'OFF' | 'NOT_YOURS' }
  | ({ accepted: false; reason: 'CHOICE_CHANGED' } & ProductUsageChoice)

/** One computer's days under the account it is signed in to. Off, by the backend's switch or the person's, writes nothing. */
export async function acceptAccountDays(userId: string, { revision, machineId, days }: AccountDaysReport, now = new Date(),
  on: boolean = env.ACCOUNT_USAGE_ON): Promise<AccountDaysAnswer> {
  if (!on) return { accepted: false, reason: 'OFF' }
  const choice = await productUsageChoice(userId)
  if (!choice.enabled || choice.revision !== revision) return { accepted: false, reason: 'CHOICE_CHANGED', ...choice }
  const machine = await prisma.machine.findUnique({ where: { machineId }, select: { id: true, userId: true } })
  if (machine?.userId !== userId) return { accepted: false, reason: 'NOT_YOURS' }
  const from = await startDay(userId, revision, now)
  if (!from) return { accepted: false, reason: 'CHOICE_CHANGED', ...await productUsageChoice(userId) }
  const today = Math.floor(now.getTime() / DAY) * DAY
  const open = days.filter(({ day }) => Date.parse(day) >= from.getTime() && Date.parse(day) <= today && Date.parse(day) > today - ACCOUNT_USAGE_DAYS * DAY)
  if (open.length) {
    await writeAccountDays(userId, machine.id, await withRoom(userId, machine.id, open))
    // Sharing may have been turned off, or the account deleted, and the rows with it, while this write was under way.
    const [saved, user] = await Promise.all([
      prisma.productUsagePreference.findUnique({ where: { userId }, select: { enabled: true, accountUsageFrom: true } }),
      prisma.user.findUnique({ where: { id: userId }, select: { id: true } }),
    ])
    if (!user || !saved?.enabled || saved.accountUsageFrom?.getTime() !== from.getTime()) {
      await deleteAccountUsage(userId)
      return { accepted: false, reason: 'CHOICE_CHANGED', ...await productUsageChoice(userId) }
    }
  }
  return { accepted: true, from: dayName(from), taken: open.map(({ day }) => day) }
}

/** The account's start day: the next whole UTC day for one that has none. Null when the choice changed meanwhile. */
async function startDay(userId: string, revision: number, now: Date): Promise<Date | null> {
  const where = { userId }
  const saved = await prisma.productUsagePreference.findUnique({ where, select: { accountUsageFrom: true } })
  if (saved?.accountUsageFrom) return saved.accountUsageFrom
  const from = new Date((Math.floor(now.getTime() / DAY) + 1) * DAY)
  return saveChoice(async tx => {
    const row = await tx.productUsagePreference.findUnique({ where })
    if (row && (!row.enabled || row.revision !== revision)) return null
    if (row?.accountUsageFrom) return row.accountUsageFrom
    // An account that never chose has no row; revision 0 is what it is told it has (productUsageChoice).
    if (row) await tx.productUsagePreference.update({ where, data: { accountUsageFrom: from } })
    else await tx.productUsagePreference.create({ data: { userId, enabled: true, revision, accountUsageFrom: from } })
    return from
  })
}

/** [days] without what is past a row's or an account's limit: the dials' ids are the sender's own. */
async function withRoom(userId: string, computer: string, days: AccountUsageDay[]): Promise<AccountUsageDay[]> {
  const [records, rows] = await Promise.all([
    prisma.accountUsageDial.findMany({ where: { userId }, orderBy: BY_DIAL, select: { dial: true }, take: DIALS_AN_ACCOUNT }),
    Promise.all(days.map(({ day }) => prisma.accountUsageDay.findUnique({ where: { dayUtc_userId_computer: { dayUtc: new Date(day), userId, computer } }, select: { dials: true, agents: true } }))),
  ])
  const known = new Set(records.map(({ dial }) => dial))
  return days.map((day, i) => {
    const row = new Set(Object.keys((rows[i]?.dials ?? {}) as object))
    const dials = Object.entries(day.dials).filter(([id]) => {
      if ((!row.has(id) && row.size >= ACCOUNT_USAGE_DIALS_MAX) || (!known.has(id) && known.size >= DIALS_AN_ACCOUNT)) return false
      row.add(id); known.add(id)
      return true
    })
    const pairs = new Set(agentPairs((rows[i]?.agents ?? {}) as AccountUsageDay['agents']).map(([pair]) => pair))
    const agents: Record<string, Record<string, number>> = {}
    for (const [pair, n] of agentPairs(day.agents)) {
      if (!pairs.has(pair) && pairs.size >= ACCOUNT_USAGE_PAIRS_MAX) continue
      pairs.add(pair)
      const [engine, app] = pair.split('.') as [string, string]
      ;(agents[engine] ??= {})[app] = n
    }
    return { ...day, dials: Object.fromEntries(dials), agents }
  })
}

/** What is kept about one person, for that person: their rows as they are. */
export async function accountUsageOf(userId: string) {
  const [days, dials] = await Promise.all([
    prisma.accountUsageDay.findMany({ where: { userId }, orderBy: [{ userId: 'desc' }, { dayUtc: 'desc' }], take: OWN_ROWS }),
    prisma.accountUsageDial.findMany({ where: { userId }, orderBy: BY_DIAL, take: DIALS_AN_ACCOUNT }),
  ])
  return {
    days: days.map(({ computer, dayUtc, system, cli, turns, dials, agents }) => ({ day: dayName(dayUtc), computer, system, cli, turns, dials, agents })),
    dials: dials.map(({ dial, board, firstDay, lastDay, earlier }) => ({ dial, board, firstDay: dayName(firstDay), lastDay: dayName(lastDay), earlier })),
  }
}
