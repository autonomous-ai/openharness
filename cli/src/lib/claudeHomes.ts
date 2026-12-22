/**
 * The Claude Code homes this machine lists: CLAUDE_CONFIG_DIR folders a Claude agent can be pointed at. The core asks in line
 * whether one is listed as a launch is asked (claudeHomeListed, core/agents/launches.ts), so this module holds that check and
 * the rules it shares with the list, and loads no Codex profile code (#4147, part of #1016), only Codex's own check of a home
 * (listedHomeOr); the list itself, which looks at every folder without waiting on any (#5896), linking a folder and a
 * reported id's folder are lib/claudeProfiles.ts, which the services that answer for profiles load.
 *
 * The default account (no CLAUDE_CONFIG_DIR) is always first, marked `default`; its id is the one every component uses for
 * it, `profileId(machine, 'claude', 'default')`. A profile's `path` is the folder as it was given or linked, which is what
 * Claude Code hashes for its Keychain item and what CLAUDE_CONFIG_DIR must hold; its id is of the real path.
 *
 * Its `label` is the folder's name, for the machine's owner alone: no profile leaves the machine.
 */

import { createHash } from 'crypto'
import { readdirSync, realpathSync, statSync } from 'fs'
import { basename, join, posix, sep, win32 } from 'path'
import { env } from '../config/env.js'
import { harnessPath } from '../config/harnessHome.js'
import { accountHome } from './accountHome.js'
import { listedCodexHome } from './codexHomes.js'
import { homeIsAbsolute } from '../engines/kit/homeAdoption.js'
import { hostPlatform } from '../engines/kit/windowsFiles.js'
import { hardenPrivateStateFileIfPresent, jsonArray, readState, requireState } from './secureState.js'

export interface ClaudeProfile {
  id: string
  path: string
  label: string
  /** Set on the default account alone. */
  default?: true
}

export type ClaudeProfileError = { error: 'INVALID_PATH' | 'NOT_FOUND' }

/** The folders linked by hand (lib/claudeProfiles.ts linkClaudeProfile). */
export const LINKED_FILE = join(env.ADAPTER_DATA_DIR, 'claude-profiles.json')
export const MAX_LINKED = 256
/** At most this many entries of a folder searched for profiles are read. */
export const MAX_ENTRIES = 512
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/
const ORCA_HOME_RE = /\/claude-profiles\/([0-9a-f][0-9a-f-]*)\/home$/i

/** Opaque, stable per machine: no path or account name leaves the machine through it. */
export function profileId(machineId: string, engine: 'claude' | 'codex', realpath: string): string {
  return createHash('sha256').update(`${machineId}:${engine}:${realpath}`).digest('hex').slice(0, 16)
}

function harnessFolder(home: string): string {
  return harnessPath('claude-profiles', home) + sep
}

/** The folder's name, never the account's: Harness reads no sign-in (loginReads.spec.ts), so not the account's name either. */
function folderLabel(path: string, home: string): string {
  const orca = ORCA_HOME_RE.exec(path)
  return orca ? `Orca ${orca[1].slice(0, 4)}` : path.startsWith(harnessFolder(home)) ? `Claude ${basename(path)}` : basename(path)
}

export function profileFor(machineId: string, path: string, real: string, home: string, isDefault = false): ClaudeProfile {
  return {
    id: profileId(machineId, 'claude', isDefault ? 'default' : real),
    ...(isDefault ? { default: true as const } : {}),
    path,
    label: folderLabel(path, home),
  }
}

export function readLinkedPaths(): Set<string> {
  try {
    // A list another account could write is not this reader's to set aside: no list, and the writer refuses it too.
    hardenPrivateStateFileIfPresent(LINKED_FILE, 1024 * 1024)
  } catch {
    return new Set()
  }
  const read = readState(LINKED_FILE, 'cache', jsonArray)
  return linkedIn(read.state === 'ok' ? read.value : [])
}

/** The paths a link starts from. Throws when another account could write the list, or it cannot be read now
 *  (StateFileUnreadable): read as none, the link would drop every other profile. */
export function linkedPathsToChange(): Set<string> {
  hardenPrivateStateFileIfPresent(LINKED_FILE, 1024 * 1024)
  return linkedIn(requireState(LINKED_FILE, jsonArray, 'cache') ?? [])
}

const linkedIn = (list: unknown[]): Set<string> => new Set(list.filter((p): p is string => typeof p === 'string').slice(0, MAX_LINKED))

/** Text no folder's path may be, as given or real: over 4096 characters, or with a control character. Asked here and by the
 *  links' looks (lib/claudeProfiles.ts, lib/codexProfiles.ts), which are async. */
export const pathRefused = (path: string): boolean => path.length > 4096 || CONTROL_CHARS_RE.test(path)

