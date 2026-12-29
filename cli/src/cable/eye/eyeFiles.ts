// The Eye's photos and sounds on disk, each a file for the one agent that asked (docs/plans/2026-12-11-eye-host-design.md,
// Files). Nothing is kept: each goes 10 min after it is written, when its caller quits first, past 20 files or 64 MiB,
// and at the module's start and stop. One another program holds open (Windows) is retried every 10 min until it goes. Its path goes only to the asking connection, but another agent of the same
// account could search the folder: the random folder name and the short life keep that exposure small.
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, renameSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { removePath } from '../../lib/removePath.js'
import { secureStateDirectory } from '../../lib/secureState.js'

export const EYE_FILE_LIFE_MS = 10 * 60_000
export const EYE_FILES_MAX = 20
export const EYE_FILES_MAX_BYTES = 64 * 1024 * 1024

export interface EyeFiles {
  /** `look.jpg` as given, or `listen.wav` (a 44-byte header around the PCM), in a new folder; its path, or null when
   *  `sha256` (of `bytes`, hex) does not match or the write failed: nothing is then left on disk. */
  write(kind: 'look' | 'listen', bytes: Buffer, sha256: string): string | null
  /** Delete that file and its folder now (the caller quit before its path reached it). */
  remove(path: string): void
  /** Delete every file whose time has passed on either clock. With no file it returns at once, reading no clock: it
   *  runs at each fleet scan and each request. */
  sweep(): void
  /** Clear the timer and empty the folder. */
  stop(): void
}

// When it goes (or, its delete failed, is tried again), on both clocks: `due` on performance.now(), `wallDue` on
// Date.now().
interface Written { folder: string; path: string; bytes: number; due: number; wallDue: number }

// The devices' event loop writes synchronously, so no one call takes more than 1 MB: the longest sound, 960 KB, is one.
const PIECE_BYTES = 1_000_000
// O_EXCL already refuses a link in the file's place; Windows has no O_NOFOLLOW (undefined there, which `|` reads as 0).
const PART_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW

