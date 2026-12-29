import type { Redis } from 'ioredis'
import { SLOT_LEASE_MS, type VoiceSlotStore } from './voiceSlots.js'

// An account's running ones: a sorted set of ids by when each lease ends, on Redis's own clock, as pods' clocks differ.
// The expired are dropped before counting, and the key ends with its last lease. ARGV: id, lease in ms, limit ('' for
// none: a renewal, which puts back an id that expired while its owner lives). A single EVAL, so two pods never both take
// the last slot.
const HOLD_SCRIPT = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
local limit = tonumber(ARGV[3])
if limit and redis.call('ZCARD', KEYS[1]) >= limit then return 0 end
redis.call('ZADD', KEYS[1], now + ARGV[2], ARGV[1])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1`

export const voiceSlotsKey = (userId: string): string => `voice:slots:${userId}`

/** The shared store for lib/voiceSlots.ts over a Redis connection. */
export function redisVoiceSlots(redis: Pick<Redis, 'eval' | 'zrem'>): VoiceSlotStore {
  return {
    hold: async (userId, id, limit) =>
      await redis.eval(HOLD_SCRIPT, 1, voiceSlotsKey(userId), id, SLOT_LEASE_MS, limit ?? '') === 1,
    drop: (userId, id) => redis.zrem(voiceSlotsKey(userId), id),
  }
}
