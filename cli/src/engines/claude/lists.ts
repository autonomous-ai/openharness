/**
 * What Claude Code itself offers a session: its `/model` list (each model's id, its name as people know it, "Opus 5.5",
 * the line under it and the efforts it takes) and its `/` commands (built in, the person's, the project's and their
 * plugins' skills, each with its line and the argument it takes).
 *
 * Asked of Claude Code, not written down here: both lists move with every release, plan and plugin, and Claude Code
 * answers an `initialize` control request in its stream-json mode without starting a turn — no API call, nothing
 * billed. The person's settings are read, so their own commands and plugins are listed, but `disableAllHooks` keeps
 * every hook out of that process (Harness's own among them: no SessionStart for a session nobody opened), and
 * `--strict-mcp-config` with no config starts none of their MCP servers (a plugin's Telegram bot polled twice, measured
 * on this Mac 2026-11-17). `--no-session-persistence` leaves no transcript.
 *
 * One answer per Claude home, folder and CLI version, kept for [CACHE_MS]; one read in flight per key. Null when Claude
 * Code could not be asked or did not answer — the caller keeps its own short list then, or shows none.
 *
 * Nothing of Harness's ends that Claude Code. It renews a login that is due beside its answer, and Harness, which used to
 * end it there, could cut that renewal; no real login has been seen lost by this. So it is started by
 * lib/engineProcess.ts, and its input stays open a while after its answer, which the caller has at once: a renewal of up
 * to about 12 s is saved. A slower one is not promised: Claude Code ends by itself about 2 s after its input ends, as it
 * does when this process is gone, and cuts what is under way, which is its own. Ended by itself, it leaves no session
 * record behind. How many wait is bounded, and one past that has those 2 s alone; one that never ends is named in the log,
 * and a home with several starts none.
 */
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { engineBin } from '../../lib/engineBin.js'
import { checkFolderAgain } from '../../lib/folderCheck.js'
import { sessionClaudeHome } from '../../lib/engineHomes.js'
import { startEngine, type EngineProcess } from '../../lib/engineProcess.js'
import { shellPathSoon, withEnginePath } from '../../lib/enginePath.js'
import { oneShotParentEnv } from '../../lib/loginShellEnv.js'
import { awakeTimeout, type AwakeTimeout } from '../../lib/sleepAware.js'
import { accountHome } from '../../lib/accountHome.js'

export interface ClaudeListedModel {
  /** What `/model` takes: an alias (`opus`, `default`) or a model id (`claude-fable-5-1`). */
  value: string
  displayName: string
  description: string
  /** Empty for a model that takes no effort (Haiku). */
  efforts: string[]
}

export interface ClaudeListedCommand {
  /** What follows the `/`: `compact`, `review`, a plugin's `telegram:access`. */
  name: string
  description: string
  /** The argument it takes, as Claude Code shows it: `[instructions]`, `<model>`; empty for none. */
  argumentHint: string
}

export interface ClaudeListOptions {
  start?: typeof startEngine
  timeoutMs?: number
  claudePath?: string
  now?: () => number
}

interface ClaudeLists { models: ClaudeListedModel[] | null; commands: ClaudeListedCommand[] | null }
type ListedSession = { transcriptPath?: string | null; cwd?: string | null; cliVersion?: string | null }

/** Long enough that opening the picker again never starts Claude Code again; short enough to see a new model the same day. */
const CACHE_MS = 30 * 60_000
const REQUEST_ID = 'harness-lists'
/** Claude Code 2.1.283 with a few plugins lists 74; the cap bounds what one answer carries to a phone. */
const MAX_COMMANDS = 200
/** How long its input stays open after its answer: with the 2 s Claude Code then goes on, a renewal of up to about 12 s is
 *  saved. From the answer, not the start, as a slow computer answers late. This and the next two are awake time: a plain
 *  timer set before a sleep would be spent by it, and close the input at the wake. */
const RENEW_MS = 10_000
/** How long its input stays open when it does not answer: as long as that of one that answers as its caller gives up. */
const UNANSWERED_MS = 25_000
/** Still running so long after its input was closed, where Claude Code needs about 2 s, it is left. */
const LEFT_MS = 10_000
/** How many of this process's wait, answered and their input open: four hold 456 to 459 MB (Claude Code 2.1.332, Linux). A
 *  fifth's input is closed at its answer, and a renewal it is making has Claude Code's own 2 s. None is queued, so no
 *  list comes later for it. */
const MAX_WAITING = 4
/** A home with so many left starts none: there, Claude Code does not end, and each ask would leave one more. */
const MAX_LEFT_IN_HOME = 4
/** Past this much output with no answer, far more than the lists are, it is read no more: one line without end would grow
 *  until its input is closed. */
const MAX_UNANSWERED_BYTES = 8 * 1024 * 1024

