import { setTimeout as delay } from 'node:timers/promises'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma.js'

/**
 * A choice a person saves is written as one transaction: it is saved whole within Prisma's 5 s, or not at all. Two saves at the
 * same moment both succeed: MongoDB gives up one that meets another (P2034, its transaction is ended, or an error it labels
 * transient), and it runs again. An upsert that lost a first write (P2002) runs once more and finds the row; a second P2002 is
 * about another row, the caller's to answer.
 */
export async function saveChoice<T>(save: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1, raced = false; ; attempt++) {
    try { return await prisma.$transaction(save) } catch (error) {
      const { code, message = '' } = (error ?? {}) as { code?: string; message?: string }
      const met = code === 'P2034' || /has been aborted|TransientTransactionError/.test(message)
      if (attempt >= 10 || !(met || (code === 'P2002' && !raced))) throw error
      raced ||= code === 'P2002'
      await delay(Math.random() * 20 * attempt)
    }
  }
}

/** For a save that may run again: whether its row was taken back since the first run read it. That came later, and stands. */
export function takenBack(): (row: { revokedAt: Date | null } | null) => boolean {
  let first: number | undefined
  return (row) => {
    const at = row?.revokedAt?.getTime() ?? 0
    first ??= at
    return at !== first && at !== 0
  }
}