/** Makes `dir` 0700 (a symlink or another owner's folder is refused: no files, one log line) and empties it at once. */
export function createEyeFiles(options: { dir: string; log(line: string): void }): EyeFiles {
  const { dir, log } = options
  // Oldest first: every file has the same life, so the first is always the next to go.
  const written: Written[] = []
  let total = 0
  let timer: NodeJS.Timeout | undefined
  let usable = trusted(dir, log)
  if (usable) empty(dir, log)

  /** Deletes [file]'s folder and takes it off the list. A folder another program holds stays on the list, still counted
   *  toward the cap, and is tried again in 10 min: forgotten, it would stay on disk until the next start or stop.
   *  Whether it deleted it. */
  const drop = (file: Written): boolean => {
    try { removePath(file.folder) } catch (error) {
      Object.assign(file, dueIn(EYE_FILE_LIFE_MS))
      log(`[eye] file held · ${errorKind(error)}`)
      return false
    }
    written.splice(written.indexOf(file), 1)
    total -= file.bytes
    return true
  }

  // One timer, to the next file due, and none while no file exists. On performance.now(), as a wall clock set back an
  // hour would keep a file an hour longer; but that clock and the timers stop while macOS or Linux sleeps, so a sweep
  // also takes each file whose time has passed on the wall clock. The timer sweeps, and so do the fleet's scan every
  // 2 s and each request (eye.ts): after a sleep, a file goes at the first of them, not when the stopped timer fires.
  const schedule = (): void => {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (written.length === 0) return
    const next = Math.min(...written.map((file) => file.due))
    timer = setTimeout(() => {
      timer = undefined
      sweep()
    }, Math.max(0, next - performance.now()))
    timer.unref()
  }

  const sweep = (): void => {
    if (written.length === 0) return
    const now = performance.now()
    const wall = Date.now()
    let outlived = 0
    let tried = false
    for (const file of [...written]) {
      if (file.due > now && file.wallDue > wall) continue
      tried = true
      const over = Math.floor((wall - file.wallDue) / 1000)
      // A held file is not gone and is not counted: its retry starts a new due, so a later deletion measures only the
      // lateness past that retry.
      if (drop(file)) outlived = Math.max(outlived, over)
    }
    // How long a deleted file stayed past its 10 min on the wall clock, the number alone: a sleep, or a clock set
    // forward, which this cannot tell apart.
    if (outlived >= 1) log(`[eye] files · outlived wallDue by ${outlived} s`)
    // A scan that finds nothing due leaves the armed timer alone: no new timer every 2 s.
    if (tried || !timer) schedule()
  }

  const fits = (size: number): boolean =>
    written.length === 0 || (written.length < EYE_FILES_MAX && total + size <= EYE_FILES_MAX_BYTES)

  return {
    write(kind, bytes, sha256) {
      if (!usable) return null
      if (createHash('sha256').update(bytes).digest('hex') !== sha256.toLowerCase()) return null
      const pieces = kind === 'look' ? [bytes] : [wavHeader(bytes.length), bytes]
      const size = pieces.reduce((sum, piece) => sum + piece.length, 0)
      // Room first, so the disk never holds more than the cap and a full disk gets the oldest file's space. A held file
      // is tried once and passed over; held files that fill the cap refuse the write.
      for (const file of [...written]) {
        if (fits(size)) break
        drop(file)
      }
      if (!fits(size)) {
        schedule()
        return null
      }
      const folder = join(dir, randomBytes(16).toString('hex'))
      const path = join(folder, kind === 'look' ? 'look.jpg' : 'listen.wav')
      const part = `${path}.part`
      let made = false
      try {
        mkdirSync(folder, { mode: 0o700 })
        made = true
        const fd = openSync(part, PART_FLAGS, 0o600)
        try {
          for (const piece of pieces) {
            for (let at = 0; at < piece.length;) {
              // not a state file: a capture the asking agent reads once
              at += writeSync(fd, piece, at, Math.min(PIECE_BYTES, piece.length - at))
            }
          }
        } finally {
          closeSync(fd)
        }
        renameSync(part, path)
      } catch (error) {
        log(`[eye] files · write failed · ${errorKind(error)}`)
        // Only a folder this write made: a name it collided with is not its own. One its cleanup cannot delete
        // (Windows' antivirus holding the `.part` refuses the rename, then the delete) is listed as a held file, tried
        // again in 10 min as one is, so the retry and the cap delete it: unlisted, it stayed on disk until the next
        // start.
        if (made) {
          try { removePath(folder) } catch (cleanupError) {
            written.push({ folder, path, bytes: size, ...dueIn(EYE_FILE_LIFE_MS) })
            total += size
            log(`[eye] file held · ${errorKind(cleanupError)}`)
          }
        }
        schedule()
        return null
      }
      written.push({ folder, path, bytes: size, ...dueIn(EYE_FILE_LIFE_MS) })
      total += size
      schedule()
      return path
    },
    remove(path) {
      // Only a path this module wrote: the caller's word is never a path to delete.
      const file = written.find((entry) => entry.path === path)
      if (!file) return
      drop(file)
      schedule()
    },
    sweep,
    stop() {
      if (timer) clearTimeout(timer)
      timer = undefined
      written.length = 0
      total = 0
      // A refused folder is never emptied: that would delete what a link points to.
      if (usable) empty(dir, log)
      // A write after stop would leave a file no timer deletes before the next start.
      usable = false
    },
  }
}

function dueIn(ms: number): Pick<Written, 'due' | 'wallDue'> {
  return { due: performance.now() + ms, wallDue: Date.now() + ms }
}

/** [dir] made 0700, and refused when it is a link or another account's or others could write it. */
function trusted(dir: string, log: (line: string) => void): boolean {
  try {
    secureStateDirectory(dir)
    // Windows' open has no O_NOFOLLOW, so a junction passes the check above: its lstat tells it.
    if (lstatSync(dir).isSymbolicLink()) throw new Error('the eye folder is a link')
    return true
  } catch (error) {
    log(`[eye] files · folder refused · ${errorKind(error)}`)
    return false
  }
}

/** Deletes everything in [dir]: a link as itself, never what it points to. */
function empty(dir: string, log: (line: string) => void): void {
  let left = 0
  let kind = ''
  let names: string[]
  try { names = readdirSync(dir) } catch (error) {
    log(`[eye] files · sweep failed · ${errorKind(error)}`)
    return
  }
  for (const name of names) {
    try { removePath(join(dir, name)) } catch (error) {
      left += 1
      kind ||= errorKind(error)
    }
  }
  // One line a sweep, however many entries stay.
  if (left > 0) log(`[eye] files · sweep left ${left} · ${kind}`)
}

/** The 44-byte RIFF header of 16 kHz, 16-bit mono PCM, the only sound the Eye sends. */
function wavHeader(pcmBytes: number): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + pcmBytes, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16) // the fmt chunk's size
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // one channel
  header.writeUInt32LE(16_000, 24) // samples a second
  header.writeUInt32LE(32_000, 28) // bytes a second
  header.writeUInt16LE(2, 32) // bytes a sample
  header.writeUInt16LE(16, 34) // bits a sample
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(pcmBytes, 40)
  return header
}
