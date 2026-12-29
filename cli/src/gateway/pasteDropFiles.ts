import { randomUUID } from 'node:crypto'
import { constants, lstatSync, realpathSync, unlinkSync, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, readdir } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { env } from '../config/env.js'
import { nativeFileKey } from '../engines/kit/nativePaths.js'
import { errorKind } from '../lib/log.js'
import { plainFileName } from '../lib/pasteDropFiles.js'
import { shellSingleQuote } from '../lib/shellQuote.js'

/** Apart from the core's terminal drops (lib/pasteDropFiles.ts, `paste-drops`), whose sweep takes all over a day, held or not. */
const FOLDER = 'kept-files'
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const LIMIT = 500 * 1024 * 1024
/** Kept files at most, written and under way: each reservation lists the folder, so its size bounds that work too. */
const FILES_MAX = 2_000
const OURS = /^(?:picture|file)-[0-9a-f]{8}-/
const PICTURE = /^picture-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:png|jpg)$/
const FILE = /^file-[0-9a-f]{8}-(.+)$/
const WINDOWS = process.platform === 'win32'

type Kind = 'picture' | 'file'

// The picture kinds we keep, known by their first bytes. A sent name says nothing about what a file is.
const PICTURE_KINDS = [
  { start: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], ending: '.png' },
  { start: [0xff, 0xd8, 0xff], ending: '.jpg' },
]

export class KeepKindError extends Error {
  constructor() {
    super('Picture kind not kept')
    this.name = 'KeepKindError'
  }
}

function pictureEnding(bytes: Uint8Array): string {
  const kind = PICTURE_KINDS.find(({ start }) => start.every((byte, i) => bytes[i] === byte))
  if (!kind) throw new KeepKindError()
  return kind.ending
}

export interface DropReservation {
  release(): void
  write(kind: Kind, bytes: Uint8Array, filename?: string): Promise<string>
}

export interface KeptMessage {
  words: string
  pictures: readonly string[]
  ended(): void
}

interface Drop {
  path: string
  info: BigIntStats
}

/** Keep the extension, leaving room for the prefix within a filesystem's 255-byte limit, cut after the cleaning. */
function cleanName(name: string): string {
  let cleaned = plainFileName(name.trim())
  // Windows takes trailing dots and spaces off a name, so a file kept with them could not be opened by its path.
  if (WINDOWS) cleaned = cleaned.replace(/[. ]+$/, '')
  const bytes = Buffer.from(cleaned)
  let start = Math.max(0, bytes.length - 200)
  while ((bytes[start] & 0xc0) === 0x80) start++
  return bytes.subarray(start).toString().trimStart() || 'file'
}

function dropName(kind: Kind, bytes: Uint8Array, filename: string): string {
  const id = randomUUID()
  return kind === 'picture' ? 'picture-' + id + pictureEnding(bytes) : 'file-' + id.slice(0, 8) + '-' + cleanName(filename)
}

/** By a `{ bigint: true }` stat: an NTFS file id passes 2^53, and as a Number two files read as one (docs/windows-rules.md §3). */
function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return nativeFileKey(a) === nativeFileKey(b)
}

function privateMode(info: BigIntStats, mode: number): boolean {
  return WINDOWS || (Number(info.uid) === process.getuid?.() && Number(info.mode & 0o777n) === mode)
}

/** Older drops could be readable by other accounts. Change only the file we inspected, by its handle. */
async function makePrivate(path: string, info: BigIntStats, mode: number): Promise<void> {
  if (privateMode(info, mode)) return
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current = await handle.stat({ bigint: true })
    if (!sameFile(info, current) || Number(current.uid) !== process.getuid?.() || (current.isFile() && current.nlink !== 1n)) {
      throw new Error('Unsafe paste drop')
    }
    await handle.chmod(mode)
  } finally {
    await handle.close()
  }
}

/** One store per gateway. The gateway sweeps at startup, then the oldest unheld file sets the next deadline. */
export class PasteDrops {
  private readonly folder: string
  private readonly prefix: string
  private readonly held = new Map<string, number>()
  // After a restart we cannot tell which files an agent has seen. Only this process's own unclaimed writes qualify.
  private readonly unsent = new Map<string, BigIntStats>()
  private writing?: string
  private reserved = 0
  /** Reservations under way: each is a file to come. */
  private reservations = 0
  private closed = false
  private timer?: NodeJS.Timeout
  private tail = Promise.resolve()

  constructor(private readonly directory = env.ADAPTER_DATA_DIR) {
    this.folder = join(directory, FOLDER)
    this.prefix = this.folder + sep
  }

  close(): void {
    this.closed = true
    clearTimeout(this.timer)
    this.held.clear()
    this.unsent.clear()
  }

