import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { config } from 'dotenv'
import { envFilePath } from './envFields.js'
import { assertHarnessSettings, LocalPathRefused } from './localPath.js'
import { harnessPath, legacyHarnessPath, thisComputer } from './harnessHome.js'
import { accountHome, NoAccountProfile } from '../lib/accountHome.js'
import { ts } from '../lib/log.js'
import { endHere } from '../lib/processEnd.js'

// Harness is started from users' projects. Their .env belongs to the project, not to the daemon:
// reading it can move this machine to a different backend, account store or encryption identity.
// Dev and release builds use the same defaults. An isolated backend is always an explicit choice.
// A start that becomes the daemon narrows process.env after this ran, and reads the file again
// (docs/plans/2026-11-17-daemon-minimal-env-design.md).
// On Windows Harness's path settings are checked before the file is read (its own name among them) and again after
// (what it set), so nothing opens a path off this computer first (./localPath.ts).
export function loadEnvFile(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): void {
  assertHarnessSettings(env, platform)
  const path = envFilePath(env, undefined, platform)
  if (!path) return
  const result = config({ path, processEnv: env, quiet: true, override: false })
  if (result.error) throw new Error(`Cannot read Harness environment file: ${path}`, { cause: result.error })
  assertHarnessSettings(env, platform)
}

/** Each engine with accounts: the variable that moves its home, and Harness's folder of the accounts it made. */
export const ACCOUNT_FOLDERS = [
  { engine: 'claude', variable: 'CLAUDE_CONFIG_DIR', profiles: 'claude-profiles' },
  { engine: 'codex', variable: 'CODEX_HOME', profiles: 'codex-profiles' },
] as const

export type AccountProfiles = (typeof ACCOUNT_FOLDERS)[number]['profiles']

/** Where [path] really is, null for one that is not there. */
const realOf = (path: string): string | null => { try { return realpathSync.native(path) } catch { return null } }

/** Whether [path] is in [folder], by where both really are; by their text for one that is not there. */
function isIn(folder: string, path: string): boolean {
  const at = realOf(path), under = realOf(folder)
  const rest = at !== null && under !== null ? relative(under, at) : relative(resolve(folder), at ?? resolve(path))
  return rest !== '' && rest.split(sep)[0] !== '..' && !isAbsolute(rest)
}

/** Where Harness keeps the accounts' folders of [profiles]: Linux's from before its move too, as a pane from then still
 *  names it, and each where it really is, as a Codex pane names it behind a link. */
export function accountFoldersOf(profiles: AccountProfiles, home: string = accountHome(), env: NodeJS.ProcessEnv = process.env): string[] {
  const folders = [harnessPath(profiles, home, process.platform, thisComputer(env)), legacyHarnessPath(profiles, home)]
  return [...new Set(folders.flatMap((folder) => [folder, realOf(folder) ?? folder]))]
}

/**
 * Takes out of [env] each variable that names one of Harness's own account folders, and says of which engines. An agent
 * on an added account has that folder in its pane, so a start from the pane, or an update of a daemon started so, gave it
 * to the daemon, which took it for System default: the account left the list and no switch to it worked (#6416). A folder
 * the person moved an engine to is theirs, and stays.
 */
export function leaveOutAccountFolders(env: NodeJS.ProcessEnv, home: string = accountHome()): string[] {
  return ACCOUNT_FOLDERS.filter(({ variable, profiles }) => {
    const path = env[variable]
    // A pane's is whole. One that is not is the person's, and has no place without a folder to start from, which may be gone.
    if (!path || !isAbsolute(path) || !accountFoldersOf(profiles, home, env).some((folder) => isIn(folder, path))) return false
    delete env[variable]
    return true
  }).map(({ engine }) => engine)
}

/** Whether the process of [argv] is the daemon's: a hook or a command in an agent's pane keeps its account's folder. */
export function startsDaemon([, script = '', command = '', ...flags]: readonly string[]): boolean {
  // `start` becomes the daemon itself in the foreground, and from the sources (cli.ts `launch`).
  return ['__harnessd', '__run', '__service'].includes(command)
    || command === 'start' && (script.endsWith('.ts') || flags.includes('-f') || flags.includes('--foreground'))
}

/** A daemon process leaves them out as it starts, before config/env.ts reads any, and returns the log's line for it. Said
 *  here, as the master runs again on its lean bundle with neither; on Windows by the master once its log is open
 *  (masterProcess.ts). A service leaves it to them. */
export function leaveOutAtStart(argv: readonly string[] = process.argv, env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform): string | null {
  const engines = startsDaemon(argv) ? leaveOutAccountFolders(env) : []
  if (!engines.length) return null
  // The env file's own value, which the folder stood in front of (`override: false`), counts again.
  loadEnvFile(env, platform)
  leaveOutAccountFolders(env)
  const line = `[env] ${engines.join(', ')} · an added account's folder is not System default's · left out`
  if (platform !== 'win32' && argv[2] !== '__service') console.log(`${ts()} ${line}`)
  return line
}

/** [loadEnvFile] as every start runs it, and the account's home asked once ([home]) before anything reads it: a
 *  refused setting, or no profile on Windows, is one line and exit code 1, not a crash. The daemon's line goes to its log. */
export function loadEnvAtStart(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform,
  write: (line: string) => unknown = process.stderr.write.bind(process.stderr), end: (error: Error) => unknown = () => endHere(1),
  home: () => string = () => accountHome(platform)): void {
  try {
    home()
    loadEnvFile(env, platform)
  } catch (error) {
    if (!(error instanceof LocalPathRefused || error instanceof NoAccountProfile)) throw error
    write(`harness: ${error.message}\n`)
    end(error)
  }
}

loadEnvAtStart()

/** The log's line for what this daemon process left out, null for nothing. */
export const accountFoldersLine = leaveOutAtStart()
