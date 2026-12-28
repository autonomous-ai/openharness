import type { PrismaClient } from '@prisma/client'
import type { AccountUsageDay } from '../types/dialUsage.js'
import { logger } from '../utils/logger.js'
import { ensureIndex } from './db/indexes.js'
import { prisma } from './prisma.js'

/** The stored rows of a dial's use by account (#6375): their expiry, one write and every removal. What may be written is
 *  accountUsage.ts's to say. */
const DAY = 86_400_000
const ROW_DAYS = 70
/** After the last day a dial was connected. */
const DIAL_DAYS = 396
/** A write that reaches the database later than this is refused there: it was told to have failed long before, and sharing may have
 *  been turned off and the rows deleted since. */
const LATE_MS = 10_000

const date = (ms: number) => ({ $date: new Date(ms).toISOString() })
/** Spread over a day, so no midnight removes every computer's rows at once. */
const spread = () => Math.floor(Math.random() * DAY)

/** Made before the schema push (lib/db/schemaRelease.ts), so the push finds the expiry indexes with their expiry and keeps them. The
 *  others too: a push may be declined, and without them a write could make a second row and a deletion would read every one. */
export async function ensureAccountUsageIndexes(db: PrismaClient): Promise<void> {
  await ensureIndex(db, 'account_usage_days', { key: { dayUtc: 1, userId: 1, computer: 1 }, name: 'account_usage_days_dayUtc_userId_computer_key', unique: true })
  await ensureIndex(db, 'account_usage_days', { key: { userId: 1, dayUtc: 1 }, name: 'account_usage_days_userId_dayUtc_idx' })
  await ensureIndex(db, 'account_usage_dials', { key: { userId: 1, dial: 1 }, name: 'account_usage_dials_userId_dial_key', unique: true })
  for (const collection of ['account_usage_days', 'account_usage_dials']) {
    await ensureIndex(db, collection, { key: { expiresAt: 1 }, name: 'account_usage_expiry', expireAfterSeconds: 0 })
  }
}

/** Removes an account's rows and records, or only those from before [before]. How many went. */
export async function deleteAccountUsage(userId: string, before?: Date): Promise<number> {
  const old = before && { lt: before }
  const gone = await Promise.all([
    prisma.accountUsageDay.deleteMany({ where: { userId, dayUtc: old } }), prisma.accountUsageDial.deleteMany({ where: { userId, firstDay: old } })])
  return gone[0].count + gone[1].count
}

/** Once the account itself is deleted, never before or with it: a send under way sees it gone, or has ended and is removed here.
 *  A failure does not undo the account's deletion; the daily pass removes what is left. */
export async function deleteGoneAccountUsage(userId: string): Promise<void> {
  try { await deleteAccountUsage(userId) } catch {
    logger.error('[account-usage] rows of a deleted account were not removed; the daily pass removes them (lib/accountUsageSweep.ts)')
  }
}

/** Deletes them with sharing left on: the next counts start on a new day, so what a computer still holds stays out. */
export async function eraseAccountUsage(userId: string): Promise<void> {
  await prisma.productUsagePreference.updateMany({ where: { userId }, data: { accountUsageFrom: null } })
  await deleteAccountUsage(userId)
}

/** Each engine and app with its number, as `engine.app`. */
export const agentPairs = (agents: AccountUsageDay['agents']): Array<[string, number]> =>
  Object.entries(agents).flatMap(([engine, apps]) => Object.entries(apps).map(([app, n]): [string, number] => [`${engine}.${app}`, n]))

const larger = (field: string, value: number) => ({ $max: [`$${field}`, value] })

/** Writes [days] of one computer, each number the larger of the stored one and its own: a day sent twice or out of order changes
 *  nothing. The dials' records go first. */
export async function writeAccountDays(userId: string, computer: string, days: AccountUsageDay[]): Promise<void> {
  // Too late, the database divides by zero: the one way an upsert can refuse by the time.
  const inTime = { $divide: [0, { $cond: [{ $lt: ['$$NOW', date(Date.now() + LATE_MS)] }, 1, 0] }] }
  const dials = days.flatMap(({ day, dials }) => Object.entries(dials).filter(([, dial]) => dial.counts.connected)
    .map(([id, dial]) => {
      const at = Date.parse(day)
      return { q: { userId, dial: id }, upsert: true, u: [{ $set: {
        board: dial.board, firstDay: { $min: ['$firstDay', date(at)] }, lastDay: { $max: ['$lastDay', date(at)] },
        earlier: dial.earlier ? true : { $ifNull: ['$earlier', false] },
        expiresAt: { $add: [{ $max: ['$expiresAt', date(at + DIAL_DAYS * DAY + spread())] }, inTime] },
      } }] }
    }))
  const rows = days.map(({ day, system, cli, turns, dials, agents }) => {
    const at = Date.parse(day)
    return { q: { dayUtc: date(at), userId, computer }, upsert: true, u: [
      { $set: { dials: { $ifNull: ['$dials', {}] }, agents: { $ifNull: ['$agents', {}] } } },
      { $set: {
        system, cli, turns: larger('turns', turns),
        ...Object.fromEntries(agentPairs(agents).map(([pair, n]) => [`agents.${pair}`, larger(`agents.${pair}`, n)])),
        ...Object.fromEntries(Object.entries(dials).flatMap(([id, dial]) => [
          [`dials.${id}.board`, dial.board], [`dials.${id}.firmware`, dial.firmware],
          ...Object.entries(dial.counts).map(([name, n]) => [`dials.${id}.${name}`, larger(`dials.${id}.${name}`, n)])])),
        expiresAt: { $add: [{ $ifNull: ['$expiresAt', date(at + ROW_DAYS * DAY + spread())] }, inTime] },
      } }] }
  })
  if (dials.length) await update('account_usage_dials', dials)
  if (rows.length) await update('account_usage_days', rows)
}

async function update(collection: string, updates: unknown[]): Promise<void> {
  const run = async () => await prisma.$runCommandRaw({ update: collection, updates, maxTimeMS: 5_000 } as never) as
    { ok?: number; writeErrors?: Array<{ code?: number }>; writeConcernError?: unknown }
  let answer = await run()
  // The same computer's other send made a row first: now there is one to add to. Running every update again changes nothing.
  if (answer.writeErrors?.[0]?.code === 11000) answer = await run()
  if (answer.ok !== 1 || answer.writeErrors?.length || answer.writeConcernError) throw new Error('usage days not written')
}
