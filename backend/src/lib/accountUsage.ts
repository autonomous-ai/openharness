import { env } from '../config/env.js'
import { ACCOUNT_USAGE_DAYS, ACCOUNT_USAGE_DIALS_MAX, ACCOUNT_USAGE_PAIRS_MAX, type AccountUsageDay } from '../types/dialUsage.js'
import type { ProductUsageChoice } from '../types/productUsage.js'
import { agentPairs, deleteAccountUsage, deleteGoneAccountUsage, eraseAccountUsage, trimAccountUsage, writeAccountDays } from './accountUsageRows.js'
import { machineBillingAllowsDataPlane } from './billingState.js'
import { productUsageChoice } from './productUsage.js'
import { machineAlive, prisma } from './prisma.js'
import { saveChoice } from './saveChoice.js'

export { eraseAccountUsage }

const DAY = 86_400_000
/** Dials an account may have records of: ids are made up by its computers, so nothing else bounds them. */
const DIALS_AN_ACCOUNT = 32
/** Days an account may have, over 70 days of its 20 computers. */
export const ROWS_AN_ACCOUNT = 1_500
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
  // A computer that was removed, or one never paid for, is no computer of the account's.
  const machine = await prisma.machine.findFirst({ where: { machineId, userId, ...machineAlive }, select: { id: true, authMode: true, billingStatus: true } })
  if (!machine || !machineBillingAllowsDataPlane(machine)) return { accepted: false, reason: 'NOT_YOURS' }
  const from = await startDay(userId, revision, now)
  if (!from) return { accepted: false, reason: 'CHOICE_CHANGED', ...await productUsageChoice(userId) }
  const today = Math.floor(now.getTime() / DAY) * DAY
  const open = days.filter(({ day }) => Date.parse(day) >= from.getTime() && Date.parse(day) <= today && Date.parse(day) > today - ACCOUNT_USAGE_DAYS * DAY)
  if (!open.length) return { accepted: true, from: dayName(from), taken: [] }
  const { kept, past } = await withRoom(userId, machine.id, open)
  let failed: unknown
  try {
    await writeAccountDays(userId, machine.id, kept)
    await trimAccountUsage(userId, past)
  } catch (error) { failed = error ?? new Error('usage days not written') }
  // Sharing may have been turned off, or the account deleted, and the rows with it, while this write was under way. A write that
  // failed may have written a part.
  if (!(await stillFrom(userId, from))) {
    await deleteAccountUsage(userId)
    if (!failed) return { accepted: false, reason: 'CHOICE_CHANGED', ...await productUsageChoice(userId) }
  }
  if (failed) throw failed
  return { accepted: true, from: dayName(from), taken: kept.map(({ day }) => day) }
}

/** Whether the account is there, shares, and still counts from [from]: off and on again gives it another day. */
async function stillFrom(userId: string, from: Date): Promise<boolean> {
  return (await accountUsageFrom(userId))?.getTime() === from.getTime()
}

/** The first day whose rows an account may have now; null for one that is gone, has sharing off or has not started. */
export async function accountUsageFrom(userId: string): Promise<Date | null> {
  const [saved, user] = await Promise.all([
    prisma.productUsagePreference.findUnique({ where: { userId }, select: { enabled: true, accountUsageFrom: true } }),
    prisma.user.findUnique({ where: { id: userId }, select: { id: true } }),
  ])
  return user && saved?.enabled ? saved.accountUsageFrom : null
}

/** The account's start day. One that never had any starts today: its computers count nothing before they are told. One whose day was
 *  cleared (sharing turned off, or its rows erased) starts on the next whole UTC day, so what a computer still holds of today stays
 *  out. Null when the choice changed meanwhile. */
