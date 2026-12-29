import { setTimeout as delay } from 'node:timers/promises'
import type { PrismaClient } from '@prisma/client'
import { PRODUCT_USAGE_RECEIPT_DAYS, PRODUCT_USAGE_RECEIPT_EXPIRY_DAYS } from '../types/productUsageReceipt.js'
import { logger } from '../utils/logger.js'
import { removeChunk, startChunkSweep } from './chunkSweep.js'

/**
 * Removes, a few at a time, the usage receipts written before their expiry was spread over a day (lib/productUsage.ts). All
 * of one report day's expire at the same 00:00Z, and so many removals at one moment make the secondaries lag. The sweep
 * takes them during the day before that moment, when no report of theirs is accepted any more, and leaves the spread ones
 * to Mongo's expiry. Released on 2026-12-28 it has no work left after 2026-12-31, and goes with the first backend change of
 * January 2027 (#6269; docs/plans/2026-12-26-usage-receipts-expiry-design.md, which names the one exception: feedback sent again).
 */
const COLLECTION = 'product_usage_receipts'
const DAY = 86_400_000
/** A report accepted in its day's last moment commits a little later, and the servers' clocks differ a little. */
const SETTLED_MS = 3_600_000
/** 30 receipts every 20 s, 390 a pass: over 100,000 in the 23 hours a day leaves it. A pass waits 240 s of the 300 s until the
 *  next is due: the other 60 are for a slow database, as a pass still running then costs the next one. */
export const RECEIPT_SWEEP = { chunk: 30, chunks: 13, pauseMs: 20_000, everyMs: 300_000 } as const

export interface SweepOptions { chunk: number; chunks: number; pauseMs: number }
export interface SweepPass {
  removed: number
  /** No receipt is left that expires at a midnight still to come. */
  done: boolean
}

const startOfDay = (now: Date) => Math.floor(now.getTime() / DAY) * DAY
/** When the receipts of the report day starting at [day] expired before the spread. */
const midnightExpiry = (day: number) => day + PRODUCT_USAGE_RECEIPT_EXPIRY_DAYS * DAY
const date = (ms: number) => ({ $date: new Date(ms).toISOString() })

/** The midnight whose receipts may go now: that of the newest report day no longer accepted. Null in a day's first hour. */
function closedExpiry(now: Date): number | null {
  const today = startOfDay(now)
  return now.getTime() - today < SETTLED_MS ? null : midnightExpiry(today - PRODUCT_USAGE_RECEIPT_DAYS * DAY)
}

/** Whether a receipt expires at one of the midnights from the next one to today's reports' own: a few keys of the expiry index. */
async function midnightReceiptsLeft(db: PrismaClient, now: Date): Promise<boolean> {
  const midnights = Array.from({ length: PRODUCT_USAGE_RECEIPT_DAYS + 1 }, (_, age) => date(midnightExpiry(startOfDay(now) - age * DAY)))
  const answer = await db.$runCommandRaw({ find: COLLECTION, filter: { expiresAt: { $in: midnights } }, projection: { _id: 1 },
    hint: 'product_usage_expiry', limit: 1, singleBatch: true } as never) as { cursor: { firstBatch: unknown[] } }
  return answer.cursor.firstBatch.length > 0
}

/** One pass: at most [chunks] × [chunk] receipts, all of one midnight; it ends when the UTC day turns under it. Safe to repeat,
 *  to cut anywhere, and from two processes at once. */
export async function sweepMidnightReceipts(db: PrismaClient, now: () => Date = () => new Date(),
  { chunk, chunks, pauseMs }: SweepOptions = RECEIPT_SWEEP): Promise<SweepPass> {
  const expiry = closedExpiry(now())
  let removed = 0
  for (let i = 0; i < chunks; i++) {
    if (i) await delay(pauseMs)
    if (expiry === null || closedExpiry(now()) !== expiry) return { removed, done: false }
    const n = await removeChunk(db, { collection: COLLECTION, filter: { expiresAt: date(expiry) }, sort: { expiresAt: 1 },
      hint: 'product_usage_expiry', chunk })
    removed += n
    if (n < chunk) break
  }
  return { removed, done: !await midnightReceiptsLeft(db, now()) }
}

/** Runs a pass every [RECEIPT_SWEEP.everyMs] in the singleton worker until nothing is left to remove, then stops; a restart
 *  checks once more. */
export function startReceiptSweep(db: PrismaClient, settings: Partial<SweepOptions & { everyMs: number;
  now: () => Date; log: Pick<typeof logger, 'info' | 'warn'> }> = {}): () => void {
  const { everyMs, now, log, ...options } = { ...RECEIPT_SWEEP, now: () => new Date(), log: logger, ...settings }
  return startChunkSweep({ label: '[usage-receipts]', everyMs, log, doneMessage: 'done: no receipt left that expires at midnight',
    pass: () => sweepMidnightReceipts(db, now, options) })
}
