/**
 * The Muse Code conversations open in this computer's processes, for the devices' open scan. Muse keeps a record of each
 * open session, `<home>/runtime/muse/sessions/<session id>.json`, made as its screen opens and naming its process
 * (`process_generation_hint: "pid=47"`, measured on 1.5.5): the one word of a Muse nobody has typed into yet, whose first
 * hook comes with its first prompt. `/clear` replaces it by the new session's; a Muse that was killed leaves its own.
 * On Windows 1.5.5 keeps none: there a hook's caller is the process, and the log says whether it is open (MuseTold). Before
 * its first hook a Muse there is listed by its process alone (`process:<pid>:<start>`), at its folder, until that hook
 * names its conversation (observed.ts joins the two).
 *
 * ⌘P's reader (externals/muse.ts) knows an open Muse by its arguments alone, and stays so: what it may take over is its
 * own question.
 */
import { existsSync, readdirSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { openTranscript } from '../../engines/kit/transcriptOpen.js'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { accountHome } from '../../lib/accountHome.js'
import type { AgentCommandOwnershipSnapshot } from '../../lib/engineBin.js'
import { engineProcessMatch } from '../../lib/processTable.js'
import { museTurnOpen } from '../../lib/sessionSearch/externals/muse.js'
import { absoluteFolder, epochMs, parseLine, record, text, UUID } from '../../lib/sessionSearch/externals/support.js'
import { EXTERNAL_ENGINES, type ExternalProvider, type ExternalSession, type OwnerClaim, type ProcessView, type RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { forEachLine } from '../../lib/transcriptLines.js'

/** As many as the devices list (observed.ts MAX_SESSIONS). */
const RECORDS_MAX = 200
/** A record is about 230 bytes. */
const RECORD_BYTES = 8 * 1024
/** Hook callers kept of one conversation: its Muse, and on Windows a shell of a moment for each climb that failed. */
const CALLERS_MAX = 20
/** The lines that say a conversation is opened or left, by their first bytes. */
const OPEN_KINDS = /session_end|session_started|"kind":"metadata"/
/** How far back a turn's start is looked for (externals/muse.ts museTurnOpen). */
const TURN_BYTES = 4 * 1024 * 1024
/** `ps` gives a start to the second, and a record is made within one of it. */
const START_SLACK_MS = 1_000
/** What `museStands` reads of a log's end: past its last turn an idle Muse writes a few short lines. */
const STANDS_BYTES = 256 * 1024
/** 1970 in Windows' file time, which counts 100 ns from 1601. */
const UNIX_IN_FILE_TIME = 116_444_736_000_000_000n
/** Muse's commands that run a conversation with no screen of its own (`muse --help`): it keeps a record and runs its hooks
 *  all the same, and is no agent anybody watches. */
const NO_SCREEN = new Set(['exec', 'serve', 'acp'])
/** All of its commands but `resume`: none opens a conversation of its own at a screen (`attach` shows one that another Muse
 *  holds). For a process that nothing else says holds one: on Windows alone, whose command line keeps the quotes around a
 *  prompt that begins with such a word. */
const NO_CONVERSATION = new Set([...NO_SCREEN, 'config', 'export', 'trace', 'model-profile', 'skills', 'voice', 'plugins', 'sandbox', 'schema',
  'attach', 'session-message', 'sessions', 'mcp', 'auth', 'login', 'logout', 'usage', 'init'])
/** Parents looked at for Harness's own terminal host. */
const PARENTS_MAX = 32
/** Muses never prompted listed a look, as many as one folder read asks of the helper (support.ts processCwds). */
const UNPROMPTED_MAX = 32
/** A process row carries no file identity (externals/muse.ts). */
export const NO_FILE_OWNERS: AgentCommandOwnershipSnapshot = {
  cursorFileKeys: new Set(), grokFileKeys: new Set(), conflictingFileKeys: new Set(),
  agentCandidates: [], cursorAgentCandidates: [], grokCandidates: [],
}

export const museRecords = (home: string): string => join(home, 'runtime', 'muse', 'sessions')

/** The id a Muse never prompted is listed by: its process and that process's start, until its first hook. */
export const unpromptedId = (pid: number, started: number): string => `process:${pid}:${started}`
const UNPROMPTED = /^process:([1-9]\d{0,9}):(\d{1,16})$/

/** The process and start [sessionId] is the id of, where it is a Muse's never prompted. */
export function unprompted(sessionId: string): { pid: number; started: number } | null {
  const [, pid, started] = UNPROMPTED.exec(sessionId) ?? []
  return pid ? { pid: Number(pid), started: Number(started) } : null
}

/** Whether [row] is a Muse. */
export const isMuse = (row: RunningProcess): boolean => engineProcessMatch(row, 'muse', NO_FILE_OWNERS).score > 0

/** Whether [row] is a Muse at a screen: its command, past its options and their values, is not one of [without]. */
export function atScreen(row: Pick<RunningProcess, 'args'> & { nativeArgv?: readonly string[] }, without = NO_SCREEN): boolean {
  let value = false
  for (const word of (row.nativeArgv ?? row.args.trim().split(/\s+/)).slice(1)) {
    if (without.has(word)) return false
    if (!word.startsWith('-') && !value) return true
    value = word.startsWith('-') && !word.includes('=')
  }
  return true
}

/** A conversation open in process [pid] since [at], and its folder where its log told it. One that is [unsure] is listed, and
 *  nothing is typed into it. */
export interface MuseOpened { id: string; pid: number; at: number; cwd?: string; unsure?: true }

/** Whether [row] had started when a record of it was made [at]: one older was left by another that had its pid before. */
export const startedBy = (row: RunningProcess, at: number): boolean => row.started !== undefined && row.started <= at + START_SLACK_MS

/** Whether a process of [rows] is a Muse at a screen of the person's own, and was when something was written of it [at]. */
function museHeld(rows: readonly RunningProcess[]): (pid: number, at: number) => boolean {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  return (pid, at) => {
    const row = byPid.get(pid)
    return row !== undefined && startedBy(row, at) && isMuse(row) && atScreen(row) && !underHarness(row, byPid)
  }
}

/** One conversation hooks told of: its log as far as it was read, and what that said. */
interface Told {
  read: number
  /** Since when it is open; undefined once it ended, or before its log says so. */
  since?: number
  cwd?: string
  /** The callers of its hooks, by pid: when each was first heard, and last. */
  callers: Map<number, { first: number; last: number }>
}

/**
 * The conversations Muse's hooks told of, the newest 200. A hook's caller is its Muse, and the conversation's log says since
 * when it is open and when it was left, so no hook ties a running Muse to a conversation of before: one ended, one opened
 * before that Muse started, or one opened before the Muse's own. In memory alone: after a restart the next hook
 * says it again.
 */
export class MuseTold {
  private readonly told = new Map<string, Told>()
  constructor(private readonly home: () => string) {}

  /** A hook of [sessionId]'s came from process [pid], [at] now. */
  tell(sessionId: string, pid: number, at: number): void {
    const known = this.told.get(sessionId) ?? { read: 0, callers: new Map() }
    this.told.delete(sessionId)
    this.told.set(sessionId, known)
    if (this.told.size > RECORDS_MAX) this.told.delete(this.told.keys().next().value!)
    const first = known.callers.get(pid)?.first ?? at
    known.callers.delete(pid)
    known.callers.set(pid, { first, last: at })
    if (known.callers.size > CALLERS_MAX) known.callers.delete(known.callers.keys().next().value!)
  }

  /** The one open in each process of [rows], by the logs as they are now. */
  async open(rows: readonly RunningProcess[]): Promise<MuseOpened[]> {
    if (!this.told.size) return []
    const held = museHeld(rows)
    // One log at a time: each new one is read in pieces of a megabyte.
    for (const [id, told] of this.told) await this.readOn(id, told)
    const found = [...this.told].flatMap(([id, told]) => {
      const { since, cwd, callers } = told
      if (since === undefined) return []
      // Only a hook since it was opened says where: the first Muse heard, and a second makes it unsure.
      const named = [...callers].filter(([pid, { last }]) => last >= since - START_SLACK_MS && held(pid, since))
        .sort(([, a], [, b]) => a.first - b.first)
      return named.length ? [{ id, pid: named[0][0], at: since, cwd, ...(named.length > 1 && { unsure: true as const }) }] : []
    })
    // A Muse has one conversation at a time: the last opened, unsure where another was not left.
    const newest = new Map<number, MuseOpened>()
    for (const opened of found.sort((a, b) => a.at - b.at)) {
      newest.set(opened.pid, newest.has(opened.pid) ? { ...opened, unsure: true } : opened)
    }
    return [...newest.values()]
  }

  /** Reads what came to [id]'s log since the last time. */
  private async readOn(id: string, told: Told): Promise<void> {
    const log = await museLog(this.home(), id)
    let next: Pick<Told, 'read' | 'since' | 'cwd'> = { read: 0 }
    try {
      if (log === null) return
      const { size } = await stat(log)
      if (size >= told.read) next = { read: told.read, since: told.since, cwd: told.cwd }
      if (size === told.read) return
      next.read = (await forEachLine(log, next.read, ({ text: line }) => {
        const row = record(parseLine(line))
        const payload = record(row?.payload)
        if (record(row?.stream)?.id !== id) return
        if (payload?.kind === 'session_end') next.since = undefined
        if (payload?.kind === 'metadata' || payload?.kind === 'session_started') next.since = epochMs(row?.recorded_at) ?? undefined
        if (payload?.kind === 'metadata') next.cwd = absoluteFolder(record(payload.record)?.workspace_root) ?? undefined
      }, { skip: (head) => !OPEN_KINDS.test(head) })).end
    } catch {
      // Gone since it was found, or not to be read: no word of an open conversation.
      next = { read: 0 }
    } finally {
      Object.assign(told, { since: undefined, cwd: undefined, ...next })
    }
  }
}

/** The process [sessionId]'s record names, and when it was made; null for none, or one not of this shape. */
export async function museRecord(home: string, sessionId: string): Promise<MuseOpened | null> {
  if (!UUID.test(sessionId)) return null
  const file = join(museRecords(home), `${sessionId}.json`)
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > RECORD_BYTES) return null
    const row = record(parseLine(await readFile(file, 'utf8')))
    const pid = /^pid=([1-9]\d{0,9})$/.exec(text(row?.process_generation_hint))?.[1]
    return row?.session_id === sessionId && pid ? { id: sessionId, pid: Number(pid), at: info.mtimeMs } : null
  } catch {
    // Gone since it was listed, or not to be read: no word of an open session.
    return null
  }
}

