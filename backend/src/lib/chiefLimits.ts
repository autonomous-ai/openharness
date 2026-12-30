import { pub } from './bus.js'
import { takeSlot } from './voiceSlots.js'
import { logger } from '../utils/logger.js'

/**
 * What one person's Chief may ask of its relay (lib/chiefRelay.ts): the GPUs are everyone's, and speech is paid by the
 * letter. Counted together by every pod: what runs at once on the leases voice has (lib/voiceSlots.ts), what a day used in
 * Redis, by UTC day. A day's count that cannot be read lets nothing through: Chief's tokens are in the same Redis, so there
 * is no outage in which refusing here is what stops Chief.
 */

/** Think asks up to 24 things at once, three of each agent that stops, and Talk its answer and the one word or two it needs for that,
 *  whose person is waiting: they always have room beside a Think that is full. */
export const MODEL_AT_ONCE = 32
/** A computer says one thing at a time: four computers. */
export const SPEECH_AT_ONCE = 4
/**
 * Twice what a hundred busy agents take, a day of ten hours: 30,000 times one of them stops, looked at three times with 8,000
 * tokens, and Think's own conversation of 75,000 sent again 3,000 times. What the relay had read before counts a tenth, when
 * it says so (`tokensOf`).
 */
export const TOKENS_A_DAY = 2_000_000_000
/** Two sentences are about 200 letters: five hundred answers. */
export const CHARACTERS_A_DAY = 100_000

export const takeModelSlot = (userId: string): Promise<(() => void) | null> => takeSlot(`chief-model:${userId}`, MODEL_AT_ONCE)
export const takeSpeechSlot = (userId: string): Promise<(() => void) | null> => takeSlot(`chief-speech:${userId}`, SPEECH_AT_ONCE)

const DAY_MS = 24 * 60 * 60_000
/** Past the end of its day by one, for an answer that runs over midnight. */
const KEPT_MS = 2 * DAY_MS

// What does not fit is refused and not counted, in one step, so two pods never both take the last of a day.
const TAKE_SCRIPT = `
if tonumber(redis.call('GET', KEYS[1]) or '0') + tonumber(ARGV[1]) > tonumber(ARGV[2]) then return 0 end
if redis.call('INCRBY', KEYS[1], ARGV[1]) == tonumber(ARGV[1]) then redis.call('PEXPIRE', KEYS[1], ARGV[3]) end
return 1`

/**
 * Takes [amount] of the person's day, or null when that would pass [limit]. The answer puts right what was taken, once
 * what was really used is known; never called, what was taken stands.
 */
export async function takeToday(
  what: 'tokens' | 'characters', userId: string, amount: number, limit: number, now = Date.now(),
): Promise<((used: number) => Promise<void>) | null> {
  const key = `chief:${what}:${userId}:${Math.floor(now / DAY_MS)}`
  if (await pub.eval(TAKE_SCRIPT, 1, key, amount, limit, KEPT_MS) !== 1) return null
  return async (used) => {
    try {
      await pub.incrby(key, used - amount)
    } catch (err) {
      logger.warn('chief: a day\'s count was not put right', { user: userId, what, error: err instanceof Error ? err.name : 'unknown' })
    }
  }
}

/** Seconds until a day's counts start again, for Retry-After. */
export const secondsLeftToday = (now = Date.now()): number => Math.ceil((DAY_MS - now % DAY_MS) / 1000)

/** What the requests this process has in hand came to, or go on as where that is more; they take twice that in memory (routes/chief.ts `written`). It also
 *  carries people's terminals: past this, one more waits at its own computer. */
const HELD_MAX_BYTES = 256 * 1024 * 1024
/** Of it one person's: four of the longest requests. Think, Talk and 24 looks at once come to 3 MB. */
const HELD_A_PERSON_BYTES = 16 * 1024 * 1024
let held = 0
const heldBy = new Map<string, number>()

export interface Room {
  /** Whether [bytes] more would have room now. */
  fits(bytes: number): boolean
  /** Takes room for what came of the request, or tells that there is none. */
  take(bytes: number): boolean
  /** Takes what is missing for all of it to be [bytes], as [take] does. */
  reach(bytes: number): boolean
  /** Gives back all of it. */
  letGo(): void
}

/** One request's room in this process, taken as its bytes come: what a caller only says is coming takes none. */
export function openRoom(userId: string): Room {
  let mine = 0
  const fits = (bytes: number): boolean => held + bytes <= HELD_MAX_BYTES && (heldBy.get(userId) ?? 0) + bytes <= HELD_A_PERSON_BYTES
  const add = (bytes: number): void => {
    mine += bytes
    held += bytes
    const theirs = (heldBy.get(userId) ?? 0) + bytes
    if (theirs > 0) heldBy.set(userId, theirs)
    else heldBy.delete(userId)
  }
  const take = (bytes: number): boolean => {
    if (!fits(bytes)) return false
    add(bytes)
    return true
  }
  return {
    fits, take,
    reach: (bytes) => bytes <= mine || take(bytes - mine),
    letGo: () => add(-mine),
  }
}
