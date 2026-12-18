/**
 * The starters on other computers that their computer said stopped: `agent-cleanup-starters.json` in this computer's
 * data folder (#5693). The messages service adds one as `starter_stopped` arrives; the cleanup closes by them, and
 * creates the file as it starts so it can watch it from the first stop. Those two writers may run in two processes, so
 * both write under one lock and neither loses the other's line. Ids and times only: no names, no words.
 *
 * A stop's `at` is the other computer's clock, compared only with that computer's own lines (services/agentCleanup.ts).
 * How long it is kept, and which of 64 goes first, is by this computer's clock as it heard it (`heardAt`): a clock a day
 * behind would have had a stop dropped as it came, and one days ahead kept past its 24 hours.
 */
import { join } from 'node:path'
import { withFileLockSync } from './fileLock.js'
import { atomicWriteFile, jsonObject, readState, requireState } from './secureState.js'

export interface StarterStop { machineId: string; agentId: string; at: number }
/** A stop as the file keeps it. */
interface Heard extends StarterStop { heardAt: number }

export const STARTER_STOPS_MAX = 64
export const STARTER_STOP_KEPT_MS = 24 * 60 * 60_000
/** Each writer holds the lock for one small read and write, and the messages service waits for it on its event loop. */
const LOCK_WAIT_MS = 250

export const starterStopsPath = (dataDir: string): string => join(dataDir, 'agent-cleanup-starters.json')

/** A machine's or an agent's id as a stop may carry it. */
export const STARTER_ID = /^[A-Za-z0-9_-]{1,128}$/

const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

/** [value] as a stop: both ids STARTER_ID, `at` a finite number above 0; else null. */
export function starterStopOf(value: unknown): StarterStop | null {
  if (typeof value !== 'object' || value === null) return null
  const { machineId, agentId, at } = value as Record<string, unknown>
  if (typeof machineId !== 'string' || !STARTER_ID.test(machineId)) return null
  if (typeof agentId !== 'string' || !STARTER_ID.test(agentId)) return null
  if (!isTime(at)) return null
  return { machineId, agentId, at }
}

/** The stops among [entries] heard within 24 hours of [now]; what is not a kept stop is left out. */
function kept(entries: unknown[], now: number): Heard[] {
  return entries.flatMap((entry) => {
    const stop = starterStopOf(entry)
    if (!stop) return []
    const { heardAt } = entry as { heardAt?: unknown }
    return isTime(heardAt) && now - heardAt < STARTER_STOP_KEPT_MS ? [{ ...stop, heardAt }] : []
  })
}

const entriesOf = (body: Record<string, unknown> | null): unknown[] => Array.isArray(body?.starters) ? body.starters : []

function write(file: string, starters: Heard[]): void {
  atomicWriteFile(file, JSON.stringify({ version: 1, starters }), 'cache')
}

/** The stops heard within 24 hours of [now]; [] when absent; null when it cannot be read now. */
export function readStarterStops(dataDir: string, now: number): StarterStop[] | null {
  const read = readState(starterStopsPath(dataDir), 'cache', jsonObject)
  if (read.state === 'unreadable') return null
  return read.state === 'ok' ? kept(entriesOf(read.value), now).map(({ machineId, agentId, at }) => ({ machineId, agentId, at })) : []
}

/** Keeps [stop], heard at [now] (one per machineId/agentId, the later `at` winning), drops those heard 24 hours ago or
 *  more, keeps the 64 heard last. Throws when the file cannot be read (never written over), the lock is held past
 *  250 ms, or the write fails. */
export function addStarterStop(dataDir: string, stop: StarterStop, now: number): void {
  const file = starterStopsPath(dataDir)
  withFileLockSync(`${file}.lock`, () => {
    const latest = new Map<string, Heard>()
    const heard: Heard = { machineId: stop.machineId, agentId: stop.agentId, at: stop.at, heardAt: now }
    for (const each of [...kept(entriesOf(requireState(file, jsonObject, 'cache')), now), heard]) {
      // STARTER_ID has no '/': the key names one starter.
      const key = `${each.machineId}/${each.agentId}`
      if ((latest.get(key)?.at ?? 0) < each.at) latest.set(key, each)
    }
    write(file, [...latest.values()].sort((a, b) => a.heardAt - b.heardAt).slice(-STARTER_STOPS_MAX))
  }, { waitMs: LOCK_WAIT_MS })
}

/** Writes `{"version":1,"starters":[]}` when the file is not there, so it can be watched from the first stop. Throws as add does. */
export function ensureStarterStops(dataDir: string): void {
  const file = starterStopsPath(dataDir)
  withFileLockSync(`${file}.lock`, () => {
    // A file that could not be parsed was set aside by the read: it is not there either.
    if (requireState(file, jsonObject, 'cache') === null) write(file, [])
  }, { waitMs: LOCK_WAIT_MS })
}
