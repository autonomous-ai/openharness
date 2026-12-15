import * as fs from 'node:fs'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inChild } from '../../testing/inChild.js'
import { notAFile } from '../../testing/notAFile.js'
import { TRANSCRIPT_REPLACED } from './identityScan.js'
import { NativeFiles } from './nativeFiles.js'

vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, lstatSync: vi.fn(actual.lstatSync), opendirSync: vi.fn(actual.opendirSync) }
})

const actual = await vi.importActual<typeof fs>('node:fs')
let parent = '', dir = '', file = ''
/** A folder's listing counts only while its whole route holds still (`directoryRoute`, every ancestor's stamp), and
 *  the folders above a worker's own temporary folder are shared: the run's folder, where every worker makes its own
 *  (vitest.tmpdir.ts), and /tmp (#5423). So each test's folder has a parent of its own, and every lstat of an ancestor
 *  above that parent gets its first answer, per `bigint` option: only this test moves its route. */
const held = new Map<string, ReturnType<typeof actual.lstatSync>>()
function lstat(target: fs.PathLike, options?: fs.StatSyncOptions): ReturnType<typeof actual.lstatSync> {
  const path = String(target)
  if (!(parent.startsWith(path.endsWith(sep) ? path : path + sep))) return actual.lstatSync(target, options)
  const key = `${!!options?.bigint}:${path}`
  if (!held.has(key)) held.set(key, actual.lstatSync(target, options))
  return held.get(key)
}
beforeEach(() => {
  held.clear()
  vi.mocked(fs.lstatSync).mockReset().mockImplementation(lstat as typeof fs.lstatSync)
  vi.mocked(fs.opendirSync).mockReset().mockImplementation(actual.opendirSync)
  parent = realpathSync(mkdtempSync(join(tmpdir(), 'native-files-')))
  dir = join(parent, 'pool')
  mkdirSync(dir)
  file = join(dir, 't.jsonl')
})
afterEach(() => {
  chmodSync(file, 0o700) // A closed folder is removed only once it is open.
  rmSync(parent, { recursive: true, force: true })
})

/** What a reading of the file says, in a process of its own; `then` runs before it is opened. */
const said = (then = ''): unknown => {
  const run = inChild(`const { NativeFiles } = await src('engines/kit/nativeFiles.ts'), { notAFile } = await src('testing/notAFile.ts')
    const files = new NativeFiles(), answer = (run) => { try { run(); return 'read' } catch (error) { return error.message } }
    files.locate(args[0])
    ${then}
    say([answer(() => files.file(args[0])), answer(() => files.header(args[0], { maxBytes: 4096 }))])`, [file])
  expect(run, run.stderr).toMatchObject({ ended: true })
  return run.said
}

describe.skipIf(process.platform === 'win32')('a transcript that is not a regular file', () => {
  it.each<[string, (path: string) => void]>([
    ['other', (path) => notAFile(path)],
    ['folder', (path) => { mkdirSync(path) }],
    ['rejected', (path) => notAFile(path, 'rejected')],
    ['closed', (path) => notAFile(path, 'closed')],
    ['closed folder', (path) => { mkdirSync(path, { mode: 0 }) }],
  ])('is held in the words its agent shows: %s', (_, put) => {
    put(file)
    expect(said()).toEqual([TRANSCRIPT_REPLACED, TRANSCRIPT_REPLACED])
  })

  it('is held in the same words by what its open finds', () => {
    writeFileSync(file, '{}\n')
    expect(said('notAFile(args[0])')).toEqual([TRANSCRIPT_REPLACED, TRANSCRIPT_REPLACED])
  })

  // Root may open any file.
  it.skipIf(process.getuid?.() === 0)('is not a regular file nobody may open, which keeps its words', () => {
    writeFileSync(file, '{}\n')
    chmodSync(file, 0)
    const unread = 'Conversation identity is held: the binding file could not be read.'
    expect(said()).toEqual([unread, unread])
  })
})

/** One Windows clock tick (#4924): every later lstat of `path` gets its first answer, per `bigint` option, so the
 *  folder's stamp cannot see an entry added meanwhile. */