async function startDay(userId: string, revision: number, now: Date): Promise<Date | null> {
  const where = { userId }
  const saved = await prisma.productUsagePreference.findUnique({ where, select: { accountUsageFrom: true } })
  if (saved?.accountUsageFrom) return saved.accountUsageFrom
  const made = await saveChoice(async tx => {
    if (!(await tx.user.findUnique({ where: { id: userId }, select: { id: true } }))) return null
    const row = await tx.productUsagePreference.findUnique({ where })
    if (row && (!row.enabled || row.revision !== revision)) return null
    if (row?.accountUsageFrom) return row.accountUsageFrom
    // Cleared is stored as null; never set is not stored.
    const cleared = row && !(await tx.productUsagePreference.findFirst({ where: { userId, accountUsageFrom: { isSet: false } }, select: { id: true } }))
    const from = new Date((Math.floor(now.getTime() / DAY) + (cleared ? 1 : 0)) * DAY)
    // An account that never chose has no row; revision 0 is what it is told it has (productUsageChoice).
    if (row) await tx.productUsagePreference.update({ where, data: { accountUsageFrom: from } })
    else await tx.productUsagePreference.create({ data: { userId, enabled: true, revision, accountUsageFrom: from } })
    return from
  })
  // Deleted while this was being saved: its own cleaning up did not see it.
  if (made && !(await prisma.user.findUnique({ where: { id: userId }, select: { id: true } }))) {
    await deleteGoneAccountUsage(userId)
    return null
  }
  return made
}

/** [days] without what is past a row's or an account's limit, as read now: the dials' ids are the sender's own. The write holds a
 *  row's limits itself; [past]: the account's, to look at again after it, when other sends may have passed them at the same moment. */
async function withRoom(userId: string, computer: string, days: AccountUsageDay[]) {
  const [records, held, rows] = await Promise.all([
    prisma.accountUsageDial.findMany({ where: { userId }, orderBy: BY_DIAL, select: { dial: true }, take: DIALS_AN_ACCOUNT }),
    prisma.$runCommandRaw({ count: 'account_usage_days', query: { userId }, limit: ROWS_AN_ACCOUNT }) as Promise<unknown> as Promise<{ n: number }>,
    Promise.all(days.map(({ day }) => prisma.accountUsageDay.findUnique({ where: { dayUtc_userId_computer: { dayUtc: new Date(day), userId, computer } }, select: { dials: true, agents: true } }))),
  ])
  const known = new Set(records.map(({ dial }) => dial))
  const past = {
    // Computers and days bound the new rows; half full is far from the limit.
    ...rows.includes(null) && held.n > ROWS_AN_ACCOUNT / 2 ? { days: ROWS_AN_ACCOUNT } : {},
    ...days.some(({ dials }) => Object.keys(dials).some(id => !known.has(id))) ? { dials: DIALS_AN_ACCOUNT } : {},
  }
  let room = ROWS_AN_ACCOUNT - held.n
  const kept = days.flatMap((day, i) => {
    if (!rows[i] && room-- <= 0) return []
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
    return [{ ...day, dials: Object.fromEntries(dials), agents }]
  })
  return { kept, past }
}

/** What is kept about one person, for that person: their rows as they are. */
export async function accountUsageOf(userId: string) {
  const [days, dials] = await Promise.all([
    prisma.accountUsageDay.findMany({ where: { userId }, orderBy: [{ userId: 'desc' }, { dayUtc: 'desc' }], take: OWN_ROWS + 1 }),
    prisma.accountUsageDial.findMany({ where: { userId }, orderBy: BY_DIAL, take: DIALS_AN_ACCOUNT }),
  ])
  return {
    // More are kept than are shown here.
    more: days.length > OWN_ROWS,
    days: days.slice(0, OWN_ROWS).map(({ computer, dayUtc, system, cli, turns, dials, agents, others }) =>
      ({ day: dayName(dayUtc), computer, system, cli, turns, dials, agents, ...others !== null && { others } })),
    dials: dials.map(({ dial, board, firstDay, lastDay, earlier }) => ({ dial, board, firstDay: dayName(firstDay), lastDay: dayName(lastDay), earlier })),
  }
}