  /** A scan sees every completed write or its reservation, never both or neither. */
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const result = this.tail.then(run)
    this.tail = result.then(() => {}, () => {})
    return result
  }

  sweep(): Promise<void> {
    return this.serial(async () => {
      if (!this.closed) await this.makeRoom(0, 0)
    })
  }

  /** Null when there is no room; 'unusable' when the folder can't be used at all (linked, someone else's, unreadable). */
  async reserve(bytes: number): Promise<DropReservation | 'unusable' | null> {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > LIMIT) return null
    return this.serial(async () => {
      if (this.closed || bytes + this.reserved > LIMIT) return null
      const room = await this.makeRoom(bytes, 1)
      if (room === 'unusable') return room
      if (!room || this.closed) return null
      this.reserved += bytes
      this.reservations++
      let active = true
      const release = () => {
        if (!active) return
        active = false
        this.reserved -= bytes
        this.reservations--
      }
      return {
        release,
        write: (kind, data, filename = '') => this.serial(async () => {
          if (!active || this.closed) throw new Error('Paste reservation ended')
          try {
            if (data.byteLength > bytes) throw new Error('Paste exceeds reservation')
            return await this.write(kind, data, filename)
          } finally {
            release()
          }
        }),
      }
    })
  }

  private folderInfo(): BigIntStats | undefined {
    if (lstatSync(this.directory, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Unsafe data folder')
    }
    const folder = lstatSync(this.folder, { bigint: true, throwIfNoEntry: false })
    if (folder && (!folder.isDirectory() ||
        realpathSync.native(this.folder) !== join(realpathSync.native(this.directory), FOLDER))) {
      throw new Error('Unsafe paste folder')
    }
    return folder
  }

  private checkFolder(folder: BigIntStats): void {
    const now = this.folderInfo()
    if (!now || !sameFile(folder, now) || !privateMode(now, 0o700)) throw new Error('Unsafe paste folder')
  }

  private async write(kind: Kind, bytes: Uint8Array, filename: string): Promise<string> {
    let created: BigIntStats | undefined
    let folder: BigIntStats | undefined
    // Named before anything touches the disk: a refused kind leaves no file behind.
    const path = join(this.folder, dropName(kind, bytes, filename))
    this.writing = path
    try {
      this.folderInfo()
      await mkdir(this.folder, { recursive: true, mode: 0o700 })
      folder = this.folderInfo()
      if (!folder) throw new Error('Missing paste folder')
      await makePrivate(this.folder, folder, 0o700)
      this.checkFolder(folder)
      const handle = await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
      try {
        created = await handle.stat({ bigint: true })
        this.checkFolder(folder)
        if (!privateMode(created, 0o600) || created.nlink !== 1n) throw new Error('Unsafe paste file')
        await handle.writeFile(bytes)
      } finally {
        await handle.close()
      }
      this.checkFolder(folder)
      const info = lstatSync(path, { bigint: true })
      if (this.closed || !sameFile(created, info) || info.nlink !== 1n || !privateMode(info, 0o600) || info.size !== BigInt(bytes.byteLength)) {
        throw new Error('Incomplete paste')
      }
      this.unsent.set(path, info)
      if (!this.timer) this.schedule(DAY)
      return path
    } catch (error) {
      if (created && folder) {
        try {
          this.checkFolder(folder)
          if (sameFile(created, lstatSync(path, { bigint: true }))) unlinkSync(path)
        } catch (cleanup) {
          console.warn('[paste-drops] cleanup failed', errorKind(cleanup))
          if (!this.timer) this.schedule(HOUR)
        }
      }
      throw new Error('Paste write failed: ' + errorKind(error))
    } finally {
      this.writing = undefined
    }
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.closed || delay === Infinity) return
    // A future mtime must not overflow Node's timer.
    this.timer = setTimeout(() => { void this.sweep() }, Math.ceil(Math.min(delay, DAY)))
    this.timer.unref()
  }

  private async list(folder: BigIntStats): Promise<Drop[]> {
    const drops: Drop[] = []
    for (const name of await readdir(this.folder)) {
      if (!OURS.test(name)) continue
      this.checkFolder(folder)
      const path = join(this.folder, name)
      const info = await lstat(path, { bigint: true })
      if (!info.isFile() && !info.isSymbolicLink()) continue
      if (info.isFile() && info.nlink === 1n) {
        try {
          await makePrivate(path, info, 0o600)
        } catch (error) {
          // An unreadable old file still counts against the limit and can expire.
          console.warn('[paste-drops] permissions failed', errorKind(error))
        }
      }
      drops.push({ path, info })
    }
    this.checkFolder(folder)
    return drops
  }

  private canEvict({ path, info }: Drop, now: number): boolean {
    if (this.held.has(path)) return false
    const written = this.unsent.get(path)
    return !!written && sameFile(written, info) && now - Number(info.mtimeMs) > HOUR
  }

  private remove(folder: BigIntStats, drop: Drop): void {
    this.checkFolder(folder)
    const now = lstatSync(drop.path, { bigint: true })
    // No await between checking the claim and unlinking. A replacement gets its own day.
    if (!sameFile(drop.info, now) || now.mtimeMs !== drop.info.mtimeMs || this.held.has(drop.path)) {
      throw new Error('Paste drop changed')
    }
    unlinkSync(drop.path)
    this.unsent.delete(drop.path)
  }

  /** Expire by age even without a request. Under pressure, check that all the eligible files together
   * give the bytes and the count asked before evicting anything. An overfull folder never loses sent files. */
  private async makeRoom(bytes: number, files: number): Promise<boolean | 'unusable'> {
    try {
      const folder = this.folderInfo()
      if (!folder) {
        this.unsent.clear()
        this.schedule(Infinity)
        return true
      }
      await makePrivate(this.folder, folder, 0o700)
      this.checkFolder(folder)
      const drops = await this.list(folder)
      if (this.closed) return false
      if (this.unsent.size) {
        const present = new Set(drops.map(drop => drop.path))
        for (const path of this.unsent.keys()) if (!present.has(path)) this.unsent.delete(path)
      }
      const now = Date.now()
      const remaining = new Set<Drop>()
      let needed = this.reserved + bytes - LIMIT
      for (const drop of drops) {
        if (now - Number(drop.info.mtimeMs) >= DAY && !this.held.has(drop.path)) {
          this.remove(folder, drop)
        } else {
          remaining.add(drop)
          needed += Number(drop.info.size)
        }
      }
      let extra = remaining.size + this.reservations + files - FILES_MAX
      if ((needed > 0 || extra > 0) && files > 0) {
        const eligible = [...remaining].filter(drop => this.canEvict(drop, now))
        const available = eligible.reduce((sum, drop) => sum + Number(drop.info.size), 0)
        if (available >= needed && eligible.length >= extra) {
          eligible.sort((a, b) => Number(a.info.mtimeMs - b.info.mtimeMs))
          for (const drop of eligible) {
            this.remove(folder, drop)
            remaining.delete(drop)
            needed -= Number(drop.info.size)
            extra--
            if (needed <= 0 && extra <= 0) break
          }
        }
      }
      let next = Infinity
      for (const drop of remaining) {
        if (!this.held.has(drop.path)) next = Math.min(next, Number(drop.info.mtimeMs) + DAY - now)
      }
      this.schedule(next)
      return needed <= 0 && extra <= 0
    } catch (error) {
      console.warn('[paste-drops] sweep failed', errorKind(error))
      this.schedule(HOUR)
      return 'unusable'
    }
  }

  private keptName(line: string): string | null {
    if (!line.startsWith(this.prefix)) return null
    const name = line.slice(this.prefix.length)
    const own = FILE.exec(name)?.[1]
    return PICTURE.test(name) || (own !== undefined && cleanName(own) === own) ? name : null
  }

  /** Only the exact names we gave out can be held. On case-insensitive disks an alias would miss the sweep's hold. */
  private isThere(name: string): boolean {
    try {
      const folder = this.folderInfo()
      if (!folder || !privateMode(folder, 0o700)) return false
      const path = this.prefix + name
      if (path === this.writing) return false
      const info = lstatSync(path, { bigint: true })
      return info.isFile() && info.nlink === 1n && privateMode(info, 0o600) &&
        realpathSync.native(path) === join(realpathSync.native(this.folder), name)
    } catch {
      return false
    }
  }

  /** Only a trailing run of at most ten kept paths is part of a message. Claim it all before yielding. */
  takeKept(text: string): KeptMessage | 'gone' | null {
    const names: string[] = []
    let end = text.length
    while (end >= 0 && names.length <= 10) {
      const start = text.lastIndexOf('\n', end - 1) + 1
      const name = this.keptName(text.slice(start, end))
      if (name === null) break
      names.unshift(name)
      end = start - 1
    }
    if (!names.length) return null
    if (this.closed || names.length > 10 || !names.every(name => this.isThere(name))) return 'gone'
    const pictures: string[] = []
    const files: string[] = []
    for (const name of names) {
      const path = this.prefix + name
      this.unsent.delete(path)
      this.held.set(path, (this.held.get(path) ?? 0) + 1)
      if (PICTURE.test(name)) pictures.push(path)
      else files.push(path)
    }
    let ended = false
    return {
      // Quoted as a picture's path is, so that a space in the folder or the name stays one path.
      words: [text.slice(0, Math.max(0, end)), ...files.map(shellSingleQuote)].filter(Boolean).join('\n'),
      pictures,
      ended: () => {
        if (ended || this.closed) return
        ended = true
        for (const path of [...pictures, ...files]) {
          const count = this.held.get(path)!
          if (count === 1) this.held.delete(path)
          else this.held.set(path, count - 1)
        }
        void this.sweep()
      },
    }
  }
}
