import { homedir, userInfo } from 'node:os'

declare global {
  /** Set by a bundle's build (esbuild `define`): true in one built for tests (build-bundle.mjs --test-home,
   *  src/__fixtures__/bundledCli.ts, the Windows dial desk), undefined written in at every release build. */
  var __HARNESS_TEST_HOME__: boolean | undefined
}

/**
 * Whether the home follows the environment's (USERPROFILE) on Windows: a run from source (this module's own file,
 * [moduleUrl], is .ts, whatever started it), or a bundle built for tests ([testBuild]). Tests and stack scripts give
 * each run a throwaway home so; nothing set at run time makes a release build do it (#5070).
 */
export function followsEnvHome(moduleUrl: string, testBuild: boolean | undefined): boolean {
  return moduleUrl.endsWith('.ts') || testBuild === true
}

export const FOLLOWS_ENV_HOME = followsEnvHome(import.meta.url, globalThis.__HARNESS_TEST_HOME__)

/**
 * The account's home, where `~` and every Harness folder under it is. On Windows it is the profile Windows keeps for
 * the account (userInfo: GetUserProfileDirectoryW on the process's token), not USERPROFILE, which any process may set
 * for its children to a folder on another computer (config/localPath.ts). The profile itself may be a share an
 * administrator chose: that is the account's, and taken. Elsewhere, and in a run that follows the environment's home,
 * os.homedir().
 */
export function accountHome(platform: NodeJS.Platform = process.platform, follows: boolean = FOLLOWS_ENV_HOME): string {
  if (platform !== 'win32' || follows) return homedir()
  // The token's profile is the process's for its life: asked once.
  if (profile === undefined) {
    try { profile = userInfo().homedir } catch { throw new NoAccountProfile() }
  }
  return profile
}
let profile: string | undefined

/** Windows keeps no profile for the account this process runs as (a service account, a profile being made). */
export class NoAccountProfile extends Error {
  constructor() {
    super('Windows has no profile for this account.')
    this.name = 'NoAccountProfile'
  }
}

/** The home a caller's environment names (HOME), where it may: off Windows. On Windows HOME is no OS's and any
 *  process may set it, so the account's. */
export function envHome(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
  return (platform !== 'win32' && env.HOME) || accountHome(platform)
}
