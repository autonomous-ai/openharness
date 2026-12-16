/**
 * The command an outside agent's approved shell call runs, read from the command line of the process its engine starts
 * for it, and whether that is the command its waiting prompt asked about.
 *
 * Exact on purpose: a child that is not the approved command must never clear a card that still waits on the person.
 * So each engine's wrapper is read only in the form captured from it (Claude Code 2.1.348 and Codex 0.175.0, on macOS,
 * Linux and Windows), and any other line, a wrapper an engine update changed among them, gives nothing: the card then
 * clears by the transcript, as before. The match is the hook's own summary computed again from the command read here.
 */
import { askedSummary, MAX_SUMMARY_BYTES } from '../../deviceClaude/asked.js'
import { programName } from '../../lib/processTable.js'

/** A process table row's two readings of its command line: as printed, and on Windows as the PTY host splits it. */
export type ChildLine = { args: string; nativeArgv?: readonly string[] }

const ENGINES = new Set(['claude', 'codex'])
const PLATFORMS = new Set<NodeJS.Platform>(['darwin', 'linux', 'win32'])
const POSIX_SHELLS = new Set(['bash', 'zsh'])

/**
 * Claude Code off Windows: the command is the body of the eval right before its cwd file's write, which ends the line.
 * In the body each `'` is written `'\''`, so the only lone `'` is its end. Anchored on that tail, not the first eval:
 * the Linux line runs an earlier `'eval' 'case …'` of its own.
 */
const CLAUDE_POSIX_TAIL = / eval '((?:[^']|'\\'')*)' < \/dev\/null && pwd -P >\| \S*\/claude-[0-9a-f]+-cwd$/
/** Claude Code's Git Bash script on Windows, each `'` in the body written `'"'"'`. */
const CLAUDE_GIT_BASH = /\{ eval '((?:[^']|'"'"')*)' < \/dev\/null; \} && \{ case \$\{PWD-\} in .*\/claude-[0-9a-f]+-cwd; \}$/
/** Codex on Windows puts this line before the command, in the one argument PowerShell runs. */
const CODEX_WINDOWS_HEAD = 'try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n'

/** Whether [engine] on [platform] has a captured form to read. */
export function hasCapturedForm(engine: string, platform: NodeJS.Platform): boolean {
  return ENGINES.has(engine) && PLATFORMS.has(platform)
}

/** `<shell> -c <rest>` with the shell bash or zsh, else null. A login shell (`-lc`) was never captured. */
function posixShellBody(args: string): string | null {
  const space = args.indexOf(' ')
  if (space < 0 || !POSIX_SHELLS.has(programName(args.slice(0, space)))) return null
  const rest = args.slice(space + 1)
  return rest.startsWith('-c ') ? rest.slice(3) : null
}

/**
 * Off Windows [child.args] is read as `ps` prints it, never decoded: macOS prints a tab or a newline as `\011`, `\012`,
 * so a command printed otherwise than the hook's text just does not match.
 */
function posixCommand(engine: string, args: string): string | null {
  const body = posixShellBody(args)
  if (body === null) return null
  if (engine === 'codex') return body || null
  if (!body.startsWith('source ')) return null
  const eval_ = CLAUDE_POSIX_TAIL.exec(body)
  return eval_ ? eval_[1].replaceAll(`'\\''`, `'`) : null
}

/**
 * On Windows only the argv the PTY host split with Windows' own CommandLineToArgvW is read: that split is the one way
 * this code base reads a Windows argv, so a row without it (an older host, a line it could not read) gives nothing.
 */
function windowsCommand(engine: string, argv: readonly string[] | undefined): string | null {
  if (!argv || argv.length !== 3) return null
  const [program, flag, script] = argv
  if (engine === 'claude') {
    if (programName(program) !== 'bash' || flag !== '-c') return null
    const eval_ = CLAUDE_GIT_BASH.exec(script)
    return eval_ ? eval_[1].replaceAll(`'"'"'`, `'`) : null
  }
  if (programName(program) !== 'powershell' || flag !== '-Command' || !script.startsWith(CODEX_WINDOWS_HEAD)) return null
  return script.slice(CODEX_WINDOWS_HEAD.length) || null
}

/** The command [child] runs for [engine]'s approved shell call, or null when its line is not a captured form. */
export function approvedCommand(engine: string, platform: NodeJS.Platform, child: ChildLine): string | null {
  if (!hasCapturedForm(engine, platform)) return null
  return platform === 'win32' ? windowsCommand(engine, child.nativeArgv) : posixCommand(engine, child.args)
}

/**
 * Whether [summary] stands for one whole command: one line, no key masked, and short of the cut. The cut at
 * MAX_SUMMARY_BYTES stops before a character of up to 4 bytes, so any cut summary is 197 bytes or more, and one that long
 * may stand for more than one command.
 */
export function wholeSummary(summary: string): boolean {
  return !summary.endsWith(' …') && !summary.includes('[secret]') && Buffer.byteLength(summary) <= MAX_SUMMARY_BYTES - 4
}

/** Whether [child] is the command the prompt of [summary] approved. */
export function approves(engine: string, platform: NodeJS.Platform, child: ChildLine, summary: string): boolean {
  if (!wholeSummary(summary)) return false
  const command = approvedCommand(engine, platform, child)
  return command !== null && askedSummary('Bash', { command }) === summary
}
