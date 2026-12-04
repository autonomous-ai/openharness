/**
 * The dial's and the product's usage counts of a run, whatever days it crossed: a real daemon's clock cannot be pinned,
 * so a run that passes 00:00 UTC splits its counts over two days.
 */
import { DIAL_FLAG_METRICS } from '../../src/lib/dialUsageContract.js'

const dialFlags = new Set<string>(DIAL_FLAG_METRICS)

/** Every day of [byDay] in one: counts summed, [flags] (the dial's by default) at their largest. */
export function acrossDays(byDay: Record<string, Record<string, number>> | undefined,
  flags: ReadonlySet<string> = dialFlags): Record<string, number> {
  const all: Record<string, number> = {}
  for (const counts of Object.values(byDay ?? {})) for (const [metric, value] of Object.entries(counts)) {
    // The run has one installation: across midnight its real *_days flag is 2, but the tests assert this run used it,
    // not on how many days.
    all[metric] = flags.has(metric) ? Math.max(all[metric] ?? 0, value) : (all[metric] ?? 0) + value
  }
  return all
}

type Days = Record<string, Record<string, number>>

/**
 * What a gateway queue's dial record (gateway/dialUsage.ts DialRecord) took of the devices' file [days]: an open day as
 * its `sent` holds it, a day it closed as the file holds it. A minute into a new day the gateway closes the one before
 * and drops it from `sent`, but it merges the file first, so a closed day was taken whole.
 */
export function takenDays(dial: { sent?: Days; closedThrough?: string | null } | undefined, days: Days): Days {
  const taken: Days = { ...dial?.sent }
  const closedThrough = dial?.closedThrough
  if (closedThrough) for (const [day, counts] of Object.entries(days)) if (!taken[day] && day <= closedThrough) taken[day] = counts
  return taken
}
