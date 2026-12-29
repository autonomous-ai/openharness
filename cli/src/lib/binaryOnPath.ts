/**
 * Is `command` runnable — an executable at that path, or a name resolvable on PATH?
 *
 * Resolved by reading PATH rather than by spawning: callers use it on the startup path and in error
 * reporting, where launching a process to ask would be both slower and noisier.
 */
import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { pathEntries } from '../config/localPath.js'

export function binaryOnPath(command: string, env: NodeJS.ProcessEnv = process.env, accept: (path: string) => boolean = () => true): boolean {
  return resolveBinaryOnPath(command, env, accept) !== null
}

/** The same lookup, answering WHERE — the first executable PATH entry that has it, or null. [accept] passes over a
 *  file that is executable but not the program wanted (an engine's probe: a Windows Store app's alias). */
export function resolveBinaryOnPath(command: string, env: NodeJS.ProcessEnv = process.env,
  accept: (path: string) => boolean = () => true): string | null {
  if (!command) return null
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  const candidates = command.includes('/') || command.includes('\\')
    ? [command]
    : pathEntries(env.PATH).map((dir) => join(dir, command))
  for (const candidate of candidates) {
    for (const extension of extensions) {
      try {
        accessSync(candidate + extension, constants.X_OK)
        if (accept(candidate + extension)) return candidate + extension
      } catch { /* next */ }
    }
  }
  return null
}

/** A program Harness runs itself, with no shell: its full path by Harness's own lookup (pathEntries), never the working
 *  folder or a share as a spawn of a bare name searches them on Windows; there its `.exe`, as CreateProcess runs. Null
 *  when there is none, and the caller goes on without it. */
export function programPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  return resolveBinaryOnPath(name, env, (path) => platform !== 'win32' || /\.exe$/i.test(path))
}

const WINDOWS_PROGRAM = /\.(?:exe|cmd|bat|com)$/i
const WINDOWS_LAUNCH_EXTENSIONS = ['.exe', '.cmd', '.bat', '.com']

/** The shared Windows extension/PATH order, without filesystem work. */
export function windowsLaunchCandidates(command: string, environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'win32' || !command || WINDOWS_PROGRAM.test(command)) return []
  const stem = command.replace(/\.ps1$/i, '')
  const candidates = stem.includes('/') || stem.includes('\\')
    ? [stem]
    : pathEntries(environment.PATH ?? environment.Path, 'win32').map((dir) => join(dir, stem))
  return candidates.flatMap(candidate => WINDOWS_LAUNCH_EXTENSIONS.map(extension => candidate + extension))
}

/**
 * The program a Windows launch names for [command]: its `.exe`, or else its `.cmd`/`.bat` shim, never its `.ps1`.
 * npm installs a global CLI as three shims (`codex`, a sh script; `codex.cmd`; `codex.ps1`), and PowerShell picks the
 * `.ps1`, which Windows 11's default execution policy (Restricted) refuses to load: `codex` typed in a PowerShell pane
 * fails with "running scripts is disabled on this system" (measured 2026-10-15). CreateProcess runs neither the
 * `.ps1` nor the sh script, and appends only `.exe` to a bare name. So a bare name is looked up on PATH, a path keeps
 * its folder, and a `.ps1` is swapped for its sibling program. Off Windows, for a name that already names a program,
 * and when there is none, [command] is returned as it is: the launch then fails as it did.
 */
export function windowsLaunchCommand(command: string, environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  for (const candidate of windowsLaunchCandidates(command, environment, platform)) {
    try { accessSync(candidate, constants.F_OK); return candidate } catch { /* next */ }
  }
  return command
}
