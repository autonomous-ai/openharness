/** Disposable one-shot processes used by device recaps and voice routing. */

import type { ChildProcess } from 'child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { chmod, copyFile, mkdtemp, readFile, readdir, rm, stat, unlink } from 'fs/promises'
import type { Socket } from 'net'
import { dirname, join } from 'path'
import { randomUUID } from 'crypto'
import { tmpdir, userInfo } from 'os'
import { env } from '../config/env.js'
import { findCursorTranscript } from '../engines/cursor/discovery.js'
import { cursorConfigDir, cursorDataDir } from '../engines/cursor/home.js'
import type { ProcessEngine } from '../engines/types.js'
import { ENGINE_CLI_COMMANDS, engineNearby, installedEngineBin, opencodeBinAsync } from './engineBin.js'
import { engineEnvironment, engineProgram, isShellUnread, shellPathSoon } from './enginePath.js'
import {
  DisposableOneShotPool,
  type ActiveEngineCounts,
  type DisposableWorker,
  type OneShotEngine,
} from './disposableOneShotPool.js'
import { startEngine, type EngineProcess } from './engineProcess.js'
import { oneShotParentEnv } from './loginShellEnv.js'
import { awakeTimeout, type AwakeTimeout } from './sleepAware.js'
import { scrubTerminalContext } from './terminalEnvironment.js'
// Every worker but Claude Code's and Codex's (RenewingWorker) is tied: each crash of its service left its warm workers,
// and what they started in their group, running on the person's computer, one more set per crash.
import { spawnTied } from './tied.js'
import { ownProcessGroup } from './windows/noWindow.js'
import { type Program, windowsProgram } from './windows/program.js'
import { accountHome } from './accountHome.js'

/**
 * What a one-shot worker of [engine] starts. On Windows `spawn` with no shell finds neither an npm `.cmd` nor a
 * `claude.exe` off PATH, so every one-shot engine failed there with ENOENT and the voice router never had a warm
 * worker: there the engine is found as the daemon finds it (engineNearby) and started through windowsProgram, and
 * [command] is not read. A failure has a kind: ENGINE_NOT_INSTALLED, or WindowsProgramRefused for a batch file Harness
 * does not run. Elsewhere [command] is found on the PATH of the person's shell too, and runs with it (lib/enginePath.ts):
 * one found nowhere is ENGINE_NOT_INSTALLED, or SHELL_NOT_READ while that shell says nothing.
 */
export function oneShotProgram(engine: ProcessEngine, command: () => string, args: readonly string[],
  options: { platform?: NodeJS.Platform; environment?: NodeJS.ProcessEnv; home?: string } = {}): Program {
  const { platform = process.platform, environment = process.env } = options
  const isWindows = platform === 'win32'
  const found = isWindows ? engineNearby(engine, options) : engineProgram(engine, environment, command())
  if (!found) {
    throw !isWindows && isShellUnread() ? Object.assign(new Error(`the shell was not read, and ${engine} not found`), { code: 'SHELL_NOT_READ' })
      : Object.assign(new Error(`${engine} is not installed on this computer`), { code: 'ENGINE_NOT_INSTALLED' })
  }
  if (!isWindows) return { file: found, args: [...args], env: engineEnvironment(found, environment) }
  return windowsProgram(found, args, { platform, environment })
}

function claudeBin(): string {
  return env.CLAUDE_PATH || 'claude'
}

function cursorBin(): string {
  // By its path: another program on the PATH has the name `agent` too.
  const bin = installedEngineBin('cursor')
  if (bin) return bin
  throw new Error('Cursor CLI command is ambiguous or unavailable; install cursor-agent or set CURSOR_PATH to its absolute path')
}

/**
 * Windows' own variables a program there needs: without SystemRoot it cannot open a socket, so Claude's warm worker
 * spawned but failed its first prompt; without TEMP or the profile folders it has no temp or settings folder. Not
 * startEnvironment's WINDOWS_ONLY: that names only what a start drops off Windows (on Windows a start keeps the whole
 * environment), and Claude's child is built from a short list, so the list names what it needs itself. The other
 * one-shots start from oneShotParentEnv, the whole daemon environment, so they have these already.
 */
const WINDOWS_SYSTEM_VARIABLES = [
  'SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
  'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME',
] as const

function windowsSystemEnv(): NodeJS.ProcessEnv {
  if (process.platform !== 'win32') return {}
  return Object.fromEntries(WINDOWS_SYSTEM_VARIABLES.flatMap((name) => process.env[name] ? [[name, process.env[name]]] : []))
}

function buildEnv(): NodeJS.ProcessEnv {
  return {
    ...windowsSystemEnv(),
    PATH: process.env.PATH || '',
    HOME: process.env.HOME || accountHome(),
    USER: process.env.USER || userInfo().username,
    LOGNAME: process.env.LOGNAME || process.env.USER || userInfo().username,
    TMPDIR: tmpdir(),
    LANG: process.env.LANG || 'en_US.UTF-8',
    TERM: process.env.TERM || 'xterm-256color',
    NODE_ENV: process.env.NODE_ENV || 'production',
    ...(process.env.ANTHROPIC_BASE_URL && { ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL }),
    ...(process.env.ANTHROPIC_AUTH_TOKEN && { ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN }),
  }
}

export interface OneShotOptions {
  prompt: string
  model?: string
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | 'ultracode'
  /** The collection agent's own Codex login profile, when it has one. */
  codexHome?: string
  cwd: string
  timeoutMs?: number
  signal?: AbortSignal
}

type OneShotResult = { text: string; sessionId: string | null }

function abortError(engine: OneShotEngine): Error {
  return Object.assign(new Error(`${engine} one-shot aborted`), { name: 'AbortError' })
}

/** A one-shot that gave no answer: what failed (`exited 3`, `timed out after 20000ms`, `error result`) and
 *  how much stderr, where it is read, never its text. The engine's stderr and its error result can echo the
 *  prompt (what the person said, their agents' names), and this error reaches logs. */
function oneShotFailure(engine: string, failure: string, stderr?: string): Error {
  const message = `${engine} one-shot ${failure}`
  if (stderr === undefined) return Object.assign(new Error(message), { failure })
  const stderrBytes = Buffer.byteLength(stderr)
  return Object.assign(new Error(`${message} · stderr=${stderrBytes}B`), { failure, stderrBytes })
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals = 'SIGKILL'): void {
  if (child.pid == null || child.exitCode != null) return
  try { process.kill(-child.pid, signal) } catch {
    try { child.kill(signal) } catch { /* already gone */ }
  }
}

