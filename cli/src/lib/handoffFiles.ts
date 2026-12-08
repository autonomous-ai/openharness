/** Finite descriptor reads and retained routes for the handoff transaction. No daemon state. */
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { NativeFiles } from '../engines/kit/nativeFiles.js'
import { NativeEvidenceBudget } from '../engines/kit/nativeEvidence.js'
import { nativeFileKey, verifyNativePathFacts } from '../engines/kit/nativePaths.js'
import { hostPlatform } from '../engines/kit/windowsFiles.js'
import { HandoffError, nativeContentVersion, type NativeHandoffRead } from './handoffAuthority.js'
import { requireWindowsStateFile } from './secureState.js'

/** Last native-content fence, after header, catalog and ancestor verification. No body is read here. */
export function verifyHandoffVersion(read: NativeHandoffRead, version: string): void {
  const fd = openSync(read.readPath, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    verifyNativePathFacts(read.route)
    const info = fstatSync(fd, { bigint: true })
    if (!info.isFile() || info.nlink < 1n || nativeFileKey(info) !== read.fileKey
      || nativeContentVersion(info) !== version) throw new HandoffError('IDENTITY_UNAVAILABLE')
  } finally { closeSync(fd) }
}

/**
 * Whose file a handoff reads: `state`, Harness's own (a receipt); `private`, one Harness wrote into the project;
 * `project`, the project's own (git's `.git` pointer, `commondir`, `info/exclude`). On POSIX each is owned by this
 * account, a project's own writable by no one else, the other two private to it. Windows gives Node no owner or mode
 * bits (#4919): Harness's state is trusted there by where it is, as all of it is; a project's files by their type and a
 * route with no link or junction, which `locate` refuses, as a repository may be anywhere (`D:\src\repo`).
 */
export type HandoffFileKind = 'state' | 'private' | 'project'

export function readHandoffFile(path: string, limit: number, kind: HandoffFileKind = 'project',
  platform: NodeJS.Platform = hostPlatform()) {
  const files = new NativeFiles(), location = files.locate(path, true)
  if (!location) return { path, text: null, key: null, version: null, route: files.paths.snapshot() }
  let fd: number | undefined
  const hold = (): never => { throw new HandoffError('HANDOFF_UNAVAILABLE') }
  const windows = platform === 'win32'
  try {
    if (location.path !== path) return hold()
    // Before the open, so the key test below ties the file opened to the one checked.
    if (windows && kind === 'state') {
      try { requireWindowsStateFile(path) } catch { return hold() }
    }
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    const before = fstatSync(fd, { bigint: true })
    if (!before.isFile() || nativeFileKey(before) !== nativeFileKey(location.info)
      || before.size > BigInt(limit) || before.nlink < 1n
      || !windows && (typeof process.getuid === 'function' && before.uid !== BigInt(process.getuid())
        || (before.mode & (kind === 'project' ? 0o022n : 0o077n)) !== 0n)) return hold()
    const bytes = Buffer.alloc(Number(before.size)), budget = new NativeEvidenceBudget()
    for (let at = 0, calls = 0; at < bytes.length; calls++) {
      budget.step()
      if (calls >= 128) return hold()
      const count = readSync(fd, bytes, at, Math.min(256 * 1024, bytes.length - at), at)
      if (!count) return hold()
      at += count
    }
    if (nativeContentVersion(fstatSync(fd, { bigint: true })) !== nativeContentVersion(before)) return hold()
    files.verify()
    return { path, text: bytes.toString('utf8'), key: nativeFileKey(before), version: nativeContentVersion(before), route: files.paths.snapshot() }
  } finally { if (fd !== undefined) closeSync(fd) }
}