/** The folder of the day a session was made in, which its id says (UUIDv7). By the date where it was made, which this
 *  computer may have left since: UTC's day, or the one beside it. */
function days(sessionId: string): string[] {
  const at = Number.parseInt(sessionId.slice(0, 8) + sessionId.slice(9, 13), 16)
  return [0, 1, -1].map((beside) => new Date(at + beside * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '/'))
}

/** [sessionId]'s log, which is there from its first prompt. */
export async function museLog(home: string, sessionId: string): Promise<string | null> {
  if (!UUID.test(sessionId)) return null
  for (const day of days(sessionId)) {
    const path = join(home, 'sessions', ...day.split('/'), sessionId, 'session.jsonl')
    if (await stat(path).then((info) => info.isFile(), () => false)) return path
  }
  return null
}

/** A log that says its turn is over: its length and last write (`w:` and Windows' file time), and for how long it stood still. */
export interface MuseStands { log: string; length: number; written: string; still: number }

/** What an idle Muse writes past its turn's end (1.5.5, measured): its folder's branch, and a `/` command that only shows
 *  or sets something. Another command may be at work (`/compact`), which its log does not say. */
const IDLE_KINDS: ReadonlySet<unknown> = new Set(['workspace_branch', 'goal_handoff_safety'])
const IDLE_COMMANDS: ReadonlySet<unknown> = new Set([
  '/copy', '/cron', '/effort', '/help', '/hud', '/keymap', '/mcp', '/model', '/permissions', '/skills', '/status',
  '/subagents', '/tasks', '/theme', '/usage', '/workflows',
])

