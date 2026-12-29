/**
 * Claude Code's harness-device plugin: whether it is installed and on, which a status reads in Claude Code's settings, and
 * installing, turning on, updating or uninstalling it, all through Claude Code's own `claude plugin` commands. Harness
 * never writes Claude Code's settings itself. The plugin comes from a marketplace folder Harness writes from what cli.js
 * carries, which Claude Code reads in place, so no git or GitHub is needed. It runs in the `harness` command's own process (`harness device claude …`) and
 * in the devices' process, which sets the plugin up once a dial has attached. On Windows that is the core's process,
 * where the devices run through the inline door (services/inline.ts `startDevices`) until Windows services run in their
 * own process; elsewhere never the core's.
 */
import { existsSync, realpathSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { agentCommandOwnershipSnapshotAsync, engineNearby, installedEngineBin } from '../lib/engineBin.js'
import { engineRunner, notOver, type EngineAnswer, type EngineRun } from '../lib/engineCommand.js'
import { listed as asListed, type EngineName } from '../lib/engineLines.js'
import type { RunningCommand } from '../lib/engineRuns.js'
import { DIAL_PLUGIN_ID, readClaudePlugin } from './dialSkill.js'
import { ensurePluginFolder } from './pluginFolder.js'
import { accountHome } from '../lib/accountHome.js'

declare const __CLAUDE_PLUGIN__: string | undefined

export const MARKETPLACE = 'openharness'
export const MIN_CLAUDE = '2.1.287'
/** The newest Claude Code whose waiting screens were read (docs/engines.md, "Verifying a new Claude Code or Codex
 *  version"), this exact version, as `engines/waitingScreens/claude.spec.ts` checks. Raised after checking a newer one. */
export const NEWEST_VERIFIED_CLAUDE = '2.1.351'

/** [timedOut] alone: a call that was not made, as its step's time was up. */
export type ClaudeAnswer = EngineAnswer
export type ClaudeRun = EngineRun

export interface ClaudeDeps {
  run: ClaudeRun | null
  platform: NodeJS.Platform
}

/** What cli.js carries for the marketplace folder (scripts/lib/claudePluginBundle.mjs): each file's text by its path
 *  in the folder, and the files Claude Code runs by their path. */
export interface ClaudePluginFiles { files: Readonly<Record<string, string>>; executable: readonly string[] }

/** The folder and what cli.js carries for it; files() is null in a run from the sources. */
export interface ClaudePluginSource { folder: string; files(): ClaudePluginFiles | null }

/** What an install or an update needs as well: the marketplace folder Claude Code reads the plugin from, by its absolute
 *  path (harnessPath's), and its files. */
export interface ClaudeInstallDeps extends ClaudeDeps {
  folder: string
  files: ClaudePluginFiles
}

/** [supported] is null where Claude Code was not asked its version beside what runs, or is not over with it. [installed]:
 *  its settings have the plugin's entry; [enabled]: turned on; both null where they cannot be read. */
export interface ClaudeStatus {
  supported: boolean | null
  installed: boolean | null
  enabled: boolean | null
  claudeVersion: string | null
  /** Claude Code's commands that run; left out when there are none. */
  running?: ReturnType<typeof asListed>[]
}

/** What a status reads besides Claude Code: its commands in the record, null when that cannot be read; its settings file;
 *  and where a version that could not be recorded is said. */
export interface ClaudeSeen { running: readonly RunningCommand[] | null; settings: string; err(line: string): void }

/** Whose `openharness` marketplace a home has: Harness's folder, the person's own, or none. */
export type MarketplaceOwner = 'harness' | 'own' | 'none'

/** Which call failed: a fixed word the devices count, where Claude Code's own line could name a path. */
export type ClaudeStep = 'unsupported' | 'launcher' | 'list' | 'folder' | 'marketplace' | 'install' | 'enable' | 'disable' | 'uninstall' | 'update'
/** [reason]: why, in a fixed word (failureReason), or the folder write's error code; none for a failure that made no call.
 *  [whole]: a command is not over or could not be recorded (notOver), and [error] is the whole line to say of it.
 *  [left]: it is this call's own, which was left. */
export type ClaudeResult = { ok: true } | { ok: false; error: string; step: ClaudeStep; reason?: string; whole?: true; left?: true }
export type ClaudeFailure = Extract<ClaudeResult, { ok: false }>
/** What the devices' setup did: installed or updated the plugin; found it current, on as it should be; or found it absent,
 *  not on as the person left it, and ran nothing for it. */
export type ClaudeSetup = { ok: true; outcome: 'installed' | 'updated' | 'current' | 'absent' } | ClaudeFailure

/** The marketplace add, its update, the install and the plugin's update can fetch (a marketplace from GitHub, which
 *  people added before Harness carried its own); every other call only reads or writes local settings. */
const FETCH_MS = 60_000
const LOCAL_MS = 15_000
/** `claude plugin list --json` grows with every installed plugin; past this the output is not ours to read. */
const MAX_OUTPUT_BYTES = 1024 * 1024
const UNSUPPORTED: ClaudeFailure = { ok: false, error: `Claude Code ${MIN_CLAUDE} or later is needed.`, step: 'unsupported' }
const LAUNCHER: ClaudeFailure = { ok: false, error: 'Harness cannot run this claude launcher.', step: 'launcher' }
const FOLDER_ERROR = "Harness could not write Claude Code's plugin folder."
const NO_ANSWER = 'Claude Code did not answer.'
const UNLISTED = 'Claude Code did not list its plugins.'

/**
 * [bin], which is [engine]'s, run by lib/engineCommand.ts; [env] the child's environment, the process's own by default.
 * [cwd]: its folder. With none it is the engine's home that [env] names, else the home folder, as one left running keeps its
 * folder open, which on Windows cannot be renamed or deleted then: never the project its caller is in. From the home folder
 * one pointed at another home would take the default one's settings as a project's. Where that home is not there yet, or is
 * spelled from where its caller is, it runs where its caller is.
 * [log]: where a command left running is said; nowhere when left out.
 */
export function claudeRunner(
  bin: string, env = process.env, platform: NodeJS.Platform = process.platform, cwd?: string, engine: EngineName = 'claude', log?: (line: string) => void,
): ClaudeRun {
  const home = engine === 'claude' ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME
  const folder = home ? (isAbsolute(home) && existsSync(home) ? home : undefined) : accountHome()
  return engineRunner({ engine, bin, env, platform, cwd: cwd ?? folder, maxBytes: MAX_OUTPUT_BYTES, log })
}

/** The Claude Code binary as Harness finds it for its own agents, run with no shell; null when it is not installed. */
export function claudeRun(): ClaudeRun | null {
  const bin = claudeInstalled()
  return bin ? claudeRunner(bin) : null
}

/** Claude Code as claudeRun() finds it, pointed at [home] on this child alone. null: no `claude`. */
export function claudeRunIn(home: string): ClaudeRun | null {
  const bin = claudeInstalled()
  return bin ? claudeRunner(bin, pointedAt(home, process.env)) : null
}

/** engineBin's lookup names a file as it is spelled, and on Windows `claude` is `claude.exe` or an npm `claude.cmd`:
 *  there the nearby lookup, which tries Windows' extensions, finds it on PATH and where the installers put it. */
function claudeInstalled(): string | null {
  return process.platform === 'win32' ? engineNearby('claude') : installedEngineBin('claude')
}

/** [env] for a child pointed at [home]: ~/.claude is Claude Code's own default, which it reads with no CLAUDE_CONFIG_DIR. */
function pointedAt(home: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const pointed = { ...env }
  if (home === join(accountHome(), '.claude')) delete pointed.CLAUDE_CONFIG_DIR
  else pointed.CLAUDE_CONFIG_DIR = home
  return pointed
}

/**
 * [engine]'s binary as the daemon finds it for its own agents; null when it is not here or the lookup failed.
 * With [shell] the lookup reads the person's interactive PATH, which the devices' own (launchd's bare one) may lack, by
 * starting their login shell; without it, it looks only where no shell is started. Windows has no login shell to read,
 * and the devices there have the person's own PATH: both look where no shell is started (claudeInstalled).
 */
export async function engineLookup(engine: 'claude' | 'codex', shell: boolean): Promise<string | null> {
  try {
    return shell && process.platform !== 'win32' ? installedEngineBin(engine, await agentCommandOwnershipSnapshotAsync()) : engineNearby(engine)
  } catch {
    return null
  }
}

/** A found [bin]'s environment: its folder first on PATH, so an npm install's `#!/usr/bin/env node` finds the node
 *  beside it. */
export function foundEnv(bin: string): NodeJS.ProcessEnv {
  return { ...process.env, PATH: [dirname(bin), process.env.PATH].filter(Boolean).join(delimiter) }
}

/**
 * The [bin] engineLookup found, pointed at [home] whatever CLAUDE_CONFIG_DIR the daemon was started with (an Orca
 * profile's shell), so the plugin goes into the home whose settings the devices read; ~/.claude is Claude Code's own
 * default and needs none. [cwd] and [log]: claudeRunner's.
 */
export function claudePointed(bin: string, home: string, cwd?: string, log?: (line: string) => void): ClaudeRun {
  return claudeRunner(bin, pointedAt(home, foundEnv(bin)), process.platform, cwd, 'claude', log)
}

/** Claude Code as engineLookup finds it, pointed at [home]; null when it does not. The devices' own, so what it leaves
 *  running is in their log. */
export async function claudeFound(home: string, shell: boolean): Promise<ClaudeRun | null> {
  const bin = await engineLookup('claude', shell)
  return bin ? claudePointed(bin, home, undefined, (line) => console.log(line)) : null
}

const VERSION = /(\d+)\.(\d+)\.(\d+)/

/** By number, part by part: 2.10.0 is after 2.9.0. */
function atLeast(version: string, min: string): boolean {
  const [a, b] = [VERSION.exec(version)!, VERSION.exec(min)!].map((match) => match.slice(1).map(Number))
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}

/** Why a `--version` [answer] says nothing of what Claude Code is: its launcher is one Harness does not run, or it is not
 *  over. null: whatever it says is its own. */
function notAsked(answer: ClaudeAnswer): ClaudeFailure | null {
  if (answer.refused) return LAUNCHER
  return notOver('claude', answer) && failure(answer, 'launcher')
}

const askVersion = (run: ClaudeRun): Promise<ClaudeAnswer> => run(['--version'], LOCAL_MS)

/** On Windows `claude` on PATH can be the Claude desktop app's `Claude.exe`, whose `--version` names no Claude Code and
 *  whose every other call opens its window: an answer there without "Claude Code" is the app's, and it is asked nothing
 *  more. No answer (a kill, a failed start, an exit not 0) is not the app's: it says nothing of what runs. */
function desktopApp({ code, stdout }: ClaudeAnswer, platform: NodeJS.Platform): boolean {
  return platform === 'win32' && code === 0 && !stdout.includes('Claude Code')
}

/** Claude Code's version in its `--version` [answer]; null for no answer, none in it, or the desktop app's. */
function versionIn(answer: ClaudeAnswer, platform: NodeJS.Platform): string | null {
  return answer.code !== 0 || desktopApp(answer, platform) ? null : VERSION.exec(answer.stdout)?.[0] ?? null
}

function supports(platform: NodeJS.Platform, claudeVersion: string | null): boolean {
  return (platform === 'darwin' || platform === 'linux' || platform === 'win32') && !!claudeVersion && atLeast(claudeVersion, MIN_CLAUDE)
}

/** [run] when its Claude Code can take the plugin, asked with one `--version`: an old one is asked nothing more, nor a
 *  launcher Harness does not run. */
async function supportedRun({ run, platform }: ClaudeDeps): Promise<ClaudeRun | ClaudeFailure> {
  if (!run) return UNSUPPORTED
  const answer = await askVersion(run)
  return notAsked(answer) ?? (supports(platform, versionIn(answer, platform)) ? run : UNSUPPORTED)
}

/** [run], and on Windows only once its `--version` answered: the desktop app's answer has nothing of Claude Code's to
 *  take out (null), and no answer is a failure, as a list that cannot be read is, so an undo owed stays owed. */
async function claudeCodeRun({ run, platform }: ClaudeDeps): Promise<ClaudeRun | ClaudeFailure | null> {
  if (!run || platform !== 'win32') return run
  const answer = await askVersion(run)
  const unknown = notAsked(answer)
  if (unknown) return unknown
  if (answer.code !== 0) return failure(answer, 'list')
  return desktopApp(answer, platform) ? null : run
}

/** What cli.js carries for the marketplace folder; null in a run from the sources, which has no build's define. */
export function carriedClaudePlugin(): ClaudePluginFiles | null {
  return typeof __CLAUDE_PLUGIN__ === 'string' ? JSON.parse(__CLAUDE_PLUGIN__) as ClaudePluginFiles : null
}

/** git as the program that did not run: a spawn's (Node's, and Bun's on Windows), a shell's or cmd.exe's not found. Only
 *  where the name stands alone or ends a path, so a repository's `.git` (`openharness.git`) never counts. */
const NO_GIT = new RegExp([
  String.raw`\bspawn(?:Sync)? (?:\S*[\\/])?git(?:\.exe)?(?:\s|$)`,
  String.raw`Command '(?:[^']*[\\/])?git(?:\.exe)?' not found`,
  String.raw`(?<![.\w])git: (?:command )?not found`,
  String.raw`command not found: git\b`,
  String.raw`'git(?:\.exe)?' is not recognized`,
].join('|'))
const NETWORK = /Could not resolve host|Failed to connect|Connection timed out|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|ECONNRESET|\bSSL\b|\bTLS\b/i
/** Claude Code's refusal of a marketplace name it has, never a file's EEXIST. */
const EXISTS = /already added from a different source|marketplace ['"][^'"\n]+['"] (?:is )?already exists/i

/** Why a call failed, in a fixed word the devices can log: Claude Code's own line can name a path. The first that holds. */
export function failureReason(answer: ClaudeAnswer): string {
  const over = notOver('claude', answer)
  if (over) return over.reason
  const { code, stderr, timedOut } = answer
  if (code === null) return timedOut ? 'timeout' : 'no answer'
  if (/xcrun: error|invalid active developer path|CommandLineTools/.test(stderr)) return 'no xcode tools'
  if (NO_GIT.test(stderr)) return 'no git'
  if (NETWORK.test(stderr)) return 'network'
  if (EXISTS.test(stderr)) return 'exists'
  return `exit ${code}`
}

/** A failure as the devices log it: `<step> · <reason>`, the step alone when it has no reason, or the reason alone when
 *  it is that a command is not over or could not be recorded: whichever call met it says nothing more. */
export function failureWords({ step, reason, whole }: ClaudeFailure): string {
  if (!reason) return step
  return whole ? reason : `${step} · ${reason}`
}

/** A call's failure: the first line Claude Code wrote about it, or [none] when it wrote nothing, and why. One that is
 *  not over, or was not recorded, has its whole line. */
function failure(answer: ClaudeAnswer, step: ClaudeStep, none = NO_ANSWER): ClaudeFailure {
  const over = notOver('claude', answer)
  if (over) return { ok: false, error: over.line, step, reason: over.reason, whole: true, ...(answer.timedOut && { left: true }) }
  return { ok: false, error: answer.stderr.split('\n').map((line) => line.trim()).find(Boolean) ?? none, step, reason: failureReason(answer) }
}

/** A list that failed, ran out of time or is not JSON says nothing of what is there: a failure, never an empty list. */
async function jsonList(run: ClaudeRun, args: string[]): Promise<Record<string, unknown>[] | ClaudeFailure> {
  const answer = await run(args, LOCAL_MS)
  if (answer.code !== 0) return failure(answer, 'list', UNLISTED)
  try {
    const value: unknown = JSON.parse(answer.stdout)
    if (Array.isArray(value)) return value.filter((entry) => !!entry && typeof entry === 'object')
  } catch { /* not JSON: the failure below */ }
  return { ...failure(answer, 'list', UNLISTED), reason: 'not json' }
}

/** The device plugin's hooks files: Claude Code's and Codex's. */
const HOOKS_FILES = ['plugins/harness-device/hooks/hooks.json', 'plugins/harness-device/hooks/codex.json']

/**
 * [files] as the marketplace folder holds them on [platform]. On Windows the device plugin's hooks files have no `Stop`
 * entry in this release: the engine waits for a Stop hook at every turn end, and there PowerShell's start and Node's
 * load added 0.7-1.5 s to each (the needs-you-right design, Part 5). It comes back with a faster start. The folder is
 * written from it and Codex's fingerprint is taken of it, so the copy Codex trusts is the one written.
 */
export function pluginFilesOn(files: ClaudePluginFiles, platform: NodeJS.Platform): ClaudePluginFiles {
  if (platform !== 'win32') return files
  const on = { ...files.files }
  for (const path of HOOKS_FILES) {
    const declared = on[path] === undefined ? undefined : JSON.parse(on[path]) as { hooks?: Record<string, unknown> }
    if (!declared?.hooks || !Object.hasOwn(declared.hooks, 'Stop')) continue
    delete declared.hooks.Stop
    on[path] = `${JSON.stringify(declared, null, 2)}\n`
  }
  return { files: on, executable: files.executable }
}

/** Writes the marketplace folder, Claude Code's and Codex's alike, with [files] as [platform] holds them; null when it
 *  holds them now, else the write's error code. */
export function writeFolder({ folder, files, platform }: Pick<ClaudeInstallDeps, 'folder' | 'files' | 'platform'>): string | null {
  const on = pluginFilesOn(files, platform)
  const written = ensurePluginFolder(folder, on.files, on.executable)
  return typeof written === 'object' ? written.failed : null
}

const folderFailure = (code: string): ClaudeFailure => ({ ok: false, error: FOLDER_ERROR, step: 'folder', reason: code })

/** A project-scope entry turns the plugin on for one repository only; the dial needs it in every session. */
async function userEntry(run: ClaudeRun): Promise<{ ok: true; entry?: Record<string, unknown> } | ClaudeFailure> {
  const plugins = await jsonList(run, ['plugin', 'list', '--json'])
  if (!Array.isArray(plugins)) return plugins
  return { ok: true, entry: plugins.find((plugin) => plugin.id === DIAL_PLUGIN_ID && plugin.scope === 'user') }
}

/** Whether the plugin is installed and on, by Claude Code's [settings]: a file that is not there has no entry of it. */
function inSettings(settings: string): Pick<ClaudeStatus, 'installed' | 'enabled'> {
  const state = readClaudePlugin(settings)
  if (state === 'unknown' && existsSync(settings)) return { installed: null, enabled: null }
  return { installed: state === 'on' || state === 'turned-off', enabled: state === 'on' }
}

/**
 * Claude Code is asked its `--version` alone, which touches no login: what its plugin commands would tell is read from its
 * settings, as whoever asks for a status may end this process and all it started (`harness logs export`, on Windows). It
 * is not asked beside a command of its own that runs, or where nothing can say whether one does, and its turn is not waited
 * for. With nothing [seen] the version is all that is told.
 */
export async function claudeStatus({ run, platform }: ClaudeDeps, seen?: ClaudeSeen): Promise<ClaudeStatus> {
  const asked = seen?.running !== null && !seen?.running.length
  const answer = asked && run ? await run(['--version'], LOCAL_MS, 0) : null
  const over = answer && notOver('claude', answer)
  if (over && answer.unrecorded !== undefined) seen?.err(over.line)
  const claudeVersion = answer && versionIn(answer, platform)
  const running = [...seen?.running ?? [], ...answer?.running ? [answer.running] : []]
  return {
    supported: asked && !over ? supports(platform, claudeVersion) : null,
    ...seen ? inSettings(seen.settings) : { installed: null, enabled: null },
    claudeVersion,
    ...(running.length > 0 && { running: running.map((command) => asListed(command)) }),
  }
}

/** Runs one call that changes something; a failure is the first line Claude Code wrote about it, and the call's step. */
async function change(run: ClaudeRun, args: string[], timeoutMs: number, step: ClaudeStep): Promise<ClaudeFailure | null> {
  const answer = await run(args, timeoutMs)
  return answer.code === 0 ? null : failure(answer, step)
}

/** Adds the written marketplace folder when no `openharness` marketplace is there, then installs the plugin. One there
 *  already, from GitHub or from the folder, is kept: removing it would uninstall every plugin it gave. */
async function install(run: ClaudeRun, deps: ClaudeInstallDeps): Promise<ClaudeFailure | null> {
  // Marketplaces that cannot be read are taken as none: at worst the add runs again, and its own failure is counted. A
  // list that is not over is not taken so: nothing more is asked.
  const marketplaces = await jsonList(run, ['plugin', 'marketplace', 'list', '--json'])
  if (!Array.isArray(marketplaces) && marketplaces.whole) return marketplaces
  const added = Array.isArray(marketplaces) && marketplaces.some((marketplace) => marketplace.name === MARKETPLACE)
  if (!added) {
    // The absolute path, on Windows too (`C:\...`, which Claude Code takes as a local path): a relative one could be
    // kept as it was given, and read against wherever Claude Code runs next.
    const failed = await change(run, ['plugin', 'marketplace', 'add', deps.folder], FETCH_MS, 'marketplace')
    if (failed) return failed
  }
  const tryInstall = () => change(run, ['plugin', 'install', DIAL_PLUGIN_ID, '--scope', 'user'], FETCH_MS, 'install')
  let failed = await tryInstall()
  // A clone made before harness-device was in the marketplace does not list it: pulled once, the install is tried again.
  if (failed && !failed.whole && added) failed = await change(run, ['plugin', 'marketplace', 'update', MARKETPLACE], FETCH_MS, 'marketplace') ?? await tryInstall()
  return failed
}

/*
 * Enable and the first setup write the folder before Claude Code lists anything, not only for an install: Claude Code
 * reads the plugin from it in place, and a plugin listed while it is gone (`harness uninstall` took Harness's data, or a
 * hand removed it) has nothing to run until it is written again.
 */

/** The plugin installed, or turned on; a folder that could not be written fails it once the plugin is on. */
export async function claudeEnable(deps: ClaudeInstallDeps): Promise<ClaudeResult> {
  const run = await supportedRun(deps)
  if (typeof run !== 'function') return run
  const unwritten = writeFolder(deps)
  const listed = await userEntry(run)
  if (!listed.ok) return listed
  // Nothing to add without the folder.
  if (!listed.entry) return unwritten ? folderFailure(unwritten) : await install(run, deps) ?? { ok: true }
  const failed = listed.entry.enabled === true ? null : await change(run, ['plugin', 'enable', DIAL_PLUGIN_ID, '--scope', 'user'], LOCAL_MS, 'enable')
  return failed ?? (unwritten ? folderFailure(unwritten) : { ok: true })
}

/** The devices' first setup: the plugin installed as enable installs it, and one already there left as it is. One the
 *  person turned off is theirs: only `harness device claude enable` turns it back on. A folder that could not be written
 *  fails it, as it fails an update: the plugin listed would read nothing, and the version recorded over it would leave it
 *  so until the next CLI update. */
export async function claudeSetUp(deps: ClaudeInstallDeps): Promise<ClaudeSetup> {
  const run = await supportedRun(deps)
  if (typeof run !== 'function') return run
  const unwritten = writeFolder(deps)
  if (unwritten) return folderFailure(unwritten)
  const listed = await userEntry(run)
  if (!listed.ok) return listed
  if (!listed.entry) return await install(run, deps) ?? { ok: true, outcome: 'installed' }
  return { ok: true, outcome: listed.entry.enabled === true ? 'current' : 'absent' }
}

/** Uninstalls the plugin and keeps the marketplace, which the harness plugin may come from too. */
export async function claudeDisable(deps: ClaudeDeps): Promise<ClaudeResult> {
  const run = await claudeCodeRun(deps)
  if (!run) return { ok: true }
  if (typeof run !== 'function') return run
  const listed = await userEntry(run)
  if (!listed.ok) return listed
  if (!listed.entry) return { ok: true }
  return await change(run, ['plugin', 'uninstall', DIAL_PLUGIN_ID, '--scope', 'user'], LOCAL_MS, 'uninstall') ?? { ok: true }
}

/** [path]'s real path; as it is spelled for one that is gone. */
function realPath(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/** Claude Code lists a local marketplace's folder as it was added, so [folder] is compared by its real path. */
async function marketplaceOwner(run: ClaudeRun, folder: string): Promise<{ ok: true; owner: MarketplaceOwner } | ClaudeFailure> {
  const marketplaces = await jsonList(run, ['plugin', 'marketplace', 'list', '--json'])
  if (!Array.isArray(marketplaces)) return marketplaces
  const marketplace = marketplaces.find(({ name }) => name === MARKETPLACE)
  if (!marketplace) return { ok: true, owner: 'none' }
  const { source, path } = marketplace
  return { ok: true, owner: source === 'directory' && typeof path === 'string' && realPath(path) === realPath(folder) ? 'harness' : 'own' }
}

/** Whose `openharness` marketplace Claude Code has. */
export async function claudeMarketplace(deps: ClaudeDeps, folder: string): Promise<{ ok: true; owner: MarketplaceOwner } | ClaudeFailure> {
  const run = await claudeCodeRun(deps)
  if (!run) return { ok: true, owner: 'none' }
  return typeof run === 'function' ? marketplaceOwner(run, folder) : run
}

/** Removes the marketplace only when its source is [folder] and no other plugin of it is listed, in any scope
 *  ([shared]: one is): a remove uninstalls every plugin it gave. Harness installs its own for the user alone, so a
 *  project's entry of it is another. */
export async function claudeMarketplaceRemove(deps: ClaudeDeps, folder: string): Promise<{ ok: true; removed: boolean; shared?: true } | ClaudeFailure> {
  const run = await claudeCodeRun(deps)
  if (!run) return { ok: true, removed: false }
  if (typeof run !== 'function') return run
  const marketplace = await marketplaceOwner(run, folder)
  if (!marketplace.ok) return marketplace
  if (marketplace.owner !== 'harness') return { ok: true, removed: false }
  const plugins = await jsonList(run, ['plugin', 'list', '--json'])
  if (!Array.isArray(plugins)) return plugins
  const other = plugins.some(({ id, scope }) => typeof id === 'string' && id.endsWith(`@${MARKETPLACE}`) && !(id === DIAL_PLUGIN_ID && scope === 'user'))
  if (other) return { ok: true, removed: false, shared: true }
  return await change(run, ['plugin', 'marketplace', 'remove', MARKETPLACE], LOCAL_MS, 'marketplace') ?? { ok: true, removed: true }
}

/*
 * A home that shares `plugins/` with the default home (an Orca account's) only ever has the plugin turned on or off:
 * an uninstall there removes the files every home names, and the other homes' entries then stay on with nothing to
 * turn off (check 8). Installs, updates and the uninstall are the default home's alone.
 */

/** Turns the plugin on in a home that shares `plugins/` with the default home (an Orca account's): its files are
 *  there already, so only this home's settings change. One already on there runs nothing more. */
export async function claudeHomeEnable(deps: ClaudeDeps): Promise<ClaudeResult> {
  const run = await supportedRun(deps)
  if (typeof run !== 'function') return run
  const listed = await userEntry(run)
  if (!listed.ok) return listed
  if (listed.entry?.enabled === true) return { ok: true }
  return await change(run, ['plugin', 'enable', DIAL_PLUGIN_ID, '--scope', 'user'], LOCAL_MS, 'enable') ?? { ok: true }
}

/** Turns it off in such a home's settings and leaves its files: an uninstall here would remove what every home names. */
export async function claudeHomeDisable(deps: ClaudeDeps): Promise<ClaudeResult> {
  const run = await claudeCodeRun(deps)
  if (!run) return { ok: true }
  if (typeof run !== 'function') return run
  const listed = await userEntry(run)
  if (!listed.ok) return listed
  if (listed.entry?.enabled !== true) return { ok: true }
  return await change(run, ['plugin', 'disable', DIAL_PLUGIN_ID, '--scope', 'user'], LOCAL_MS, 'disable') ?? { ok: true }
}

/**
 * Brings the plugin to what the marketplace holds now: the folder written with this build's files, then the marketplace
 * read again. A new version in `plugin list` is an update. A plugin the person uninstalled or turned off is theirs,
 * and nothing is run for it; the folder is written still, as the harness plugin may come from it. A write that failed
 * fails the update: Claude Code reads a plugin from the folder in place, and this version recorded over the old files
 * would keep them until the next CLI update.
 */
export async function claudeUpdate(deps: ClaudeInstallDeps): Promise<ClaudeSetup> {
  const run = await supportedRun(deps)
  if (typeof run !== 'function') return run
  // Before the folder is written: a plugin read in place lists the new version as soon as the folder holds it.
  const before = await userEntry(run)
  if (!before.ok) return before
  const unwritten = writeFolder(deps)
  if (unwritten) return folderFailure(unwritten)
  if (before.entry?.enabled !== true) return { ok: true, outcome: 'absent' }
  const failed = await change(run, ['plugin', 'marketplace', 'update', MARKETPLACE], FETCH_MS, 'marketplace')
    ?? await change(run, ['plugin', 'update', DIAL_PLUGIN_ID, '--scope', 'user'], FETCH_MS, 'update')
  if (failed) return failed
  const after = await userEntry(run)
  if (!after.ok) return after
  return { ok: true, outcome: after.entry !== undefined && after.entry.version !== before.entry.version ? 'updated' : 'current' }
}
