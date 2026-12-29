/**
 * `harness device claude …` and `harness device codex …`: status, enable and disable, the way to take away or bring back
 * what the devices service sets up by itself once a dial has attached here, and the words the harness-device plugin
 * runs that a person never types: `asked` (its PermissionRequest hook), `start` (its SessionStart hook, start.ts: the
 * line a session starts with), `stop` (its Stop hook, stop.ts: a second look at a turn that ends on a question),
 * `link` (its mod, for the daemon's socket and the devices' listener's), and
 * `inbox <session id>` and `attach <session id>` (its mod on Windows, whose runtime can
 * neither reach the daemon's pipe nor the devices' nor sign for either: this process holds the session's poll and
 * proves the daemon's token, inbox.ts, and tells the devices the Claude app shows a session). `codex asked` is the
 * plugin's Codex hooks' (hooks/codex.json, codexAsked.ts), and `codex start` and `codex stop` its SessionStart and Stop
 * hooks', never typed either. `disable` marks the engine removed in dial-skill.json, which the devices service then
 * leaves alone, and removes Harness's skill from the engine's default home, from each folder an enable wrote and from
 * each the service recorded in dial-setup.json.
 * `enable` clears the mark and writes the skill into the engine's default home and back into each folder the service
 * recorded; a folder an earlier enable wrote with another home is not written again.
 * Codex's two also hold its harness-device plugin (devices/codexPlugin.ts) in the engine's default home and in each home
 * the service recorded setting it up: `enable` sets it up there, and `disable` removes it only where it is Harness's.
 * Claude Code's two cover each Orca account's Claude Code home as well, and the default home when the command runs with
 * another (in an Orca terminal), all sharing the command's `plugins/`: there the plugin is only turned on or off.
 * `disable` turns those off first and never uninstalls there: an uninstall takes the files every home names, and another
 * home's entry would then stay on with nothing left to turn off (check 8).
 * `harness device orca link` and `harness device vscode link` are Orca's plugin's word and Harness's VS Code extension's,
 * never typed either: whether the daemon is up and where the devices' socket is (on Windows their pipe, its token and
 * their record), so neither builds a path.
 * `harness device vscode enable|disable` and `harness device cursor enable|disable` are the person's way to turn
 * Harness's extension back on or off in VS Code or in Cursor, which the devices service installs by itself once a dial
 * has attached here (cable/vscodeExtensionSetup.ts): `disable` marks it removed for that editor in dial-skill.json, which
 * the service then leaves alone, before the editor's own uninstall, and `enable` clears the mark before its install
 * (devices/vscodeExtension.ts); `status` is support's. `harness device orca enable|disable` are the same for Harness's
 * plugin in Orca, which the devices service sets up by itself (cable/orcaPluginSetup.ts) from a folder in Harness's data
 * root that holds what cli.js carries (devices/orcaPlugin.ts): `disable` marks it removed before Orca's uninstall, and
 * `enable` clears the mark before setting it up and records in dial-skill.json that it did, so a removal the person makes
 * in Orca afterwards is kept; `orca status` is support's. `harness device notify` is an agent's, from the dial skill
 * (devices/notice.ts). This runs only in the `harness` command's own process; nothing the core or a service loads
 * imports this folder.
 */