/** Whether [row] is the one line Muse writes as [sessionId]'s permissions change: it names no stream, what it holds does. */
function permissionsChanged(row: Record<string, unknown> | null | undefined, sessionId: string): boolean {
  const held = row?.retained_frame === 'session_permission_transaction' && Array.isArray(row.children) ? row.children : []
  return held.length > 0 && held.every((child) => {
    const inner = record(parseLine(String(record(child)?.record_json)))
    return record(inner?.stream)?.id === sessionId && String(inner?.payload_type).startsWith('runtime.session.permission_')
  })
}

/**
 * Whether [sessionId] stands at its prompt, by its log: null before its first prompt and once it ended (`/clear`, closed),
 * and `working` in a turn, at a question, in a shell line of the person's, or where it cannot be told: any kind past the
 * turn's end but IDLE_KINDS may be the next one beginning. A `!` line ends by its own result, as no hook tells it.
 */
export async function museStands(home: string, sessionId: string): Promise<MuseStands | 'working' | null> {
  const log = await museLog(home, sessionId)
  const handle = log === null ? null : await openTranscript(log)
  if (log === null || !handle) return null
  try {
    const { size: length, mtimeNs } = await handle.stat({ bigint: true })
    const size = Number(length)
    const bytes = Buffer.alloc(Math.min(size, STANDS_BYTES))
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, size - bytes.length)
    const lines = bytes.toString('utf8', 0, bytesRead).split('\n')
    // A line still being written, or a log cut meanwhile.
    if (bytesRead !== bytes.length || lines.pop() !== '') return 'working'
    let unsure = false
    let inShell = false
    for (const line of lines.reverse()) {
      const row = record(parseLine(line))
      const payload = record(row?.payload)
      const stream = record(row?.stream)?.id
      // A line that cannot be read, or says nothing of whose it is.
      if (stream === undefined && !permissionsChanged(row, sessionId)) unsure = true
      if (stream !== sessionId) continue
      const kind = payload?.kind
      if (kind === 'session_end') return null
      if (inShell && record(payload?.event)?.kind === 'started' && kind === 'run') return 'working'
      if (inShell) inShell = kind !== 'user_shell_command'
      else if (kind === 'user_shell_result') inShell = true
      else if (kind === 'run') {
        if (unsure || record(payload?.event)?.kind !== 'terminal') return 'working'
        return { log, length: size, written: `w:${mtimeNs / 100n + UNIX_IN_FILE_TIME}`, still: Date.now() - Number(mtimeNs / 1_000_000n) }
      } else if (!IDLE_KINDS.has(kind) && !(kind === 'command_invoked' && IDLE_COMMANDS.has(record(payload?.record)?.command))) unsure = true
    }
    return size > bytes.length ? 'working' : null
  } finally {
    await handle.close()
  }
}

