/**
 * Is this machine's Claude Code or Codex signed in, and when was it last used?
 *
 * The New Harness box opened on OpenCode for everyone, so a person who installed Harness to run
 * the Claude Code or Codex they already pay for started their first harness on a free model they
 * never chose (fresh macOS VM, 2026-10-08). With these two answers the box can open on the agent
 * the person already uses.
 *
 * Harness never reads a Claude or ChatGPT login (anh Dee, 2026-11-07; loginReads.spec.ts): the CLI that
 * owns the login says whether it is signed in, `claude auth status --json` (its `loggedIn`) and `codex
 * login status` (exit 0 when signed in), under the caller's environment, CLAUDE_CONFIG_DIR and CODEX_HOME
 * included. A CLI that is not there, does not answer in time or answers what this cannot read answers
 * null, unknown, rather than "signed out". Their output is never logged: it can name the account.
 *
 * Nothing of Harness's ends Claude Code's: it renews a login that is due while it answers, and Harness must not be what
 * cuts it. Claude Code 2.1.332, with a dummy login and a local stub, printed its answer at 0.1 s and went on renewing, and
 * a SIGKILL at 5 s cut a renewal of 8 s; no real login has been seen lost by this. Codex's is ended once it has hung a
 * minute past its answer, as `codex login status` only reads its login (`runEngineStatus`).
 *
 * "Last used" is the newest session folder the engine itself made: Claude Code's project folders
 * under `projects/`, and Codex's `sessions/YYYY/MM/DD` day folder. A file the engine rewrites on
 * every launch (`~/.claude.json`, which Harness's own folder trust writes too) would not say which
 * engine the person works in.
 */
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { homePath } from '../config/envFields.js'
import { harnessPath } from '../config/harnessHome.js'
import { accountHome } from './accountHome.js'
import type { AgentEngine } from '../engines/types.js'
import { engineBin } from './engineBin.js'
import { shellPathSoon, withEnginePath } from './enginePath.js'
import { startEngine, type EngineProcess } from './engineProcess.js'
import { warmLoginShellEnvironment } from './loginShellEnv.js'
import { settingsText } from './settingsText.js'

export interface EngineAccount {
  /** True when the engine says it is signed in; false when it says it is not; null when this machine cannot say. */
  readonly signedIn: boolean | null
  /** Milliseconds since the epoch of the engine's latest session activity, or null. */
  readonly lastUsedAt: number | null
}

/** What a status command answered: what it printed, and its exit code, null while it still runs. Null: it could not start,
 *  a signal ended it, or it had not answered in time. */
type EngineStatus = { code: number | null; stdout: string } | null
/** Runs `claude` or `codex` with [args] under [env]; injected by specs. [statusEndedByHarness]: told if Harness ends the
 *  run past its bound, as `EngineAccountDeps` has it. */
export type EngineStatusRun = (engine: 'claude' | 'codex', args: readonly string[], env: NodeJS.ProcessEnv,
  statusEndedByHarness?: () => void) => Promise<EngineStatus>

export interface EngineAccountDeps {
  home?: string
  env?: NodeJS.ProcessEnv
  run?: EngineStatusRun
  start?: typeof startEngine
  /** False: whether it is signed in only, without the session folders' scan (`lastUsedAt` null). The gateway's
   *  first-launch count asks this, once per installation (gateway/productUsage.ts). */
  lastUsed?: boolean
  /** Told once for each status run of this ask's that Harness ended past its bound, as it ends: Codex's alone. Its caller
   *  counts it (`account_status_codex_ended_by_harness`), with nothing of the run. */
  statusEndedByHarness?: () => void
}

/** Not answered by then, it is unknown. */
const ANSWER_MS = 5_000
/** Past this much output nothing is kept: no answer is so long. */
const MAX_OUTPUT_BYTES = 64 * 1024
/** Still running so long after its caller was told, a status command is left, or Codex's ended. */
const LEFT_MS = 60_000
/** How long a Codex status run has after its TERM before its KILL. */
const KILL_AFTER_MS = 5_000
const MAX_UNFINISHED = 4

/** How many of each engine's status commands still run, hung ones among them. */
const unfinished = { claude: 0, codex: 0 }

const mtime = (path: string) => stat(path).then(info => info.mtimeMs, () => null)
const readJson = (path: string) => readFile(path).then(bytes => JSON.parse(settingsText(bytes)) as Record<string, unknown>).catch(() => null)

/**
 * The engine's own CLI, found on [env]'s PATH (or its *_PATH override) and started by lib/engineProcess.ts. Claude Code
 * goes on renewing after its answer, so that is taken as soon as it is whole, the process still running; Codex's is its
 * exit code. Then its end is watched: Claude Code's gets no signal, and one that stays is named in the log; Codex's still
 * running a minute after its answer is ended. With 4 of an engine still running an ask starts none.
 */
