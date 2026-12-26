/**
 * `execFile` whose timeout is not fooled by a held event loop.
 *
 * When the daemon's event loop is held for a few seconds (a synchronous read of a huge file, a heap
 * paged out, a laptop deep in swap), every child it started keeps running, answers and exits. When the
 * loop wakes it runs the timers that came due before it reads the answers that arrived, so Node's own
 * `timeout` fires on a child that answered long ago. Node then throws the unread output away and reports
 * the exit, 0, as a success with an empty stdout (measured on Node 22 and again on 24.22.2: a hold in an I/O or setImmediate
 * callback, `err` null, stdout ""). Every probe read that as an answer: no such pane, no panes at all,
 * no processes. A held core took live agents for gone and acted on it (e2e/stall.e2e.ts).
 *
 * The deadline here counts only time the loop was running. A timer that fires well past its due time
 * was held up with everything else, so the child gets its window again from now. One that fires on
 * time still waits for the check phase before it kills, so an answer that landed in the same instant is
 * read first. A child that really does not answer is ended after `timeout` ([endChild]), and the error says it
 * timed out, as Node's does (`killed`, `signal`).
 *
 * Past the deadline an output another process holds open is closed ([endHeldOutput]), and the call fails as timed out
 * with `outputHeld`, and nothing it printed: what was read may not be all of it. What was read goes with the error, for
 * the reads whose answer proves it is whole and the acts that go by an exit code ([exitZeroOutput]).
 */
import type { ChildProcess, ExecFileException } from 'node:child_process'
import type { Readable } from 'node:stream'
import { execFileOffThread, offThreadExecActive } from './offThreadExec.js'

/** A timer this much later than its due time was held up: the loop did not run meanwhile. */
export const HELD_MS = 250
/** At most this many windows for one call, so a loop held again and again still ends the wait. */
export const MAX_WINDOWS = 4
/** How long a child told to end has for it before SIGKILL: what a terminal's client has to leave tmux (tmuxStream.ts). */
export const END_WAIT_MS = 500

export type ExecDone = (error: ExecFileException | null, stdout: string, stderr: string) => void

export interface PatientExecOptions {
  timeout?: number
  killSignal?: NodeJS.Signals
  maxBuffer?: number
  env?: NodeJS.ProcessEnv
  cwd?: string
  /** Windows: no console window for the child. */
  windowsHide?: boolean
}

/**
 * Call `expire` once `ms` of running time has passed, unless cancelled first; returns the cancel.
 * `clock` is a monotonic millisecond clock.
 */
export function patientDeadline(ms: number, expire: () => void, clock: () => number = () => performance.now()): () => void {
  let cancelled = false
  let windows = 1
  let left = ms
  let timer: NodeJS.Timeout | undefined
  // The window runs in slices of at most HELD_MS, each of which sees a hold that began in it. One timer for the whole
  // window missed a hold that began as the child started and ended just past the deadline: the timer fired barely late
  // and the answer sitting unread was lost (5181 ms on a 5000 ms probe, e2e/stall.e2e.ts). A hold this misses is short.
  // A slice a busy loop ran late counts the time it took, so the window never stretches.
  const arm = (): void => {
    const slice = Math.min(left, HELD_MS)
    const start = clock(), due = start + slice
    timer = setTimeout(() => {
      const now = clock()
      if (now - due > HELD_MS && windows < MAX_WINDOWS) { windows++; left = ms; arm(); return }
      left -= Math.max(slice, now - start)
      if (left > 0) { arm(); return }
      setImmediate(() => { if (!cancelled) expire() })
    }, slice)
  }
  arm()
  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}

/** What of a child [endChild] uses: a ChildProcess, or a test's stand-in. */
export type EndingChild = Partial<Pick<ChildProcess, 'kill' | 'exitCode' | 'signalCode' | 'once'>>

/**
 * Ends a child whose time is up: [signal], then SIGKILL once it has had END_WAIT_MS and has not exited. A tmux client with
 * more to send than its socket holds (its environment and command: 8 KB on macOS, some 200 KB on Linux) while its server is
 * stalled is not listening for signals yet: SIGTERM did nothing, and it took a whole core until the server went on (#6185).
 * A child that exits is sent nothing more. On Windows Node's first signal is final. The probe worker runs a copy
 * (offThreadExec.ts).
 */
export function endChild(child: EndingChild | undefined, signal: NodeJS.Signals, platform: NodeJS.Platform = process.platform): void {
  child?.kill?.(signal)
  if (signal === 'SIGKILL' || platform === 'win32' || child?.exitCode !== null || child.signalCode !== null) return
  const timer = setTimeout(() => child.kill?.('SIGKILL'), END_WAIT_MS)
  child.once?.('exit', () => clearTimeout(timer))
}

/** What a child had printed, and how it ended, when its output, held open by another process, was closed (#5749). */
export interface HeldOutput { exitCode: number | null; stdout: string; stderr: string }

/** The error a timed-out child is reported with, on either path, and a tmux whose "no server" is not believed (tmux.ts
 *  `tmuxCall`): `tmuxBackend.ts` reads its shape. */
export function timedOut(file: string, args: readonly string[], timeout: number, killSignal: NodeJS.Signals, held?: HeldOutput): ExecFileException {
  return Object.assign(new Error(`${file} did not answer within ${timeout} ms`), {
    killed: true, signal: killSignal, code: 'ETIMEDOUT', cmd: [file, ...args].join(' '), outputHeld: held !== undefined, ...(held ? { held } : {}),
  }) as ExecFileException
}

