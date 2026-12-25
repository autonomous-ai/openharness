/**
 * Who may take this computer's sign-in away, and the record of each time it goes.
 *
 * 10-27: a desktop test ran the real `harness logout` with no person anywhere near it, seven times, and each
 * run signed the whole Mac out, every agent on it with it, for hours. The sign-in now goes only when a person
 * asks for it on this computer: at a terminal, or through the desktop app's Sign out button, which says so
 * with [SIGN_OUT_BUTTON_FLAG]. An app from before the flag is known by its process. Nothing automatic deletes
 * it (an expired token, a refused refresh, a revoke): those report the computer signed out and wait for a
 * sign-in. Every removal is written to harness.log with the command and the processes above it, each by its
 * program ([programAndWord]).
 */
import { execFileSync } from 'child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readlinkSync } from 'fs'
import { dirname, join } from 'path'
import { env } from '../config/env.js'
import { accountHome } from './accountHome.js'
import { blankHome } from './blankHome.js'
import { redactSecretsInText } from './redactSecrets.js'
import { clearAuthSession } from './authSession.js'
import { SecretNotDeleted } from './deleteSecretFile.js'
import { atomicWriteFile } from './secureState.js'
import { encodedCommandArgs, modulesByPath, powershellPath, withPrelude } from './windows/powershell.js'

/** What the desktop app's Sign out button passes to `harness logout`: a person asked, in the app. */
export const SIGN_OUT_BUTTON_FLAG = '--from-sign-out-button'

/** A process and its whole command line, which [isDesktopApp] reads and harness.log never holds. */
export interface Asker { pid: number; command: string }

/** How a person asked: at a terminal, with the app's button, or through an app from before the flag. */
export type SignOutAsked = 'terminal' | 'sign-out button' | 'desktop app'

/**
 * How a person asked for the sign-in to go, or null when nothing says one did: a test, an agent, a script.
 * [ancestors] reads the processes above this one, nearest first, and is called only when the button's flag
 * or a terminal has not decided: on Windows it asks PowerShell, which takes a while (review of #1866).
 */
export function signOutAsked(opts: {
  interactive: boolean
  flags: readonly string[]
  ancestors: () => readonly Asker[]
  isApp?: (asker: Asker) => boolean
}): SignOutAsked | null {
  if (opts.flags.includes(SIGN_OUT_BUTTON_FLAG)) return 'sign-out button'
  if (opts.interactive) return 'terminal'
  const isApp = opts.isApp ?? ((asker: Asker): boolean => isDesktopApp(asker))
  if (opts.ancestors().some((asker) => isApp(asker))) return 'desktop app'
  return null
}

/** [ancestors], read at most once: what decides a sign-out and what its log line names are the same. */
export function ancestorsOnce(): () => Asker[] {
  let read: Asker[] | undefined
  return () => read ??= ancestors()
}

/**
 * Whether [asker] is the desktop app, Tim. On a Mac its bundle's executable, in Tim.app or, before the install moved
 * (#5407), Harness.app; on Windows `harness-desktop.exe`. Linux names the app `harness`, as the CLI is, so there it is
 * the `harness` that sits beside a Flutter bundle.
 */
