/**
 * Puts the dial's words in a Codex thread's queue with `codex queue`: Codex runs them as the thread's next turn when it is
 * free, and they never touch its terminal, where a `y` or an Enter could answer an approval. The thread id came from a
 * hook and the text from the dial, so both are checked here, and `codex` runs with no shell: the text is one argument,
 * never a command line. Codex's output is dropped: its own error text names the thread and the home. A failure's reason
 * travels in the result, for the one line the observed source writes; this file logs two lines alone, below.
 *
 * No signal of Harness's ends a `codex queue`: Codex renews a login that is due before it queues. No real login has been
 * seen lost by any of this. So it is started by lib/engineProcess.ts, and one that is past its 10 s goes on. Its caller is
 * told `timeout` then, as what became of the words is unknown, and its thread stays busy until it has ended: nothing
 * spoken meanwhile is queued twice or overtakes them. One that is there 60 s after its start is named in the log, as is
 * its end, and with 4 of those no other is started. All of it is in memory: a restart forgets it, the process goes on.
 *
 * It runs the `codex` a launch would, under the environment a launch has: the daemon runs under launchd (or is started by
 * an app) and never read the person's shell profile, while a launch takes its PATH from the person's interactive shell.
 * The `codex` npm installs is `#!/usr/bin/env node`, and `env` exits 127 when no `node` is on PATH, which is the daemon's
 * normal case: every word a person spoke to Codex failed with exit 127
 * (docs/plans/2026-11-18-dial-chatgpt-pick-and-voice-design.md, cause 2). So the login shell's PATH is looked in first,
 * and the run's PATH puts it first too: the `node` it asks for comes from where `codex` came from.
 *
 * A session in the ChatGPT app runs the app's own Codex CLI, on macOS, when it is there: a native program of the app's
 * own version, which queues into the app's threads with no PATH, no node and no shell (the design's part B).
 *
 * On Windows there is no login shell to read: the daemon's PATH is the person's. The `codex` npm installs there is a
 * `.cmd` shim, which only cmd.exe runs and which would read the text again by its own rules, so the program it names is
 * started directly (lib/windows/program.ts); a shim it cannot carry out is never started. The ChatGPT app is the Store
 * package `OpenAI.Codex`, and it holds a Codex of its own, `app\resources\codex.exe`, which runs its threads
 * (docs/plans/2026-11-19-dial-windows-vm-notes.md `## Task 37`, section 2): a session in the app runs it, as on macOS,
 * and the `codex` on PATH only when the package has none. The package's folder is named for its version, so it is asked
 * of Windows (lib/windows/storePackage.ts), in the background, and the `codex` on PATH answers until it has. A signed-in
 * `codex queue` into a thread of the app, end to end, is not verified on Windows.
 */
import { delimiter, isAbsolute, join } from 'node:path'
import { binaryOnPath, resolveBinaryOnPath } from '../../lib/binaryOnPath.js'
import { engineBin } from '../../lib/engineBin.js'
import { startEngine, type EngineProcess } from '../../lib/engineProcess.js'
import { loginShellEnvironment, oneShotParentEnv, warmLoginShellEnvironment } from '../../lib/loginShellEnv.js'
import { awakeTimeout } from '../../lib/sleepAware.js'
import { storePackageLook, type StorePackageLook } from '../../lib/windows/storePackage.js'
import { MAX_TEXT } from './orca.js'
import { accountHome } from '../../config/harnessHome.js'

// `--thread` also takes a session's name: only a thread id may reach it.
export const CODEX_THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const QUEUE_TIMEOUT_MS = 10_000
/** Still running so long after its start, awake time after its 10 s, one is left. With MAX_LEFT of them every send is
 *  busy, so they do not add up with each word. */
const LEFT_MS = 60_000
const MAX_LEFT = 4
/** How long one look for codex holds. The dial's list asks can() for each queue-able Codex row on every 1 s tick while a
 *  dial is connected, and a walk of a 63-folder PATH took 0.24 to 0.36 ms with codex on it and 0.7 ms without (this Mac,
 *  2026-11-15). A look is at most two walks, the login shell's PATH then the daemon's, after the app's two places for a
 *  session in the ChatGPT app: one walk took 0.35 ms at the median, and an app session's look with no app CLI and no
 *  codex on two 63-folder PATHs 0.70 ms; with the app's CLI there, 0.016 ms (this Mac, 2026-11-18, 1,000 looks each).
 *  A codex installed or removed is seen within it, with no restart. */
const BINARY_LOOK_MS = 30_000

/** Where the ChatGPT app keeps its own Codex CLI, inside the app. */
const APP_CODEX = join('ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS', 'codex')
/** The ChatGPT app's Store package on Windows, and its own Codex CLI inside the package's folder. */
export const APP_PACKAGE = 'OpenAI.Codex'
const PACKAGE_CODEX = join('app', 'resources', 'codex.exe')

