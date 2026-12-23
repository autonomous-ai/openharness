/**
 * Claude profiles — listing and linking a CLAUDE_CONFIG_DIR folder on this machine, the Claude counterpart of
 * `codexProfiles.ts` (same persistence, same "answered on the machine in question"), and what a reported profile id stands
 * for, for either engine. The core's own check of one home is lib/claudeHomes.ts, which the core loads without this
 * module's Codex profile code (#4147).
 */

import { randomUUID } from 'crypto'
import { closeSync, constants, fchmodSync, fsyncSync, openSync, renameSync, writeFileSync } from 'fs'
import { readdir, stat } from 'fs/promises'
import { join } from 'path'
import { answered } from '../accounts/answered.js'
import { env } from '../config/env.js'
import { LINKED_FILE, linkedPathsToChange, MAX_ENTRIES, MAX_LINKED, namedFolders, PROFILE_FILES, profileFor, profileId,
  readLinkedPaths, type ClaudeProfile, type ClaudeProfileError } from './claudeHomes.js'
import { defaultCodexHome, listCodexProfiles, realFolder } from './codexProfiles.js'
import { removeQuietly } from './removePath.js'
import { hardenPrivateStateFileIfPresent, secureStateDirectory } from './secureState.js'
import { accountHome } from './accountHome.js'

function writeLinkedPaths(paths: Set<string>): void {
  secureStateDirectory(env.ADAPTER_DATA_DIR)
  hardenPrivateStateFileIfPresent(LINKED_FILE)
  const temporary = `${LINKED_FILE}.${process.pid}.${randomUUID()}.tmp`
  let renamed = false
  try {
    const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try {
      writeFileSync(fd, JSON.stringify([...paths].slice(0, MAX_LINKED), null, 2))
      fchmodSync(fd, 0o600)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, LINKED_FILE)
    renamed = true
  } finally {
    if (!renamed) removeQuietly(temporary)
  }
}

/** Link a folder as a Claude profile, persisted on this machine so it survives future requests. */
export async function linkClaudeProfile(path: string, machineId: string): Promise<{ profile: ClaudeProfile } | ClaudeProfileError> {
  const resolved = await realFolder(path)
  if (typeof resolved !== 'string') return resolved
  const linked = linkedPathsToChange()
  linked.add(path)
  writeLinkedPaths(linked)
  return { profile: profileFor(machineId, path, resolved, accountHome()) }
}

/** Take a folder off the list, by the text it is listed as (the path as it was linked). With none, the list is not written. */
export async function unlinkClaudeProfile(path: string): Promise<{ unlinked: boolean }> {
  const linked = linkedPathsToChange()
  if (!linked.delete(path)) return { unlinked: false }
  writeLinkedPaths(linked)
  return { unlinked: true }
}

/** The folders found by their names (claudeHomes.ts namedFolders) that hold a profile's file. Each look goes through
 *  `answered`: a folder on a disk that doesn't answer is not found this time. */
async function found(home: string, environment: NodeJS.ProcessEnv): Promise<string[]> {
  const { inherited, searched } = namedFolders(home, environment)
  const named = inherited ? [inherited] : []
  for (const { folder, take } of searched) {
    const names = await answered(folder, () => readdir(folder)).catch((): string[] => [])
    for (const name of names.slice(0, MAX_ENTRIES)) {
      const path = take(name)
      if (path) named.push(path)
    }
  }
  const holding: string[] = []
  for (const folder of named) {
    for (const name of PROFILE_FILES) {
      const file = join(folder, name)
      if (await answered(file, () => stat(file)).then((st) => st.isFile(), () => false)) {
        holding.push(folder)
        break
      }
    }
  }
  return holding
}

/**
 * Every Claude profile this machine lists: the default account, linked folders and found ones, as the core takes a home
 * (claudeHomes.ts claudeHomeListed). Of `observedPaths` (folders the caller already knows from this machine's other agents)
 * only those: any other, as one an agent ran in before its account was removed, would start on System default (#5896). An
 * observed one is kept before another found text of its folder. Never rejects; a folder that vanished, is malformed or is on a
 * disk that doesn't answer is just not listed. One look at a time, each through `answered`: a volume that is gone holds the
 * list for one wait (answered.ts), and every other look there is refused at once (#5896).
 */
export async function listClaudeProfiles(
  observedPaths: readonly string[] = [],
  options: { home?: string; environment?: NodeJS.ProcessEnv; machineId: string },
): Promise<ClaudeProfile[]> {
  const home = options.home ?? accountHome()
  const linked = [...readLinkedPaths()], named = await found(home, options.environment ?? process.env)
  const taken = new Set([...linked, ...named])
  const candidates = new Set<string>([...linked, ...observedPaths.filter((path) => taken.has(path)), ...named])
  const own = await realFolder(home)
  const defaultReal = typeof own === 'string' ? own : home
  const profiles = new Map<string, ClaudeProfile>()
  for (const candidate of candidates) {
    const resolved = await realFolder(candidate)
    // De-duplicated by the real folder; the path kept is the first one given.
    if (typeof resolved === 'string' && resolved !== defaultReal && !profiles.has(resolved)) {
      profiles.set(resolved, profileFor(options.machineId, candidate, resolved, home))
    }
  }
  const others = [...profiles.values()].sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()) || a.path.localeCompare(b.path))
  return [profileFor(options.machineId, home, defaultReal, home, true), ...others]
}

/**
 * Whether [id] names [engine]'s default account on this machine: the literal 'default', which an older backend sends, its
 * reported id, or for Codex the id of the default home's path, which a native Codex launch once reported.
 */
function namesDefaultAccount(
  engine: 'claude' | 'codex', id: string, machineId: string, options: { home?: string; environment?: NodeJS.ProcessEnv } = {},
): boolean {
  return id === 'default' || id === profileId(machineId, engine, 'default')
    || (engine === 'codex' && id === profileId(machineId, engine, defaultCodexHome(options.home, options.environment)))
}

/**
 * The folder a reported profile id stands for: 'default' for the engine's default account (the literal 'default', which an
 * older backend sends, or its reported id), a path for a profile this machine still has, null for an unknown or gone one.
 */
export async function profileHome(
  engine: string, id: string, machineId: string, options: { home?: string; environment?: NodeJS.ProcessEnv } = {},
): Promise<string | 'default' | null> {
  if (engine !== 'claude' && engine !== 'codex') return null
  if (namesDefaultAccount(engine, id, machineId, options)) return 'default'
  if (engine === 'claude') return (await listClaudeProfiles([], { ...options, machineId })).find((p) => p.id === id)?.path ?? null
  const discovery = options.home ? { home: options.home, environment: (options.environment ?? {}) as Record<string, string> } : undefined
  return (await listCodexProfiles([], discovery)).profiles.find((p) => profileId(machineId, 'codex', p.path) === id)?.path ?? null
}

