/** Follows a file that is never written in place: every write puts another there (lib/secureState.ts `atomicWriteFile`). */
import { statSync, watch, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'

/** How soon it is tried again where it cannot be watched: no such folder yet, or no watches left. */
const UNWATCHED_MS = 10_000
/** A folder's watch may take so long to take hold (macOS), and hears nothing of before. */
const HOLDS_MS = 1_000

/** Calls [look] when [path] may be another file, once in [soon] ms at most, until the returned function is called. */
export function watchReplaced(path: string, soon: number, look: () => void): () => void {
  let watcher: FSWatcher | null = null, timer: NodeJS.Timeout | null = null, holds: NodeJS.Timeout | undefined, isOver = false
  const fileNow = (): bigint => { try { return statSync(path, { bigint: true }).ino } catch { return 0n } }
  const lookIn = (ms: number): void => { if (!isOver) timer ??= setTimeout(() => { timer = null; arm(); look() }, ms) }
  /** Every write ends a watch; so each is followed by a new one, and only then read. A watch takes hold at the loop's next turn,
   *  and one whose file was replaced before that hears nothing ever again: it is looked at then. */
  const arm = (): void => {
    watcher?.close()
    watcher = null
    clearTimeout(holds)
    const file = fileNow(), check = (): void => { if (fileNow() !== file) lookIn(soon) }
    try {
      // With no such file its folder tells when it comes.
      const armed = file ? watch(path, { persistent: false }, () => lookIn(soon))
        : watch(dirname(path), { persistent: false }, (_, name) => { if (!name || name === basename(path)) lookIn(soon) })
      armed.on('error', () => lookIn(UNWATCHED_MS))
      watcher = armed
    } catch { lookIn(UNWATCHED_MS); return }
    if (file) setImmediate(check)
    else holds = setTimeout(check, HOLDS_MS)
  }
  arm()
  return () => { isOver = true; watcher?.close(); clearTimeout(holds); if (timer) clearTimeout(timer) }
}
