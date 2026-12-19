/** Another way to write a folder's path, with no link in it: what a person types, and what Node's JS `realpathSync` keeps. */
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export const SPELLINGS = ['other letters', 'its 8.3 short name'] as const
export type Spelling = typeof SPELLINGS[number]

/** [folder], which is there, spelled that way; its long name where it was given by a short one, as a runner's TEMP is
 *  (RUNNER~1). Null where this computer's disk has no such spelling: the case is skipped there. */
export function spelled(folder: string, way: Spelling): string | null {
  const real = realpathSync.native(folder)
  if (way === 'other letters') {
    const name = basename(folder), other = join(dirname(folder), name === name.toUpperCase() ? name.toLowerCase() : name.toUpperCase())
    // A disk that tells letters apart has nothing by that name.
    try { return realpathSync.native(other) === real ? other : null } catch { return null }
  }
  if (process.platform !== 'win32') return null
  const isSame = (path: string) => path.toLowerCase() === folder.toLowerCase()
  if (!isSame(real)) return real
  const short = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${folder}") do @echo %~sI`], { encoding: 'utf8', windowsVerbatimArguments: true }).stdout.trim()
  return isSame(short) ? null : short
}