const cached = new Map<string, { at: number; lists: ClaudeLists }>()
const reading = new Map<string, Promise<ClaudeLists | null>>()
const waiting = new Set<EngineProcess>()
/** Each one left, and the home it was asked of. */
const left = new Map<EngineProcess, string>()

export async function listClaudeModels(session: ListedSession, options: ClaudeListOptions = {}): Promise<ClaudeListedModel[] | null> {
  return (await listClaude(session, options))?.models ?? null
}

export async function listClaudeCommands(session: ListedSession, options: ClaudeListOptions = {}): Promise<ClaudeListedCommand[] | null> {
  return (await listClaude(session, options))?.commands ?? null
}

/** Test seam. */
export function resetClaudeListCache(): void {
  cached.clear()
  reading.clear()
}

function listClaude(session: ListedSession, options: ClaudeListOptions): Promise<ClaudeLists | null> {
  const home = sessionClaudeHome(session)
  // The folder is in the key: a project's own commands and skills are listed only where it is open.
  const key = `${home}\u0000${session.cwd ?? ''}\u0000${session.cliVersion ?? ''}`
  const now = options.now ?? Date.now
  const hit = cached.get(key)
  if (hit && now() - hit.at < CACHE_MS) return Promise.resolve(hit.lists)
  const running = reading.get(key)
  if (running) return running
  if ([...left.values()].filter((of) => of === home).length >= MAX_LEFT_IN_HOME) return Promise.resolve(hit?.lists ?? null)
  // Its folder asked first (lib/folderCheck.ts): on Windows in the core's process, where Claude Code started in a share
  // whose computer does not answer holds the whole core for 43 s. Such a folder has what was listed last, or none. The
  // picker and the `/` list are a person's, so it is asked with a call, never from memory.
  const cwd = session.cwd ?? undefined
  const read = Promise.all([cwd ? checkFolderAgain(cwd) : 'folder' as const, shellPathSoon()])
    .then(([answer]) => answer === 'not-answering' ? hit?.lists ?? null : readOnce(home, cwd, options, (lists) => cached.set(key, { at: now(), lists })))
    .finally(() => reading.delete(key))
  reading.set(key, read)
  return read
}

