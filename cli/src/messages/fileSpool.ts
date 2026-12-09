/**
 * The sender's spool of the files sent with Agent Messages (docs/plans/2026-12-09-send-file-design.md, call 2).
 * `harness send --file` streams a file to the service in 64 KiB chunks, written to `<dir>/<transfer>.part`; once whole
 * and its SHA-256 the header's, the part is renamed to `<dir>/<message id>`, the copy the service hands each machine
 * until every one holds it. So the source may change or vanish once `harness send` returns.
 *
 * Bounded: an open transfer reserves its size in whole chunks (at least one, so empty files bound how many are open)
 * and a copy counts its bytes, together at most `LIMITS.spoolBytes`. Transfers are kept in memory only: one its CLI no
 * longer waits on gives its room to the next one opened, a part idle over `LIMITS.partIdle` (the CLI gone, or the
 * service restarted under it) is swept, as is a copy no hand-over holds.
 *
 * No state file: what this writes is chunks of a data file, renamed into place whole once checked, never a record read
 * back (lib/stateWrites.guard.spec.ts). Synchronous `fs`: the messages service is a process of its own, and each write
 * is one 64 KiB chunk.
 */
import { createHash, type Hash, randomBytes } from 'node:crypto'
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, type Stats, writeSync } from 'node:fs'
import { join } from 'node:path'
import { CHUNK_BYTES, chunkCount, chunkLength, type FileHeader, isMessageId, LIMITS, MessageError } from './model.js'

/** A file the CLI is streaming in. */
interface Transfer {
  owner: string
  header: FileHeader
  /** The next chunk: every one below it is written and in `hash`. */
  next: number
  hash: Hash
  /** When it was opened or last written: idle over `ABANDONED_IDLE`, its room goes to the next file opened; over
   *  `LIMITS.partIdle`, it is swept. */
  last: number
  /** The room it holds while open. */
  reserved: number
}

const PART = /^([0-9a-f]{32})\.part$/
const MiB = 1024 * 1024
/**
 * How long an open transfer is idle once its CLI gave up on it (killed, or its seal refused): `harness send --file`
 * waits 30 s for each answer (command.ts `SEND_TIMEOUT_MS`) and sends its next request at once, and as long again is
 * the margin. Its room then goes to the next file opened, not after the sweep's hour: 25 such transfers would refuse
 * every file till then.
 */
const ABANDONED_IDLE = 60_000

const chunkRefused = (message: string): MessageError => new MessageError('FILE_CHUNK', message)
const lost = (): MessageError => new MessageError('FILE_LOST', 'The file is no longer on this computer.')

/** What is at `path`, not following a link; null once it is gone. */
function statOf(path: string): Stats | null {
  try { return lstatSync(path) } catch { return null }
}

/** Deletes one file; false when it is still there (Windows refuses a file a scanner holds open): the sweep tries again. */
function removed(path: string): boolean {
  try { rmSync(path, { force: true }); return true } catch { return false }
}

export class FileSpool {
  private readonly transfers = new Map<string, Transfer>()
  /** The copies on disk and their bytes, by message id: listed once, then kept as copies are sealed and dropped. */
  private listed: Map<string, number> | null = null

  /** `dir` is `<state dir>/outgoing`. */
  constructor(private readonly dir: string) {}

  /** The room taken: the copies' bytes and the open transfers' reservations. */
  bytes(): number {
    let total = 0
    for (const size of this.copies().values()) total += size
    for (const transfer of this.transfers.values()) total += transfer.reserved
    return total
  }

