/**
 * Harness's own path settings and flags take a full path on this computer, on Windows. A path that starts with two
 * separators names another computer or a device (`\\host\share`, `\\?\UNC\…`, `\\?\…`, `\\.\…`), and one that starts
 * `\??\` the object manager's own namespace; a drive with no separator after it (`C:data`, and `1:data`: Windows takes
 * any one character before the colon as a drive) resolves against a current folder per drive, which the process does
 * not choose. Leading white space is passed over as any reader may trim it, JavaScript's or Rust's. So each is refused, by name, before anything opens it. What the
 * OS owns (the profile, AppData, the temporary folder, PATH) is not a Harness setting: never refused here (#5070).
 *
 * The same rule is in cli/hook/notify.mjs, cli/hook/statusline.mjs and pty/src/local_path.rs; all read
 * __fixtures__/local-path-vectors.json in their tests.
 */
import { delimiter, posix } from 'node:path'

/** Whether Windows would take [value] off this computer, or from a folder the process did not choose. */
export function refusedPath(value: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return false
  const path = value.replace(/^[\s\u0085]+/, '')
  return /^[\\/][\\/]/.test(path) || /^[\\/]\?\?[\\/]/.test(path) || /^[^\\/]:(?![\\/])/.test(path)
}

/** A setting or flag Harness does not take: the message names it, never its value, which may name a host or a person. */
export class LocalPathRefused extends Error {
  constructor(readonly setting: string) {
    super(`${setting} must be a full path on this computer.`)
    this.name = 'LocalPathRefused'
  }
}

/**
 * Every Harness setting read as a path (`path`) or as a program (`program`: a bare name is looked up on PATH, so only
 * a value with a separator is a path). src/config/localPath.guard.spec.ts holds every variable the CLI, the daemon and
 * the hooks read to this list, OS_OWNED or NOT_PATH.
 */
export const HARNESS_PATH_SETTINGS: Readonly<Record<string, 'path' | 'program'>> = {
  // The env file, read at every start (config/loadEnv.ts).
  HARNESS_ENV_FILE: 'path', DOTENV_CONFIG_PATH: 'path',
  // Harness's folders and files (config/env.ts, lib/authSession.ts, lib/flasherDir.ts, lib/connectors/store.ts).
  ADAPTER_DATA_DIR: 'path', ADAPTER_CLI_DIR: 'path', ADAPTER_RUNTIME_DIR: 'path', ADAPTER_COMPUTER_ID_FILE: 'path',
  HARNESS_LOGS_DIR: 'path', HARNESS_PTY_DIR: 'path', HARNESS_DEVICES_DIR: 'path', HARNESS_HOOK_ROUTES_DIR: 'path',
  HARNESS_AGENT_MESSAGES_DIR: 'path', HARNESS_BIN_DIR: 'path', HARNESS_AUTH_DIR: 'path', HARNESS_FLASHER_CACHE: 'path',
  HARNESS_CONNECTIONS_DIR: 'path', HARNESS_APPLICATIONS_DIR: 'path', HARNESS_DEVICE_DUMP: 'path', DSH_DIR: 'path',
  // The engines' folders and files, as Harness reads them (config/env.ts).
  CLAUDE_PROJECTS_DIR: 'path', CODEX_HOME: 'path', GROK_HOME: 'path', AGY_HOME: 'path', AGY_CONFIG_DIR: 'path',
  COPILOT_HOME: 'path', OPENCLAW_STATE_DIR: 'path', OPENCLAW_HOME: 'path', CURSOR_HOME: 'path', CURSOR_DATA_DIR: 'path', OPENCODE_DATA_DIR: 'path',
  OPENCODE_PLUGIN_DIR: 'path', KILO_DATA_DIR: 'path', KILO_PLUGIN_DIR: 'path', PI_HOME: 'path', HERMES_HOME: 'path',
  COMMANDCODE_HOME: 'path', DEVIN_HOME: 'path', MUSE_HOME: 'path', MUSE_CONFIG_DIR: 'path', AMP_PLUGIN_DIR: 'path',
  AMP_SESSIONS_DIR: 'path', AMP_STATE_DIR: 'path', DEVIN_CONFIG_PATH: 'path', ORI_CREDENTIALS_PATH: 'path',
  CLAUDE_CONFIG_DIR: 'path', PI_CODING_AGENT_DIR: 'path', PI_CODING_AGENT_SESSION_DIR: 'path', CURSOR_CONFIG_DIR: 'path',
  OPENCODE_CONFIG_DIR: 'path', OPENCODE_CONFIG: 'path', OPENCODE_DB: 'path', KILO_DB: 'path', HC_SOCKET: 'path',
  // The XDG folders: on Windows no OS's, but OpenCode, Kilo and the rest read them there too (config/env.ts).
  XDG_CONFIG_HOME: 'path', XDG_DATA_HOME: 'path', XDG_STATE_HOME: 'path', XDG_RUNTIME_DIR: 'path',
  // The daemon's own hand-offs and test files (leanEntry.ts, leanCoreEntry.ts, lib/machineNames.ts).
  HARNESSD_BUNDLE: 'path', HARNESSD_CORE_SCRIPT: 'path', HARNESSD_TEST_HOSTNAME_FILE: 'path',
  // The Desktop launcher's test folders (pty/src/desktop/mod.rs, refused there too).
  HARNESS_DESKTOP_INSTALL_ROOT: 'path', HARNESS_DESKTOP_PROGRAMS_DIR: 'path',
  // The programs Harness runs as given (config/env.ts, lib/engineBin.ts, and the HARNESS_*_BIN overrides).
  CLAUDE_PATH: 'program', CODEX_PATH: 'program', CURSOR_PATH: 'program', OPENCODE_PATH: 'program', PI_PATH: 'program',
  OMP_PATH: 'program', HERMES_PATH: 'program', COMMANDCODE_PATH: 'program', DEVIN_PATH: 'program', MUSE_PATH: 'program',
  AMP_PATH: 'program', KILO_PATH: 'program', GROK_PATH: 'program', COPILOT_PATH: 'program', OPENCLAW_PATH: 'program',
  AGY_PATH: 'program', HARNESS_TUI_BIN: 'program', HARNESS_GRID_BIN: 'program', HARNESS_PTY_BIN: 'program',
  HARNESS_OPEN_BIN: 'program', HARNESS_CURSOR_BIN: 'program', HARNESS_VSCODE_BIN: 'program',
  HARNESS_ORCA_APP_BIN: 'program', HARNESS_CODEX_APP_BIN: 'program', HARNESS_VIEWER_BROWSER: 'program',
  CLAUDE_CODE_GIT_BASH_PATH: 'program', HARNESS_SERIAL_BIN: 'program',
}

