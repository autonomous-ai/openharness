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

// 07:00 Vietnam time is 00:00 UTC.
export function nextDayStart(t: Date): Date {
  return new Date((Math.floor(t.getTime() / DAY_MS) + 1) * DAY_MS)
}

/** When passes may run, a climb flow's `climb.window`: at any hour, or at night, 18:00 to 07:00 Vietnam time on
 *  weekdays and any hour at weekends. */
export type RunWindow = 'any' | 'night'

export function inWindow(t: Date, window: RunWindow): boolean {
  const hour = vn(t).getUTCHours()
  return window === 'any' || isWeekend(t) || hour >= 18 || hour < 7
}

export function nextWindowStart(t: Date, window: RunWindow): Date {
  if (inWindow(t, window)) return t
  // Outside the night window is a weekday between 07:00 and 18:00 Vietnam time, so it opens at 18:00 the same day.
  return new Date(nextDayStart(t).getTime() - DAY_MS + 11 * HOUR_MS)
}

/** When the window that holds `t` closes: the next weekday 07:00 Vietnam time for the night's, so a weekend night runs
 *  on to Monday; null for `any`, which never closes. */
export function windowEnd(t: Date, window: RunWindow): Date | null {
  if (window === 'any') return null
  let end = nextDayStart(t)
  while (isWeekend(end)) end = new Date(end.getTime() + DAY_MS)
  return end
}

/** The runner does not say when an account limit resets, so the climb tries again `hours` later, and a pass limited
 *  again waits again. */
export function resumeAfterLimit(t: Date, hours: number): Date {
  return new Date(t.getTime() + hours * HOUR_MS)
}
