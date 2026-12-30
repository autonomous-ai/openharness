// How Muse Code runs Harness's hook on Windows: a small `.cmd` of Harness's own, named in Muse's settings by its path alone.
//
// Muse gives a hook's line to `cmd.exe /C` with each quote in it as `\"`, which cmd.exe does not read as one (1.5.5,
// measured): a line that quotes a path with a space runs nothing. So the line holds no quote and no argument, and what
// cmd.exe would read as its own stands behind a caret. The arguments are in the file, a fixed line of ours.
import { join, win32 } from 'node:path'
import { HookPreparationHeld } from '../engines/kit/nativeHookFiles.js'

export const MUSE_HOOK_FILE = 'harness-muse-hook.cmd'
export const museHookFile = (dataDir: string): string => join(dataDir, MUSE_HOOK_FILE)

const LINE = /^(?:[a-z]:)?[\\/](?:(?:\^.|[^\s^"&|<>])*[\\/])?harness-muse-hook\.cmd$/i

/** Whether [command] is a line `museHookLine` writes. */
export const isMuseHookLine = (command: unknown): boolean => typeof command === 'string' && LINE.test(command)

/** The hook line that runs [file]; one that would not be known as ours again is none. */
export function museHookLine(file: string): string {
  // `%…%` is read behind a caret too, and `, ; =` part a command from its arguments.
  if (/["%!,;=]/.test(file)) throw new HookPreparationHeld('the hook file\'s path holds a sign cmd.exe reads as more than text')
  const line = file.replace(/[ &|<>^()]/g, '^$&')
  if (!isMuseHookLine(line)) throw new HookPreparationHeld('the hook file\'s path holds a sign a hook line cannot')
  return line
}

/** What [file] holds to run [argv]. cmd.exe reads it in the computer's own code page, so a path with a letter beyond plain
 *  ones is told from the folder the file is in, which cmd.exe knows whole. */
export function museHookRun(argv: readonly string[], file: string): string {
  const plain = (text: string): boolean => /^[ -~]*$/.test(text)
  const words = argv.map((arg) => {
    if (/^[\w-]+$/.test(arg)) return arg
    const path = win32.isAbsolute(arg) ? win32.resolve(arg) : arg
    const near = plain(path) ? null : win32.relative(win32.dirname(file), path) || '.'
    if (/["\r\n]/.test(path) || path.endsWith('\\') || (near !== null && (!plain(near) || win32.isAbsolute(near)))) {
      throw new HookPreparationHeld('a hook argument cannot be written in the hook file')
    }
    return near === null ? `"${path.replaceAll('%', '%%')}"` : `"%~dp0${near.replaceAll('%', '%%')}"`
  })
  return `@${words.join(' ')}\r\n`
}