export function isDesktopApp(asker: Asker, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'darwin') return /\/(Harness[^/]*|Tim( [^/]*)?)\.app\/Contents\/MacOS\//.test(asker.command)
  if (platform === 'win32') return /(^|[\\/"])harness-desktop\.exe\b/i.test(asker.command)
  try {
    return existsSync(join(dirname(readlinkSync(`/proc/${asker.pid}/exe`)), 'data', 'flutter_assets'))
  } catch {
    return false
  }
}

/** The processes above this one, nearest first, at most [depth]: who ran this command, and who ran that. */
export function ancestors(depth = 3): Asker[] {
  const found: Asker[] = []
  let pid = process.ppid
  for (let i = 0; i < depth && pid > 1; i++) {
    const read = readProcess(pid)
    if (!read) break
    found.push({ pid, command: read.command })
    pid = read.parent
  }
  return found
}

/** Windows: [pid]'s parent and command line, one line of JSON. */
export function windowsProcessQuery(pid: number): string {
  return `${modulesByPath('CimCmdlets')}
Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Select-Object ParentProcessId,CommandLine | ConvertTo-Json -Compress`
}

function readProcess(pid: number): { parent: number; command: string } | null {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(powershellPath(), encodedCommandArgs(withPrelude(windowsProcessQuery(pid))),
        { encoding: 'utf8', timeout: 5_000, windowsHide: true })
      const row = JSON.parse(out) as { ParentProcessId?: number; CommandLine?: string | null }
      return { parent: row.ParentProcessId ?? 0, command: row.CommandLine ?? '' }
    }
    const out = execFileSync('ps', ['-o', 'ppid=,command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 })
    const match = /^\s*(\d+)\s+(.*)$/.exec(out.trim())
    return match ? { parent: Number(match[1]), command: match[2] } : null
  } catch {
    return null
  }
}

/** A command line's program: a name or a path, in quotes or not. `\\?\` and a drive with its slash may start it, and a
 *  title may end in a `:` (`tmux: server`). Any other `:` or `?`, or a `=`, can be a value or a link. No control character,
 *  no line break. */
const PROGRAM = /^\s*("(?:\\\\\?\\)?(?:[A-Za-z]:(?=[\\/]))?[^":=?\p{Cc}\p{Zl}\p{Zp}]+"|(?:\\\\\?\\)?(?:[A-Za-z]:(?=[\\/]))?[^\s":=?\p{Cc}]+:?)(?=\s|$)/u
/** A first word that is a name: a subcommand, a file, a short path. */
const NAME = /^[\p{L}_.][\p{L}\p{M}\p{N}_.\\/-]{0,30}$/u
/** A first word that is a path from the root, a drive, home or here, or the home itself. */
const PATH = /^(?:~|(?:[A-Za-z]:|~|\.{1,2})?[\\/][\p{L}\p{M}\p{N}_.@+~\\/-]*)$/u
/** A key or an id, in a path that is a first word or in a program that is no path: 32 such characters in a row. [NAME] is
 *  shorter. */
const KEY = /[\w+-]{32}/

/**
 * What harness.log says of a command line: its program, and its first word when that is a plain name or path and no
 * option. That names who signed the computer out. The rest is left out, and in doubt these are too: the processes above
 * are anybody's programs, and no list knows which of their words are private. `ps` gives no quotes, so of a program's
 * path with spaces its first two words are said at most. The home is written `~` first: cut at a space in its name, a path
 * would say the start of that name and no program.
 */
function programAndWord(commandLine: string): string {
  const command = blankHome(commandLine, accountHome())
  const found = PROGRAM.exec(command)
  if (!found) return 'unknown'
  const [start, program] = found
  if (KEY.test(program) && !/[\\/]/.test(program)) return 'unknown'
  const word = /^\s+("[^"]*"(?=\s|$)|\S+)/.exec(command.slice(start.length))?.[1] ?? ''
  const bare = word.replace(/^"([^"]*)"$/, '$1')
  // On Windows a word that starts with a slash is an option. One that starts with a dash is neither a name nor a path.
  const option = process.platform === 'win32' && bare.startsWith('/')
  const plain = NAME.test(bare) || (PATH.test(bare) && !KEY.test(bare) && !option)
  const both = `${program} ${word}`
  // A word the logs' redaction would blank is left out here, so the line stays the same each time it is kept.
  return plain && redactSecretsInText(both) === both ? both : program
}

/** The line harness.log gets for one removal of the sign-in: why, how a person asked, and who ran it. [notDeleted] is the
 *  word a sign-in that could not be deleted was said with: then the line says it is still here. */
export function removalLine(opts: {
  reason: string
  asked: string
  self: Asker
  ancestors: readonly Asker[]
  now?: Date
  notDeleted?: string
}): string {
  const [parent, ...above] = opts.ancestors
  const named = (asker: Asker): string => `${asker.pid} (${programAndWord(asker.command)})`
  return [
    `${stamp(opts.now ?? new Date())} [auth] ${opts.notDeleted ? `sign-in not removed (${opts.notDeleted})` : 'sign-in removed'}`,
    `reason=${opts.reason}`,
    `asked=${opts.asked}`,
    `pid=${named(opts.self)}`,
    `parent=${parent ? named(parent) : 'unknown'}`,
    ...above.map((asker) => `above=${named(asker)}`),
  ].join(' · ')
}