/** How a child ended, as execFile calls back: 0 when it answered, else its exit code, or null for a signal or no exit. */
const exitCodeOf = (error: ExecFileException | null): number | null => !error ? 0 : typeof error.code === 'number' ? error.code : null

/**
 * The stdout of a child that exited 0: its answer, or, for a call that failed as its output was held by another process
 * (#5749), what was read of it. That may not be all the child printed, so a read takes it only where its parse refuses an
 * answer cut short (one JSON document, a marker and then one), and an act as its exit 0. Null for any other failure. Text
 * with no end of its own (`ps` rows, `tmux` and `lsof` lists) never proves it: a cut drops rows unseen, so those reads fail.
 */
export function exitZeroOutput(error: ExecFileException | null, stdout: string): string | null {
  if (!error) return stdout
  const { held } = error as { held?: HeldOutput }
  return held?.exitCode === 0 ? held.stdout : null
}

/** The programs a log line names: what the core's reads and the waits that end as they do run. */
const KNOWN_COMMANDS = new Set(['harness-pty', 'ps', 'lsof', 'tmux', 'git', 'node', 'whoami', 'icacls', 'schtasks'])

/**
 * [file]'s program in fixed words a log line can print: its name when it is one of [KNOWN_COMMANDS], else "a command",
 * as a path's last part can name the person's files. architecture.failureLogs.spec.ts reads this call as safe by name.
 */
export function knownCommand(file: string): string {
  const name = file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1).toLowerCase().replace(/\.exe$/, '')
  return KNOWN_COMMANDS.has(name) ? name : 'a command'
}

/**
 * Logged by kind, once a call on either path: the command in fixed words, never its arguments or output. Also for a call
 * whose answer its caller then takes as whole ([exitZeroOutput]): the pipe was held all the same.
 */
export function reportOutputHeld(file: string): void {
  console.warn(`[probe] ${knownCommand(file)}: output held open by another process`)
}

/** What of a child [endHeldOutput] reads: a ChildProcess, or a test's stand-in. */
export type ExitingChild = Partial<Pick<ChildProcess, 'stdout' | 'stderr' | 'exitCode' | 'signalCode' | 'once'>>

/**
 * The end of a wait on a short child past its deadline, the child told to end or already gone (#5749). Node calls an
 * execFile back, and a spawn emits `close`, only once every output pipe has closed, and another process holding a pipe's
 * write end keeps it open as long as that process lives: on Windows any child started at the same moment inherits it.
 * Once the child has exited, its output gets one turn of the loop to reach its end: a child's exit and the end of its
 * output are read in the same turn, so one still open then is held. It is closed on our side, which ends the wait, after
 * `held` is told and the command named in the log. An output that ended is whole and left alone. The probe worker runs a
 * copy (offThreadExec.ts): its source is a string, which imports nothing of this module.
 */
export function endHeldOutput(file: string, child: ExitingChild | undefined, held: () => void = () => {}): void {
  const end = (): void => {
    setImmediate(() => {
      const open = [child?.stdout, child?.stderr].filter((output): output is Readable => !!output && !output.readableEnded && !output.destroyed)
      if (!open.length) return
      held()
      reportOutputHeld(file)
      for (const output of open) output.destroy()
    })
  }
  if (child?.exitCode === null && child.signalCode === null) child.once?.('exit', end)
  else end()
}

/**
 * Wrap a module's own `execFile` (passed in, so a test's mock of `child_process` still applies) as one
 * that takes the same arguments and calls back the same way, with the timeout above.
 */
export function patientExec(execFile: (...args: any[]) => unknown) {
  return (file: string, args: readonly string[], options: PatientExecOptions, done: ExecDone): void => {
    // A tmux client told to end exits 0, as one that was answered does: only a kill says that it was not.
    const { timeout = 0, killSignal = file === 'tmux' ? 'SIGKILL' : 'SIGTERM', ...rest } = options
    if (offThreadExecActive()) {
      // The worker's loop is not held when this one is: its own timeout is a real one, and an answer
      // waits in the port until this loop reads it (offThreadExec.ts). No deadline is armed here.
      execFileOffThread(file, args, { ...rest, timeout, killSignal }, (error, stdout, stderr, outcome) => {
        // As below: exit 0 is an answer even when the kill raced it.
        if (error && outcome?.timedOut) { done(timedOut(file, args, timeout, killSignal, (error as { held?: HeldOutput }).held), stdout, stderr); return }
        done(error, stdout, stderr)
      })
      return
    }
    let finished = false
    let timedOutHere = false
    let outputHeld = false
    let cancel = (): void => {}
    const child = execFile(file, [...args], { ...rest, encoding: 'utf8' }, (error: ExecFileException | null, stdout: string, stderr: string) => {
      finished = true
      cancel()
      if (outputHeld) {
        done(timedOut(file, args, timeout, killSignal, { exitCode: exitCodeOf(error), stdout, stderr }), '', '')
        return
      }
      // Exit 0 is an answer even when the kill raced it: unlike Node's own timeout, this one never
      // throws the output away.
      if (error && timedOutHere) {
        done(timedOut(file, args, timeout, killSignal), stdout ?? '', stderr ?? '')
        return
      }
      done(error, stdout ?? '', stderr ?? '')
    }) as Partial<ChildProcess> | undefined
    if (timeout > 0 && !finished) {
      cancel = patientDeadline(timeout, () => {
        timedOutHere = true
        endChild(child, killSignal)
        endHeldOutput(file, child, () => { outputHeld = true })
      })
    }
  }
}
