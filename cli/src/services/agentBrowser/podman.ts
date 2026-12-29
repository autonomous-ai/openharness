/**
 * The one way the agent browser runs Podman: where it is, whether it can run a browser, and every call to it, each
 * with a timeout, started without a window (docs/windows-rules.md, rule 1) and ended with this process (lib/tied.ts).
 * Harness runs `podman` only, never `docker`.
 */
import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { oneShotParentEnv } from '../../lib/loginShellEnv.js'
import { resolveViaLoginShell } from '../../lib/tmuxOnPath.js'
import { ownProcessGroup } from '../../lib/windows/noWindow.js'
import { execFileTied, spawnTied, type TiedExecError } from '../../lib/tied.js'

/** Why Podman needs setup: it is not installed, it has no machine (macOS), or the person's machine won't start. */
export type SetupCause = 'no_podman' | 'no_machine' | 'wont_start'

export class PodmanError extends Error {
  /**
   * `output`: a call that exited with an error: all it printed, stdout then stderr. A build's RUN steps print to stdout.
   * `setupCause`: why, for `needs_setup`. Not `cause`, which is `Error.cause`, the chain `errorKind` walks.
   */
  constructor(readonly state: string, message: string, readonly output?: string, readonly setupCause?: SetupCause) {
    super(message)
    this.name = 'PodmanError'
  }

  /** The state as a log line's kind prints it (`errorKind`), as the apps read it (`agent_browser` replies). */
  get code(): string { return this.state.toUpperCase() }
}

export type Availability =
  | { state: 'ready' }
  | { state: 'stopped' }
  // ownMachine (cause wont_start): Podman is here and the person's machine would not start; setup makes Harness's own
  // beside it.
  | { state: 'needs_setup'; cause: SetupCause; ownMachine?: true }
  | { state: 'podman_old' }
  | { state: 'podman_memory' }

export interface Podman {
  path(): Promise<string | null>
  run(args: string[], opts?: { timeoutMs?: number; stdin?: string }): Promise<{ stdout: string; stderr: string }>
  /** Throws `needs_setup` until Podman has been found. */
  spawn(args: string[]): ChildProcess
  /**
   * Measured at most once a minute, and one measure in flight is shared by every caller. A start after a fix measures
   * again: `unlessReady` drops a settled answer other than ready, `always` any settled answer.
   */
  available(fresh?: 'always' | 'unlessReady'): Promise<Availability>
  /**
   * The macOS machine the browser runs in, for the commands that fix it: Harness's own when it runs on it, else the
   * default one of the last listing a measure read. Null on Linux, which runs none, before any listing, and for a name
   * that is not plain.
   */
  machineName(): string | null
  /** The platform it was made for, so what is said of a failure and the commands that fix it agree. */
  readonly platform: NodeJS.Platform
  startMachine(): Promise<void>
  memoryBytes(): Promise<number>
  /** The connection every call but `machine` runs on: null for the person's default one. */
  connection(): string | null
  /** From now on every call runs on that connection, and machine commands act on its machine. */
  useConnection(name: string): void
}

const RUN_TIMEOUT_MS = 30_000
const INFO_TIMEOUT_MS = 5_000
const MACHINE_START_TIMEOUT_MS = 10 * 60_000
const AVAILABLE_CACHE_MS = 60_000
// One browser is capped at 2 GiB, and Podman's VM needs room beside it.
const MIN_MEMORY_BYTES = 3 * 1024 ** 3
const MIN_VERSION: readonly [number, number] = [4, 6]
const MiB = 1024 ** 2
// Enough of Podman's complaint to act on, never a whole build log.
const MESSAGE_LIMIT = 2_000
// A machine's name goes into the commands an agent is given to paste into a shell (#5080): only a plain name, which
// a shell passes as one word and Podman never reads as a flag.
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
// An image build prints a line per package it installs, megabytes of it. A call that prints more than this on stdout or
// on stderr is ended, and fails saying so.
export const OUTPUT_LIMIT = 64 * MiB
// `cat | podman …` with podman ($0 "$@") ended by the shell when a timeout ends the shell, never left running. In the
// background so the trap runs at once; stdin is kept on fd 3, since a background list's own stdin is /dev/null. The
// trap is set first and `ended` looked at once podman is started, so a timeout before then still ends it. The shell
// exits only after waiting for both (`wait` again after the trap): a run that failed on its timeout left podman
// unreaped behind it, and a spec's teardown deleted the fake's folder under it (CI, 2026-11-10). The tie's SIGTERM
// (lib/tied.ts) reaches this shell too, and its trap ends podman.
const STDIN_RELAY = `trap 'ended=1; kill $! 2>/dev/null' TERM; exec 3<&0; cat <&3 | "$0" "$@" 3<&- & [ -z "$ended" ] || kill $!; wait $!; s=$?; until wait; do :; done; exit $s`