/** harness.log's own time format: local time, to the millisecond. */
function stamp(at: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} `
    + `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}.${String(at.getMilliseconds()).padStart(3, '0')}`
}

/**
 * Takes this computer's sign-in away, and writes to harness.log why, how a person asked, and which processes ran
 * it. The one way the CLI deletes it: [signOutAsked] said a person asked first. A log that cannot be written does
 * not keep the person signed in. A sign-in that cannot be deleted is written down as still here, and throws
 * SIGN_IN_NOT_DELETED.
 */
export function removeSignIn(reason: string, asked: SignOutAsked, chain: () => readonly Asker[] = ancestorsOnce()): void {
  // Deleted before the line is written, so the line says what happened (11-27: a delete that failed was logged as a removal).
  let notDeleted: SecretNotDeleted | null = null
  try { clearAuthSession() } catch (error) {
    if (!(error instanceof SecretNotDeleted)) throw error
    notDeleted = error
  }
  let line: string | null = null
  try {
    const self = { pid: process.pid, command: process.argv.join(' ') }
    line = removalLine({ reason, asked, self, ancestors: chain(), ...(notDeleted ? { notDeleted: notDeleted.message } : {}) })
    // `harness reset` has just emptied the folder the log lives in.
    mkdirSync(env.ADAPTER_DATA_DIR, { recursive: true })
    // Redacted and cut as the kept file has it (AGENTS.md standard 7: no secret reaches a log).
    // not a state file: the removal line, appended to the log
    appendFileSync(join(env.ADAPTER_DATA_DIR, 'harness.log'), keptLine(line) + '\n')
  } catch { /* the log is a record, not a gate */ }
  if (line) keepRemoval(line)
  if (notDeleted) throw notDeleted
}

/** The file in the data folder that keeps the last [REMOVALS_KEPT] removals' lines apart from harness.log, which trims its oldest
 *  lines at its cap: anh Dee's Mac, 2026-11-12, lost its line to a flood of "Not signed in" lines, and nobody could tell what had
 *  signed the person out. Never trimmed but by this. */
export const REMOVALS_FILE = 'sign-in-removals.log'
const REMOVALS_KEPT = 20
/** The most of one removal's line kept, in bytes: a program's path can be any length. */
const REMOVAL_LINE_MAX = 2_048

/** A removal's line as harness.log and the file keep it: through the redaction of logs, cut to [REMOVAL_LINE_MAX] bytes. */
function keptLine(line: string): string {
  const said = redactSecretsInText(line)
  return Buffer.byteLength(said) > REMOVAL_LINE_MAX ? cutTo(said, REMOVAL_LINE_MAX) : said
}

/** How each removal's line starts. In the kept file a line that doesn't is the rest of a command line that had a line break. */
const REMOVAL = /^\d{4}-\d\d-\d\d [\d:.]{12} \[auth\] sign-in (?:not )?removed /
/** A command in a removal's line: from after its pid to the next process, or the end. */
const COMMAND = /(?<=(?:pid|parent|above)=\d+ \()[^]*?(?=\)? · (?:(?:parent|above)=\d+ \(|parent=unknown$)|\)?$)/g

/** A removal's line as it is written now: one from before #6214 held whole command lines. Any other line as it is. */
export function shortRemoval(line: string): string {
  return REMOVAL.test(line) ? line.replace(COMMAND, (command) => programAndWord(command)) : line
}

/** [line] cut on a whole character to at most [max] bytes, its ellipsis counted. */
function cutTo(line: string, max: number): string {
  const ellipsis = '…', room = max - Buffer.byteLength(ellipsis)
  let kept = '', bytes = 0
  for (const character of line) {
    const size = Buffer.byteLength(character)
    if (bytes + size > room) break
    kept += character
    bytes += size
  }
  return kept + ellipsis
}

/** Written whole, so a crash or a second removal at once never leaves it half written (the review of #4221); its person's
 *  alone, whatever mode a file there had before. */
function keepRemoval(line: string): void {
  const file = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE)
  try {
    const before = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((old) => REMOVAL.test(old)) : []
    // Every line kept, those from before too: no secret a command line carried, and at most [REMOVAL_LINE_MAX] bytes (the third
    // review of #4221: the file has no age limit).
    const earlier = before.slice(-(REMOVALS_KEPT - 1)).map(shortRemoval)
    const kept = [...earlier, line].map(keptLine)
    atomicWriteFile(file, kept.join('\n') + '\n', 'cache')
  } catch { /* a record, not a gate, as harness.log's line is */ }
}
