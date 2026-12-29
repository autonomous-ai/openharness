/**
 * Codex profiles — CODEX_HOME folders this machine can point a Codex agent at.
 *
 * Runs entirely on whatever machine the CLI is on (see accounts/profileLists.ts's `codex_profiles_list`
 * and `codex_profile_link`), which is what makes this work for a remote machine: the desktop
 * app never touches a filesystem itself, it only renders what this reports. Ported from the Flutter
 * desktop app's `lib/core/codex_profiles.dart`, whose discovery half moved to `codexProfileDiscovery.ts`
 * and whose "linked" persistence moved from the app's own local storage (which could not mean
 * anything for a remote machine) to this machine's own state directory.
 */

import { lstatSync, realpath, realpathSync } from 'fs'
import { stat } from 'fs/promises'
import { join, resolve, sep } from 'path'
import { promisify } from 'util'
import { answered, isNoAnswer } from '../accounts/answered.js'
import { env } from '../config/env.js'
import { hostPlatform } from '../engines/kit/windowsFiles.js'
import { pathRefused } from './claudeHomes.js'
import { LINKED_FILE, LIST_MAX_BYTES, MAX_LINKED, linkedIn, readLinkedCodexHomes, wellFormed, type CodexHomeError } from './codexHomes.js'
import { discoverCodexProfiles } from './codexProfileDiscovery.js'
import { atomicWriteJson, hardenPrivateStateFileIfPresent, jsonArray, readState, requireState, secureStateDirectory } from './secureState.js'
import { accountHome } from './accountHome.js'

export interface CodexProfile {
  path: string
  label: string
}

/** The profiles a listing found; `complete` is false when discovery was cut off at its bound or failed, or a folder's look
 *  didn't answer: one that may be there is missing from it. */
export interface CodexProfileList {
  profiles: CodexProfile[]
  complete: boolean
}

/** A profile's folder name: on Windows past either separator; on a Mac or Linux a backslash is part of a name. */
export function profileLabel(path: string, platform: NodeJS.Platform = hostPlatform()): string {
  const parts = path.split(platform === 'win32' ? /[\\/]/ : '/').filter((p) => p.length > 0)
  return parts.length > 0 ? parts[parts.length - 1] : path
}

function readLinkedPaths(): Set<string> {
  try {
    // A list another account could write is not this reader's to set aside: no list, and the writer refuses it too.
    hardenPrivateStateFileIfPresent(LINKED_FILE, LIST_MAX_BYTES)
  } catch {
    return new Set()
  }
  const read = readState(LINKED_FILE, 'cache', jsonArray)
  return linkedIn(read.state === 'ok' ? read.value : [])
}

/** The paths a link starts from. Throws when another account could write the list, or it cannot be read now
 *  (StateFileUnreadable): read as none, the link would drop every other profile, and the accounts would lose theirs. */
export function linkedPathsToChange(): Set<string> {
  hardenPrivateStateFileIfPresent(LINKED_FILE, LIST_MAX_BYTES)
  return linkedIn(requireState(LINKED_FILE, jsonArray, 'cache') ?? [])
}

function writeLinkedPaths(paths: Set<string>): void {
  secureStateDirectory(env.ADAPTER_DATA_DIR)
  // 'trust': the old file's owner and mode are checked, as this file always was.
  atomicWriteJson(LINKED_FILE, [...paths].slice(0, MAX_LINKED), 'trust')
}

/** How long the linked list and each own home's real path hold: the dial's list asks `can()` on every 1 s tick. */
export const TRUSTED_HOMES_MS = 30_000
/** How long the own homes hold: one look reads the adopted homes' catalog from disk, and asks them once per row. */
export const OWN_HOMES_MS = 1_000

/** A home Harness trusts, with its `sessions` folder resolved: a rollout in that folder is the home's session's. */
export interface TrustedCodexHome {
  home: string
  sessions: string
  /** Its sessions folder is another own home's too, by the folder it really is: an added account's conversations are System
   *  default's by a link (#5900), so which account a session there runs under is for its hook to say, never its path. */
  shared?: boolean
}

