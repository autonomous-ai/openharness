import { config } from 'dotenv'
import { envFilePath } from './envFields.js'
import { assertHarnessSettings, LocalPathRefused } from './localPath.js'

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

export interface StartOut { write(line: string): void; exit(code: number): void }
const PROCESS_OUT: StartOut = { write: (line) => { process.stderr.write(line) }, exit: (code) => process.exit(code) }

/** [loadEnvFile] as every start runs it: a refused setting is one line and exit 1, the person's to change, not a crash.
 *  The daemon's line goes to its log. */
export function loadEnvAtStart(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, out: StartOut = PROCESS_OUT): void {
  try {
    loadEnvFile(env, platform)
  } catch (error) {
    if (!(error instanceof LocalPathRefused)) throw error
    out.write(`harness: ${error.message}\n`)
    out.exit(1)
  }
}

loadEnvAtStart()
