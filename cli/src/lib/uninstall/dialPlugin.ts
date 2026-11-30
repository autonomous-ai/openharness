/**
 * `harness uninstall` takes out what Harness set up for its dial in Claude Code and Codex: the harness-device plugin,
 * Codex's trust records of it, Harness's plugin marketplace and the dial skill. Once the daemon has stopped, so nothing
 * sets them up again, with what `harness device claude|codex disable` is made of, in each home Harness recorded and in
 * the default ones.
 *
 * What is there is read from each home's own file first: where neither the plugin nor Harness's marketplace is, no
 * process starts. Only what is Harness's goes, by its records or by its marketplace being Harness's own folder. No step
 * stops another, the engines' calls are bounded one by one and together, and what an engine wrote is never said: its
 * line can name a path.
 *
 * No engine is ended (devices/runToEnd.ts): Codex's commands can refresh the login's token as they run. One past its
 * time goes on by itself and is named, and nothing more is done in its home: no other command, no file edited or read
 * back. Nor does that engine run, or is a file of it edited, in any other home, as homes can share a login. Each home
 * left so is named, and keeps its skill, and its records but for a plugin already taken out.
 *
 * The removal marks in dial-skill.json are the person's word and stay. What was taken out leaves both records, so a
 * later install that finds them sets it up again: without --keep-data too, as the data can outlive the uninstall. What
 * the person had turned off or removed keeps its record, and with --keep-data a plugin they turned off that has no
 * version recorded stays as it is. An Orca account's home is only turned off, which a later install takes as the
 * person's: that is said.
 */
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { claudeDisable, claudeHomeDisable, claudeMarketplace, claudeMarketplaceRemove, claudeStatus, MARKETPLACE, type ClaudeRun } from '../../devices/claudePlugin.js'
import { codexHomeState, codexMarketplaceRemove, codexRemove, type CodexRun } from '../../devices/codexPlugin.js'
import { readConfigText, removePluginTrust } from '../../devices/codexPluginTrust.js'
import { DIAL_PLUGIN_ID, readClaudeMarketplace, readClaudePlugin, removeWrittenSkill, skillsFolderOf } from '../../devices/dialSkill.js'
import { DIAL_SETUP_FILE, DIAL_SKILL_FILE, readPluginHomes, readRemoved, readSetup, readWritten, writePluginHomes, writeRemoved, writeSetup, type DialEngine, type DialSetupRecord } from '../../devices/dialSkillFiles.js'

export interface DialPluginDeps {
  platform: NodeJS.Platform
  dataDir: string
  /** Harness's marketplace folder. */
  folder: string
  /** The default homes. */
  claudeHome: string
  codexHome: string
  /** The engine pointed at [home] and run in it, to its own end, on that child alone; null when it is not on this
   *  computer. In it, as a marketplace's removal edits the project settings of where it runs too: a repository the person
   *  is in. */
  claudeIn(home: string): Promise<ClaudeRun | null>
  codexIn(home: string): Promise<CodexRun | null>
  /** Once, right before the first command an engine is asked: the step can take as long as its bounds. */
  starting(): void
  now(): number
  tildify(path: string): string
}

/** [problems]: what is left for the person to finish, which fails the uninstall; [notes] do not. [running]: a command past
 *  its time goes on by itself, named in a problem. */
export interface DialPluginRemoval { done: string[]; notes: string[]; problems: string[]; running?: true }

/** The whole step's time. A call under way when it is up is waited for until its own bound, and no other is made. */
export const DIAL_PLUGIN_STEP_MS = 120_000

const PLUGIN = 'the Harness Device plugin'
const NAMES: Record<DialEngine, string> = { claude: 'Claude Code', codex: 'Codex' }
const HOME_VARIABLES: Record<DialEngine, string> = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' }
const REMOVES: Record<DialEngine, string> = { claude: `plugin uninstall ${DIAL_PLUGIN_ID}`, codex: `plugin remove ${DIAL_PLUGIN_ID}` }
const DISABLES = `plugin disable ${DIAL_PLUGIN_ID}`
/** Claude Code lists nothing to uninstall under an entry that is on: only a disable ends it. */
const NOT_LISTED = 'not listed'

/** removePluginTrust's, which fails where there is something to remove and changes nothing. */
const LOOK_ONLY = { read: readConfigText, replace: () => { throw new Error('only looked for') } }

