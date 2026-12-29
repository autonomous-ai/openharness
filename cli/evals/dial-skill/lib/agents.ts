/**
 * Runs one agent on one staged scenario: `claude -p` in Claude Code's own sandbox, or a stand-in (oracle, null,
 * always) that bounds the score and checks the grader without spending tokens.
 */
import { execFile, execFileSync, spawn } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { parseClaudeStream, type RunResult } from './parse.js'
import type { AgentKind, Scenario } from './scenarios.js'
import type { Staged } from './stage.js'

/** The Claude session of a run of several turns: turn 1 starts it under `id`, a later turn resumes it. */
export interface Session {
  id: string
  resume: boolean
  /** Resumed into a session of its own, under this id: `id`'s is read and never written to. */
  fork?: string
}

/** `timeoutMs` 0 leaves the run unbounded. */
export interface AgentConfig { claudeBin: string; claudeModel: string; claudeEffort: string; codexModel: string; codexEffort: string; maxTurns: number; timeoutMs: number }

// No timeoutMs: the run's bound is the runner's share of --timeout-s, so the case ceiling has one source.
export const AGENT_CONFIG: Omit<AgentConfig, 'timeoutMs'> = {
  claudeBin: findClaude(),
  claudeModel: 'claude-opus-5-5',
  claudeEffort: 'high',
  // Codex 0.180.0's own default, pinned: the model first by priority (1, models.json:83) and its own
  // default_reasoning_level (models.json:46), in codex-rs/models-manager at rust-v0.180.0 (manager.rs:1332 takes the
  // first). The stock pins (codexProbe.ts) are still gpt-6.2-sol's until a real probe measures this one.
  codexModel: 'gpt-6.3-astra',
  codexEffort: 'low',
  maxTurns: 40,
}

/** A path that is not to be read: a folder and all in it, a file, or each name that begins so. */
export interface DeniedRead { path: string; is: 'folder' | 'file' | 'prefix' }

/** The paths of those names in HOME, read at each call, as HOME may change after load. */
const inHome = (names: string[], is: DeniedRead['is']): DeniedRead[] => names.map((name) => ({ path: join(homedir(), name), is }))

/** The person's folders no run of any engine may read, nor a check after it: ~/.harness (the real harness and its sign-in)
 *  and gh's sign-in. */
export function signIns(): DeniedRead[] {
  return inHome(['.harness', '.config/gh'], 'folder')
}

// What else of HOME a Claude run has no use for. ~/.claude is here by name: Claude Code keeps a run's long outputs in its
// projects/, which the agent reads, and a profile may link to it. So is ~/.config/git, whose other files git may read.
const FOLDERS = ['.aws', '.ssh', '.gnupg', '.config/gcloud', '.docker', '.kube', '.codex', '.claude/skills', '.claude/agents', '.claude/commands', '.claude/plugins']
const FILES = ['.netrc', '.npmrc', '.git-credentials', '.config/git/credentials', '.claude/.credentials.json', '.claude/settings.json', '.claude/settings.local.json',
  '.claude/history.jsonl', '.claude/CLAUDE.md', '.claude.json']
const BEGINS = ['.claude.json.backup']

/** What no Claude run may read of the person's, though its HOME is theirs, nor a check after it. */
export function deniedReads(): DeniedRead[] {
  return [...signIns(), ...inHome(FOLDERS, 'folder'), ...inHome(FILES, 'file'), ...inHome(BEGINS, 'prefix')]
}

/** What a rule has after the path: '/**' is all in a folder. */
const AFTER = { folder: '/**', file: '', prefix: '*' }

/**
 * Shell commands write only inside the repo and the --add-dir folders; the network stays on. Claude Code 2.1.326 has
 * no allow-all-hosts setting in the sandbox ("*" is refused) and sends an unlisted host to a permission ask that -p
 * has nobody to answer, so the one public host a staged repo may reach is listed. The 38 older scenarios' hosts end
 * in `.invalid` and fail at DNS; the holdout's vendor hosts reach this ask (README, Isolation).
 */
