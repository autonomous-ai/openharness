/**
 * How an engine process that may hold the login is started, in a session of its own, with nothing of Harness's that ends it:
 * new ones start here; docs/windows-rules.md names those that do not yet. An engine may renew the login whenever it runs, and
 * one ended before it has saved the renewal can cost the person their login. So there is no timeout, no signal, no bound on
 * its output and no tie (lib/tied.ts), and a Ctrl-C in the terminal does not reach it. It does not keep this process from
 * ending, and goes on after it. A pipe breaks once this process is gone, and a write to it can end the engine (SIGPIPE or
 * EPIPE): one that must go on and save gets a descriptor or 'ignore' for its stdout and stderr. Its stdin is the caller's to
 * close.
 *
 * What can still end it: stopping an agent signals every descendant by parent link, and on Windows the pane's job ends its
 * members when the pane closes. So a start made by a command inside an agent's pane can be ended there. On Windows a command
 * the Harness Device app starts (`harness logs export`, for example) also runs in a job, which ends its members when it
 * closes, and a detached start does not leave it. And `codex login status` still running a minute after its answer is ended
 * on purpose, as it only reads its login (lib/engineAccount.ts, #5995).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, statSync } from 'node:fs'
import type { Socket } from 'node:net'
import { join, resolve, win32 } from 'node:path'
import { resolveBinaryOnPath, windowsLaunchCandidates } from './binaryOnPath.js'
import { startable } from './tied.js'
import { windowsProgram } from './windows/program.js'
import { refusedPath } from '../config/localPath.js'

export type EngineStdio = 'pipe' | 'ignore' | number

export interface EngineStart {
  /** A name, looked for on the PATH of `env`, or a path, looked for from `cwd`. */
  file: string
  args: readonly string[]
  /** The engine's whole environment; this process's own when left out. */
  env?: NodeJS.ProcessEnv
  cwd?: string
  platform?: NodeJS.Platform
  stdin: EngineStdio
  stdout: EngineStdio
  stderr: EngineStdio
}

export interface EngineProcess {
  /** Out of fds (EMFILE) nothing started, and it has no pipes. */
  child: ChildProcess
  /** Null when nothing started; on Windows the small Node's, which lives exactly as long as the engine. */
  pid: number | null
  /** Its exit code; null when it could not start or a signal ended it. Never rejects. A caller that only waits for it must
   *  keep itself running, as nothing of the engine does. */
  ended: Promise<number | null>
}

/** The runner's exit code for an engine that gave none. */
const NO_CODE = 213
/** The engine's own NODE_OPTIONS, which the runner must not read: a bad one ends it, with a code that reads as the engine's. */
const NODE_OPTIONS_VARIABLE = 'HARNESS_ENGINE_NODE_OPTIONS'
/**
 * On Windows only a detached process is out of libuv's job, which ends every other child when this process exits. But it
 * has no console, so each console program it starts would open a window (docs/windows-rules.md, rule 1). So this small
 * process is the detached one, and starts the engine with a console no one sees, as engines/kit/windowsInstall.ts does.
 * Its stdio is the engine's, passed straight through: it reads and writes none of it. Nothing may end it, as the engine is
 * in its job. It is this process's own node.exe, which Windows does not delete until the engine ends.
 */
const WINDOWS_RUNNER = [
  "const { spawn } = require('node:child_process')",
  'const [, file, ...args] = process.argv',
  `const { ${NODE_OPTIONS_VARIABLE}: options, ...env } = process.env`,
  'if (options !== undefined) env.NODE_OPTIONS = options',
  `const end = (code) => process.exit(code ?? ${NO_CODE})`,
  'try {',
  "  spawn(file, args, { env, windowsHide: true, stdio: [0, 1, 2] }).once('error', () => end()).once('exit', end)",
  '} catch { end() }',
].join('\n')

/**
 * Throws when there is nothing to start: `ENOENT` when the file, the `cwd` or the program a script's `#!` names is not
 * there, or the file is a folder, so a caller can say "not installed"; `WindowsProgramRefused` for a batch file Harness does
 * not start; what `spawn` refuses at once, as it is.
 */
