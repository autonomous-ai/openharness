/**
 * `harness uninstall` takes out what Harness set up for its dial in Claude Code and Codex: the harness-device plugin,
 * Codex's trust records of it, Harness's plugin marketplace and the dial skill. Once the daemon has stopped, so nothing
 * sets them up again, with what `harness device claude|codex disable` is made of, in each home Harness recorded and in
 * the default ones.
 *
 * What is there is read from each home's own file first: where the plugin is not, no process starts. Only what is
 * Harness's goes, by its records or by its marketplace being Harness's own folder. No step stops another, the engines'
 * calls are bounded one by one and together, and what an engine wrote is never said: its line can name a path.
 *
 * The removal marks in dial-skill.json are the person's word and stay. With --keep-data what was taken out leaves both
 * records, so a later install sets it up again; what the person had turned off or removed keeps its record. An Orca
 * account's home is only turned off, which a later install takes as the person's: that is said.
 */
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { claudeDisable, claudeHomeDisable, claudeMarketplace, claudeMarketplaceRemove, claudeStatus, MARKETPLACE, type ClaudeRun } from '../../devices/claudePlugin.js'
import { codexHomeState, codexMarketplaceRemove, codexRemove, type CodexRun } from '../../devices/codexPlugin.js'
import { removePluginTrust } from '../../devices/codexPluginTrust.js'
import { claudeMarketplaceNamed, DIAL_PLUGIN_ID, readClaudePlugin, removeWrittenSkill, skillsFolderOf } from '../../devices/dialSkill.js'
import { DIAL_SETUP_FILE, DIAL_SKILL_FILE, readPluginHomes, readRemoved, readSetup, readWritten, writePluginHomes, writeRemoved, writeSetup, type DialEngine, type DialSetupRecord } from '../../devices/dialSkillFiles.js'

export interface DialPluginDeps {
  platform: NodeJS.Platform
  dataDir: string
  /** Harness's marketplace folder. */
  folder: string
  /** The default homes. */
  claudeHome: string
  codexHome: string
  /** The engine pointed at [home] and run in it, on that child alone; null when it is not on this computer. In it: a
   *  marketplace's removal goes over the project settings of where it runs too, such as a repository the person is in. */
  claudeIn(home: string): Promise<ClaudeRun | null>
  codexIn(home: string): Promise<CodexRun | null>
  now(): number
  tildify(path: string): string
}

/** [problems]: what is left for the person to finish, which fails the uninstall; [notes] do not. */
export interface DialPluginRemoval { done: string[]; notes: string[]; problems: string[] }

/** The whole step's time. A call under way when it is up ends by its own bound, and no other is made. */
export const DIAL_PLUGIN_STEP_MS = 120_000

const PLUGIN = 'the Harness Device plugin'
const NAMES: Record<DialEngine, string> = { claude: 'Claude Code', codex: 'Codex' }
const HOME_VARIABLES: Record<DialEngine, string> = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' }
const REMOVES: Record<DialEngine, string> = { claude: `plugin uninstall ${DIAL_PLUGIN_ID}`, codex: `plugin remove ${DIAL_PLUGIN_ID}` }
const DISABLES = `plugin disable ${DIAL_PLUGIN_ID}`

/** [path]: as the engine is pointed at it; [real]: the same through its links. */
interface Home { path: string; real: string; isDefault: boolean }

type Records = ReturnType<typeof readRecords>

interface Step {
  deps: DialPluginDeps
  removal: DialPluginRemoval
  /** The homes the plugin was on in and was taken out of, and the skills folders cleared, by real path. */
  taken: Record<DialEngine | 'skills', Set<string>>
  inTime(): boolean
}

export async function removeDialPlugin(deps: DialPluginDeps, options: { keepData: boolean }): Promise<DialPluginRemoval> {
  const started = deps.now()
  const step: Step = {
    deps,
    removal: { done: [], notes: [], problems: [] },
    taken: { claude: new Set(), codex: new Set(), skills: new Set() },
    inTime: () => deps.now() - started < DIAL_PLUGIN_STEP_MS,
  }
  const records = readRecords(deps.dataDir)
  for (const file of records.unread) step.removal.problems.push(`could not read ${recordPath(deps, file)}: homes only it names may still have ${PLUGIN} and the dial skill`)
  await takeFromClaude(step, records, options.keepData)
  await takeFromCodex(step, records)
  removeSkills(step, records)
  if (options.keepData) forget(step, records)
  return step.removal
}

