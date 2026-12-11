import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEyeFiles, EYE_FILE_LIFE_MS, EYE_FILES_MAX, EYE_FILES_MAX_BYTES, type EyeFiles } from './eyeFiles.js'
import { EYE_ID } from './eyeWire.js'

// A disk that fills partway through a write: `writesLeft` writes go, the next throws ENOSPC. A folder in `held` is one
// another program holds open, as Windows does: deleting it throws EBUSY. `renameRefused` and `deletesRefused` are
// antivirus holding a new file: every rename throws EPERM, and that many next deletes throw EBUSY.
const disk = vi.hoisted(() => ({ writesLeft: Infinity, held: new Set<string>(), renameRefused: false, deletesRefused: 0 }))
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const writeSync = ((...args: unknown[]) => {
    if (disk.writesLeft-- <= 0) throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
    return (real.writeSync as (...args: unknown[]) => number)(...args)
  }) as typeof real.writeSync
  const rmSync = ((path: string, options?: object) => {
    if (disk.held.has(path) || disk.deletesRefused-- > 0) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    real.rmSync(path, options)
  }) as typeof real.rmSync
  const renameSync = ((from: string, to: string) => {
    if (disk.renameRefused) throw Object.assign(new Error('not permitted'), { code: 'EPERM' })
    real.renameSync(from, to)
  }) as typeof real.renameSync
  return { ...real, writeSync, rmSync, renameSync, default: { ...real, writeSync, rmSync, renameSync } }
})

const MINUTE = 60_000
const POSIX = process.platform !== 'win32'

const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])
// One second of sound with a marker pattern, so its place in the file can be checked.
const pcm = Buffer.from(Array.from({ length: 32_000 }, (_, index) => index % 251))

let root: string
let dir: string
let lines: string[]
let files: EyeFiles | undefined

function make(): EyeFiles {
  files = createEyeFiles({ dir, log: (line) => lines.push(line) })
  return files
}

const look = (eye: EyeFiles, bytes = jpeg): string | null => eye.write('look', bytes, sha(bytes))

beforeEach(() => {
  vi.useFakeTimers()
  root = mkdtempSync(join(tmpdir(), 'eye-files-'))
  dir = join(root, 'eye')
  lines = []
})

