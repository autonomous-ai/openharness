/**
 * A clone's staging folder, `<projects>/.harness-clone-<random>`, and what is left of one when the workspaces' process
 * that cloned into it went down mid-clone (#5664). Git ran in its own process group, so it outlives that process: a
 * large clone would go on filling the disk with nobody to move it into place or to stop it. Each staging gets a marker,
 * `owner.json`, naming git's process as the process table knows it and the daemon that runs it; that daemon's next
 * workspaces start stops that process, and only that process, and removes its stagings before any new clone is admitted.
 */
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { env } from '../config/env.js'
import { stopTree as stopProcessTree } from './gitProject.js'
import { processRows, type ProcessRow } from './processTable.js'

export const STAGING_PREFIX = '.harness-clone-'
const MARKER = 'owner.json'
/** A staging older than this with no marker is from a build before markers, or from a clone that died before git
 *  started: no clone takes an hour to start. One younger may be a clone of another build's process, still running.
 *  Another daemon's staging whose git is gone is left as long, for its own daemon's move into place or removal. */
const UNMARKED_KEPT_MS = 60 * 60_000
/** At most this many stagings are looked at in one start: a projects folder holds a few at once (3 clones run). */
const MOST_STAGINGS = 100

type Rows = () => Promise<ProcessRow[] | null>
interface Marker { pid: number; executable?: string; startMarker?: string; daemon?: string }

/**
 * Which daemon a staging is: its data folder's hash, never the path, which names the person's folders. Two daemons share
 * one projects folder (`<home>/harnesses`) when one is an isolated dev daemon (its own ADAPTER_DATA_DIR, the same home:
 * docs/development.md), and the start of one killed the other's live clone (#5664 review I3). The data folder is what
 * tells them apart, and it stays the same across a daemon's restarts, unlike its pid or its port.
 */
export function cloneDaemon(dataDir: string = env.ADAPTER_DATA_DIR): string {
  return createHash('sha256').update(resolve(dataDir)).digest('hex').slice(0, 16)
}

/** Marks [staging] as [pid]'s clone, of [daemon]: its pid, and the program and start the process table gives it, so a
 *  later start can tell that process from another that reuses its pid. No address: the marker sits beside the person's
 *  files. */
export async function writeCloneMarker(staging: string, pid: number, rows: Rows = processRows, daemon: string = cloneDaemon()): Promise<void> {
  const row = (await rows().catch(() => null))?.find(each => each.pid === pid)
  const marker: Marker = row ? { pid, executable: row.executable, startMarker: row.startMarker, daemon } : { pid, daemon }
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
      ...(typeof value.startMarker === 'string' ? { startMarker: value.startMarker } : {}),
      ...(typeof value.daemon === 'string' ? { daemon: value.daemon } : {}) }
  } catch { return null }
}

/** What a removal is refused with for a moment: on Windows a file of a git just killed, or one a scanner holds. */
const REFUSED_FOR_NOW = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EMFILE', 'ENFILE'])
const REMOVAL_TRIES = 6

/** Removes a clone's staging; false, said in the log by its code alone (the path names the person's folders), when it
 *  could not. Tried again for about 3 s, the whole folder each time: rm's own `maxRetries` starts again at every folder
 *  above a held file, minutes for one at a checkout's root, and the clone's end and the startup cleanup wait for this. */
export async function removeStaging(staging: string): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rm(staging, { recursive: true, force: true })
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? 'error'
      if (attempt === REMOVAL_TRIES || !REFUSED_FOR_NOW.has(code)) {
        console.warn(`[project] could not remove a clone's staging · ${code}`)
        return false
      }
      await new Promise(next => setTimeout(next, attempt * 200))
    }
  }
}

/**
 * This daemon's stagings under [root], from a process of its that went: a marked one whose git is still that git is
 * stopped with what it started, then each is removed, and an unmarked one older than an hour. Run before any clone is
 * admitted, so none of these is a live clone of this daemon. Another daemon's staging (or one whose marker names none)
 * is never stopped: it is removed only once its git is gone and it is over an hour old, a leftover of a daemon that may
 * never start again.
 */
export async function cleanCloneStagings(root: string, deps: { rows?: Rows; stopTree?: (pid: number) => Promise<string | null>; now?: () => number;
  daemon?: string } = {}): Promise<{ killed: number; removed: number }> {
  const names = (await readdir(root).catch(() => [] as string[])).filter(name => name.startsWith(STAGING_PREFIX)).slice(0, MOST_STAGINGS)
  const daemon = deps.daemon ?? cloneDaemon()
  const now = deps.now ?? Date.now
  let killed = 0, removed = 0
  let table: Promise<ProcessRow[] | null> | undefined
  const rows = () => table ??= (deps.rows ?? processRows)().catch(() => null)
  // A pid reused by another program, or by another start of git, is not this clone's: it is never killed. Null when the
  // table cannot be read. A marker naming no start (the table missed git) matches its pid alone: that is only ever
  // a reason to keep a staging, never to stop a process.
  const alive = async (marker: Marker): Promise<boolean | null> => {
    const listed = await rows()
    return listed ? listed.some(row => row.pid === marker.pid && (marker.startMarker === undefined
      || (row.executable === marker.executable && row.startMarker === marker.startMarker))) : null
  }
  const old = async (staging: string): Promise<boolean> => {
    const modified = await lstat(staging).then(stat => stat.mtimeMs, () => null)
    return modified !== null && now() - modified > UNMARKED_KEPT_MS
  }
  for (const name of names) {
    const staging = join(root, name)
    const marker = await readMarker(staging)
    if (!marker) {
      if (!await old(staging)) continue
    } else if (marker.daemon !== daemon) {
      if (await alive(marker) !== false || !await old(staging)) continue
    } else if (marker.startMarker !== undefined && await alive(marker)) {
      const problem = await (deps.stopTree ?? stopProcessTree)(marker.pid)
      if (problem) console.warn(`[project] could not stop a clone left from before: ${problem}`)
      else killed++
    }
    if (await removeStaging(staging)) removed++
  }
  return { killed, removed }
}
