/**
 * Whether the live [pid] is another process than the one that made a lock (lib/fileLock.ts `reused`), which says only
 * when it did. On Windows it is when it started after that and before [now]: a start later than now says only that the
 * clock was set back.
 */
import { START_SLACK_MS, startMarkerMs } from './processProof.js'
import { processRows } from './processTable.js'

export async function lockOwnerReused({ pid, since }: { pid: number; since: number }, now: number = Date.now()): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const row = (await processRows().catch(() => null))?.find((each) => each.pid === pid)
  const started = row ? startMarkerMs(row.startMarker) : null
  return started !== null && started > since + START_SLACK_MS && started <= now
}
