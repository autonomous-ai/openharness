/**
 * The process table as the devices read it on macOS, for their scans of this computer (services/devicesProcess.ts).
 *
 * The daemon's own read (processTable.ts `readProcessRows`) runs `ps` twice over every process, the second time for the
 * whole `comm` of each, and no terminal: `tty=` makes a read half as dear again. A scan then asked each candidate's
 * terminal with a `ps` of its own. On a Mac with 950 processes that was 190 ms of commands a minute, at idle
 * (2026-12-19, #5683). Here one `ps` a read gives it all:
 *
 * - the terminal comes from `tdev=`, its device's number, which costs nothing more;
 * - a whole path is remembered for as long as the process is the same one, and a new one's is the first word of its
 *   command line when that is a file `comm` is the start of (`comm` was the start of `args` in all of 1,013 rows). Only
 *   the rest are asked of `ps`.
 */

import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { psEnv } from './childLocale.js'
import { patientExec } from './patientExec.js'
import { liveProcessRows, parseCommandPaths, parseProcessRow, withCommandPath, type CommandPathRead, type ProcessRow } from './processTable.js'

const run = patientExec(execFile)
const PS_TIMEOUT_MS = 3_000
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
interface Known { startMarker: string; executable: string; args: string; path: CommandPathRead | undefined }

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
    const out = await deps.ps(['-axo', 'tdev=,pid=,ppid=,comm=,lstart=,args='])
    if (out === null) return null
    const devices = new Map<number, string>()
    const rows: ProcessRow[] = []
    for (const line of out.split('\n')) {
      const [, tdev, rest] = /^\s*(\S+)(\s.*)$/.exec(line) ?? []
      const row = rest === undefined ? null : parseProcessRow(rest)
      if (!row) continue
      rows.push(row)
      devices.set(row.pid, tdev)
    }
    // `ps` lists itself at the least: a table with nobody in it is a read that failed.
    if (!rows.length) return null
    const live = liveProcessRows(rows)
    const same = (row: ProcessRow): Known | undefined => {
      const was = known.get(row.pid)
      return was && was.startMarker === row.startMarker && was.executable === row.executable && was.args === row.args ? was : undefined
    }
    const read = await paths(live.filter((row) => maybeCut(row) && !same(row)))
    const next = new Map<number, Known>()
    const whole = await Promise.all(live.map(async (row) => {
      const path = same(row)?.path ?? read.get(row.pid)
      // One whose path was not read is asked again at the next read.
      if (path || !maybeCut(row)) {
        next.set(row.pid, { startMarker: row.startMarker, executable: row.executable, args: row.args, path })
      }
      const tty = await terminal(devices.get(row.pid)!)
      return { ...withCommandPath(row, path), ...(tty !== undefined ? { tty } : {}) }
    }))
    known = next
    return whole
  }
}
