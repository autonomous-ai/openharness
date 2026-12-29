import { statSync } from 'node:fs'

const LATELY_MS = 7 * 24 * 60 * 60_000

/** Whether what is at [path] was written within the last seven days. A time still to come, of a clock that was set back, is lately too. */
export function writtenLately(path: string): boolean {
  const found = statSync(path, { throwIfNoEntry: false })
  return found !== undefined && Date.now() - found.mtimeMs < LATELY_MS
}