/** [path]: as the engine is pointed at it; [real]: the same through its links. */
interface Home { path: string; real: string; isDefault: boolean }

type Records = ReturnType<typeof readRecords>

interface Step {
  deps: DialPluginDeps
  keepData: boolean
  removal: DialPluginRemoval
  /** The homes the plugin was on in and was taken out of, and the skills folders cleared, by real path. */
  taken: Record<DialEngine | 'skills', Set<string>>
  /** Each engine's command past its time that goes on by itself in [home], as the person types it. */
  running: Map<DialEngine, { command: string; home: Home }>
  /** That command, by the real path of each home left for it. */
  left: Map<string, string>
  inTime(): boolean
  starting(): void
}

export async function removeDialPlugin(deps: DialPluginDeps, options: { keepData: boolean }): Promise<DialPluginRemoval> {
  const started = deps.now()
  let said = false
  const step: Step = {
    deps,
    keepData: options.keepData,
    removal: { done: [], notes: [], problems: [] },
    taken: { claude: new Set(), codex: new Set(), skills: new Set() },
    running: new Map(),
    left: new Map(),
    inTime: () => deps.now() - started < DIAL_PLUGIN_STEP_MS,
    starting: () => {
      if (!said) deps.starting()
      said = true
    },
  }
  const records = readRecords(deps.dataDir)
  for (const file of records.unread) step.removal.problems.push(`could not read ${recordPath(deps, file)}: homes only it names may still have ${PLUGIN} and the dial skill`)
  await takeFromClaude(step, records)
  await takeFromCodex(step, records)
  removeSkills(step, records)
  forget(step, records)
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

const realPaths = (paths: readonly string[]): Set<string> => new Set(paths.map((path) => realPath(path) ?? path))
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

/** What the person types to finish in [home]: a home's path can hold spaces (an Orca account's does), so it is quoted.
 *  Claude Code's from where it edits nothing else: it takes the settings.json in the .claude of the folder it runs in as
 *  a project's. The default home's is that in the home folder; run there, another home's would edit the default's. */
function commandIn({ deps }: Step, engine: DialEngine, home: Home, words: string): string {
  const command = `${engine} ${words}`
  const from = engine === 'claude' ? ` from ${home.isDefault ? 'your home folder' : deps.tildify(home.path)}` : ''
  if (home.isDefault) return `\`${command}\`${from}`
  const variable = HOME_VARIABLES[engine]
  return deps.platform === 'win32'
    ? `\`$env:${variable}='${home.path.replaceAll('\'', '\'\'')}'; ${command}\`${from}`
    : `\`${variable}='${home.path.replaceAll('\'', '\'\\\'\'')}' ${command}\`${from}`
}

/** [engine] in [home], asked nothing more once the step's time is up or a command of it is left running, in any home; null
 *  when it is not on this computer. */
async function engineIn({ deps, removal, running, inTime, starting }: Step, engine: DialEngine, home: Home): Promise<CodexRun | null> {
  const run: CodexRun | null = await (engine === 'claude' ? deps.claudeIn(home.path) : deps.codexIn(home.path))
  if (!run) return null
  const timed: ClaudeRun = async (args, timeoutMs) => {
    if (running.has(engine) || !inTime()) return { code: null, stdout: '', stderr: '', timedOut: true }
    starting()
    const answer = await run(args, timeoutMs)
    if (answer.stillRunning) {
      running.set(engine, { command: `\`${engine} ${args.join(' ')}\``, home })
      removal.running = true
    }
    return answer
  }
  return Object.assign(timed, { bin: run.bin })
}

/** Why a call failed, in a fixed word. */
const wordOf = (failure: { step: string; reason?: string }): string => failure.reason ?? failure.step

const notFound = (step: Step, engine: DialEngine, home: Home, words: string): string =>
  `${NAMES[engine]} was not found, so ${PLUGIN} is still on${whereOf(step, home)}: once it is back, run ${commandIn(step, engine, home, words)}`

const kept = (step: Step, engine: DialEngine, home: Home): string => `kept ${PLUGIN} in ${NAMES[engine]}${whereOf(step, home)}: you added it yourself`

/** What to wait for before what is left in [home] is finished, with a command of [engine] left running. */
function waitFor(step: Step, engine: DialEngine, home: Home): string | undefined {
  const running = step.running.get(engine)
  if (!running) return undefined
  step.left.set(home.real, running.command)
  return `${running.command} is still running${whereOf(step, running.home)}: let it end`
}

/** [what] was not done in [home], and the command of [words] that finishes it: with one of [engine] left running, once
 *  that one has ended, and only if [still] so. */
function unfinished(step: Step, engine: DialEngine, home: Home, what: string, reason: string, words: string, still: string): string {
  const [wait, command] = [waitFor(step, engine, home), commandIn(step, engine, home, words)]
  if (!wait) return `Harness could not ${what}${whereOf(step, home)} (${reason}): run ${command}`
  const there = step.running.get(engine)?.home.real === home.real ? '' : ` in ${step.deps.tildify(home.path)}`
  return `${wait}, then run ${command} if ${still}${there}`
}

const left = (step: Step, engine: DialEngine, home: Home, reason: string): string =>
  unfinished(step, engine, home, `take ${PLUGIN} out of ${NAMES[engine]}`, reason, reason === NOT_LISTED ? DISABLES : REMOVES[engine], `${PLUGIN} is still there`)

/** [work]'s answer: why the plugin is still in [home], in a fixed word; undefined when nothing is left to say. */
async function reasonOf(work: () => Promise<string | undefined>): Promise<string | undefined> {
  try {
    return await work()
  } catch {
    return 'error'
  }
}

/**
 * Homes that share the default's `plugins/` (Orca's accounts) are turned off first and never uninstalled in: an
 * uninstall takes the files they all name. One that fails does not keep the default from going, as it does in `disable`
 * (deviceClaude/command.ts): Harness goes either way, and its problem line names the command that turns it off.
 *
 * The plugin is Harness's, whatever its marketplace, where the devices or the command recorded it: the default home's
 * version, a home in either list, and the home whose own skills folder the command wrote into. A skills folder the
 * devices wrote into only says where to look, as they write the skill whosever the plugin is: there its marketplace
 * decides. What is so of the default home is so of the homes that share its files.
 */
async function takeFromClaude(step: Step, { setup, written, orca }: Records): Promise<void> {
  const { deps, removal: { notes, problems }, taken } = step
  const folders = [...setup.homes.claude, ...written.claude]
  const pluginHomes = [...setup.pluginHomes, ...orca.homes]
  const homes = homesOf(deps.claudeHome, [...pluginHomes, ...folders.map((skills) => dirname(skills))])
  const [pluginReal, writtenReal] = [pluginHomes, written.claude].map(realPaths)
  const isRecorded = (home: Home): boolean => {
    const skills = skillsFolderOf(home.path, false)
    return (home.isDefault && setup.plugin !== undefined) || pluginReal.has(home.real) || (skills !== null && holds(writtenReal, skills))
  }
  const defaultRecorded = homes.some((home) => home.isDefault && isRecorded(home))
  const plugins = realPath(join(deps.claudeHome, 'plugins'))
  const shared = homes.filter((home) => !home.isDefault && plugins !== null && realPath(join(home.path, 'plugins')) === plugins)
  for (const home of shared) {
    const reason = await reasonOf(() => fromClaude(step, home, { shared: true, recorded: defaultRecorded || isRecorded(home), known: true, versioned: false }))
    if (reason) problems.push(unfinished(step, 'claude', home, `turn ${PLUGIN} off`, reason, DISABLES, `${PLUGIN} is still on`))
  }
  if (shared.some((home) => taken.claude.has(home.real))) notes.push('Claude Code in Orca accounts stays off after a later install: `harness device claude enable` turns it back on')
  for (const home of homes) {
    if (shared.includes(home)) continue
    const recorded = isRecorded(home)
    const reason = await reasonOf(() => fromClaude(step, home, {
      shared: false, recorded, known: recorded || !home.isDefault || folders.length > 0, versioned: home.isDefault && setup.plugin !== undefined,
    }))
    if (reason) problems.push(left(step, 'claude', home, reason))
  }
}

/** [recorded]: the plugin in [home] is Harness's by a record; [known]: a record names [home], if only for its skill;
 *  [versioned]: dial-setup.json holds the version that set it up there, so a later install never sets it up again. */
async function fromClaude(step: Step, home: Home, { shared, recorded, known, versioned }: { shared: boolean; recorded: boolean; known: boolean; versioned: boolean }): Promise<string | undefined> {
  const { deps, removal, taken } = step
  const settings = join(home.path, 'settings.json')
  const before = readClaudePlugin(settings)
  if (before === 'unknown') return known && existsSync(settings) ? 'settings not read' : undefined
  if (shared && before !== 'on') return undefined
  if (before === 'turned-off' && step.keepData && !versioned) return undefined
  if (before === 'off') return dropClaudeMarketplace(step, home, () => engineIn(step, 'claude', home))
  if (!step.inTime()) return 'timeout'
  const run = await engineIn(step, 'claude', home)
  const missing = (): void => { removal.notes.push(notFound(step, 'claude', home, shared ? DISABLES : REMOVES.claude)) }
  if (!run) {
    if (before === 'on') missing()
    return undefined
  }
  const claude = { run, platform: deps.platform }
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
    if (!app || step.running.has('claude')) return NOT_LISTED
    missing()
    return undefined
  }
  if (after !== before) {
    if (before === 'on') taken.claude.add(home.real)
    removal.done.push(shared ? `turned ${PLUGIN} off${whereOf(step, home)}` : `removed ${PLUGIN} from ${NAMES.claude}${whereOf(step, home)}`)
  }
  return shared ? undefined : dropClaudeMarketplace(step, home, async () => run)
}

