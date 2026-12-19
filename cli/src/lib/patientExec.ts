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
 * read first. A child that really does not answer is killed after `timeout`, and the error says it
 * timed out, as Node's does (`killed`, `signal`).
 *
 * Node calls back only once every output pipe has closed, and another process holding a pipe's write end
 * keeps it open as long as that process lives: on Windows any child started at the same moment inherits it
 * (#5749). Past the deadline, once the child has exited, its output gets one turn of the loop to reach its
 * end, and a pipe still open then is closed on our side. The call fails as timed out with `outputHeld`, and
 * nothing it printed: what was read may not be all of it.
 */
import type { ChildProcess, ExecFileException } from 'node:child_process'
import { basename } from 'node:path'
import { execFileOffThread, offThreadExecActive } from './offThreadExec.js'

/** A timer this much later than its due time was held up: the loop did not run meanwhile. */
export const HELD_MS = 250
/** At most this many windows for one call, so a loop held again and again still ends the wait. */
export const MAX_WINDOWS = 4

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

/** The error a timed-out child is reported with, on either path: `tmuxBackend.ts` reads its shape. */
function timedOut(file: string, args: readonly string[], timeout: number, killSignal: NodeJS.Signals, outputHeld: boolean): ExecFileException {
  return Object.assign(new Error(`${file} did not answer within ${timeout} ms`), {
    killed: true, signal: killSignal, code: 'ETIMEDOUT', cmd: [file, ...args].join(' '), outputHeld,
  }) as ExecFileException
}

/** Logged by kind, once a call on either path: the command's name alone, never its arguments or output. */
export function reportOutputHeld(file: string): void {
  console.warn(`[probe] ${basename(file)}: output held open by another process`)
}

/**
 * Wrap a module's own `execFile` (passed in, so a test's mock of `child_process` still applies) as one
 * that takes the same arguments and calls back the same way, with the timeout above.
 */
export function patientExec(execFile: (...args: any[]) => unknown) {
  return (file: string, args: readonly string[], options: PatientExecOptions, done: ExecDone): void => {
    const { timeout = 0, killSignal = 'SIGTERM', ...rest } = options
    if (offThreadExecActive()) {
      // The worker's loop is not held when this one is: its own timeout is a real one, and an answer
      // waits in the port until this loop reads it (offThreadExec.ts). No deadline is armed here.
      execFileOffThread(file, args, { ...rest, timeout, killSignal }, (error, stdout, stderr, outcome) => {
        // As below: exit 0 is an answer even when the kill raced it.
        if (error && outcome?.timedOut) { done(timedOut(file, args, timeout, killSignal, outcome.outputHeld), stdout, stderr); return }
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
        reportOutputHeld(file)
        done(timedOut(file, args, timeout, killSignal, true), '', '')
        return
      }
      // Exit 0 is an answer even when the kill raced it: unlike Node's own timeout, this one never
      // throws the output away.
      if (error && timedOutHere) {
        done(timedOut(file, args, timeout, killSignal, false), stdout ?? '', stderr ?? '')
        return
      }
      done(error, stdout ?? '', stderr ?? '')
    }) as Partial<ChildProcess> | undefined
    // A child's exit and the end of its output are read in the same turn, so one turn later an output that has not ended
    // is held by another process. One that ended is whole: Node calls back with it once its pipe closes.
    const endHeldOutput = (): void => {
      setImmediate(() => {
        for (const output of [child?.stdout, child?.stderr]) {
          if (output && !output.readableEnded && !output.destroyed) { outputHeld = true; output.destroy() }
        }
      })
    }
    if (timeout > 0 && !finished) {
      cancel = patientDeadline(timeout, () => {
        timedOutHere = true
        child?.kill?.(killSignal)
        if (child?.exitCode === null && child.signalCode === null) child.once?.('exit', endHeldOutput)
        else endHeldOutput()
      })
    }
  }
}