export async function cleanupCursorOneShotSession(sessionId: string): Promise<void> {
  const transcript = await findCursorTranscript(cursorDataDir(), sessionId)
  if (transcript) await rm(dirname(transcript), { recursive: true, force: true }).catch(() => {})

  const chatsRoot = join(cursorConfigDir(), 'chats')
  const workspaces = await readdir(chatsRoot, { withFileTypes: true }).catch(() => [])
  await Promise.all(workspaces
    .filter((entry) => entry.isDirectory())
    .map((entry) => rm(join(chatsRoot, entry.name, sessionId), { recursive: true, force: true }).catch(() => {})))
}

abstract class ProcessWorker implements DisposableWorker<OneShotOptions, OneShotResult> {
  readonly createdAt = Date.now()
  protected assigned = false
  protected readonly child: ChildProcess
  private readonly exitListeners = new Set<() => void>()
  private readonly spawned: Promise<void>

  abstract readonly engine: OneShotEngine
  abstract run(options: OneShotOptions): Promise<OneShotResult>

  constructor(child: ChildProcess) {
    this.child = child
    this.spawned = new Promise((resolve, reject) => {
      child.once('spawn', () => resolve())
      child.once('error', reject)
    })
    child.once('close', () => {
      for (const listener of this.exitListeners) listener()
      this.exitListeners.clear()
    })
  }

  ready(): Promise<this> {
    return this.spawned.then(() => this)
  }

  isAlive(): boolean {
    return this.child.exitCode == null && !this.child.killed
  }

  onExit(listener: () => void): void {
    this.exitListeners.add(listener)
  }

  dispose(): void {
    killGroup(this.child)
  }
}

type RenewingEngine = 'claude' | 'codex'

/** How long a Claude Code with no prompt keeps its input from its start, where it renews: closed there, it has about 3.4 s
 *  left for it. Closed at 30 s, a renewal of 8 s was saved. */
const RENEW_MS = 30_000
/** One that answered ends in milliseconds, and one dropped warm with its input closed once a renewal under way is over: still
 *  running so long after, it counts as abandoned. */
const ENDS_MS = 10_000
/** Still running so long after its input was closed, where a turn of a few words takes seconds, it is named in the log. */
const LEFT_MS = 60_000

/** Those no one waits for any more that still run: while an engine has one, none of it starts. */
const abandoned = new Set<RenewingWorker>()

/** Throws when there is nothing to start, and while one of [engine] is abandoned: no caller tells the two apart. */
function startOneShot(engine: RenewingEngine, command: () => string, args: readonly string[],
  { cwd, env: processEnv, stdout }: { cwd: string; env: NodeJS.ProcessEnv; stdout: 'pipe' | 'ignore' }): Pick<EngineProcess, 'child' | 'ended'> {
  if ([...abandoned].some((worker) => worker.engine === engine)) {
    throw Object.assign(new Error(`a ${engine} one-shot is still running`), { code: 'ONE_SHOT_RUNNING' })
  }
  const program = oneShotProgram(engine, command, args, { environment: processEnv })
  const environment = program.env ?? processEnv
  if (process.platform !== 'win32') {
    return startEngine({ file: program.file, args: program.args, env: environment, cwd, stdin: 'pipe', stdout, stderr: 'ignore' })
  }
  // A plain hidden child: startEngine's small Node would be one more process beside each worker that waits. So it goes with
  // its service (Node's job), but nothing of it keeps that service running, and a pipe that breaks is heard.
  const child = spawnTied(program.file, program.args, { cwd, env: environment, ...ownProcessGroup(), stdio: ['pipe', stdout, 'ignore'] })
  child.unref()
  for (const pipe of child.stdio ?? []) (pipe as Socket | null)?.on('error', () => {}).unref()
  const ended = new Promise<number | null>((done) => {
    child.once('error', () => done(null))
    child.once('exit', done)
  })
  return { child, ended }
}

/**
 * A one-shot of Claude Code or of Codex. Both renew a login that is due at their start, before any prompt, and a signal there
 * can cut the renewal; no real login has been seen lost by any of this. So no signal of Harness's ends one: its input is
 * closed, and it ends by itself, one that was given its prompt once its turn is over, which no one reads then. A Claude Code
 * with no prompt keeps its input until it is RENEW_MS old.
 *
 * One that no one waits for any more and that still runs is abandoned: at once when it was given a prompt and has not
 * answered, or when its input is kept, else ENDS_MS later. While one is, none of its engine is started in this process, so
 * no word after another leaves one more; the one that was ready is still handed out. One that never ends is named in the log.
 */
abstract class RenewingWorker extends ProcessWorker {
  abstract override readonly engine: RenewingEngine
  private running = true
  private inputClosed = false
  private dropped = false
  private asked = false
  private answered = false
  private left = false
  /** Its first RENEW_MS, when it has them and no prompt. */
  private renewing: AwakeTimeout | null = null
  private readonly timers: AwakeTimeout[] = []

  constructor({ child, ended }: Pick<EngineProcess, 'child' | 'ended'>, renewMs: number) {
    super(child)
    if (renewMs > 0) {
      this.renewing = this.after(renewMs, () => {
        this.renewing = null
        if (this.dropped) this.closeInput()
      })
    }
    // Its exit: its output's close waits for what it started, which may hold that.
    void ended.then(() => {
      this.running = false
      for (const timer of this.timers) timer.cancel()
      abandoned.delete(this)
      if (this.left) console.log(`[one-shot] ${this.engine} ended · pid ${this.child.pid}`)
    })
  }

  /** Rejects its run, when that waits. */
  protected abstract fail(err: unknown): void

  override isAlive(): boolean {
    return this.running && !this.inputClosed && !this.dropped
  }

  override dispose(): void {
    if (this.dropped) return
    this.dropped = true
    // A run still waiting is one whose pool shuts down: it does not wait for the end.
    this.fail(oneShotFailure(this.engine, 'dropped'))
    // Read on, and dropped: a full pipe would hold its end.
    this.child.stdout?.removeAllListeners('data').resume()
    if (!this.running) return
    if (!this.renewing) this.closeInput()
    if (this.renewing || (this.asked && !this.answered)) abandoned.add(this)
    else this.after(ENDS_MS, () => { abandoned.add(this) })
  }

  /** Gives it its prompt, and with the [last] of it the end of its input. */
  protected ask(prompt: string, last: boolean): void {
    this.asked = true
    this.renewing?.cancel()
    this.renewing = null
    this.child.stdin!.write(prompt)
    if (last) this.closeInput()
  }

