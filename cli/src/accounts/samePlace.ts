/**
 * Whether two names are one place, as history is shared (claudeHistory.ts, #5934). A move between two folders that are one,
 * a link or a bind mount from one into the other, finds each file there already, and dropping the name it came by would drop
 * its only one: a conversation lost. So a folder is never merged into itself, nor into a folder inside it or around it, and
 * a file's name goes only where another folder holds the same file.
 */
import { lstat, realpath, stat } from 'node:fs/promises'
import { dirname, sep } from 'node:path'

/** Whether [a] and [b] are one place, or one is inside the other: by their real paths, and by the folder itself, as a bind
 *  mount shows it under a path of its own. One that is not there is no place. */
export async function overlapping(a: string, b: string): Promise<boolean> {
  const [realA, realB] = await Promise.all([realpath(a).catch(missing), realpath(b).catch(missing)])
  if (realA === null || realB === null) return false
  if (realA === realB || inside(realA, realB) || inside(realB, realA)) return true
  const [statA, statB] = await Promise.all([stat(realA, { bigint: true }), stat(realB, { bigint: true })])
  return statA.dev === statB.dev && statA.ino === statB.ino
}

/** Whether [into] gives [at]'s file a name of its own: the same file, in another folder. False for one name reached two ways,
 *  as through a link to [at]'s folder, which removing [at] would take away. */
export async function anotherName(at: string, into: string): Promise<boolean> {
  const [file, there] = await Promise.all([lstat(at, { bigint: true }), lstat(into, { bigint: true })])
  if (file.dev !== there.dev || file.ino !== there.ino || file.nlink < 2n) return false
  const [from, to] = await Promise.all([stat(dirname(at), { bigint: true }), stat(dirname(into), { bigint: true })])
  return from.dev !== to.dev || from.ino !== to.ino
}

const inside = (path: string, folder: string): boolean => path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`)

const missing = (error: unknown): null => {
  if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
  throw error
}