  /** Opens a transfer for `owner` (the sending agent), reserving its room once those given up on are dropped; refused
   *  `FILE_BUDGET` when the spool is full. */
  open(owner: string, header: FileHeader, now: number): string {
    const reserved = Math.max(1, chunkCount(header.size)) * CHUNK_BYTES
    for (const [id, open] of this.transfers) if (now - open.last > ABANDONED_IDLE) this.drop(id)
    if (this.bytes() + reserved > LIMITS.spoolBytes) {
      throw new MessageError('FILE_BUDGET',
        `Too many files are still on their way from this computer (${LIMITS.spoolBytes / MiB} MB). Try again once some are delivered.`)
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    chmodSync(this.dir, 0o700)
    const id = randomBytes(16).toString('hex')
    closeSync(openSync(this.part(id), 'wx', 0o600))
    this.transfers.set(id, { owner, header, next: 0, hash: createHash('sha256'), last: now, reserved })
    return id
  }

  /** Writes chunk `index` of an open transfer of `owner`'s: the next one; one written already is ignored. */
  write(transfer: string, owner: string, index: number, data: Buffer, now: number): void {
    const open = this.owned(transfer, owner)
    // The CLI sends a chunk again whose answer it lost: written once.
    if (Number.isInteger(index) && index >= 0 && index < open.next) return
    if (index !== open.next || index >= chunkCount(open.header.size) || data.length !== chunkLength(open.header.size, index)) {
      throw chunkRefused('A chunk of the file came out of order. Nothing was sent.')
    }
    const fd = openSync(this.part(transfer), 'r+')
    try {
      // At the chunk's own offset, so a chunk a full disk cut short is written whole again, never after its own start.
      // not a state file: a chunk of a data file, renamed into place whole once checked (seal)
      for (let done = 0; done < data.length;) done += writeSync(fd, data, done, data.length - done, index * CHUNK_BYTES + done)
    } finally { closeSync(fd) }
    open.hash.update(data)
    open.next++
    open.last = now
  }

  /** Makes a whole transfer the copy of message `messageId` and gives its header; one whose bytes are not the header's
   *  is deleted, `FILE_CORRUPT`. */
  seal(transfer: string, owner: string, messageId: string): FileHeader {
    const open = this.owned(transfer, owner)
    if (!isMessageId(messageId)) throw new MessageError('INVALID_REQUEST', 'That is not a message id.')
    if (open.next !== chunkCount(open.header.size)) throw chunkRefused('The file did not arrive whole. Nothing was sent.')
    // A copy of the hash, so a rename that fails leaves the transfer as it was.
    if (open.hash.copy().digest('hex') !== open.header.sha256) {
      this.drop(transfer)
      throw new MessageError('FILE_CORRUPT', 'The file changed while it was sent. Nothing was sent.')
    }
    renameSync(this.part(transfer), join(this.dir, messageId))
    this.transfers.delete(transfer)
    this.copies().set(messageId, open.header.size)
    return open.header
  }

  /** Where message `messageId`'s copy is, or null when there is none. */
  path(messageId: string): string | null {
    const path = isMessageId(messageId) ? join(this.dir, messageId) : null
    return path && existsSync(path) ? path : null
  }

  /** Chunk `index` of message `messageId`'s copy, as it was sealed; `FILE_LOST` when the copy no longer holds it. */
  chunk(messageId: string, index: number): Buffer {
    const size = this.copies().get(messageId)
    if (size === undefined || !Number.isInteger(index) || index < 0 || index >= chunkCount(size)) throw lost()
    let fd: number
    try { fd = openSync(join(this.dir, messageId), 'r') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw lost()
      throw error
    }
    try {
      const data = Buffer.alloc(chunkLength(size, index))
      // Short only when the copy was cut since: it is no longer the file sealed.
      if (readSync(fd, data, 0, data.length, index * CHUNK_BYTES) !== data.length) throw lost()
      return data
    } finally { closeSync(fd) }
  }

  /** Deletes an open transfer, or a message's copy, by its id. */
  drop(id: string): void {
    if (this.transfers.delete(id)) {
      removed(this.part(id))
      return
    }
    if (isMessageId(id) && removed(join(this.dir, id))) this.copies().delete(id)
  }

  /** Deletes the parts idle over `LIMITS.partIdle`, whether a transfer here owns them or an earlier service's did, and
   *  the copies `keep` refuses; gives what it deleted. */
  sweep(keep: (messageId: string) => boolean, now: number): { count: number; bytes: number } {
    const swept = { count: 0, bytes: 0 }
    for (const name of this.names()) {
      const part = PART.exec(name)?.[1]
      if (part === undefined && !(isMessageId(name) && !keep(name))) continue
      const path = join(this.dir, name)
      const stats = statOf(path)
      if (!stats?.isFile()) continue
      // A part no transfer here owns is an earlier service's: its file's time says how long it has been idle.
      if (part !== undefined && now - (this.transfers.get(part)?.last ?? stats.mtimeMs) <= LIMITS.partIdle) continue
      if (!removed(path)) continue
      if (part !== undefined) this.transfers.delete(part)
      else this.copies().delete(name)
      swept.count++
      swept.bytes += stats.size
    }
    return swept
  }

  private owned(transfer: string, owner: string): Transfer {
    const open = this.transfers.get(transfer)
    if (!open || open.owner !== owner) throw chunkRefused('No such file transfer from this harness. Nothing was sent.')
    return open
  }

  private part(transfer: string): string {
    return join(this.dir, `${transfer}.part`)
  }

  private copies(): Map<string, number> {
    if (this.listed) return this.listed
    const listed = new Map<string, number>()
    for (const name of this.names()) {
      const stats = isMessageId(name) ? statOf(join(this.dir, name)) : null
      if (stats?.isFile()) listed.set(name, stats.size)
    }
    return (this.listed = listed)
  }

  /** What the folder holds; nothing before the first file is spooled. */
  private names(): string[] {
    try { return readdirSync(this.dir) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
}
