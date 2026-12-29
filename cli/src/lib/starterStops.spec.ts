import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, type PathLike } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileLockBusy } from './fileLock.js'
import { processLockIdentity } from './processLiveness.js'
import {
  addStarterStop, ensureStarterStops, readStarterStops, STARTER_STOP_KEPT_MS, STARTER_STOPS_MAX, starterStopOf, starterStopsPath,
  type StarterStop,
} from './starterStops.js'

// Every rename, passed through (lib/secureState.ts imports node:fs too): a write is seen to land whole.
const disk = vi.hoisted(() => ({ renames: [] as Array<[from: string, to: string]> }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    renameSync: (from: PathLike, to: PathLike) => { disk.renames.push([String(from), String(to)]); return actual.renameSync(from, to) },
  }
})

const dirs: string[] = []
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'starter-stops-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  disk.renames = []
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const stop = (agentId: string, at: number, machineId = 'machine-a'): StarterStop => ({ machineId, agentId, at })
/** [each] as the file keeps it, heard at [heardAt] by this computer's clock. */
const heard = (each: StarterStop, heardAt: number) => ({ ...each, heardAt })
const body = (dir: string): unknown => JSON.parse(readFileSync(starterStopsPath(dir), 'utf8'))
const renamedOnto = (dir: string): Array<[from: string, to: string]> => disk.renames.filter(([, to]) => to === starterStopsPath(dir))

