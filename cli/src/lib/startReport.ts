/**
 * What a started daemon came up as, and what is said of one that cannot work. A core that cannot start stays up in
 * safe mode, so a process that runs, and claimed the pid file, is no proof of a start that worked.
 */

import { env } from '../config/env.js'
import { readStatusFile } from '../harnessd/master.js'
import { SafeModeRequest, readSafeModeMarker } from './daemonSafeMode.js'
import { HARNESSD_STATUS_FILE, isAlive } from './daemonState.js'

/** `harness start` holds its window no longer than this. */
export const START_READ_MS = 1_000
/** `harness service install`: no window waits on it. */
export const SERVICE_READ_MS = 10_000
const READ_EVERY_MS = 50

export type DaemonCame = { works: true } | { works: false; reason: string }

export interface DaemonCameDeps {
  status(pid: number): { state: string; safeMode: string | null } | null
  marker(): { pid: number; error: string } | null
  now(): number
  sleep(ms: number): Promise<void>
}

const defaultDeps: DaemonCameDeps = {
  status: (pid) => readStatusFile(HARNESSD_STATUS_FILE, pid),
  marker: () => readSafeModeMarker(env.ADAPTER_DATA_DIR, isAlive),
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

const firstLine = (text: string): string => text.split(/\r?\n/, 1)[0]!

/**
 * Whether the daemon `pid` works, once it says so or `waitMs` has passed; a core still starting or restarting then is
 * started. The files alone are read, never the HTTP answer: in safe mode it cannot be proven this daemon's.
 */
export async function daemonCame(pid: number, waitMs: number, deps: DaemonCameDeps = defaultDeps): Promise<DaemonCame> {
  const until = deps.now() + waitMs
  for (;;) {
    const status = deps.status(pid)
    // != : the file is unchecked JSON, and one without the field is not in safe mode.
    if (status?.safeMode != null) return { works: false, reason: status.safeMode }
    if (status?.state === 'running') return { works: true }
    // With a master, the marker names its core: only a daemon with none is known by it. It keeps the stack, which names
    // the error before its message; a master's reason is the message alone.
    const marker = status ? null : deps.marker()
    if (marker?.pid === pid) return { works: false, reason: firstLine(marker.error).replace(/^\w*Error(?: \[\w+\])?: /, '') }
    const left = until - deps.now()
    if (left <= 0) return { works: true }
    await deps.sleep(Math.min(READ_EVERY_MS, left))
  }
}

/**
 * `harness start`'s exit code once a daemon is up. 1 over one that cannot work, only where a person reads it: the
 * released Desktop (v1.4.54) and Harness Device run `harness start` with its output captured and take any exit but 0
 * for no daemon. Desktop's ensureRunning then answers the "down" it read before the start, and supervises nothing.
 */
export function startExitCode(came: DaemonCame, terminal: boolean): 0 | 1 {
  return terminal && !came.works ? 1 : 0
}

/** Windows answers these codes for a file another process holds or is still deleting, which a restart ends. Never for a
 *  port that cannot be bound (`listen EACCES`). The daemon token's error names no code (./windows/pipeAuth.ts). */
const heldByWindows = (reason: string, platform: NodeJS.Platform): boolean =>
  platform === 'win32' && /(?<!\blisten )\b(?:EPERM|EACCES|EBUSY)\b|\bthe daemon token .* cannot be read or replaced/.test(reason)

/** This process's or this computer's, for the moment: never the file's permissions. */
const PASSING = new Set(['EMFILE', 'ENFILE', 'EIO'])

// --restart: the daemon that said so stays up for a while, and a plain start leaves one that runs alone. With none
// running it is a plain start. Never "delete it" of any file: the backend binds this computer by its computer-id.
export function nextStep(reason: string, platform: NodeJS.Platform): string {
  return heldByWindows(reason, platform)
    ? 'Restart this computer, then run `harness start --restart`. If it still cannot be opened, check its permissions.'
    : 'Once it is fixed, run `harness start --restart`.'
}

/** `line` with every path in it compacted: `tildify` takes a path, so each word's start is offered what follows it
 *  (the last first, which leaves the starts before it where they are; a home may hold a space). */
function homesAsTilde(line: string, tildify: (path: string) => string): string {
  return [...line.matchAll(/(?<![^\s'"`(])\S/g)]
    .reduceRight((said, { index }) => said.slice(0, index) + tildify(said.slice(index)), line)
}

/** What `harness start` and `harness service install` say, on stderr, of a daemon that is up and cannot work. */
export function notWorkingLines(reason: string, o: { platform: NodeJS.Platform; log: string; tildify(path: string): string }): string[] {
  const line = firstLine(reason)
  // The master's word, or what the core it starts in safe mode then says in its place.
  const crashed = line === 'crash-loop' || line === new SafeModeRequest('crash-loop').message
  const why = crashed ? 'its core kept crashing' : homesAsTilde(line, o.tildify).replace(/\.$/, '')
  return [
    `✗ Harness started, but it cannot work: ${why}.`,
    `  ${nextStep(line, o.platform)}`,
    `  logs   ${o.tildify(o.log)}`,
  ]
}

/** What a command that reads computer-id says of one that cannot be read (./computerIdentity.ts). */
export function computerIdSentence(error: { file: string; failure: string }, platform: NodeJS.Platform): string {
  const next = heldByWindows(error.failure, platform)
    ? 'Restart this computer, then try again. If it still cannot be opened, check its permissions.'
    : PASSING.has(error.failure) ? 'Try again.' : 'Check its permissions, then try again.'
  return `✗ computer-id cannot be read (${error.failure}). ${next}`
}
