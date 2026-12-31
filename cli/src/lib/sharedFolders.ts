/** The folders a computer's owner shares with guests, as the sharing service keeps them (services/sharedMachines.ts). */
import { isAbsolute, join, parse, resolve } from 'node:path'
import type { SharedFolder } from './guestAccounts.js'
import { jsonObject, requireState } from './secureState.js'

/** This computer's sharing, in the daemon's data folder. */
export const SHARE_POLICY_FILE = 'shared-machines.json'
/** The most folders the owner shares with guests. */
export const SHARED_FOLDERS_MAX = 20

/** Folders as the owner shares them: full paths, each once, never /; null when one is not. One a line in the
 *  helper's record, so a name may hold no tab or newline. */
export function normalizeFolders(raw: unknown): SharedFolder[] | null {
  if (!Array.isArray(raw) || raw.length > SHARED_FOLDERS_MAX) return null
  const folders: SharedFolder[] = []
  for (const folder of raw) {
    const { path, write } = (folder ?? {}) as { path?: unknown; write?: unknown }
    if (typeof path !== 'string' || !isAbsolute(path) || path.length > 4096 || /[\t\n\r\0]/.test(path) || typeof write !== 'boolean') return null
    const resolved = resolve(path)
    if (resolved === parse(resolved).root || folders.some((f) => f.path === resolved)) return null
    folders.push({ path: resolved, write })
  }
  return folders
}

/** The folders guests may change. Throws where the sharing can't be read or a folder in it is not right, so that nobody takes it for none, and leaves
 *  the file as it is: the sharing service sets a damaged one aside. */
export function foldersSharedForEdit(dataDir: string): string[] {
  const folders = normalizeFolders(requireState(join(dataDir, SHARE_POLICY_FILE), jsonObject)?.folders ?? [])
  if (!folders) throw new Error('a shared folder is not right')
  return folders.flatMap(({ path, write }) => write ? [path] : [])
}
