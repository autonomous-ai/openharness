import type { PrismaClient } from '@prisma/client'
import { logger } from '../utils/logger.js'
import { accountUsageFrom } from './accountUsage.js'
import { deleteAccountUsage } from './accountUsageRows.js'

/**
 * The last guard of a dial's use by account: once a day it looks at every account with a row or a record, and removes what that
 * account may not have: all of it when it is gone or has sharing off, and what is from before its start day, which off and on again
 * or a deletion moves. Those remove the rows themselves; this is for one a crash or a lost connection cut short, or an older
 * backend's off. A few accounts a minute, and none near the turn of the UTC day.
 */
const DAY = 86_400_000
/** 40 a minute, and an account is looked at once for its rows and once for its records: over 27,000 accounts in the 23 hours a day
 *  leaves it. */
export const ACCOUNT_USAGE_SWEEP = { accounts: 40, everyMs: 60_000 } as const
/** Before and after the turn of the UTC day. */
const QUIET_MS = 30 * 60_000

const COLLECTIONS = ['account_usage_days', 'account_usage_dials'] as const
/** rows: how many each collection holds, with the walk's last step. */
export interface SweepStep { accounts: number; removed: number; done: boolean; rows?: Record<string, number> }

/** The next account after [after] in a collection: one key of its index by account. */
async function nextAccount(db: PrismaClient, collection: typeof COLLECTIONS[number], after: string): Promise<string | null> {
  const where = { userId: { gt: after } }, select = { userId: true }
  const row = collection === 'account_usage_days'
    ? await db.accountUsageDay.findFirst({ where, orderBy: [{ userId: 'asc' }, { dayUtc: 'asc' }], select })
    : await db.accountUsageDial.findFirst({ where, orderBy: [{ userId: 'asc' }, { dial: 'asc' }], select })
  return row?.userId ?? null
}

/** One walk over every account; each call takes at most [accounts] of them and goes on where the last one ended. */
export function accountUsagePass(db: PrismaClient, accounts: number): () => Promise<SweepStep> {
  let collection = 0, after = ''
  return async () => {
    let seen = 0, removed = 0
    while (seen < accounts && collection < COLLECTIONS.length) {
      const userId = await nextAccount(db, COLLECTIONS[collection]!, after)
      if (userId === null) { collection++; after = ''; continue }
      seen++
      removed += await deleteAccountUsage(userId, await accountUsageFrom(userId) ?? undefined)
      after = userId
    }
    if (collection < COLLECTIONS.length) return { accounts: seen, removed, done: false }
    // The collection's own count: no row is read for it.
    const rows = await Promise.all(COLLECTIONS.map(async name => [name, (await db.$runCommandRaw({ count: name }) as { n: number }).n] as const))
    return { accounts: seen, removed, done: true, rows: Object.fromEntries(rows) }
  }
}

/** Runs one pass each UTC day in the singleton worker, a step every [everyMs]. Answers its stop. */
export function startAccountUsageSweep(db: PrismaClient, settings: Partial<{ accounts: number; everyMs: number; now: () => number;
  pass: typeof accountUsagePass; log: Pick<typeof logger, 'info' | 'error'> }> = {}): () => void {
  const { accounts, everyMs, now, pass, log } = { ...ACCOUNT_USAGE_SWEEP, now: Date.now, pass: accountUsagePass, log: logger, ...settings }
  let day = -1, waited = -1, step: (() => Promise<SweepStep>) | null = null, running = false, accountsSeen = 0, removed = 0
  const run = async () => {
    const at = now(), today = Math.floor(at / DAY), into = at % DAY
    if (into < QUIET_MS || into >= DAY - QUIET_MS) return
    if (running) {
      if (today !== day && today !== waited) log.error('[account-usage] the daily pass still waits for the database on a step of an earlier day: until it answers, rows of an account deleted or turned off during a crash stay. Restart the worker')
      waited = today
      return
    }
    if (today !== day) {
      // The walk goes on where it was, so no account is left out for good.
      if (step) log.error('[account-usage] the daily pass did not end in a day: rows of accounts with sharing off may still wait for it. Raise ACCOUNT_USAGE_SWEEP.accounts')
      else { step = pass(db, accounts); accountsSeen = 0; removed = 0 }
      day = today
    }
    if (!step) return
    running = true
    try {
      const taken = await step()
      accountsSeen += taken.accounts
      removed += taken.removed
      if (taken.done) {
        step = null
        if (accountsSeen) log.info('[account-usage] daily pass: accounts looked at, rows and records removed as not theirs to have, and those kept', { accounts: accountsSeen, removed, ...taken.rows })
      }
    } catch {
      log.error('[account-usage] the daily pass failed and tries again in a minute: until it runs, rows of an account deleted or turned off during a crash stay')
    } finally { running = false }
  }
  const timer = setInterval(() => void run(), everyMs)
  timer.unref()
  return () => clearInterval(timer)
}
