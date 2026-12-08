import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Worker, WorkerOptions } from 'node:worker_threads'
import chokidar, { type FSWatcher } from 'chokidar'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeFolderWatches } from '../testing/fakeFolderWatches.js'
import { inChild } from '../testing/inChild.js'
import { watchFoldersOffThread } from './folderWatches.js'

/** Every worker the module made, so a case can end one as a crash would. Each watches its folders with the fake: a real
 *  folder's change comes when FSEvents hands it over, on a busy Mac seconds late or never. */
const made = vi.hoisted(() => [] as Worker[])
vi.mock('node:worker_threads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:worker_threads')>()
  const { FAKE_FS_WATCH } = await import('../testing/fakeFolderWatches.js')
  class Kept extends actual.Worker {
    constructor(source: string | URL, options?: WorkerOptions) {
      super(FAKE_FS_WATCH + String(source), options)
      made.push(this)
    }
  }
  return { ...actual, Worker: Kept, default: { ...actual, Worker: Kept } }
})

const fake = new FakeFolderWatches()
afterAll(() => fake.close())

/** chokidar's handler as the hook meets it: the paths its own watch is asked for, what a folder's parent lists, and the
 *  errors and raw events it is told. */
function handler(usePolling = false) {
  const own: string[] = [], listed: string[] = [], errors: unknown[] = [], raw: unknown[][] = []
  const watcher = {
    _nodeFsHandler: {
      _watchWithNodeFs: (path: string) => { own.push(path); return () => {} },
      _boundHandleError: (error: unknown) => { errors.push(error) },
      fsw: {
        options: { usePolling },
        _getWatchedDir: (dir: string) => ({ add: (item: string) => { listed.push(join(dir, item)) } }),
        _emitRaw: (...args: unknown[]) => { raw.push(args) },
      },
    },
  } as unknown as FSWatcher
  watchFoldersOffThread(watcher)
  const watch = (path: string, listener: (path: string) => void = () => {}): (() => void) =>
    watcher._nodeFsHandler._watchWithNodeFs(path, listener) ?? (() => {})
  return { watch, own, listed, errors, raw }
}

/** A folder watched, its watch left open: how many more resources hold the process open than before, counting message
 *  ports, as a worker that holds it is one. */
const ALIVE = `
  const fake = (await src('testing/fakeFolderWatches.ts')).fakeFolderWatchesHere()
  const { watchFoldersOffThread } = await src('lib/folderWatches.ts')
  const ports = () => process.getActiveResourcesInfo().filter((kind) => kind === 'MessagePort').length
  const handler = { _watchWithNodeFs: () => () => {}, _boundHandleError: () => {},
    fsw: { options: {}, _getWatchedDir: () => ({ add: () => {} }), _emitRaw: () => {} } }
  watchFoldersOffThread({ _nodeFsHandler: handler })
  const before = ports()
  handler._watchWithNodeFs(args[0], () => {})
  for (const end = Date.now() + 10_000; !fake.watching.length && Date.now() < end;) await new Promise((done) => setTimeout(done, 20))
  say({ watching: fake.watching.length === 1, held: ports() - before })`

const win = process.platform === 'win32'

