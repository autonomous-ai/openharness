/**
 * An engine's command run to its own end, whatever its time: nothing ever signals or ends it, and it goes on once this
 * process has gone. Codex's plugin commands, the marketplace's too, load the login and can refresh its token, for which
 * Codex gives itself 45 s (read in 0.172's source): one ended in the middle could cost the person their login.
 *
 * So it is in a session of its own, where a Ctrl-C in the terminal does not reach it, and nothing waits for it past its
 * time. Its output goes to two files only this account reads, in a temporary folder, as a pipe would break under it once
 * this process has gone. They are read and gone when it ends; on macOS and Linux they have no name from the start, and on
 * Windows they stay behind when this process goes first.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Program } from '../lib/windows/program.js'
import type { ClaudeAnswer } from './claudePlugin.js'

/** [timeoutMs]: how long it is waited for; [maxOutputBytes]: output past it, on either stream, is no answer. */
export interface RunToEndOptions { cwd?: string; timeoutMs: number; maxOutputBytes: number; platform?: NodeJS.Platform }

/** The runner's exit code for an engine that gave none. */
const NO_CODE = 213
/**
 * On Windows only a detached process is out of libuv's job, which ends every other child when this process exits. But it
 * has no console, so each console program it starts would open a window (docs/windows-rules.md, rule 1). So this small
 * process is the detached one, and starts the engine with a console no one sees, as engines/kit/windowsInstall.ts does.
 * It is this process's own node.exe, which Windows does not delete until the engine ends.
 */
const WINDOWS_RUNNER = [
  "const { spawn } = require('node:child_process')",
  'const [, file, ...args] = process.argv',
  `const end = (code) => process.exit(code ?? ${NO_CODE})`,
  'try {',
  "  spawn(file, args, { windowsHide: true, stdio: ['ignore', 1, 2] }).once('error', () => end()).once('exit', end)",
  '} catch { end() }',
].join('\n')

/** [program] run with no shell and its stdin empty, in [program.env], this process's own by default. */
export function runToEnd({ file, args, env }: Program, { cwd, timeoutMs, maxOutputBytes, platform = process.platform }: RunToEndOptions): Promise<ClaudeAnswer> {
  return new Promise((resolve) => {
    const onWindows = platform === 'win32'
    const none: ClaudeAnswer = { code: null, stdout: '', stderr: '' }
    let folder: string | undefined
    const outputs: number[] = []
    const removeFolder = (): void => {
      // Windows can still hold a file in it: one left in the temporary folder does nothing.
      try { if (folder !== undefined) rmSync(folder, { recursive: true, force: true }) } catch { /* see above */ }
    }
    const clear = (): void => {
      for (const output of outputs.splice(0)) closeSync(output)
      removeFolder()
    }
    let child: ChildProcess
    try {
      folder = mkdtempSync(join(tmpdir(), 'harness-run-'))
      for (const name of ['stdout', 'stderr']) outputs.push(openSync(join(folder, name), 'ax+', 0o600))
      if (!onWindows) removeFolder()
      const [command, argv] = onWindows ? [process.execPath, ['-e', WINDOWS_RUNNER, '--', file, ...args]] : [file, args]
      child = spawn(command, argv, { env, cwd, detached: true, windowsHide: true, stdio: ['ignore', ...outputs] })
    } catch {
      // No file to write to, or a start the system refuses at once (ENOTDIR, EINVAL): nothing ran.
      clear()
      resolve(none)
      return
    }
    const deadline = setTimeout(() => resolve({ ...none, timedOut: true, stillRunning: true }), timeoutMs)
    const ended = (answer: () => ClaudeAnswer): void => {
      clearTimeout(deadline)
      try {
        resolve(answer())
      } catch {
        resolve(none)
      }
      clear()
    }
    child.once('error', () => ended(() => none))
    child.once('exit', (code) => ended(() => {
      const past = outputs.some((output) => fstatSync(output).size > maxOutputBytes)
      const [stdout, stderr] = outputs.map((output) => {
        const bytes = Buffer.alloc(Math.min(fstatSync(output).size, maxOutputBytes))
        return bytes.toString('utf8', 0, readSync(output, bytes, 0, bytes.length, 0))
      })
      return { code: past || (onWindows && code === NO_CODE) ? null : code, stdout, stderr }
    }))
    child.unref()
  })
}
