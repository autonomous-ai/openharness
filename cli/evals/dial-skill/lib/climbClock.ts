// The climb's calendar. Vietnam time is UTC+7 with no daylight saving, so every rule here is plain arithmetic on
// UTC milliseconds.

export interface Clock {
  now(): Date
  sleepUntil(at: Date): Promise<void>
}

const HOUR_MS = 3600_000
const DAY_MS = 24 * HOUR_MS
const VN_OFFSET_MS = 7 * HOUR_MS
// setTimeout fires at once for a delay past a signed 32-bit int, so a long sleep goes in steps.
const MAX_TIMEOUT_MS = 2 ** 31 - 1

export const realClock: Clock = {
  now: () => new Date(),
  async sleepUntil(at) {
    for (let left = at.getTime() - Date.now(); left > 0; left = at.getTime() - Date.now()) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(left, MAX_TIMEOUT_MS)))
    }
  },
}

// Vietnam wall time, read with the UTC getters.
const vn = (t: Date): Date => new Date(t.getTime() + VN_OFFSET_MS)
const isWeekend = (t: Date): boolean => {
  const day = vn(t).getUTCDay()
  return day === 0 || day === 6
}

// A day runs from 07:00 to 07:00 Vietnam time, which is 00:00 to 00:00 UTC, so the day is the UTC date. A night's
// work then falls in one day and spends one quota.
export function climbDay(t: Date): string {
  return t.toISOString().slice(0, 10)
}

export function nextDayStart(t: Date): Date {
  return new Date((Math.floor(t.getTime() / DAY_MS) + 1) * DAY_MS)
}

export function inWindow(t: Date): boolean {
  const hour = vn(t).getUTCHours()
  return isWeekend(t) || hour >= 18 || hour < 7
}

export function windowEnd(t: Date): Date {
  if (!inWindow(t)) return t
  let end = nextDayStart(t)
  while (isWeekend(end)) end = nextDayStart(end)
  return end
}

export function nextWindowStart(t: Date): Date {
  if (inWindow(t)) return t
  // Outside the window is a weekday between 07:00 and 18:00 Vietnam time, so it opens at 18:00 the same day.
  return new Date(nextDayStart(t).getTime() - DAY_MS + 11 * HOUR_MS)
}

export const LIMIT_WAIT_MS = 12 * HOUR_MS

export function resumeAfterLimit(t: Date): Date {
  return nextWindowStart(new Date(t.getTime() + LIMIT_WAIT_MS))
}