function realOrNull(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/** Whether [file] is a plain file of this user's that no other can write, of at most LIST_MAX_BYTES: what `readLinkedCodexHomes`
 *  asks of its list, for the accounts' own record of the folders (accounts/store.ts). */
export function isOwnRecord(file: string): boolean {
  try {
    const st = lstatSync(file), uid = process.getuid?.()
    return st.isFile() && (uid === undefined || st.uid === uid) && st.size <= LIST_MAX_BYTES
      && (process.platform === 'win32' || (st.mode & 0o022) === 0)
  } catch { return false }
}

/**
 * The Codex homes Harness trusts, for `codex queue`: [own]'s (the daemon's CODEX_HOME and the adopted homes), each
 * also by its real path when that differs, then the linked ones as stored, since a link stores a home's real path (a
 * linked home on a dead network volume is never asked). The deepest come first, as a home may lie inside another's
 * sessions folder: the first whose folder holds a rollout is its session's. [now] is a monotonic clock.
 */
export function trustedCodexHomes(
  own: () => readonly string[],
  now: () => number,
  read: () => string[] = readLinkedCodexHomes,
  real: (path: string) => string | null = realOrNull,
): () => readonly TrustedCodexHome[] {
  let linkedAt: number | undefined
  let ownAt: number | undefined
  let linked: string[] = []
  // Made anew with each read of the list, so it holds only the homes asked about in one hold.
  let reals = new Map<string, string | null>()
  let trusted: TrustedCodexHome[] = []
  return () => {
    const at = now()
    if (linkedAt === undefined || at - linkedAt >= TRUSTED_HOMES_MS) {
      linkedAt = at
      linked = read()
      reals = new Map()
      ownAt = undefined
    }
    if (ownAt !== undefined && at - ownAt < OWN_HOMES_MS) return trusted
    ownAt = at
    const homes = new Set<string>()
    const realOf = (path: string): string | null => {
      let resolved = reals.get(path)
      if (resolved === undefined) reals.set(path, resolved = real(path))
      return resolved
    }
    /** Each own home's sessions folder as it really is, and the homes, by their real path, whose folder each is. */
    const folders = new Map<string, string>(), holders = new Map<string, Set<string>>()
    for (const home of own()) {
      const resolved = realOf(home), folder = realOf(resolve(home, 'sessions'))
      homes.add(home)
      if (resolved !== null) homes.add(resolved)
      if (folder === null) continue
      for (const each of [home, resolved ?? home]) folders.set(each, folder)
      holders.set(folder, (holders.get(folder) ?? new Set()).add(resolved ?? home))
    }
    for (const home of linked) homes.add(home)
    // A stable sort: of two homes as deep, the one listed first stays first.
    trusted = [...homes].map((home) => {
      const sessions = resolve(home, 'sessions'), folder = folders.get(home)
      const shared = folder !== undefined && holders.get(folder)!.size > 1
      return { home, sessions, ...shared ? { shared } : {}, depth: sessions.split(sep).filter(Boolean).length }
    }).sort((a, b) => b.depth - a.depth).map(({ depth: _, ...home }) => home)
    return trusted
  }
}

/** The callback realpath, not fs/promises' native one: it gives what the core's realpathSync gives (a mapped Windows drive
 *  stays a drive, where the native one names its share), and the core compares the two. */
const realpathLike = promisify(realpath)

/**
 * A folder's real path, checked as the core checks one (claudeHomes.ts, resolveCodexHome), for either engine's link and list.
 * Each look goes through `answered`: a folder on a volume that doesn't answer would hold the accounts service as long as the
 * system waits. It is `silent` instead: it may be there.
 */
async function lookAt(path: string): Promise<string | CodexHomeError | 'silent'> {
  if (!wellFormed(path)) return { error: 'INVALID_PATH' }
  try {
    if (!(await answered(path, () => stat(path))).isDirectory()) return { error: 'NOT_FOUND' }
    const real = await answered(path, () => realpathLike(path))
    return pathRefused(real) ? { error: 'INVALID_PATH' } : real
  } catch (error) {
    return isNoAnswer(error) ? 'silent' : { error: 'NOT_FOUND' }
  }
}

/** lookAt, for who asks only whether it is a folder now (a link, the Claude list): one that didn't answer is NOT_FOUND. */
export async function realFolder(path: string): Promise<string | CodexHomeError> {
  const real = await lookAt(path)
  return real === 'silent' ? { error: 'NOT_FOUND' } : real
}

/** Link a folder as a Codex profile, persisted on this machine so it survives future requests. */
export async function linkCodexProfile(path: string): Promise<CodexProfile | CodexHomeError> {
  const real = await realFolder(path)
  if (typeof real !== 'string') return real
  const linked = linkedPathsToChange()
  linked.add(real)
  writeLinkedPaths(linked)
  return { path: real, label: profileLabel(real) }
}

/** Take a folder off the list, by the text it is listed as. With none, the list is not written. */
export async function unlinkCodexProfile(path: string): Promise<{ unlinked: boolean }> {
  const linked = linkedPathsToChange()
  if (!linked.delete(path)) return { unlinked: false }
  writeLinkedPaths(linked)
  return { unlinked: true }
}

/** The Codex account that needs no CODEX_HOME: an inherited CODEX_HOME, or ~/.codex. */
export function defaultCodexHome(home: string = accountHome(), environment: Record<string, string | undefined> = process.env): string {
  const folder = environment.CODEX_HOME || join(home, '.codex')
  try { return realpathSync(folder) } catch { return folder }
}

function processEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value
  }
  return environment
}

