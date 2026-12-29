/**
 * What every provider reads with: bounded file reads, a scan's memo, and the machine's processes.
 * Each system call here is small, read-only, and has a timeout.
 */

import { execFile } from 'node:child_process'
import type { Dirent } from 'node:fs'
import { readdir, readFile, readlink, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path'

import { openTranscript } from '../../../engines/kit/transcriptOpen.js'
import { isHarnessSession, paneOwnerFormat } from '../../harnessSessionLabel.js'
import { lstartMs } from '../../lstart.js'
import { patientExec } from '../../patientExec.js'
import { startMarkerMs } from '../../processProof.js'
import { processRows } from '../../processTable.js'
import { asksTmux, heardTmuxServer } from '../../tmux.js'
import { TMUX_SERVER_FORMAT, tmuxServerIn } from '../../paneServers.js'
import { tmuxFeatures } from '../../tmuxVersion.js'
import { type AgentCommandOwnershipSnapshot, agentCommandOwnershipSnapshot, agentCommandOwnershipSnapshotAsync } from '../../engineBin.js'
import { WINDOWS_FILES_MAX_PIDS, windowsOpenFiles, type WindowsFilesRead, type WindowsOpenFiles } from '../../windows/openFiles.js'
import { windowsStartTime } from '../../windows/treeKill.js'
import { type ProcessView, type RunningProcess, type ScanContext, UNSETTLED } from './types.js'
import { externalReadFailed } from '../evidence.js'
import { accountHome } from '../../accountHome.js'

/** A folder's entries, or none when it is missing or unreadable. */
export async function entries(dir: string): Promise<Dirent[]> {
  return readdir(dir, { withFileTypes: true }).catch(error => { externalReadFailed(error, 'folder'); return [] })
}

/** Up to [bytes] from the start of a file; '' when it cannot be read. */
export async function readHead(path: string, bytes: number): Promise<string> {
  const handle = await openTranscript(path).catch(error => { externalReadFailed(error, 'file'); return null })
  if (!handle) return ''
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

/** Up to [bytes] from the end of a file; '' when it cannot be read. */
export async function readTail(path: string, bytes: number): Promise<string> {
  const handle = await openTranscript(path).catch(error => { externalReadFailed(error, 'file'); return null })
  if (!handle) return ''
  try {
    const { size } = await handle.stat()
    const length = Math.min(size, bytes)
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, size - length)
    return buffer.toString('utf8')
  } finally {
    await handle.close()
  }
}

/** A file's first line, whole, when it fits in [bytes]; null otherwise. */
export async function firstLine(path: string, bytes: number): Promise<string | null> {
  const text = await readHead(path, bytes)
  const newline = text.indexOf('\n')
  return newline < 0 ? null : text.slice(0, newline)
}

/** A file's text, or '' when it is missing or unreadable. */
export async function readText(path: string): Promise<string> {
  try {
    const handle = await openTranscript(path)
    try { return await handle.readFile('utf8') } finally { await handle.close() }
  } catch (error) {
    externalReadFailed(error, 'file')
    return ''
  }
}

/** A JSON file's value, or null when it is missing, unreadable or being written. */
export async function readJson(path: string): Promise<unknown> {
  try {
    const handle = await openTranscript(path)
    const value: unknown = JSON.parse(await handle.readFile('utf8').finally(() => handle.close()))
    if (value === null) externalReadFailed(new Error('null document'), 'record')
    return value
  } catch (error) {
    externalReadFailed(error, 'record')
    return null
  }
}

/** One JSON line's value, or null. */
export function parseLine(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

/** A file's size and change time, the fingerprint a memo is keyed on; null when it is not a file. */
export async function fileStamp(path: string): Promise<{ stamp: string; mtime: number } | null> {
  const info = await stat(path).catch(error => { externalReadFailed(error, 'file metadata'); return null })
  if (!info?.isFile()) return null
  return { stamp: `${info.size}:${info.mtimeMs}`, mtime: Math.floor(info.mtimeMs) }
}

/** An object's field when it is a non-empty string, else ''. */
export function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** A record, when [value] is one. */
export function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * An absolute folder, as a session records it. On Windows a drive folder (`C:\`, `C:/`): Claude Code writes its cwd
 * so there, and a `/`-only rule dropped every Windows session (Ken's VM, 2026-11-26). Never a share or a device path
 * (`\\server`, `\\?\`, `\\.\`, `//server`): the folder is later resolved and walked, and opening a share can reach
 * another machine.
 */
export function absoluteFolder(value: unknown, platform: NodeJS.Platform = process.platform): string | null {
  if (typeof value !== 'string') return null
  return (platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(value) : value.startsWith('/')) ? value : null
}

/** Epoch ms from seconds, milliseconds, microseconds or an ISO string; null for anything else. */
export function epochMs(value: unknown): number | null {
  if (typeof value === 'string') {
    if (/^\d+(?:\.\d+)?$/.test(value)) return epochMs(Number(value))
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  if (value < 1e11) return Math.round(value * 1000)
  if (value < 1e14) return Math.round(value)
  if (value < 1e17) return Math.round(value / 1000)
  return Math.round(value / 1e6)
}

/** Whether [path] is [dir] or inside it. */
export function within(dir: string, path: string): boolean {
  const rel = relative(resolve(dir), resolve(path))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export interface ScanMemo {
  context(): ScanContext
  /** Forgets whatever this scan did not ask for again. */
  prune(): void
}

/**
 * A scan's memory between scans: each key's last value, kept while its fingerprint holds. A first
 * scan reads everything once; later ones read only what changed.
 */
export function scanMemo(options: { excluded: readonly string[]; paceEvery?: number } = { excluded: [] }): ScanMemo {
  const kept = new Map<string, { fingerprint: string; value: unknown; settled?: boolean }>()
  let touched = new Set<string>()
  let reads = 0
  const every = options.paceEvery ?? 64
  return {
    context: () => ({
      memo: async <T>(key: string, fingerprint: string, read: () => Promise<T>): Promise<T> => {
        touched.add(key)
        const found = kept.get(key)
        if (found && found.fingerprint === fingerprint) return found.value as T
        const value = await read()
        kept.set(key, { fingerprint, value })
        return value
      },
      head: async <T>(key: string, stamp: string, read: () => Promise<T | null | typeof UNSETTLED>): Promise<T | null> => {
        touched.add(key)
        const found = kept.get(key)
        if (found && (found.settled || found.fingerprint === stamp)) return found.value as T | null
        const value = await read()
        const settled = value !== UNSETTLED
        kept.set(key, { fingerprint: stamp, value: settled ? value : null, settled })
        return settled ? value : null
      },
      excluded: (cwd) => options.excluded.some((dir) => within(dir, cwd)),
      pace: async () => {
        if (++reads % every === 0) await new Promise<void>((resolve) => setImmediate(resolve))
      },
    }),
    prune: () => {
      for (const key of [...kept.keys()]) if (!touched.has(key)) kept.delete(key)
      touched = new Set()
    },
  }
}

export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

type Run = (command: string, args: readonly string[], timeout: number) => Promise<string | null>

/** A command's output; what it printed even when it exits non-zero (lsof does, for a gone pid). */
export const run: Run = (command, args, timeout) => new Promise((resolve) => {
  execFile(command, [...args], { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    // lsof's documented empty match is exit 1 with no diagnostic. Timeouts, truncation and errors
    // remain unknown even if they produced a partial list; display callers retain their old answer.
    if (error && !(command === 'lsof' && Number(error.code) === 1 && !stderr)) externalReadFailed(error, 'process files')
    resolve(error && !stdout ? null : String(stdout))
  })
})

/** `lsof -F pn` output as files by pid. */
export function parseLsof(stdout: string): Map<number, string[]> {
  const files = new Map<number, string[]>()
  let pid = 0
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1)) || 0
      if (pid && !files.has(pid)) files.set(pid, [])
    } else if (pid && line.startsWith('n')) {
      files.get(pid)!.push(line.slice(1))
    }
  }
  return files
}

/** `ps -o pid=,tty=` output as each process's terminal (`/dev/ttys003`), or null for none. */
export function parseTtys(stdout: string): Map<number, string | null> {
  const ttys = new Map<number, string | null>()
  for (const line of stdout.split('\n')) {
    const [pid, tty] = line.trim().split(/\s+/)
    if (!pid) continue
    ttys.set(Number(pid), tty && !tty.startsWith('?') ? `/dev/${tty}` : null)
  }
  return ttys
}

/** The machine's processes, as the daemon's own process scan reads them (it repairs rewritten rows);
 *  none when `ps` could not be read. `startMarker` is the Windows `w:<FILETIME>` start, kept so a parent walk
 *  ends at a reused pid. `nativeArgv` is the PTY host's own `CommandLineToArgvW` split of a Windows command line,
 *  which a reader of that line takes instead of splitting `args` again. */
export async function listProcesses(
  read: typeof processRows = processRows,
): Promise<Array<RunningProcess & { startMarker?: string; nativeArgv?: readonly string[] }>> {
  const rows = await read()
  if (!rows) externalReadFailed(new Error('process table unavailable'), 'process table')
  return (rows ?? []).map((row) => {
    // A Windows start is a FILETIME (processProof.ts); any other is ps's lstart, read in its C form alone, as a tab's
    // proof reads it (lstart.ts).
    const started = windowsStartTime(row.startMarker) !== null ? startMarkerMs(row.startMarker) ?? undefined : lstartMs(row.startMarker)
    const generation = row.startTicks !== undefined ? `linux:${row.startTicks}` : started !== undefined ? `ps:${started}` : undefined
    return { pid: row.pid, ppid: row.parentPid, executable: row.executable, args: row.args,
      ...(row.commandPath !== undefined ? { commandPath: row.commandPath } : {}),
      ...(row.tty !== undefined ? { tty: row.tty } : {}),
      ...(row.other ? { other: true as const } : {}),
      ...(started !== undefined ? { started } : {}),
      ...(windowsStartTime(row.startMarker) !== null ? { startMarker: row.startMarker } : {}),
      ...(row.nativeArgv ? { nativeArgv: row.nativeArgv } : {}),
      ...(generation !== undefined ? { generation } : {}) }
  })
}

/**
 * Each of [pids]' working folder. Linux says it in /proc; macOS only through lsof, asked once for every pid
 * (`-a -d cwd`: that one descriptor) under the same timeout and output bound as its open files. A pid whose
 * folder cannot be read (gone, another user's) is left out: unknown, which admission reads as "may hold any".
 * Windows has neither: harness-pty files says it there, for at most 32 pids. Past that, or when its run fails, every
 * folder is unknown and the read is marked failed, so nobody takes the empty map for "no process works there".
 */
export async function processCwds(
  pids: readonly number[],
  exec: Run = run,
  os: NodeJS.Platform = process.platform,
  link: (path: string) => Promise<string> = readlink,
  files: WindowsFilesRead = windowsOpenFiles,
): Promise<Map<number, string>> {
  const cwds = new Map<number, string>()
  if (!pids.length) return cwds
  if (os === 'win32') {
    const read = new Set(pids).size > WINDOWS_FILES_MAX_PIDS ? null : await files(pids)
    if (!read) { externalReadFailed(new Error('process files unavailable'), 'process files'); return cwds }
    for (const [pid, row] of read) if (row.cwd) cwds.set(pid, row.cwd)
    return cwds
  }
  if (os === 'linux') {
    await Promise.all(pids.map(async (pid) => {
      const cwd = await link(`/proc/${pid}/cwd`).catch(() => null)
      if (cwd) cwds.set(pid, cwd)
    }))
    return cwds
  }
  for (const [pid, files] of parseLsof(await exec('lsof', ['-n', '-P', '-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], 3_000) ?? '')) {
    if (files[0]) cwds.set(pid, files[0])
  }
  return cwds
}

/**
 * A folder as one key whichever way it was spelled: a trailing slash, `..`, or a link (macOS's /tmp is
 * /private/tmp, and lsof reports the resolved one). A folder that cannot be resolved keeps its spelling.
 */
export async function folderKey(path: string): Promise<string> {
  const absolute = resolve(path)
  return realpath(absolute).catch(() => absolute)
}

/**
 * The git store a folder's repository shares with all its worktrees, read from disk without running git: the
 * first `.git` above it, a folder (the store itself) or a worktree's `gitdir:` file, whose
 * `<store>/worktrees/<name>` names the store two levels up. Null outside a repository. The walk stops at the
 * folder holding the homes, so a stray `.git` there cannot make every project one.
 */
export async function gitCommonDir(folder: string, stop: string = dirname(accountHome())): Promise<string | null> {
  const ceiling = await folderKey(stop)
  let dir = await folderKey(folder)
  for (let depth = 0; depth < 128 && dir !== ceiling; depth++) {
    const dotgit = join(dir, '.git')
    const found = await stat(dotgit).catch(() => null)
    if (found?.isDirectory()) return folderKey(dotgit)
    if (found?.isFile()) {
      const named = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(dotgit, 'utf8').catch(() => ''))?.[1]
      if (!named) return null
      const gitdir = resolve(dir, named)
      return folderKey(/[\\/]worktrees[\\/][^\\/]+[\\/]?$/.test(gitdir) ? dirname(dirname(gitdir)) : gitdir)
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * Whether a process working in [a] might list a conversation of [b] in its own picker: Claude Code's `/resume`
 * lists its own folder's, and newer versions its repository's worktrees too, so the same folder or one git
 * store. Never a folder merely above or below: a TUI left open in the home folder is common, and counting
 * every folder below it would hold every adoption on the machine again, the bug this check replaced.
 */
export async function sameProject(a: string, b: string, stop?: string): Promise<boolean> {
  const [x, y] = await Promise.all([folderKey(a), folderKey(b)])
  if (x === y) return true
  const [left, right] = await Promise.all([gitCommonDir(x, stop), gitCommonDir(y, stop)])
  return left !== null && left === right
}

/** [files], each pid asked once: the pids not yet asked go in one run, and a failed run answers null for its pids. */
function filesOnce(files: WindowsFilesRead): WindowsFilesRead {
  const asked = new Map<number, Promise<WindowsOpenFiles | undefined | null>>()
  return async (pids) => {
    const fresh = [...new Set(pids)].filter((pid) => !asked.has(pid))
    if (fresh.length) {
      const read = files(fresh)
      for (const pid of fresh) asked.set(pid, read.then((rows) => rows && rows.get(pid)))
    }
    const answers = await Promise.all(pids.map((pid) => asked.get(pid)!))
    if (answers.includes(null)) return null
    const rows = new Map<number, WindowsOpenFiles>()
    pids.forEach((pid, index) => { if (answers[index]) rows.set(pid, answers[index]) })
    return rows
  }
}

/** A Windows image as `lsof -c` names a command: `C:\…\Codex.EXE` is `codex`. */
export const imageName = (executable: string): string => win32.basename(executable).replace(/\.exe$/i, '').toLowerCase()

/**
 * The machine's processes, looked at once per view: the list is read on first use and kept. Open files are read
 * through lsof. Windows has no lsof: there `openFilesOf` asks harness-pty files, once a pid a view, for the table's
 * processes whose image starts with a command, and keeps a row only when its start marker is the table's (a pid
 * reused between the two reads holds another process's files). Past 32 such processes, when the run fails, or when it
 * left out one that still runs, the read is marked failed: an empty map alone would say "nothing holds it" and let an
 * adoption through.
 * `openFiles` by pid stays unknown there, without spawning: marked failed, so an empty map never reads as nothing open.
 */
export function processView(
  exec: Run = run,
  alive: (pid: number) => boolean = processAlive,
  list: () => Promise<Array<RunningProcess & { startMarker?: string }>> = listProcesses,
  cwds?: (pids: readonly number[]) => Promise<Map<number, string>>,
  platform: NodeJS.Platform = process.platform,
  files: WindowsFilesRead = windowsOpenFiles,
): ProcessView {
  let listed: Promise<Array<RunningProcess & { startMarker?: string }>> | null = null
  const listOnce = () => (listed ??= list())
  const read = filesOnce(files)
  const windows = platform === 'win32'
  return {
    list: listOnce,
    openFiles: async (pids) => {
      if (!pids.length) return new Map()
      if (!windows) return parseLsof(await exec('lsof', ['-n', '-P', '-Fpn', '-a', '-p', pids.join(',')], 3_000) ?? '')
      externalReadFailed(new Error('process files not read'), 'process files')
      return new Map()
    },
    openFilesOf: async (commands) => {
      if (!commands.length) return new Map()
      if (!windows) return parseLsof(await exec('lsof', ['-n', '-P', '-Fpn', ...commands.flatMap((name) => ['-c', name])], 3_000) ?? '')
      const prefixes = commands.map((name) => name.toLowerCase())
      const rows = (await listOnce()).filter((row) => row.startMarker && prefixes.some((prefix) => imageName(row.executable).startsWith(prefix)))
      const held = new Map<number, string[]>()
      if (!rows.length) return held
      const found = rows.length > WINDOWS_FILES_MAX_PIDS ? null : await read(rows.map((row) => row.pid))
      if (!found) { externalReadFailed(new Error('process files unavailable'), 'process files'); return held }
      // A process left out while it still runs (elevated, another user's, past a bound) may hold the rollout: unknown.
      // One that exited holds nothing, nor does one whose pid was reused between the reads.
      let unread = false
      for (const row of rows) {
        const open = found.get(row.pid)
        if (!open) unread ||= alive(row.pid)
        else if (open.startMarker === row.startMarker) held.set(row.pid, open.files)
      }
      if (unread) externalReadFailed(new Error('process files not read'), 'process files')
      return held
    },
    cwds: cwds ?? ((pids) => processCwds(pids, exec, platform, readlink, read)),
    alive,
  }
}

const ownerships = new WeakMap<ProcessView, Promise<AgentCommandOwnershipSnapshot>>()

/**
 * Which files each engine's commands are, for one look: every engine's reader of [view] shares one read, where each walked
 * PATH again (five to nine times a look). In line and from the PATH already known, so it never waits for the person's login
 * shell: the core gives the check before a conversation opens less time than that shell has to answer. A look may bring a
 * read of its own (`ProcessView.ownership`).
 */
export function ownershipOf(view: ProcessView): Promise<AgentCommandOwnershipSnapshot> {
  const known = ownerships.get(view)
  if (known) return known
  const inLine = async () => agentCommandOwnershipSnapshot()
  const read = view.ownership ? view.ownership().catch(inLine) : inLine()
  ownerships.set(view, read)
  return read
}

/**
 * The same read for the devices' own looks. On Windows they run in the core's process, where a walk of PATH in line held
 * its loop for about 0.1 s (2026-12-19, #5683): there it is off the loop. Elsewhere that read may wait for the person's
 * login shell, and the walk in line takes a few ms of the devices' own process.
 */
export function engineFiles(platform: NodeJS.Platform): () => Promise<AgentCommandOwnershipSnapshot> {
  const inLine = async () => agentCommandOwnershipSnapshot()
  return platform === 'win32' ? () => agentCommandOwnershipSnapshotAsync().catch(inLine) : inLine
}

/** Each of [pids]' terminal, or null for a process with none (an app, a server). Windows has no tty column, and
 *  a `ps` on its PATH (Git's) reads another table: none is known there, as when ps fails, without spawning. */
export async function processTtys(
  pids: readonly number[],
  exec: Run = run,
  platform: NodeJS.Platform = process.platform,
): Promise<Map<number, string | null>> {
  if (!pids.length || platform === 'win32') return new Map()
  return parseTtys(await exec('ps', ['-o', 'pid=,tty=', '-p', pids.join(',')], 3_000) ?? '')
}

type Ask = (command: string, args: readonly string[], timeout: number) => Promise<{ stdout: string; failed: boolean; stderr: string }>

const ask: Ask = (command, args, timeout) => new Promise((resolve) => {
  // Node's own time limit reads a tmux that did not answer as one with no pane (patientExec.ts).
  asksTmux(patientExec(execFile))(command, [...args], { timeout }, (error, stdout, stderr) => {
    resolve({ stdout, failed: !!error, stderr })
  })
})

/**
 * The terminals of Harness's own panes: the ones a daemon tagged (`HARNESS_OWNER_OPTION`), in whatever
 * session the person has moved them into, and any in a tmux session named `harness-…`. A process there
 * is one of Harness's agents — any daemon's — whatever its session looks like while the daemon is still
 * binding it, and a take-over never stops it. None when no tmux server is running; null when tmux could
 * not be asked (a timeout): then nobody can say.
 */
export async function harnessTtys(
  exec: Ask = ask,
  // Before tmux 3.0 the tag is not a pane option (`paneOwnerFormat`).
  paneOptions?: boolean,
): Promise<Set<string> | null> {
  const format = `#{pane_tty}\t#{session_name}\t${paneOwnerFormat(paneOptions ?? (await tmuxFeatures()).paneOptions)}\t${TMUX_SERVER_FORMAT}`
  const { stdout, failed, stderr } = await exec('tmux', ['list-panes', '-a', '-F', format], 3_000)
  if (failed && !/no server running|error connecting to .*\(No such file or directory\)/i.test(stderr)) return null
  const ttys = new Set<string>()
  for (const line of stdout.split('\n')) {
    const [tty, session, tag, server] = line.split('\t')
    heardTmuxServer(tmuxServerIn(server ?? ''))
    if (tty && (tag || (session && isHarnessSession(session)))) ttys.add(tty)
  }
  return ttys
}
