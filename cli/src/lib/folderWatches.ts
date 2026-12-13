/**
 * chokidar's folder watches, held on one worker thread. chokidar watches each folder with fs.watch, which libuv runs on
 * FSEvents on macOS, in one stream for every folder a thread watches: closing one folder's watch while others stay open
 * stops that stream and starts it again for the rest, and the thread that closes it waits until FSEvents is done. On a
 * busy Mac that took 12-91 s a folder and 170 s for a workspace of 44 folders, while the DSH viewers' process answered
 * nothing: every remote viewer stream, every agent's URL and verdict, and the Store waited behind it (#4917).
 *
 * Here a folder is watched and closed on the worker, which says each change back, and chokidar hears it as from its
 * own watch: it reads the folder again, says the change raw, and tells the watch of the file or folder the change names,
 * in case that one missed it. chokidar starts a folder's watch right after its first read; here the watch runs later, so
 * the worker says when it does and chokidar reads the folder again then, or a file made between went unheard. A file's
 * watch stays on this thread, where closing one takes well under a millisecond (kqueue on macOS), and still hears the
 * file's own changes. The same on every platform, so there is one way.
 *
 * The worker never holds the process open. Its exit still waits for the worker, as Node joins every worker when the
 * process exits, and a worker's last act is to close the folder watches it still holds.
 */
import { statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { FSWatcher } from 'chokidar'

/** What every folder watch fails with, and the line says, when the worker ends without being asked. */
const WORKER_EXITED = 'FOLDER_WATCH_WORKER_EXITED'

// CommonJS, evaluated in the worker: chokidar is bundled into the CLI and cannot load there, so the worker runs fs.watch
// itself. Node closes a watch that failed before it says so. On Windows a folder deleted under its watch fails with EPERM,
// which chokidar counts as no error once the folder is gone, and so does this.
const WORKER_SOURCE = `
const { parentPort } = require('node:worker_threads')
const { closeSync, openSync, watch } = require('node:fs')
const watches = new Map()
const fail = (id, error) => parentPort.postMessage({ id, error: { code: error.code, message: error.message } })
parentPort.on('message', ({ id, path, close }) => {
  if (close !== undefined) { watches.get(close)?.close(); watches.delete(close); return }
  try {
    const watcher = watch(path, (event, name) => parentPort.postMessage({ id, event, name }))
    watcher.on('error', (error) => {
      watches.delete(id)
      if (process.platform === 'win32' && error.code === 'EPERM') { try { closeSync(openSync(path, 'r')) } catch { return } }
      fail(id, error)
    })
    watches.set(id, watcher)
    parentPort.postMessage({ id, running: true })
  } catch (error) { fail(id, error) }
})
`

interface FolderWatch {
  path: string
  /** chokidar's listener for the folder, which reads it again. */
  changed: (path: string) => unknown
  /** The error handler of the chokidar watcher the folder is in. */
  failed: (error: unknown) => void
  /** Its raw event, which says a change as fs.watch names it. */
  raw: (event: string, name: string | null, details: { watchedPath: string }) => void
  /** The listeners of the watcher's watches, by full path. */
  named: Named
}

/** What the worker says of a folder watch: that it runs, a change as fs.watch names it, or its failure. */
interface Said { id: number; running?: true; event: string; name: string | null; error?: { code?: string; message: string } }

type Listener = (path: string) => unknown
/** One watcher's listeners of each path it watches, file or folder, by full path: a folder's change that names one tells
 *  it too. One watcher's only: chokidar holds one fs.watch of a path however many watchers ask and tells each listener
 *  once, and here each watcher's folder has a watch of its own. */
type Named = Map<string, Set<Listener>>

let worker: Worker | null = null
let nextId = 0
/** The folder watches the worker holds, by id. */
const held = new Map<number, FolderWatch>()
let unavailableSaid = false

function start(): Worker {
  // None of the process's own flags: a worker takes them by default, and one run with `--input-type=module` read its
  // CommonJS as a module and ended at once, every folder watch with it (found by this file's callers' specs).
  const started = new Worker(WORKER_SOURCE, { eval: true, execArgv: [] })
  started.on('message', ({ id, running, event, name, error }: Said) => {
    const watch = held.get(id)
    if (!watch) return // Closed since.
    if (!error) {
      // What chokidar's own folder watch does with a change; once it runs, a read for what changed since the first.
      watch.changed(watch.path)
      if (running) return
      watch.raw(event, name, { watchedPath: watch.path })
      if (name && name !== watch.path) {
        const named = join(watch.path, name)
        for (const told of [...watch.named.get(resolve(named)) ?? []]) told(named)
      }
      return
    }
    held.delete(id)
    watch.failed(Object.assign(new Error(error.message), { code: error.code }))
  })
  // An error the worker did not catch ends it, and its exit says so.
  started.on('error', () => {})
  started.once('exit', (code) => {
    worker = null
    const lost = [...held.values()]
    held.clear()
    console.log(`[watch] ${WORKER_EXITED} · code ${code} · ${lost.length} folder watches stopped`)
    // Each watcher is told once, however many of its folders were here, and its owner logs it (the viewer's and the
    // verdict's watch errors). A folder watched after this starts another worker.
    const error = Object.assign(new Error('the folder watch worker exited'), { code: WORKER_EXITED })
    for (const failed of new Set(lost.map((watch) => watch.failed))) failed(error)
  })
  // The viewers' link to the core holds their process open, not this. After the listeners: adding a 'message' listener
  // refs a worker again (lib/offThreadExec.ts).
  started.unref()
  return started
}

/** The same watcher, with each folder it watches watched on the worker. Asked at the one place chokidar starts a watch;
 *  the member is chokidar's private one: this file's spec fails when an upgrade loses it, and a line says so where one did. */
export function watchFoldersOffThread(watcher: FSWatcher): FSWatcher {
  const handler = watcher._nodeFsHandler
  const watch = handler?._watchWithNodeFs
  if (!watch) {
    if (!unavailableSaid) console.log('[watch] folder watch worker unavailable')
    unavailableSaid = true
    return watcher
  }
  const named: Named = new Map()
  handler._watchWithNodeFs = (path, listener) => {
    // Polled (CHOKIDAR_USEPOLLING), a folder is read on a timer and never watched.
    if (handler.fsw.options.usePolling) return watch.call(handler, path, listener)
    if (!isFolder(path)) return toldByName(named, path, listener, watch.call(handler, path, listener))
    // What chokidar's own does first: the folder is one its parent holds.
    handler.fsw._getWatchedDir(dirname(path)).add(basename(path))
    const id = nextId++
    const raw = handler.fsw._emitRaw as FolderWatch['raw']
    held.set(id, { path, changed: listener, failed: handler._boundHandleError, raw, named })
    const holder = worker ?? (worker = start())
    holder.postMessage({ id, path })
    return toldByName(named, path, listener, () => { if (held.delete(id)) holder.postMessage({ close: id }) })
  }
  return watcher
}

/** A watch, which its parent folder's change that names it also tells, as chokidar's own folder watch does. */
function toldByName(named: Named, path: string, listener: Listener, close: (() => void) | undefined): (() => void) | undefined {
  if (!close) return close
  const full = resolve(path)
  const listeners = named.get(full) ?? new Set()
  named.set(full, listeners.add(listener))
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && named.get(full) === listeners) named.delete(full)
    close()
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false // Not there: chokidar's own watch fails at once, with nothing to close.
  }
}
