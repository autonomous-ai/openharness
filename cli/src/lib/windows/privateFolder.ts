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

/** What the three commands may take together, each bounded by what the ones before it left: a handoff request has
 *  5 s in all (HANDOFF_DEADLINE_MS), and the rest of the handoff needs some of it. */
export const PRIVATE_FOLDER_BUDGET_MS = 4_000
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

/** Who [sddl]'s DACL lets in, by every entry but a deny one (a conditional or object entry lets someone in too), and
 *  whether it is protected from inheritance (`D:P…`). Null, so the handoff holds, for anything it cannot read: no DACL,
 *  or an entry that does not close or names no one. An entry's parentheses are its own (a condition's). */
export function sddlAllowed(sddl: string): { protectedDacl: boolean; trustees: string[] } | null {
  const start = sddl.indexOf('D:')
  if (start < 0) return null
  let at = start + 2
  let flags = ''
  while (at < sddl.length && sddl[at] !== '(' && sddl[at] !== ':') flags += sddl[at++]
  const trustees: string[] = []
  while (sddl[at] === '(') {
    let depth = 0, end = at
    for (; end < sddl.length; end += 1) {
      if (sddl[end] === '(') depth += 1
      else if (sddl[end] === ')' && --depth === 0) break
    }
    if (end >= sddl.length) return null
    const fields = sddl.slice(at + 1, end).split(';')
    const trustee = fields[5]
    if (!trustee) return null
    if (!fields[0]!.endsWith('D')) trustees.push(trustee)
    at = end + 1
  }
  // What follows the DACL is the next part (`S:`, a SACL) or nothing.
  const rest = sddl.slice(at)
  if (rest !== '' && !/^[OGS]:/.test(rest)) return null
  return { protectedDacl: flags.includes('P'), trustees }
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
  /** Runs one command within what is left of [until], the call's budget. */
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
   *  folder, removed whatever happens. */
  const readBack = async (path: string, until: number): Promise<{ sddl: string; ms: number }> => {
    const saved = join(tmpdir(), `harness-acl-${randomUUID()}.txt`)
    try {
      const { ms } = await run('ICACLS', 'icacls.exe', [path, '/save', saved], until)
      let sddl = ''
      try { sddl = readFileSync(saved, 'utf16le').split(/\r?\n/)[1] ?? '' } catch { fail('ACL_UNREADABLE') }
      return { sddl, ms }
    } finally {
      // A scanner may hold it a moment: what it says of the folder stands, and the temp folder is the owner's.
      try { rmSync(saved, { force: true }) } catch (error) {
        deps.log(`[handoff] private folder · saved list not removed · ${(error as NodeJS.ErrnoException).code ?? 'ERROR'}`)
      }
    }
  }
  return async (path) => {
    let id = ''
    try { id = `${path}\0${key(path)}` } catch { fail('FOLDER_UNREADABLE') }
    if (made.has(id)) return
    const until = deps.now() + PRIVATE_FOLDER_BUDGET_MS
    let whoamiMs = 0
    if (owner === undefined) {
      const { result, ms } = await run('WHOAMI', 'whoami.exe', WHOAMI_USER_ARGS, until)
      owner = windowsUserSid(result.stdout) ?? fail('WHOAMI_FAILED')
      whoamiMs = ms
    }
    const grants = [owner, SYSTEM[0], ADMINISTRATORS[0]].map((sid) => `*${sid}:(OI)(CI)F`)
    const { ms: icaclsMs } = await run('ICACLS', 'icacls.exe', [path, '/inheritance:r', '/grant:r', ...grants], until)
    // /grant:r replaces only the entries it names: another account's explicit one would stay, so read it back.
    const { sddl, ms: readMs } = await readBack(path, until)
    const acl = sddlAllowed(sddl) ?? fail('ACL_UNREADABLE')
    // SDDL writes the machine's built-in Administrator (RID 500) as LA, not by the SID whoami gave.
    const allowed = new Set<string>([owner, ...SYSTEM, ...ADMINISTRATORS, ...(owner.endsWith('-500') ? ['LA'] : [])])
    if (!acl.protectedDacl || acl.trustees.some((sid) => !allowed.has(sid))) fail('ACL_OPEN')
    deps.log(`[handoff] private folder · whoami ${whoamiMs} ms · icacls ${icaclsMs} ms · read back ${readMs} ms`)
    if (made.size >= PRIVATE_FOLDERS_KEPT) made.delete(made.values().next().value!)
    made.add(id)
  }
}