/** Whether [sessionId]'s last turn is over, by its log: Muse sends Stop with its answer, and then may check for a while that
 *  the task is finished. One that cannot be told is over, as its Stop says. */
export async function museOver(home: string, sessionId: string): Promise<boolean> {
  return await museTurnOpen(await museLog(home, sessionId) ?? '') !== true
}

/** The sessions the records [names] are of. */
const sessionsOf = (names: readonly string[]): string[] =>
  names.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)).filter((id) => UUID.test(id))

/** [home]'s [folder], and each folder above it up to the person's [profile], nearest first: what a watch waits on, so the
 *  first Muse ever on this computer is told too, none of its folders there yet. With [home] kept elsewhere: up to it. */
function foldersTo(home: string, folder: string, profile: string): string[] {
  const under = relative(profile, home)
  const top = under && !under.startsWith('..') && !isAbsolute(under) ? profile : home
  // Whole paths: one said from where the process runs has no folder above '.', and the list would never end.
  const folders = [resolve(folder)]
  // As paths, not as text: a slash at the end, or on Windows another letter case, is the same folder.
  while (relative(top, folders.at(-1)!)) folders.push(dirname(folders.at(-1)!))
  return folders
}

/** Tells [opened] each session whose record comes in [home] from now on, pushed by [watch] on the nearest folder of theirs
 *  there is (folderWatch.ts, foldersTo). Never the profile itself: on macOS a watch there is woken by every write below
 *  it, and ~/.local, where Harness's own command goes, is there before Muse. Those there already are the scan's. Returns
 *  its stop. */