  protected hasAnswered(): void {
    this.answered = true
  }

  private closeInput(): void {
    if (this.inputClosed) return
    this.inputClosed = true
    this.child.stdin?.end()
    this.after(LEFT_MS, () => {
      this.left = true
      console.log(`[one-shot] ${this.engine} left running · pid ${this.child.pid}`)
    })
  }

  /** In awake time: a plain timer set before a sleep would be spent by it. */
  private after(ms: number, then: () => void): AwakeTimeout {
    const timer = awakeTimeout(then, ms, { tickMs: 1_000 })
    this.timers.push(timer)
    return timer
  }
}

class ClaudeWorker extends RenewingWorker {
  readonly engine = 'claude' as const
  private buffer = ''
  private sessionId: string | null = null
  private resultText = ''
  private readonly assistantParts: string[] = []
  private pending: {
    resolve: (result: OneShotResult) => void
    reject: (err: unknown) => void
    timer: NodeJS.Timeout
    signal?: AbortSignal
    onAbort: () => void
  } | null = null

  constructor(cwd: string, model?: string, effort?: OneShotOptions['effort']) {
    const args = [
      '--print', '--verbose',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--no-session-persistence',
      // Recap is pure text condensation. Keep Claude from loading project/user customizations,
      // slash-command skills, MCP servers, or built-in tools.
      '--safe-mode',
      '--disable-slash-commands',
      '--tools', '',
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
    ]
    const processEnv = buildEnv()
    const started = startOneShot('claude', claudeBin, args, { cwd, env: processEnv, stdout: 'pipe' })
    super(started, RENEW_MS)
    const { child } = started
    // Decoded as one text: a character can be cut between two reads.
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => this.onStdout(chunk))
    child.stdin?.on('error', (err) => this.fail(err))
    child.on('error', (err) => this.fail(err))
    child.on('close', (code) => {
      if (this.buffer.trim()) this.handleLine(this.buffer)
      if (!this.pending) return
      const text = (this.resultText || this.assistantParts.join('')).trim()
      if (!text && code !== 0) this.fail(oneShotFailure('claude', `exited ${code}`))
      else this.complete(text)
    })
  }

  run(options: OneShotOptions): Promise<OneShotResult> {
    if (this.assigned) return Promise.reject(new Error('claude recap worker already consumed'))
    this.assigned = true
    if (options.signal?.aborted) return Promise.reject(abortError(this.engine))
    const timeoutMs = options.timeoutMs ?? 60_000
    return new Promise((resolve, reject) => {
      const onAbort = (): void => { this.fail(abortError(this.engine)); this.dispose() }
      const timer = setTimeout(() => {
        this.fail(oneShotFailure('claude', `timed out after ${timeoutMs}ms`))
        this.dispose()
      }, timeoutMs)
      this.pending = { resolve, reject, timer, signal: options.signal, onAbort }
      options.signal?.addEventListener('abort', onAbort)
      if (!this.child.stdin || this.child.stdin.destroyed || !this.isAlive()) {
        this.fail(new Error('claude recap worker is not writable'))
        return
      }
      try {
        this.ask(JSON.stringify({ type: 'user', message: { role: 'user', content: options.prompt } }) + '\n', false)
      } catch (err) {
        this.fail(err)
      }
    })
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() ?? ''
    for (const line of lines) this.handleLine(line)
  }

  private handleLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let evt: Record<string, unknown>
    try { evt = JSON.parse(trimmed) } catch { return }
    if (typeof evt.session_id === 'string' && !this.sessionId) this.sessionId = evt.session_id
    if (evt.type === 'assistant') {
      const content = (evt.message as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content
      if (Array.isArray(content)) {
        const text = content.filter((part) => part?.type === 'text').map((part) => part.text ?? '').join('')
        if (text) this.assistantParts.push(text)
      }
    }
    if (evt.type === 'result') {
      if (typeof evt.result === 'string') this.resultText = evt.result
      this.complete((this.resultText || this.assistantParts.join('')).trim())
    }
  }

  private cleanupPending(): typeof this.pending {
    const pending = this.pending
    if (!pending) return null
    this.pending = null
    clearTimeout(pending.timer)
    pending.signal?.removeEventListener('abort', pending.onAbort)
    return pending
  }

  private complete(text: string): void {
    const pending = this.cleanupPending()
    if (!pending) return
    this.hasAnswered()
    pending.resolve({ text, sessionId: this.sessionId })
  }

  protected fail(err: unknown): void {
    this.cleanupPending()?.reject(err)
  }
}

/** An hour: a turn of a few words is long over then, so no Codex still writes its file. */
const OLD_FILE_MS = 60 * 60_000

/** Removes the file of each Codex in [cwd] whose service went before it ended, which no worker could remove. */
async function removeOldFiles(cwd: string): Promise<void> {
  for (const name of await readdir(cwd).catch((): string[] => [])) {
    if (!name.startsWith('.codex-recap-') || !name.endsWith('.txt')) continue
    const path = join(cwd, name)
    const written = await stat(path).then(({ mtimeMs }) => mtimeMs, () => Infinity)
    if (Date.now() - written > OLD_FILE_MS) await unlink(path).catch(() => {})
  }
}

class CodexWorker extends RenewingWorker {
  readonly engine = 'codex' as const
  private readonly output: string
  private pending: {
    resolve: (result: OneShotResult) => void
    reject: (err: unknown) => void
    timer: NodeJS.Timeout
    signal?: AbortSignal
    onAbort: () => void
  } | null = null

  constructor(cwd: string, model?: string, effort?: OneShotOptions['effort'], codexHome?: string) {
    const output = join(cwd, `.codex-recap-${randomUUID()}.txt`)
    const args = [
      'exec', '--json', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check',
      '--ignore-user-config', '--ignore-rules', '--output-last-message', output,
      ...(model ? ['--model', model] : []),
      ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
      '-',
    ]
    const processEnv = scrubTerminalContext({ ...oneShotParentEnv() })
    if (codexHome) processEnv.CODEX_HOME = codexHome
    const started = startOneShot('codex', () => process.env.CODEX_PATH || 'codex', args, { cwd, env: processEnv, stdout: 'ignore' })
    super(started, 0)
    this.output = output
    const { child } = started
    child.stdin?.on('error', (err) => this.fail(err))
    child.on('error', (err) => this.fail(err))
    child.on('close', (code) => { void this.onClose(code) })
    void removeOldFiles(cwd)
  }

