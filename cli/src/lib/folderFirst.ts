import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { answered, isNoAnswer } from '../accounts/answered.js'
import { accountHome } from './accountHome.js'
import { checkFolderAgain, type FolderAnswer } from './folderCheck.js'
import { within } from './pathContainment.js'

/**
 * The first question to a folder a person chose, before any other call on it: whether it is one, or its disk doesn't
 * answer. The account's owner may choose [anywhere], so also a network volume, whose computer may be off. On Windows
 * lib/folderCheck.ts bounds that; on macOS and Linux it is a plain stat, and four silent volumes would hold all of the
 * process's file threads. There a folder outside the home is asked as the accounts ask theirs (accounts/answered.ts):
 * for 2 s, and one thread a volume.
 */
export async function folderFirst(path: string, anywhere: boolean): Promise<FolderAnswer> {
  if (!anywhere || process.platform === 'win32' || within(accountHome(), resolve(path))) return checkFolderAgain(path)
  try {
    return (await answered(path, () => stat(path))).isDirectory() ? 'folder' : 'missing'
  } catch (error) {
    return isNoAnswer(error) ? 'not-answering' : 'missing'
  }
}