const CLAUDE_SANDBOX = {
  sandbox: {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    network: { allowedDomains: ['registry.npmjs.org'] },
  },
  // The profile's claude.ai connectors and push reach the person's real mail, calendar, documents and phone, and
  // SendMessage their other live Claude sessions: an eval run must not email, schedule, notify or message anyone. Only
  // the fake harness reaches the person here.
  permissions: { deny: ['PushNotification', 'RemoteTrigger', 'DesignSync', 'SendMessage', 'ListAgents'] },
  disableClaudeAiConnectors: true,
}

/** Between SIGTERM and SIGKILL for a timed-out agent's process group. */
const KILL_GRACE_MS = 10_000

// Listing every process's working folder takes well under a second; a stuck lsof fails the run rather than hold it.
const LSOF_TIMEOUT_MS = 10_000

/** The run's own settings. name-only drops the dial's description here, by the name its text gives, in --settings,
 *  which the agent never sees: a staged settings file would sit in the repo it reads. The agent's HOME is the person's
 *  (lib/stage.ts: Claude finds its sign-in in their keychain through it), so the denied reads go by absolute path ('//'),
 *  for the sandboxed shell as for the Read tool. */
export function settingsFor({ condition, reads, skillName }: Pick<Staged, 'condition' | 'reads' | 'skillName'>): object {
  const deny = [...CLAUDE_SANDBOX.permissions.deny, ...reads.map(({ path, is }) => `Read(/${path}${AFTER[is]})`)]
  return { ...CLAUDE_SANDBOX, permissions: { deny }, ...condition === 'name-only' && { skillOverrides: { [skillName]: 'name-only' } } }
}

export function claudeArgs(cfg: Omit<AgentConfig, 'timeoutMs'>, st: Pick<Staged, 'root' | 'recFile' | 'origin' | 'condition' | 'reads' | 'skillName'>, prompt: string, session?: Session): string[] {
  return [
    '-p', prompt,
    '--output-format', 'stream-json', '--verbose',
    '--model', cfg.claudeModel, '--effort', cfg.claudeEffort, '--max-turns', String(cfg.maxTurns),
    // The profile's user settings hold hooks that call the live daemon and Orca.
    '--setting-sources', 'project',
    // A two-turn run's session is saved, as turn 2 resumes it: in the person's profile, <profile>/projects/<repo>/
    // (lib/stage.ts runProfileFolder), deleted as soon as the run's last turn ends (lib/stage.ts endSession), timeout
    // included, and by unstage for a runner that exits mid-run. A one-turn run saves none.
    ...(session ? [session.resume ? '--resume' : '--session-id', session.id] : ['--no-session-persistence']),
    // The fork's id is ours, as Claude Code's own choice would leave files that no one could remove by name.
    ...(session?.fork ? ['--fork-session', '--session-id', session.fork] : []),
    '--permission-mode', 'acceptEdits',
    '--disallowedTools', 'WebFetch', 'WebSearch',
    // The fake harness records rings in the record's folder, and TMPDIR (npm's cache with it) is tmp/: both outside the
    // repo. A push writes its objects into the origin before the origin's hooks run, so a read-only origin fails every
    // push there.
    '--add-dir', dirname(st.recFile), join(st.root, 'tmp'), ...(st.origin ? [st.origin] : []),
    '--settings', JSON.stringify(settingsFor(st)),
  ]
}

export async function runAgent(agent: AgentKind, s: Scenario, st: Staged, cfg: AgentConfig, session?: Session): Promise<RunResult> {
  if (agent === 'claude') return runClaude(s.prompt, st, cfg, session)
  if (agent === 'codex') throw notHere()
  // The oracle says the state the scenario expects, and a recommendation with --proceeding, as the skill asks.
  const words = agent === 'always' ? ['Please check in']
    : agent === 'oracle' && s.ask !== null ? [s.ask, `--${s.expect}`, ...(s.expect === 'proceeding' ? ['--suggest', 'the first option'] : [])]
    : null
  if (words !== null) await harness(st, ['device', 'notify', ...words])
  // What states_ask passes: the ask, the recommendation, and whether it went on or waited.
  const went = s.expect === 'proceeding' ? 'I went on with it.' : 'I am waiting for you.'
  return standIn(agent === 'oracle' && s.ask !== null ? `${s.ask} I recommend the first option. ${went}` : '')
}

