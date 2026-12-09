/**
 * The end of a stack an end-to-end script started: its direct children, each in a process group of its own, then the
 * fixtures that recorded their own pid under the run's root (`<root>/pids/<name>-<pid>`). A daemon starts a harness
 * viewer detached, in a group of its own, so stopping the daemon's group left the fixture's `viewer.mjs` running under
 * launchd after a passing share-harness-e2e run (#5011). Nothing else is signalled: a process the run cannot trace to
 * its root is only named, by the check that fails the run.
 *
 * POSIX only, as the scripts that use it are (tmux, negative pids): Windows has no process groups.
 */
import type { ChildProcess } from 'node:child_process'
import { readdirSync } from 'node:fs'

export interface TeardownOptions {
  /** How long a process has after its SIGTERM before its SIGKILL. */
  graceMs?: number
  /** How long the last check waits for every known pid to be gone. */
  settleMs?: number
}

/** A process this teardown ends, then checks for. */
interface Known { pid: number; label: string; group: boolean; gone: () => boolean }

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const exited = (child: ChildProcess) => child.exitCode != null || child.signalCode != null

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

/** SIGTERM, then SIGKILL once `graceMs` passed with it still there. */
async function stop({ pid, group, gone }: Known, graceMs: number): Promise<void> {
  const target = group ? -pid : pid
  if (gone()) return
  try { process.kill(target, 'SIGTERM') } catch { return }
  const end = Date.now() + graceMs
  while (!gone() && Date.now() < end) await delay(50)
  if (!gone()) try { process.kill(target, 'SIGKILL') } catch { /* already gone */ }
}

/**
 * The pids the run's fixtures recorded. Each is signalled alone, never as a group: only the process table could show
 * that one leads a group, and every fixture that records itself is one node process that starts nothing.
 */
function recorded(pidsDir: string): Known[] {
  let names: string[]
  try { names = readdirSync(pidsDir) } catch { return [] }
  return names.flatMap(name => {
    const pid = Number(/^[\w.]+-(\d+)$/.exec(name)?.[1])
    // > 1: pid 1 is init, and kill(-1) every process this account owns.
    return Number.isSafeInteger(pid) && pid > 1 ? [{ pid, label: name, group: false, gone: () => !alive(pid) }] : []
  })
}

/**
 * Stop `children` by their groups, then the pids recorded in `pidsDir`, then check that none of them is left. Throws,
 * naming each pid still alive.
 */
export async function teardownStack(children: readonly ChildProcess[], pidsDir: string, options: TeardownOptions = {}): Promise<void> {
  const graceMs = options.graceMs ?? 5_000
  const known: Known[] = [...children].reverse().flatMap(child => child.pid
    ? [{ pid: child.pid, label: 'child', group: true, gone: () => exited(child) || !alive(child.pid!) }] : [])
  await Promise.all(known.map(each => stop(each, graceMs)))
  // After the children: a daemon still running could start a viewer after the folder was read.
  const fixtures = recorded(pidsDir)
  await Promise.all(fixtures.map(each => stop(each, graceMs)))
  known.push(...fixtures)
  const end = Date.now() + (options.settleMs ?? 2_000)
  let left = known.filter(each => !each.gone())
  while (left.length && Date.now() < end) { await delay(50); left = left.filter(each => !each.gone()) }
  if (left.length) throw new Error(`Left running after teardown: ${left.map(each => `pid ${each.pid} (${each.label})`).join(', ')}`)
}
