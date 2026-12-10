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
 * Nothing of Harness's ends either one: Claude Code renews a login that is due while it answers, and Harness must not
 * be what cuts it. Claude Code 2.1.332, with a dummy login and a local stub, printed its answer at 0.1 s and went on
 * renewing, and a SIGKILL at 5 s cut a renewal of 8 s; no real login has been seen lost by this.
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
/** Runs `claude` or `codex` with [args] under [env]; injected by specs. */
export type EngineStatusRun = (engine: 'claude' | 'codex', args: readonly string[], env: NodeJS.ProcessEnv) => Promise<EngineStatus>

export interface EngineAccountDeps {
  home?: string
  env?: NodeJS.ProcessEnv
  run?: EngineStatusRun
  start?: typeof startEngine
  /** False: whether it is signed in only, without the session folders' scan (`lastUsedAt` null). The gateway's
   *  first-launch count asks this, once per installation (gateway/productUsage.ts). */
  lastUsed?: boolean
}

/** Not answered by then, it is unknown. */
const ANSWER_MS = 5_000
/** Past this much output nothing is kept: no answer is so long. */
const MAX_OUTPUT_BYTES = 64 * 1024
/** Still running so long after its caller was told, a status command is left. */
const LEFT_MS = 60_000
const MAX_UNFINISHED = 4

/** How many of each engine's status commands still run, hung ones among them. */
const unfinished = { claude: 0, codex: 0 }

const mtime = (path: string) => stat(path).then(info => info.mtimeMs, () => null)
const readJson = (path: string) => readFile(path).then(bytes => JSON.parse(settingsText(bytes)) as Record<string, unknown>).catch(() => null)

/**
 * The engine's own CLI, found on [env]'s PATH (or its *_PATH override) and started by lib/engineProcess.ts: it gets no
 * signal, and ends by itself. Claude Code goes on renewing after its answer, so that is taken as soon as it is whole, the
 * process still running; Codex's is its exit code. Then its end is only watched: one that stays is named in the log, and
 * with 4 of an engine still running an ask starts none.
 */
async function runEngineStatus(engine: 'claude' | 'codex', args: readonly string[], env: NodeJS.ProcessEnv, start = startEngine): Promise<EngineStatus> {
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
  let running = true, left = false
  let leaving: NodeJS.Timeout | undefined
  // At its exit, not its output's close: something it started may hold that.
  void ended.then(() => {
    running = false
    unfinished[engine]--
    clearTimeout(leaving)
    if (left) console.log(`[account] ${engine} status ended · pid ${pid}`)
  })
  const leave = () => {
    left = true
    console.log(`[account] ${engine} status left running · pid ${pid}`)
  }
  return new Promise(resolve => {
    let kept: Buffer[] = [], bytes = 0
    const keep = (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_OUTPUT_BYTES) { drop(); return }
      kept.push(chunk)
      if (engine === 'claude' && loggedInOf(output()) !== null) settle({ code: null, stdout: output() })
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
      if (running) leaving = setTimeout(leave, LEFT_MS).unref()
      resolve(answer)
    }
    // Nothing of the engine keeps this process from ending, and one that only asks must not end before its answer.
    const unanswered = setTimeout(() => settle(null), ANSWER_MS)
    stdout.on('data', keep)
    // Only once its output is read, so an answer printed just before it exits still counts.
    child.once('close', () => { void ended.then(code => settle(code === null ? null : { code, stdout: output() })) })
  })
}

/** What Claude Code's [output] says of its sign-in: null when it is not the whole of its JSON, or does not say. */
function loggedInOf(output: string): boolean | null {
  try {
    const { loggedIn } = JSON.parse(output) as { loggedIn?: unknown }
    return typeof loggedIn === 'boolean' ? loggedIn : null
  } catch {
    return null
  }
}

/** What Claude Code or Codex itself says of its sign-in under [env]: true, false, or null when it cannot say. */
async function cliSignedIn(engine: 'claude' | 'codex', env: NodeJS.ProcessEnv, { start, run = (...ask) => runEngineStatus(...ask, start) }: EngineAccountDeps): Promise<boolean | null> {
  if (engine === 'codex') {
    const status = await run('codex', ['login', 'status'], env)
    return status ? status.code === 0 : null
  }
  const status = await run('claude', ['auth', 'status', '--json'], env)
  return loggedInOf(status?.stdout ?? '')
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

const CLAUDE_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']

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

/** Claude Code and Codex only; every other engine answers unknown. */
export async function engineAccount(engine: AgentEngine, deps: EngineAccountDeps = {}): Promise<EngineAccount> {
  const home = deps.home ?? accountHome()
  // A daemon the app or launchd started never read the person's shell profile: a key or a config
  // folder exported in ~/.zshrc is seen through the login shell's environment, captured once per
  // process (loginShellEnv.ts), with the daemon's own on top.
  const env = deps.env ?? { ...await warmLoginShellEnvironment(), ...process.env }
  // A model API saved on this computer (Models ▸ APIs) serves Claude Code without a
  // subscription, so the machine can run Claude Code on it (headless run, 2026-11-03: a working OpenRouter key saved,
  // and the account read "not signed in").
  const savedApi = await savedBearerApi(homePath(env.ADAPTER_DATA_DIR ?? '', home) || join(harnessPath('cli', home), 'data'))
  if (engine === 'claude') {
    const dir = env.CLAUDE_CONFIG_DIR || join(home, '.claude')
    const lastUsedAt = deps.lastUsed === false ? null : await newestChild(join(dir, 'projects'))
    if (CLAUDE_ENV.some(name => Boolean(env[name]))) return { signedIn: true, lastUsedAt }
    if (savedApi) return { signedIn: true, lastUsedAt }
    if (typeof (await readJson(join(dir, 'settings.json')))?.apiKeyHelper === 'string') return { signedIn: true, lastUsedAt }
    return { signedIn: await cliSignedIn('claude', env, deps), lastUsedAt }
  }
  if (engine === 'codex') {
    const dir = env.CODEX_HOME || join(home, '.codex')
    const lastUsedAt = deps.lastUsed === false ? null : await newestDay(join(dir, 'sessions'))
    if (env.OPENAI_API_KEY) return { signedIn: true, lastUsedAt }
    return { signedIn: await cliSignedIn('codex', env, deps), lastUsedAt }
  }
  return { signedIn: null, lastUsedAt: null }
}
