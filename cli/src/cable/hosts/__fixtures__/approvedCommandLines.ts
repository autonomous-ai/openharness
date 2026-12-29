/**
 * The approved command's process, as each engine starts it: seven real command lines (approved-command/*.txt), taken
 * from a process table while the command ran, home and throwaway paths replaced, and the argv the PTY host splits each
 * Windows line into. Nothing here makes up a wrapper: a test that needs another command swaps the command slot of a
 * captured line, quoted as its engine quotes it.
 */
import { readFileSync } from 'node:fs'
import type { ChildLine } from '../approvedCommand.js'

export const NAMES = [
  'macos-claude-bash', 'linux-claude-bash', 'macos-codex', 'linux-codex',
  'windows-claude-gitbash', 'windows-codex', 'windows-claude-powershell-tool',
] as const
export type CapturedName = (typeof NAMES)[number]

/** The commands the captured lines ran. */
export const RAN = {
  posix: 'python3 -c "import time; time.sleep(40)" && echo capture-done',
  gitBash: `ping -n 41 127.0.0.1 > /dev/null && echo 'capture-done'`,
  codexWindows: `ping -n 41 127.0.0.1; echo 'capture-done'`,
  powershellTool: `ping -n 41 127.0.0.1 | Out-Null; Write-Output 'capture-done'`,
} as const

/** The line exactly as stored: never trimmed, as one of them ends its first line in a real LF. */
export const line = (name: CapturedName): string =>
  readFileSync(new URL(`./approved-command/${name}.txt`, import.meta.url), 'utf8')

/** A Windows line's argv, as the PTY host gives it. */
export const argv = (name: CapturedName): string[] =>
  JSON.parse(readFileSync(new URL(`./approved-command/${name}.argv.json`, import.meta.url), 'utf8')) as string[]

const WITH_ARGV: ReadonlySet<CapturedName> = new Set(['windows-claude-gitbash', 'windows-codex'])

/** The row a process table gives for the captured line. */
export const child = (name: CapturedName): ChildLine =>
  WITH_ARGV.has(name) ? { args: line(name), nativeArgv: argv(name) } : { args: line(name) }

/** [text] with [from], which must occur once, made [to]: never String.replace, whose `$` patterns a command may hold. */
function swap(text: string, from: string, to: string): string {
  const parts = text.split(from)
  if (parts.length !== 2) throw new Error(`expected one occurrence, found ${parts.length - 1}`)
  return parts.join(to)
}

/** A command inside POSIX single quotes. */
const posix = (c: string): string => c.replaceAll("'", "'\\''")
/** A command inside Git Bash's single quotes, as it stands in the argv. */
const sq = (c: string): string => c.replaceAll("'", `'"'"'`)
/** The same on the Windows command line, each `"` written `\"`. */
const gitBash = (c: string): string => sq(c).replaceAll('"', '\\"')
/** A command inside a quoted Windows argument (no command here has a backslash before a quote). */
const win = (c: string): string => c.replaceAll('"', '\\"')

const claudePosix = (name: CapturedName) => (c: string): ChildLine =>
  ({ args: swap(line(name), `eval '${posix(RAN.posix)}'`, `eval '${posix(c)}'`) })
const codexPosix = (name: CapturedName) => (c: string): ChildLine => ({ args: swap(line(name), RAN.posix, c) })

export const MAC = claudePosix('macos-claude-bash')
export const LINUX = claudePosix('linux-claude-bash')
export const CODEX_MAC = codexPosix('macos-codex')
export const CODEX_LINUX = codexPosix('linux-codex')

export const GIT_BASH = (c: string): ChildLine => {
  const [program, flag, script] = argv('windows-claude-gitbash')
  return {
    args: swap(line('windows-claude-gitbash'), `eval '${gitBash(RAN.gitBash)}'`, `eval '${gitBash(c)}'`),
    nativeArgv: [program, flag, swap(script, `eval '${sq(RAN.gitBash)}'`, `eval '${sq(c)}'`)],
  }
}

export const CODEX_WIN = (c: string): ChildLine => {
  const [program, flag, script] = argv('windows-codex')
  return {
    args: swap(line('windows-codex'), `catch {}\n${win(RAN.codexWindows)}"`, `catch {}\n${win(c)}"`),
    nativeArgv: [program, flag, swap(script, `catch {}\n${RAN.codexWindows}`, `catch {}\n${c}`)],
  }
}
