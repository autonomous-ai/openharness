/** Whether a file is another user's than this process's: what is in it, this person did not say. Windows names no owner, and there
 *  the home it lies in alone tells. */
export const isAnothers = ({ uid }: { uid: bigint }): boolean => process.getuid !== undefined && uid !== BigInt(process.getuid())

/** Whether others may write to a folder. Many Linux systems give each user a group of their own and let it write to all that the user
 *  makes: known, as their own pam_umask does, by its number, which is the user's. */
export const mayOthersWrite = ({ mode, uid, gid }: { mode: bigint; uid: bigint; gid: bigint }): boolean =>
  (mode & 0o2n) !== 0n || ((mode & 0o20n) !== 0n && (gid !== uid || uid === 0n))
