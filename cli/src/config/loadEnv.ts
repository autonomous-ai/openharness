import { config } from 'dotenv'
import { envFilePath } from './envFields.js'
import { assertHarnessSettings, LocalPathRefused } from './localPath.js'
import { accountHome, NoAccountProfile } from '../lib/accountHome.js'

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


/**
 * Ends this start with exit code 1 by itself: thrown to the top, the error stops every module after this one, and the
 * process ends as nothing holds it open. Not process.exit, which can hang for good: it joins V8's background threads
 * while one of them waits for the main thread to collect garbage (nodejs/node#54918, #5775).
 */
function endStart(error: Error): never {
  process.exitCode = 1
  // The line is said: Node's own report, with the stack, is left out.
  process.setUncaughtExceptionCaptureCallback(() => {})
  throw error
}

/** [loadEnvFile] as every start runs it, and the account's home asked once ([home]) before anything reads it: a
 *  refused setting, or no profile on Windows, is one line and exit code 1, not a crash. The daemon's line goes to its log. */
export function loadEnvAtStart(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform,
  write: (line: string) => unknown = process.stderr.write.bind(process.stderr), end: (error: Error) => unknown = endStart,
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
