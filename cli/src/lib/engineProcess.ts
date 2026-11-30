/**
 * The one way to start an engine process that may hold the login: in a session of its own, with nothing of Harness's that
 * ends it. An engine may renew the login whenever it runs, and one ended before it has saved the renewal can cost the
 * person their login. So there is no timeout, no signal, no bound on its output and no tie (lib/tied.ts), only the caller
 * closes its input, and a Ctrl-C in the terminal does not reach it. It does not keep this process from ending, and goes on
 * after it: its pipes to this process close then, and the files it was given stay open.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import type { Socket } from 'node:net'
import { join, resolve, win32 } from 'node:path'
import { windowsLaunchCommand } from './binaryOnPath.js'
import { startable } from './tied.js'
import { windowsProgram } from './windows/program.js'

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
  /** Its exit code; null when it could not start or a signal ended it. Never rejects. */
  ended: Promise<number | null>
}

/** The runner's exit code for an engine that gave none. */
const NO_CODE = 213
/**
 * On Windows only a detached process is out of libuv's job, which ends every other child when this process exits. But it
 * has no console, so each console program it starts would open a window (docs/windows-rules.md, rule 1). So this small
 * process is the detached one, and starts the engine with a console no one sees, as engines/kit/windowsInstall.ts does.
 * Its stdio is the engine's, passed straight through: it reads and writes none of it. Nothing may end it, as the engine is
 * in its job.
 */
const WINDOWS_RUNNER = [
  "const { spawn } = require('node:child_process')",
  'const [, file, ...args] = process.argv',
  `const end = (code) => process.exit(code ?? ${NO_CODE})`,
  'try {',
  "  spawn(file, args, { windowsHide: true, stdio: [0, 1, 2] }).once('error', () => end()).once('exit', end)",
  '} catch { end() }',
].join('\n')

/**
 * Throws when there is nothing to start: `ENOENT` when the file, the `cwd` or the program a script's `#!` names is not
 * there, so a caller can say "not installed"; `WindowsProgramRefused` for a batch file Harness does not start; what `spawn`
 * refuses at once, as it is.
 */
export function startEngine(start: EngineStart): EngineProcess {
  const { file, cwd, platform = process.platform, stdin, stdout, stderr } = start
  const onWindows = platform === 'win32'
  const command = onWindows ? windowsCommand(start) : startable(file, start) ? start : null
  // Spawn's own words, without the folder: a log must hold no path under a home.
  if (command === null) throw Object.assign(new Error(`spawn ${win32.basename(file)} ENOENT`), { code: 'ENOENT' })
  const child = spawn(command.file, command.args, { env: command.env, cwd, detached: true, windowsHide: true, stdio: [stdin, stdout, stderr] })
  const ended = new Promise<number | null>((done) => {
    // Each one, not the first alone: an error no one hears would crash this process.
    child.on('error', () => done(null))
    child.once('exit', (code) => done(onWindows && code === NO_CODE ? null : code))
  })
  child.unref()
  for (const pipe of child.stdio ?? []) (pipe as Socket | null)?.unref()
  return { child, pid: child.pid ?? null, ended }
}

/** The runner, and what it is to start; null when that is not there. */
function windowsCommand({ file, args, env = process.env, cwd }: EngineStart): Pick<EngineStart, 'file' | 'args' | 'env'> | null {
  if (cwd !== undefined && !isDirectory(cwd)) return null
  // A copy of Windows' environment can spell it more than one way, and Node gives a child the first in sort order.
  const name = Object.keys(env).sort().find((key) => key.toLowerCase() === 'path')
  const path = (name && env[name]) || ''
  const found = windowsFile(file, cwd, path)
  if (found === undefined) return null
  const program = windowsProgram(found, args, { platform: 'win32', environment: { ...env, PATH: path } })
  return { file: process.execPath, args: ['-e', WINDOWS_RUNNER, '--', program.file, ...program.args], env: program.env ?? env }
}

/** Where [file] is: a path from [cwd], or a name in one of the folders of [path]. */
function windowsFile(file: string, cwd: string | undefined, path: string): string | undefined {
  if (/[\\/]/.test(file)) {
    const program = windowsLaunchCommand(resolve(cwd ?? '', file), {}, 'win32')
    return existsSync(program) ? program : undefined
  }
  const found = windowsLaunchCommand(file, { PATH: path }, 'win32')
  if (found !== file) return found
  // The name unchanged is not there, or has its extension already, which that does not look for.
  if (!/\.(?:exe|cmd|bat|com)$/i.test(file)) return undefined
  return path.split(';').filter(Boolean).map((folder) => join(folder, file)).find((at) => existsSync(at))
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory() } catch { return false }
}
