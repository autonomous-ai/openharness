/**
 * Codex profiles — CODEX_HOME folders this machine can point a Codex agent at.
 *
 * Runs entirely on whatever machine the CLI is on (see `backendSocket.ts`'s `codex_profiles_list`
 * and `codex_profile_link` cases), which is what makes this work for a remote machine: the desktop
 * app never touches a filesystem itself, it only renders what this reports. Ported from the Flutter
 * desktop app's `lib/core/codex_profiles.dart`, whose discovery half moved to `codexProfileDiscovery.ts`
 * and whose "linked" persistence moved from the app's own local storage (which could not mean
 * anything for a remote machine) to this machine's own state directory.
 */

import { realpathSync } from 'fs'
import { join, resolve, sep } from 'path'
import { env } from '../config/env.js'
import { LINKED_FILE, MAX_LINKED, linkedPathsToChange, readLinkedCodexHomes, readLinkedPaths, resolveCodexProfilePath, type CodexProfile, type CodexProfileError } from './codexHomes.js'
import { discoverCodexProfiles } from './codexProfileDiscovery.js'
import { atomicWriteJson, secureStateDirectory } from './secureState.js'
import { accountHome } from './accountHome.js'

/** The profiles a listing found; `complete` is false when discovery was cut off at its bound or failed. */
export interface CodexProfileList {
  profiles: CodexProfile[]
  complete: boolean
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
}

function realOrNull(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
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
    for (const home of own()) {
      let resolved = reals.get(home)
      if (resolved === undefined) reals.set(home, resolved = real(home))
      homes.add(home)
      if (resolved !== null) homes.add(resolved)
    }
    for (const home of linked) homes.add(home)
    // A stable sort: of two homes as deep, the one listed first stays first.
    trusted = [...homes].map((home) => {
      const sessions = resolve(home, 'sessions')
      return { home, sessions, depth: sessions.split(sep).filter(Boolean).length }
    }).sort((a, b) => b.depth - a.depth).map(({ home, sessions }) => ({ home, sessions }))
    return trusted
  }
}

/** Link a folder as a Codex profile, persisted on this machine so it survives future requests. */
export function linkCodexProfile(path: string): CodexProfile | CodexProfileError {
  const profile = resolveCodexProfilePath(path)
  if ('error' in profile) return profile
  const linked = linkedPathsToChange()
  linked.add(profile.path)
  writeLinkedPaths(linked)
  return profile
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

/**
 * Every Codex profile this machine lists: previously linked folders, `observedPaths` (Codex
 * homes the caller already knows about from this same machine's other Codex agents), and freshly
 * discovered folders. Never rejects — a discovery scan that fails still returns the linked/observed
 * folders that resolved fine, marked incomplete.
 */
export async function listCodexProfiles(
  observedPaths: readonly string[] = [],
  /** Injectable for tests only; production always discovers this machine's own home/environment. */
  discoveryOptions: { home: string; environment: Record<string, string> } = {
    home: accountHome(),
    environment: processEnvironment(),
  },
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
  for (const path of candidates) {
    const resolved = resolveCodexProfilePath(path)
    // A vanished folder or a malformed persisted entry must not be offered as a working profile.
    if (!('error' in resolved)) profiles.set(resolved.path, resolved)
  }
  return {
    profiles: [...profiles.values()].sort((a, b) => {
      const byLabel = a.label.toLowerCase().localeCompare(b.label.toLowerCase())
      return byLabel !== 0 ? byLabel : a.path.localeCompare(b.path)
    }),
    complete,
  }
}
