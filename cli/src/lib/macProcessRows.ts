/**
 * The process table as the devices read it on macOS, for their scans of this computer (services/devicesProcess.ts).
 *
 * The daemon's own read (processTable.ts `readProcessRows`) asks `ps` for every process's command line, and again for the
 * whole `comm` of each; a scan then asked each candidate's terminal with a `ps` of its own. With 950 processes that was
 * 190 ms of commands a minute, at idle (2026-12-19, #5683). Reading another process's command line is what costs, so
 * here it is read where an agent can be, in this account's own processes. One read is two commands, 45 ms together:
 *
 * - every process's parent, start, short name and terminal. The terminal is its device's number: `tty=` makes a read half
 *   as dear again, and `tdev=` costs nothing;
 * - this account's processes with their command lines.
 *
 * A whole path is remembered while the process is the same one. A new one's is the first word of its command line when
 * that is a file `comm` is the start of (`comm` was the start of `args` in all of 1,013 rows); the rest are asked of `ps`.
 * Another account's process has its short name alone, but for one an own process runs under (`login`, `sshd`), whose whole
 * path is asked too: it may say which app made a terminal.
 */

import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { psEnv } from './childLocale.js'
import { patientExec } from './patientExec.js'
import { parseCommandPaths, parseProcessRow, withCommandPath, type CommandPathRead, type ProcessRow } from './processTable.js'

const run = patientExec(execFile)
const PS_TIMEOUT_MS = 3_000
/** A line of every process: its terminal's device, state, pid, parent, start and short name, which may hold spaces. */
const EVERYONE = /^\s*(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})\s+(.*?)\s*$/
/** New rows asked of `ps` one pid a run: a run of one takes 4 ms, and one of two or more reads every process (50 ms). */
const ASKED_ALONE = 4

/** Whether `ps` may have cut [row]'s `comm`, which it does at 16 bytes: a character cut in two reads as three, and the
 *  spaces a cut ends in are lost (`claude      …`, a title of several words). */
const maybeCut = (row: ProcessRow): boolean =>
  Buffer.byteLength(row.executable) >= 13 || row.args.startsWith(`${row.executable}  `)

export interface MacProcessRowsDeps {
  /** `ps` with these arguments; null when it failed. */
  ps(args: readonly string[]): Promise<string | null>
  /** Whether [path] is a file. */
  file(path: string): Promise<boolean>
  /** The device number of [path] as `ps` prints a tdev (`16/4`); null when there is none. */
  device(path: string): Promise<string | null>
}

const system: MacProcessRowsDeps = {
  ps: (args) => new Promise((resolve) => {
    run('ps', [...args], { timeout: PS_TIMEOUT_MS, env: psEnv() }, (error, stdout) => resolve(error ? null : stdout))
  }),
  file: (path) => stat(path).then((found) => found.isFile(), () => false),
  // macOS keeps the major in the top byte of a device's number, the minor in the rest.
  device: (path) => stat(path).then((found) => `${found.rdev >>> 24}/${found.rdev & 0xffffff}`, () => null),
}

/** What the last read knew of a process: it is the same one while all of this is. */
interface Known { startMarker: string; executable: string; args: string; path: CommandPathRead }

