/**
 * The starters on other computers that their computer said stopped: `agent-cleanup-starters.json` in this computer's
 * data folder (#5693). The messages service adds one as `starter_stopped` arrives; the cleanup closes by them, and
 * creates the file as it starts so it can watch it from the first stop. Those two writers may run in two processes, so
 * both write under one lock and neither loses the other's line. Ids and times only: no names, no words.
 */
import { join } from 'node:path'
import { withFileLockSync } from './fileLock.js'
import { atomicWriteFile, jsonObject, readState, requireState } from './secureState.js'

export interface StarterStop { machineId: string; agentId: string; at: number }

export const STARTER_STOPS_MAX = 64
export const STARTER_STOP_KEPT_MS = 24 * 60 * 60_000
/** Each writer holds the lock for one small read and write, and the messages service waits for it on its event loop. */
const LOCK_WAIT_MS = 250

export const starterStopsPath = (dataDir: string): string => join(dataDir, 'agent-cleanup-starters.json')

/** A machine's or an agent's id as a stop may carry it. */
export const STARTER_ID = /^[A-Za-z0-9_-]{1,128}$/

/** [value] as a stop: both ids STARTER_ID, `at` a finite number above 0; else null. */
export function starterStopOf(value: unknown): StarterStop | null {
  if (typeof value !== 'object' || value === null) return null
  const { machineId, agentId, at } = value as Record<string, unknown>
  if (typeof machineId !== 'string' || !STARTER_ID.test(machineId)) return null
  if (typeof agentId !== 'string' || !STARTER_ID.test(agentId)) return null
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return null
  return { machineId, agentId, at }
}

/** The stops among [entries] still within their 24 hours at [now]; what is not a stop is left out. */
function kept(entries: unknown[], now: number): StarterStop[] {
  return entries.flatMap((entry) => {
    const stop = starterStopOf(entry)
    return stop && now - stop.at < STARTER_STOP_KEPT_MS ? [stop] : []
  })
}

const entriesOf = (body: Record<string, unknown> | null): unknown[] => Array.isArray(body?.starters) ? body.starters : []

function write(file: string, starters: StarterStop[]): void {
  atomicWriteFile(file, JSON.stringify({ version: 1, starters }), 'cache')
}

/** The stops kept 24 hours by B's clock against each `at`; [] when absent; null when it cannot be read now. */
export function readStarterStops(dataDir: string, now: number): StarterStop[] | null {
  const read = readState(starterStopsPath(dataDir), 'cache', jsonObject)
  if (read.state === 'unreadable') return null
  return read.state === 'ok' ? kept(entriesOf(read.value), now) : []
}

/** Keeps [stop] (one per machineId/agentId, the later `at` winning), drops those past 24 hours, keeps the newest 64.
 *  Throws when the file cannot be read (never written over), the lock is held past 250 ms, or the write fails. */
export function addStarterStop(dataDir: string, stop: StarterStop, now: number): void {
  const file = starterStopsPath(dataDir)
  withFileLockSync(`${file}.lock`, () => {
    const latest = new Map<string, StarterStop>()
    for (const each of kept([...entriesOf(requireState(file, jsonObject, 'cache')), stop], now)) {
      // STARTER_ID has no '/': the key names one starter.
      const key = `${each.machineId}/${each.agentId}`
      if ((latest.get(key)?.at ?? 0) < each.at) latest.set(key, each)
    }
    write(file, [...latest.values()].sort((a, b) => a.at - b.at).slice(-STARTER_STOPS_MAX))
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
