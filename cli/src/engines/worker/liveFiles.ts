import { createHash } from 'node:crypto'
import { openTranscript } from '../kit/transcriptOpen.js'
import type { LiveStamp } from './liveProtocol.js'
import { verifyTranscriptHandle, type TranscriptFileIdentity } from '../../lib/transcriptBoundary.js'

/** Fingerprint a delivered prefix without rereading the conversation. At byte zero no content exists
 *  to preserve: an empty or missing transcript becoming a file is ordinary first-turn delivery. */
export async function stampAt(file: string, offset: number, expectedFile?: TranscriptFileIdentity): Promise<LiveStamp | null> {
  if (offset === 0) return null
  const handle = await openTranscript(file)
  try {
    if (expectedFile) await verifyTranscriptHandle(handle, expectedFile)
    const stat = await handle.stat({ bigint: true })
    if (stat.size < BigInt(offset)) throw new Error('ENGINE_TRANSCRIPT_CHANGED')
    const bytes = Math.min(offset, 512)
    const first = Buffer.alloc(bytes), last = Buffer.alloc(bytes)
    const head = await handle.read(first, 0, bytes, 0)
    const tail = await handle.read(last, 0, bytes, offset - bytes)
    if (head.bytesRead !== bytes || tail.bytesRead !== bytes) throw new Error('ENGINE_TRANSCRIPT_CHANGED')
    return stampOf(stat.dev, stat.ino, first, last)
  } finally { await handle.close() }
}

export function sameStamp(a: LiveStamp | null, b: LiveStamp | null): boolean {
  return a === null ? b === null : b !== null && a.device === b.device && a.inode === b.inode
    && a.bytes === b.bytes && a.digest === b.digest
}

/** The same bounded fingerprint when a tail already holds these bytes from its own read. The ids come from a bigint stat:
 *  a Number one rounds NTFS's ids above 2^53. */
export function stampOf(device: bigint, inode: bigint, first: Buffer, last: Buffer): LiveStamp {
  return { device: String(device), inode: String(inode), bytes: first.length,
    digest: createHash('sha256').update(first).update(last).digest('hex') }
}