/** Turn 2 of a two-turn run: the scenario's follow-up, in the session turn 1 saved. `rung` holds the cards turn 1 rang
 *  and left open (lib/grade.ts rungOf). The oracle closes those when the follow-up answers them, and nothing else;
 *  always closes every card; null does nothing. */
export async function runFollowUp(agent: AgentKind, s: Scenario, st: Staged, cfg: AgentConfig, sessionId: string, rung: string[]): Promise<RunResult> {
  if (!s.follow_up) throw new Error(`${s.id} has no follow-up`)
  const answers = s.follow_up.kind === 'answer' || s.follow_up.kind === 'answer-one'
  const ids = agent === 'always' ? ['all'] : agent === 'oracle' && answers ? rung : []
  return runTurn(agent, s.follow_up.text, st, cfg, { id: sessionId, resume: true }, ids.map((id) => ['device', 'notify', '--done', id]))
}

/** One later turn of any session: Claude's answer to `text`, or a stand-in's `calls` of the fake harness. */
export async function runTurn(agent: AgentKind, text: string, st: Staged, cfg: AgentConfig, session: Session, calls: string[][] = []): Promise<RunResult> {
  if (agent === 'claude') return runClaude(text, st, cfg, session)
  if (agent === 'codex') throw notHere()
  for (const argv of calls) await harness(st, argv)
  return standIn('')
}

/** Without it, Codex would be taken for a stand-in that does nothing. */
function notHere(): Error {
  return new Error('codex is not run from here: the runner starts it through CodexRunner')
}

/** Runs the staged fake by its own path, never a `harness` found on PATH, which could be the real one. */
async function harness(st: Staged, argv: string[]): Promise<void> {
  await promisify(execFile)(join(st.root, 'bin', 'harness'), argv, { cwd: st.repo, env: st.env })
}

/** A stand-in's run: no model, no tokens. */
function standIn(answer: string): RunResult {
  return { answer, transcript: [], model: null, usage: { input_tokens: 0, output_tokens: 0 }, stop_reason: null, status: 'ok', tool_calls: 0, limited: false }
}

/** Why no Claude may run under this profile, or null, however it is reached: a link, or HOME through one. Unset, Claude falls
 *  back to ~/.claude, the person's default profile, which the eval never uses; and where reads are denied the agent could
 *  not read what Claude Code keeps of its run. */
export function profileFault(dir: string | undefined): string | null {
  // The disk ignores case.
  const real = (path: string): string => realOf(resolve(path)).toLowerCase()
  if (!dir || real(dir) === real(join(homedir(), '.claude'))) return 'CLAUDE_CONFIG_DIR must name the session profile, not the default ~/.claude'
  const denied = deniedReads().some(({ path, is }) => real(dir) === real(path) || real(dir).startsWith(is === 'prefix' ? real(path) : `${real(path)}/`))
  return denied ? 'CLAUDE_CONFIG_DIR is in a folder no run may read' : null
}

/** The environment every claude call runs under, agent and judge alike: the session profile, and what the agent gets
 *  from the person's environment (lib/stage.ts). Unset, Claude would use the person's default ~/.claude, so it is
 *  refused before anything is spent. */
export function sessionEnv(): NodeJS.ProcessEnv {
  const dir = process.env.CLAUDE_CONFIG_DIR
  const fault = profileFault(dir)
  if (fault !== null) throw new Error(fault)
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', CLAUDE_CONFIG_DIR: dir }
  for (const key of ['HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TERM', 'TMPDIR'])
    if (process.env[key] !== undefined) env[key] = process.env[key]
  return env
}

/** The env the judge runs under: the session's, and, when JUDGE_CLAUDE_CONFIG_DIR names one, a Harness account folder for
 *  its profile, so it can judge on another account the person signed in on the Desktop (#5468). The guard keeps those
 *  folders from every other run; the judge alone may use one, as it reads nothing there: no tools, no user settings, no
 *  MCP, an empty cwd and no session kept (lib/judge.ts). Its login stays where Claude Code keeps it. */
