/** A file id above 2^53, faked on any system: NTFS gives such ids, which Node's Number stat rounds (10414574138342295 read
 *  as 10414574138342296, Windows 11, 2026-12-02). APFS and ext4 stay far below. */
import type { BigIntStats, StatOptions, Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'

export const LARGE_INO = 10414574138342295n
/** Another file's id, which a Number stat rounds to the same value as LARGE_INO's. */
export const NEAR_INO = 10414574138342297n

/** [info] with the inode [ino]: exact in a bigint stat, rounded as Node rounds it in a Number one. */
export function withIno<T extends Stats | BigIntStats>(info: T, ino: bigint): T {
  return Object.setPrototypeOf({ ...info, ino: typeof info.ino === 'bigint' ? ino : Number(ino) }, Object.getPrototypeOf(info))
}

/** [handle], whose stat answers the inode [ino]. */
export function inoHandle(handle: FileHandle, ino: bigint): FileHandle {
  const stat = handle.stat.bind(handle) as (opts?: StatOptions) => Promise<Stats | BigIntStats>
  return Object.assign(handle, { stat: async (opts?: StatOptions) => withIno(await stat(opts), ino) })
}
