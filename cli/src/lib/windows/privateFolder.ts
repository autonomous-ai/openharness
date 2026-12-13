/**
 * Windows: a folder only its owner, SYSTEM and Administrators can open, for a handoff's files in a project
 * (`<repo>\.harness\handoff`). Node ignores a POSIX mode there, so a folder inherits its repository's access, which on a
 * second drive (`D:\src`) lets every account on the machine read a conversation's transcript (#4946). As the elevated
 * runner makes its staging folder private (./elevated.ts): inheritance from above removed, every principal by SID. Windows
 * carries a folder's new inheritable entries to the files already in it, so a folder an earlier release wrote is fixed
 * by its next handoff. Then the folder's access list is read back and must be exactly what was set: anything else, an
 * entry icacls left in place included, holds the handoff. The core runs it on Windows only, once a process for a
 * folder: icacls walks every file in it, two a handoff, as each removes its stages once published (#4959).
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

/** The folders a process remembers it made private: one a project, so a few in practice. */
export const PRIVATE_FOLDERS_KEPT = 64
const SYSTEM_SID = 'S-1-5-18', ADMINISTRATORS_SID = 'S-1-5-32-544'

export interface PrivateFolderDeps {
  runner: GuestRunner
  /** One line a call, with no path: a repository's path names a person's work. */
  log(line: string): void
  now(): number
  /** The folder's identity: one removed and made again is another, and inherits its parent's access again. */
  key?(path: string): string
}

type Code = 'WHOAMI_FAILED' | 'WHOAMI_TIMEOUT' | 'ICACLS_FAILED' | 'ICACLS_TIMEOUT' | 'FOLDER_UNREADABLE' | 'ACL_UNREADABLE' | 'ACL_OPEN'
/** Why a folder is not private: logged after anything else the call logged, so the last line names the cause. */
class NotPrivate extends Error { constructor(readonly code: Code) { super(code) } }
const fail = (code: Code): never => { throw new NotPrivate(code) }

/** Whether [sddl], as `icacls /save` writes a folder's DACL, is exactly what was set: protected (`P` or `PAI`) and the
 *  three entries, in any order, the owner by its SID or, for the machine's built-in Administrator (RID 500), by `LA`.
 *  Nothing else is read: another entry, a condition, a quote, a NULL DACL or a SACL is refused, not parsed. */
export function exactlyPrivate(sddl: string, owner: string): boolean {
  const dacl = /^D:(?:P|PAI)((?:\([^()"]*\)){3})$/.exec(sddl)
  if (!dacl) return false
  const entries = JSON.stringify(dacl[1]!.slice(1, -1).split(')(').sort())
  const set = (who: string) => JSON.stringify([who, 'SY', 'BA'].map((sid) => `A;OICI;FA;;;${sid}`).sort())
  return entries === set(owner) || (owner.endsWith('-500') && entries === set('LA'))
}

/** Makes a folder private before [until] (the request's own end, by [now]); throws HANDOFF_UNAVAILABLE, so nothing is
 *  written in it, when it cannot. The owner's SID is read once a process, and a folder made private is not made so
 *  again while it is the same folder; a failure keeps neither, so the next handoff tries again. */
export function privateFolders(deps: PrivateFolderDeps): (path: string, until: number) => Promise<void> {
  const key = deps.key ?? ((path: string) => nativeFileKey(lstatSync(path, { bigint: true })))
  const made = new Set<string>()
  let owner: string | undefined
  /** Runs one command within what is left until [until]: one with no time left does not run. */
  const run = async (step: 'WHOAMI' | 'ICACLS', program: string, args: readonly string[], until: number)
    : Promise<{ result: GuestRunResult; ms: number }> => {
    const started = deps.now(), timeoutMs = Math.floor(until - started)
    if (timeoutMs <= 0) fail(`${step}_TIMEOUT`)
    // A runner that throws (a spawn refused at once) is a failure like a non-zero exit.
    const result = await deps.runner(systemProgram(program), args, { timeoutMs })
      .catch((error: unknown): GuestRunResult => ({ code: null, stdout: '', stderr: String(error) }))
    const ms = Math.round(deps.now() - started)
    // No exit code: killed at its bound, whatever it printed first, or it could not start.
    if (result.code === null) fail(`${step}_${ms >= timeoutMs ? 'TIMEOUT' : 'FAILED'}`)
    if (result.code !== 0) fail(`${step}_FAILED`)
    return { result, ms }
  }
  /** The folder's DACL as icacls saves it (UTF-16: the folder's name, then its SDDL), in a file of its own in the temp
   *  folder, removed after. */
  const readBack = async (path: string, until: number): Promise<{ sddl: string; ms: number }> => {
    const saved = join(tmpdir(), `harness-acl-${randomUUID()}.txt`)
    try {
      const { ms } = await run('ICACLS', 'icacls.exe', [path, '/save', saved], until)
      let sddl = ''
      try { sddl = readFileSync(saved, 'utf16le').split(/\r?\n/)[1] ?? '' } catch { fail('ACL_UNREADABLE') }
      return { sddl, ms }
    } finally {
      // A scanner may hold it a moment: what it said of the folder stands, and the temp folder is the owner's.
      try { rmSync(saved, { force: true }) } catch (error) {
        deps.log(`[handoff] private folder · saved list not removed · ${(error as NodeJS.ErrnoException).code ?? 'ERROR'}`)
      }
    }
  }
  const makePrivate = async (path: string, until: number, id: string): Promise<void> => {
    let whoamiMs = 0
    if (owner === undefined) {
      const { result, ms } = await run('WHOAMI', 'whoami.exe', WHOAMI_USER_ARGS, until)
      owner = windowsUserSid(result.stdout) ?? fail('WHOAMI_FAILED')
      whoamiMs = ms
    }
    const grants = [owner, SYSTEM_SID, ADMINISTRATORS_SID].map((sid) => `*${sid}:(OI)(CI)F`)
    const { ms: icaclsMs } = await run('ICACLS', 'icacls.exe', [path, '/inheritance:r', '/grant:r', ...grants], until)
    // /grant:r replaces only the entries it names: another account's explicit one would stay, so read it back.
    const { sddl, ms: readMs } = await readBack(path, until)
    if (!exactlyPrivate(sddl, owner)) fail('ACL_OPEN')
    deps.log(`[handoff] private folder · whoami ${whoamiMs} ms · icacls ${icaclsMs} ms · read back ${readMs} ms`)
    if (made.size >= PRIVATE_FOLDERS_KEPT) made.delete(made.values().next().value!)
    made.add(id)
  }
  return async (path, until) => {
    try {
      let id = ''
      try { id = `${path}\0${key(path)}` } catch { fail('FOLDER_UNREADABLE') }
      if (!made.has(id)) await makePrivate(path, until, id)
    } catch (error) {
      if (!(error instanceof NotPrivate)) throw error
      deps.log(`[handoff] private folder · ${error.code}`)
      throw new HandoffError('HANDOFF_UNAVAILABLE')
    }
  }
}
