/**
 * The dial's counts of a run, whatever days it crossed: a real daemon's clock cannot be pinned, so a run that passes
 * 00:00 UTC splits its counts over two days.
 */
import { DIAL_FLAG_METRICS } from '../../src/lib/dialUsageContract.js'

const flags = new Set<string>(DIAL_FLAG_METRICS)

/** Every day of [byDay] in one: counts summed, flags at their largest. */
export function acrossDays(byDay: Record<string, Record<string, number>> | undefined): Record<string, number> {
  const all: Record<string, number> = {}
  for (const counts of Object.values(byDay ?? {})) for (const [metric, value] of Object.entries(counts)) {
    // The run has one installation: across midnight its real *_installation_days is 2, but the tests assert this run
    // used it, not on how many days.
    all[metric] = flags.has(metric) ? Math.max(all[metric] ?? 0, value) : (all[metric] ?? 0) + value
  }
  return all
}
