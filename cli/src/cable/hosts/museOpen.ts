/**
 * The Muse Code conversations open in this computer's processes, for the devices' open scan. Muse keeps a record of each
 * open session, `<home>/runtime/muse/sessions/<session id>.json`, made as its screen opens and naming its process
 * (`process_generation_hint: "pid=47"`, measured on 1.5.5): the one word of a Muse nobody has typed into yet, whose first
 * hook comes with its first prompt. `/clear` replaces it by the new session's; a Muse that was killed leaves its own.
 * On Windows 1.5.5 keeps none: there the caller of its hooks says which process has which (MuseCallers).
 *
 * ⌘P's reader (externals/muse.ts) knows an open Muse by its arguments alone, and stays so: what it may take over is its
 * own question.
 */
import { readdirSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { openTranscript } from '../../engines/kit/transcriptOpen.js'
import { join } from 'node:path'
import type { AgentCommandOwnershipSnapshot } from '../../lib/engineBin.js'
import { engineProcessMatch } from '../../lib/processTable.js'
import { museTurnOpen, readMuseHead } from '../../lib/sessionSearch/externals/muse.js'
import { parseLine, record, text, UUID } from '../../lib/sessionSearch/externals/support.js'
import { type ExternalProvider, type ExternalSession, type OwnerClaim, type ProcessView, type RunningProcess, UNSETTLED } from '../../lib/sessionSearch/externals/types.js'

/** As many as the devices list (observed.ts MAX_SESSIONS). */
const RECORDS_MAX = 200
/** A record is about 230 bytes. */
const RECORD_BYTES = 8 * 1024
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
/** Parents looked at for Harness's own terminal host. */
const PARENTS_MAX = 32
/** A process row carries no file identity (externals/muse.ts). */
const NO_FILE_OWNERS: AgentCommandOwnershipSnapshot = {
  cursorFileKeys: new Set(), grokFileKeys: new Set(), conflictingFileKeys: new Set(),
  agentCandidates: [], cursorAgentCandidates: [], grokCandidates: [],
}

export const museRecords = (home: string): string => join(home, 'runtime', 'muse', 'sessions')

/** Whether [row] is a Muse. */
export const isMuse = (row: RunningProcess): boolean => engineProcessMatch(row, 'muse', NO_FILE_OWNERS).score > 0

/** Whether [row] is a Muse at a screen: its command, past its options and their values, is not one of NO_SCREEN. */
function atScreen(row: RunningProcess & { nativeArgv?: readonly string[] }): boolean {
  let value = false
  for (const word of (row.nativeArgv ?? row.args.trim().split(/\s+/)).slice(1)) {
    if (NO_SCREEN.has(word)) return false
    if (!word.startsWith('-') && !value) return true
    value = word.startsWith('-') && !word.includes('=')
  }
  return true
}

/** Which process each conversation's hooks came from, the newest 200: a hook's caller is its Muse. In memory alone, so after a
 *  restart the next hook says it again. */
export class MuseCallers {
  private readonly told = new Map<string, { pid: number; at: number }>()

  tell(sessionId: string, pid: number, at: number): void {
    for (const [id, known] of this.told) if (known.pid === pid || id === sessionId) this.told.delete(id)
    this.told.set(sessionId, { pid, at })
    if (this.told.size > RECORDS_MAX) this.told.delete(this.told.keys().next().value!)
  }

  of(sessionId: string): { pid: number; at: number } | null { return this.told.get(sessionId) ?? null }
  all(): Array<{ id: string; pid: number; at: number }> { return [...this.told].map(([id, known]) => ({ id, ...known })) }
}

/** Whether [row] had started when a record of it was made [at]: one older was left by another that had its pid before. */
export const startedBy = (row: RunningProcess, at: number): boolean => row.started !== undefined && row.started <= at + START_SLACK_MS

/** The process [sessionId]'s record names, and when it was made; null for none, or one not of this shape. */
export async function museRecord(home: string, sessionId: string): Promise<{ pid: number; at: number } | null> {
  if (!UUID.test(sessionId)) return null
  const file = join(museRecords(home), `${sessionId}.json`)
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > RECORD_BYTES) return null
    const row = record(parseLine(await readFile(file, 'utf8')))
    const pid = /^pid=([1-9]\d{0,9})$/.exec(text(row?.process_generation_hint))?.[1]
    return row?.session_id === sessionId && pid ? { pid: Number(pid), at: info.mtimeMs } : null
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

/** What an idle Muse writes past its turn's end (1.5.5, measured): its folder's branch, and a `/` command. */
const IDLE_KINDS: ReadonlySet<unknown> = new Set(['workspace_branch', 'command_invoked', 'goal_handoff_safety'])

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
      if (record(row?.stream)?.id !== sessionId) continue
      const kind = payload?.kind
      if (kind === 'session_end') return null
      if (inShell) inShell = kind !== 'user_shell_command'
      else if (kind === 'user_shell_result') inShell = true
      else if (kind === 'run') {
        if (unsure || record(payload?.event)?.kind !== 'terminal') return 'working'
        return { log, length: size, written: `w:${mtimeNs / 100n + UNIX_IN_FILE_TIME}`, still: Date.now() - Number(mtimeNs / 1_000_000n) }
      } else if (!IDLE_KINDS.has(kind)) unsure = true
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

/** Tells [opened] each session whose record comes in [home] from now on, pushed by [watch] on the nearest folder of theirs
 *  there is (folderWatch.ts). Those there already are the scan's. Returns its stop. */
export function watchMuse(
  home: string, opened: (sessionId: string) => void, watch: (folders: readonly string[], changed: () => void) => () => void,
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
  return watch([museRecords(home), join(home, 'runtime', 'muse'), join(home, 'runtime'), home], () => {
    const now = listed()
    const fresh = [...now].filter((id) => !known.has(id))
    known = now
    fresh.forEach(opened)
  })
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

export function openMuse(options: { home(): string; callers: MuseCallers }): ExternalProvider {
  /** The rows of the last look's conversations: what the scan lists of them. */
  let rows: ExternalSession[] = []
  return {
    engine: 'muse',
    scan: async () => rows,
    async owners(view: ProcessView): Promise<OwnerClaim[]> {
      const home = options.home()
      const ids = sessionsOf(await readdir(museRecords(home)).catch(() => []))
      const found: ExternalSession[] = []
      // An id begins with when it was made, so the newest sort last.
      const records = (await Promise.all(ids.sort().slice(-RECORDS_MAX).map(async (id) => ({ id, record: await museRecord(home, id) }))))
        .flatMap(({ id, record: kept }) => kept ? [{ id, ...kept }] : []).concat(options.callers.all())
      if (!records.length) {
        rows = found
        return []
      }
      const byPid = new Map((await view.list()).map((row) => [row.pid, row]))
      const newest = new Map<number, { id: string; pid: number; at: number }>()
      for (const told of records) {
        const row = byPid.get(told.pid)
        if (!row || !startedBy(row, told.at) || !isMuse(row) || !atScreen(row) || !view.alive(row.pid) || underHarness(row, byPid)) continue
        if ((newest.get(told.pid)?.at ?? 0) <= told.at) newest.set(told.pid, told)
      }
      const claims: OwnerClaim[] = []
      for (const { id, pid, at } of newest.values()) {
        const log = await museLog(home, id)
        const head = log === null ? null : await readMuseHead(log, id).catch(() => null)
        const cwd = head && head !== UNSETTLED ? head.cwd : (await view.cwds([pid])).get(pid)
        if (cwd) found.push({ sessionId: id, engine: 'muse', cwd, origin: 'terminal', title: '', mtime: at, transcriptPath: log })
        // With no log yet its id, which finds the one that comes (busy).
        claims.push({ sessionId: id, pid, record: log ?? id })
      }
      // At the end alone: a look that lists while this one runs keeps the last one's.
      rows = found
      return claims
    },
    async busy({ record: claimed }) {
      const log = UUID.test(claimed) ? await museLog(options.home(), claimed) : claimed
      // With no log yet no turn has run, nor with none in a log read whole.
      if (log === null) return false
      const open = await museTurnOpen(log)
      return open ?? (await stat(log).then(({ size }) => size < TURN_BYTES, () => false) ? false : null)
    },
  }
}
