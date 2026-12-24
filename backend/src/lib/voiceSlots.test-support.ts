import { SLOT_LEASE_MS, type VoiceSlotStore } from './voiceSlots.js'

/** What Redis is to the voice slots (redisVoiceSlots.ts): one set of ids per account, each with its expiry, shared by
 *  every pod. `down` makes every command fail. */
export class FakeSlotStore implements VoiceSlotStore {
  down = false
  private readonly accounts = new Map<string, Map<string, number>>()

  async hold(userId: string, id: string, limit?: number): Promise<boolean> {
    if (this.down) throw new Error('redis circuit open')
    const ids = this.live(userId)
    if (limit !== undefined && ids.size >= limit) return false
    ids.set(id, Date.now() + SLOT_LEASE_MS)
    return true
  }
  async drop(userId: string, id: string): Promise<void> {
    if (this.down) throw new Error('redis circuit open')
    this.live(userId).delete(id)
  }
  held(userId: string): number { return this.live(userId).size }

  private live(userId: string): Map<string, number> {
    const ids = this.accounts.get(userId) ?? new Map<string, number>()
    this.accounts.set(userId, ids)
    for (const [id, expiry] of ids) if (expiry <= Date.now()) ids.delete(id)
    return ids
  }
}
