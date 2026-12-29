import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RECEIPT_SWEEP, sweepMidnightReceipts } from './productUsageReceiptSweep.js'

// The pass's pauses move this clock instead of waiting, so its own pace is what is measured.
const clock = vi.hoisted(() => ({ at: 0 }))
vi.mock('node:timers/promises', () => ({ setTimeout: async (ms: number) => { clock.at += ms } }))
const now = () => new Date(clock.at)
beforeEach(() => { clock.at = Date.parse('2026-12-28T03:00:00Z') })

/** A database holding [left] receipts: a find answers up to its limit of them, a delete removes the ids it names. Every
 *  delete is recorded with when it was sent. */
function receipts(left: number) {
  const deletes: Array<{ ids: number; at: number }> = []
  const db = { $runCommandRaw: vi.fn(async (command: Record<string, unknown>) => {
    if ('find' in command) {
      return { cursor: { firstBatch: Array.from({ length: Math.min(Number(command.limit), left) }, (_, i) => ({ _id: `r${i}` })) } }
    }
    const ids = ((command.deletes as Array<{ q: { _id: { $in: string[] } } }>)[0]).q._id.$in
    deletes.push({ ids: ids.length, at: clock.at })
    left -= ids.length
    return { n: ids.length }
  }) }
  return { db: db as never, sent: db.$runCommandRaw, deletes }
}

describe('the receipt sweep\'s pass', () => {
  it('removes 30 receipts every 20 s, and leaves a slow database a minute before the next pass is due', async () => {
    const { db, deletes } = receipts(100_000), started = clock.at
    expect(await sweepMidnightReceipts(db, now)).toEqual({ removed: 390, done: false })
    expect(deletes).toEqual(Array.from({ length: 13 }, (_, i) => ({ ids: 30, at: started + i * 20_000 })))
    expect(RECEIPT_SWEEP.everyMs - (clock.at - started)).toBeGreaterThanOrEqual(60_000)
  })

  it('can remove over 100,000 receipts in the 23 hours a day leaves it', () => {
    const passes = 23 * 3_600_000 / RECEIPT_SWEEP.everyMs
    expect(passes * RECEIPT_SWEEP.chunks * RECEIPT_SWEEP.chunk).toBeGreaterThan(100_000)
  })

  it('sends nothing in the first hour of a UTC day, and is not done', async () => {
    const { db, sent } = receipts(0)
    clock.at = Date.parse('2026-12-28T00:59:59.999Z')
    expect(await sweepMidnightReceipts(db, now)).toEqual({ removed: 0, done: false })
    expect(sent).not.toHaveBeenCalled()
    clock.at = Date.parse('2026-12-28T01:00:00Z')
    expect(await sweepMidnightReceipts(db, now)).toEqual({ removed: 0, done: true })
  })

  it('ends when the UTC day turns under it, and is not done', async () => {
    const { db, deletes } = receipts(100)
    clock.at = Date.parse('2026-12-28T23:59:30Z')
    // At :30 and :50; the third would be 10 s into the next day.
    expect(await sweepMidnightReceipts(db, now)).toEqual({ removed: 60, done: false })
    expect(deletes.at(-1)!.at).toBe(Date.parse('2026-12-28T23:59:50Z'))
  })

  it('ends at a chunk that is not full: nothing more is waiting', async () => {
    const { db, deletes } = receipts(35), started = clock.at
    expect(await sweepMidnightReceipts(db, now)).toEqual({ removed: 35, done: true })
    expect(deletes.map(d => d.ids)).toEqual([30, 5])
    expect(clock.at - started).toBe(20_000)
  })
})
