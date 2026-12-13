/**
 * The end of a stack an end-to-end script started: its direct children, each in a process group of its own, then the
 * fixtures that recorded themselves under the run's root (`<root>/pids/<name>-<pid>`). A daemon starts a harness
 * viewer detached, in a group of its own, so stopping the daemon's group left the fixture's `viewer.mjs` running under
 * launchd after a passing share-harness-e2e run (#5011). Nothing else is signalled: a process the run cannot trace to
 * its root is only named, by the check that fails the run.
 *
 * A record is a Unix socket its fixture listens on, not a file with a pid in its name. A record outlives its fixture:
 * the restarted owner daemon's reaper ends the viewer before it (SIGTERM, then SIGKILL at once, dsh/shell.ts), and each
 * fake codex asked for its rate limits records itself and exits. By the teardown that pid may be any process of this
 * account. A listening socket closes with its process, whatever ended it, so only a record that still answers is
 * signalled, each signal right after it answered.
 *
 * POSIX only, as the scripts that use it are (tmux, negative pids): Windows has no process groups.
 */
import type { ChildProcess } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'

export interface TeardownOptions {
  /** How long a process has after its SIGTERM before its SIGKILL. */
  graceMs?: number
  /** How long the last check waits for every known pid to be gone. */
  settleMs?: number
  /**
   * Children in the caller's own process group, as execFile starts them, each ended by its pid alone: its pid leads
   * no group. An interrupt aborts a command still running, a browser check for minutes, and nothing else waited for
   * it to end (#5011).
   */
  commands?: readonly ChildProcess[]
}

/** A process this teardown ends, then checks for. */
interface Known { pid: number; label: string; group: boolean; gone: () => Promise<boolean> }

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const exited = (child: ChildProcess) => child.exitCode != null || child.signalCode != null

// A socket's path is at most 104 bytes on macOS, its NUL included (108 on Linux); 4194304 is Linux's largest pid.
const SUN_PATH = 103

/**
 * The code a fixture runs as it starts, in CommonJS or an ES module alike: it listens on its record,
 * `<pidsDir>/<name>-<pid>`, until it ends. A record already at that path is an earlier fixture's that had the same
 * pid, which has ended, so it is removed first, or the listen would fail.
 */
export function recordFixture(pidsDir: string, name: string): string {
  if (Buffer.byteLength(join(pidsDir, `${name}-4194304`)) > SUN_PATH) throw new Error(`A fixture's record under ${pidsDir} would pass a socket's ${SUN_PATH} bytes: use a shorter TMPDIR.`)
  const record = `${JSON.stringify(join(pidsDir, `${name}-`))} + process.pid`
  return `{ const record = ${record}; process.getBuiltinModule('node:fs').rmSync(record, { force: true }); process.getBuiltinModule('node:net').createServer(socket => socket.destroy()).listen(record).unref() }`
}

/**
 * Whether the fixture that recorded `record` still runs. A Unix socket's connect is accepted or refused by the kernel
 * at once, so it waits on nothing and needs no timeout.
 */
export function answers(record: string): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect(record)
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

/** SIGTERM, then SIGKILL once `graceMs` passed with it still there. */
async function stop({ pid, group, gone }: Known, graceMs: number): Promise<void> {
  const target = group ? -pid : pid
  if (await gone()) return
  try { process.kill(target, 'SIGTERM') } catch { return }
  const end = Date.now() + graceMs
  while (!await gone() && Date.now() < end) await delay(50)
  if (!await gone()) try { process.kill(target, 'SIGKILL') } catch { /* already gone */ }
}

/**
 * The fixtures recorded in `pidsDir`. Each is signalled alone, never as a group: only the process table could show
 * that one leads a group, and every fixture that records itself is one node process that starts nothing.
 */
function recorded(pidsDir: string): Known[] {
  let entries
  try { entries = readdirSync(pidsDir, { withFileTypes: true }) } catch { return [] }
  return entries.flatMap(entry => {
    const pid = Number(/^[\w.]+-(\d+)$/.exec(entry.name)?.[1])
    const record = join(pidsDir, entry.name)
    // > 1: pid 1 is init, and kill(-1) every process this account owns.
    return entry.isSocket() && Number.isSafeInteger(pid) && pid > 1
      ? [{ pid, label: entry.name, group: false, gone: async () => !await answers(record) }] : []
  })
}

/**
 * Stop `children` by their groups and `options.commands` by their pids, then the fixtures recorded in `pidsDir` that still answer, then check that none of
 * them is left. Throws, naming each one still there.
 */
export async function teardownStack(children: readonly ChildProcess[], pidsDir: string, options: TeardownOptions = {}): Promise<void> {
  const graceMs = options.graceMs ?? 5_000
  const own = (child: ChildProcess, label: string, group: boolean): Known[] => child.pid
    ? [{ pid: child.pid, label, group, gone: async () => exited(child) || !alive(child.pid!) }] : []
  const known: Known[] = [...[...children].reverse().flatMap(child => own(child, 'child', true)),
    ...(options.commands ?? []).flatMap(command => own(command, 'command', false))]
  await Promise.all(known.map(each => stop(each, graceMs)))
  // After the children: a daemon still running could start a viewer after the folder was read.
  const fixtures = recorded(pidsDir)
  await Promise.all(fixtures.map(each => stop(each, graceMs)))
  known.push(...fixtures)
  const end = Date.now() + (options.settleMs ?? 2_000)
  const still = async (list: Known[]) => (await Promise.all(list.map(async each => await each.gone() ? [] : [each]))).flat()
  let left = await still(known)
  while (left.length && Date.now() < end) { await delay(50); left = await still(left) }
  if (left.length) throw new Error(`Left running after teardown: ${left.map(each => `pid ${each.pid} (${each.label})`).join(', ')}`)
}
