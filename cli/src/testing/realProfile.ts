/**
 * A test run never writes the real profile of the account that runs it (#5070). Each run gives its CLIs and daemons a
 * throwaway home through USERPROFILE, which a run from source or a bundle built for tests follows
 * (config/harnessHome.ts FOLLOWS_ENV_HOME); a release build would take the account's profile instead. This global setup
 * lists the profile's Harness and engine folders as the run starts and fails the run if they differ as it ends: the
 * unit suite (source starts) and the Windows end-to-end suite (the run's bundle) both have it.
 *
 * Checked on Windows, on CI's runner: on a person's own computer their Harness and their agents write these folders
 * while a suite runs, so a difference there says nothing about the suite.
 */
import { lstatSync, readdirSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

/** The folders under a profile a Harness CLI, its daemon or an engine it starts writes, each read to [LIMIT] entries. */
export const PROFILE_FOLDERS = ['.harness', '.claude', '.claude.json', '.codex', '.cursor', '.grok', '.copilot', '.gemini',
  '.hermes', '.commandcode', '.local', join('AppData', 'Local', 'Harness'), join('AppData', 'Roaming', 'Harness')]
const LIMIT = 20_000

/** Each entry under [profile]'s PROFILE_FOLDERS as `path size mtime`, in order; a folder that is not there is one line. */
export function profileListing(profile: string): string[] {
  const lines: string[] = []
  const walk = (path: string, name: string): void => {
    if (lines.length >= LIMIT) return
    let stat
    try { stat = lstatSync(path) } catch { lines.push(`${name} absent`); return }
    lines.push(`${name} ${stat.isDirectory() ? 'dir' : stat.size} ${stat.mtimeMs}`)
    if (!stat.isDirectory()) return
    let names: string[] = []
    try { names = readdirSync(path).sort() } catch { return }
    for (const child of names) walk(join(path, child), join(name, child))
  }
  for (const folder of PROFILE_FOLDERS) walk(join(profile, folder), folder)
  return lines
}

/** The lines of [after] not in [before] and of [before] not in [after], at most 20 of them. */
export function profileChanges(before: readonly string[], after: readonly string[]): string[] {
  const was = new Set(before), is = new Set(after)
  return [...after.filter((line) => !was.has(line)).map((line) => `+ ${line}`), ...before.filter((line) => !is.has(line)).map((line) => `- ${line}`)]
    .slice(0, 20)
}

/** Whether this run checks the profile: on Windows, on CI's runner. */
export const checksRealProfile = (platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean =>
  platform === 'win32' && env.GITHUB_ACTIONS === 'true'

/** The global setup: a listing now, and a teardown that throws on any change. */
export default function setup(): (() => void) | undefined {
  if (!checksRealProfile()) return undefined
  const profile = userInfo().homedir
  const before = profileListing(profile)
  return () => {
    const changes = profileChanges(before, profileListing(profile))
    if (changes.length) throw new Error(`The run wrote the account's real profile:\n${changes.join('\n')}`)
  }
}