describe('the starters file', () => {
  it('keeps a stop once, the later time winning', () => {
    const dir = fresh()
    addStarterStop(dir, stop('lead', 5), 10)
    addStarterStop(dir, stop('lead', 9), 10)
    addStarterStop(dir, stop('lead', 3), 10)
    expect(readStarterStops(dir, 10)).toEqual([stop('lead', 9)])
    // The same agent id on another computer is another starter.
    addStarterStop(dir, stop('lead', 4, 'machine-c'), 10)
    expect(readStarterStops(dir, 10)).toHaveLength(2)
  })

  it('drops a stop 24 hours after it was heard, and the first heard past 64', () => {
    const now = 2 * STARTER_STOP_KEPT_MS
    const many = fresh()
    for (let i = 1; i <= STARTER_STOPS_MAX + 1; i++) addStarterStop(many, stop(`s${i}`, now - 1_000 + i), now - 1_000 + i)
    const kept = readStarterStops(many, now)!
    expect(kept).toHaveLength(STARTER_STOPS_MAX)
    expect(new Set(kept.map((s) => s.agentId))).toEqual(new Set(Array.from({ length: STARTER_STOPS_MAX }, (_, i) => `s${i + 2}`)))

    const dir = fresh()
    writeFileSync(starterStopsPath(dir), JSON.stringify({ version: 1, starters: [
      heard(stop('old', 5), now - STARTER_STOP_KEPT_MS), heard(stop('young', 5), now - STARTER_STOP_KEPT_MS + 1),
    ] }))
    expect(readStarterStops(dir, now)).toEqual([stop('young', 5)])
    addStarterStop(dir, stop('new', 6), now)
    expect(body(dir)).toEqual({ version: 1, starters: [heard(stop('young', 5), now - STARTER_STOP_KEPT_MS + 1), heard(stop('new', 6), now)] })
  })

  // A stop's time is the other computer's clock, compared only with that computer's lines (services/agentCleanup.ts).
  it('keeps a stop 24 hours from when this computer heard it, however far the other computer\'s clock is', () => {
    const now = 10 * STARTER_STOP_KEPT_MS
    // That clock two days behind: the stop is still kept its 24 hours here.
    const behind = fresh()
    addStarterStop(behind, stop('lead', now - 2 * STARTER_STOP_KEPT_MS), now)
    expect(readStarterStops(behind, now + STARTER_STOP_KEPT_MS - 1)).toEqual([stop('lead', now - 2 * STARTER_STOP_KEPT_MS)])
    expect(readStarterStops(behind, now + STARTER_STOP_KEPT_MS)).toEqual([])
    // Five days ahead: kept no longer, and the first of 65 heard is the one dropped.
    const ahead = fresh()
    addStarterStop(ahead, stop('early', now + 5 * STARTER_STOP_KEPT_MS), now)
    expect(readStarterStops(ahead, now + STARTER_STOP_KEPT_MS)).toEqual([])
    for (let i = 1; i <= STARTER_STOPS_MAX; i++) addStarterStop(ahead, stop(`s${i}`, now + i), now + i)
    expect(readStarterStops(ahead, now + STARTER_STOPS_MAX)!.map((each) => each.agentId)).not.toContain('early')
  })

  it('writes the file whole and owner-only', () => {
    const dir = fresh()
    addStarterStop(dir, stop('lead', 5), 10)
    expect(body(dir)).toEqual({ version: 1, starters: [heard(stop('lead', 5), 10)] })
    if (process.platform !== 'win32') expect(statSync(starterStopsPath(dir)).mode & 0o777).toBe(0o600)
    const renames = renamedOnto(dir)
    expect(renames).toHaveLength(1)
    expect(renames[0][0]).not.toBe(starterStopsPath(dir))
    expect(dirname(renames[0][0])).toBe(dir)
    // Neither the temporary file nor the lock is left.
    expect(readdirSync(dir)).toEqual(['agent-cleanup-starters.json'])
  })

  it('leaves out what is not a stop', () => {
    const good = stop('lead', 5)
    for (const bad of [
      stop('../x', 5), stop('x'.repeat(129), 5), stop('lead', 5, '../x'), stop('lead', 5, 'x'.repeat(129)),
      { ...good, at: '5' }, stop('lead', NaN), stop('lead', -1), stop('lead', 0), stop('lead', Infinity),
      null, 'lead', [good], { machineId: 'machine-a', at: 5 },
    ]) expect(starterStopOf(bad), JSON.stringify(bad)).toBeNull()
    // Ids and a time only: nothing else an entry carries is kept.
    expect(starterStopOf({ ...good, name: 'a name' })).toEqual(good)
    expect(starterStopOf(stop('x'.repeat(128), 5))).toEqual(stop('x'.repeat(128), 5))

    const dir = fresh()
    writeFileSync(starterStopsPath(dir), JSON.stringify({ version: 1, starters: [
      ...[stop('../x', 5), stop('x'.repeat(129), 5), { ...good, at: '5' }, stop('lead', NaN), stop('lead', -1)].map((each) => ({ ...each, heardAt: 10 })),
      // Not known when it was heard.
      stop('unheard', 5), { ...stop('late', 5), heardAt: '10' }, { ...stop('never', 5), heardAt: 0 },
      { ...good, name: 'a name', heardAt: 10 },
    ] }))
    expect(readStarterStops(dir, 10)).toEqual([good])
    addStarterStop(dir, stop('other', 6), 10)
    expect(body(dir)).toEqual({ version: 1, starters: [heard(good, 10), heard(stop('other', 6), 10)] })
  })

  it('reads a file it cannot parse as none, and never writes over one it cannot read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const garbled = fresh()
    writeFileSync(starterStopsPath(garbled), '{"version":1,"start')
    expect(readStarterStops(garbled, 10)).toEqual([])
    expect(warn).toHaveBeenCalled()

    if (process.platform === 'win32' || process.getuid?.() === 0) return
    const dir = fresh()
    addStarterStop(dir, stop('lead', 5), 10)
    const bytes = readFileSync(starterStopsPath(dir))
    chmodSync(starterStopsPath(dir), 0o000)
    try {
      expect(readStarterStops(dir, 10)).toBeNull()
      expect(() => addStarterStop(dir, stop('other', 6), 10)).toThrow()
    } finally { chmodSync(starterStopsPath(dir), 0o600) }
    expect(readFileSync(starterStopsPath(dir))).toEqual(bytes)
  })

  it('creates the file only when it is not there', () => {
    const dir = fresh()
    ensureStarterStops(dir)
    expect(body(dir)).toEqual({ version: 1, starters: [] })
    addStarterStop(dir, stop('lead', 5), 10)
    disk.renames = []
    ensureStarterStops(dir)
    expect(renamedOnto(dir)).toEqual([])
    expect(body(dir)).toEqual({ version: 1, starters: [heard(stop('lead', 5), 10)] })
  })

  it('gives up on a lock held past a quarter of a second', () => {
    const dir = fresh()
    const lock = `${starterStopsPath(dir)}.lock`
    const holder = JSON.stringify({ pid: process.pid, ...processLockIdentity(process.pid) })
    writeFileSync(lock, holder)
    const started = performance.now()
    expect(() => addStarterStop(dir, stop('lead', 5), 10)).toThrow(FileLockBusy)
    expect(performance.now() - started).toBeGreaterThanOrEqual(250)
    expect(() => ensureStarterStops(dir)).toThrow(FileLockBusy)
    expect(existsSync(starterStopsPath(dir))).toBe(false)
    // A live owner's lock is its own.
    expect(readFileSync(lock, 'utf8')).toBe(holder)
  })
})