  run(options: OneShotOptions): Promise<OneShotResult> {
    if (this.assigned) return Promise.reject(new Error('codex recap worker already consumed'))
    this.assigned = true
    if (options.signal?.aborted) return Promise.reject(abortError(this.engine))
    const timeoutMs = options.timeoutMs ?? 60_000
    return new Promise((resolve, reject) => {
      const onAbort = (): void => { this.fail(abortError(this.engine)); this.dispose() }
      const timer = setTimeout(() => {
        this.fail(oneShotFailure('codex', `timed out after ${timeoutMs}ms`))
        this.dispose()
      }, timeoutMs)
      this.pending = { resolve, reject, timer, signal: options.signal, onAbort }
      options.signal?.addEventListener('abort', onAbort)
      if (!this.child.stdin || this.child.stdin.destroyed || !this.isAlive()) {
        this.fail(new Error('codex recap worker is not writable'))
        return
      }
      try { this.ask(options.prompt, true) } catch (err) { this.fail(err) }
    })
  }

  /** Its file goes once it has ended, answered or not: Codex opens it as its turn starts, and as it ends refuses one that
   *  was replaced. */
  private async onClose(code: number | null): Promise<void> {
    const text = (await readFile(this.output, 'utf8').catch(() => '')).trim()
    await unlink(this.output).catch(() => {})
    if (!text && code !== 0) this.fail(oneShotFailure('codex', `exited ${code}`))
    else this.complete(text)
  }

  private cleanupPending(): typeof this.pending {
    const pending = this.pending
    if (!pending) return null
    this.pending = null
    clearTimeout(pending.timer)
    pending.signal?.removeEventListener('abort', pending.onAbort)
    return pending
  }

  private complete(text: string): void {
    this.cleanupPending()?.resolve({ text, sessionId: null })
  }

  protected fail(err: unknown): void {
    this.cleanupPending()?.reject(err)
  }
}

class CursorWorker extends ProcessWorker {
  readonly engine = 'cursor' as const
  private buffer = ''
  private stderr = ''
  private sessionId: string | null = null
  private resultText = ''
  private cleanupScheduled = false
  private readonly assistantParts: string[] = []
  private pending: {
    resolve: (result: OneShotResult) => void
    reject: (err: unknown) => void
    timer: NodeJS.Timeout
    signal?: AbortSignal
    onAbort: () => void
  } | null = null

  constructor(cwd: string, model?: string) {
    const args = [
      '--print',
      '--mode', 'ask',
      '--sandbox', 'enabled',
      '--trust',
      '--output-format', 'stream-json',
      ...(model ? ['--model', model] : []),
    ]
    const processEnv = scrubTerminalContext({ ...oneShotParentEnv() })
    const program = oneShotProgram('cursor', cursorBin, args, { environment: processEnv })
    const child = spawnTied(program.file, program.args, {
      cwd, env: program.env ?? processEnv, ...ownProcessGroup(), stdio: ['pipe', 'pipe', 'pipe'],
    })
    super(child)
    child.stdout?.on('data', (chunk: Buffer) => this.onStdout(chunk.toString()))
    child.stderr?.on('data', (chunk: Buffer) => { this.stderr += chunk.toString() })
    child.stdin?.on('error', (err) => this.fail(err))
    child.on('error', (err) => this.fail(err))
    child.on('close', (code) => {
      if (this.buffer.trim()) this.handleLine(this.buffer)
      if (!this.pending) return
      const text = (this.resultText || this.assistantParts.join('')).trim()
      if (!text && code !== 0) this.fail(oneShotFailure('cursor', `exited ${code}`, this.stderr))
      else this.complete(text)
    })
  }

  run(options: OneShotOptions): Promise<OneShotResult> {
    if (this.assigned) return Promise.reject(new Error('cursor recap worker already consumed'))
    this.assigned = true
    if (options.signal?.aborted) return Promise.reject(abortError(this.engine))
    const timeoutMs = options.timeoutMs ?? 60_000
    return new Promise((resolve, reject) => {
      const onAbort = (): void => { this.fail(abortError(this.engine)); this.dispose() }
      const timer = setTimeout(() => {
        this.fail(oneShotFailure('cursor', `timed out after ${timeoutMs}ms`, this.stderr))
        this.dispose()
      }, timeoutMs)
      this.pending = { resolve, reject, timer, signal: options.signal, onAbort }
      options.signal?.addEventListener('abort', onAbort)
      if (!this.child.stdin || this.child.stdin.destroyed || !this.isAlive()) {
        this.fail(new Error('cursor recap worker is not writable'))
        return
      }
      try { this.child.stdin.end(options.prompt) } catch (err) { this.fail(err) }
    })
  }

  override dispose(): void {
    super.dispose()
    if (this.cleanupScheduled) return
    this.cleanupScheduled = true
    const cleanup = (): void => {
      if (this.sessionId) void cleanupCursorOneShotSession(this.sessionId)
    }
    if (this.child.exitCode != null) cleanup()
    else this.child.once('close', cleanup)
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() ?? ''
    for (const line of lines) this.handleLine(line)
  }

  private handleLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let evt: Record<string, unknown>
    try { evt = JSON.parse(trimmed) } catch { return }
    if (typeof evt.session_id === 'string' && !this.sessionId) this.sessionId = evt.session_id
    if (evt.type === 'assistant') {
      const content = (evt.message as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content
      if (Array.isArray(content)) {
        const text = content.filter((part) => part?.type === 'text').map((part) => part.text ?? '').join('')
        if (text) this.assistantParts.push(text)
      }
    }
    if (evt.type !== 'result') return
    if (typeof evt.result === 'string') this.resultText = evt.result
    if (evt.is_error === true || evt.subtype === 'error') {
      this.fail(oneShotFailure('cursor', 'error result', this.stderr))
      return
    }
    this.complete((this.resultText || this.assistantParts.join('')).trim())
  }

  private cleanupPending(): typeof this.pending {
    const pending = this.pending
    if (!pending) return null
    this.pending = null
    clearTimeout(pending.timer)
    pending.signal?.removeEventListener('abort', pending.onAbort)
    return pending
  }

  private complete(text: string): void {
    this.cleanupPending()?.resolve({ text, sessionId: this.sessionId })
  }

  private fail(err: unknown): void {
    this.cleanupPending()?.reject(err)
  }
}

// Isolate session storage while retaining the user's provider config and auth.json location.
const OPENCODE_RECAP_DATA_DIR = join(env.ADAPTER_DATA_DIR, 'opencode-recap')