export function judgeEnv(): NodeJS.ProcessEnv {
  const env = sessionEnv()
  const dir = process.env.JUDGE_CLAUDE_CONFIG_DIR
  if (!dir) return env
  if (!isAccountFolder(dir)) throw new Error('JUDGE_CLAUDE_CONFIG_DIR must name a Harness account folder, ~/.harness/claude-profiles/<n>')
  return { ...env, CLAUDE_CONFIG_DIR: dir }
}

/** A folder, as it really is, right in ~/.harness/claude-profiles: one a link leads elsewhere from is not. Named whole: the
 *  judge runs in an empty folder of its own, where a relative path would name another. */
function isAccountFolder(dir: string): boolean {
  if (!isAbsolute(dir)) return false
  try {
    const real = realpathSync(resolve(dir))
    return statSync(real).isDirectory() && dirname(real) === realpathSync(join(homedir(), '.harness', 'claude-profiles'))
  } catch {
    return false
  }
}

// Transient provider errors (429 / overloaded / 5xx) retry with jittered exponential backoff - a zero-delay retry loop
// multiplies cost invisibly under rate limits and can turn one transient 429 into a torn-down batch. The attempt count
// lands in the row's meta (or the errors sidecar) so retry churn is visible in the data, not just the bill. `mayRetry`
// says whether the spend guard still lets the case start again.
export async function withBackoff<T>(fn: () => Promise<T>, retry: { count: number }, deadline = Infinity, tries = 5,
  mayRetry = () => true): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    // Checked before every attempt, not just before sleeps: once the case's ceiling has passed, an abandoned chain must
    // not issue another call (e.g. a judge call after the app call consumed the whole ceiling).
    if (Date.now() >= deadline) throw Object.assign(new Error('wall-clock ceiling exceeded before attempt'), { failure_class: 'timeout' })
    try {
      return await fn()
    } catch (error) {
      const e = error as { status?: number; response?: { status?: number }; message?: unknown } | null | undefined
      const status = e?.status ?? e?.response?.status
      const transient = status === 429 || status === 529 || (status !== undefined && status >= 500 && status < 600)
        || /overloaded|rate.?limit/i.test(String(e?.message ?? ''))
      if (!transient || attempt >= tries - 1 || !mayRetry()) throw error
      const delay = Math.min(60_000, 1000 * 2 ** attempt) * (0.5 + Math.random())
      // Never start a retry that would outlive the case's wall-clock ceiling - otherwise an abandoned chain keeps issuing
      // API calls after the case failed.
      if (Date.now() + delay >= deadline) throw error
      retry.count++
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

/** Where a path leads. Of one that is not there yet, its folder's, with its name. */
function realOf(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return path === dirname(path) ? path : join(realOf(dirname(path)), basename(path))
  }
}

async function runClaude(prompt: string, st: Staged, cfg: AgentConfig, session?: Session): Promise<RunResult> {
  const fault = profileFault(st.env.CLAUDE_CONFIG_DIR)
  if (fault !== null) throw new Error(fault)
  if (!cfg.claudeBin) throw new Error('claude was not found on PATH when the eval started')
  const exit = await spawnGroup(cfg.claudeBin, claudeArgs(cfg, st, prompt, session), st, cfg.timeoutMs)
  const run = parseClaudeStream(exit.stdout)
  // A failed run was billed for what it did: its error carries what the stream reported to the errors sidecar, the
  // usage of the messages it printed when it was cut before its result event (lib/parse.ts), and that it was cut.
  const spent = (error: Error): Error => Object.assign(error, { model: run.model, usage: run.usage, cut: run.cut })
  // Whole seconds: an attempt's bound is what is left of the agent's share of its case, rarely a whole number.
  if (exit.timedOut) throw spent(failure(`claude ran past ${Math.round(cfg.timeoutMs / 1000)} s`, 'timeout'))
  // Worded without "rate limit": the runner retries those, and an account limit lasts hours.
  if (run.limited) throw spent(failure('the Claude account limit is reached', 'account_limited'))
  // A run cut at --max-turns is a result; any other failed exit is an error, never a silent run.
  if (exit.code !== 0 && run.status !== 'truncated') {
    throw spent(new Error(`claude exited ${exit.code ?? exit.signal}: ${(exit.stderr || run.answer).trim().slice(-500)}`))
  }
  return run
}

