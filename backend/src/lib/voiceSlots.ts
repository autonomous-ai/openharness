import { randomUUID } from 'node:crypto'
import { logger } from '../utils/logger.js'

/**
 * How many voice streams and uploads one account has running at once, counted together across every pod (#6105).
 *
 * Each running one holds a slot in a store shared through Redis, on a lease it renews while it runs, so a pod that dies
 * gives its slots back by itself. The server attaches that store at startup (`useSharedVoiceSlots`). Without it (tests,
 * scripts), and while it fails, only this process's own count holds: a Redis outage must neither refuse everyone nor
 * lift the limit.
 */

export const MAX_VOICE_SLOTS = 10
/** How long a slot outlives its last renewal. */
export const SLOT_LEASE_MS = 30_000
/** Two renewals can fail before a running one's slot is lost, and the next puts it back. */
const SLOT_RENEW_MS = 10_000

export interface VoiceSlotStore {
  /** Puts [id] among the account's running ones for SLOT_LEASE_MS, or extends it. With a [limit], only while fewer than
   *  that run: false when not. */
  hold(userId: string, id: string, limit?: number): Promise<boolean>
  drop(userId: string, id: string): Promise<unknown>
}

let store: VoiceSlotStore | null = null
let failing = false
/** What runs in this process, by account: kept whatever the store does, so it is right the moment the store fails. */
const running = new Map<string, number>()

export function useSharedVoiceSlots(shared: VoiceSlotStore | null): void {
  store = shared
  failing = false
}

/** The store's answer, or null when there is none or it failed. Never throws. */
async function ask<T>(question: (store: VoiceSlotStore) => Promise<T>): Promise<T | null> {
  if (!store) return null
  try {
    const answer = await question(store)
    if (failing) {
      failing = false
      logger.info('[voice-slots] shared voice slots are back')
    }
    return answer
  } catch (err) {
    if (!failing) {
      failing = true
      logger.warn('[voice-slots] shared voice slots unavailable; counting per process', { error: err instanceof Error ? err.message : String(err) })
    }
    return null
  }
}

/** A slot for one stream or upload of the account, given back by calling the answer (once or more), or null when it has
 *  MAX_VOICE_SLOTS running. */
export const takeVoiceSlot = (userId: string): Promise<(() => void) | null> => takeSlot(userId, MAX_VOICE_SLOTS)

/** A slot among [max] of [account]'s: voice's by the bare user id, and other work of a person's counted apart from it under
 *  a name of its own before the id (Chief's, lib/chiefLimits.ts). */
export async function takeSlot(account: string, max: number): Promise<(() => void) | null> {
  const here = running.get(account) ?? 0
  if (here >= max) return null
  // Counted before the store is asked, so takes at the same moment see each other.
  running.set(account, here + 1)
  const uncount = () => {
    const left = running.get(account)! - 1
    if (left) running.set(account, left)
    else running.delete(account)
  }
  const id = randomUUID()
  if (await ask((s) => s.hold(account, id, max)) === false) {
    uncount()
    return null
  }
  const renewal = setInterval(() => void ask((s) => s.hold(account, id)), SLOT_RENEW_MS).unref()
  let released = false
  return () => {
    if (released) return
    released = true
    clearInterval(renewal)
    uncount()
    void ask((s) => s.drop(account, id))
  }
}
