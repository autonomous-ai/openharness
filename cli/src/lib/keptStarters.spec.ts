import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, type PathLike } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileLockBusy } from './fileLock.js'
import {
  forgetKeptStarters, KEPT_STARTER_MS, KEPT_STARTERS_MAX, keepStarters, keptStartersPath, readKeptStarters, type KeptStarter,
} from './keptStarters.js'
import { processLockIdentity } from './processLiveness.js'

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
  const dir = mkdtempSync(join(tmpdir(), 'kept-starters-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  disk.renames = []
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const starter = (agentId: string, machineId = 'machine-a'): KeptStarter => ({ machineId, agentId })
/** [each] as the file keeps it, kept at [keptAt] by this computer's clock. */
const entry = (each: KeptStarter, keptAt: number) => ({ ...each, keptAt })
const body = (dir: string): unknown => JSON.parse(readFileSync(keptStartersPath(dir), 'utf8'))
const writeBody = (dir: string, kept: unknown[]): void => writeFileSync(keptStartersPath(dir), JSON.stringify({ version: 1, kept }))
const renamedOnto = (dir: string): Array<[from: string, to: string]> => disk.renames.filter(([, to]) => to === keptStartersPath(dir))

describe('the kept starters file', () => {
  it('keeps a starter once, the later time winning', () => {
    const dir = fresh()
    keepStarters(dir, [starter('lead')], 10)
    keepStarters(dir, [starter('lead'), starter('lead')], 20)
    expect(body(dir)).toEqual({ version: 1, kept: [entry(starter('lead'), 20)] })
    // A clock set back since keeps the later time, and with it the later end of its 24 hours.
    keepStarters(dir, [starter('lead')], 15)
    expect(body(dir)).toEqual({ version: 1, kept: [entry(starter('lead'), 20)] })
    expect(readKeptStarters(dir, 20 + KEPT_STARTER_MS - 1)).toEqual([starter('lead')])
    // The same agent id on another computer is another starter.
    keepStarters(dir, [starter('lead', 'machine-b')], 20)
    expect(readKeptStarters(dir, 20)).toEqual([starter('lead'), starter('lead', 'machine-b')])
  })

  it('drops an entry after 24 hours, and the oldest past 128', () => {
    const now = 2 * KEPT_STARTER_MS
    const many = fresh()
    writeBody(many, Array.from({ length: KEPT_STARTERS_MAX }, (_, i) => entry(starter(`s${i + 1}`), now - 1_000 + i)))
    keepStarters(many, [starter('new')], now)
    const kept = readKeptStarters(many, now)!
    expect(kept).toHaveLength(KEPT_STARTERS_MAX)
    expect(kept.map((each) => each.agentId)).not.toContain('s1')
    expect(kept.at(-1)).toEqual(starter('new'))

    const dir = fresh()
    writeBody(dir, [entry(starter('old'), now - KEPT_STARTER_MS), entry(starter('young'), now - KEPT_STARTER_MS + 1)])
    expect(readKeptStarters(dir, now)).toEqual([starter('young')])
    expect(readKeptStarters(dir, now + 1)).toEqual([])
    keepStarters(dir, [starter('new')], now)
    expect(body(dir)).toEqual({ version: 1, kept: [entry(starter('young'), now - KEPT_STARTER_MS + 1), entry(starter('new'), now)] })
  })

  it('forgets the entries named, and leaves the rest', () => {
    const dir = fresh()
    keepStarters(dir, [starter('a'), starter('b'), starter('c'), starter('c', 'machine-b')], 10)
    forgetKeptStarters(dir, [starter('a'), starter('c')], 20)
    expect(readKeptStarters(dir, 20)).toEqual([starter('b'), starter('c', 'machine-b')])
    // Close all forgets before every close: one it does not hold is not written, and no file is made for none.
    disk.renames = []
    forgetKeptStarters(dir, [starter('a')], 20)
    expect(renamedOnto(dir)).toEqual([])
    const none = fresh()
    forgetKeptStarters(none, [starter('a')], 20)
    expect(readdirSync(none)).toEqual([])
  })

  it('writes the file whole and owner-only', () => {
    const dir = fresh()
    keepStarters(dir, [starter('lead')], 10)
    expect(body(dir)).toEqual({ version: 1, kept: [entry(starter('lead'), 10)] })
    if (process.platform !== 'win32') expect(statSync(keptStartersPath(dir)).mode & 0o777).toBe(0o600)
    const renames = renamedOnto(dir)
    expect(renames).toHaveLength(1)
    expect(renames[0][0]).not.toBe(keptStartersPath(dir))
    expect(dirname(renames[0][0])).toBe(dir)
    // Neither the temporary file nor the lock is left.
    expect(readdirSync(dir)).toEqual(['agent-cleanup-kept.json'])
  })

  it('leaves out what is not a kept starter', () => {
    const good = starter('lead')
    const dir = fresh()
    writeBody(dir, [
      entry(starter('../x'), 10), entry(starter('x'.repeat(129)), 10), entry(starter('lead', '../x'), 10),
      entry(starter('lead', 'x'.repeat(129)), 10),
      // NaN is null in JSON.
      { ...good, keptAt: '5' }, { ...good, keptAt: null }, entry(good, -1), entry(good, 0), { ...good },
      null, 'lead', [entry(good, 10)], { machineId: 'machine-a', keptAt: 10 },
      { ...entry(starter('named'), 10), name: 'a name' },
    ])
    expect(readKeptStarters(dir, 10)).toEqual([starter('named')])
    keepStarters(dir, [starter('../x'), starter('x'.repeat(129)), starter('lead', '../x'), starter('x'.repeat(128))], 10)
    // Ids and a time only: nothing else an entry carries is kept.
    expect(body(dir)).toEqual({ version: 1, kept: [entry(starter('named'), 10), entry(starter('x'.repeat(128)), 10)] })

    const notATime = fresh()
    keepStarters(notATime, [good], NaN)
    expect(readKeptStarters(notATime, 10)).toEqual([])
  })

  it('reads a file it cannot parse as none, and never writes over one it cannot read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const garbled = fresh()
    writeFileSync(keptStartersPath(garbled), '{"version":1,"ke')
    expect(readKeptStarters(garbled, 10)).toEqual([])
    expect(warn).toHaveBeenCalled()
    expect(readKeptStarters(fresh(), 10)).toEqual([])

    if (process.platform === 'win32' || process.getuid?.() === 0) return
    const dir = fresh()
    keepStarters(dir, [starter('lead')], 10)
    const bytes = readFileSync(keptStartersPath(dir))
    chmodSync(keptStartersPath(dir), 0o000)
    try {
      expect(readKeptStarters(dir, 10)).toBeNull()
      expect(() => keepStarters(dir, [starter('other')], 10)).toThrow()
      expect(() => forgetKeptStarters(dir, [starter('lead')], 10)).toThrow()
    } finally { chmodSync(keptStartersPath(dir), 0o600) }
    expect(readFileSync(keptStartersPath(dir))).toEqual(bytes)
  })

  it('gives up on a lock held past a quarter of a second', () => {
    const dir = fresh()
    const lock = `${keptStartersPath(dir)}.lock`
    const holder = JSON.stringify({ pid: process.pid, ...processLockIdentity(process.pid) })
    writeFileSync(lock, holder)
    const started = performance.now()
    expect(() => keepStarters(dir, [starter('lead')], 10)).toThrow(FileLockBusy)
    expect(performance.now() - started).toBeGreaterThanOrEqual(250)
    expect(() => forgetKeptStarters(dir, [starter('lead')], 10)).toThrow(FileLockBusy)
    expect(existsSync(keptStartersPath(dir))).toBe(false)
    // A live owner's lock is its own.
    expect(readFileSync(lock, 'utf8')).toBe(holder)
  })
})