/** Settles at its answer, or with null after [timeoutMs]: one that answers later is still kept ([keep]). */
function readOnce(
  home: string,
  cwd: string | undefined,
  { start = startEngine, timeoutMs = 15_000, claudePath = engineBin('claude') }: ClaudeListOptions,
  keep: (lists: ClaudeLists) => void,
): Promise<ClaudeLists | null> {
  const env = withEnginePath(oneShotParentEnv())
  // Only a moved home is named: the default one is Claude Code's own default, and naming it would move where it
  // looks for `.claude.json` (CLAUDE_CONFIG_DIR replaces the home folder for that file too).
  if (home !== join(accountHome(), '.claude')) env.CLAUDE_CONFIG_DIR = home
  let engine: EngineProcess
  try {
    engine = start({
      file: claudePath,
      args: [
        '-p', '--settings', '{"disableAllHooks":true}', '--strict-mcp-config', '--no-session-persistence',
        '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      ],
      env, cwd, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore',
    })
  } catch {
    return Promise.resolve(null)
  }
  const { child, pid, ended } = engine
  const { stdin, stdout } = child
  // Out of fds, nothing started.
  if (!stdin || !stdout) return ended.then(() => null)

  return new Promise((resolve) => {
    const lines = createInterface({ input: stdout })
    // Whatever it still writes is read and dropped: a full pipe would hold its end.
    const drop = () => {
      stdout.off('data', count)
      lines.close()
      stdout.resume()
    }
    let received = 0
    // After the lines, so an answer in the chunk that passes the bound still counts.
    const count = (chunk: Buffer) => {
      received += chunk.length
      if (received > MAX_UNANSWERED_BYTES) drop()
    }
    stdout.on('data', count)
    let answered = false, closed = false, running = true
    const unanswered = setTimeout(() => resolve(null), timeoutMs).unref()
    let timer: AwakeTimeout | undefined
    const after = (ms: number, then: () => void) => {
      timer?.cancel()
      timer = awakeTimeout(then, ms, { tickMs: 1_000 })
    }
    const close = () => {
      closed = true
      waiting.delete(engine)
      stdin.end()
      after(LEFT_MS, leave)
    }
    const leave = () => {
      drop()
      // Ended, its output held open by what it started: nothing of it is left but that.
      if (!running) return
      left.set(engine, home)
      console.log(`[lists] claude left running · pid ${pid}`)
    }
    after(UNANSWERED_MS, close)
    const answer = (lists: ClaudeLists | null) => {
      answered = true
      clearTimeout(unanswered)
      if (lists) keep(lists)
      drop()
      resolve(lists)
      if (!running) timer?.cancel()
      else if (!closed && waiting.size >= MAX_WAITING) close()
      else if (!closed) {
        waiting.add(engine)
        after(RENEW_MS, close)
      }
    }
    void ended.then(() => {
      running = false
      waiting.delete(engine)
      // Until it has answered, what it wrote before its end can still be read.
      if (answered) timer?.cancel()
      if (left.delete(engine)) console.log(`[lists] claude ended · pid ${pid}`)
    })
    // Only once its output is read, so an answer written just before it exits still counts.
    child.once('close', () => {
      timer?.cancel()
      clearTimeout(unanswered)
      resolve(null)
    })
    // One gone before the request is written, or an output that breaks: its close or the 15 s say so. The lines give the
    // output's error again while they are read, and unheard it would end this process.
    for (const pipe of [stdin, stdout, lines]) pipe.on('error', () => {})
    lines.on('line', (line) => {
      // What is left of a chunk is given even once the lines are closed.
      if (answered) return
      let message: unknown
      try { message = JSON.parse(line) } catch { return }
      const response = record(record(message)?.response)
      if (record(message)?.type !== 'control_response' || response?.request_id !== REQUEST_ID) return
      const reply = response.subtype === 'success' ? record(response.response) : null
      const lists = reply && { models: parseClaudeModelList(reply.models), commands: parseClaudeCommandList(reply.commands) }
      answer(lists && (lists.models || lists.commands) ? lists : null)
    })
    stdin.write(`${JSON.stringify({ type: 'control_request', request_id: REQUEST_ID, request: { subtype: 'initialize' } })}\n`)
  })
}

/** Claude Code's rows, kept to what a picker shows; a malformed row is dropped, a list with none left is null. */
export function parseClaudeModelList(raw: unknown): ClaudeListedModel[] | null {
  if (!Array.isArray(raw)) return null
  const models: ClaudeListedModel[] = []
  for (const row of raw) {
    const entry = record(row)
    if (!entry || entry.disabled === true) continue
    const value = text(entry.value), displayName = text(entry.displayName)
    if (!value || !displayName || !/^[A-Za-z0-9._:[\]-]+$/.test(value)) continue
    const efforts = entry.supportsEffort === true && Array.isArray(entry.supportedEffortLevels)
      ? entry.supportedEffortLevels.filter((e): e is string => typeof e === 'string' && /^[a-z]{2,16}$/.test(e))
      : []
    models.push({ value, displayName, description: text(entry.description) ?? '', efforts })
  }
  return models.length ? models : null
}

/**
 * Claude Code's own commands that do nothing a chat can show: each opens a menu or a dialog on its screen, which waits
 * for keys a chat never sends (`/config`, `/resume`), or prints to its screen alone (`/context`, `/usage`). The chat's
 * `/` list leaves them out; `/model` and `/effort` stay, as the phone opens its own Model sheet for
 * them. Claude Code reports its commands and its skills alike (every row `builtin`), so what is left out is named:
 * from 2.1.283's list, and the commands earlier releases had.
 */
const SCREEN_ONLY = new Set([
  'add-dir', 'advisor', 'agents', 'auto-mode-setup', 'autocompact', 'bashes', 'color', 'config', 'context', 'cost',
  'design-consent', 'design-revoke', 'doctor', 'exit', 'export', 'extra-usage', 'fast', 'focus', 'heapdump', 'help',
  'hooks', 'ide', 'import', 'insights', 'keybindings', 'list-agents', 'login', 'logout', 'mcp', 'memory', 'output-style',
  'permissions', 'plugin', 'privacy-settings', 'quit', 'release-notes', 'reload-plugins', 'reload-skills', 'rename',
  'resume', 'rewind', 'skill-doctor', 'status', 'statusline', 'tasks', 'team-onboarding', 'terminal-setup', 'theme',
  'todos', 'upgrade', 'usage', 'usage-credits', 'vim', 'workflow-launch-exec',
])

/**
 * Claude Code's commands a chat can use, kept to what a `/` list shows: its skills, the commands that start a turn
 * (`/review`, `/init`), and those the phone answers itself (`/model`). Those that act only on its screen are left out
 * ([SCREEN_ONLY]), and so are a name a person could not type and Claude Code's internal ones (`__remote-workflow`); a
 * skill's long description is cut to its first line's start.
 */
export function parseClaudeCommandList(raw: unknown): ClaudeListedCommand[] | null {
  if (!Array.isArray(raw)) return null
  const commands: ClaudeListedCommand[] = []
  const seen = new Set<string>()
  for (const row of raw) {
    const entry = record(row)
    const name = typeof entry?.name === 'string' ? entry.name : ''
    if (!/^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/.test(name) || seen.has(name) || SCREEN_ONLY.has(name)) continue
    seen.add(name)
    commands.push({ name, description: clip(entry!.description, 160), argumentHint: clip(entry!.argumentHint, 60) })
    if (commands.length >= MAX_COMMANDS) break
  }
  return commands.length ? commands : null
}

/** The first line of [v], at most [max] characters; empty for anything else. */
function clip(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  const line = v.trim().split('\n', 1)[0]!.trim()
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() && v.length <= 256 ? v.trim() : null)
const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