export function macProcessRows(deps: MacProcessRowsDeps = system): () => Promise<ProcessRow[] | null> {
  let known = new Map<number, Known>()
  /** Each device number's terminal, at most one a pseudo-terminal of this Mac (`/dev/ttys000` to `ttys999`). */
  const terminals = new Map<string, string>()

  /** The terminal [tdev] names: none for a process on none, undefined when it is not known. */
  const terminal = async (tdev: string): Promise<string | null | undefined> => {
    if (/^\?+$/.test(tdev)) return null
    const seen = terminals.get(tdev)
    if (seen) return seen
    const minor = /^\d+\/(\d{1,3})$/.exec(tdev)?.[1]
    if (!minor) return undefined
    const name = `ttys${minor.padStart(3, '0')}`
    if (await deps.device(`/dev/${name}`) !== tdev) return undefined
    terminals.set(tdev, name)
    return name
  }

  /** The whole paths of [rows], none of them known: each from its own command line, or asked. */
  const paths = async (rows: readonly ProcessRow[]): Promise<Map<number, CommandPathRead>> => {
    const found = new Map<number, CommandPathRead>()
    const ask: ProcessRow[] = []
    await Promise.all(rows.map(async (row) => {
      const word = row.args.split(' ', 1)[0]
      if (word.startsWith('/') && word.startsWith(row.executable) && await deps.file(word)) found.set(row.pid, { startMarker: row.startMarker, comm: word })
      else ask.push(row)
    }))
    const reads = ask.length > ASKED_ALONE ? [['-axo', 'pid=,lstart=,comm=']] : ask.map((row) => ['-o', 'pid=,lstart=,comm=', '-p', String(row.pid)])
    for (const read of await Promise.all(reads.map((args) => deps.ps(args)))) {
      for (const [pid, path] of parseCommandPaths(read ?? '')) if (!found.has(pid)) found.set(pid, path)
    }
    return found
  }

  return async () => {
    const [everyone, own] = await Promise.all([
      deps.ps(['-axo', 'tdev=,stat=,pid=,ppid=,lstart=,ucomm=']),
      deps.ps(['-xo', 'pid=,ppid=,comm=,lstart=,args=']),
    ])
    if (everyone === null || own === null) return null
    const mine = new Map<number, ProcessRow>()
    for (const line of own.split('\n')) {
      const row = parseProcessRow(line)
      if (row) mine.set(row.pid, row)
    }
    const devices = new Map<number, string>()
    const rows = new Map<number, ProcessRow>()
    for (const line of everyone.split('\n')) {
      const read = EVERYONE.exec(line)
      // A zombie runs nothing (processTable.ts liveProcessRows).
      if (!read || read[2].startsWith('Z')) continue
      const [, tdev, , pid, ppid, startMarker, name] = read
      const full = mine.get(Number(pid))
      rows.set(Number(pid), full?.startMarker === startMarker ? full
        : { pid: Number(pid), parentPid: Number(ppid), executable: name, startMarker, args: name })
      devices.set(Number(pid), tdev)
    }
    // `ps` lists itself at the least: a table with none of this account's processes is a read that failed.
    if (!rows.size || !mine.size) return null
    const above = new Set<ProcessRow>()
    for (const { parentPid } of mine.values()) {
      for (let row = rows.get(parentPid); row && !mine.has(row.pid) && !above.has(row); row = rows.get(row.parentPid)) above.add(row)
    }
    const wanted = (row: ProcessRow): boolean => above.has(row) || (mine.has(row.pid) && maybeCut(row))
    const same = (row: ProcessRow): Known | undefined => {
      const was = known.get(row.pid)
      return was && was.startMarker === row.startMarker && was.executable === row.executable && was.args === row.args ? was : undefined
    }
    const read = await paths([...rows.values()].filter((row) => wanted(row) && !same(row)))
    const next = new Map<number, Known>()
    const whole = await Promise.all([...rows.values()].map(async (row) => {
      const path = same(row)?.path ?? read.get(row.pid)
      // One whose path was not read is asked again at the next read.
      if (path) next.set(row.pid, { startMarker: row.startMarker, executable: row.executable, args: row.args, path })
      const tty = await terminal(devices.get(row.pid)!)
      const named = above.has(row) && path?.startMarker === row.startMarker ? { ...row, executable: path.comm, args: path.comm } : withCommandPath(row, path)
      return { ...named, ...(mine.has(row.pid) ? {} : { other: true as const }), ...(tty !== undefined ? { tty } : {}) }
    }))
    known = next
    return whole
  }
}
