// Muse Code's hooks, for the devices alone: what an agent of the person's in a plain terminal is doing is shown on their
// device. The devices' process writes them once a dial needs the rows, as it sets up Codex's plugin, and `harness
// uninstall` takes them out with the same rules (lib/uninstall/deps.ts). The daemon's core knows nothing of them: in a
// Harness pane it reads Muse's turns from the transcript.
//
// They live in the person's own settings.json, so they go in and out of its text and every other byte stays. A file Muse
// does not read itself, or that cannot be read, is left alone. Measured on Muse Code 1.5.5: it reads no settings file
// without `"schema_version": 1`, none with a comment, and none after a byte order mark.
import { existsSync, lstatSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { env } from '../config/env.js'
import { failure, type HookFileRemoval } from '../engines/kit/hookRemovalOutcome.js'
import { HookPreparationHeld, inspectHookFile, runHookPreparation } from '../engines/kit/nativeHookFiles.js'
import { HOOK_SCRIPT, hookArgv, missingHookScript, quoteHookCommand } from '../engines/kit/notifyHooks.js'
import { hostPlatform } from '../engines/kit/windowsFiles.js'
import { baseNode } from '../harnessd/baseNode.js'
import { errorKind } from '../lib/log.js'
import { atomicWriteFile } from '../lib/secureState.js'
import { museHookFile, museHookLine, museHookRun } from './museHookFile.js'
import { object, withHook, withoutHooks, type SettingsHook } from './settingsHookText.js'

/** What the device shows: the session, each turn and its end. None of a sub-agent's: Muse runs one of its own after each
 *  answer. */
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd']
const TIMEOUT_S = 5
/** A settings file with nothing in it yet, as Muse reads one: what one Harness makes starts as. */
const EMPTY = '{"schema_version":1}\n'

export const museSettingsFile = (): string => join(env.MUSE_CONFIG_DIR, 'settings.json')

/** The settings [file] as it is, checked to be one whose text can be changed; null where there is none. */
function settings(file: string, content: string | null): string | null {
  if (content === null) return null
  if (statSync(file).size !== Buffer.byteLength(content)) throw new HookPreparationHeld('the settings file does not start as plain UTF-8, which Muse does not read')
  const parsed: unknown = JSON.parse(content)
  if (!object(parsed)) throw new HookPreparationHeld('the settings do not have the declared object shape')
  return content
}

/** [content], held where its version is another than the one Muse reads. Taking the hooks out asks for none: a later Muse
 *  may have moved the file on, and would run them with their script gone. */
function known(content: string): string {
  if ((JSON.parse(content) as { schema_version?: unknown }).schema_version !== 1) throw new HookPreparationHeld('the settings file is not of the version Muse reads')
  return content
}

/** The line that runs [argv] on Windows, by the hook file, written first where it says another. */
function viaFile(argv: readonly string[]): string {
  const file = museHookFile(env.ADAPTER_DATA_DIR)
  const [line, run] = [museHookLine(file), museHookRun(argv, file)]
  if (readOr(file) !== run) atomicWriteFile(file, run, 'cache')
  return line
}

const readOr = (file: string): string | null => { try { return readFileSync(file, 'utf8') } catch { return null } }

/** The notify.mjs the hooks run: the installed CLI's, else a checkout's own. A release's devices run from the lean bundle in
 *  the data folder (harnessd/leanBundle.ts), with none beside them. */
function hookScript(): string {
  const installed = join(env.ADAPTER_CLI_DIR, 'notify.mjs')
  if (existsSync(installed)) return installed
  if (missingHookScript()) throw new HookPreparationHeld('notify.mjs is missing')
  return HOOK_SCRIPT
}

/** Harness's hooks into Muse's settings, for the daemon on [port]. Whether the file changed. */
export async function installMuseHooks(port: number, platform = hostPlatform(), file = museSettingsFile()): Promise<boolean> {
  const script = hookScript()
  // Claude Code's line names no engine: the rest of the arguments are the same for every engine. The devices run under a
  // name of their own (harnessd/processName.ts), and a hook that names no `node` is not known as ours again.
  const [node, , ...rest] = hookArgv(port, 'claude')
  const argv = [baseNode(node), script, ...rest, '--engine', 'muse']
  const command = platform === 'win32' ? viaFile(argv) : quoteHookCommand('bash', argv) as string
  // Beside the turn (`async`): Muse waits for any other hook before it goes on.
  const hook: SettingsHook = { type: 'command', command, timeout: TIMEOUT_S, async: true }
  const next = (content: string | null): string => withHook(known(settings(file, content) ?? EMPTY), EVENTS, hook)
  // Looked at with no preparation first: one flushes the file to the disk, changed or not.
  const now = inspectHookFile(file).content
  if (next(now) === now) return false
  return runHookPreparation([file], async (attempt) => {
    const observed = inspectHookFile(file)
    ;(await observed.replace(next(observed.content), attempt)).verify()
    return true
  }, { identity: JSON.stringify(['muse', file, command]) })
}

/** What each line of Harness's names. */
const NAMED = /notify\.mjs|harness-muse-hook\.cmd/

/** Harness's hooks out of Muse's settings, for `harness uninstall`: a file Harness made and nobody wrote in goes too, and
 *  the hook file once nothing names it. */
export async function removeMuseHooks(file = museSettingsFile()): Promise<HookFileRemoval> {
  try {
    const removal = await runHookPreparation([file], async (attempt) => {
      const observed = inspectHookFile(file)
      if (observed.content === null || !NAMED.test(JSON.stringify(JSON.parse(observed.content)))) return { file, removed: 0 }
      const { text, removed } = withoutHooks(settings(file, observed.content)!)
      if (removed === 0) return { file, removed }
      const made = text === EMPTY && !lstatSync(file).isSymbolicLink()
      ;(await (made ? observed.remove(attempt) : observed.replace(text, attempt))).verify()
      return { file, removed }
    }, { identity: JSON.stringify(['uninstall', file]) })
    rmSync(museHookFile(env.ADAPTER_DATA_DIR), { force: true })
    return removal
  } catch (error) {
    return { file, removed: 0, failed: failure(error) }
  }
}

const isFolder = (path: string): boolean => { try { return statSync(path).isDirectory() } catch { return false } }

/** The devices' own upkeep of the hooks, asked at each open scan: written once Muse has a folder here, brought current when
 *  the daemon's port or its folder moved, or the person's file lost them. What came of it is said once, not at each scan. */
export function createMuseHookSetup(deps: { port(): number; log(line: string): void; platform?: NodeJS.Platform }): { pass(): Promise<void> } {
  let said = ''
  const say = (line: string): void => { if (line !== said) deps.log(line); said = line }
  return {
    pass: async () => {
      if (!isFolder(dirname(museSettingsFile())) && !isFolder(env.MUSE_HOME)) return
      try {
        if (await installMuseHooks(deps.port(), deps.platform)) say('[device] muse hooks · installed')
      } catch (error) {
        say(`[device] muse hooks · not installed · ${error instanceof HookPreparationHeld ? error.hold : errorKind(error)}`)
      }
    },
  }
}
