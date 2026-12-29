import { execFileSync } from 'node:child_process'
import { chmodSync, renameSync } from 'node:fs'
import { basename, dirname } from 'node:path'

/** POSIX: [path] becomes something that is not a regular file, made beside it and renamed to it. An `other` opens,
 *  nobody may open a `closed` one, and open() itself rejects a `rejected` one. */
export function notAFile(path: string, kind: 'other' | 'closed' | 'rejected' = 'other'): void {
  const made = `${path}.made`
  if (kind === 'rejected') {
    // Named from its folder, as the whole path may be too long for one, and renamed before the process that made it ends.
    const make = "const [made, path] = process.argv.slice(1); require('node:net').createServer()"
      + ".listen(made, () => { require('node:fs').renameSync(made, path); process.exit(0) })"
    execFileSync(process.execPath, ['-e', make, basename(made), basename(path)],
      { cwd: dirname(path), timeout: 10_000, killSignal: 'SIGKILL' })
    return
  }
  execFileSync('mkfifo', [made])
  if (kind === 'closed') chmodSync(made, 0)
  renameSync(made, path)
}
