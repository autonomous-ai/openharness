/**
 * The received folder (docs/plans/2026-12-09-send-file-design.md, "Receiver's service"): where a file another harness
 * sent with a message is written, `<root>/<message id>/<name>`, before the message reaches its pane. A transfer writes
 * `<name>.part` chunk by chunk, in order, with a running SHA-256; the last chunk is checked against the header and the
 * `.part` renamed into place, so a file under its own name is always whole and checked. Folders are 0700 and files
 * 0600: nothing here is ever opened or run, only written for the agent to read.
 *
 * Transfers live in memory only. A daemon that restarts forgets them and deletes what it finds of one when its sender
 * begins again: no file on disk names its sender, so a stale `.part` cannot be trusted to be that sender's. Received
 * files are not state files (lib/secureState.ts): a `.part` is written in place chunk by chunk and renamed whole.
 */
import { createHash, type Hash } from 'node:crypto'
import { closeSync, futimesSync, type Dirent, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, utimesSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { homePath } from '../config/envFields.js'
import { removePath } from '../lib/removePath.js'
import { cleanFileName, PART } from './fileName.js'
import { CHUNK_BYTES, chunkCount, chunkLength, isMessageId, LIMITS, MessageError, parseFileHeader, type FileHeader } from './model.js'

/** Where received files go: `HARNESS_RECEIVED_DIR`, read here where it is used, else `received` in the daemon's own data
 *  folder. Never one folder for every daemon on a computer: each sweeps the files whose message it does not hold, so a dev
 *  daemon would delete the release daemon's still waiting. */
export const receivedRoot = (dataDir: string, env: NodeJS.ProcessEnv = process.env): string =>
  homePath(env.HARNESS_RECEIVED_DIR ?? '') || join(dataDir, 'received')

/** The harness a file comes from. */
export interface FileFrom { machineId: string; agentId: string }

/** What a receiver answers of a file: whole and checked, or the highest chunk it holds in order (-1 for none). */
export type FileProgress = { whole: true } | { have: number }

/** What became here of the message a file came with, as the service holds it: `waiting` while an agent here is still to
 *  be told where the file is, `reached` once none is, `none` while no message of it is recorded. */
export type FileMessage = 'waiting' | 'reached' | 'none'

interface Transfer { from: FileFrom; header: FileHeader; next: number; hash: Hash; done: boolean }

/** A message's folder as the disk holds it: its files' bytes, its last change (its own or a file's), and whether it holds
 *  a file under its own name rather than only a `.part`. */
interface Folder { bytes: number; at: number; whole: boolean }

const SWEEP_RULES = ['age', 'part', 'room'] as const
export type SweepRule = typeof SWEEP_RULES[number]

/**
 * How long a whole file whose message never came keeps its room. Its sender hands the message over right after the last
 * chunk, so one still without it this long is left: by another account's harness that sends files and never their
 * messages, which would hold the folder full for 7 days (a security finding of phase 3), or by a message the limits
 * refused. A sender that still means to send it begins it again.
 */
const ORPHAN_IDLE = 10 * 60_000
// copyIn's transfer is begun and ended within one call, so no sender's request can come between: no machine has this id.
const HERE: FileFrom = { machineId: '', agentId: '' }

const sameSender = (a: FileFrom, b: FileFrom): boolean => a.machineId === b.machineId && a.agentId === b.agentId
const progress = (t: Transfer): FileProgress => (t.done ? { whole: true } : { have: t.next - 1 })
/** An open transfer holds its size in whole chunks, at least one, so the room bounds how many can be open at once. */
const reserved = (size: number): number => Math.max(1, chunkCount(size)) * CHUNK_BYTES
const corrupt = (): MessageError => new MessageError('FILE_CORRUPT', 'The file arrived damaged.')
const refused = (): MessageError => new MessageError('REFUSED', 'That message\'s file comes from another harness.')
const full = (): MessageError => new MessageError('RECEIVED_FULL', 'This computer holds 500 MB of received files still waiting to be read.')
/** Times on disk are the clock's this was given, so its age and idle rules read one clock. */
const stamp = (path: string, now: number): void => utimesSync(path, now / 1000, now / 1000)

function writeAll(fd: number, data: Buffer, position: number): void {
  for (let done = 0; done < data.length;) done += writeSync(fd, data, done, data.length - done, position + done)
}

export class ReceivedFiles {
  private readonly transfers = new Map<string, Transfer>()
  /** Listed from the disk at first use and at each sweep, and kept as this process changes it. */
  private folders: Map<string, Folder> | null = null

  /** `taken` hears of each folder the sweep or the room for another file took (deleted, or left for the next sweep
   *  when it will not go), so what its owner keeps of that transfer goes with it. */
  constructor(private readonly root: string, private readonly taken: (messageId: string) => void = () => {}) {}

  /**
   * Opens a file's transfer, or answers how far its sender's got. A message id the sender has not begun here starts
   * from chunk 0, over whatever an earlier run left in its folder, once the room fits it.
   */
  begin(messageId: string, from: FileFrom, header: FileHeader, message: (messageId: string) => FileMessage, now: number): FileProgress {
    const dir = this.dir(messageId)
    const file = parseFileHeader(header)
    if (!file) throw new MessageError('INVALID_FILE', 'That is not a file\'s header.')
    const known = this.transfers.get(messageId)
    if (known) {
      if (!sameSender(known.from, from)) throw refused()
      return progress(known)
    }
    // What an earlier run left goes first. A folder that will not go fails the begin with its own error, before any
    // other is taken for its room: its sender begins again later.
    removePath(dir)
    this.list().delete(messageId)
    this.makeRoom(reserved(file.size), message, now)
    const transfer: Transfer = { from: { machineId: from.machineId, agentId: from.agentId }, header: file, next: 0, hash: createHash('sha256'), done: false }
    this.transfers.set(messageId, transfer)
    this.list().set(messageId, { bytes: 0, at: now, whole: false })
    try {
      mkdirSync(this.root, { recursive: true, mode: 0o700 })
      mkdirSync(dir, { mode: 0o700 })
      const part = join(dir, file.name + PART)
      closeSync(openSync(part, 'wx', 0o600))
      stamp(part, now)
      stamp(dir, now)
      if (file.size === 0) this.finish(messageId, transfer, now)
    } catch (error) {
      this.drop(messageId)
      throw error
    }
    return progress(transfer)
  }

  /** Writes the sender's next chunk; any other is answered with how far it got, and nothing is written. */
  chunk(messageId: string, from: FileFrom, index: number, data: Buffer, now: number): FileProgress {
    const transfer = this.transfers.get(messageId)
    if (!transfer) throw new MessageError('FILE_NOT_BEGUN', 'That file was not begun here.')
    if (!sameSender(transfer.from, from)) throw refused()
    if (transfer.done || index !== transfer.next) return progress(transfer)
    const { size, name } = transfer.header
    // Any failure ends the transfer and takes its .part: the sender's next begin starts it again, where a transfer kept
    // over a .part gone or half written would answer chunks it can no longer write.
    try {
      if (data.length !== chunkLength(size, index)) throw corrupt()
      const fd = openSync(join(this.root, messageId, name + PART), 'r+')
      try {
        writeAll(fd, data, index * CHUNK_BYTES)
        futimesSync(fd, now / 1000, now / 1000)
      } finally {
        closeSync(fd)
      }
      transfer.hash.update(data)
      transfer.next++
      if (transfer.next === chunkCount(size)) this.finish(messageId, transfer, now)
    } catch (error) {
      this.drop(messageId)
      throw error
    }
    return progress(transfer)
  }

  /** Whether `from`'s file for the message is whole and checked here. */
  whole(messageId: string, from: FileFrom): boolean {
    const transfer = this.transfers.get(messageId)
    return !!transfer && transfer.done && sameSender(transfer.from, from)
  }

  /** Where the message's file is once whole: the `File:` line's path. */
  path(messageId: string, header: FileHeader): string {
    return join(this.dir(messageId), cleanFileName(header.name))
  }

  /** Copies a file of this machine (the sender's spool copy) in, checked against its header as a sent one is. */
  copyIn(messageId: string, header: FileHeader, source: string, message: (messageId: string) => FileMessage, now: number): string {
    if (this.transfers.has(messageId)) throw refused()
    const fd = openSync(source, 'r')
    try {
      this.begin(messageId, HERE, header, message, now)
      const buffer = Buffer.allocUnsafe(CHUNK_BYTES)
      for (let index = 0; index < chunkCount(header.size); index++) {
        const read = readSync(fd, buffer, 0, chunkLength(header.size, index), index * CHUNK_BYTES)
        this.chunk(messageId, HERE, index, buffer.subarray(0, read), now)
      }
    } finally {
      closeSync(fd)
      this.forget(messageId)
    }
    return this.path(messageId, header)
  }

  /** Ends the message's transfer once its message is taken: a whole file stays, a `.part` goes. */
  forget(messageId: string): void {
    const transfer = this.transfers.get(messageId)
    if (transfer?.done) this.transfers.delete(messageId)
    else if (transfer) this.drop(messageId)
  }

  /** The room taken: every message's files, an open transfer's counted at the room it holds. */
  bytes(): number {
    let total = 0
    for (const [id, folder] of this.list()) total += this.held(id) ?? folder.bytes
    return total
  }

  /**
   * Deletes, from a fresh look at the disk: folders older than `LIMITS.receivedAge`; the transfers their senders
   * never ended, as `part`: folders with only a `.part`, idle over `LIMITS.partIdle` (an open transfer that long idle
   * is dead: its sender begins it again), and whole files whose message never came, idle `ORPHAN_IDLE`; then the
   * oldest whose messages reached their panes until the room is within `LIMITS.receivedBytes`. A whole file whose
   * message still waits goes only by its age. Returns each rule that deleted anything.
   */
  sweep(message: (messageId: string) => FileMessage, now: number): Array<{ rule: SweepRule; count: number; bytes: number }> {
    this.folders = null
    const swept = { age: { count: 0, bytes: 0 }, part: { count: 0, bytes: 0 }, room: { count: 0, bytes: 0 } }
    // Counted once gone: one that will not go is tried again by the next sweep.
    const remove = (rule: SweepRule, id: string, folder: Folder): boolean => {
      if (!this.take(id)) return false
      swept[rule].count++
      swept[rule].bytes += folder.bytes
      return true
    }
    for (const [id, folder] of [...this.list()]) {
      if (now - folder.at > LIMITS.receivedAge) remove('age', id, folder)
      else if (!folder.whole && now - folder.at > LIMITS.partIdle) remove('part', id, folder)
      else if (this.orphan(id, folder, message, now)) remove('part', id, folder)
    }
    let total = this.bytes()
    for (const [id, folder] of this.takeable(message, now)) {
      if (total <= LIMITS.receivedBytes) break
      if (remove('room', id, folder)) total -= folder.bytes
    }
    return SWEEP_RULES.filter((rule) => swept[rule].count > 0).map((rule) => ({ rule, ...swept[rule] }))
  }

  private dir(messageId: string): string {
    if (!isMessageId(messageId)) throw new MessageError('INVALID_MESSAGE', 'That is not a message.')
    return join(this.root, messageId)
  }

  /** The room an open transfer holds, or undefined for a folder no transfer is writing. */
  private held(messageId: string): number | undefined {
    const transfer = this.transfers.get(messageId)
    return transfer && !transfer.done ? reserved(transfer.header.size) : undefined
  }

  private finish(messageId: string, transfer: Transfer, now: number): void {
    if (transfer.hash.digest('hex') !== transfer.header.sha256) throw corrupt()
    const dir = join(this.root, messageId)
    renameSync(join(dir, transfer.header.name + PART), join(dir, transfer.header.name))
    stamp(dir, now)
    transfer.done = true
    this.list().set(messageId, { bytes: transfer.header.size, at: now, whole: true })
  }

  /**
   * Ends the message's transfer, then deletes its folder; false when the folder will not go (Windows refuses a file an
   * agent or a scanner holds open; a read-only folder in it), which stays listed as the disk now holds it, as a fresh
   * listing would. Never throws: one such folder would stop a sweep, or replace the error that ended its transfer.
   */
  private drop(messageId: string): boolean {
    this.transfers.delete(messageId)
    const dir = join(this.root, messageId)
    try {
      removePath(dir)
    } catch {
      const left = this.look(dir)
      if (left) this.list().set(messageId, left)
      else this.list().delete(messageId)
      return false
    }
    this.list().delete(messageId)
    return true
  }

  /** Drops a folder the sweep or the room for another file took, and tells its owner; false when it will not go. */
  private take(messageId: string): boolean {
    const gone = this.drop(messageId)
    this.taken(messageId)
    return gone
  }

  /** Makes `bytes` more fit, deleting what `takeable` gives in its order; RECEIVED_FULL, deleting nothing, when that
   *  cannot make it fit, and once it is through them when those that would not go leave it short. */
  private makeRoom(bytes: number, message: (messageId: string) => FileMessage, now: number): void {
    let total = this.bytes()
    if (total + bytes <= LIMITS.receivedBytes) return
    const candidates = this.takeable(message, now)
    if (total - candidates.reduce((sum, [, folder]) => sum + folder.bytes, 0) + bytes > LIMITS.receivedBytes) throw full()
    for (const [id, folder] of candidates) {
      if (total + bytes <= LIMITS.receivedBytes) return
      // One that will not go frees nothing: the next is taken in its place.
      if (this.take(id)) total -= folder.bytes
    }
    if (total + bytes > LIMITS.receivedBytes) throw full()
  }

  /** The folders that may go for room, in the order they go: whole files whose message never came, idle `ORPHAN_IDLE`,
   *  which hold room for nothing; then those whose messages reached their panes. Each oldest first; none an open
   *  transfer is writing. */
  private takeable(message: (messageId: string) => FileMessage, now: number): Array<[string, Folder]> {
    const free = [...this.list()].filter(([id]) => this.held(id) === undefined).sort(([, a], [, b]) => a.at - b.at)
    return [...free.filter(([id, folder]) => this.orphan(id, folder, message, now)), ...free.filter(([id]) => message(id) === 'reached')]
  }

  /** A whole file no transfer is writing, whose message never came, idle `ORPHAN_IDLE`. Its transfer, if this process
   *  still holds it, goes with it: the file was whole, so only its message was awaited. */
  private orphan(messageId: string, folder: Folder, message: (messageId: string) => FileMessage, now: number): boolean {
    return folder.whole && this.held(messageId) === undefined && now - folder.at >= ORPHAN_IDLE && message(messageId) === 'none'
  }

  private list(): Map<string, Folder> {
    if (this.folders) return this.folders
    const folders = new Map<string, Folder>()
    let entries: Dirent[] = []
    try {
      entries = readdirSync(this.root, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    // Only a real folder named as a message is one of ours: a link or anything else under the root is left alone.
    for (const entry of entries) {
      if (!entry.isDirectory() || !isMessageId(entry.name)) continue
      const folder = this.look(join(this.root, entry.name))
      if (folder) folders.set(entry.name, folder)
    }
    this.folders = folders
    return folders
  }

  /** A message's folder as the disk holds it; null for one gone, or unreadable, since the listing: a sweep that threw on
   *  one folder would never delete any. */
  private look(dir: string): Folder | null {
    try {
      let at = lstatSync(dir).mtimeMs, bytes = 0, whole = false
      for (const name of readdirSync(dir)) {
        const stats = lstatSync(join(dir, name))
        at = Math.max(at, stats.mtimeMs)
        if (!stats.isFile()) continue
        bytes += stats.size
        whole ||= !name.endsWith(PART)
      }
      return { bytes, at, whole }
    } catch {
      return null
    }
  }
}
