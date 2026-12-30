/** Follows a file that is never written in place: every write puts another there (lib/secureState.ts `atomicWriteFile`). */
import { statSync, watch, type FSWatcher } from 'node:fs'

/** How soon it is tried again where it cannot be watched: no such file yet, or no watches left. */
const UNWATCHED_MS = 10_000

/** Calls [look] when [path] may be another file, once in [soon] ms at most, until the returned function is called. */
export function watchReplaced(path: string, soon: number, look: () => void): () => void {
  let watcher: FSWatcher | null = null, timer: NodeJS.Timeout | null = null, isOver = false
  const fileNow = (): bigint => { try { return statSync(path, { bigint: true }).ino } catch { return 0n } }
  const lookIn = (ms: number): void => { if (!isOver) timer ??= setTimeout(() => { timer = null; arm(); look() }, ms) }
  /** Every write ends a watch; so each is followed by a new one, and only then read. A watch takes hold at the loop's next turn,
   *  and one whose file was replaced before that hears nothing ever again: it is looked at then. */
  const arm = (): void => {
    watcher?.close()
    watcher = null
    const file = fileNow()
    try {
      const armed = watch(path, { persistent: false }, () => lookIn(soon))
      armed.on('error', () => lookIn(UNWATCHED_MS))
      watcher = armed
    } catch { lookIn(UNWATCHED_MS); return }
    setImmediate(() => { if (fileNow() !== file) lookIn(soon) })
  }
  arm()
  return () => { isOver = true; watcher?.close(); if (timer) clearTimeout(timer) }
}
