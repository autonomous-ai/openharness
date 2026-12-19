/**
 * What usage readings say of the accounts. Pure: the same readings give every computer the same answer, whichever it heard
 * first.
 */
import type { AccountEngine, Cooldown, UsageWindow } from './types.js'

/** How long a limit that names no reset is taken to last. */
const NO_RESET_MS = 5 * 60 * 60_000

type WindowName = Pick<UsageWindow, 'window' | 'model'>
const named = ({ window, model }: WindowName): WindowName => ({ window, ...(model === undefined ? {} : { model }) })

/** The limits a reading of the account [key] shows, and the windows it shows room in, with when it did. A spent window
 *  whose reset has passed says neither: nothing has been read since. */
export function fromReading(engine: AccountEngine, key: string, windows: readonly UsageWindow[], now: number):
  { cool: Cooldown[]; room: (WindowName & { at: number })[] } {
  const cool: Cooldown[] = [], room: (WindowName & { at: number })[] = []
  for (const read of windows) {
    if (read.usedPercent < 100) { room.push({ ...named(read), at: read.at }); continue }
    const until = read.resetsAt ?? read.at + NO_RESET_MS
    if (until > now) cool.push({ engine, key, ...named(read), until, hitAt: read.at })
  }
  return { cool, room }
}

/** Of several computers' readings of one account, each window's newest. Two of the same moment: the fuller, then the later
 *  reset, so that all of them show the same one. */
export function newest(readings: readonly (readonly UsageWindow[])[]): UsageWindow[] {
  const byWindow = new Map<string, UsageWindow>()
  for (const read of readings.flat()) {
    const name = JSON.stringify([read.window, read.model]), other = byWindow.get(name)
    if (!other || later(read, other)) byWindow.set(name, read)
  }
  return [...byWindow.values()].sort((a, b) => order(a) - order(b) || (a.model ?? '').localeCompare(b.model ?? '', 'en'))
}

const later = (a: UsageWindow, b: UsageWindow): boolean =>
  (a.at - b.at || a.usedPercent - b.usedPercent || (a.resetsAt ?? 0) - (b.resetsAt ?? 0)) > 0
const order = ({ window }: UsageWindow): number => ['five_hour', 'seven_day', 'model'].indexOf(window)