function dropClaudeMarketplace(step: Step, home: Home, find: () => Promise<ClaudeRun | null>): Promise<undefined> {
  const { platform, folder } = step.deps
  const named = readClaudeMarketplace(join(home.path, 'settings.json'))
  const harness = named.folder !== null && (realPath(named.folder) ?? named.folder) === (realPath(folder) ?? folder)
  return dropMarketplace(step, 'claude', home, { harness, shared: named.shared }, async () => claudeMarketplaceRemove({ run: await find(), platform }, folder))
}

async function takeFromCodex(step: Step, { setup, written }: Records): Promise<void> {
  const { deps, removal: { problems } } = step
  const named = Object.keys(setup.codexPlugin ?? {})
  const recorded = [...named, ...[...setup.homes.codex, ...written.codex].map((skills) => dirname(skills))]
  const [namedReal, recordedReal] = [named, recorded].map(realPaths)
  for (const home of homesOf(deps.codexHome, recorded)) {
    const reason = await reasonOf(() => fromCodex(step, home, namedReal.has(home.real), recordedReal.has(home.real)))
    if (reason) problems.push(left(step, 'codex', home, reason))
  }
}

/** Harness's as `disable` takes it: its marketplace Harness's folder, or none left in a home the record names, with the
 *  version that set it up there ([named]). */