export function opencodeOneShotSpawn(model: string | undefined, parentEnv: NodeJS.ProcessEnv, dataDir: string) {
  const childEnv = scrubTerminalContext({ ...parentEnv })
  // OpenCode ignores OPENCODE_DATA_DIR. Its absolute OPENCODE_DB override selects the real store.
  childEnv.OPENCODE_DB = join(dataDir, 'opencode.db')
  childEnv.PWD = dataDir
  return {
    args: ['run', '--pure', '--format', 'json', ...(model ? ['--model', model] : [])],
    env: childEnv,
  }
}

class OpencodeWorker extends ProcessWorker {
  readonly engine = 'opencode' as const
  private buffer = ''
  private stderr = ''
  private readonly assistantParts: string[] = []
  private pending: {
    resolve: (result: OneShotResult) => void
    reject: (err: unknown) => void
    timer: NodeJS.Timeout
    signal?: AbortSignal
    onAbort: () => void
  } | null = null

  constructor(binary: string, model?: string) {
    // `opencode run` reads the prompt from stdin (pipe → EOF), so the worker can be pre-warmed and fed
    // the prompt later. `--pure` skips external plugins (so the machine discovery plugin never
    // self-registers this ephemeral recap session). `--format json` streams `{type:'text',part:{text}}`.
    mkdirSync(OPENCODE_RECAP_DATA_DIR, { recursive: true, mode: 0o700 })
    const { args, env: processEnv } = opencodeOneShotSpawn(model, oneShotParentEnv(), OPENCODE_RECAP_DATA_DIR)
    const program = oneShotProgram('opencode', () => binary, args, { environment: processEnv })
    const child = spawnTied(program.file, program.args, {
      cwd: OPENCODE_RECAP_DATA_DIR, env: program.env ?? processEnv, ...ownProcessGroup(), stdio: ['pipe', 'pipe', 'pipe'],
    })
    super(child)
    child.stdout?.on('data', (chunk: Buffer) => this.onStdout(chunk.toString()))
    child.stderr?.on('data', (chunk: Buffer) => { this.stderr += chunk.toString() })
    child.stdin?.on('error', (err) => this.fail(err))
    child.on('error', (err) => this.fail(err))
    child.on('close', (code) => {
      if (this.buffer.trim()) this.handleLine(this.buffer)
      if (!this.pending) return
      const text = this.assistantParts.join('').trim()
      if (!text && code !== 0) this.fail(oneShotFailure('opencode', `exited ${code}`, this.stderr))
      else this.complete(text)
    })
  }

  run(options: OneShotOptions): Promise<OneShotResult> {
    if (this.assigned) return Promise.reject(new Error('opencode recap worker already consumed'))
    this.assigned = true
    if (options.signal?.aborted) return Promise.reject(abortError(this.engine))
    const timeoutMs = options.timeoutMs ?? 60_000
    return new Promise((resolve, reject) => {
      const onAbort = (): void => { this.fail(abortError(this.engine)); this.dispose() }
      const timer = setTimeout(() => {
        this.fail(oneShotFailure('opencode', `timed out after ${timeoutMs}ms`, this.stderr))
        this.dispose()
      }, timeoutMs)
      this.pending = { resolve, reject, timer, signal: options.signal, onAbort }
      options.signal?.addEventListener('abort', onAbort)
      if (!this.child.stdin || this.child.stdin.destroyed || !this.isAlive()) {
        this.fail(new Error('opencode recap worker is not writable'))
        return
      }
      try { this.child.stdin.end(options.prompt) } catch (err) { this.fail(err) }
    })
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() ?? ''
    for (const line of lines) this.handleLine(line)
  }

  private handleLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let evt: Record<string, unknown>
    try { evt = JSON.parse(trimmed) } catch { return }
    if (evt.type === 'text') {
      const part = evt.part as { text?: string } | undefined
      if (part && typeof part.text === 'string') this.assistantParts.push(part.text)
    }
  }

  private cleanupPending(): typeof this.pending {
    const pending = this.pending
    if (!pending) return null
    this.pending = null
    clearTimeout(pending.timer)
    pending.signal?.removeEventListener('abort', pending.onAbort)
    return pending
  }

  private complete(text: string): void {
    this.cleanupPending()?.resolve({ text, sessionId: null })
  }

  private fail(err: unknown): void {
    this.cleanupPending()?.reject(err)
  }
}

function kiloBin(): string {
  return env.KILO_PATH || 'kilo'
}

/**
 * Recap runs in an isolated Kilo data dir so ephemeral summary sessions never land in the user's real
 * kilo.db, while still reading their ~/.config/kilo provider/model config.
 *
 * The isolation mechanism is where kilo parts company with the opencode it forked. OpenCode honours
 * `OPENCODE_DB`; this Kilo worker uses an isolated data root — measured with `kilo debug paths`, it ignores both
 * `KILO_DATA_DIR` and `OPENCODE_DATA_DIR` and moves its store only for `XDG_DATA_HOME`. So the child is
 * given that instead, and because kilo appends its own name, the store lands at `<dir>/kilo/kilo.db`.
 *
 * `XDG_CONFIG_HOME` is deliberately NOT set: it would move the config root too and the recap would lose
 * the user's provider and model, which is the one thing this worker has to inherit.
 *
 * First spawn into a fresh dir prints `Performing one time database migration` and pays for it; the pool
 * pre-warms workers, so that cost lands before a recap is ever asked for.
 */
const KILO_RECAP_DATA_DIR = join(env.ADAPTER_DATA_DIR, 'kilo-recap')

/**
 * The argv + env for one kilo recap worker. Exported so the containment rules below are testable — a
 * spawn is not, and both of these have already failed in production once.
 */
export function kiloOneShotSpawn(
  model: string | undefined,
  parentEnv: NodeJS.ProcessEnv,
  dataDir: string = KILO_RECAP_DATA_DIR,
): { args: string[]; env: NodeJS.ProcessEnv } {
  const args = [
    'run', '--pure', '--auto', '--format', 'json', '--dir', dataDir,
    ...(model ? ['--model', model] : []),
  ]
  const childEnv = scrubTerminalContext({ ...parentEnv })
  childEnv.XDG_DATA_HOME = dataDir
  // Belt and braces with `--dir`. `spawn({cwd})` does NOT rewrite `PWD`, and kilo resolves its project
  // from that variable, so without this the child inherits the DAEMON's directory.
  childEnv.PWD = dataDir
  return { args, env: childEnv }
}

class KiloWorker extends ProcessWorker {
  readonly engine = 'kilo' as const
  private buffer = ''
  private stderr = ''
  private readonly assistantParts: string[] = []
  private pending: {
    resolve: (result: OneShotResult) => void
    reject: (err: unknown) => void
    timer: NodeJS.Timeout
    signal?: AbortSignal
    onAbort: () => void
  } | null = null

