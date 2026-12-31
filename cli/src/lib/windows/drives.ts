import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { systemProgram } from './powershell.js'

/** As long as a folder's names are waited for (../fsBrowse.ts). */
const DRIVES_TIMEOUT_MS = 4_000

type Run = (file: string, args: string[]) => Promise<string>
const runHidden: Run = async (file, args) => (await promisify(execFile)(file, args, { timeout: DRIVES_TIMEOUT_MS, windowsHide: true })).stdout

/** The top of a drive, as `C:\`: above it are the drives. */
export const isDriveRoot = (path: string): boolean => /^[a-z]:\\$/i.test(path)

/** What Windows keeps for itself at the top of a drive, as Explorer does not show it. */
export const isWindowsOwn = (name: string): boolean => name.startsWith('$') || name.toLowerCase() === 'system volume information'

/** The drives Windows lists, each as `C:\`. From its own table: a stat of each letter would wait 43 s for a mapped drive
 *  whose computer is off (../folderCheck.ts). Read once for all who ask meanwhile. */
export function createDrives(run: Run = runHidden): () => Promise<string[]> {
  let pending: Promise<string[]> | undefined
  return () => pending ??= run(systemProgram('fsutil.exe'), ['fsinfo', 'drives']).then((said) => {
    // The word before them is in Windows' language.
    const drives = said.match(/\b[A-Z]:\\/g)
    if (!drives) throw new Error('fsutil listed no drive')
    return drives
  }).finally(() => { pending = undefined })
}

export const windowsDrives = createDrives()
