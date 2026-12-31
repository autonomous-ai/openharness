import { readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'path'
import { checkFolder } from './folderCheck.js'
import { folderFirst } from './folderFirst.js'
import { errorKind } from './log.js'
import { withinRoots } from './pathContainment.js'
import { accountHome } from './accountHome.js'
import { isDriveRoot, isWindowsOwn, windowsDrives } from './windows/drives.js'

export interface DirEntry { name: string; isDir: true }
/** `drives`: above [path] are this computer's drives (listDrives), or, with no path, these are they. */
export interface ListDirResult { path: string; entries: DirEntry[]; truncated: boolean; drives?: true }
export type ListDirError = { error: 'INVALID_PATH' | 'NOT_FOUND' | 'NOT_A_DIRECTORY' | 'FORBIDDEN' | 'PERMISSION_DENIED' | 'UNAVAILABLE' }

// Bound a directory response before it reaches the relay or local transport.
const MAX_ENTRIES = 2_000
const reads = new Map<string, Promise<ListDirResult | ListDirError>>()

/** Share pending reads across searches: reopening a picker must not repeatedly
 * submit the same stuck provider read to Node's filesystem thread pool.
 * [anywhere]: asked by the account's owner, who may choose any folder this user can read. */
export function listDir(path: string, anywhere = false): Promise<ListDirResult | ListDirError> {
  const target = path || accountHome()
  if (!isAbsolute(target)) return Promise.resolve({ error: 'INVALID_PATH' })
  const folder = resolve(target)
  // Apart for who may see it: a fenced asker never gets the read the owner began.
  const key = `${anywhere ? 'any' : 'home'} ${folder}`
  let pending = reads.get(key)
  if (!pending) {
    if (reads.size >= 64) return Promise.resolve({ error: 'UNAVAILABLE' })
    pending = readDir(folder, anywhere).catch((): ListDirError => ({ error: 'UNAVAILABLE' }))
    reads.set(key, pending)
    void pending.then(() => { reads.delete(key) })
  }
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ error: 'UNAVAILABLE' }), 4000)
    void pending.then(result => { clearTimeout(timer); resolve(result) })
  })
}

/** The drives of this Windows computer, as folders to open; no other system has any. */
export async function listDrives(): Promise<ListDirResult | ListDirError> {
  if (process.platform !== 'win32') return { error: 'INVALID_PATH' }
  try {
    return { path: '', entries: (await windowsDrives()).map((name) => ({ name, isDir: true })), truncated: false, drives: true }
  } catch (error) {
    console.log(`[folders] drives not listed · ${errorKind(error)}`)
    return { error: 'UNAVAILABLE' }
  }
}

/** Restrict browsing to under the user's home directory for everyone but the account's owner — the machine a user runs
 *  `harness` on is "theirs", but a fat-fingered path (or a compromised relay hop) walking arbitrary
 *  system directories is still worth guarding against. Same opt-out convention as CLAUDE_PATH etc.
 *
 *  Measured on the REAL path: a link inside the home folder is named inside it while pointing
 *  anywhere, so the caller resolves before asking (lib/pathContainment.ts). */
function isAllowed(real: string): Promise<boolean> {
  return withinRoots(real, [accountHome()], checkFolder)
}

/** The apps drop a project folder on NOT_FOUND (2026-12-02), so it must mean the folder is gone:
 * a macOS privacy block answers EPERM on a folder that is still there. */
function readError(e: unknown): ListDirError {
  const code = (e as NodeJS.ErrnoException).code
  if (code === 'ENOENT' || code === 'ENOTDIR') return { error: 'NOT_FOUND' }
  if (code === 'EACCES' || code === 'EPERM') return { error: 'PERMISSION_DENIED' }
  return { error: 'UNAVAILABLE' }
}

/** One-level directory listing (folders only). Filesystem providers and macOS
 * privacy checks may stall a read, so none may run on the daemon's event loop. */
async function readDir(requested: string, anywhere: boolean): Promise<ListDirResult | ListDirError> {
  // Two spellings of one folder: the browser keeps showing the path the person picked, while the
  // fence — and every read below it — uses the folder that path actually opens.
  // Asked with a call before any other on the folder: on Windows the picker is answered in the core's process, where a
  // call on a share whose computer does not answer holds a pool thread for 43 s (lib/folderCheck.ts).
  if (await folderFirst(requested, anywhere) === 'not-answering') return { error: 'UNAVAILABLE' }
  let resolved: string
  try {
    resolved = await realpath(requested)
  } catch (e) {
    return readError(e)
  }
  if (!anywhere && !await isAllowed(resolved)) return { error: 'FORBIDDEN' }

  let st
  try {
    st = await stat(resolved)
  } catch (e) {
    return readError(e)
  }
  if (!st.isDirectory()) return { error: 'NOT_A_DIRECTORY' }

  let raw
  try {
    raw = await readdir(resolved, { withFileTypes: true })
  } catch (e) {
    return readError(e)
  }

  const top = isDriveRoot(requested)
  const dirs: DirEntry[] = []
  for (const d of raw) {
    if (d.name.startsWith('.')) continue // hidden — same convention as files.ts's isHidden
    if (top && isWindowsOwn(d.name)) continue
    if (d.isDirectory()) dirs.push({ name: d.name, isDir: true })
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name))
  const truncated = dirs.length > MAX_ENTRIES
  return { path: requested, entries: truncated ? dirs.slice(0, MAX_ENTRIES) : dirs, truncated,
    ...(anywhere && top ? { drives: true } : {}) }
}