/** [look]'s answer, or `late` once [by] (Date.now()) has passed: the look goes on, and `answered` holds it alone. */
async function before<T>(look: Promise<T>, by: number): Promise<T | 'late'> {
  if (by === Infinity) return look
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), Math.max(0, by - Date.now())) })
  try { return await Promise.race([look, late]) } finally { clearTimeout(timer) }
}

/**
 * Every Codex profile this machine lists: previously linked folders, `observedPaths` (Codex
 * homes the caller already knows about from this same machine's other Codex agents), and freshly
 * discovered folders. Never rejects — a discovery scan that fails still returns the linked/observed
 * folders that resolved fine, marked incomplete. [by] (Date.now()), for a caller that is waited for: the folders not
 * looked at by then are left out, and the listing is not complete.
 */
export async function listCodexProfiles(
  observedPaths: readonly string[] = [],
  /** Injectable for tests only; production always discovers this machine's own home/environment. */
  discoveryOptions: { home: string; environment: Record<string, string> } = {
    home: accountHome(),
    environment: processEnvironment(),
  },
  by = Infinity,
): Promise<CodexProfileList> {
  const candidates = new Set<string>([...readLinkedPaths(), ...observedPaths])
  let complete = false
  try {
    const found = await discoverCodexProfiles(discoveryOptions)
    for (const path of found.paths) {
      candidates.add(path)
    }
    complete = found.complete
  } catch {
    // A discovery failure must not hide linked/observed profiles that are still good.
  }
  const profiles = new Map<string, CodexProfile>()
  // Each looked at without waiting on a disk that doesn't answer (lookAt): a folder there is left out of this list, which is
  // then not whole, as it may be there still.
  for (const path of candidates) {
    const real = await before(lookAt(path), by)
    if (real === 'late') { complete = false; break }
    if (real === 'silent') complete = false
    // A vanished folder or a malformed persisted entry must not be offered as a working profile.
    else if (typeof real === 'string') profiles.set(real, { path: real, label: profileLabel(real) })
  }
  return {
    profiles: [...profiles.values()].sort((a, b) => {
      const byLabel = a.label.toLowerCase().localeCompare(b.label.toLowerCase())
      return byLabel !== 0 ? byLabel : a.path.localeCompare(b.path)
    }),
    complete,
  }
}