async function fromCodex(step: Step, home: Home, named: boolean, recorded: boolean): Promise<string | undefined> {
  const { deps, removal, taken } = step
  const state = codexHomeState(home.path, deps.folder)
  if (state === 'unknown') return recorded ? 'config.toml not read' : undefined
  const { marketplace, plugin, shared } = state
  const drop = (find: () => Promise<CodexRun | null>): Promise<undefined> => dropMarketplace(step, 'codex', home, { harness: marketplace === 'harness', shared },
    async () => codexMarketplaceRemove({ run: await find(), home: home.path, platform: deps.platform }, deps.folder))
  if (plugin === 'absent') {
    // `harness device codex disable` leaves them with the marketplace.
    if (marketplace === 'harness') dropTrust(step, home)
    return drop(() => engineIn(step, 'codex', home))
  }
  if (marketplace !== 'harness' && !(marketplace === 'none' && named)) {
    if (plugin === 'on') removal.notes.push(kept(step, 'codex', home))
    return undefined
  }
  if (plugin === 'off' && step.keepData && !named) return undefined
  if (!step.inTime()) return 'timeout'
  const run = await engineIn(step, 'codex', home)
  if (!run) {
    if (plugin === 'on') removal.notes.push(notFound(step, 'codex', home, REMOVES.codex))
    return undefined
  }
  const out = await codexRemove({ run, home: home.path, platform: deps.platform })
  if (!out.ok) return wordOf(out)
  // Read back, as Claude Code's is.
  const after = codexHomeState(home.path, deps.folder)
  if (after === 'unknown' || after.plugin !== 'absent') return 'still there'
  if (plugin === 'on') taken.codex.add(home.real)
  removal.done.push(`removed ${PLUGIN} from ${NAMES.codex}${whereOf(step, home)}`)
  dropTrust(step, home)
  return drop(async () => run)
}

