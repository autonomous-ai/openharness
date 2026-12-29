import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import chokidar, { type FSWatcher } from 'chokidar'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inChild } from '../testing/inChild.js'
import { notAFile } from '../testing/notAFile.js'
import { guardTranscripts, pathToWatch, type PathToWatchDeps } from './pathToWatch.js'

const notThere = (): never => { throw Object.assign(new Error('not there'), { code: 'ENOENT' }) }

/** Windows as a watch's path meets it: `long` names each path that is there by its long name, as GetFinalPathNameByHandleW
 *  does; any other path is not there. Run with this computer's separators, which Windows' are on Windows. */
function windows(long: Record<string, string>, lines: string[] = []): PathToWatchDeps {
  return { platform: 'win32', realpath: (path) => long[path] ?? notThere(), log: (line) => lines.push(line) }
}

const short = join('/Users', 'HXDIAL~1', 'AppData', 'Local', 'Temp')
const long = join('/Users', 'hxdialtest', 'AppData', 'Local', 'Temp')

describe('the path a watch is given', () => {
  it('off Windows it is the path as given, never looked up', () => {
    const deps: PathToWatchDeps = { platform: 'darwin', realpath: () => { throw new Error('looked up') }, log: () => {} }
    expect(pathToWatch(short, deps)).toBe(short)
  })

  // Every short name Windows makes has a `~` (HXDIAL~1). A path without one is watched as it was before: no open of it
  // on each watch's start, and none refused where long names cannot be read (realpath.native fails on a RAM disk).
  it('on Windows a path with no short name in it is the path as given, never looked up', () => {
    const lines: string[] = []
    const deps: PathToWatchDeps = { ...windows({}, lines), realpath: () => { throw Object.assign(new Error('looked up'), { code: 'EISDIR' }) } }
    expect(pathToWatch(long, deps)).toBe(long)
    expect(lines).toEqual([])
  })

  it('on Windows a folder with a short name in it is given by its long name', () => {
    expect(pathToWatch(short, windows({ [short]: long }))).toBe(long)
  })

  it('on Windows a path not there yet is its nearest parent\'s long name, with the rest as given', () => {
    expect(pathToWatch(join(short, 'claude', 'projects'), windows({ [short]: long }))).toBe(join(long, 'claude', 'projects'))
  })

  it('on Windows a path none of which is there is the path as given', () => {
    expect(pathToWatch(short, windows({}))).toBe(short)
  })

  it('on Windows a path whose long name cannot be read is not watched, and the line says why, never the path', () => {
    const lines: string[] = []
    const deps: PathToWatchDeps = { ...windows({}, lines), realpath: () => { throw Object.assign(new Error(short), { code: 'EPERM' }) } }
    expect(pathToWatch(short, deps)).toBeUndefined()
    expect(lines).toEqual(['[watch] long name unreadable · not watched · EPERM'])
  })
})

const win = process.platform === 'win32'

/** A transcript that is watched becomes a file of the [kind] asked for: whether that one is watched, and whether a
 *  regular one there is heard after. */
const REPLACED = `
  const { guardTranscripts } = await src('lib/pathToWatch.ts'), { notAFile } = await src('testing/notAFile.ts'), { default: chokidar } = await import('chokidar')
  const fs = await import('node:fs'), { once } = await import('node:events'), [file, kind] = args
  const wait = (ms) => new Promise((done) => setTimeout(done, ms))
  const regular = () => { fs.writeFileSync(file + '.n', 'b\\n'); fs.renameSync(file + '.n', file) }
  fs.writeFileSync(file, 'a\\n')
  const watcher = guardTranscripts(chokidar.watch([file], { ignoreInitial: true })), asked = []
  let heard = 0
  watcher.on('all', () => { heard++ })
  await once(watcher, 'ready')
  const handler = watcher._nodeFsHandler, next = handler._watchWithNodeFs.bind(handler)
  handler._watchWithNodeFs = (path, listener) => { const closer = next(path, listener); if (path === file) asked.push(closer !== undefined); return closer }
  const hears = async () => { const before = heard; for (let i = 0; i < 50 && heard === before; i++) { fs.appendFileSync(file, 'c\\n'); await wait(100) } return heard > before }
  const first = await hears()
  // Made once more when it was not heard of: a change within 5 ms of another is throttled.
  for (let i = 0; i < 5 && !asked.length; i++) {
    if (kind === 'other') notAFile(file); else regular()
    for (let j = 0; j < 20 && !asked.length; j++) await wait(50)
  }
  const watched = asked[0]
  if (kind === 'other') { regular(); watcher.unwatch(file); watcher.add(file) }
  say({ first, watched, again: await hears() })
  await watcher.close()`

