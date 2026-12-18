import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanCloneStagings, cloneDaemon, STAGING_PREFIX, writeCloneMarker } from './cloneStaging.js'
import type { ProcessRow } from './processTable.js'

const row = (pid: number, over: Partial<ProcessRow> = {}): ProcessRow =>
  ({ pid, parentPid: 1, executable: 'git', startMarker: 'Thu Dec 18 10:00:00 2026', args: 'git clone', ...over })

describe('a clone\'s staging after a crash', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'harness-clone-staging-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  /** A staging under [root], with git's files, marked as [pid]'s when [pid] is given. */
  async function staging(name: string, pid?: number, rows: ProcessRow[] = [row(pid ?? 0)]): Promise<string> {
    const folder = join(root, `${STAGING_PREFIX}${name}`)
    await mkdir(join(folder, 'checkout', '.git'), { recursive: true })
    if (pid !== undefined) await writeCloneMarker(folder, pid, async () => rows)
    return folder
  }

  it('kills a live marked group, then removes every staging', async () => {
    await staging('a', 4242)
    await staging('b', 4343)
    await mkdir(join(root, 'repo'))
    const stopTree = vi.fn(async () => null)
    // 4242 is still that git; 4343 is gone.
    const result = await cleanCloneStagings(root, { rows: async () => [row(4242)], stopTree })
    expect(stopTree.mock.calls).toEqual([[4242]])
    expect(result).toEqual({ killed: 1, removed: 2 })
    expect(await readdir(root)).toEqual(['repo'])
  })

  it('never kills a reused pid', async () => {
    await staging('a', 4242)
    await staging('b', 4343)
    const stopTree = vi.fn(async () => null)
    // Each pid now runs another start, or another program.
    const rows = async () => [row(4242, { startMarker: 'Thu Dec 18 11:00:00 2026' }), row(4343, { executable: 'node' })]
    expect(await cleanCloneStagings(root, { rows, stopTree })).toEqual({ killed: 0, removed: 2 })
    expect(stopTree).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([])
  })

  it('kills nothing when the table cannot be read, and still removes the stagings', async () => {
    await staging('a', 4242)
    const stopTree = vi.fn(async () => null)
    expect(await cleanCloneStagings(root, { rows: async () => null, stopTree })).toEqual({ killed: 0, removed: 1 })
    expect(stopTree).not.toHaveBeenCalled()
  })

  it('keeps an unmarked staging under an hour old, removes an older one', async () => {
    const now = Date.now()
    const fresh = await staging('fresh')
    const old = await staging('old')
    await utimes(old, new Date(now - 61 * 60_000), new Date(now - 61 * 60_000))
    // A marker git never finished writing is no marker.
    const torn = await staging('torn')
    await writeFile(join(torn, 'owner.json'), '{"pid": 42')
    const stopTree = vi.fn(async () => null)
    expect(await cleanCloneStagings(root, { rows: async () => [row(42)], stopTree, now: () => now })).toEqual({ killed: 0, removed: 1 })
    expect((await readdir(root)).sort()).toEqual([fresh, torn].map(folder => folder.slice(root.length + 1)).sort())
    expect(stopTree).not.toHaveBeenCalled()
  })

  it('a marker holds no address', async () => {
    const folder = await staging('a', 4242, [row(4242, { args: 'git clone -- https://x-access-token:ghp_abc@github.com/o/n.git /p' })])
    const marker = JSON.parse(await readFile(join(folder, 'owner.json'), 'utf8')) as Record<string, unknown>
    expect(Object.keys(marker).every(key => ['pid', 'executable', 'startMarker', 'daemon'].includes(key))).toBe(true)
    // The daemon by its data folder's hash, never the folder's path.
    expect(marker).toEqual({ pid: 4242, executable: 'git', startMarker: 'Thu Dec 18 10:00:00 2026', daemon: cloneDaemon() })
    expect(cloneDaemon()).toMatch(/^[0-9a-f]{16}$/)
    expect(cloneDaemon('/a')).not.toBe(cloneDaemon('/b'))
    // A pid the table does not list (it ended at once) is marked by its pid alone, which nothing kills.
    const gone = await staging('b', 4343, [])
    expect(JSON.parse(await readFile(join(gone, 'owner.json'), 'utf8'))).toEqual({ pid: 4343, daemon: cloneDaemon() })
  })

  // #5664 review I3: an isolated dev daemon (its own data folder, the same home) shares the projects folder with the
  // everyday one; its start killed the everyday daemon's live clone and removed its staging.
  it('never kills or removes another daemon\'s live clone', async () => {
    const theirs = join(root, `${STAGING_PREFIX}theirs`)
    await mkdir(join(theirs, 'checkout', '.git'), { recursive: true })
    await writeCloneMarker(theirs, 4242, async () => [row(4242)], 'another-daemon')
    const stopTree = vi.fn(async () => null)
    const later = Date.now() + 2 * 60 * 60_000
    expect(await cleanCloneStagings(root, { rows: async () => [row(4242)], stopTree, now: () => later })).toEqual({ killed: 0, removed: 0 })
    expect(stopTree).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([`${STAGING_PREFIX}theirs`])
    // Its git gone and an hour past, it is a leftover its daemon may never come back for: removed, still unkilled.
    expect(await cleanCloneStagings(root, { rows: async () => [], stopTree, now: () => later })).toEqual({ killed: 0, removed: 1 })
    expect(stopTree).not.toHaveBeenCalled()
  })

  it('leaves another daemon\'s staging under an hour old, its git gone or not', async () => {
    const theirs = join(root, `${STAGING_PREFIX}theirs`)
    await mkdir(join(theirs, 'checkout'), { recursive: true })
    await writeCloneMarker(theirs, 4242, async () => [], 'another-daemon')
    expect(await cleanCloneStagings(root, { rows: async () => [], stopTree: vi.fn() })).toEqual({ killed: 0, removed: 0 })
  })

  it('finds nothing to do in a projects folder that is not there', async () => {
    expect(await cleanCloneStagings(join(root, 'missing'), { rows: async () => [], stopTree: vi.fn() })).toEqual({ killed: 0, removed: 0 })
  })
})
