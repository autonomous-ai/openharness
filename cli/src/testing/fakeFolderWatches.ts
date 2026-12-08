/**
 * fs.watch in the folder watch worker (lib/folderWatches.ts), made a fake that a case drives. A real folder's change
 * comes from FSEvents on macOS: on a busy Mac seconds late, or never when made while its stream starts again, so a case
 * that waited for one would be flaky; and a real folder's close holds the worker, and the process's exit, as long (#4917).
 *
 * The fake opens a folder as libuv does first, so one that cannot be opened fails as a real watch does, then watches
 * nothing. Over a BroadcastChannel, which every thread of a process shares, it says each folder it watches and closes,
 * and the case tells it a folder's change or ends the worker. No import of `node:worker_threads`: a spec mocks it.
 */
import { createRequire, syncBuiltinESMExports } from 'node:module'
import type { WorkerOptions } from 'node:worker_threads'

const CHANNEL = 'harness-fake-folder-watches'

/** Run in a worker before the worker's own source, so that its `fs.watch` is the fake. */
export const FAKE_FS_WATCH = `{
  const fs = require('node:fs'), { EventEmitter } = require('node:events')
  const channel = new BroadcastChannel(${JSON.stringify(CHANNEL)}), open = new Set()
  fs.watch = (path, listener) => {
    fs.closeSync(fs.openSync(path, 'r'))
    const watch = { path, listener }
    watch.watcher = Object.assign(new EventEmitter(), { close: () => { if (open.delete(watch)) channel.postMessage({ closed: path }) } })
    open.add(watch)
    channel.postMessage({ watching: path })
    return watch.watcher
  }
  channel.onmessage = ({ data }) => {
    if (data.exit !== undefined) process.exit(data.exit)
    for (const watch of open) if (watch.path === data.path) watch.listener(data.event, data.name)
    const told = new Int32Array(data.told)
    Atomics.store(told, 0, 1)
    Atomics.notify(told, 0)
  }
  channel.unref()
}
`

/** The case's side: each folder the worker watched and closed, in order. */
export class FakeFolderWatches {
  readonly watching: string[] = []
  readonly closed: string[] = []
  private readonly channel = new BroadcastChannel(CHANNEL)

  constructor() {
    this.channel.onmessage = (message) => {
      const { watching, closed } = (message as { data: { watching?: string; closed?: string } }).data
      if (watching) this.watching.push(watching)
      if (closed) this.closed.push(closed)
    }
    // Never what holds a process open.
    this.channel.unref()
  }

  /** A change in [path], which the worker watches, as fs.watch names one. Returns once the worker has told its watches,
   *  so that what they said is on its way to this thread, which waits meanwhile and reads nothing said to it. */
  change(path: string, name: string | null, event: 'rename' | 'change' = 'rename'): void {
    const told = new Int32Array(new SharedArrayBuffer(4))
    this.channel.postMessage({ path, name, event, told: told.buffer })
    if (Atomics.wait(told, 0, 0, 10_000) === 'timed-out') throw new Error('the folder watch worker did not answer')
  }

  /** Ends the worker with [code], as a crash would. */
  exit(code: number): void {
    this.channel.postMessage({ exit: code })
  }

  close(): void {
    this.channel.close()
  }
}

/** In a process of its own (testing/inChild.ts), before the code under test is loaded: every eval worker made from now
 *  on runs the fake first. */
export function fakeFolderWatchesHere(): FakeFolderWatches {
  const threads = createRequire(import.meta.url)('node:worker_threads') as typeof import('node:worker_threads')
  const Made = threads.Worker
  threads.Worker = class extends Made {
    constructor(source: string | URL, options?: WorkerOptions) {
      super(options?.eval ? FAKE_FS_WATCH + String(source) : source, options)
    }
  }
  syncBuiltinESMExports()
  return new FakeFolderWatches()
}