export function startEngine(start: EngineStart): EngineProcess {
  const { file, cwd, platform = process.platform, stdin, stdout, stderr } = start
  const onWindows = platform === 'win32'
  const command = onWindows ? windowsCommand(start) : execFinds(start) ? start : null
  // Spawn's own words, without the folder: a log must hold no path under a home.
  if (command === null) throw Object.assign(new Error(`spawn ${win32.basename(file)} ENOENT`), { code: 'ENOENT' })
  const child = spawn(command.file, command.args, { env: command.env, cwd, detached: true, windowsHide: true, stdio: [stdin, stdout, stderr] })
  const ended = new Promise<number | null>((done) => {
    // Each one, not the first alone: an error no one hears would crash this process.
    child.on('error', () => done(null))
    child.once('exit', (code) => done(onWindows && code === NO_CODE ? null : code))
  })
  child.unref()
  // Its pipes' too: the engine can end before it has read its input (EPIPE).
  for (const pipe of child.stdio ?? []) (pipe as Socket | null)?.on('error', () => {}).unref()
  return { child, pid: child.pid ?? null, ended }
}

/** The runner, and what it is to start; null when that is not there. */
function windowsCommand({ file, args, env = process.env, cwd }: EngineStart): Pick<EngineStart, 'file' | 'args' | 'env'> | null {
  if (cwd !== undefined && !isDirectory(cwd)) return null
  // Each a full path, as the engine starts from `cwd` and is looked for from here. No file's name on Windows has a quote.
  const folders = (given(env, 'PATH') ?? '').split(';').map((folder) => folder.replaceAll('"', '')).filter(Boolean).map((folder) => resolve(folder))
  // Looked for on this computer only (config/localPath.ts); the engine's own PATH is the account's, kept whole.
  const found = windowsFile(file, cwd, folders.filter((folder) => !refusedPath(folder, 'win32')))
  if (found === undefined) return null
  const program = windowsProgram(found, args, { platform: 'win32', environment: { ...env, PATH: folders.join(';') } })
  const whole = program.env ?? env
  const others = Object.entries(whole).filter(([name]) => name.toUpperCase() !== 'NODE_OPTIONS')
  return {
    file: process.execPath,
    args: ['-e', WINDOWS_RUNNER, '--', program.file, ...program.args],
    env: { ...Object.fromEntries(others), [NODE_OPTIONS_VARIABLE]: given(whole, 'NODE_OPTIONS') },
  }
}

/** What a child given [env] has as [name]: a copy of Windows' environment can spell it more than one way, and Node gives a
 *  child the first in sort order. */
function given(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const spelled = Object.keys(env).sort().find((key) => key.toUpperCase() === name)
  return spelled && env[spelled]
}

/** Where [file] is: a path from [cwd], or a name in one of [folders]. */
function windowsFile(file: string, cwd: string | undefined, folders: readonly string[]): string | undefined {
  const isPath = /[\\/]/.test(file)
  const places = isPath ? [resolve(cwd ?? '', file)] : folders.map((folder) => join(folder, file))
  return places.flatMap((place) => {
    const candidates = windowsLaunchCandidates(place, {}, 'win32')
    // As it is when it has its extension already, which has no candidates, and a path can be a program with none.
    return isPath || candidates.length === 0 ? [...candidates, place] : candidates
  }).find(isProgram)
}

/** Whether exec would find it: not a folder, which it passes over on the PATH and refuses by path. */
function execFinds({ file, env, cwd }: EngineStart): boolean {
  const found = resolveBinaryOnPath(file.includes('/') ? resolve(cwd ?? '', file) : file, env, isProgram)
  return found !== null && startable(resolve(found), { cwd })
}

/** There, and no folder. Whether it is a file is not asked: Windows may not say it of a Store app's alias, which starts. */
function isProgram(path: string): boolean {
  try { accessSync(path) } catch { return false }
  return !isDirectory(path)
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory() } catch { return false }
}