  constructor(model?: string) {
    // `kilo run` reads the prompt from stdin (pipe → EOF), so the worker can be pre-warmed and fed the
    // prompt later. `--pure` skips external plugins (so the discovery plugin never self-registers this
    // ephemeral recap session). `--format json` streams one JSON envelope per line.
    //
    // `--auto` is REQUIRED for this disposable worker only. Measured:
    // without it a recap run whose model reaches for any tool dies outright — kilo auto-rejects the
    // permission and ends the run (`run ended with an auto-rejected permission; pass --auto for
    // autonomous use`), emitting an `error` envelope and NO text. A summariser has no user to ask, and a
    // recap that returns nothing is the failure this flag prevents. Note the asymmetry that makes this
    // easy to get wrong: `--auto` is a valid flag of the `run` SUBCOMMAND, while the bare TUI rejects it
    // — the interactive TUI remains entirely under the user's own permission configuration.
    mkdirSync(KILO_RECAP_DATA_DIR, { recursive: true, mode: 0o700 })
    // `--dir` pins the workspace explicitly. Do NOT rely on the spawn `cwd` alone: kilo resolves its
    // project from `$PWD`, and `spawn({cwd})` does not rewrite that variable — the child inherits the
    // DAEMON's `PWD`. Measured in production: the worker logged
    // `kilocode-indexing workspacePath=<the daemon's launch directory> initializing project indexing`
    // the moment a prompt arrived, i.e. every recap ran against the user's real repository instead of an
    // empty scratch dir. It then hung indexing and gathering context until the 60s timeout, so no
    // `turn_summary` was ever emitted and the device tile stayed on `processing` forever.
    const { args, env: processEnv } = kiloOneShotSpawn(model, oneShotParentEnv())
    const program = oneShotProgram('kilo', kiloBin, args, { environment: processEnv })
    const child = spawnTied(program.file, program.args, {
      cwd: KILO_RECAP_DATA_DIR, env: program.env ?? processEnv, ...ownProcessGroup(), stdio: ['pipe', 'pipe', 'pipe'],
    })
    super(child)
    child.stdout?.on('data', (chunk: Buffer) => this.onStdout(chunk.toString()))
    child.stderr?.on('data', (chunk: Buffer) => { this.stderr += chunk.toString() })
    child.stdin?.on('error', (err) => this.fail(err))
    child.on('error', (err) => this.fail(err))
    child.on('close', (code) => {
      if (this.buffer.trim()) this.handleLine(this.buffer)
      if (!this.pending) return
      const text = this.assistantParts.join('').trim()
      if (!text && code !== 0) this.fail(oneShotFailure('kilo', `exited ${code}`, this.stderr))
      else this.complete(text)
    })
  }

  run(options: OneShotOptions): Promise<OneShotResult> {
    if (this.assigned) return Promise.reject(new Error('kilo recap worker already consumed'))
    this.assigned = true
    if (options.signal?.aborted) return Promise.reject(abortError(this.engine))
    const timeoutMs = options.timeoutMs ?? 60_000
    return new Promise((resolve, reject) => {
      const onAbort = (): void => { this.fail(abortError(this.engine)); this.dispose() }
      const timer = setTimeout(() => {
        this.fail(oneShotFailure('kilo', `timed out after ${timeoutMs}ms`, this.stderr))
        this.dispose()
      }, timeoutMs)
      this.pending = { resolve, reject, timer, signal: options.signal, onAbort }
      options.signal?.addEventListener('abort', onAbort)
      if (!this.child.stdin || this.child.stdin.destroyed || !this.isAlive()) {
        this.fail(new Error('kilo recap worker is not writable'))
        return
      }
      try { this.child.stdin.end(options.prompt) } catch (err) { this.fail(err) }
    })
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() ?? ''
    for (const line of lines) this.handleLine(line)
  }

  private handleLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let evt: Record<string, unknown>
    try { evt = JSON.parse(trimmed) } catch { return }
    if (evt.type === 'text') {
      const part = evt.part as { text?: string } | undefined
      if (part && typeof part.text === 'string') this.assistantParts.push(part.text)
    }
  }

  private cleanupPending(): typeof this.pending {
    const pending = this.pending
    if (!pending) return null
    this.pending = null
    clearTimeout(pending.timer)
    pending.signal?.removeEventListener('abort', pending.onAbort)
    return pending
  }

  private complete(text: string): void {
    this.cleanupPending()?.resolve({ text, sessionId: null })
  }

  private fail(err: unknown): void {
    this.cleanupPending()?.reject(err)
  }
}

function piBin(): string {
  return env.PI_PATH || 'pi'
}

class PiWorker extends ProcessWorker {
  readonly engine = 'pi' as const
  private stdout = ''
  private stderr = ''
  private pending: {
    resolve: (result: OneShotResult) => void
    reject: (err: unknown) => void
    timer: NodeJS.Timeout
    signal?: AbortSignal
    onAbort: () => void
  } | null = null

  constructor(cwd: string, model?: string) {
    // `pi -p` reads the prompt from piped stdin (merged into the initial prompt) and prints the plain
    // answer, so the worker can be pre-warmed and fed later. `--no-session` keeps the recap out of the
    // user's session store; `--no-extensions` stops the machine discovery extension from registering it.
    const args = ['-p', '--no-session', '--no-extensions', ...(model ? ['--model', model] : [])]
    const processEnv = scrubTerminalContext({ ...oneShotParentEnv() })
    const program = oneShotProgram('pi', piBin, args, { environment: processEnv })
    const child = spawnTied(program.file, program.args, {
      cwd, env: program.env ?? processEnv, ...ownProcessGroup(), stdio: ['pipe', 'pipe', 'pipe'],
    })
    super(child)
    child.stdout?.on('data', (chunk: Buffer) => { this.stdout += chunk.toString() })
    child.stderr?.on('data', (chunk: Buffer) => { this.stderr += chunk.toString() })
    child.stdin?.on('error', (err) => this.fail(err))
    child.on('error', (err) => this.fail(err))
    child.on('close', (code) => {
      if (!this.pending) return
      const text = this.stdout.trim()
      if (!text && code !== 0) this.fail(oneShotFailure('pi', `exited ${code}`, this.stderr))
      else this.complete(text)
    })
  }