/**
 * Where Podman's own installers put it, for a daemon whose login shell does not have it on PATH yet. Exported for the
 * e2e, which refuses to run where a real Podman sits at one of them: its daemon would fall back to that Podman.
 */
export function installedPaths(platform: NodeJS.Platform): string[] {
  return platform === 'darwin' ? ['/opt/podman/bin/podman'] : []
}

function parsed<T>(stdout: string, command: string): T {
  try { return JSON.parse(stdout) as T } catch { throw new PodmanError('podman_failed', `podman ${command} did not answer in JSON`) }
}

const plain = (name: unknown): string | null => (typeof name === 'string' && PLAIN_NAME.test(name) ? name : null)

// Name as Podman wrote it: checked to be plain only where it is given out (`machineName`).
interface Listing { Name?: unknown; Running?: boolean; Default?: boolean }

/** A settled answer is kept by its state, a measure that threw as `rejected`; none while it is measured. */
interface Measured { at: number; answer: Promise<Availability>; settled?: Availability['state'] | 'rejected' }

function versionAtLeast(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(part => Number.parseInt(part, 10))
  return major > MIN_VERSION[0] || (major === MIN_VERSION[0] && minor >= MIN_VERSION[1])
}

export function createPodman(deps: {
  resolve?: (cmd: string) => Promise<string | null>
  exists?: (path: string) => boolean
  platform?: NodeJS.Platform
  now?: () => number
  /** Bytes, for stdout and for stderr each. */
  outputLimit?: number
} = {}): Podman {
  const resolve = deps.resolve ?? resolveViaLoginShell
  const exists = deps.exists ?? existsSync
  const platform = deps.platform ?? process.platform
  const now = deps.now ?? Date.now
  const outputLimit = deps.outputLimit ?? OUTPUT_LIMIT
  // Kept once found; looked for again while missing, since setup may have just installed it.
  let found: string | null = null
  let cached: Measured | null = null
  let connection: string | null = null
  // The name of the person's default machine (or their only one) in the last listing a measure read.
  let listedName: unknown = null
  // The person's machine failed to start. Kept in memory only: after a daemon restart one more start is tried.
  let wontStart = false
  /** A machine command's own argument: Harness's machine by name, or none for the person's default machine. */
  const machine = () => (connection ? [connection] : [])
  // Machine commands act on a machine by name and run on the host, never through a connection.
  const onConnection = (args: string[]) => (connection && args[0] !== 'machine' ? ['--connection', connection, ...args] : args)

  const notInstalled = () => new PodmanError('needs_setup', 'Podman is not installed', undefined, 'no_podman')

  async function path(): Promise<string | null> {
    found ??= (await resolve('podman')) ?? installedPaths(platform).find(candidate => exists(candidate)) ?? null
    return found
  }

  async function run(args: string[], opts: { timeoutMs?: number; stdin?: string } = {}): Promise<{ stdout: string; stderr: string }> {
    const file = await path()
    if (!file) throw notInstalled()
    const timeoutMs = opts.timeoutMs ?? RUN_TIMEOUT_MS
    // Podman 4 reads `secret create … -` only from a real pipe (cmd/podman/secrets/create.go, v4.9.3: "if `-` is
    // used, data must be passed into stdin" unless stdin is os.ModeNamedPipe), and Node hands a child a socket on
    // macOS and Linux. `cat` relays the data into a pipe the shell makes. Windows' stdio is already a named pipe.
    const relay = opts.stdin !== undefined && platform !== 'win32'
    const [command, commandArgs] = relay ? ['/bin/sh', ['-c', STDIN_RELAY, file, ...onConnection(args)]] : [file, onConnection(args)]
    try {
      // The daemon was started by launchd or systemd, not a shell: the login shell's environment is what the
      // person's own `podman` sees (its machine connections, its helpers on PATH). In this process's group, as
      // under execFile, which never applied a group of its own.
      return await execFileTied(command, commandArgs,
        { env: oneShotParentEnv(), windowsHide: true, platform, timeout: timeoutMs, maxBuffer: outputLimit, input: opts.stdin })
    } catch (error) {
      const failed = error as TiedExecError
      if (failed.killed) {
        const why = failed.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? `printed more than ${outputLimit / MiB} MiB` : `timed out after ${timeoutMs} ms`
        throw new PodmanError('podman_failed', `podman ${args[0]} ${why}`)
      }
      throw new PodmanError('podman_failed', `podman ${args[0]} failed: ${failed.stderr.trim().slice(-MESSAGE_LIMIT)}`, `${failed.stdout.trimEnd()}\n${failed.stderr.trimEnd()}`.trim())
    }
  }

  async function readInfo(): Promise<{ version: string; memTotal: number }> {
    const { stdout } = await run(['info', '--format', 'json'], { timeoutMs: INFO_TIMEOUT_MS })
    const info = parsed<{ version?: { Version?: string }; host?: { memTotal?: number } }>(stdout, 'info')
    return { version: String(info.version?.Version ?? ''), memTotal: Number(info.host?.memTotal ?? 0) }
  }

  /** Podman's machines; the default one, or the only one, is the name `machineName` gives. */
  async function listMachines(): Promise<Listing[]> {
    const { stdout } = await run(['machine', 'list', '--format', 'json'])
    const listed = parsed<Listing[]>(stdout, 'machine list')
    const named = listed.find(listing => listing.Default === true) ?? (listed.length === 1 ? listed[0] : undefined)
    listedName = named?.Name ?? null
    return listed
  }

  async function measure(): Promise<Availability> {
    // Each measure names the machine its own listing found, or none: never one an earlier measure listed. Kept from a
    // measure Podman answered ready, the name went with a later failed listing or create, and its fix named a machine
    // that may no longer be the default (review, #5080).
    listedName = null
    if (!(await path())) return { state: 'needs_setup', cause: 'no_podman' }
    const info = await readInfo().catch(() => null)
    if (info) {
      if (!versionAtLeast(info.version)) return { state: 'podman_old' }
      if (info.memTotal >= MIN_MEMORY_BYTES) return { state: 'ready' }
      // Its fix names the machine to give more memory. The listing only names it: one that fails leaves the commands
      // naming none, Podman's default, and the answer stands. Harness's own machine is named by its connection.
      if (platform === 'darwin' && !connection) await listMachines().catch(() => undefined)
      return { state: 'podman_memory' }
    }
    // Only macOS runs Podman in a machine; on Linux an unanswered info is Podman itself down.
    if (platform === 'darwin') {
      const listed = await listMachines()
      const own = machine()[0]
      const machines = own ? listed.filter(listing => listing.Name === own) : listed
      // Podman is here and has no machine (or Harness's own is gone): setup's machine steps make one.
      if (machines.length === 0) return { state: 'needs_setup', cause: 'no_machine' }
      if (!machines.some(listing => listing.Running)) {
        return wontStart ? { state: 'needs_setup', cause: 'wont_start', ownMachine: true } : { state: 'stopped' }
      }
    }
    throw new PodmanError('podman_down', 'Podman is not running')
  }

  return {
    platform,
    path,
    run,
    spawn(args) {
      if (!found) throw notInstalled()
      // Tied to this process: a crash of it left its `podman events` running, one more per restart.
      return spawnTied(found, onConnection(args), { env: oneShotParentEnv(), ...ownProcessGroup(platform), platform })
    },
    available(fresh) {
      // After the agent gave Podman's machine more memory, the daemon answered podman_memory for up to 60 s more, from
      // before the fix (Mac Studio, 2026-12-10, #5080). A measure in flight is always shared.
      const dropped = cached?.settled !== undefined && (fresh === 'always' || (fresh === 'unlessReady' && cached.settled !== 'ready'))
      if (cached && now() - cached.at < AVAILABLE_CACHE_MS && !dropped) return cached.answer
      const measured: Measured = { at: now(), answer: measure() }
      // Registered before any caller's, so a caller that awaited the answer and asks again finds it settled.
      measured.answer.then(answer => { measured.settled = answer.state }, () => { measured.settled = 'rejected' })
      cached = measured
      return measured.answer
    },
    async startMachine() {
      cached = null
      try {
        await run(['machine', 'start', ...machine()], { timeoutMs: MACHINE_START_TIMEOUT_MS })
      } catch (error) {
        // Two browsers can find the machine stopped at once; the second start is then told it already runs.
        if (/already running/i.test((error as Error).message)) return
        if (connection) throw new PodmanError('podman_down', (error as Error).message)
        // Harness never repairs or removes the person's machine: setup makes one of its own instead.
        wontStart = true
        throw new PodmanError('needs_setup', (error as Error).message, undefined, 'wont_start')
      }
    },
    async memoryBytes() {
      try {
        return (await readInfo()).memTotal
      } catch (error) {
        if (platform !== 'darwin') throw error
        // A stopped machine answers no info: its size is in its own configuration, in MiB (measured in the spike).
        const { stdout } = await run(['machine', 'inspect', ...machine()])
        const [inspected] = parsed<Array<{ Resources?: { Memory?: number } }>>(stdout, 'machine inspect')
        return Number(inspected?.Resources?.Memory ?? 0) * MiB
      }
    },
    machineName: () => (platform === 'darwin' ? plain(connection ?? listedName) : null),
    connection: () => connection,
    useConnection(name) {
      connection = name
      cached = null
    },
  }
}
