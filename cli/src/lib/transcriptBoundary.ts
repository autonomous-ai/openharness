import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, readSync } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { openTranscriptSync } from '../engines/kit/transcriptOpen.js'

/** A device or inode number, exact, in decimal: read from a bigint stat, as NTFS gives file ids above 2^53, which Node's
 *  Number stat rounds (10414574138342295 read as 10414574138342296, Windows 11, 2026-12-02). Two files whose ids differ
 *  only past 2^53 would be one file as Numbers. */
export type FileId = string

/** At most 20 digits: a device or inode number is an unsigned 64-bit integer. */
export function fileId(value: unknown): value is FileId {
  return typeof value === 'string' && /^\d{1,20}$/.test(value)
}

export interface RecoveryBoundary { offset: number; device: FileId; inode: FileId; digest: string }
export type TranscriptFileIdentity = Pick<RecoveryBoundary, 'device' | 'inode'>

/** The code is the error's `code` as well as its words: a log line names a failure by its code (`errorKind`). */
export const boundaryChanged = (): Error =>
  Object.assign(new Error('ENGINE_CONTROL_BOUNDARY_CHANGED'), { code: 'ENGINE_CONTROL_BOUNDARY_CHANGED' })

export async function verifyTranscriptHandle(handle: FileHandle, expected?: TranscriptFileIdentity): Promise<void> {
  if (!expected) return
  const actual = await handle.stat({ bigint: true })
  if (!actual.isFile() || String(actual.dev) !== expected.device || String(actual.ino) !== expected.inode) {
    throw boundaryChanged()
  }
}

/** The control action does not wait for an interpreter. At most 1 KiB is read synchronously to bind
 * its boundary to a regular file and its surrounding bytes. Unknown evidence is retained as a hold. */
export function recoveryBoundary(file: string, at?: RecoveryBoundary): RecoveryBoundary {
  const fd = openTranscriptSync(file)
  try {
    const before = fstatSync(fd, { bigint: true }), offset = at?.offset ?? Number(before.size)
    if (before.size < BigInt(offset)) throw new Error('the transcript was replaced or truncated')
    const bytes = Math.min(offset, 512), first = Buffer.alloc(bytes), last = Buffer.alloc(bytes)
    if (readSync(fd, first, 0, bytes, 0) !== bytes || readSync(fd, last, 0, bytes, offset - bytes) !== bytes) {
      throw new Error('the transcript boundary is unreadable')
    }
    if (offset && last[bytes - 1] !== 10) throw new Error('the transcript boundary is an incomplete record')
    const after = fstatSync(fd, { bigint: true }), path = lstatSync(file, { bigint: true })
    // In nanoseconds: a bigint stat's mtimeMs and ctimeMs are whole milliseconds, and drop a write within one that a
    // Number stat's fraction kept.
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs
      || path.dev !== after.dev || path.ino !== after.ino || path.isSymbolicLink()) {
      throw new Error('the transcript changed while its boundary was read')
    }
    const result = { offset, device: String(after.dev), inode: String(after.ino),
      digest: createHash('sha256').update(first).update(last).digest('hex') }
    if (at && (at.device !== result.device || at.inode !== result.inode || at.digest !== result.digest)) {
      throw new Error('the transcript no longer matches the control boundary')
    }
    return result
  } finally { closeSync(fd) }
}