describe('a transcript watcher', () => {
  let dir = '', file = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'path-to-watch-'))
    file = join(dir, 's.jsonl')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('the private member of chokidar it guards is there', async () => {
    const watcher = chokidar.watch([], {})
    expect(watcher._nodeFsHandler._watchWithNodeFs).toBeTypeOf('function')
    await watcher.close()
  })

  it.skipIf(win)('a transcript that is not a regular file is not watched, and one followed anew is heard', () => {
    expect(inChild(REPLACED, [file, 'other'])).toMatchObject({ ended: true, said: { first: true, watched: false, again: true } })
  })

  it.skipIf(win)('a regular file renamed over a transcript is watched and heard', () => {
    expect(inChild(REPLACED, [file, 'regular'])).toMatchObject({ ended: true, said: { first: true, watched: true, again: true } })
  })

  it('a transcript, an empty one and a link to one are watched', () => {
    const closer = (): void => {}, listener = (): void => {}, asked: unknown[][] = []
    const watcher = guardTranscripts({ _nodeFsHandler: { _watchWithNodeFs: (...given: unknown[]) => { asked.push(given); return closer } } } as unknown as FSWatcher)
    const link = join(dir, 'link.jsonl'), empty = join(dir, 'empty.jsonl')
    writeFileSync(file, 'a\n')
    writeFileSync(empty, '')
    if (!win) symlinkSync(file, link) // On Windows making one takes a right of its own.
    const paths = [file, empty, ...(win ? [] : [link])]
    for (const path of paths) expect(watcher._nodeFsHandler._watchWithNodeFs(path, listener), path).toBe(closer)
    expect(asked).toEqual(paths.map((path) => [path, listener]))
  })

  // chokidar watches the folder of a path not there, and closing a folder watch blocks the loop 0.5-6 s on macOS
  // (#4890): a transcript not there is waited for (lib/transcriptWaits.ts).
  it('a folder and a path not there are not watched', () => {
    const inner = vi.fn(() => () => {})
    const watcher = guardTranscripts({ _nodeFsHandler: { _watchWithNodeFs: inner } } as unknown as FSWatcher)
    for (const path of [dir, join(dir, 'missing.jsonl')]) expect(watcher._nodeFsHandler._watchWithNodeFs(path, () => {}), path).toBeUndefined()
    expect(inner).not.toHaveBeenCalled()
  })

  it.skipIf(win)('a link to what is not a regular file is not watched', () => {
    const watcher = guardTranscripts({ _nodeFsHandler: { _watchWithNodeFs: () => () => {} } } as unknown as FSWatcher)
    notAFile(file)
    const link = join(dir, 'link.jsonl')
    symlinkSync(file, link)
    for (const path of [file, link, '/dev/null']) expect(watcher._nodeFsHandler._watchWithNodeFs(path, () => {}), path).toBeUndefined()
  })

  it('both transcript watchers are guarded', () => {
    for (const source of ['../watcher/watcher.ts', '../core/engines/liveWatcher.ts']) {
      const text = readFileSync(new URL(source, import.meta.url), 'utf8')
      expect(text.match(/(?<!guardTranscripts\()chokidar\.watch\(/g), source).toBeNull()
      expect(text.match(/guardTranscripts\(chokidar\.watch\(/g), source).toHaveLength(1)
    }
  })

  it('a watcher without that member is the watcher as made, and one line says so, once', () => {
    const line = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      for (const made of [{}, { _nodeFsHandler: {} }] as FSWatcher[]) expect(guardTranscripts(made)).toBe(made)
      expect(line.mock.calls).toEqual([['[watch] transcript guard unavailable']])
    } finally { line.mockRestore() }
  })
})