/** A record that cannot be read holds nothing, so nothing is taken out of it and it is never written. dial-skill.json is
 *  read part by part: one part unread is the file unread. */
function readRecords(dataDir: string) {
  const setup = readSetup(dataDir)
  const [written, orca, removed] = [readWritten(dataDir), readPluginHomes(dataDir), readRemoved(dataDir)]
  const unread = new Set<string>()
  if (setup.unread) unread.add(DIAL_SETUP_FILE)
  if (written.unread || orca.unread || removed.unread) unread.add(DIAL_SKILL_FILE)
  return { setup, written, orca, removed, unread }
}

const recordPath = (deps: DialPluginDeps, file: string): string => deps.tildify(join(deps.dataDir, file))

function realPath(path: string): string | null {
  try {
    return realpathSync.native(path)
  } catch {
    return null
  }
}

const holds = (real: ReadonlySet<string>, path: string): boolean => real.has(realPath(path) ?? path)

/** The default home, then [recorded], each once; one that does not resolve is not there to run in. */
function homesOf(defaultHome: string, recorded: readonly string[]): Home[] {
  const homes = new Map<string, Home>()
  for (const [at, home] of [defaultHome, ...recorded].entries()) {
    const real = realPath(home)
    if (real !== null && !homes.has(real)) homes.set(real, { path: at === 0 ? home : real, real, isDefault: at === 0 })
  }
  return [...homes.values()]
}

const whereOf = ({ deps }: Step, home: Home): string => home.isDefault ? '' : ` in ${deps.tildify(home.path)}`

/** What the person types to finish in [home]: a home's path can hold spaces (an Orca account's does), so it is quoted. */
function commandIn({ deps }: Step, engine: DialEngine, home: Home, words: string): string {
  const command = `${engine} ${words}`
  if (home.isDefault) return `\`${command}\``
  const variable = HOME_VARIABLES[engine]
  return deps.platform === 'win32'
    ? `\`$env:${variable}='${home.path.replaceAll('\'', '\'\'')}'; ${command}\``
    : `\`${variable}='${home.path.replaceAll('\'', '\'\\\'\'')}' ${command}\``
}

/** [run], asked nothing more once the step's time is up. */
function bounded({ inTime }: Step, run: CodexRun): CodexRun {
  const timed: ClaudeRun = (args, timeoutMs) => inTime() ? run(args, timeoutMs) : Promise.resolve({ code: null, stdout: '', stderr: '', timedOut: true })
  return Object.assign(timed, { bin: run.bin })
}

/** Why a call failed, in a fixed word. */
const wordOf = (failure: { step: string; reason?: string }): string => failure.reason ?? failure.step

const notFound = (step: Step, engine: DialEngine, home: Home, words: string): string =>
  `${NAMES[engine]} was not found, so ${PLUGIN} is still on${whereOf(step, home)}: once it is back, run ${commandIn(step, engine, home, words)}`

const kept = (step: Step, engine: DialEngine, home: Home): string => `kept ${PLUGIN} in ${NAMES[engine]}${whereOf(step, home)}: you added it yourself`

const left = (step: Step, engine: DialEngine, home: Home, reason: string): string =>
  `Harness could not take ${PLUGIN} out of ${NAMES[engine]}${whereOf(step, home)} (${reason}): run ${commandIn(step, engine, home, REMOVES[engine])}`

/** [work]'s answer: why the plugin is still in [home], in a fixed word; undefined when nothing is left to say. */
async function reasonOf(work: () => Promise<string | undefined>): Promise<string | undefined> {
  try {
    return await work()
  } catch {
    return 'error'
  }
}

/**
 * Homes that share the default's `plugins/` (Orca's accounts) are turned off first and never uninstalled in, as
 * `disable` does (devices/claudePlugin.ts): an uninstall takes the files they all name. Every home but the default is
 * there by a record.
 */