/** A folder's real path, checked as the links and the list check one (lib/codexProfiles.ts realFolder), in line. */
function resolveFolder(path: string): string | ClaudeProfileError {
  if (!homeIsAbsolute(path) || pathRefused(path)) return { error: 'INVALID_PATH' }
  try {
    if (!statSync(path).isDirectory()) return { error: 'NOT_FOUND' }
    const resolved = realpathSync(path)
    return pathRefused(resolved) ? { error: 'INVALID_PATH' } : resolved
  } catch {
    return { error: 'NOT_FOUND' }
  }
}

/** A folder found by its name is a profile once it holds one of these files. */
export const PROFILE_FILES = ['.claude.json', 'settings.json']

function holdsProfile(folder: string): boolean {
  return PROFILE_FILES.some((name) => {
    try {
      return statSync(join(folder, name)).isFile()
    } catch {
      return false
    }
  })
}

/** Where the person's own profiles are found by their names: the inherited CLAUDE_CONFIG_DIR, and of each folder searched,
 *  the entries its rule takes (conventional `~/.claude-*` folders, and the homes another app makes for each profile). Not
 *  Harness's own `claude-profiles`: one of those is a profile while it is on the list (#5896), as its make links it before
 *  anything launches there, and one Remove left or an old Desktop made and never linked is none. With no look at any:
 *  claudeHomeListed and the list (lib/claudeProfiles.ts) each look in their own way. */
export function namedFolders(home: string, environment: NodeJS.ProcessEnv): {
  inherited?: string
  searched: { folder: string; take: (name: string) => string | undefined }[]
} {
  const orca = join(home, 'Library', 'Application Support', 'orca', 'claude-profiles')
  return {
    inherited: environment.CLAUDE_CONFIG_DIR || undefined,
    searched: [
      { folder: home, take: (name) => name.startsWith('.claude-') ? join(home, name) : undefined },
      { folder: orca, take: (name) => join(orca, name, 'home') },
    ],
  }
}

function entries(folder: string): string[] {
  try {
    return readdirSync(folder).slice(0, MAX_ENTRIES)
  } catch {
    return []
  }
}

function named(home: string, environment: NodeJS.ProcessEnv): string[] {
  const { inherited, searched } = namedFolders(home, environment)
  return [...(inherited ? [inherited] : []), ...searched.flatMap(({ folder, take }) => entries(folder).flatMap((name) => take(name) ?? []))]
}

/**
 * Whether [claudeHome] may be handed to an agent as its CLAUDE_CONFIG_DIR: a profile this machine lists (the default account
 * has none). A folder under Harness's `claude-profiles` is one by the list alone (#5896): a removed account's, gone or not,
 * is no home. Any other path would be written into (hooks, folder trust) and adopted for good (core/agents/launches.ts). It
 * is found by its text, which is what is launched, and then looked at alone: another home may be on a volume that does not
 * answer. So a folder listed by another text is taken by either.
 */
export function claudeHomeListed(claudeHome: string, options: { home?: string; environment?: NodeJS.ProcessEnv } = {}): boolean {
  const home = options.home ?? accountHome()
  if (!readLinkedPaths().has(claudeHome)
    && !(named(home, options.environment ?? process.env).includes(claudeHome) && holdsProfile(claudeHome))) return false
  const real = resolveFolder(claudeHome)
  return typeof real === 'string' && real !== resolveFolder(home)
}

/**
 * [home] when this machine lists it for [engine], else null: System default, which an agent on a home no longer listed goes
 * back to (#5895). Null stays null. A listed home is there: each list's check looks at the folder.
 */
export function listedHomeOr(engine: 'claude' | 'codex', home: string | null, options: { home?: string; environment?: NodeJS.ProcessEnv } = {}): string | null {
  if (home === null) return null
  if (engine === 'codex') return listedCodexHome(home) === null ? null : home
  return claudeHomeListed(home, options) ? home : null
}

/**
 * Whether [claudeHome], a home this machine does not list, names by its text a folder under Harness's `claude-profiles`
 * (harnessPath: `~/.harness`'s, or the XDG data root's on Linux), there or not. An old Desktop's "Add Claude account" (before
 * #5722) names one, creates an agent in it to `/login`, and Claude Code makes the folder at that `/login`: on System default
 * that `/login` would replace System default's sign-in. So a create into one is refused (core/agents/launches.ts), where one
 * into any other unlisted home starts on System default (#5896). Its caller asks it only of a home claudeHomeListed refused,
 * so the list is read once. Its text alone, resolved, and on Windows in any letters: a Desktop there names
 * `C:\Users\u/.harness/claude-profiles/1`.
 */
export function underHarnessProfiles(claudeHome: string, options: { home?: string } = {}): boolean {
  const windows = hostPlatform() === 'win32', path = windows ? win32 : posix
  const spelled = (text: string): string => windows ? text.toLowerCase() : text
  const folder = path.resolve(harnessPath('claude-profiles', options.home ?? accountHome())) + path.sep
  return spelled(path.resolve(claudeHome)).startsWith(spelled(folder))
}