async function runEngineStatus(engine: 'claude' | 'codex', args: readonly string[], env: NodeJS.ProcessEnv, start = startEngine,
  statusEndedByHarness?: () => void): Promise<EngineStatus> {
  if (unfinished[engine] >= MAX_UNFINISHED) return null
  let started: EngineProcess
  try {
    started = start({ file: engineBin(engine), args, env, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
  } catch {
    return null
  }
  const { child, pid, ended } = started
  const { stdout } = child
  // Out of fds, nothing started.
  if (!stdout) return ended.then(() => null)

  unfinished[engine]++
  let running = true, left = false, ending = false
  let leaving: NodeJS.Timeout | undefined
  // At its exit, not its output's close: something it started may hold that.
  void ended.then(() => {
    running = false
    unfinished[engine]--
    clearTimeout(leaving)
    if (left) console.log(`[account] ${engine} status ended · pid ${pid}`)
    else if (ending) {
      console.log(`[account] ${engine} status ended by Harness · pid ${pid}`)
      statusEndedByHarness?.()
    }
  })
  const leave = () => {
    left = true
    console.log(`[account] ${engine} status left running · pid ${pid}`)
  }
  /** Its session's group, which startEngine made for it alone, or on Windows the runner, whose job ends the engine with it.
   *  Only while it runs: once its exit is seen, its pid may be another process's. One gone already counts as ended; false
   *  when it may not be signalled. */
  const signal = (name: NodeJS.Signals): boolean => {
    try {
      if (running && pid !== null) process.kill(process.platform === 'win32' ? pid : -pid, name)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH'
    }
  }
  // Four `codex login status` that never ended held every place for good, and each ask after them was unknown until a
  // restart (#5995): Codex waits with no deadline on a keyring or keychain prompt no one answers. Unlike Claude Code's, it
  // can be ended: by Codex's own source (rust-v0.177.4, cli/src/login.rs) it only loads the config and the login and prints
  // a line, and saves no renewal and takes no lock, so ending it cuts no write. Only its own group is signalled, which holds
  // nothing but this run and what it started: a sign-in, `codex login`, is started apart (lib/engineSignIn.ts) and is never
  // in it.
  const end = () => {
    if (!signal('SIGTERM')) return leave()
    ending = true
    // A group that took the TERM takes the KILL.
    leaving = setTimeout(() => signal('SIGKILL'), KILL_AFTER_MS).unref()
  }
  return new Promise(resolve => {
    let kept: Buffer[] = [], bytes = 0
    const keep = (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_OUTPUT_BYTES) { drop(); return }
      kept.push(chunk)
      if (engine === 'claude' && claudeStatusOf(output())) settle({ code: null, stdout: output() })
    }
    // Together, as a chunk can end inside a character.
    const output = () => Buffer.concat(kept).toString()
    // Whatever it still prints is read: a full pipe would hold its end.
    const drop = () => {
      kept = []
      stdout.off('data', keep).resume()
    }
    const settle = (answer: EngineStatus) => {
      clearTimeout(unanswered)
      drop()
      if (running) leaving = setTimeout(engine === 'codex' ? end : leave, LEFT_MS).unref()
      resolve(answer)
    }
    // Nothing of the engine keeps this process from ending, and one that only asks must not end before its answer.
    const unanswered = setTimeout(() => settle(null), ANSWER_MS)
    stdout.on('data', keep)
    // Only once its output is read, so an answer printed just before it exits still counts.
    child.once('close', () => { void ended.then(code => settle(code === null ? null : { code, stdout: output() })) })
  })
}

/** What Claude Code says of its sign-in. Each is null when it does not say. */
export interface ClaudeStatus {
  loggedIn: boolean
  authMethod: string | null
  email: string | null
  orgId: string | null
  orgName: string | null
  storedLoginOrganizationUuid: string | null
  subscriptionType: string | null
}

/** Claude Code's [output], by the fields named above alone: null when it is not the whole of its JSON, or does not say
 *  whether it is signed in. */
function claudeStatusOf(output: string): ClaudeStatus | null {
  try {
    const said = JSON.parse(output) as Record<string, unknown>
    if (typeof said.loggedIn !== 'boolean') return null
    const text = (name: keyof ClaudeStatus) => typeof said[name] === 'string' && said[name] ? said[name] : null
    return {
      loggedIn: said.loggedIn, authMethod: text('authMethod'), email: text('email'), orgId: text('orgId'), orgName: text('orgName'),
      storedLoginOrganizationUuid: text('storedLoginOrganizationUuid'), subscriptionType: text('subscriptionType'),
    }
  } catch {
    return null
  }
}

type StatusDeps = Pick<EngineAccountDeps, 'run' | 'start' | 'statusEndedByHarness'>

/** What Claude Code itself says of its sign-in under [env], or null when it cannot say. Never to be logged: it names the
 *  account. */
export async function claudeStatus(env: NodeJS.ProcessEnv, { start, run = (engine, args, under) => runEngineStatus(engine, args, under, start) }: StatusDeps = {}): Promise<ClaudeStatus | null> {
  return claudeStatusOf((await run('claude', ['auth', 'status', '--json'], env))?.stdout ?? '')
}

/** Whether Codex itself says it is signed in under [env], or null when it cannot say. */
export async function codexSignedIn(env: NodeJS.ProcessEnv,
  { start, statusEndedByHarness, run = (engine, args, under, ended) => runEngineStatus(engine, args, under, start, ended) }: StatusDeps = {}): Promise<boolean | null> {
  const status = await run('codex', ['login', 'status'], env, statusEndedByHarness)
  return status ? status.code === 0 : null
}

/** The newest mtime among `dir`'s subfolders (one level), or null. Stat'ed together: a heavy
 *  Claude Code user has thousands of project folders. */
async function newestChild(dir: string): Promise<number | null> {
  const entries = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory())
  const times = await Promise.all(entries.map(entry => mtime(join(dir, entry.name))))
  return times.reduce<number | null>((newest, at) => at !== null && (newest === null || at > newest) ? at : newest, null)
}