export function watchMuse(
  home: string, opened: (sessionId: string) => void, watch: (folders: readonly string[], changed: () => void) => () => void,
  profile = accountHome(),
): () => void {
  const listed = (): Set<string> => {
    try {
      return new Set(sessionsOf(readdirSync(museRecords(home))))
    } catch {
      // Not made yet, or gone.
      return new Set()
    }
  }
  let known = listed()
  const folders = foldersTo(home, museRecords(home), profile).filter((folder) => relative(profile, folder))
  return watch(folders, () => {
    const now = listed()
    const fresh = [...now].filter((id) => !known.has(id))
    known = now
    fresh.forEach(opened)
  })
}

/** Where Muse 1.5.5 writes a file within a second of each start, on Windows before any question too (measured). */
const museStarts = (home: string): string => join(home, 'local-tracing', 'bootstrap')

/**
 * Tells [started] at each change in the folder Muse writes a file to as it starts (museStarts), pushed by [watch] on the
 * nearest folder of it there is (folderWatch.ts, foldersTo), up to the profile itself: Muse on Windows is installed
 * elsewhere, so ~/.local may not be there, and a watch there is not woken from below. Whatever changes there is told, once that folder is there: a
 * Muse that names its file otherwise is still told, and one that keeps it elsewhere is found by the next scan. Returns
 * its stop.
 */
export function watchMuseStarts(
  home: string, started: () => void, watch: (folders: readonly string[], changed: (file?: string) => void) => () => void,
  profile = accountHome(),
): () => void {
  const folders = foldersTo(home, museStarts(home), profile)
  return watch(folders, () => { if (existsSync(folders[0])) started() })
}

/** What Muse last said in [sessionId]'s last turn of [lines], a log's: after its last tool call, or before it where the
 *  turn ended on one. The log mirrors other streams' records too, which are not its own (externals/muse.ts). */
export function lastMuseAnswer(lines: readonly string[], sessionId: string): string | undefined {
  let said: string[] = []
  let before: string[] = []
  for (const line of lines) {
    const row = record(parseLine(line))
    const payload = record(row?.payload)
    if (record(row?.stream)?.id !== sessionId || payload?.kind !== 'run') continue
    const event = record(payload.event)
    if (event?.kind === 'started') said = before = []
    else if (event?.kind === 'assistant_message_committed' && text(event.text).trim()) said = [...said, text(event.text).trim()]
    else if (event?.kind === 'assistant_tool_calls_committed') [before, said] = [[...before, ...said], []]
  }
  return (said.length ? said : before).join('\n\n') || undefined
}

/** Whether [row] was started by an agent: one of its parents is an engine's process, another Muse's too, whose shell an
 *  agent runs commands in. Muse's own launchers (`muse.cmd`, its PowerShell script) are no engine's. Its parents as
 *  underHarness reads them. */
function underAgent(row: RunningProcess, byPid: ReadonlyMap<number, RunningProcess>): boolean {
  for (let step = 0, child = row; step < PARENTS_MAX; step++) {
    const parent = byPid.get(child.ppid)
    if (!parent || (parent.started ?? 0) > (child.started ?? Infinity)) return false
    // Command Code's program is `cmd` by name, and Windows' shell can be started as that: it is told by its image.
    if (!/^cmd\.exe$/i.test(parent.executable)
      && EXTERNAL_ENGINES.some((engine) => engineProcessMatch(parent, engine, NO_FILE_OWNERS).score > 0)) return true
    child = parent
  }
  return false
}