/** With a command of Codex left running they are only looked for: config.toml is not edited. */
function dropTrust(step: Step, home: Home): void {
  const { deps, removal: { done, problems }, running } = step
  const config = deps.tildify(join(home.path, 'config.toml'))
  if (running.has('codex')) {
    const found = !removePluginTrust(home.path, LOOK_ONLY).ok
    if (found) problems.push(`${waitFor(step, 'codex', home)}, then remove Codex's trust records of ${PLUGIN} from ${config}: its hooks.state tables that name ${DIAL_PLUGIN_ID}`)
    return
  }
  const trust = removePluginTrust(home.path)
  if (!trust.ok) problems.push(`Codex's trust records of ${PLUGIN} are still in ${config} (${trust.kind}): remove its hooks.state tables that name ${DIAL_PLUGIN_ID}`)
  else if (trust.removed) done.push(`removed Codex's trust records of ${PLUGIN} from ${config}`)
}

/**
 * Harness's marketplace taken out of [home], once the plugin is out of it or was not there, only where the home's own
 * file names Harness's folder. One another plugin comes from stays, as its removal takes every plugin it gave; unless
 * the data is kept its folder goes all the same, and that is said.
 */
async function dropMarketplace(step: Step, engine: DialEngine, home: Home, named: { harness: boolean; shared: boolean },
  remove: () => Promise<{ ok: true; removed: boolean; shared?: true } | { ok: false; step: string; reason?: string }>): Promise<undefined> {
  const { keepData, removal: { done, notes, problems } } = step
  if (!named.harness) return
  let { shared } = named
  const reason = shared ? undefined : await reasonOf(async () => {
    if (!step.inTime()) return 'timeout'
    const out = await remove()
    if (!out.ok) return wordOf(out)
    if (out.removed) done.push(`removed Harness's plugin marketplace from ${NAMES[engine]}${whereOf(step, home)}`)
    shared = out.shared === true
    return undefined
  })
  if (shared && !keepData) notes.push(`kept Harness's plugin marketplace in ${NAMES[engine]}${whereOf(step, home)}: another plugin comes from it, but its folder goes with Harness`)
  if (reason) problems.push(unfinished(step, engine, home, `take its plugin marketplace out of ${NAMES[engine]}`, reason, `plugin marketplace remove ${MARKETPLACE}`, "Harness's plugin marketplace is still there"))
}

/** Each recorded folder and both default homes', once: the two engines can share one through a link. One in a home left
 *  for a command still running stays. */
function removeSkills({ deps, removal, taken, left }: Step, { setup, written }: Records): void {
  const defaults = [deps.claudeHome, deps.codexHome].map((home) => skillsFolderOf(home, false))
  const folders = [...setup.homes.claude, ...setup.homes.codex, ...written.claude, ...written.codex, ...defaults]
  for (const skills of new Set(folders.map((folder) => folder === null ? null : realPath(folder)))) {
    if (skills === null) continue
    const file = deps.tildify(join(skills, 'dial', 'SKILL.md'))
    const busy = left.get(dirname(skills))
    if (busy !== undefined) {
      if (existsSync(join(skills, 'dial', 'SKILL.md'))) removal.notes.push(`left ${file}, as ${busy} is still running: delete it if you do not want it`)
      continue
    }
    const result = removeWrittenSkill(skills)
    if (result === 'removed') {
      taken.skills.add(skills)
      removal.done.push(`removed the dial skill from ${deps.tildify(skills)}`)
    } else if (result === 'edited') removal.notes.push(`left ${file}: it is not this version's text. Delete it if you do not want it`)
    else if (result === 'failed') removal.problems.push(`could not remove ${file}: delete it yourself`)
  }
}

/** What was taken out leaves both records, each written only when it holds some of it. Not saved, it fails the
 *  uninstall only with --keep-data: without it the files go next, and each one that stays is said then. */
function forget({ deps, keepData, removal, taken }: Step, { setup, written, orca, removed, unread }: Records): void {
  const { dataDir } = deps
  const stays = (what: keyof Step['taken']) => (path: string): boolean => !holds(taken[what], path)
  const saved = (file: string, ...codes: Array<string | undefined>): void => {
    const code = codes.find((each) => each !== undefined)
    if (code) (keepData ? removal.problems : removal.notes).push(`could not save ${recordPath(deps, file)} (${code}): a later install may leave the dial off where it was taken out`)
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
