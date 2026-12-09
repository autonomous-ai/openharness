/**
 * The file `harness send --file` or `--text-file` sends on Windows, read by the installed terminal host's one-shot
 * `harness-pty read-file` (pty/src/read_file.rs). Node cannot keep that read inside the account's temporary folder on
 * Windows: it looks a path up whole again on every call and cannot name the file a handle holds. The host opens the
 * file, judges the handle by its own final path against the account's `TEMP`, and reads through that same handle
 * (docs/plans/2026-12-09-windows-send-read-design.md).
 *
 * It fails closed: whatever is not one of the host's answers is `reader_old`, and nothing is read another way. An
 * older host answers the unknown command with its usage and exit 2, and a rolled-back one is an older one; no host, a
 * timeout and output that does not parse are the same.
 */
import { spawnSync } from 'node:child_process'
import { userInfo } from 'node:os'
import { harnessPath } from '../../config/harnessHome.js'
import { ptyHostBinary } from '../ptyHost/launch.js'

export const HOST_READ_TIMEOUT_MS = 10_000
/** Room for the header line, `{"size":<up to 20 digits>}\n`. */
export const HOST_READ_HEADER_BYTES = 64

export type HostRead =
  | { bytes: Buffer; size: number }
  | { refused: 'outside' | 'not_a_file' | 'linked'; folder: string | null }
  | { refused: 'missing'; code: string }
  | { refused: 'reader_old' }

/** What `spawnSync` gives back, as much as the read uses. */
export interface HostRunResult { status: number | null; stdout: Buffer; error?: Error }
export type HostRun = (file: string, args: readonly string[],
  options: { timeout: number; maxBuffer: number; windowsHide: boolean }) => HostRunResult
export interface HostReadOptions { binary?: () => string | null; run?: HostRun }

const READER_OLD: HostRead = { refused: 'reader_old' }
const HEADER = /^\{"size":(0|[1-9]\d*)\}$/
const CODE = /^(ERROR_[A-Z_]+|\d+)$/

// Synchronous because `--text-file` is read inside the synchronous parseSendArgs. The host writes nothing to stderr but
// its usage line, so stderr is not kept.
const defaultRun: HostRun = (file, args, options) => spawnSync(file, args, { ...options, stdio: ['ignore', 'pipe', 'ignore'] })

/**
 * This account's installed host, the one `harness send` and callerPane.ts run; never one the command's environment
 * names. The home is the user database's, not `HOME`, and `HARNESS_PTY_BIN` is not read: a host the command chose could
 * answer with any bytes it likes.
 */
export function installedPtyHost(runtimeDir: string = harnessPath('runtime', userInfo().homedir)): string | null {
  return ptyHostBinary({ env: {}, runtimeDir })
}

/**
 * [path] as the host reads it, at most [max] bytes: the bytes with the file's size at open, the host's refusal, or
 * `reader_old` for anything else.
 */
export function hostReadFile(path: string, max: number, options: HostReadOptions = {}): HostRead {
  let binary: string | null
  try {
    binary = (options.binary ?? installedPtyHost)()
  } catch {
    return READER_OLD
  }
  if (!binary) return READER_OLD
  let result: HostRunResult
  try {
    result = (options.run ?? defaultRun)(binary, ['read-file', '--max', String(max), '--', path],
      { timeout: HOST_READ_TIMEOUT_MS, maxBuffer: max + HOST_READ_HEADER_BYTES, windowsHide: true })
  } catch {
    return READER_OLD
  }
  // An error is a host that did not run, did not finish in time or wrote more than any answer holds: what it wrote
  // is not an answer.
  if (result.error) return READER_OLD
  if (result.status === 0) return readAnswer(result.stdout, max)
  if (result.status === 1) return refusalAnswer(result.stdout)
  return READER_OLD
}

/** Exit 0: exactly `{"size":<n>}` and a newline, then at most [max] bytes. */
function readAnswer(stdout: Buffer, max: number): HostRead {
  const end = stdout.indexOf(0x0a)
  const header = end < 0 ? null : HEADER.exec(stdout.subarray(0, end).toString('utf8'))
  if (!header) return READER_OLD
  const size = Number(header[1])
  const bytes = stdout.subarray(end + 1)
  return Number.isSafeInteger(size) && bytes.length <= max ? { bytes, size } : READER_OLD
}

/** Exit 1: exactly one line, one of the host's refusals with its own keys and no other. */
function refusalAnswer(stdout: Buffer): HostRead {
  const text = stdout.toString('utf8')
  // Its one newline ends it. JSON.parse would take a blank line after it, or a line broken inside it.
  if (text.indexOf('\n') !== text.length - 1) return READER_OLD
  let answer: unknown
  try {
    answer = JSON.parse(text)
  } catch {
    return READER_OLD
  }
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return READER_OLD
  const keys = Object.keys(answer).length
  const { refused, folder, code } = answer as Record<string, unknown>
  if (refused === 'missing') return keys === 2 && typeof code === 'string' && CODE.test(code) ? { refused, code } : READER_OLD
  if (refused === 'outside' || refused === 'not_a_file' || refused === 'linked') {
    // The host names no folder when it could not find the account's; the CLI's copy then names none.
    if (folder === undefined && keys === 1) return { refused, folder: null }
    if (typeof folder === 'string' && folder && keys === 2) return { refused, folder }
  }
  return READER_OLD
}
