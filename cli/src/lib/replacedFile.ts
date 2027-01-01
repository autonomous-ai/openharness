/** Follows a file that is never written in place: every write puts another there (lib/secureState.ts `atomicWriteFile`). */
import { statSync, watch, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'

/** How soon it is tried again where it cannot be watched: no such folder yet, or no watches left. */
const UNWATCHED_MS = 10_000
/** A folder's watch may take so long to take hold (macOS), and hears nothing of before. */
const HOLDS_MS = 1_000
/** A busy Mac loses what changes in a folder and tells nobody: it is looked at so often besides. */
const LOST_MS = 30_000

/** Calls [look] when [path] may be another file, once in [soon] ms at most, until the returned function is called. */
export function watchReplaced(path: string, soon: number, look: () => void): () => void {
  let watcher: FSWatcher | null = null, folder = '', timer: NodeJS.Timeout | null = null, holds: NodeJS.Timeout | undefined, isOver = false
  /** Which one it is; '' where there is none. */
  const oneNow = (): { file: string; isFolder: boolean } => {
    try { const is = statSync(path, { bigint: true }); return { file: `${is.ino} ${is.birthtimeNs}`, isFolder: is.isDirectory() } } catch { return { file: '', isFolder: false } }
  }
  const lookIn = (ms: number): void => { if (!isOver) timer ??= setTimeout(() => { timer = null; arm(); look() }, ms) }
  /** Every write ends a watch; so each is followed by a new one, and only then read. A watch takes hold at the loop's next turn,
   *  and one whose file was replaced before that hears nothing ever again: it is looked at then. A folder's watch goes on
   *  while it is the same folder: a new one would miss what changes in it before that takes hold. */
  const arm = (): void => {
    const { file, isFolder } = oneNow(), check = (): void => { if (oneNow().file !== file) lookIn(soon) }
    if (watcher && isFolder && file === folder) return
    watcher?.close()
    watcher = null
    folder = isFolder ? file : ''
    clearTimeout(holds)
    try {
      // With no such file its folder tells when it comes.
      const armed = file ? watch(path, { persistent: false }, () => lookIn(soon))
        : watch(dirname(path), { persistent: false }, (_, name) => { if (!name || name === basename(path)) lookIn(soon) })
      armed.on('error', () => { folder = ''; lookIn(UNWATCHED_MS) })
      watcher = armed
    } catch { lookIn(UNWATCHED_MS); return }
    if (file) setImmediate(check)
    if (file && !isFolder) return
    const again = (ms: number): void => { holds = setTimeout(() => { again(LOST_MS); if (isFolder) lookIn(0); else check() }, ms).unref() }
    again(HOLDS_MS)
  }
  arm()
  return () => { isOver = true; watcher?.close(); clearTimeout(holds); if (timer) clearTimeout(timer) }
}
