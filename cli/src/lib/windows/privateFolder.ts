/**
 * Windows: a folder only its owner, SYSTEM and Administrators can open, for a handoff's files in a project
 * (`<repo>\.harness\handoff`). Node ignores a POSIX mode there, so a folder inherits its repository's access, which on a
 * second drive (`D:\src`) lets every account on the machine read a conversation's transcript (#4946). As the elevated
 * runner makes its staging folder private (./elevated.ts): inheritance from above removed, every principal by SID. Windows
 * carries a folder's new inheritable entries to the files already in it, so a folder an earlier release wrote is fixed
 * by its next handoff. The core runs it on every publication, on Windows only.
 */
import type { GuestRunner, GuestRunResult } from '../guestRunner.js'
import { HandoffError } from '../handoffAuthority.js'
import { systemProgram } from './powershell.js'
import { WHOAMI_USER_ARGS, windowsUserSid } from './whoami.js'

/** Each command's bound: a handoff request has 5 s in all (HANDOFF_DEADLINE_MS). */
export const PRIVATE_FOLDER_TIMEOUT_MS = 2_000
/** SYSTEM and Administrators, whose names change with the language of Windows. */
const SYSTEM_SID = 'S-1-5-18'
const ADMINISTRATORS_SID = 'S-1-5-32-544'

export interface PrivateFolderDeps {
  runner: GuestRunner
  /** One line a call, with no path: a repository's path names a person's work. */
  log(line: string): void
  now(): number
}

type Step = 'WHOAMI' | 'ICACLS'

/** Makes a folder private; throws HANDOFF_UNAVAILABLE, so nothing is written in it, when it cannot. The owner's SID is
 *  read once a process: a failed read is not kept, so the next handoff tries again. */
export function privateFolders(deps: PrivateFolderDeps): (path: string) => Promise<void> {
  let owner: string | undefined
  const run = async (step: Step, program: string, args: readonly string[]): Promise<{ result: GuestRunResult; ms: number }> => {
    const started = deps.now()
    // A runner that throws (a spawn refused at once) is a failure like a non-zero exit.
    const result = await deps.runner(systemProgram(program), args, { timeoutMs: PRIVATE_FOLDER_TIMEOUT_MS })
      .catch((error: unknown): GuestRunResult => ({ code: null, stdout: '', stderr: String(error) }))
    const ms = Math.round(deps.now() - started)
    // No exit code: killed at its bound, or it could not start (a spawn error says why in stderr).
    if (result.code === null) fail(step, ms >= PRIVATE_FOLDER_TIMEOUT_MS && !result.stderr ? 'TIMEOUT' : 'FAILED')
    if (result.code !== 0) fail(step, 'FAILED')
    return { result, ms }
  }
  const fail = (step: Step, how: 'FAILED' | 'TIMEOUT'): never => {
    deps.log(`[handoff] private folder · ${step}_${how}`)
    throw new HandoffError('HANDOFF_UNAVAILABLE')
  }
  return async (path) => {
    let whoamiMs = 0
    if (owner === undefined) {
      const { result, ms } = await run('WHOAMI', 'whoami.exe', WHOAMI_USER_ARGS)
      owner = windowsUserSid(result.stdout) ?? fail('WHOAMI', 'FAILED')
      whoamiMs = ms
    }
    const grants = [owner, SYSTEM_SID, ADMINISTRATORS_SID].map((sid) => `*${sid}:(OI)(CI)F`)
    const { ms } = await run('ICACLS', 'icacls.exe', [path, '/inheritance:r', '/grant:r', ...grants])
    deps.log(`[handoff] private folder · whoami ${whoamiMs} ms · icacls ${ms} ms`)
  }
}