async function takeFromClaude(step: Step, { setup, written, orca }: Records, keepData: boolean): Promise<void> {
  const { deps, removal: { notes, problems }, taken } = step
  const folders = [...setup.homes.claude, ...written.claude]
  const homes = homesOf(deps.claudeHome, [...setup.pluginHomes, ...orca.homes, ...folders.map((skills) => dirname(skills))])
  const plugins = realPath(join(deps.claudeHome, 'plugins'))
  const shared = homes.filter((home) => !home.isDefault && plugins !== null && realPath(join(home.path, 'plugins')) === plugins)
  for (const home of shared) {
    const reason = await reasonOf(() => fromClaude(step, home, true, true))
    if (reason) problems.push(`Harness could not turn ${PLUGIN} off${whereOf(step, home)} (${reason}): run ${commandIn(step, 'claude', home, DISABLES)}`)
  }
  if (keepData && shared.some((home) => taken.claude.has(home.real))) notes.push('Claude Code in Orca accounts stays off after a later install: `harness device claude enable` turns it back on')
  const defaultRecorded = setup.plugin !== undefined || folders.length > 0
  for (const home of homes) {
    if (shared.includes(home)) continue
    const reason = await reasonOf(() => fromClaude(step, home, false, !home.isDefault || defaultRecorded))
    if (reason) problems.push(left(step, 'claude', home, reason))
  }
}

async function fromClaude(step: Step, home: Home, shared: boolean, recorded: boolean): Promise<string | undefined> {
  const { deps, removal, taken } = step
  const settings = join(home.path, 'settings.json')
  const before = readClaudePlugin(settings)
  if (before === 'unknown') return recorded && existsSync(settings) ? 'settings not read' : undefined
  if (before === 'off' || (shared && before !== 'on')) return undefined
  if (!step.inTime()) return 'timeout'
  const run = await deps.claudeIn(home.path)
  const missing = (): void => { removal.notes.push(notFound(step, 'claude', home, shared ? DISABLES : REMOVES.claude)) }
  if (!run) {
    if (before === 'on') missing()
    return undefined
  }
  const claude = { run: bounded(step, run), platform: deps.platform }
  if (!recorded) {
    const marketplace = await claudeMarketplace(claude, deps.folder)
    if (!marketplace.ok) return wordOf(marketplace)
    if (marketplace.owner !== 'harness') {
      removal.notes.push(kept(step, 'claude', home))
      return undefined
    }
  }
  const out = shared ? await claudeHomeDisable(claude) : await claudeDisable(claude)
  if (!out.ok) return wordOf(out)
  // Claude Code does nothing about an entry with nothing installed under it: its own settings say whether it went.
  const after = readClaudePlugin(settings)
  if (after === 'on') {
    // The desktop app's `Claude.exe`, which Windows can find as `claude`, was asked nothing: no Claude Code is here.
    const app = deps.platform === 'win32' && step.inTime() && (await claudeStatus(claude)).claudeVersion === null
    if (!app) return 'not listed'
    missing()
    return undefined
  }
  if (after === before) return undefined
  if (before === 'on') taken.claude.add(home.real)
  removal.done.push(shared ? `turned ${PLUGIN} off${whereOf(step, home)}` : `removed ${PLUGIN} from ${NAMES.claude}${whereOf(step, home)}`)
  if (!shared && claudeMarketplaceNamed(settings)) await dropMarketplace(step, 'claude', home, () => claudeMarketplaceRemove(claude, deps.folder))
  return undefined
}

async function takeFromCodex(step: Step, { setup, written }: Records): Promise<void> {
  const { deps, removal: { problems } } = step
  const named = Object.keys(setup.codexPlugin ?? {})
  const recorded = [...named, ...[...setup.homes.codex, ...written.codex].map((skills) => dirname(skills))]
  const [namedReal, recordedReal] = [named, recorded].map((list) => new Set(list.map((home) => realPath(home) ?? home)))
  for (const home of homesOf(deps.codexHome, recorded)) {
    const reason = await reasonOf(() => fromCodex(step, home, namedReal.has(home.real), recordedReal.has(home.real)))
    if (reason) problems.push(left(step, 'codex', home, reason))
  }
}

/** Harness's as `disable` takes it: its marketplace Harness's folder, or none left in a home the record names. */
async function fromCodex(step: Step, home: Home, named: boolean, recorded: boolean): Promise<string | undefined> {
  const { deps, removal, taken } = step
  const state = codexHomeState(home.path, deps.folder)
  if (state === 'unknown') return recorded ? 'config.toml not read' : undefined
  if (state.plugin === 'absent') return undefined
  if (state.marketplace !== 'harness' && !(state.marketplace === 'none' && named)) {
    if (state.plugin === 'on') removal.notes.push(kept(step, 'codex', home))
    return undefined
  }
  if (!step.inTime()) return 'timeout'
  const run = await deps.codexIn(home.path)
  if (!run) {
    if (state.plugin === 'on') removal.notes.push(notFound(step, 'codex', home, REMOVES.codex))
    return undefined
  }
  const codex = { run: bounded(step, run), home: home.path, platform: deps.platform }
  const out = await codexRemove(codex)
  if (!out.ok) return wordOf(out)
  if (state.plugin === 'on') taken.codex.add(home.real)
  removal.done.push(`removed ${PLUGIN} from ${NAMES.codex}${whereOf(step, home)}`)
  const trust = removePluginTrust(home.path)
  const config = deps.tildify(join(home.path, 'config.toml'))
  if (!trust.ok) removal.problems.push(`Codex's trust records of ${PLUGIN} are still in ${config} (${trust.kind}): remove its hooks.state tables that name ${DIAL_PLUGIN_ID}`)
  else if (trust.removed) removal.done.push(`removed Codex's trust records of it from ${config}`)
  await dropMarketplace(step, 'codex', home, () => codexMarketplaceRemove(codex, deps.folder))
  return undefined
}

