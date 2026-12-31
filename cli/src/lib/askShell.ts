/**
 * One question to the person's login or interactive shell, with a hard deadline that ends all the shell started.
 *
 * Why (#5677): tmuxOnPath's probe relied on execFile's timeout, which sends SIGTERM to the shell alone and then waits
 * for its output to close. An interactive bash ignores SIGTERM, and a child its rc files start can hold the output open
 * after the shell is gone, so the probe, and the first send to a Zellij or kitty agent that waited on it, hung with no
 * bound; so did engineLaunch's probes (is the engine installed, its output, its flags), which held the create or restart
 * that asked. engineBin's PATH probe and loginShellEnv's capture each bounded the wait with a copy of the same timer, but
 * killed only the shell: what its rc files started stayed on the person's computer.
 *
 * So the shell leads a process group of its own, with stdin closed and stderr dropped, and its stdout is kept up to a
 * byte cap. At the deadline, or past the cap, the whole group gets SIGKILL, which no shell can ignore, and the answer
 * comes at once, without waiting for output something in the group may still hold.
 *
 * A caller that can tell a whole answer from one cut short says how ([AskShellOptions.whole]): it has the answer once the
 * shell exited 0, whatever still holds the output (#6495). What does is ended at the deadline all the same.
 *
 * The group holds all the shell started because `detached` is setsid: a new session leaves the shell no controlling
 * tty, so it has no job control and keeps its children in its own group. Anything weaker lets them escape the kill.
 *
 * A plain spawn, not lib/tied.ts: the tie ends its command with SIGTERM, which the hung shell ignores, and it is for
 * children that run 30 s or more; this one lives 5 s at most. The tie would also bring its file into the core's process.
 *
 * Windows has no process groups to signal and no POSIX login shell (no caller asks there): the shell starts hidden, not
 * detached (lib/windows/noWindow.ts), and is killed alone.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { errorKind } from './log.js'
import { ownProcessGroup } from './windows/noWindow.js'

export type ShellAnswer =
  /** It exited by itself, with this code, and closed its output, or printed a whole answer: a probe's own exit codes are answers too. */
  | { ended: 'exited'; code: number; stdout: string }
  /** Cut with its group: at the deadline, or past the byte cap. */
  | { ended: 'deadline' | 'limit' }
  /** It could not start (`why`: the error's kind), or a signal from elsewhere ended it (`why`: the signal). */
  | { ended: 'failed'; why: string }

export interface AskShellOptions {
  deadlineMs: number
  /** Bytes of stdout kept; one more cuts the shell. */
  maxBytes: number
  /** Whether what it printed so far is the whole answer. */
  whole?(stdout: string): boolean
  platform?: NodeJS.Platform
}

export function askShell(
  shell: string,
  args: readonly string[],
  { deadlineMs, maxBytes, whole, platform = process.platform }: AskShellOptions,
): Promise<ShellAnswer> {
  return new Promise<ShellAnswer>((done) => {
    const windows = platform === 'win32'
    let child: ChildProcess
    try {
      child = spawn(shell, args, { ...ownProcessGroup(platform), stdio: ['ignore', 'pipe', 'ignore'] })
    } catch (error) {
      // Refused at once (a NUL in an argument): every other failure to start is an `error`.
      done({ ended: 'failed', why: errorKind(error) })
      return
    }
    let settled = false
    const finish = (answer: ShellAnswer): void => {
      if (settled) return
      settled = true
      done(answer)
    }
    const cut = (ended: 'deadline' | 'limit'): void => {
      // The answer before the kill: a kill that fails emits `error` before it returns, which must find it settled.
      clearTimeout(timer)
      finish({ ended })
      killGroup(child, windows)
      child.stdout?.destroy()
    }
    const timer = setTimeout(() => cut('deadline'), deadlineMs)
    // Bytes, decoded once: a character of several bytes can fall across two reads.
    const chunks: Buffer[] = []
    let bytes = 0, exitedWell = false
    const text = (): string => Buffer.concat(chunks).toString('utf8')
    // The end of the output may be read after the exit. The deadline stays, for what holds it open still.
    const early = (): void => {
      if (settled || !exitedWell || !whole) return
      const stdout = text()
      if (whole(stdout)) finish({ ended: 'exited', code: 0, stdout })
    }
    child.stdout?.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > maxBytes) { cut('limit'); return }
      if (!settled) chunks.push(chunk)
      early()
    })
    child.once('exit', (code) => { exitedWell = code === 0; early() })
    // Its `close` follows, and finds the question settled. Every error, not the first alone: a later one (a failed kill
    // in a cut) with no listener would be thrown.
    child.on('error', (error) => {
      clearTimeout(timer)
      finish({ ended: 'failed', why: errorKind(error) })
    })
    child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer)
      finish(code === null ? { ended: 'failed', why: String(signal) } : { ended: 'exited', code, stdout: text() })
    })
  })
}

function killGroup(child: ChildProcess, windows: boolean): void {
  try {
    // The negative pid is the group the detached shell leads: the shell and all it started there.
    if (!windows) { process.kill(-child.pid!, 'SIGKILL'); return }
  } catch {
    // No group to signal (no pid, or it has already gone): the shell alone, as on Windows.
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // Node throws for a signal this platform lacks: the cut has answered, and nothing more can end the shell.
  }
}
