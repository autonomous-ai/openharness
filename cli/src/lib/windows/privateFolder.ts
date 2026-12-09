/**
 * Windows: a folder only its owner, SYSTEM and Administrators can open, for a handoff's files in a project
 * (`<repo>\.harness\handoff`). Node ignores a POSIX mode there, so a folder inherits its repository's access, which on a
 * second drive (`D:\src`) lets every account on the machine read a conversation's transcript (#4946). As the elevated
 * runner makes its staging folder private (./elevated.ts): inheritance from above removed, every principal by SID. Windows
 * carries a folder's new inheritable entries to the files already in it, so a folder an earlier release wrote is fixed
 * by its next handoff. Then the folder's access list is read back by SID: any other account, an explicit entry icacls
 * left in place included, holds the handoff. The core runs it on Windows only, once a process for a folder: icacls
 * walks every file in it, and a handoff's stages stay.
 */
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeFileKey } from '../../engines/kit/nativePaths.js'
import type { GuestRunner, GuestRunResult } from '../guestRunner.js'
import { HandoffError } from '../handoffAuthority.js'
import { systemProgram } from './powershell.js'
import { WHOAMI_USER_ARGS, windowsUserSid } from './whoami.js'

/** Each command's bound: a handoff request has 5 s in all (HANDOFF_DEADLINE_MS). */
export const PRIVATE_FOLDER_TIMEOUT_MS = 2_000
/** The folders a process remembers it made private: one a project, so a few in practice. */
export const PRIVATE_FOLDERS_KEPT = 64
/** SYSTEM and Administrators by SID, whose names change with the language of Windows, and as SDDL writes them. */
const SYSTEM = ['S-1-5-18', 'SY'] as const, ADMINISTRATORS = ['S-1-5-32-544', 'BA'] as const

export interface PrivateFolderDeps {
  runner: GuestRunner
  /** One line a call, with no path: a repository's path names a person's work. */
  log(line: string): void
  now(): number
  /** The folder's identity: one removed and made again is another, and inherits its parent's access again. */
  key?(path: string): string
}

type Code = 'WHOAMI_FAILED' | 'WHOAMI_TIMEOUT' | 'ICACLS_FAILED' | 'ICACLS_TIMEOUT' | 'FOLDER_UNREADABLE' | 'ACL_UNREADABLE' | 'ACL_OPEN'

/** Who [sddl]'s allowed entries let in, and whether its DACL is protected from inheritance (`D:P…`); null with no DACL. */
export function sddlAllowed(sddl: string): { protectedDacl: boolean; trustees: string[] } | null {
  const dacl = /D:([A-Z]*)((?:\([^)]*\))*)/.exec(sddl)
  if (!dacl) return null
  const trustees = [...dacl[2]!.matchAll(/\(([^)]*)\)/g)].flatMap(([, ace]) => {
    const fields = ace!.split(';')
    return fields[0] === 'A' || fields[0] === 'OA' ? [fields.at(-1)!] : []
  })
  return { protectedDacl: dacl[1]!.includes('P'), trustees }
}

/** Makes a folder private; throws HANDOFF_UNAVAILABLE, so nothing is written in it, when it cannot. The owner's SID is
 *  read once a process, and a folder made private is not made so again while it is the same folder; a failure keeps
 *  neither, so the next handoff tries again. */
export function privateFolders(deps: PrivateFolderDeps): (path: string) => Promise<void> {
  const key = deps.key ?? ((path: string) => nativeFileKey(lstatSync(path, { bigint: true })))
  const made = new Set<string>()
  let owner: string | undefined
  const fail = (code: Code): never => {
    deps.log(`[handoff] private folder · ${code}`)
    throw new HandoffError('HANDOFF_UNAVAILABLE')
  }
  const run = async (step: 'WHOAMI' | 'ICACLS', program: string, args: readonly string[]): Promise<{ result: GuestRunResult; ms: number }> => {
    const started = deps.now()
    // A runner that throws (a spawn refused at once) is a failure like a non-zero exit.
    const result = await deps.runner(systemProgram(program), args, { timeoutMs: PRIVATE_FOLDER_TIMEOUT_MS })
      .catch((error: unknown): GuestRunResult => ({ code: null, stdout: '', stderr: String(error) }))
    const ms = Math.round(deps.now() - started)
    // No exit code: killed at its bound, whatever it printed first, or it could not start.
    if (result.code === null) fail(`${step}_${ms >= PRIVATE_FOLDER_TIMEOUT_MS ? 'TIMEOUT' : 'FAILED'}`)
    if (result.code !== 0) fail(`${step}_FAILED`)
    return { result, ms }
  }
  /** The folder's DACL as icacls saves it (UTF-16: the folder's name, then its SDDL), in a file of its own in the temp
   *  folder, removed whatever happens. */
  const readBack = async (path: string): Promise<{ sddl: string; ms: number }> => {
    const saved = join(tmpdir(), `harness-acl-${randomUUID()}.txt`)
    try {
      const { ms } = await run('ICACLS', 'icacls.exe', [path, '/save', saved])
      let sddl = ''
      try { sddl = readFileSync(saved, 'utf16le').split(/\r?\n/)[1] ?? '' } catch { fail('ACL_UNREADABLE') }
      return { sddl, ms }
    } finally {
      rmSync(saved, { force: true })
    }
  }
  return async (path) => {
    let id = ''
    try { id = `${path}\0${key(path)}` } catch { fail('FOLDER_UNREADABLE') }
    if (made.has(id)) return
    let whoamiMs = 0
    if (owner === undefined) {
      const { result, ms } = await run('WHOAMI', 'whoami.exe', WHOAMI_USER_ARGS)
      owner = windowsUserSid(result.stdout) ?? fail('WHOAMI_FAILED')
      whoamiMs = ms
    }
    const grants = [owner, SYSTEM[0], ADMINISTRATORS[0]].map((sid) => `*${sid}:(OI)(CI)F`)
    const { ms: icaclsMs } = await run('ICACLS', 'icacls.exe', [path, '/inheritance:r', '/grant:r', ...grants])
    // /grant:r replaces only the entries it names: another account's explicit one would stay, so read it back.
    const { sddl, ms: readMs } = await readBack(path)
    const acl = sddlAllowed(sddl) ?? fail('ACL_UNREADABLE')
    const allowed = new Set<string>([owner, ...SYSTEM, ...ADMINISTRATORS])
    if (!acl.protectedDacl || acl.trustees.some((sid) => !allowed.has(sid))) fail('ACL_OPEN')
    deps.log(`[handoff] private folder · whoami ${whoamiMs} ms · icacls ${icaclsMs} ms · read back ${readMs} ms`)
    if (made.size >= PRIVATE_FOLDERS_KEPT) made.delete(made.values().next().value!)
    made.add(id)
  }
}
