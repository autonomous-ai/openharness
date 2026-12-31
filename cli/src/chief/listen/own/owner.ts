import { readFile } from 'node:fs/promises'
import { userInfo } from 'node:os'

/** Whether a file is another user's than this process's: what is in it, this person did not say. Windows names no owner, and there
 *  the home it lies in alone tells. */
export const isAnothers = ({ uid }: { uid: bigint }): boolean => process.getuid !== undefined && uid !== BigInt(process.getuid())

/** Whether others may write to a folder. Many Linux systems give each user a group of the user's own name and let it write to all
 *  that the user makes: nobody else is meant, as long as nobody else is in it. */
export async function mayOthersWrite({ mode, uid, gid }: { mode: bigint; uid: bigint; gid: bigint },
  groupFile = (): Promise<string> => readFile('/etc/group', 'utf8')): Promise<boolean> {
  if (mode & 0o2n) return true
  if (!(mode & 0o20n)) return false
  if (uid === 0n) return true
  const [name, , , members = ''] = (await groupFile().catch(() => '')).split('\n').map((line) => line.split(':')).find((one) => one[2] === String(gid)) ?? []
  const { username } = userInfo()
  return name !== username || members.split(',').some((one) => one !== '' && one !== username)
}