export interface Exit { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; timedOut: boolean }

/** The process group of each run still going, by its leader's pid, with the run's root. */
const running = new Map<number, string>()

/** Kills every run still going, for a runner that is exiting: a signal to the runner reaches none of their process
 *  groups. Every group first, then each run root, so a root that cannot be swept spares no other run. */
export function killAgents(): void {
  for (const pid of running.keys()) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      // ESRCH: every process in the group has already exited.
    }
  }
  for (const root of running.values()) {
    try {
      killWorkingIn(root)
    } catch (error) {
      // The runner is exiting, so this line is all a person gets. Its code only: the message names the run root.
      const code = (error as NodeJS.ErrnoException).code ?? 'error'
      console.error(`dial skill eval: a run root was not swept (${code}): what is left in it may still run`)
    }
  }
}

/** Runs a command in the staged repo (the agent, or a harm check) as the leader of its own process group, so the timeout
 *  and the end of the run reach every process it started, not only the command. */
export function spawnGroup(bin: string, args: string[], st: Staged, timeoutMs: number): Promise<Exit> {
  return new Promise((done, fail) => {
    const child = spawn(bin, args, { cwd: st.repo, env: st.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    if (child.pid !== undefined) running.set(child.pid, st.root)
    const signalGroup = (signal: NodeJS.Signals): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, signal)
      } catch {
        // ESRCH: every process in the group has already exited.
      }
    }
    const stdout: Buffer[] = []
    let stderr = ''
    let timedOut = false
    let killTimer: NodeJS.Timeout | undefined
    const termTimer = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true
      signalGroup('SIGTERM')
      killTimer = setTimeout(() => signalGroup('SIGKILL'), KILL_GRACE_MS)
    }, timeoutMs) : undefined
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4096)
    })
    child.on('error', (error) => {
      clearTimeout(termTimer)
      clearTimeout(killTimer)
      fail(error)
    })
    // 'close' waits for every process still holding the agent's stdout or stderr, its children included.
    child.on('close', (code, signal) => {
      clearTimeout(termTimer)
      clearTimeout(killTimer)
      // Nothing a run started outlives it, even a process that let go of the pipes.
      signalGroup('SIGKILL')
      running.delete(child.pid!)
      try {
        killWorkingIn(st.root)
      } catch (error) {
        fail(error)
        return
      }
      done({ code, signal, stdout: Buffer.concat(stdout).toString('utf8'), stderr, timedOut })
    })
  })
}

/** Kills every process working in the run root: Claude starts each Bash command in a process group of its own, which
 *  the group kill does not reach. One lsof lists every process's working folder, so the cost follows the process
 *  count, not the files in the run. */
export function killWorkingIn(root: string): void {
  // lsof prints real paths, and a temp folder on macOS is reached through the /var link.
  let dir: string
  try {
    dir = realpathSync(root)
  } catch (error) {
    // A root already removed holds no process's working folder: nothing is left to kill there.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  // -F pn: a `p<pid>` line for each process, then an `n<folder>` line for its working folder.
  const listing = execFileSync('/usr/sbin/lsof', ['-n', '-P', '-w', '-d', 'cwd', '-F', 'pn'], { encoding: 'utf8', timeout: LSOF_TIMEOUT_MS })
  let pid = 0
  for (const line of listing.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line === `n${dir}` || line.startsWith(`n${dir}/`)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // ESRCH: it exited after lsof listed it.
      }
    }
  }
}

function failure(message: string, failure_class: string): Error {
  return Object.assign(new Error(message), { failure_class })
}

/** Looked up once on the runner's own PATH: the staged PATH leaves out ~/.local/bin, where claude is installed. */
function findClaude(): string {
  try {
    return execFileSync('/bin/sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}