/** Codex's newest `sessions/YYYY/MM/DD` folder's mtime: the names sort as dates. */
async function newestDay(sessions: string): Promise<number | null> {
  let dir = sessions
  for (let depth = 0; depth < 3; depth++) {
    const names = (await readdir(dir, { withFileTypes: true }).catch(() => []))
      .filter(entry => entry.isDirectory() && /^\d+$/.test(entry.name))
      .map(entry => entry.name)
      .sort()
    const last = names.at(-1)
    if (!last) return depth === 0 ? null : mtime(dir)
    dir = join(dir, last)
  }
  return mtime(dir)
}

/** What signs Claude Code in by itself, with no login saved. */
const CLAUDE_SIGN_IN_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']

/**
 * What takes Claude Code off the subscription it is signed in to: a key, a token, another address or another service, in
 * its environment or in the `env` of its settings.json. Another address is no sign-in, and for the services after it
 * Claude Code is asked, so `engineAccount` takes none of them for one.
 */
export const CLAUDE_ENV = [...CLAUDE_SIGN_IN_ENV, 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_GATEWAY']

/**
 * Whether an API saved here (Models ▸ APIs) sends its key as `Authorization: Bearer`, by the store's own checked read
 * (./apiConnections.ts): a file that read refuses has none. The store, not the list a launch reads: a store from before
 * the list has none until models first reads it, and this answer did not wait for that.
 *
 * That read brings zod, loaded here only where an API was ever saved. The New dialog's probe asks this in the edge host
 * (services/engineProbe.ts), whose services share one process that otherwise holds none (leanEntry.spec.ts).
 */
async function savedBearerApi(dataDir: string): Promise<boolean> {
  if (!existsSync(join(dataDir, 'api-connections', 'connections.json'))) return false
  try {
    const { readApiConnectionStore } = await import('./apiConnections.js')
    return readApiConnectionStore(dataDir).connections.some((row) => row.authHeader.toLowerCase() === 'authorization' && row.authPrefix.toLowerCase() === 'bearer')
  } catch { return false }
}

/** A daemon the app or launchd started never read the person's shell profile: a key or a config folder exported in ~/.zshrc
 *  is seen through the login shell's environment, captured once per process (loginShellEnv.ts), with the daemon's own on
 *  top. The engine is found on that shell's PATH (enginePath.ts). */
async function ownEnvironment(): Promise<NodeJS.ProcessEnv> {
  const [shell] = await Promise.all([warmLoginShellEnvironment(), shellPathSoon()])
  return withEnginePath({ ...shell, ...process.env })
}

/** Claude Code and Codex only; every other engine answers unknown. */
export async function engineAccount(engine: AgentEngine, deps: EngineAccountDeps = {}): Promise<EngineAccount> {
  const home = deps.home ?? accountHome()
  const env = deps.env ?? await ownEnvironment()
  // A model API saved on this computer (Models ▸ APIs) serves Claude Code without a
  // subscription, so the machine can run Claude Code on it (headless run, 2026-11-03: a working OpenRouter key saved,
  // and the account read "not signed in").
  const savedApi = await savedBearerApi(homePath(env.ADAPTER_DATA_DIR ?? '', home) || join(harnessPath('cli', home), 'data'))
  if (engine === 'claude') {
    const dir = env.CLAUDE_CONFIG_DIR || join(home, '.claude')
    const lastUsedAt = deps.lastUsed === false ? null : await newestChild(join(dir, 'projects'))
    if (CLAUDE_SIGN_IN_ENV.some(name => Boolean(env[name]))) return { signedIn: true, lastUsedAt }
    if (savedApi) return { signedIn: true, lastUsedAt }
    if (typeof (await readJson(join(dir, 'settings.json')))?.apiKeyHelper === 'string') return { signedIn: true, lastUsedAt }
    return { signedIn: (await claudeStatus(env, deps))?.loggedIn ?? null, lastUsedAt }
  }
  if (engine === 'codex') {
    const dir = env.CODEX_HOME || join(home, '.codex')
    const lastUsedAt = deps.lastUsed === false ? null : await newestDay(join(dir, 'sessions'))
    if (env.OPENAI_API_KEY) return { signedIn: true, lastUsedAt }
    return { signedIn: await codexSignedIn(env, deps), lastUsedAt }
  }
  return { signedIn: null, lastUsedAt: null }
}
