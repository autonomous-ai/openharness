/**
 * The starters whose harnesses the person chose to keep as they closed them ("Only", #5704): `agent-cleanup-kept.json`
 * in this computer's data folder. The messages service keeps and forgets them as the person picks; the cleanup reads
 * them before every cascade and forgets each it used. Those two writers run in two processes, so both write under one
 * lock and neither loses the other's entry. Ids and times only: no names, no words.
 *
 * An entry lasts 24 hours by this computer's clock: a close that never stopped its agent must not keep that agent's
 * harnesses from a stop days later.
 */
import { join } from 'node:path'
import { withFileLockSync } from './fileLock.js'
import { atomicWriteFile, jsonObject, readState, requireState } from './secureState.js'
import { starterStopOf } from './starterStops.js'

export interface KeptStarter { machineId: string; agentId: string }
/** A starter as the file keeps it. */
interface Kept extends KeptStarter { keptAt: number }

export const KEPT_STARTERS_MAX = 128
export const KEPT_STARTER_MS = 24 * 60 * 60_000
/** Each writer holds the lock for one small read and write, and the messages service waits for it on its event loop. */
const LOCK_WAIT_MS = 250

export const keptStartersPath = (dataDir: string): string => join(dataDir, 'agent-cleanup-kept.json')

/** STARTER_ID has no '/': the key names one starter. */
const keyOf = (each: KeptStarter): string => `${each.machineId}/${each.agentId}`

/** The entries among [values] kept within 24 hours of [now]: the ids and the time a starter's stop is held to, nothing
 *  else; what is not one is left out. */
function kept(values: unknown[], now: number): Kept[] {
  return values.flatMap((value) => {
    if (typeof value !== 'object' || value === null) return []
    const { machineId, agentId, keptAt } = value as Record<string, unknown>
    const stop = starterStopOf({ machineId, agentId, at: keptAt })
    return stop && now - stop.at < KEPT_STARTER_MS ? [{ machineId: stop.machineId, agentId: stop.agentId, keptAt: stop.at }] : []
  })
}

const entriesOf = (body: Record<string, unknown> | null): unknown[] => Array.isArray(body?.kept) ? body.kept : []

/** Runs [change] on the entries kept now, under the lock; writes what it returns, or nothing for null. */
function update(dataDir: string, now: number, change: (entries: Kept[]) => Kept[] | null): void {
  const file = keptStartersPath(dataDir)
  withFileLockSync(`${file}.lock`, () => {
    const next = change(kept(entriesOf(requireState(file, jsonObject, 'cache')), now))
    if (next) atomicWriteFile(file, JSON.stringify({ version: 1, kept: next }), 'cache')
  }, { waitMs: LOCK_WAIT_MS })
}

/** The starters kept within 24 h of [now]; [] when absent; null when it cannot be read now. */
export function readKeptStarters(dataDir: string, now: number): KeptStarter[] | null {
  const read = readState(keptStartersPath(dataDir), 'cache', jsonObject)
  if (read.state === 'unreadable') return null
  return read.state === 'ok' ? kept(entriesOf(read.value), now).map(({ machineId, agentId }) => ({ machineId, agentId })) : []
}

/** Keeps each of [starters] at [now] (one entry a starter, the later time winning), drops those past 24 h, keeps the
 *  128 kept last. Throws when the file cannot be read (never written over), the lock is held past 250 ms, or the write
 *  fails. */
export function keepStarters(dataDir: string, starters: readonly KeptStarter[], now: number): void {
  update(dataDir, now, (entries) => {
    const latest = new Map<string, Kept>()
    for (const each of [...entries, ...kept(starters.map((starter) => ({ ...starter, keptAt: now })), now)]) {
      if ((latest.get(keyOf(each))?.keptAt ?? 0) < each.keptAt) latest.set(keyOf(each), each)
    }
    return [...latest.values()].sort((a, b) => a.keptAt - b.keptAt).slice(-KEPT_STARTERS_MAX)
  })
}

/** Drops [starters]' entries. Throws as keepStarters does. */
export function forgetKeptStarters(dataDir: string, starters: readonly KeptStarter[], now: number): void {
  const named = new Set(starters.map(keyOf))
  update(dataDir, now, (entries) => {
    const left = entries.filter((each) => !named.has(keyOf(each)))
    // Close all forgets before every close it makes: one that holds none of them is not written, nor made.
    return left.length < entries.length ? left : null
  })
}