/** Only in a home the plugin was just taken out of: a marketplace takes every plugin it gave with it. */
async function dropMarketplace(step: Step, engine: DialEngine, home: Home, remove: () => Promise<{ ok: true; removed: boolean } | { ok: false; step: string; reason?: string }>): Promise<void> {
  const { done, problems } = step.removal
  const reason = await reasonOf(async () => {
    const out = await remove()
    if (!out.ok) return wordOf(out)
    if (out.removed) done.push(`removed Harness's plugin marketplace from ${NAMES[engine]}${whereOf(step, home)}`)
    return undefined
  })
  if (reason) problems.push(`Harness could not take its plugin marketplace out of ${NAMES[engine]}${whereOf(step, home)} (${reason}): run ${commandIn(step, engine, home, `plugin marketplace remove ${MARKETPLACE}`)}`)
}

/** Each recorded folder and both default homes', once: the two engines can share one through a link. */
function removeSkills({ deps, removal, taken }: Step, { setup, written }: Records): void {
  const defaults = [deps.claudeHome, deps.codexHome].map((home) => skillsFolderOf(home, false))
  const folders = [...setup.homes.claude, ...setup.homes.codex, ...written.claude, ...written.codex, ...defaults]
  for (const skills of new Set(folders.map((folder) => folder === null ? null : realPath(folder)))) {
    if (skills === null) continue
    const file = deps.tildify(join(skills, 'dial', 'SKILL.md'))
    const result = removeWrittenSkill(skills)
    if (result === 'removed') {
      taken.skills.add(skills)
      removal.done.push(`removed the dial skill from ${deps.tildify(skills)}`)
    } else if (result === 'edited') removal.notes.push(`left ${file}: it was edited, so it is yours now`)
    else if (result === 'failed') removal.problems.push(`could not remove ${file}: delete it yourself`)
  }
}

/** --keep-data: what was taken out leaves both records, each written only when it holds some of it. */
function forget({ deps, removal, taken }: Step, { setup, written, orca, removed, unread }: Records): void {
  const { dataDir } = deps
  const stays = (what: keyof Step['taken']) => (path: string): boolean => !holds(taken[what], path)
  const saved = (file: string, ...codes: Array<string | undefined>): void => {
    const code = codes.find((each) => each !== undefined)
    if (code) removal.problems.push(`could not save ${recordPath(deps, file)} (${code}): a later install may leave the dial off where it was taken out`)
  }
  const next: DialSetupRecord = {
    ...setup,
    homes: { claude: setup.homes.claude.filter(stays('skills')), codex: setup.homes.codex.filter(stays('skills')) },
    pluginHomes: setup.pluginHomes.filter(stays('claude')),
  }
  if (holds(taken.claude, deps.claudeHome)) delete next.plugin
  if (setup.codexPlugin) next.codexPlugin = Object.fromEntries(Object.entries(setup.codexPlugin).filter(([home]) => !holds(taken.codex, home)))
  if (!isDeepStrictEqual(next, setup)) saved(DIAL_SETUP_FILE, writeSetup(dataDir, next))
  if (unread.has(DIAL_SKILL_FILE)) return
  const homes = orca.homes.filter(stays('claude'))
  saved(DIAL_SKILL_FILE,
    homes.length === orca.homes.length ? undefined : writePluginHomes(dataDir, homes),
    ...(['claude', 'codex'] as const).map((engine) => {
      const folders = written[engine].filter(stays('skills'))
      // The person's removal mark as it was read: the write takes one.
      return folders.length === written[engine].length ? undefined : writeRemoved(dataDir, engine, removed[engine] === true, folders)
    }))
}