afterEach(() => {
  files?.stop()
  files = undefined
  disk.writesLeft = Infinity
  disk.held.clear()
  disk.renameRefused = false
  disk.deletesRefused = 0
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

describe('eye files', () => {
  it.runIf(POSIX)('each file is 0600 in its own 0700 folder of 32 hex characters, under a 0700 eye folder', () => {
    const eye = make()
    const first = look(eye)!
    const second = eye.write('listen', pcm, sha(pcm))!
    expect(basename(first)).toBe('look.jpg')
    expect(basename(second)).toBe('listen.wav')
    const folders = [first, second].map((path) => dirname(path))
    for (const folder of folders) {
      expect(dirname(folder)).toBe(dir)
      expect(basename(folder)).toMatch(EYE_ID)
      expect(statSync(folder).mode & 0o777).toBe(0o700)
    }
    expect(folders[0]).not.toBe(folders[1])
    expect(readdirSync(dir).sort()).toEqual(folders.map((folder) => basename(folder)).sort())
    expect(statSync(first).mode & 0o777).toBe(0o600)
    expect(statSync(second).mode & 0o777).toBe(0o600)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(readFileSync(first)).toEqual(jpeg)
    // Renamed whole: no `.part` beside it.
    expect(readdirSync(folders[0])).toEqual(['look.jpg'])
    expect(lines).toEqual([])
  })

  it('a wrong sha256 writes nothing', () => {
    const eye = make()
    expect(eye.write('look', jpeg, sha(Buffer.from('another image')))).toBeNull()
    expect(eye.write('listen', pcm, '0'.repeat(64))).toBeNull()
    expect(readdirSync(dir)).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a WAV is the PCM as sent inside a 16 kHz, 16-bit mono header', () => {
    const eye = make()
    const path = eye.write('listen', pcm, sha(pcm))!
    const wav = readFileSync(path)
    expect(wav.length).toBe(44 + pcm.length)
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.readUInt32LE(4)).toBe(36 + pcm.length)
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE')
    expect(wav.toString('ascii', 12, 16)).toBe('fmt ')
    expect(wav.readUInt32LE(16)).toBe(16)
    expect(wav.readUInt16LE(20)).toBe(1) // PCM
    expect(wav.readUInt16LE(22)).toBe(1) // channels
    expect(wav.readUInt32LE(24)).toBe(16_000) // samples a second
    expect(wav.readUInt32LE(28)).toBe(32_000) // bytes a second
    expect(wav.readUInt16LE(32)).toBe(2) // bytes a sample
    expect(wav.readUInt16LE(34)).toBe(16) // bits a sample
    expect(wav.toString('ascii', 36, 40)).toBe('data')
    expect(wav.readUInt32LE(40)).toBe(pcm.length)
    expect(wav.subarray(44)).toEqual(pcm)
    // The Eye hashes what it sent, the PCM: the file's own hash is a mismatch.
    expect(eye.write('listen', pcm, sha(wav))).toBeNull()
  })

  it('a file is gone 10 min after it is written, and no timer runs while no file exists', () => {
    const eye = make()
    expect(vi.getTimerCount()).toBe(0)
    const first = look(eye)!
    vi.advanceTimersByTime(4 * MINUTE)
    const second = look(eye)!
    vi.advanceTimersByTime(6 * MINUTE - 1)
    expect(existsSync(first)).toBe(true)
    vi.advanceTimersByTime(1)
    expect(EYE_FILE_LIFE_MS).toBe(10 * MINUTE)
    expect(existsSync(first)).toBe(false)
    expect(existsSync(dirname(first))).toBe(false)
    expect(existsSync(second)).toBe(true)
    vi.advanceTimersByTime(4 * MINUTE)
    expect(existsSync(second)).toBe(false)
    expect(readdirSync(dir)).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a file is gone 10 min after it is written by the wall clock too, as a sleeping computer stops the other', () => {
    const eye = make()
    const first = look(eye)!
    vi.advanceTimersByTime(MINUTE)
    const second = look(eye)!
    // Asleep for 20 min: the wall clock moves, the timers and performance.now() do not (macOS, Linux).
    const awake = performance.now()
    vi.setSystemTime(Date.now() + 20 * MINUTE)
    expect(performance.now()).toBe(awake)
    vi.advanceTimersByTime(9 * MINUTE)
    expect(existsSync(dirname(first))).toBe(false)
    // Written 21 min ago by the wall clock, 9 min by the clock that slept.
    expect(existsSync(dirname(second))).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sweep drops a file past its wall-clock due time at once, and says by how much it outlived it', () => {
    const eye = make()
    const path = look(eye)!
    // Asleep for 10 min 5 s: the wall clock moves, the timer and performance.now() do not (macOS, Linux).
    vi.setSystemTime(Date.now() + EYE_FILE_LIFE_MS + 5_000)
    expect(existsSync(path)).toBe(true)
    eye.sweep()
    expect(existsSync(dirname(path))).toBe(false)
    // Whole seconds only: no path, no name.
    expect(lines).toEqual(['[eye] files · outlived wallDue by 5 s'])
    expect(vi.getTimerCount()).toBe(0)
    // One not yet due stays, and its timer with it; nothing more is said.
    const next = look(eye)!
    eye.sweep()
    expect(existsSync(next)).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    expect(lines).toHaveLength(1)
  })

  it('a sweep that finds nothing due leaves the timer as it is: no new timer every 2 s scan', () => {
    const eye = make()
    const path = look(eye)!
    const arm = vi.spyOn(globalThis, 'setTimeout')
    const disarm = vi.spyOn(globalThis, 'clearTimeout')
    eye.sweep()
    expect(arm).not.toHaveBeenCalled()
    expect(disarm).not.toHaveBeenCalled()
    // The timer still fires on time.
    vi.advanceTimersByTime(EYE_FILE_LIFE_MS)
    expect(existsSync(dirname(path))).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sweep with no file reads no clock and arms no timer: it rides the fleet scan every 2 s', () => {
    const eye = make()
    eye.remove(look(eye)!)
    const wall = vi.spyOn(Date, 'now')
    const monotonic = vi.spyOn(performance, 'now')
    eye.sweep()
    expect(wall).not.toHaveBeenCalled()
    expect(monotonic).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('past 20 files the oldest goes first', () => {
    const eye = make()
    const paths = Array.from({ length: EYE_FILES_MAX + 1 }, () => look(eye)!)
    expect(EYE_FILES_MAX).toBe(20)
    expect(existsSync(dirname(paths[0]))).toBe(false)
    expect(paths.slice(1).every((path) => existsSync(path))).toBe(true)
    expect(readdirSync(dir)).toHaveLength(20)
    // The timer moved on to the next oldest: every one still goes at its 10 min.
    vi.advanceTimersByTime(EYE_FILE_LIFE_MS)
    expect(readdirSync(dir)).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('past 64 MiB the oldest goes first', () => {
    const eye = make()
    const big = Buffer.alloc(4 * 1024 * 1024, 7)
    const hash = sha(big)
    const paths = Array.from({ length: 16 }, () => eye.write('look', big, hash)!)
    expect(EYE_FILES_MAX_BYTES).toBe(64 * 1024 * 1024)
    expect(paths.every((path) => existsSync(path))).toBe(true)
    const seventeenth = eye.write('look', big, hash)!
    expect(existsSync(dirname(paths[0]))).toBe(false)
    expect([...paths.slice(1), seventeenth].every((path) => existsSync(path))).toBe(true)
    expect(readdirSync(dir)).toHaveLength(16)
  })

  it('remove deletes the file and its folder at once', () => {
    const eye = make()
    const first = look(eye)!
    const second = look(eye)!
    eye.remove(first)
    expect(existsSync(first)).toBe(false)
    expect(existsSync(dirname(first))).toBe(false)
    expect(existsSync(second)).toBe(true)
    // A path it did not write is never deleted.
    const other = join(root, 'other.jpg')
    writeFileSync(other, 'kept')
    eye.remove(other)
    eye.remove(dir)
    expect(readFileSync(other, 'utf8')).toBe('kept')
    expect(existsSync(second)).toBe(true)
    eye.remove(second)
    expect(readdirSync(dir)).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('the folder is emptied when made and on stop', () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'keep'), 'kept')
    const old = join(dir, 'a'.repeat(32))
    mkdirSync(old, { recursive: true })
    writeFileSync(join(old, 'look.jpg'), 'old')
    writeFileSync(join(dir, 'look.jpg.part'), 'half')
    symlinkSync(outside, join(dir, 'link'), 'junction')
    const eye = make()
    expect(readdirSync(dir)).toEqual([])
    // The link went, never what it points to.
    expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('kept')
    look(eye)
    eye.write('listen', pcm, sha(pcm))
    expect(readdirSync(dir)).toHaveLength(2)
    eye.stop()
    expect(readdirSync(dir)).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    // A stopped module writes no file the next start would be the first to sweep.
    expect(look(eye)).toBeNull()
    expect(readdirSync(dir)).toEqual([])
    expect(lines).toEqual([])
  })

  it('a symlinked eye folder is refused', () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'keep'), 'kept')
    symlinkSync(outside, dir, 'junction')
    const eye = make()
    expect(look(eye)).toBeNull()
    eye.stop()
    // Nothing written through the link, and nothing of the folder it names emptied.
    expect(readdirSync(outside)).toEqual(['keep'])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^\[eye\] files · folder refused · [A-Za-z0-9 ]+$/)
  })

  it('a write that fails partway leaves nothing and logs its kind', () => {
    const eye = make()
    // The WAV's header goes, its PCM does not.
    disk.writesLeft = 1
    expect(eye.write('listen', pcm, sha(pcm))).toBeNull()
    expect(readdirSync(dir)).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    expect(lines).toEqual(['[eye] files · write failed · ENOSPC'])
  })

  it('a file is written under another name and renamed whole: a refused rename leaves no look.jpg', () => {
    const eye = make()
    disk.renameRefused = true
    disk.deletesRefused = 1
    expect(look(eye)).toBeNull()
    // The folder its cleanup could not delete holds the half-made name only, never the name an agent reads.
    const [folder] = readdirSync(dir)
    expect(readdirSync(join(dir, folder))).toEqual(['look.jpg.part'])
  })

  it('a failed write whose cleanup is refused is deleted later, as a held file is', () => {
    const eye = make()
    disk.renameRefused = true
    // The cleanup's, and one more: a delete tried again at once, as the cleanup's failed, would only say it again.
    disk.deletesRefused = 2
    expect(look(eye)).toBeNull()
    expect(readdirSync(dir)).toHaveLength(1)
    vi.advanceTimersByTime(EYE_FILE_LIFE_MS - 1)
    expect(lines).toEqual(['[eye] files · write failed · EPERM', '[eye] file held · EBUSY'])
    expect(readdirSync(dir)).toHaveLength(1)
    disk.deletesRefused = 0
    vi.advanceTimersByTime(1)
    expect(readdirSync(dir)).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a held file is retried at each 10 min tick until it goes, and the timer stops then', () => {
    const eye = make()
    const path = look(eye)!
    disk.held.add(dirname(path))
    vi.advanceTimersByTime(EYE_FILE_LIFE_MS)
    expect(existsSync(path)).toBe(true)
    // Its kind only: no path, no name.
    expect(lines).toEqual(['[eye] file held · EBUSY'])
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(EYE_FILE_LIFE_MS - 1)
    expect(lines).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(lines).toEqual(['[eye] file held · EBUSY', '[eye] file held · EBUSY'])
    disk.held.clear()
    vi.advanceTimersByTime(EYE_FILE_LIFE_MS)
    expect(existsSync(dirname(path))).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(lines).toHaveLength(2)
  })

  it('a held file a sweep could not delete does not count as outlived: it waits for its retry', () => {
    const eye = make()
    const path = look(eye)!
    disk.held.add(dirname(path))
    vi.setSystemTime(Date.now() + EYE_FILE_LIFE_MS + 5_000)
    eye.sweep()
    expect(existsSync(path)).toBe(true)
    expect(lines).toEqual(['[eye] file held · EBUSY'])
  })

  it('a held file still counts toward the cap, and the oldest-first rule retries it', () => {
    const eye = make()
    const first = look(eye)!
    disk.held.add(dirname(first))
    const paths = Array.from({ length: EYE_FILES_MAX }, () => look(eye)!)
    // The held one stays, so the next oldest made the room.
    expect(existsSync(first)).toBe(true)
    expect(existsSync(dirname(paths[0]))).toBe(false)
    expect(readdirSync(dir)).toHaveLength(EYE_FILES_MAX)
    expect(lines).toEqual(['[eye] file held · EBUSY'])
    disk.held.clear()
    look(eye)
    expect(existsSync(dirname(first))).toBe(false)
    expect(existsSync(paths[1])).toBe(true)
    expect(readdirSync(dir)).toHaveLength(EYE_FILES_MAX)
  })

  it('a write is refused while held files fill the cap', () => {
    const eye = make()
    const paths = Array.from({ length: EYE_FILES_MAX }, () => look(eye)!)
    for (const path of paths) disk.held.add(dirname(path))
    expect(look(eye)).toBeNull()
    expect(readdirSync(dir)).toHaveLength(EYE_FILES_MAX)
    expect(lines).toHaveLength(EYE_FILES_MAX)
  })
})