/** Why a send failed, as the log line names it: codex's exit code; 'no binary' when it is not there or nothing was
 *  started; 'refused' for a thread id, a text or a home the queue will not run. */
export type CodexQueueFailure = `exit ${number}` | 'no binary' | 'refused'
/** Which codex a send chose, as the log names it: the ChatGPT app's own, or the one a launch would run. */
export type CodexRan = 'app' | 'path'
export type CodexQueueResult =
  | { outcome: 'queued' | 'timeout' | 'busy' }
  // Refused before any codex was chosen.
  | { outcome: 'failed'; reason: 'refused' }
  | { outcome: 'failed'; reason: Exclude<CodexQueueFailure, 'refused'>; ran: CodexRan }
/** Past its deadline it still runs, and nothing ends it: what became of the words is not known. `ended` never rejects. */
export interface CodexRunning { pid: number | null; ended: Promise<unknown> }
/** Its exit code; 'not-started' when nothing was started; 'unknown' for every other ending, on Windows also a binary that
 *  could not start; at its deadline, the process itself. */
export type CodexRunEnd = number | 'not-started' | 'unknown' | CodexRunning

export interface CodexQueueDeps {
  /** [env] is the run's whole environment: `parentEnv()` already holds the daemon's. */
  run(file: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<CodexRunEnd>
  /** The Codex Harness launches, where it is; null when it is not there. */
  binary(): string | null
  /** The ChatGPT app's own Codex CLI, where it can run; null when it is not there. Asked on macOS and Windows. */
  appBinary(): string | null
  /** What a run starts from: the environment a launch has. */
  parentEnv(): NodeJS.ProcessEnv
  /** Starts the read of the login shell's environment. Never throws. */
  readLoginShell(): void
  platform: NodeJS.Platform
  cwd: string
}

/** [isApp]: the session is the ChatGPT app's. [home] is the CODEX_HOME the run has: one of Harness's own, whose
 *  config.toml codex loads. */
export interface CodexQueue {
  can(isApp: boolean): boolean
  send(threadId: string, text: string, isApp: boolean, home: string): Promise<CodexQueueResult>
}

/**
 * Where the ChatGPT app's own Codex CLI may be, in order: the app in /Applications, then in ~/Applications, or the
 * absolute path HARNESS_CODEX_APP_BIN names, alone. That is for the end-to-end tests, as HARNESS_ORCA_APP_BIN is
 * (devices/orcaHomes.ts): /Applications is the computer's, whatever the home, so their harness points it at a fake
 * (e2e/harness/daemon.ts) and a daemon under test never runs the developer's app. A relative one is never looked up.
 */
export function appCodexCandidates(named: string | undefined, home: string): string[] {
  if (named && isAbsolute(named)) return [named]
  return [join('/Applications', APP_CODEX), join(home, 'Applications', APP_CODEX)]
}

/** [look]: where the ChatGPT app's Store package is installed for this user, on Windows. */
export function codexQueueDeps(look: StorePackageLook = storePackageLook(APP_PACKAGE), start: typeof startEngine = startEngine): Omit<CodexQueueDeps, 'cwd'> {
  // The last look of each, on the monotonic clock: a wall clock set back would keep an old answer for as long.
  const looks = new Map<CodexRan, { at: number; path: string | null }>()
  const held = (which: CodexRan, look: () => string | null): string | null => {
    const now = performance.now()
    let last = looks.get(which)
    if (!last || now - last.at >= BINARY_LOOK_MS) looks.set(which, last = { at: now, path: look() })
    return last.path
  }
  // The app's codex in its package on Windows, in the folder the look keeps: a folder that is there is never asked for
  // again, codex.exe in it or not. Until the look has one, it is asked in the background.
  const packageCodex = (): string | null => {
    const folder = look.known()
    if (folder !== null) {
      const codex = join(folder, PACKAGE_CODEX)
      return binaryOnPath(codex) ? codex : null
    }
    // The look taken while it was asked found nothing: the next one is fresh.
    void look.ask().then((found) => { if (found !== null) looks.delete('app') })
    return null
  }
  const appLook = process.platform === 'win32'
    ? packageCodex
    : () => appCodexCandidates(process.env.HARNESS_CODEX_APP_BIN, accountHome()).find((path) => binaryOnPath(path)) ?? null
  return {
    run: async (file, args, { cwd, env, timeoutMs }) => {
      let codex: EngineProcess
      // Nothing is piped to codex: one that read its stdin would wait. It throws only with nothing started: no such
      // program, a batch file it does not start, an argument spawn refuses (a NUL).
      try { codex = start({ file, args, cwd, env, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }) } catch { return 'not-started' }
      const { pid, ended } = codex
      return new Promise((resolve) => {
        // It keeps this process until then: nothing of the engine's does.
        const deadline = setTimeout(() => resolve({ pid, ended }), timeoutMs)
        void ended.then((code) => {
          clearTimeout(deadline)
          // No pid: it never started (EMFILE). With one and no code, a signal ended it, maybe after it queued, or Windows'
          // small Node, which says as much of one it could not start: no definite failure.
          resolve(code ?? (pid === null ? 'not-started' : 'unknown'))
        })
      })
    },
    // As a launch finds it: CODEX_PATH, else codex, on the login shell's PATH, then on the daemon's. A CODEX_PATH that
    // names a path is that path in both looks, so one that is gone finds nothing, as a launch would. A path that went
    // since its look does not start: a definite failure, so today's route answers.
    binary: () => held('path', () => {
      const name = engineBin('codex')
      return resolveBinaryOnPath(name, { PATH: loginShellEnvironment().PATH }) ?? resolveBinaryOnPath(name)
    }),
    // A file there that cannot run is passed over: it would not start.
    appBinary: () => held('app', appLook),
    // PATH in the order codex was looked for. An empty segment is the folder the program runs in, the home folder, where
    // `env` would look for `node`: none is kept, from a side that has no PATH or from inside one, and with no segment
    // left there is no PATH, so the system's default is searched.
    parentEnv: () => ({
      ...oneShotParentEnv(),
      PATH: [loginShellEnvironment().PATH, process.env.PATH].flatMap((path) => (path ?? '').split(delimiter))
        .filter(Boolean).join(delimiter) || undefined,
    }),
    // A look taken before the read saw the daemon's PATH alone: it holds only until the read ends, and the app's with it,
    // so every look after the read is a fresh one. The read answers {} on every failure and never rejects.
    readLoginShell: () => { void warmLoginShellEnvironment().then(() => { looks.clear() }) },
    platform: process.platform,
  }
}

export function createCodexQueue(deps: CodexQueueDeps): CodexQueue {
  // Per thread, the words being queued: two transcripts queued at once could land out of order.
  const queueing = new Set<string>()
  const left = new Set<CodexRunning>()
  let loginShellAsked = false
  /** Holds the thread until [running] has ended, and says when it is left, and when one left has ended. */
  const holdUntilEnded = (threadId: string, running: CodexRunning): void => {
    const { pid, ended } = running
    const leaving = awakeTimeout(() => {
      left.add(running)
      console.log(`[device] codex queue left running · pid ${pid}`)
    }, LEFT_MS - QUEUE_TIMEOUT_MS, { tickMs: 1_000 })
    void ended.then(() => {
      leaving.cancel()
      queueing.delete(threadId)
      if (left.delete(running)) console.log(`[device] codex queue ended · pid ${pid}`)
    })
  }
  const choose = (isApp: boolean): { file: string; ran: CodexRan } | null => {
    // On first use, never at start: the interactive shell can take its 5 s, and a computer whose dial never meets a
    // Codex session never pays for it. Until it is read, the daemon's environment is used. Windows has none to read.
    if (!loginShellAsked && deps.platform !== 'win32') {
      loginShellAsked = true
      deps.readLoginShell()
    }
    // The ChatGPT app is macOS's and Windows'.
    const app = isApp && (deps.platform === 'darwin' || deps.platform === 'win32') ? deps.appBinary() : null
    if (app) return { file: app, ran: 'app' }
    const path = deps.binary()
    return path ? { file: path, ran: 'path' } : null
  }

  return {
    can: (isApp) => choose(isApp) !== null,
    async send(threadId, text, isApp, home) {
      // A relative home would be read from the folder codex runs in.
      if (!CODEX_THREAD.test(threadId) || text === '' || text.length > MAX_TEXT || text.includes('\0')
        || !isAbsolute(home) || home.includes('\0')) {
        return { outcome: 'failed', reason: 'refused' }
      }
      // Busy queues nothing: the dial asks again, never stacked behind.
      if (queueing.has(threadId) || left.size >= MAX_LEFT) return { outcome: 'busy' }
      const codex = choose(isApp)
      // The look for the other codex, the last one taken, found nothing.
      if (!codex) return { outcome: 'failed', reason: 'no binary', ran: 'path' }
      queueing.add(threadId)
      let end: CodexRunEnd | undefined
      try {
        // The home folder, so no project's .codex/ config is read. Joined to its flag: a text that starts with -- is
        // never read as a flag. One run a send: an app codex that fails is never followed by the other, so the words
        // never run twice.
        end = await deps.run(codex.file, ['queue', '--thread', threadId, `--message=${text}`],
          { cwd: deps.cwd, env: { ...deps.parentEnv(), CODEX_HOME: home }, timeoutMs: QUEUE_TIMEOUT_MS })
      } finally {
        if (typeof end === 'object') holdUntilEnded(threadId, end)
        else queueing.delete(threadId)
      }
      if (end === 0) return { outcome: 'queued' }
      if (typeof end === 'number') return { outcome: 'failed', reason: `exit ${end}`, ran: codex.ran }
      if (end === 'not-started') return { outcome: 'failed', reason: 'no binary', ran: codex.ran }
      // It may have queued, or may still: never a definite failure, so nothing is typed after it.
      return { outcome: 'timeout' }
    },
  }
}
