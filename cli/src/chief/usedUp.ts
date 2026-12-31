/**
 * The day's allowance is used up, of the model or of the voice (devices/harness-pro/docs/chief.md, "Behind the sign-in"): Chief says so at once, and from when it can answer,
 * and asks for nothing until then. On 2026-12-31 it asked every ten seconds, and they heard that it had no connection. The allowance is new at midnight UTC, which is one hour of
 * the day on this computer: that is why the sentence can be kept as a sound (cable/chiefKept.ts), as the voice may be used up as well. This file loads nothing.
 */
type Tongue = 'en' | 'vi'
const DAY_MS = 86_400_000, NEAR_MS = 5 * 60_000
/** A shorter wait is a busy moment, which is tried again. */
const LEAST_MS = 10 * 60_000

/** Until when an answer of that status with that `retry-after` (seconds, or a date) says that all is used up: a day ahead at most. Undefined: it does not. */
export function usedUntil(status: number, retryAfter: string | null | undefined, now = Date.now()): number | undefined {
  if (status !== 429 || !retryAfter?.trim()) return undefined
  const seconds = Number(retryAfter), ms = Number.isNaN(seconds) ? Date.parse(retryAfter) - now : seconds * 1_000
  return ms >= LEAST_MS ? now + Math.min(ms, DAY_MS) : undefined
}

/** That it is used up. [until]: from when it can answer, said where that is midnight UTC: no other hour has a sound that is kept. [isUnsent]: they gave an order. */
export function usedUpSaid(tongue: Tongue, { until, isUnsent = false }: { until?: number; isUnsent?: boolean } = {}): string {
  const at = midnightSaid(until, tongue)
  return tongue === 'vi'
    ? `[sorry] ${isUnsent ? 'Chưa gửi được. [concerned] ' : ''}Hôm nay Chief dùng hết hạn mức rồi. ${at ? `Tới ${at} mới trả lời tiếp được.` : 'Có lại là báo ngay nhé.'}`
    : `[sorry] ${isUnsent ? 'That is not sent. ' : ''}I've used up my limit for today. ${at ? `I can answer again at ${at}.` : "I'll tell you when I'm back."}`
}

/** That Chief cannot hear them for the rest of the day: their day of listening is used up, and the microphone opens for nothing until then. */
export function listenedOutSaid(tongue: Tongue, until?: number): string {
  const at = midnightSaid(until, tongue)
  return tongue === 'vi' ? `[sorry] Hôm nay Chief dùng hết giờ nghe rồi.${at ? ` Tới ${at} mới nghe tiếp được.` : ''}` : `[sorry] I've used up my listening time for today.${at ? ` I can hear you again at ${at}.` : ''}`
}

/** All that it may say of that on this computer, as `usedUpTexts`. */
export const listenedOutTexts = (tongue: Tongue, now = Date.now()): string[] => [Math.ceil(now / DAY_MS) * DAY_MS, undefined].map((until) => listenedOutSaid(tongue, until))

/** All that it may say on this computer. The next midnight, and no other: a place has had other hours. */
export const usedUpTexts = (tongue: Tongue, now = Date.now()): string[] => [Math.ceil(now / DAY_MS) * DAY_MS, undefined].flatMap((until) => [false, true].map((isUnsent) => usedUpSaid(tongue, { until, isUnsent })))

/** The hour of [until] where that is midnight UTC. */
function midnightSaid(until: number | undefined, tongue: Tongue): string | undefined {
  const midnight = until === undefined ? undefined : Math.round(until / DAY_MS) * DAY_MS
  return midnight !== undefined && Math.abs(until! - midnight) <= NEAR_MS ? hourSaid(new Date(midnight), tongue) : undefined
}

/** "7 in the morning": as true before midnight as after it, so with no "tomorrow". */
function hourSaid(at: Date, tongue: Tongue): string {
  const hour = at.getHours(), minutes = at.getMinutes(), past = minutes ? String(minutes).padStart(2, '0') : ''
  if (hour === 0 && !past) return tongue === 'vi' ? 'nửa đêm' : 'midnight'
  if (hour === 12 && !past) return tongue === 'vi' ? '12 giờ trưa' : 'noon'
  const its = hour % 12 || 12
  return tongue === 'vi' ? `${its} giờ${past && ` ${past}`} ${hour < 11 ? 'sáng' : hour < 13 ? 'trưa' : hour < 18 ? 'chiều' : 'tối'}` : `${its}${past && `:${past}`} in the ${hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}`
}