describe('folder watches on a worker', () => {
  let dir = ''
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'folder-watches-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('the private members of chokidar it hooks are there', async () => {
    const watcher = chokidar.watch([], {})
    const handler = watcher._nodeFsHandler
    expect(handler._watchWithNodeFs).toBeTypeOf('function')
    expect(handler._boundHandleError).toBeTypeOf('function')
    expect(handler.fsw._getWatchedDir).toBeTypeOf('function')
    expect(handler.fsw._emitRaw).toBeTypeOf('function')
    expect(handler.fsw.options.usePolling).toBe(false)
    await watcher.close()
  })

  // In a process of its own, whose first folder watch makes the worker: the count before it is the process's own, whatever
  // order this file's cases run in.
  it('never keeps the process alive', () => {
    expect(inChild(ALIVE, [dir], 15_000)).toMatchObject({ ended: true, said: { watching: true, held: 0 } })
  }, 20_000)

  // Closing a folder's watch while others stay open blocks the thread that closes it (FSEvents on macOS): 12-91 s a folder
  // on a busy Mac, the whole viewers' process waiting (#4917). A file's watch closes at once and stays.
  it('watches a folder on the worker, listed in its parent as chokidar lists it; a file and a path not there with chokidar', async () => {
    const file = join(dir, 'a.txt'), missing = join(dir, 'missing')
    writeFileSync(file, 'a')
    const watching = handler()
    const close = watching.watch(dir)
    expect(watching.own).toEqual([])
    expect(watching.listed).toEqual([dir])
    watching.watch(file)
    watching.watch(missing)
    expect(watching.own).toEqual([file, missing])
    await vi.waitFor(() => expect(fake.watching).toContain(dir))
    close()
    await vi.waitFor(() => expect(fake.closed).toContain(dir))
  })

  it('tells chokidar of a change in a folder by the folder\'s path, and of none in flight when the folder closes', async () => {
    const [x, y] = ['x', 'y'].map((name) => { mkdirSync(join(dir, name)); return join(dir, name) })
    const told: string[] = []
    const watching = handler()
    const closeX = watching.watch(x, (path) => { told.push(path) }), closeY = watching.watch(y, (path) => { told.push(path) })
    // Once each as its watch runs, which chokidar reads the folder again for.
    await vi.waitFor(() => expect(told).toEqual([x, y]))
    fake.change(x, 'a.txt')
    await vi.waitFor(() => expect(told).toEqual([x, y, x]))
    // Said by the worker before the close reaches it, read here after: what the worker says comes in order, so once y's
    // change is told, x's has been read, and dropped.
    fake.change(x, 'b.txt')
    closeX()
    fake.change(y, 'c.txt')
    await vi.waitFor(() => expect(told).toEqual([x, y, x, y]))
    closeY()
  })

  // chokidar's own folder watch says each change raw, and tells the watch of the file it names in case that one missed
  // it: a file replaced twice inside chokidar's 5 ms throttle leaves its watch on the one replaced, deaf for good.
  it('tells a folder\'s change as chokidar\'s own watch does: raw, and to the watch of the file it names', async () => {
    const file = join(dir, 'a.txt')
    writeFileSync(file, 'a')
    const watching = handler(), fileTold: string[] = []
    const closeFile = watching.watch(file, (path) => { fileTold.push(path) })
    const closeDir = watching.watch(dir)
    try {
      await vi.waitFor(() => expect(fake.watching).toContain(dir))
      fake.change(dir, 'a.txt', 'change')
      fake.change(dir, 'b.txt')
      fake.change(dir, null)
      await vi.waitFor(() => expect(watching.raw).toHaveLength(3))
      expect(watching.raw).toEqual([
        ['change', 'a.txt', { watchedPath: dir }], ['rename', 'b.txt', { watchedPath: dir }], ['rename', null, { watchedPath: dir }],
      ])
      expect(fileTold).toEqual([file])
      closeFile()
      fake.change(dir, 'a.txt')
      await vi.waitFor(() => expect(watching.raw).toHaveLength(4))
      expect(fileTold).toEqual([file])
    } finally { closeDir() }
  })

  // chokidar's own does the same for a folder: its watch is told, and reads the folder again.
  it('tells the watch of a folder its parent\'s change names', async () => {
    const sub = join(dir, 'sub')
    mkdirSync(sub)
    const watching = handler(), subTold: string[] = []
    const closers = [watching.watch(sub, (path) => { subTold.push(path) }), watching.watch(dir)]
    try {
      await vi.waitFor(() => expect(fake.watching).toEqual(expect.arrayContaining([dir, sub])))
      fake.change(dir, 'sub')
      await vi.waitFor(() => expect(watching.raw).toHaveLength(1))
      // Once as its own watch runs, once for its parent's change.
      expect(subTold).toEqual([sub, sub])
    } finally { for (const close of closers) close() }
  })

  // chokidar holds one fs.watch of a folder however many of its watchers ask, and tells each of them once.
  it('tells the watch of a file once for its folder\'s change, however many watchers hold the folder', async () => {
    const file = join(dir, 'a.txt')
    writeFileSync(file, 'a')
    const one = handler(), two = handler(), told: string[][] = [[], []]
    const closers = [one.watch(file, (path) => { told[0].push(path) }), two.watch(file, (path) => { told[1].push(path) }),
      one.watch(dir), two.watch(dir)]
    try {
      await vi.waitFor(() => expect(fake.watching.filter((path) => path === dir)).toHaveLength(2))
      fake.change(dir, 'a.txt')
      await vi.waitFor(() => expect([one.raw, two.raw]).toEqual([[expect.anything()], [expect.anything()]]))
      expect(told).toEqual([[file], [file]])
    } finally { for (const close of closers) close() }
  })

  // chokidar reads a folder, then watches it: here the watch starts on the worker later, the first folder's after the
  // worker itself, and a file made between, as a verdict written right after its watch starts, was heard by nothing.
  it('has chokidar read a folder again once its watch runs, so a file made since its first read is heard', async () => {
    const watcher = watchFoldersOffThread(chokidar.watch(dir, { ignoreInitial: true, depth: 0, persistent: true }))
    const added: string[] = [], made = join(dir, 'made.txt')
    // At once on ready, before the worker can say its watch runs: the fake never tells of it, so only a read finds it.
    watcher.on('add', (path: string) => { added.push(path) }).on('ready', () => writeFileSync(made, 'm'))
    try {
      await vi.waitFor(() => expect(added).toEqual([made]), { timeout: 10_000 })
    } finally { await watcher.close() }
  })

  it('leaves a polled folder to chokidar, which stats it on a timer and never watches it', () => {
    const polled = handler(true)
    polled.watch(dir)
    expect(polled.own).toEqual([dir])
    expect(polled.listed).toEqual([])
  })

  // Root opens any folder; Windows has no mode that refuses it.
  it.skipIf(win || process.getuid?.() === 0)('tells chokidar of a folder fs.watch refuses, as its own watch does', async () => {
    const closed = join(dir, 'closed')
    mkdirSync(closed)
    chmodSync(closed, 0)
    try {
      const watching = handler()
      const close = watching.watch(closed)
      await vi.waitFor(() => expect(watching.errors).toHaveLength(1))
      expect(watching.errors[0]).toMatchObject({ code: 'EACCES' })
      close()
    } finally { chmodSync(closed, 0o700) }
  })

  it('a worker that ends says so in one line, fails each watcher once, and the next folder watch starts another', async () => {
    const lines = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const one = handler(), two = handler()
      const [x, y, z] = ['x', 'y', 'z'].map((name) => { mkdirSync(join(dir, name)); return join(dir, name) })
      const closers = [one.watch(x), one.watch(y), two.watch(z)]
      const worker = made.at(-1)!
      // Running its code, as a worker that crashes is: one ended before it starts exits with 0, when this case runs alone.
      await vi.waitFor(() => expect(fake.watching).toEqual(expect.arrayContaining([x, y, z])))
      // As a crash ends it: nobody here asked it to stop.
      await worker.terminate()
      expect(one.errors).toEqual([expect.objectContaining({ code: 'FOLDER_WATCH_WORKER_EXITED' })])
      expect(two.errors).toEqual([expect.objectContaining({ code: 'FOLDER_WATCH_WORKER_EXITED' })])
      expect(lines.mock.calls).toEqual([['[watch] FOLDER_WATCH_WORKER_EXITED · code 1 · 3 folder watches stopped']])
      for (const close of closers) close()
      const again = one.watch(x)
      expect(made.at(-1)).not.toBe(worker)
      again()
    } finally { lines.mockRestore() }
  })

  it('a watcher without that member is the watcher as made, and one line says so, once', () => {
    const line = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      for (const watcher of [{}, { _nodeFsHandler: {} }] as FSWatcher[]) expect(watchFoldersOffThread(watcher)).toBe(watcher)
      expect(line.mock.calls).toEqual([['[watch] folder watch worker unavailable']])
    } finally { line.mockRestore() }
  })
})