  run(options: OneShotOptions): Promise<OneShotResult> {
    if (this.assigned) return Promise.reject(new Error('pi recap worker already consumed'))
    this.assigned = true
    if (options.signal?.aborted) return Promise.reject(abortError(this.engine))
    const timeoutMs = options.timeoutMs ?? 60_000
    return new Promise((resolve, reject) => {
      const onAbort = (): void => { this.fail(abortError(this.engine)); this.dispose() }
      const timer = setTimeout(() => {
        this.fail(oneShotFailure('pi', `timed out after ${timeoutMs}ms`, this.stderr))
        this.dispose()
      }, timeoutMs)
      this.pending = { resolve, reject, timer, signal: options.signal, onAbort }
      options.signal?.addEventListener('abort', onAbort)
      if (!this.child.stdin || this.child.stdin.destroyed || !this.isAlive()) {
        this.fail(new Error('pi recap worker is not writable'))
        return
      }
      try { this.child.stdin.end(options.prompt) } catch (err) { this.fail(err) }
    })
  }

  private cleanupPending(): typeof this.pending {
    const pending = this.pending
    if (!pending) return null
    this.pending = null
    clearTimeout(pending.timer)
    pending.signal?.removeEventListener('abort', pending.onAbort)
    return pending
  }

  private complete(text: string): void {
    this.cleanupPending()?.resolve({ text, sessionId: null })
  }

  private fail(err: unknown): void {
    this.cleanupPending()?.reject(err)
  }
}

function commandCodeBin(): string {
  return env.COMMANDCODE_PATH || 'commandcode'
}

class CommandCodeWorker extends ProcessWorker {
  readonly engine = 'commandcode' as const
  private stdout = ''
  private stderr = ''
  private pending: {
    resolve: (result: OneShotResult) => void
    reject: (err: unknown) => void
    timer: NodeJS.Timeout
    signal?: AbortSignal
    onAbort: () => void
  } | null = null

  constructor(cwd: string, model?: string) {
    // `commandcode -p` reads the prompt from piped stdin (verified), so the worker pre-warms and is fed
    // later. `--no-session` keeps the recap out of the user's project/session list — without it every
    // recap shows up as a session. There is no --no-hooks flag; the scrubbed terminal context below
    // stops our own SessionStart hook registering this process.
    const args = ['-p', '--no-session', ...(model ? ['-m', model] : [])]
    const processEnv = scrubTerminalContext({ ...oneShotParentEnv() })
    const program = oneShotProgram('commandcode', commandCodeBin, args, { environment: processEnv })
    const child = spawnTied(program.file, program.args, {
      cwd, env: program.env ?? processEnv, ...ownProcessGroup(), stdio: ['pipe', 'pipe', 'pipe'],
    })
    super(child)
    child.stdout?.on('data', (chunk: Buffer) => { this.stdout += chunk.toString() })
    child.stderr?.on('data', (chunk: Buffer) => { this.stderr += chunk.toString() })
    child.stdin?.on('error', (err) => this.fail(err))
    child.on('error', (err) => this.fail(err))
    child.on('close', (code) => {
      if (!this.pending) return
      const text = this.stdout.trim()
      if (!text && code !== 0) this.fail(oneShotFailure('commandcode', `exited ${code}`, this.stderr))
      else this.complete(text)
    })
  }

  run(options: OneShotOptions): Promise<OneShotResult> {
    if (this.assigned) return Promise.reject(new Error('commandcode recap worker already consumed'))
    this.assigned = true
    if (options.signal?.aborted) return Promise.reject(abortError(this.engine))
    const timeoutMs = options.timeoutMs ?? 60_000
    return new Promise((resolve, reject) => {
      const onAbort = (): void => { this.fail(abortError(this.engine)); this.dispose() }
      const timer = setTimeout(() => {
        this.fail(oneShotFailure('commandcode', `timed out after ${timeoutMs}ms`, this.stderr))
        this.dispose()
      }, timeoutMs)
      this.pending = { resolve, reject, timer, signal: options.signal, onAbort }
      options.signal?.addEventListener('abort', onAbort)
      if (!this.child.stdin || this.child.stdin.destroyed || !this.isAlive()) {
        this.fail(new Error('commandcode recap worker is not writable'))
        return
      }
      try { this.child.stdin.end(options.prompt) } catch (err) { this.fail(err) }
    })
  }

  private cleanupPending(): typeof this.pending {
    const pending = this.pending
    if (!pending) return null
    this.pending = null
    clearTimeout(pending.timer)
    pending.signal?.removeEventListener('abort', pending.onAbort)
    return pending
  }

  private complete(text: string): void {
    this.cleanupPending()?.resolve({ text, sessionId: null })
  }

  private fail(err: unknown): void {
    this.cleanupPending()?.reject(err)
  }
}

/** Spawn ONE worker for an engine. Shared by the cold path and both warm pools so a pooled worker can
 *  never be started differently from a direct one. */
async function createOneShotWorker(
  engine: OneShotEngine,
  cwd: string,
  model?: string,
  effort?: OneShotOptions['effort'],
  codexHome?: string,
): Promise<DisposableWorker<OneShotOptions, OneShotResult>> {
  await shellPathSoon()
  return engine === 'claude'
    ? new ClaudeWorker(cwd, model, effort).ready()
    : engine === 'codex'
      ? new CodexWorker(cwd, model, effort, codexHome).ready()
      : engine === 'cursor'
        ? new CursorWorker(cwd, model).ready()
        : engine === 'pi'
          ? new PiWorker(cwd, model).ready()
          : engine === 'commandcode'
            ? new CommandCodeWorker(cwd, model).ready()
            : engine === 'kilo'
              ? new KiloWorker(model).ready()
              // On Windows oneShotProgram finds OpenCode itself and would not read this lookup's answer.
              : process.platform === 'win32'
                ? new OpencodeWorker(ENGINE_CLI_COMMANDS.opencode, model).ready()
                : opencodeBinAsync().then(binary => new OpencodeWorker(binary, model).ready())
}

/** The measured Grok 1.0.0 headless invocation. A fresh GROK_HOME contains every persisted session. */
export function grokOneShotSpawn(
  opts: Pick<OneShotOptions, 'prompt' | 'model' | 'effort' | 'cwd'>,
  scratchHome: string,
  parentEnv: NodeJS.ProcessEnv = oneShotParentEnv(),
): { args: string[]; env: NodeJS.ProcessEnv } {
  const args = [
    '--cwd', opts.cwd,
    '--always-approve', '--no-memory', '--no-plan', '--max-turns', '1',
    '--output-format', 'json',
    ...(opts.model ? ['--model', opts.model] : []),
    ...(opts.effort ? ['--reasoning-effort', opts.effort] : []),
    '-p', opts.prompt,
  ]
  const childEnv: NodeJS.ProcessEnv = scrubTerminalContext({ ...parentEnv, GROK_HOME: scratchHome })
  delete childEnv.MACHINE_ID
  return { args, env: childEnv }
}

