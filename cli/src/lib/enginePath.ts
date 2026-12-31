/**
 * Where an engine that the daemon starts itself is found, and the PATH it runs with: the folders of the person's shell, in
 * its order, then the daemon's own. A daemon that the app or the system started never read the person's shell setup, so a
 * Claude Code installed by npm, nvm or Homebrew ran in every pane, while its sign-in said that it isn't installed and no
 * voice or summary ran on it (#6495).
 *
 * The shell is asked as a launch asks it (kit/launchExecutable.ts `launchEnvironment`: 5 s at most, and a failure is told
 * apart), and only its PATH is taken; for a sign-in, how it reaches the network too ([withShellNetwork]). Folders by their
 * full path alone: an empty or relative entry is the folder a program runs in, which may be a project's. Windows has no such
 * shell: there everything is as it was given.
 */
import { statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { pathEntries } from '../config/localPath.js'
import { launchEnvironment, withNodeForScript } from '../engines/kit/launchExecutable.js'
import type { ProcessEngine } from '../engines/types.js'
import { resolveBinaryOnPath } from './binaryOnPath.js'
import { engineBin, enginePathOverride } from './engineBin.js'
import { engineInstallPaths, engineInstallRecipe } from './engineInstall.js'
import { npmEngineBins } from './engineLaunch.js'
import { loginShellEnvironment, warmLoginShellEnvironment } from './loginShellEnv.js'

/** What the shell said is used so long before it is asked again. */
const KEPT_MS = 5 * 60_000
/** And a shell that said nothing is left alone so long by whoever can go on without it. */
const FAILED_MS = 60_000

let shellPath: string | undefined
let askedAt = -Infinity
let failed = false
let asking: Promise<void> | null = null

/** Asks the person's shell for its PATH, for who waits for it, as a sign-in does. Never rejects ([isShellUnread]). No shell
 *  is asked in a test, which would find this computer's own engines. */
export function readShellPath(): Promise<void> {
  if (process.platform === 'win32' || process.env.NODE_ENV === 'test') return Promise.resolve()
  asking ??= launchEnvironment().catch(() => null).then((environment) => {
    failed = !environment?.PATH
    if (failed) console.error("[engine] SHELL_NOT_READ: an engine is looked for on the daemon's own PATH")
    else shellPath = environment!.PATH
    askedAt = performance.now()
    asking = null
  })
  return asking
}

/** The same for a run that is not to be held up: it waits for the first answer alone, and a later one is for the next. */
export function shellPathSoon(): Promise<void> {
  if (performance.now() - askedAt < (failed ? FAILED_MS : KEPT_MS)) return Promise.resolve()
  const read = readShellPath()
  return shellPath === undefined && !failed ? read : Promise.resolve()
}

/** What a sign-in needs of the shell, for who waits for it: its PATH, and how it reaches the network. Never rejects. */
export async function readShellForSignIn(): Promise<void> {
  if (process.env.NODE_ENV === 'test') return
  await Promise.all([readShellPath(), warmLoginShellEnvironment()])
}

/** A computer's proxy and its own certificates, each with its other spelling. */
const NETWORK = [['HTTP_PROXY', 'http_proxy'], ['HTTPS_PROXY', 'https_proxy'], ['ALL_PROXY', 'all_proxy'], ['NO_PROXY', 'no_proxy'],
  ['NODE_EXTRA_CA_CERTS'], ['SSL_CERT_FILE'], ['SSL_CERT_DIR']]

/** [environment] with the shell's proxy and certificates where it has none in either spelling, by these names alone. No
 *  value may be logged or shown: a proxy's address can hold a password. Codex is given no SOCKS proxy. */
export function withShellNetwork(engine: ProcessEngine, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const shell = loginShellEnvironment()
  const fills = NETWORK.filter((names) => names.every((name) => environment[name] === undefined)).flat()
    .filter((name) => shell[name] && !(engine === 'codex' && /^socks/i.test(shell[name])))
  return { ...environment, ...Object.fromEntries(fills.map((name) => [name, shell[name]])) }
}

/** Whether the shell said nothing the last time: an engine not found may be on its PATH all the same. */
export const isShellUnread = (): boolean => failed

const full = (path: string | undefined): string[] => pathEntries(path).filter((entry) => isAbsolute(entry))

/** [environment] with the PATH an engine is found on. */
export function withEnginePath(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (process.platform === 'win32') return environment
  const { PATH, ...others } = environment
  const folders = [...new Set([...full(shellPath), ...full(PATH)])]
  return folders.length ? { ...others, PATH: folders.join(delimiter) } : others
}

/** [engine]'s program by its full path, as a launch looks for it: [command] (its own setting, or its name) on that PATH, then
 *  where Harness installs it. A setting that names one is that one or none. Not for Windows (engineBin.ts `engineNearby`). */
export function engineProgram(engine: ProcessEngine, environment: NodeJS.ProcessEnv = process.env, command = engineBin(engine)): string | null {
  const isProgram = (path: string): boolean => { try { return isAbsolute(path) && statSync(path).isFile() } catch { return false } }
  const recipe = enginePathOverride(engine) ? undefined : engineInstallRecipe(engine)
  const installed = recipe ? [...engineInstallPaths(recipe),
    ...(recipe.executable.npmGlobal ? npmEngineBins().flatMap((bin) => recipe.executable.names.map((name) => join(bin, name))) : [])] : []
  for (const each of [command, ...installed]) {
    const found = resolveBinaryOnPath(each, withEnginePath(environment), isProgram)
    if (found) return found
  }
  return null
}

/** What [program] runs with: [environment], the PATH it was found on, and Harness's Node for a script that has no other. */
export const engineEnvironment = (program: string, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  withNodeForScript(program, withEnginePath(environment))