/** Whether [row] runs under Harness's terminal host: an agent of Harness's own. A tmux pane's is told by its terminal.
 *  Windows hands a freed pid to the next process and leaves the child's word of its parent: one that started later is none. */
function underHarness(row: RunningProcess, byPid: ReadonlyMap<number, RunningProcess>): boolean {
  for (let step = 0, child = row; step < PARENTS_MAX; step++) {
    const parent = byPid.get(child.ppid)
    if (!parent || (parent.started ?? 0) > (child.started ?? Infinity)) return false
    if (/^harness-pty(?:\.exe)?$/i.test(parent.executable)) return true
    child = parent
  }
  return false
}

export function openMuse(options: { home(): string; told: MuseTold; platform?: NodeJS.Platform }): ExternalProvider {
  const windows = (options.platform ?? process.platform) === 'win32'
  /** The rows of the last look's conversations: what the scan lists of them. */
  let rows: ExternalSession[] = []
  return {
    engine: 'muse',
    scan: async () => rows,
    async owners(view: ProcessView): Promise<OwnerClaim[]> {
      const home = options.home()
      const ids = sessionsOf(await readdir(museRecords(home)).catch(() => []))
      const found: ExternalSession[] = []
      const rowsNow = await view.list()
      const held = museHeld(rowsNow)
      // An id begins with when it was made, so the newest sort last.
      const records = (await Promise.all(ids.sort().slice(-RECORDS_MAX).map((id) => museRecord(home, id)))).filter((opened) => opened !== null)
      const newest = new Map<number, MuseOpened>()
      for (const opened of [...records.filter(({ pid, at }) => held(pid, at)), ...await options.told.open(rowsNow)]) {
        if (view.alive(opened.pid) && (newest.get(opened.pid)?.at ?? 0) <= opened.at) newest.set(opened.pid, opened)
      }
      // On Windows a Muse at a screen of the person's that no record or hook names: one never prompted.
      if (windows) {
        const byPid = new Map(rowsNow.map((row) => [row.pid, row]))
        const unnamed = rowsNow.filter((row) => !newest.has(row.pid) && row.started !== undefined && isMuse(row) && atScreen(row, NO_CONVERSATION)
          && !underHarness(row, byPid) && !underAgent(row, byPid) && view.alive(row.pid))
        for (const row of unnamed.slice(0, UNPROMPTED_MAX)) newest.set(row.pid, { id: unpromptedId(row.pid, row.started!), pid: row.pid, at: row.started! })
      }
      const claims: OwnerClaim[] = []
      for (const { id, pid, at, cwd: told } of newest.values()) {
        const log = await museLog(home, id)
        // Windows says no process's folder: there it is the log's.
        const cwd = told ?? (await view.cwds([pid])).get(pid)
        if (cwd) found.push({ sessionId: id, engine: 'muse', cwd, origin: 'terminal', title: '', mtime: at, transcriptPath: log })
        // With no log yet its id, which finds the one that comes (busy). One never prompted is its folder alone.
        if (cwd || !unprompted(id)) claims.push({ sessionId: id, pid, record: log ?? id })
      }
      // At the end alone: a look that lists while this one runs keeps the last one's.
      rows = found
      return claims
    },
    async busy({ record: claimed }) {
      // Never prompted: no turn has run.
      if (unprompted(claimed)) return false
      const log = UUID.test(claimed) ? await museLog(options.home(), claimed) : claimed
      // With no log yet no turn has run, nor with none in a log read whole.
      if (log === null) return false
      const open = await museTurnOpen(log)
      return open ?? (await stat(log).then(({ size }) => size < TURN_BYTES, () => false) ? false : null)
    },
  }
}
