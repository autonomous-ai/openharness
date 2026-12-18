/**
 * A clone's staging folder, `<projects>/.harness-clone-<random>`, and what is left of one when the workspaces' process
 * that cloned into it went down mid-clone (#5664). Git ran in its own process group, so it outlives that process: a
 * large clone would go on filling the disk with nobody to move it into place or to stop it. Each staging gets a marker,
 * `owner.json`, naming git's process as the process table knows it; the next workspaces start stops that process, and
 * only that process, and removes every staging before any new clone is admitted.
 */
import { lstat, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stopTree as stopProcessTree } from './gitProject.js'
import { processRows, type ProcessRow } from './processTable.js'

export const STAGING_PREFIX = '.harness-clone-'
const MARKER = 'owner.json'
/** A staging older than this with no marker is from a build before markers, or from a clone that died before git
 *  started: no clone takes an hour to start. One younger may be a clone of another build's process, still running. */
const UNMARKED_KEPT_MS = 60 * 60_000
/** At most this many stagings are looked at in one start: a projects folder holds a few at once (3 clones run). */
const MOST_STAGINGS = 100

type Rows = () => Promise<ProcessRow[] | null>
interface Marker { pid: number; executable?: string; startMarker?: string }

/** Marks [staging] as [pid]'s clone: its pid, and the program and start the process table gives it, so a later start
 *  can tell that process from another that reuses its pid. No address: the marker sits beside the person's files. */
export async function writeCloneMarker(staging: string, pid: number, rows: Rows = processRows): Promise<void> {
  const row = (await rows().catch(() => null))?.find(each => each.pid === pid)
  const marker: Marker = row ? { pid, executable: row.executable, startMarker: row.startMarker } : { pid }
  // not a state file: written once, before git writes anything there, and read only by the next start's cleanup.
  await writeFile(join(staging, MARKER), JSON.stringify(marker), { mode: 0o600 })
}

async function readMarker(staging: string): Promise<Marker | null> {
  try {
    const file = join(staging, MARKER)
    if (!(await lstat(file)).isFile()) return null
    const value = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    if (!Number.isSafeInteger(value.pid) || (value.pid as number) <= 0) return null
    return { pid: value.pid as number,
      ...(typeof value.executable === 'string' ? { executable: value.executable } : {}),
      ...(typeof value.startMarker === 'string' ? { startMarker: value.startMarker } : {}) }
  } catch { return null }
}

/**
 * Every staging under [root], from a process that went: a marked one whose git is still that git is stopped with what
 * it started, then every marked staging is removed, and an unmarked one older than an hour. Run before any clone is
 * admitted, so none of these is a live clone of this process.
 */
export async function cleanCloneStagings(root: string, deps: { rows?: Rows; stopTree?: (pid: number) => Promise<string | null>; now?: () => number } = {}):
  Promise<{ killed: number; removed: number }> {
  const names = (await readdir(root).catch(() => [] as string[])).filter(name => name.startsWith(STAGING_PREFIX)).slice(0, MOST_STAGINGS)
  let killed = 0, removed = 0
  let table: Promise<ProcessRow[] | null> | undefined
  for (const name of names) {
    const staging = join(root, name)
    const marker = await readMarker(staging)
    if (marker?.executable !== undefined && marker.startMarker !== undefined) {
      table ??= (deps.rows ?? processRows)().catch(() => null)
      // A pid reused by another program, or by another start of git, is not this clone's: it is never killed.
      const live = (await table)?.some(row => row.pid === marker.pid && row.executable === marker.executable && row.startMarker === marker.startMarker)
      if (live) {
        const problem = await (deps.stopTree ?? stopProcessTree)(marker.pid)
        if (problem) console.warn(`[project] could not stop a clone left from before: ${problem}`)
        else killed++
      }
    }
    if (!marker) {
      const modified = await lstat(staging).then(stat => stat.mtimeMs, () => null)
      if (modified === null || (deps.now ?? Date.now)() - modified <= UNMARKED_KEPT_MS) continue
    }
    // Retried: on Windows a file of a git just killed, or one a scanner holds, can refuse a removal for a moment.
    await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).then(() => { removed++ },
      (error: unknown) => console.warn(`[project] could not remove a clone's staging · ${(error as NodeJS.ErrnoException).code ?? 'error'}`))
  }
  return { killed, removed }
}
