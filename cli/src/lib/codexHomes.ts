/**
 * The Codex homes the person linked on this machine (`codex-profiles.json`), read, and a folder checked as one. The core asks
 * this in line as a launch names a home, as it asks lib/claudeHomes.ts for Claude Code, so this module loads no discovery of
 * the shell files: listing every profile and linking one are lib/codexProfiles.ts, which the services load.
 */

import { lstatSync, realpathSync, statSync } from 'fs'
import { join } from 'path'
import { env } from '../config/env.js'
import { homeIsAbsolute } from '../engines/kit/homeAdoption.js'
import { hostPlatform } from '../engines/kit/windowsFiles.js'
import { hardenPrivateStateFileIfPresent, jsonArray, probeState, readState, requireState } from './secureState.js'

export interface CodexProfile {
  path: string
  label: string
}

export type CodexProfileError = { error: 'INVALID_PATH' | 'NOT_FOUND' }

/** The folders linked by hand (lib/codexProfiles.ts linkCodexProfile). */
export const LINKED_FILE = join(env.ADAPTER_DATA_DIR, 'codex-profiles.json')
export const MAX_LINKED = 256
const LIST_MAX_BYTES = 1024 * 1024
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/

/** A path a link takes as given: absolute, at most 4096 characters, no control character. */
const wellFormed = (path: string): boolean => homeIsAbsolute(path) && path.length <= 4096 && !CONTROL_CHARS_RE.test(path)

/** A profile's folder name: on Windows past either separator; on a Mac or Linux a backslash is part of a name. */
export function profileLabel(path: string, platform: NodeJS.Platform = hostPlatform()): string {
  const parts = path.split(platform === 'win32' ? /[\\/]/ : '/').filter((p) => p.length > 0)
  return parts.length > 0 ? parts[parts.length - 1] : path
}

export function readLinkedPaths(): Set<string> {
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
 *  (StateFileUnreadable): read as none, the link would drop every other profile. */
export function linkedPathsToChange(): Set<string> {
  hardenPrivateStateFileIfPresent(LINKED_FILE, LIST_MAX_BYTES)
  return linkedIn(requireState(LINKED_FILE, jsonArray, 'cache') ?? [])
}

const linkedIn = (list: unknown[]): Set<string> => new Set(list.filter((p): p is string => typeof p === 'string').slice(0, MAX_LINKED))

/**
 * The homes the person linked, for a `codex queue` to run under. The queue loads the home's `config.toml`, so only
 * Harness's own records name a home: a list another account could write names none, and an entry no link could have
 * written (wellFormed) is none. Read-only, unlike `readLinkedPaths`: it never tightens the list's mode, and `probeState`
 * never sets an unparsable list aside.
 */
export function readLinkedCodexHomes(): string[] {
  let st
  try {
    st = lstatSync(LINKED_FILE)
  } catch {
    return []
  }
  const uid = process.getuid?.()
  // lstat: a link at the list is not a list. Windows has no mode bits; the data folder's place protects it there.
  if (!st.isFile() || (uid !== undefined && st.uid !== uid) || st.size > LIST_MAX_BYTES) return []
  if (process.platform !== 'win32' && (st.mode & 0o022) !== 0) return []
  const read = probeState(LINKED_FILE, jsonArray)
  return read.state === 'ok' ? [...linkedIn(read.value)].filter(wellFormed) : []
}

/** Validate + resolve a folder path the same way for both linking and re-checking a saved one. */
export function resolveCodexProfilePath(path: string): CodexProfile | CodexProfileError {
  if (!wellFormed(path)) return { error: 'INVALID_PATH' }
  let st
  try {
    st = statSync(path)
  } catch {
    return { error: 'NOT_FOUND' }
  }
  if (!st.isDirectory()) return { error: 'NOT_FOUND' }
  let resolved: string
  try {
    resolved = realpathSync(path)
  } catch {
    return { error: 'NOT_FOUND' }
  }
  if (resolved.length > 4096 || CONTROL_CHARS_RE.test(resolved)) return { error: 'INVALID_PATH' }
  return { path: resolved, label: profileLabel(resolved) }
}

/**
 * The real folder of [home] when anyone but the owner's app may name it as an agent's CODEX_HOME, else null: one the person
 * linked, or the machine's default. That folder is what is launched, never [home] itself: a link can be pointed elsewhere
 * once it was looked at. The list holds real paths, so only [home] and the default are looked at, never another linked home,
 * which may be on a volume that does not answer.
 */
export function listedCodexHome(home: string): string | null {
  const asked = resolveCodexProfilePath(home)
  if ('error' in asked) return null
  if (readLinkedCodexHomes().includes(asked.path)) return asked.path
  const own = resolveCodexProfilePath(env.CODEX_HOME)
  return !('error' in own) && own.path === asked.path ? asked.path : null
}
