/**
 * The file `harness send --file` or `--text-file` sends on Windows, read by the installed terminal host's one-shot
 * `harness-pty read-file` (pty/src/read_file.rs). Node cannot keep that read inside the account's temporary folder on
 * Windows: it looks a path up whole again on every call and cannot name the file a handle holds. The host opens the
 * file one name at a time from the account's temporary folder, following no link, judges the handle by its own final
 * path, and reads through that same file opened again (docs/plans/2026-12-09-windows-send-read-design.md).
 *
 * It fails closed: whatever is not one of the host's answers is `reader_old`, and nothing is read another way. An
 * older host answers the unknown command with its usage and exit 2, and a rolled-back one is an older one; no host, a
 * timeout and output that does not parse are the same: the person updates Harness whatever the cause.
 */
import { spawnSync } from 'node:child_process'
import { dirname } from 'node:path'
import { installedPtyHost } from './installedHost.js'

export const HOST_READ_TIMEOUT_MS = 10_000
/** Room for the header line, `{"size":<up to 20 digits>}\n`. */
export const HOST_READ_HEADER_BYTES = 64
/**
 * Room for the longest refusal line, `{"refused":"not_a_file","folder":"<folder>"}\n`: a folder Windows names is at
 * most 32,767 UTF-16 units, each at most 6 bytes once JSON-escaped (`\u001f`).
 */
export const HOST_READ_REFUSAL_BYTES = 64 + 6 * 32_767

export type HostRead =
  | { bytes: Buffer; size: number }
  | { refused: 'outside' | 'not_a_file' | 'linked'; folder: string | null }
  | { refused: 'missing' }
  | { refused: 'reader_old' }

/** What `spawnSync` gives back, as much as the read uses. */
export interface HostRunResult { status: number | null; stdout: Buffer; error?: Error }
export type HostRun = (file: string, args: readonly string[],
  options: { cwd: string; env: Record<string, string>; timeout: number; maxBuffer: number; windowsHide: boolean }) => HostRunResult
export interface HostReadOptions { binary?: () => string | null; run?: HostRun }

const READER_OLD: HostRead = { refused: 'reader_old' }
const HEADER = /^\{"size":(0|[1-9]\d*)\}$/
const CODE = /^(ERROR_[A-Z_]+|\d+)$/

// Synchronous because `--text-file` is read inside the synchronous parseSendArgs. The host writes nothing to stderr but
// its usage line, so stderr is not kept.
const defaultRun: HostRun = (file, args, options) => spawnSync(file, args, { ...options, stdio: ['ignore', 'pipe', 'ignore'] })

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
    // The host runs from its own folder.
    // Room for a read's answer or a refusal's, whichever is longer: a read past max is still refused below.
    const maxBuffer = Math.max(max + HOST_READ_HEADER_BYTES, HOST_READ_REFUSAL_BYTES)
    // None of the caller's variables but SystemRoot, which Windows' own libraries need: nothing the command set changes
    // how the host that judges its file starts. PATH is that folder's System32 alone, so libuv, which copies a few
    // variables Windows programs expect from this process when they are missing, copies none of the caller's folders
    // for Windows to look for a library in. Of the others it copies (TEMP, USERPROFILE, SystemDrive and more), the
    // host reads none: it sets its own SystemRoot and SystemDrive before it names the folder (pty/src/read_file.rs).
    // harness.exe gives node the computer's own Windows folder, so this SystemRoot is the computer's, not the command's.
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const env = { SystemRoot: systemRoot, PATH: `${systemRoot}\\System32` }
    result = (options.run ?? defaultRun)(binary, ['read-file', '--max', String(max), '--', path],
      { cwd: dirname(binary), env, timeout: HOST_READ_TIMEOUT_MS, maxBuffer, windowsHide: true })
  } catch {
    return READER_OLD
  }
  // An error is a host that did not run, did not finish in time or wrote more than any answer holds: what it wrote
  // is not an answer.
  if (result.error) return READER_OLD
  if (result.status === 0) return readAnswer(result.stdout, max)
  return result.status === 1 ? refusalAnswer(result.stdout) : READER_OLD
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

/** Exit 1: exactly one line, one of the host's refusals with its own keys and no other. A missing file's OS code is
 *  checked as part of that shape, never kept: no line shows it. */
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
  if (refused === 'missing') return keys === 2 && typeof code === 'string' && CODE.test(code) ? { refused } : READER_OLD
  if (refused === 'outside' || refused === 'not_a_file' || refused === 'linked') {
    // The host names no folder when it could not find the account's; the CLI's copy then names none.
    if (folder === undefined && keys === 1) return { refused, folder: null }
    if (typeof folder === 'string' && folder && keys === 2) return { refused, folder }
  }
  return READER_OLD
}