function freeze(path: string): void {
  // Dated ahead: an mtime ahead of the clock is always inside the racy window, so a stall cannot age the frozen folder out of it (#4924).
  const future = new Date(Date.now() + 60_000); utimesSync(path, future, future)
  const first = new Map<boolean, ReturnType<typeof actual.lstatSync>>()
  vi.mocked(fs.lstatSync).mockImplementation(((target: fs.PathLike, options?: fs.StatSyncOptions) => {
    if (target !== path) return lstat(target, options)
    const bigint = !!options?.bigint
    if (!first.has(bigint)) first.set(bigint, actual.lstatSync(target, options))
    return first.get(bigint)
  }) as typeof fs.lstatSync)
}

describe('a folder whose stamp cannot move', () => {
  beforeEach(() => { writeFileSync(file, '{}\n') })

  it('lists again an entry added in the same tick as a listing', () => {
    freeze(dir)
    vi.mocked(fs.opendirSync).mockImplementationOnce((path, options) => {
      const handle = actual.opendirSync(path, options), read = handle.readSync.bind(handle)
      let added = false
      vi.spyOn(handle, 'readSync').mockImplementation(() => {
        const entry = read()
        if (!entry && !added) { added = true; writeFileSync(join(dir, 'late'), '') }
        return entry
      })
      return handle
    })
    expect(new NativeFiles().entries(dir).sort()).toEqual(['late', 't.jsonl'])
  })

  it('holds a pool that gained an entry in the same tick after its listing', () => {
    freeze(dir)
    const files = new NativeFiles()
    files.entries(dir)
    writeFileSync(join(dir, 'late'), '')
    expect(() => files.verify()).toThrow('directory pool changed')
  })

  it('lists 4,000 entries again without reaching the entry limit', () => {
    // Generated names, as in transcriptBindings.spec.ts: thousands of real files made teardown time out.
    vi.mocked(fs.opendirSync).mockImplementation((path, options) => {
      const handle = actual.opendirSync(path, options)
      let next = 0
      vi.spyOn(handle, 'readSync').mockImplementation(() => next < 4000 ? { name: String(next++) } as fs.Dirent : null)
      return handle
    })
    expect(new NativeFiles().entries(dir)).toHaveLength(4000)
  })

  // #5423: under cli-core's 4 workers a folder above this one changed during the listing (another worker's folder made
  // in the run's), which moved its route (every ancestor's stamp, nativeFiles.directoryRoute), and entries rightly
  // looked again. Here a file made in this worker's temporary folder, dated back first so the write moves its time
  // even on Linux's coarse folder times, stands in for it.
  it('lists a folder older than the racy window once while a folder above its own parent changes', () => {
    const past = new Date(Date.now() - 60_000)
    utimesSync(dir, past, past)
    const above = realpathSync(tmpdir()), busy = join(above, `native-files-busy-${process.pid}`)
    utimesSync(above, past, past)
    vi.mocked(fs.opendirSync).mockImplementationOnce((path, options) => {
      writeFileSync(busy, '')
      return actual.opendirSync(path, options)
    })
    try {
      const files = new NativeFiles()
      expect(files.entries(dir)).toEqual(['t.jsonl'])
      expect(() => files.verify()).not.toThrow()
      expect(vi.mocked(fs.opendirSync).mock.calls.filter(([path]) => path === dir)).toHaveLength(1)
    } finally {
      rmSync(busy, { force: true })
    }
  })

  // The product is right to look again when the route moves: a busy parent costs entries a second listing, never verify.
  it('lists a folder again when its own parent moves during the listing, and verify lists it no more', () => {
    const past = new Date(Date.now() - 60_000)
    utimesSync(dir, past, past)
    utimesSync(parent, past, past) // so the write moves its time even on Linux's coarse folder times
    vi.mocked(fs.opendirSync).mockImplementationOnce((path, options) => {
      writeFileSync(join(parent, 'busy'), '')
      return actual.opendirSync(path, options)
    })
    const files = new NativeFiles()
    expect(files.entries(dir)).toEqual(['t.jsonl'])
    const listings = () => vi.mocked(fs.opendirSync).mock.calls.filter(([path]) => path === dir).length
    expect(listings()).toBe(2)
    expect(() => files.verify()).not.toThrow()
    expect(listings()).toBe(2)
  })

  it('lists a folder older than the racy window once, for its entries and its verify', () => {
    const past = new Date(Date.now() - 60_000)
    utimesSync(dir, past, past)
    const files = new NativeFiles()
    expect(files.entries(dir)).toEqual(['t.jsonl'])
    expect(() => files.verify()).not.toThrow()
    expect(vi.mocked(fs.opendirSync).mock.calls.filter(([path]) => path === dir)).toHaveLength(1)
  })
})