const isPathValue = (kind: 'path' | 'program', value: string) => kind === 'path' || /[\\/]/.test(value) || /^[^\\/]:/.test(value)

/**
 * Throws [LocalPathRefused] for the first Harness setting in [env] Windows would take off this computer. Run at every
 * start, before the env file is read and again after (config/loadEnv.ts), so nothing opens one first.
 */
export function assertHarnessSettings(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'win32') return
  for (const [name, kind] of Object.entries(HARNESS_PATH_SETTINGS)) {
    const value = env[name]?.trim()
    if (value && isPathValue(kind, value) && refusedPath(value, platform)) throw new LocalPathRefused(name)
  }
}

/** A path flag's value, as given, or [LocalPathRefused] naming the flag. */
export function pathFlag(flag: string, value: string, platform: NodeJS.Platform = process.platform): string {
  if (refusedPath(value, platform)) throw new LocalPathRefused(flag)
  return value
}

/** Why a path flag is refused, for a command that says so in its own usage error; null when it is taken. */
export function refusedFlag(flag: string, value: string | null | undefined, platform: NodeJS.Platform = process.platform): string | null {
  return value != null && refusedPath(value, platform) ? new LocalPathRefused(flag).message : null
}

/** Why an agent's folder is refused: one on another computer is taken from a drive letter it is mapped to, as the
 *  Desktop's folder picker, where a person chooses it, takes a share (#5070). Null when it is taken. */
export function refusedFolder(folder: string | null | undefined, platform: NodeJS.Platform = process.platform): string | null {
  return folder != null && refusedPath(folder, platform) ? 'The folder must be on this computer: map a network folder to a drive letter.' : null
}

/** PATH's entries, in order, as Harness's own lookups search them. A Windows PATH is read as Node's spawn reads it
 *  (libuv's search_path): an entry in quotes, " or ', may hold a `;`, and the quotes are no part of it. Of it, only a
 *  full path on this computer is kept: a share or device is off it, and any other (`tools`, `\tools`, `C:tools`) is
 *  found from the folder the lookup runs in. On Windows that is a drive's (`C:\…`); off it, where only a test reads a
 *  Windows PATH, this host's own full paths too. Read as [platform]'s when given, else as this host's, whose separator
 *  is [hostDelimiter] (a test stubs process.platform, never the path module). */
export function pathEntries(value: string | undefined, platform?: NodeJS.Platform, hostDelimiter: string = delimiter): string[] {
  const windows = platform === undefined ? hostDelimiter === ';' : platform === 'win32'
  if (!windows) return (value ?? '').split(':').filter(Boolean)
  const hostFull = (entry: string) => hostDelimiter !== ';' && posix.isAbsolute(entry)
  return [...(value ?? '').matchAll(/(?:"[^"]*"?|'[^']*'?)?[^;]*/g)]
    .map(([entry]) => entry.replace(/^["']|["']$/g, ''))
    .filter((entry) => !refusedPath(entry, 'win32') && (/^[A-Za-z]:[\\/]/.test(entry) || hostFull(entry)))
}