import { mkdirSync, realpathSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { harnessPath } from '../config/harnessHome.js'
import { helpAsked } from '../lib/helpAsked.js'
import { claudeDisable, claudeEnable, claudeHomeDisable, claudeHomeEnable, claudeStatus, type ClaudeFailure, type ClaudePluginFiles, type ClaudeRun } from '../devices/claudePlugin.js'
import { codexMarketplace, codexPluginState, codexRemove, codexSetUp, type CodexFailure } from '../devices/codexPlugin.js'
import { DIAL_SKILL_NAMES, claudePluginState, claudePluginTurnedOff, ownDirectory, removeSkill, skillsFolderOf, writeSkill } from '../devices/dialSkill.js'
import { listable, MAX_HOMES, readPluginHomes, readRemoved, readSetup, readWritten, writeOrcaConnected, writePluginHomes, writeRemoved, type DialEngine } from '../devices/dialSkillFiles.js'
import { askDevices, tellDevices } from '../devices/listenerClient.js'
import { devicesListenerPath } from '../devices/listenerPath.js'
import { CLAUDE_SESSION_ID, devicesPipe, devicesRecordPath } from '../devices/listenerPipe.js'
import { NOTICE_USAGE, runNotice } from '../devices/notice.js'
import { notLinkedLine, readAccountDials } from '../lib/accountDial.js'
import { type OrcaPluginDeps, type OrcaPluginRun, orcaRemove, orcaSetUp, orcaStatus } from '../devices/orcaPlugin.js'
import { vscodeDisable, vscodeEnable, vscodeStatus, type VscodeChange, type VscodeEditor, type VscodeExtensionDeps } from '../devices/vscodeExtension.js'
import { heldAs, notOver, TURN_WAIT_MS } from '../lib/engineCommand.js'
import { listed as asListed, notRecorded } from '../lib/engineLines.js'
import { engineRuns, failureCode, type RunningCommand } from '../lib/engineRuns.js'
import { askDataFolderServer } from '../lib/localSocket.js'
import { localSocketRoute, socketIsPrivate } from '../lib/localTransport.js'
import { clientDaemonPipe } from '../lib/windows/installedHost.js'
import type { PipeTarget } from '../lib/windows/pipeClient.js'
import { daemonPost, runAsked } from './asked.js'
import { runCodexAsked } from './codexAsked.js'
import { inboxSessionOf, pluginActs, runInbox } from './inboxCommand.js'
import { claudeSettingsPath } from './plugin.js'
import { ownSkillIn, runStart } from './start.js'
import { codexHeadless, NUDGE_ANSWER_MS, runStop, type StopDeps } from './stop.js'

/** `asked`, `start`, `stop`, `link`, `inbox`, `attach`, `orca link` and `vscode link` are left out: they are the plugins', and
 *  typed by hand they only wait on stdin or the dial, print a path or a line, or turn the dial. `vscode status`, `cursor status` and
 *  `orca status` are too: each app shows whether Harness's extension or plugin is on. */
export const DEVICE_USAGE = `Harness device (with a dial plugged in, Claude Code and Codex are set up to ring it, and VS Code, Cursor and Orca to follow it; disable takes that away, enable brings it back):
  harness device claude status [--json]  whether the dial is on for Claude Code (its harness-device plugin on, and not removed), and its version
  harness device claude enable           set Claude Code up again: the plugin and the dial skill (Claude Code 2.1.287 or later), in each Orca account too
  harness device claude disable          remove the plugin and the dial skill, in each Orca account too; Harness leaves them removed
  harness device codex status [--json]   whether the dial is on for Codex
  harness device codex enable            set Codex up again: the plugin and the dial skill in its homes
  harness device codex disable           remove the plugin and the dial skill; Harness leaves them removed
  harness device vscode enable           set VS Code up again: Harness's extension in it
  harness device vscode disable          remove Harness's extension; Harness leaves it removed
  harness device cursor enable           set Cursor up again: Harness's extension in it
  harness device cursor disable          remove Harness's extension; Harness leaves it removed
  harness device orca enable             set Orca up again: Harness's plugin in it
  harness device orca disable            remove Harness's plugin; Harness leaves it removed
  ${NOTICE_USAGE}`

export interface DeviceDeps {
  dataDir: string
  /** The account's home, by which the paths rule finds Orca's plugin folder and Claude Code's marketplace folder in
   *  Harness's data root. */
  home: string
  port: number
  platform: NodeJS.Platform
  stdin: AsyncIterable<Buffer | string>
  /** Looked for only by the words that run Claude Code: the hook's `asked` runs on every prompt and needs none. */
  claude(): ClaudeRun | null
  /** Orca's Claude Code account homes; none when Orca is not here or could not be read. Asked only by claude enable and disable. */
  orcaHomes(): Promise<string[]>
  /** Claude Code pointed at [home], on that child alone. */
  claudeIn(home: string): ClaudeRun | null
  /** The marketplace cli.js carries, null in a run from the sources: asked only by claude enable, which writes it. */
  claudeFiles(): ClaudePluginFiles | null
  /** Claude Code's default home, dirname(env.CLAUDE_PROJECTS_DIR): the command's own, unless it runs with another
   *  CLAUDE_CONFIG_DIR (an Orca terminal's). */
  defaultClaudeHome: string
  /** The Codex home the person's Codex reads. */
  codexHome: string
  /** Whether Codex is on this computer: looked for only by `codex status` and `codex enable`. */
  codex(): boolean
  /** Codex pointed at [home], on that child alone: run only by `codex enable` and `disable`, for the plugin. */
  codexIn(home: string): ClaudeRun | null
  /** What an editor's words read and run: asked for only by `vscode|cursor status`, `enable` and `disable`. */
  vscode(editor: VscodeEditor): VscodeExtensionDeps
  /** Orca's CLI and the plugin's files cli.js carries: asked for only by `orca status`, `enable` and `disable`. */
  orca(): OrcaPluginRun
  /** The command's own environment and folder: `notify` reads its caller from them, and `claude stop` a headless run. */
  env: NodeJS.ProcessEnv
  cwd: string
  /** How `orca link` and `vscode link` find the daemon's pipe and the devices' on Windows; by default each record's
   *  process is proven by the process table (tests take it as running). */
  pipes?: { daemon(dataDir: string, port: number): Promise<PipeTarget | null>; devices(dataDir: string): Promise<PipeTarget | null> }
  /** One line and a newline on stdout, false once a write failed or stdout errored: `inbox` ends on it. */
  write(line: string): Promise<boolean>
  /** How `attach` reaches the devices' listener: `tellDevices` by default. */
  tell?: (dataDir: string, message: { type: string } & Record<string, unknown>) => Promise<boolean>
  /** How `notify`, `claude stop` and `codex stop` ask the devices' listener: `askDevices` by default, a stop's within
   *  NUDGE_ANSWER_MS. */
  ask?: (message: { type: string }) => Promise<Record<string, unknown> | number | null>
  out(line: string): void
  err(line: string): void
}

export async function runDeviceCommand(argv: string[], deps: DeviceDeps): Promise<number> {
  // Before the words that start with `-` are dropped: they are part of the agent's line.
  if (argv[0] === 'notify') return runNotice(argv.slice(1), deps)
  // At any position: `claude disable --help` dropped the flag and disabled the plugin (#5974).
  if (helpAsked(argv)) {
    deps.out(DEVICE_USAGE)
    return 0
  }
  const words = argv.filter((arg) => !arg.startsWith('-'))
  const json = argv.includes('--json')
  // The bundle's entry starts the same words without this module (inboxCommand.ts); a missing id is answered off, as the
  // mod reads lines, never the usage.
  const inboxSession = inboxSessionOf(argv)
  if (inboxSession !== null) return runInbox(inboxSession, deps)
  if (words.length <= 3 && words[0] === 'claude' && words[1] === 'attach') return attachSession(words[2] ?? '', deps)
  if (words.length === 2 && (words[0] === 'orca' || words[0] === 'vscode') && words[1] === 'link') return devicesLink(deps)
  if (words.length === 2 && words[0] === 'codex') return codexCommand(words[1], json, deps)
  if (words.length === 2 && (words[0] === 'vscode' || words[0] === 'cursor')) return vscodeCommand(words[0], words[1], json, deps)
  if (words.length === 2 && words[0] === 'orca') return orcaCommand(words[1], json, deps)
  const verb = words.length === 2 && words[0] === 'claude' ? words[1] : null
  switch (verb) {
    case 'status': {
      const running = await runningOf('claude', deps)
      const plugin = await claudeStatus({ run: deps.claude(), platform: deps.platform }, { running, settings: claudeSettingsPath(), err: deps.err })
      // Off once disable marked it, even when the uninstall after it failed: the devices service sets nothing up then.
      const status = { ...plugin, enabled: readRemoved(deps.dataDir).claude === true ? false : plugin.enabled, ...notLinked(deps) }
      deps.out(json ? JSON.stringify(status) : JSON.stringify(status, null, 2))
      return 0
    }
    case 'enable': {
      const files = deps.claudeFiles()
      // Before Claude Code is looked for: with nothing to add, an install could only fail.
      if (!files) {
        deps.err(NO_PLUGIN)
        return 1
      }
      const folder = harnessPath('claude-marketplace', deps.home)
      const result = await claudeEnable({ run: deps.claude(), platform: deps.platform, folder, files })
      if (!result.ok) {
        deps.err(withReason(result, result.error))
        return 1
      }
      // The command's own home whole before the others: their plugin is its files, and their skills folder links to its.
      const code = turnOn('claude', claudeHome(), deps)
      return code === 0 ? turnOnShared(deps) : code
    }
    case 'disable': {
      let leftOn = false
      const code = await turnOff('claude', claudeHome(), deps, async () => {
        // With no `claude` to ask as well: its install may still run, and would put the plugin back.
        const line = await heldLine('claude', deps)
        if (line) return { ok: false, error: line }
        // Once the removal is saved, so the devices service turns no Orca home on again, and before the uninstall.
        leftOn = await turnOffShared(deps)
        // Installed while another home is on: the uninstall would take the shared files it names, and a later disable
        // could then never turn it off. The removal stays saved, and the next disable finishes.
        if (leftOn) return undefined
        const run = deps.claude()
        // With no `claude` to uninstall it, a plugin on in these settings stays installed: the person is told.
        if (!run && claudePluginState(claudeSettingsPath()) === 'on') return { ok: false, error: PLUGIN_LEFT_ON, step: 'uninstall' }
        return claudeDisable({ run, platform: deps.platform })
      })
      return leftOn ? 1 : code
    }
    case 'asked': {
      // A session started before `disable` still runs the hook: with the plugin off or removed, its stdin is read and
      // nothing told.
      const post = pluginActs(deps.dataDir) ? daemonPost(deps.dataDir, deps.port) : async () => {}
      // Prints nothing, ever: what the hook prints, Claude Code reads as its decision.
      return runAsked({ stdin: deps.stdin, post })
    }
    case 'start':
      return runStart({ stdin: deps.stdin, engine: 'claude', dataDir: deps.dataDir, home: claudeHome(), acts: () => claudeSkillOn(deps.dataDir), out: deps.out })
    case 'stop':
      return runStop({
        stdin: deps.stdin, dataDir: deps.dataDir, engine: 'claude', out: deps.out, ask: nudge(deps), now: Date.now,
        // Spread, as an interface's type has no index signature for the listener's message.
        report: (message) => nudge(deps)({ ...message }),
        // `sdk-cli` under `claude -p`, `cli` in the TUI (Part 5's spike, F1).
        headless: () => /^sdk-/.test(deps.env.CLAUDE_CODE_ENTRYPOINT ?? ''),
        acts: () => claudeSkillOn(deps.dataDir),
      })
    case 'link': {
      // The socket alone: a request over it is trusted by the filesystem, so the mod is handed no credential. Where
      // there is none (Windows), or the plugin is off or removed, no answer, and the mod tries again later.
      const socketPath = localSocketRoute(deps.dataDir, deps.port, deps.platform)
      if (!socketPath || !pluginActs(deps.dataDir)) return 1
      // The mod posts its session id to the devices' listener: handed only when that socket is this account's own, never
      // one another account made or can reach. None there, or not private (no dial yet): left out, and the mod asks
      // again at an attach.
      const devicesSocket = devicesListenerPath(deps.dataDir, deps.platform)
      deps.out(JSON.stringify(devicesSocket && socketIsPrivate(devicesSocket) ? { socketPath, devicesSocket } : { socketPath }))
      return 0
    }
    default:
      deps.err(DEVICE_USAGE)
      return 1
  }
}

/** A status's `dial`, only when the account's one dial is on a computer this one holds no pin for (#5597). */
function notLinked(deps: DeviceDeps): { dial?: string } {
  const line = notLinkedLine(readAccountDials(deps.dataDir))
  return line ? { dial: line } : {}
}

async function codexCommand(verb: string, json: boolean, deps: DeviceDeps): Promise<number> {
  const supported = deps.platform === 'darwin' || deps.platform === 'linux' || deps.platform === 'win32'
  switch (verb) {
    case 'status': {
      const running = await runningOf('codex', deps)
      const status = {
        supported, installed: deps.codex(), enabled: setUp('codex', deps.dataDir),
        ...(running?.length && { running: running.map((command) => asListed(command)) }),
        ...notLinked(deps),
      }
      deps.out(json ? JSON.stringify(status) : JSON.stringify(status, null, 2))
      return 0
    }
    case 'enable': {
      const refused = !supported ? 'The dial reaches Codex on macOS, Linux and Windows.' : !deps.codex() ? 'Codex is not on this computer.' : null
      if (refused) {
        deps.err(refused)
        return 1
      }
      const code = turnOn('codex', deps.codexHome, deps)
      return code === 0 ? codexPluginOn(deps) : code
    }
    case 'disable':
      // Removing the skill looks for no Codex: it may be gone already. The plugin's removal looks for it in each home.
      return turnOff('codex', deps.codexHome, deps, () => codexPluginOff(deps))
    case 'asked': {
      // A session started before `disable` still runs the hook: with Codex removed, its stdin is read and nothing told.
      const post = readRemoved(deps.dataDir).codex !== true ? daemonPost(deps.dataDir, deps.port) : async () => {}
      // Prints nothing, ever: what the hook prints, Codex reads as its decision.
      return runCodexAsked({ stdin: deps.stdin, post, codexHome: deps.codexHome })
    }
    case 'start':
      return runStart({ stdin: deps.stdin, engine: 'codex', dataDir: deps.dataDir, home: deps.codexHome, out: deps.out, acts: () => codexSkillOn(deps) })
    case 'stop':
      return runStop({
        stdin: deps.stdin, dataDir: deps.dataDir, engine: 'codex', out: deps.out, ask: nudge(deps),
        headless: (input) => codexHeadless(input.transcript_path, deps.codexHome), acts: () => codexSkillOn(deps),
      })
    default:
      deps.err(DEVICE_USAGE)
      return 1
  }
}

/** An editor's answer as its command prints it: the state under the editor's own key, as `vscode`'s always was. */
const printed = (editor: VscodeEditor, { state, ...rest }: VscodeChange): Record<string, unknown> => ({ [editor]: state, ...rest })

/** Each answer of [editor]'s is one JSON line on stdout, failures too, with the word that says why. The removal's mark
 *  is Harness's own setting: one not saved is said on stderr, as the engines' words say it. */
async function vscodeCommand(editor: VscodeEditor, verb: string, json: boolean, deps: DeviceDeps): Promise<number> {
  switch (verb) {
    case 'status': {
      const status = printed(editor, vscodeStatus(deps.vscode(editor)))
      deps.out(json ? JSON.stringify(status) : JSON.stringify(status, null, 2))
      return 0
    }
    case 'enable': {
      // Cleared first: the devices service brings it current from then on, and a failed save installs nothing.
      if (writeRemoved(deps.dataDir, editor, false) !== undefined) {
        deps.err(SAVE_FAILED)
        return 1
      }
      const result = await vscodeEnable(deps.vscode(editor))
      deps.out(JSON.stringify(printed(editor, result)))
      return result.state === 'on' ? 0 : 1
    }
    case 'disable': {
      // Marked first, so a pass of the devices service that installs meanwhile takes it out again; the uninstall runs
      // whatever the save did.
      const saved = writeRemoved(deps.dataDir, editor, true) === undefined
      const result = await vscodeDisable(deps.vscode(editor))
      deps.out(JSON.stringify(printed(editor, result)))
      if (!saved) deps.err(SAVE_FAILED)
      return 'error' in result || !saved ? 1 : 0
    }
    default:
      deps.err(DEVICE_USAGE)
      return 1
  }
}

/**
 * Harness's plugin in Orca, from its folder in Harness's data root: Orca installs from it and copies it again at each
 * update. Each answer is one JSON line on stdout, failures too, as the editors' are; what Orca's plugin was set up with
 * (`did`) is the devices' tally's, never printed. The removal's mark and `orcaConnected` are Harness's own settings: one
 * not saved is said on stderr.
 */
async function orcaCommand(verb: string, json: boolean, deps: DeviceDeps): Promise<number> {
  const plugin = (): OrcaPluginDeps => ({ ...deps.orca(), folder: harnessPath('orca-plugin', deps.home), dataDir: deps.dataDir, err: deps.err })
  switch (verb) {
    case 'status': {
      const status = await orcaStatus(plugin())
      deps.out(json ? JSON.stringify(status) : JSON.stringify(status, null, 2))
      // In every state: 0.1.9's app reads any other exit as a failure.
      return 0
    }
    case 'enable': {
      // Cleared first: the devices service keeps it current from then on, and a failed save installs nothing.
      if (writeRemoved(deps.dataDir, 'orca', false) !== undefined) {
        deps.err(SAVE_FAILED)
        return 1
      }
      const result = await orcaSetUp(plugin(), { force: true })
      deps.out(JSON.stringify(result.orca === 'on' ? { orca: 'on' } : result))
      if (result.orca !== 'on') return 1
      // So a removal the person makes in Orca afterwards is theirs, and is not set up again.
      if (writeOrcaConnected(deps.dataDir) === undefined) return 0
      deps.err(SAVE_FAILED)
      return 1
    }
    case 'disable': {
      // Marked first, so a pass of the devices service that installs meanwhile takes it out again; the uninstall runs
      // whatever the save did.
      const saved = writeRemoved(deps.dataDir, 'orca', true) === undefined
      const result = await orcaRemove(plugin())
      deps.out(JSON.stringify(result))
      if (!saved) deps.err(SAVE_FAILED)
      return 'error' in result || !saved ? 1 : 0
    }
    default:
      deps.err(DEVICE_USAGE)
      return 1
  }
}

const ENGINE_NAMES: Record<DialEngine, string> = { claude: 'Claude Code', codex: 'Codex' }
const OTHER: Record<DialEngine, DialEngine> = { claude: 'codex', codex: 'claude' }
const SAVE_FAILED = 'Could not save the dial setting.'
/** dial-setup.json is there but could not be read: the homes the devices service set up were passed by. */
const SETUP_UNREAD = 'Could not read the dial setup.'
const PLUGIN_LEFT_ON = 'Claude Code was not found, so its harness-device plugin is still on; /plugin in Claude Code removes it.'
/** A run from the sources: only a build carries the marketplace folder's files. */
const NO_PLUGIN = 'This Harness build carries no Claude Code plugin.'
const NO_CODEX_PLUGIN = 'This Harness build carries no Codex plugin.'
/** Said once for each Codex home that failed, never its path: Codex's own line may name one. */
const CODEX_SETUP_FAILED = 'Could not set up the Codex plugin.'
const CODEX_REMOVE_FAILED = 'Could not remove the Codex plugin.'
const CODEX_LEFT_ON = 'Codex was not found, so its harness-device plugin is still on; codex plugin remove harness-device@openharness removes it.'
/** Said once for each Orca home that failed, never its path: Claude Code's own line names the account's folder. Not for a
 *  command that is not over, or could not be recorded, which has its own line. */
const ORCA_ON_FAILED = 'Could not turn on Claude Code in one Orca account.'
const ORCA_OFF_FAILED = 'Could not turn off Claude Code in one Orca account.'
/** The default home's, from an Orca terminal: where Claude Code's sessions outside Orca run. */
const DEFAULT_ON_FAILED = 'Could not turn on Claude Code outside Orca.'
const DEFAULT_OFF_FAILED = 'Could not turn off Claude Code outside Orca.'

/** Whether the dial is set up for a Claude Code session of this command's home: the plugin acts and Harness's skill is there. */
function claudeSkillOn(dataDir: string): boolean {
  return pluginActs(dataDir) && ownSkillIn(claudeHome())
}

/** The same for Codex. A config.toml that does not parse is not on: Codex cannot start a session on it. */
function codexSkillOn(deps: DeviceDeps): boolean {
  return readRemoved(deps.dataDir).codex !== true && codexPluginState(deps.codexHome) === 'on' && ownSkillIn(deps.codexHome)
}

/** What runs of [engine] by the record; null, and said, when that cannot be read. */
async function runningOf(engine: DialEngine, deps: DeviceDeps): Promise<RunningCommand[] | null> {
  try {
    return await engineRuns(deps.dataDir).running(engine)
  } catch (error) {
    deps.err(notRecorded(engine, failureCode(error)))
    return null
  }
}

/** The line of a command of [engine] that still has its turn, once that was waited for, or of a record that cannot be read
 *  or written; undefined: free. */
async function heldLine(engine: DialEngine, deps: DeviceDeps): Promise<string | undefined> {
  const hold = await engineRuns(deps.dataDir).hold(engine, TURN_WAIT_MS)
  return hold ? notOver(engine, heldAs(hold))?.line : undefined
}

/** The Stop hook's reports to the devices' listener, its nudge and a quota stop, with no answer in NUDGE_ANSWER_MS read
 *  as none. */
function nudge(deps: DeviceDeps): (message: { type: string } & Record<string, unknown>) => ReturnType<StopDeps['ask']> {
  return deps.ask ?? ((message) => askDevices(deps.dataDir, message, { timeoutMs: NUDGE_ANSWER_MS }))
}

/** The mod's `session.attach` (plugins/harness-device/hooks/device.js): the dial turns to the session the Claude app
 *  shows. One line, never an exit code or stderr: the mod reads only whether it was sent. */
async function attachSession(sessionId: string, deps: DeviceDeps): Promise<number> {
  const tell = deps.tell ?? tellDevices
  const sent = CLAUDE_SESSION_ID.test(sessionId) && pluginActs(deps.dataDir) && await tell(deps.dataDir, { type: 'attach', sessionId })
  await deps.write(JSON.stringify({ sent }))
  return 0
}

/** The command's own Claude Code home, where Claude Code's user settings are. */
function claudeHome(): string {
  return dirname(claudeSettingsPath())
}

function realPath(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/**
 * The homes besides the command's own that share its `plugins/`: Claude Code's default home, as named, when the command
 * runs with another whose `plugins/` is the default home's (an Orca terminal's: a home the person moved holds its own),
 * and Orca's Claude Code homes by real path, each once (a home listed twice or through a link is one home). The command's
 * own home is left out, as one Orca lists when the command runs in an Orca terminal: it is set up or removed already. One
 * that does not resolve is not there to run in.
 */
async function sharedHomes(deps: DeviceDeps): Promise<{ defaultHome: string | null; orca: string[] }> {
  const own = realPath(claudeHome())
  const defaultReal = realPath(deps.defaultClaudeHome)
  const orca = new Set<string>()
  for (const home of await deps.orcaHomes()) {
    const real = realPath(home)
    if (real !== null && real !== own && real !== defaultReal) orca.add(real)
  }
  const plugins = realPath(join(deps.defaultClaudeHome, 'plugins'))
  const shared = defaultReal !== own && plugins !== null && plugins === realPath(join(claudeHome(), 'plugins'))
  return { defaultHome: shared ? deps.defaultClaudeHome : null, orca: [...orca] }
}

/**
 * The plugin turned on in the other homes, one after another; a failure is said and the next is still tried. The Orca
 * homes it is on in then replace the command's own list in dial-skill.json, so the devices service leaves them alone:
 * one the person turns off afterwards stays off. dial-setup.json is the service's, never written here. The default home
 * left off fails the command: sessions outside Orca would not ring, and the devices turn on no Orca home. So does a
 * command that is not over, or could not be recorded: it is every home's, so its line is said once and no other is asked
 * after it. It and those not asked stay in the list if they were there.
 */
async function turnOnShared(deps: DeviceDeps): Promise<number> {
  const { defaultHome, orca } = await sharedHomes(deps)
  const homes = defaultHome === null ? orca : [defaultHome, ...orca]
  let code = 0
  const on: string[] = []
  for (const [at, home] of homes.entries()) {
    const isDefault = home === defaultHome
    const result = await claudeHomeEnable({ run: deps.claudeIn(home), platform: deps.platform })
    // Its own turning on that was left ends by itself: the home is on then.
    if (!isDefault && (result.ok || (result.left && result.step === 'enable'))) on.push(home)
    if (result.ok) continue
    deps.err(result.whole ? result.error : isDefault ? DEFAULT_ON_FAILED : ORCA_ON_FAILED)
    if (isDefault || result.whole) code = 1
    if (result.whole) {
      const before = readPluginHomes(deps.dataDir).homes
      on.push(...homes.slice(at).filter((each) => before.includes(each)))
      break
    }
  }
  if (writePluginHomes(deps.dataDir, on) !== undefined) {
    deps.err(SAVE_FAILED)
    return 1
  }
  return code
}

/**
 * The plugin turned off in the other homes, one after another, each failure said; true when one was left on. With no
 * `claude` there, a home whose settings read it on is one left on, as the command's own is. A command that is not over,
 * or could not be recorded, is every home's: its line is said once, and no other is asked after it.
 */
async function turnOffShared(deps: DeviceDeps): Promise<boolean> {
  const { defaultHome, orca } = await sharedHomes(deps)
  let leftOn = false
  for (const home of defaultHome === null ? orca : [defaultHome, ...orca]) {
    const run = deps.claudeIn(home)
    const result = run && await claudeHomeDisable({ run, platform: deps.platform })
    if (result ? result.ok : claudePluginState(join(home, 'settings.json')) !== 'on') continue
    leftOn = true
    const line = result && !result.ok && result.whole ? result.error : null
    deps.err(line ?? (home === defaultHome ? DEFAULT_OFF_FAILED : ORCA_OFF_FAILED))
    if (line !== null) break
  }
  return leftOn
}

/**
 * Whether Harness keeps [engine]'s skill on this computer: not removed, for Claude Code its plugin not turned off by the
 * person, and set up, by a dial attached here once, the account's dial on another computer (`accountDial`, #5597) or an
 * enable that wrote a folder. Claude Code's plugin need not be on: a Harness Claude agent brings the skill without it,
 * which this command cannot see (docs/plans/2026-11-22-needs-you-notify-design.md). A copy found in a home sets nothing
 * up: it may be one the old menu left.
 */
function setUp(engine: DialEngine, dataDir: string): boolean {
  if (readRemoved(dataDir)[engine] === true || (engine === 'claude' && claudePluginTurnedOff(claudeSettingsPath()))) return false
  const { dial, accountDial } = readSetup(dataDir)
  return dial || accountDial === true || readWritten(dataDir)[engine].length > 0
}

/**
 * The Codex homes the plugin is held in: the command's own and each the devices recorded setting it up, by real path,
 * each once; one that does not resolve is not there to run in. [recorded]: the homes the devices recorded.
 */
function codexPluginHomes(deps: DeviceDeps): { homes: string[]; recorded: Set<string> } {
  const recorded = new Set(Object.keys(readSetup(deps.dataDir).codexPlugin ?? {}))
  const homes = new Set<string>()
  for (const home of [deps.codexHome, ...recorded]) {
    const real = realPath(home)
    if (real !== null) homes.add(real)
  }
  return { homes: [...homes], recorded }
}

/** [words] with the failure's reason; the line of a command that is not over, or could not be recorded, is said alone. */
function withReason({ error, reason, whole }: Pick<ClaudeFailure, 'error' | 'reason' | 'whole'>, words: string): string {
  if (whole) return error
  return reason ? `${words} (${reason})` : words
}

/** A failure in fixed words with its reason, as Codex's own line may name a path; an older Codex is said as such. */
function codexFailure(failure: CodexFailure, words: string): string {
  return failure.step === 'unsupported' ? failure.error : withReason(failure, words)
}

/**
 * The plugin set up in each Codex home, from the folder and the carried files `claude enable` uses, one home after
 * another. A home whose marketplace is the person's own, a plugin they turned off, and a copy Codex asks the person
 * about are no failure. A command that is not over, or could not be recorded, is every home's: no other is asked after
 * it.
 */
async function codexPluginOn(deps: DeviceDeps): Promise<number> {
  const files = deps.claudeFiles()
  if (!files) {
    deps.err(NO_CODEX_PLUGIN)
    return 1
  }
  const folder = harnessPath('claude-marketplace', deps.home)
  let code = 0
  for (const home of codexPluginHomes(deps).homes) {
    const result = await codexSetUp({ run: deps.codexIn(home), home, platform: deps.platform, folder, files })
    if (result.ok) continue
    deps.err(codexFailure(result, CODEX_SETUP_FAILED))
    code = 1
    if (result.whole) break
  }
  return code
}

/**
 * The plugin removed from each Codex home where it is Harness's: its marketplace Harness's folder, or none left in a
 * home the devices recorded setting it up. A home whose marketplace is the person's own holds their install, and one
 * whose config.toml cannot be read is not known to be Harness's. With no `codex` there, a plugin on in its config.toml
 * stays: the person is told. The first failure is the one said, but for a command of Codex that is not over, or
 * could not be recorded: it is every home's, so it is said over another and no home is asked after it. Codex's turn is
 * waited for before any home's file is read, as what one says while a command of it still writes is no answer.
 */
async function codexPluginOff(deps: DeviceDeps): Promise<{ ok: true } | { ok: false; error: string }> {
  const line = await heldLine('codex', deps)
  if (line) return { ok: false, error: line }
  const folder = harnessPath('claude-marketplace', deps.home)
  const { homes, recorded } = codexPluginHomes(deps)
  let error: string | undefined
  for (const home of homes) {
    const marketplace = codexMarketplace(home, folder)
    if (marketplace !== 'harness' && !(marketplace === 'none' && recorded.has(home))) continue
    const run = deps.codexIn(home)
    if (!run) {
      if (codexPluginState(home) === 'on') error ??= CODEX_LEFT_ON
      continue
    }
    const result = await codexRemove({ run, home, platform: deps.platform })
    if (result.ok) continue
    if (result.whole) return result
    error ??= codexFailure(result, CODEX_REMOVE_FAILED)
  }
  return error === undefined ? { ok: true } : { ok: false, error }
}

/**
 * The removal is cleared before anything is made: the devices service sets the engine up again from then on, and a
 * failed save leaves nothing behind. The default home's skills folder is then recorded before the skill is written, so
 * a disable run with another home still finds it; a folder the record cannot hold gets no skill. The default home is
 * made when missing, as a fresh install has none yet; a person's own dial skill there stays. Last, each folder the
 * devices service recorded gets the skill again, since the service leaves alone one the person removed: a skills folder
 * deleted whole is made again while its home is there, and one whose home is gone is not. A record that cannot be read
 * names no folder, and is said.
 */
function turnOn(engine: DialEngine, home: string, deps: DeviceDeps): number {
  if (writeRemoved(deps.dataDir, engine, false) !== undefined) {
    deps.err(SAVE_FAILED)
    return 1
  }
  const skills = skillsFolderOf(home, true)
  const written = readWritten(deps.dataDir)[engine]
  const recorded = skills !== null && listable(skills) && (written.includes(skills) || written.length < MAX_HOMES)
  if (recorded && !written.includes(skills) && writeRemoved(deps.dataDir, engine, false, [...written, skills]) !== undefined) {
    deps.err(SAVE_FAILED)
    return 1
  }
  const setup = readSetup(deps.dataDir)
  // A folder Claude Code's skill may be in too (~/.codex/skills linked to ~/.claude/skills) keeps Claude Code's text, as
  // the devices write it (cable/dialHomeSetup.ts textOf): Codex's here would be written back at their next pass.
  const claude = engine === 'codex'
    ? new Set([skillsFolderOf(claudeHome(), false), ...readWritten(deps.dataDir).claude, ...setup.homes.claude])
    : new Set()
  const textOf = (folder: string): DialEngine => claude.has(folder) ? 'claude' : engine
  const text = recorded ? textOf(skills) : engine
  const result = recorded ? writeSkill(skills, text) : 'failed'
  if (result === 'theirs') deps.err(`${ENGINE_NAMES[engine]} already has a skill named ${DIAL_SKILL_NAMES[text]} that Harness did not write; it stays.`)
  let failed = result === 'failed'
  for (const folder of setup.homes[engine]) {
    const there = ownDirectory(folder)
    const remade = there === 'missing' && ownDirectory(dirname(folder)) === 'ok'
    if (there !== 'ok' && !remade) continue
    if ((remade && !madeFolder(folder)) || writeSkill(folder, textOf(folder)) === 'failed') failed = true
  }
  const error = failed ? `Could not write the ${ENGINE_NAMES[engine]} skill.` : setup.unread ? SETUP_UNREAD : undefined
  if (error === undefined) return 0
  deps.err(error)
  return 1
}

/** Not recursive: the home above it was checked to be this account's own folder, and nothing is made past it. */
function madeFolder(folder: string): boolean {
  try {
    mkdirSync(folder, { mode: 0o700 })
    return true
  } catch {
    return false
  }
}

/**
 * The removal is marked first, so the devices service writes no new copy while these are removed, and leaves the engine
 * alone after: the default home, each folder an enable wrote and each one the devices service recorded, at most 129
 * folders (the default home and the 64 each record holds). Each step runs whatever the one before did, so a failed one
 * leaves no more behind than it must; the first error is the one printed. A folder the other engine holds its skill in
 * (~/.codex/skills linked to ~/.claude/skills) keeps it. The command's record then keeps only the folders whose removal
 * failed, for the next disable. The service's record is only read: its one writer is the devices service, which empties
 * that engine's folders once it reads the mark; one that cannot be read names no folder, and is said.
 */
async function turnOff(engine: DialEngine, home: string, deps: DeviceDeps, plugin?: () => Promise<{ ok: true } | { ok: false; error: string } | undefined>): Promise<number> {
  let error = writeRemoved(deps.dataDir, engine, true) === undefined ? undefined : SAVE_FAILED
  const uninstalled = await plugin?.()
  if (uninstalled && !uninstalled.ok) error ??= uninstalled.error
  const written = readWritten(deps.dataDir)
  const setup = readSetup(deps.dataDir)
  if (setup.unread) error ??= SETUP_UNREAD
  const listed = setup.homes
  const other = OTHER[engine]
  const shared = setUp(other, deps.dataDir)
    ? new Set([skillsFolderOf(other === 'claude' ? claudeHome() : deps.codexHome, false), ...written[other], ...listed[other]])
    : new Set()
  const failed = new Set<string>()
  // A home linked to a listed folder is one folder, cleared once.
  for (const skills of new Set([skillsFolderOf(home, false), ...written[engine], ...listed[engine]])) {
    if (skills === null || shared.has(skills) || removeSkill(skills) !== 'failed') continue
    failed.add(skills)
    error ??= `Could not remove the ${ENGINE_NAMES[engine]} skill.`
  }
  const kept = written[engine].filter((skills) => failed.has(skills))
  if (kept.length !== written[engine].length && writeRemoved(deps.dataDir, engine, true, kept) !== undefined) error ??= SAVE_FAILED
  if (error === undefined) return 0
  deps.err(error)
  return 1
}

const WINDOWS_PIPES: NonNullable<DeviceDeps['pipes']> = { daemon: clientDaemonPipe, devices: devicesPipe }

/**
 * Orca's plugin and the VS Code extension ask this before each pass. `daemon` connects only to a socket that is this account's own, since a socket
 * a crashed daemon left behind is still there and still private. `devicesReady` does not connect: a connection there
 * counts against that listener's own, and the plugin's open finds a stale socket itself.
 * On Windows there is no socket. `daemon` is the recorded daemon pipe answering its status with its token's proof within
 * a second: once the daemon is gone, any account may create a pipe of its name. `devicesReady` is the devices' record
 * and token read and the recorded process proven running, again with no connect; their pipe and token are printed then,
 * and the plugins sign with that token and never log it. The record's path is printed either way: the plugins watch its
 * folder, as they watch the socket's.
 */
async function devicesLink(deps: DeviceDeps): Promise<number> {
  if (deps.platform === 'win32') {
    const pipes = deps.pipes ?? WINDOWS_PIPES
    const daemonUp = async (): Promise<boolean> => {
      const target = await pipes.daemon(deps.dataDir, deps.port)
      // A status only: an answer without the proof, or none in time, is 'none' or 'unknown'.
      return target !== null && typeof (await askDataFolderServer(target.pipe, 1_000, target.token)) === 'object'
    }
    // Side by side: each proof may read the process table, which starts the pty host.
    const [daemon, devices] = await Promise.all([daemonUp(), pipes.devices(deps.dataDir)])
    const devicesRecord = devicesRecordPath(deps.dataDir)
    deps.out(JSON.stringify(devices
      ? { daemon, devicesPipe: devices.pipe, devicesToken: devices.token.toString('hex'), devicesReady: true, devicesRecord }
      : { daemon, devicesReady: false, devicesRecord }))
    return 0
  }
  const daemonSocket = localSocketRoute(deps.dataDir, deps.port, deps.platform)
  const daemon = daemonSocket !== null && socketIsPrivate(daemonSocket) && await takesConnect(daemonSocket)
  const devicesSocket = devicesListenerPath(deps.dataDir, deps.platform)
  const devicesReady = devicesSocket !== null && socketIsPrivate(devicesSocket)
  deps.out(JSON.stringify(devicesSocket ? { daemon, devicesSocket, devicesReady } : { daemon, devicesReady }))
  return 0
}

/** Whether something listens on the Unix socket at `path`: it takes a connect within `ms`. Never throws. */
export function takesConnect(path: string, ms = 1_000, open: (path: string) => Socket = connect): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = open(path)
    let settled = false
    const settle = (taken: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(taken)
    }
    const timer = setTimeout(() => settle(false), ms)
    // Kept after it settles: a late error on a destroyed socket would otherwise be thrown.
    socket.on('error', () => settle(false))
    socket.once('connect', () => settle(true))
  })
}