function grokOutputText(stdout: string): string {
  const candidates = [stdout.trim(), ...stdout.trim().split('\n').reverse()]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      const parsed = JSON.parse(candidate) as { text?: unknown; result?: unknown }
      if (typeof parsed.text === 'string') return parsed.text.trim()
      if (typeof parsed.result === 'string') return parsed.result.trim()
    } catch { /* try the next complete JSON value */ }
  }
  return ''
}

/** Grok takes its print prompt on argv, so it cannot be pre-warmed. Its real CLI always persists a
 * session; isolating GROK_HOME and deleting it afterwards is the no-pollution equivalent. */
export async function runGrokOneShot(opts: OneShotOptions): Promise<OneShotResult> {
  await shellPathSoon()
  mkdirSync(opts.cwd, { recursive: true })
  const scratchHome = await mkdtemp(join(opts.cwd, '.grok-recap-'))
  try {
    // Copy auth/config into the short-lived home. A symlink would keep session writes isolated but still
    // let a token refresh or config migration mutate the user's real files through the link.
    for (const name of ['auth.json', 'config.toml']) {
      const source = join(env.GROK_HOME, name)
      if (!existsSync(source)) continue
      const target = join(scratchHome, name)
      await copyFile(source, target)
      await chmod(target, 0o600)
    }
    // Right before its start: a cancel from before then is heard by nothing below.
    if (opts.signal?.aborted) throw Object.assign(new Error('grok one-shot aborted'), { name: 'AbortError' })
    const { args, env: processEnv } = grokOneShotSpawn(opts, scratchHome)
    const timeoutMs = opts.timeoutMs ?? 60_000
    return await new Promise<OneShotResult>((resolve, reject) => {
      const program = oneShotProgram('grok', () => env.GROK_PATH || 'grok', args, { environment: processEnv })
      const child = spawnTied(program.file, program.args, {
        cwd: opts.cwd, env: program.env ?? processEnv, ...ownProcessGroup(), stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      let settled = false
      const finish = (fn: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        opts.signal?.removeEventListener('abort', onAbort)
        fn()
      }
      const kill = (): void => killGroup(child)
      const onAbort = (): void => {
        finish(() => reject(Object.assign(new Error('grok one-shot aborted'), { name: 'AbortError' })))
        kill()
      }
      const timer = setTimeout(() => {
        finish(() => reject(oneShotFailure('grok', `timed out after ${timeoutMs}ms`, stderr)))
        kill()
      }, timeoutMs)
      opts.signal?.addEventListener('abort', onAbort)
      child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
      child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
      child.on('error', (err) => finish(() => reject(err)))
      child.on('close', (code) => {
        const text = grokOutputText(stdout)
        finish(() => {
          if (!text) reject(oneShotFailure('grok', `exited ${code}`, stderr))
          else resolve({ text, sessionId: null })
        })
      })
    })
  } finally {
    await rm(scratchHome, { recursive: true, force: true }).catch(() => {})
  }
}

// ── Voice-router warm worker ─────────────────────────────────────────────────────────────────────────
// The Overview voice router runs a tiny classifier on EVERY voice turn. Spawning the CLI each time paid a
// cold start (Node boot + CLI init + auth) that occasionally blew the 12s budget → "voice_route timed out".
// Keep ONE router worker warm (device-gated) so the classify skips the spawn. The router uses its own
// small model, and only ever needs one worker.
//
// The ENGINE is chosen by the caller from the machine's live agents (see voiceRouter.chooseRouterEngine).
// It used to be pinned to claude here, which meant a machine with no Claude CLI never routed at all: the
// warm spawn failed on a loop and every voice fell through to the name-matching heuristic, whose capped
// confidence can never clear the backend's auto-dispatch threshold.
let routerConfig: { engine: OneShotEngine; cwd: string; model?: string; effort?: OneShotOptions['effort'] } | null = null
const routerPool = new DisposableOneShotPool<OneShotOptions, OneShotResult>(
  async () => {
    if (!routerConfig) throw new Error('router pool is not configured')
    return createOneShotWorker(routerConfig.engine, routerConfig.cwd, routerConfig.model, routerConfig.effort)
  },
  5 * 60_000,
  (line) => console.log(line.replace('[one-shot-pool]', '[router-pool]')),
)

/** Routing needs exactly ONE warm worker, of the configured engine — active=1 there, 0 everywhere else. */
function pinRouterEngine(engine: OneShotEngine): void {
  routerPool.setActiveCounts({
    claude: 0, codex: 0, cursor: 0, opencode: 0, pi: 0, commandcode: 0, [engine]: 1,
  } as Parameters<typeof routerPool.setActiveCounts>[0])
}

export function configureRouterOneShot(next: { engine: OneShotEngine; cwd: string; model?: string; effort?: OneShotOptions['effort'] }): void {
  const changed = routerConfig != null && routerConfig.engine === next.engine && (
    routerConfig.cwd !== next.cwd || routerConfig.model !== next.model || routerConfig.effort !== next.effort
  )
  routerConfig = next
  // An engine change drops the old engine's warm worker here and starts the new one's, which a recycle would drop at once.
  pinRouterEngine(next.engine)
  if (changed) routerPool.recycleReady()
}

export function setRouterOneShotDeviceConnected(connected: boolean): void {
  routerPool.setDeviceConnected(connected)
}

export function shutdownRouterOneShot(): void {
  routerPool.shutdown()
}

/** One worker started and gone after one run: what the router uses when its warm worker does not match. */
async function runDirect(engine: OneShotEngine, opts: OneShotOptions): Promise<OneShotResult> {
  const worker = await createOneShotWorker(engine, opts.cwd, opts.model, opts.effort, opts.codexHome)
  try { return await worker.run(opts) } finally { worker.dispose() }
}

/** A one-shot served from the dedicated warm router worker (a cold spawn only if the pool isn't
 *  configured for this exact engine, cwd, model and effort). */
export function runRouterOneShot(engine: OneShotEngine, opts: OneShotOptions): Promise<OneShotResult> {
  if (opts.signal?.aborted) return Promise.reject(abortError(engine))
  if (!routerConfig || routerConfig.engine !== engine || routerConfig.cwd !== opts.cwd ||
      routerConfig.model !== opts.model || routerConfig.effort !== opts.effort) {
    return runDirect(engine, opts)
  }
  return routerPool.run(engine, opts)
}
