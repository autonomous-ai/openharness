/**
 * The one installer of the engines' declared hook settings (facets/hooks.ts `HookSettings`): Harness's block
 * merged into the settings file an engine reads its hooks from, every other block left as it was.
 *
 * It runs eagerly before launch. Unknown files are held, foreign commands are
 * preserved, and hook and approval destinations are inspected before publication.
 */
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, win32 } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { env } from '../../config/env.js'
import { harnessPath } from '../../config/harnessHome.js'
import { accountHome } from '../../lib/accountHome.js'
import { HARNESS_AGENT_COMMANDS, HARNESS_AGENT_TOOLS, HARNESS_AGENT_VERBS, type HarnessAgentVerb, type HookSettings } from '../facets/hooks.js'
import { prepareReviewed } from './hookReview.js'
import { installedNodePath, managedNodePath } from '../../lib/nodeRuntime.js'
import { errorKind, fileTag, hashOf } from '../../lib/log.js'
import { atomicWriteFile } from '../../lib/secureState.js'
import { isMessagesBlock, messagesCommand, writeMessagesHook } from './messagesHook.js'
import { engineName } from '../../lib/agentNames.js'
import { HOOK_SCRIPT, hookArgv, isNamedHold, hooksNotInstalled, hooksNotOnWindows, identitySettings, isManagedHook, requireHookScript, foreignHookBlocks, quoteHookCommand, withoutOwnHooks, type CommandHook, type HookBlock, type Settings } from './notifyHooks.js'
import { HookPreparationHeld, inspectHookFile, runHookPreparation, type HookPreparationAttempt } from './nativeHookFiles.js'
import type { NativeHookOptions } from './nativeLocations.js'
import { hostPlatform } from './windowsFiles.js'

/** The engines whose hooks run the notify.mjs command. */
export type HookEngine = Parameters<typeof hookArgv>[1]

/** The home an engine's settings are in when core names none. */
export function defaultHookHome(settings: HookSettings): string {
  return 'setting' in settings.home ? env[settings.home.setting] : join(accountHome(), settings.home.inHome)
}

/**
 * The hook of ours that [settings]' engine runs, as its runner on [platform] takes [argv]. That is one line, or, for an
 * engine that starts a program itself (Claude Code's exec form on Windows), the program and its `args`. Null on
 * Windows for an engine that declares no runner there.
 */
export function notifyHookEntry(settings: HookSettings, argv: string[], platform: NodeJS.Platform = hostPlatform()): { command: string; args?: string[] } | null {
  const runner = platform === 'win32' ? settings.win32Runner : 'bash'
  if (!runner) return null
  const quoted = quoteHookCommand(runner, argv)
  return Array.isArray(quoted) ? { command: quoted[0], args: quoted.slice(1) } : { command: quoted }
}

/** An engine that starts writes its own notes into its settings (Codex, a new config.toml renamed onto the old): another
 *  start's preparation is then held, and nothing asked for a restart, a resume, a fork or an account move again (#6146).
 *  So a preparation that met a changed file runs again, whole, this many times in all, this long after the one before. */
const TRIES = 3
const TRY_AGAIN_MS = 100
/** The bound over all tries of one install: none begins later than this after the first, and each waits on the disk only
 *  for what is left of it, so the disk has 5 s in all, as for one. (A try that joins another caller's preparation is
 *  bounded by that one's.) */
const INSTALL_MS = 5_000

export async function installHookSettings(engine: HookEngine, settings: HookSettings, port: number, home: string = defaultHookHome(settings), options: NativeHookOptions = {},
  platform: NodeJS.Platform = hostPlatform()): Promise<boolean> {
  const files = [join(home, settings.fileName), ...(settings.reviewed ? [join(home, settings.reviewed.fileName)] : [])]
  // A startup refresh and a launch share the entire installation. Releasing the
  // reservation between notify and Messages let each revoke the other's second
  // stage, so a healthy launch could be held by the daemon's own refresh.
  // Before the notify.mjs check, as in nativeHookSettings.ts: an engine with no Windows runner skips its hooks there whether
  // or not the file is (#3954 review).
  if (platform === 'win32' && !settings.win32Runner) return hooksNotOnWindows(engine)
  const started = performance.now()
  const left = () => (options.timeoutMs ?? INSTALL_MS) - (performance.now() - started)
  let changed: string | undefined
  for (let number = 1; ; number++) try {
    // Inside the try: a path the engine's Windows runner would misread is refused here (quoteHookCommand), and that
    // is a failed install with its reason, not a rejection (B4.1 review). So is a notify.mjs that is not there.
    requireHookScript(engine)
    const entry = notifyHookEntry(settings, hookArgv(port, engine, settings.commandNamesHome ? home : undefined, undefined, options.environment), platform)!
    // Windows: Agent Messages' block is a POSIX shell line, so it is not installed there (Phase B4 notes). The
    // allowance is: without it an agent there stops on a permission question nobody at the dial sees
    // (docs/plans/2026-11-22-needs-you-notify-design.md).
    const own = platform === 'win32' ? { ...settings, inbox: undefined } : settings
    return await runHookPreparation(files, async attempt => {
      // Here, so that callers who share this try say it once.
      if (changed) console.warn(`[hooks] ${engineName(engine)} hooks prepared again · ${changed} changed · try ${number}`)
      await installNotifyHooks(own, port, home, entry, attempt, platform)
      const required = files.map(file => inspectHookFile(file))
      const verifyRequired = () => { attempt.verify(); for (const file of required) file.verify() }
      if (own.inbox || own.allow) await installMessagesBlock(engine, own, home, entry.command, attempt, verifyRequired, platform)
      return true
    }, { ...options, timeoutMs: left(), identity: JSON.stringify([engine, identitySettings(settings, platform), port, home, entry.args ? [entry.command, entry.args] : entry.command, env.HARNESS_AGENT_MESSAGES_DIR]) })
  } catch (err) {
    changed = err instanceof HookPreparationHeld ? err.changed : undefined
    if (changed && number < TRIES && left() > TRY_AGAIN_MS) {
      await sleep(TRY_AGAIN_MS)
      if (options.current?.() !== false) continue
    }
    if (changed) { console.error(`${hooksNotInstalled(engine)} · ${changed} changed · try ${number}`); return false }
    const held = err instanceof HookPreparationHeld ? err.hold : errorKind(err)
    if (isNamedHold(err, platform)) { console.error(`${hooksNotInstalled(engine)} · ${held}`); return false }
    console.error(settings.messages.failed.replace(/\{(file|script|port)\}/g, (_, name: string) =>
      name === 'file' ? fileTag(files[0]) : name === 'script' ? hashOf(HOOK_SCRIPT) : String(port)), held)
    return false
  }
}

/**
 * Agent Messages' block (kit/messagesHook.ts) in the engine's settings: exactly one, in its event, running the
 * current command, every other block as it was; its script beside the inboxes, written before any write that names
 * the block (installNotifyHooks writes it before its own); and for Codex, the block recorded as reviewed like
 * Harness's others while its script is written (hookReview.ts prepareReviewed). Without its script no block of ours
 * stays in the event, and the review record of one an earlier install wrote goes, in installNotifyHooks' review write
 * already, so also where the block cannot be taken out. Harness's allowance goes in the same write
 * where it is a list in the same file, or in its own rules file. It shares their reservation and deadline. An optional
 * failure is harmless only while the required hooks remain exactly as confirmed; an uncertain partial write holds
 * launch. A message can still reach an idle agent, typed, and a command not allowed asks, as before.
 */
async function installMessagesBlock(engine: HookEngine, settings: HookSettings, home: string, line: string, attempt: HookPreparationAttempt, verifyRequired: () => void,
  platform: NodeJS.Platform): Promise<void> {
  const file = join(home, settings.fileName)
  const root = env.HARNESS_AGENT_MESSAGES_DIR
  const inboxCommand = messagesCommand(root)
  const { inbox, allow } = settings
  // The file by its fixed name and its engine's, never its path, which names the person's home.
  const notInstalled = `[hooks] Agent Messages' hook not installed in ${engineName(engine)}'s ${settings.fileName} (messages reach its agents once they are idle):`
  // The script before any settings or review record that names its block: Codex runs a hook it recorded as reviewed
  // without asking, so a trusted hook names only a script already written. installNotifyHooks wrote it where it could;
  // here it is found written, or why it cannot be is said.
  let scripted = true
  if (inbox) try { writeMessagesHook(root) } catch (err) { scripted = false; console.warn(notInstalled, errorKind(err)) }
  // A block left out for want of its script is not installed, which is said once, above.
  let blockChanged = inbox !== undefined && scripted
  // An earlier block of ours taken out in this write, for want of its script.
  let removed = false
  // The settings file only for what goes in it: on Windows Codex has no Messages block and its allowance is a file of
  // its own, so its hooks.json and review records stay as the hooks' own write left them.
  if (inbox || (allow && 'list' in allow)) try {
    verifyRequired()
    const observed = inspectHookFile(file)
    const current = (observed.content === null ? {} : JSON.parse(observed.content)) as Settings
    if (!current || typeof current !== 'object' || Array.isArray(current) || !current.hooks || typeof current.hooks !== 'object'
      || Array.isArray(current.hooks) || (inbox && current.hooks[inbox.event] !== undefined && !Array.isArray(current.hooks[inbox.event]))) {
      throw new HookPreparationHeld('the hook settings do not have the declared object shape')
    }
    let allowed = false
    if (allow && 'list' in allow) {
      const groups = harnessRules(allow.rules, ruleFiles(engine, allow.rules, settings.fileName, platform))
      // The list keeps what is in it: a rule an earlier release wrote naming a file the install did not write goes here.
      const named = new Set(groups.flat())
      allowed = withoutRules(current, allow.list, harnessRules(allow.rules, writtenRuleFiles(platform)).flat().filter((rule) => !named.has(rule)))
      for (const group of groups) allowed = withRules(current, allow.list, group, allow.unless ?? [], platform) || allowed
    }
    // The settings with ours still in them, whose review record goes with a block taken out below.
    let pruned: Settings | undefined
    if (inbox && !scripted) {
      pruned = { hooks: { ...current.hooks } }
      removed = withoutOwnHooks(current.hooks, isMessagesBlock, (event) => event === inbox.event) > 0
    } else if (inbox) {
      const blocks = current.hooks[inbox.event] ?? []
      const ours = blocks.filter(isMessagesBlock)
      blockChanged = ours.length !== 1 || ours[0].matcher !== undefined || ours[0].hooks?.length !== 1
        || ours[0].hooks[0]?.command !== inboxCommand || ours[0].hooks[0]?.timeout !== settings.timeout
      current.hooks[inbox.event] = [...foreignHookBlocks(blocks, isMessagesBlock), { hooks: [{ type: 'command', command: inboxCommand, timeout: settings.timeout }] }]
    }
    const changed = allowed || blockChanged || removed
    const next = changed ? JSON.stringify(current, null, 2) + '\n' : observed.content!
    const reviewed = settings.reviewed ? prepareReviewed(settings.reviewed, home, file, JSON.parse(next) as Settings, line, platform, pruned) : null
    reviewed?.verify()
    const published = await observed.replace(next, attempt)
    const approval = await reviewed?.commit(attempt)
    published.verify(); approval?.verify()
  } catch (err) {
    // Another program's change ends the whole preparation, not this block alone: said by it, and maybe prepared again.
    attempt.verify()
    const held = err instanceof HookPreparationHeld ? err.hold : errorKind(err)
    if (blockChanged) console.warn(notInstalled, held)
    // The block an earlier install wrote stays without its script: said as that, not as an allowance that was refused.
    else if (removed) console.warn(`[hooks] could not take Agent Messages' hook out of ${engineName(engine)}'s ${settings.fileName}:`, held)
    // The hook was already in place, or left out for want of its script, and the allowance was refused (a read-only
    // file): the log names what failed rather than calling the hook missing again.
    else console.warn(`[hooks] could not allow Harness's agent commands in ${engineName(engine)}'s ${settings.fileName} (the engine asks before each one):`, held)
    verifyRequired()
  }
  if (allow && 'fileName' in allow) {
    // Each path written as a Starlark string's contents: the file's rules are `prefix_rule(pattern=["…"])`.
    try { writeRulesFile(join(home, allow.fileName), hostLimited(harnessRules(allow.rules, ruleFiles(engine, allow.rules, allow.fileName, platform), (path) => JSON.stringify(path).slice(1, -1)).flat()).join('\n')) } catch (err) {
      console.warn(`[hooks] could not allow Harness's agent commands in ${engineName(engine)}'s ${allow.fileName} (the engine asks before each one):`, errorKind(err))
    }
  }
}

/** The files an allow rule names, by placeholder: the `harness` launcher, the managed Node and the CLI's bundle. */
export type RuleFiles = Partial<Record<RuleFile, string>>
type RuleFile = 'launcher' | 'node' | 'cli'
const RULE_FILES: readonly RuleFile[] = ['launcher', 'node', 'cli']

/** Where [platform]'s installer puts the launcher, as that platform spells it: `harness.exe` in Harness's `bin` folder
 *  on Windows (install.ps1), else the `harness` in HARNESS_BIN_DIR (install.sh). */
const launcherPath = (platform: NodeJS.Platform): string =>
  platform === 'win32' ? win32.join(harnessPath('bin', accountHome(), 'win32'), 'harness.exe') : join(env.HARNESS_BIN_DIR, 'harness')

/** A regular file, through a link as the installers' `test -f` looks; a folder, or nothing, is none. */
function isFile(path: string): boolean {
  try { return statSync(path).isFile() } catch { return false }
}

/** The files [platform]'s installer writes that a rule may name: no `{cli}` on Windows, where install.ps1 keeps the
 *  bundle in `cli\<version>\cli.js`. */
const installerFiles = (platform: NodeJS.Platform): readonly RuleFile[] => platform === 'win32' ? ['launcher', 'node'] : RULE_FILES

/**
 * The files Harness's allow rules may name on [platform], each only where that platform's installer writes it and it
 * is a file now: an allow rule names only a file the install wrote. `{node}` is only the managed Node current-node
 * names (lib/nodeRuntime.ts installedNodePath), never the Node this process runs on.
 */
export function installedFiles(platform: NodeJS.Platform): RuleFiles {
  const launcher = launcherPath(platform), node = installedNodePath(), cli = join(env.ADAPTER_CLI_DIR, 'cli.js')
  return { ...(isFile(launcher) ? { launcher } : {}), ...(node ? { node } : {}), ...(installerFiles(platform).includes('cli') && isFile(cli) ? { cli } : {}) }
}

/** installedFiles for [rules] written to [engine]'s [fileName]: a rule naming a file the install did not write is left
 *  out, and the log says which by its placeholder, as a path names the person's home; a file the platform's installer
 *  never writes, by design, it does not. */
function ruleFiles(engine: HookEngine, rules: readonly string[], fileName: string, platform: NodeJS.Platform): RuleFiles {
  const files = installedFiles(platform)
  const missing = installerFiles(platform).filter((name) => !files[name] && rules.some((rule) => rule.includes(`{${name}}`)))
  if (missing.length) {
    console.warn(`[hooks] left out Harness's ${missing.map((name) => `{${name}}`).join(', ')} allow rules in ${engineName(engine)}'s ${fileName}: not a file the install wrote`)
  }
  return files
}

/** Every file a rule of Harness's named on [platform] before installedFiles, there or not: by these a write takes out an
 *  earlier release's rule this one leaves out, and uninstall each rule an earlier release wrote (removeHooks.ts). */
export function writtenRuleFiles(platform: NodeJS.Platform): Required<RuleFiles> {
  return { launcher: launcherPath(platform), node: managedNodePath(), cli: join(env.ADAPTER_CLI_DIR, 'cli.js') }
}

/**
 * A Codex rule naming its program by name alone is kept only beside the `host_executable` rule of that name
 * (codex/hookContract.ts), which goes with the launcher it names where the install wrote none.
 */
function hostLimited(rules: string[]): string[] {
  const hosts = rules.flatMap((rule) => /^host_executable\(name="([^"]+)"/.exec(rule)?.[1] ?? [])
  return rules.filter((rule) => !/^prefix_rule\(pattern=\["[^"/\\]+"/.test(rule) || hosts.some((name) => rule.startsWith(`prefix_rule(pattern=["${name}"`)))
}

/**
 * The declared rules as this computer has them (facets/hooks.ts HarnessAllowance): [files] in place of `{launcher}`,
 * `{node}` and `{cli}`, a rule naming one [files] has none for left out, every verb as one Starlark list in place of
 * `{verbs}`, a rule that names `{verb}` or `{tool}` once for each agent verb (`{tool}` only for a verb with an MCP
 * tool), and a rule that names `{command}` or `{words}` once for each of HARNESS_AGENT_COMMANDS. In groups that are
 * added together or not at all: the rules naming no verb or command, then each verb's rules of one kind (`Bash(…)`,
 * `mcp__…`), its spellings of the same command, then each command's the same way, so a deny for it keeps out its own
 * rules alone; a kind with no rule for a verb is no group.
 */
export function harnessRules(rules: readonly string[], files: RuleFiles, quote: (path: string) => string = (path) => path): string[][] {
  const verbs = `[${HARNESS_AGENT_VERBS.map((verb) => JSON.stringify(verb)).join(', ')}]`
  const tools: Partial<Record<HarnessAgentVerb, string>> = HARNESS_AGENT_TOOLS
  const fill = (rule: string, verb?: HarnessAgentVerb, words: readonly string[] = []): string | null =>
    RULE_FILES.some((name) => !files[name] && rule.includes(`{${name}}`)) ? null
      : rule.replace(/\{(launcher|node|cli|verbs|verb|tool|command|words)\}/g, (_, name: string) => name === 'verbs' ? verbs
        : name === 'verb' ? verb! : name === 'tool' ? tools[verb!]! : name === 'command' ? words.join(' ')
          : name === 'words' ? words.map((word) => JSON.stringify(word)).join(', ') : quote(files[name as RuleFile]!))
  const perVerb = (rule: string) => /\{(verb|tool)\}/.test(rule)
  const perCommand = (rule: string) => /\{(command|words)\}/.test(rule)
  const has = (rule: string, verb: HarnessAgentVerb) => !rule.includes('{tool}') || verb in tools
  const kind = (rule: string) => /^[A-Za-z]*/.exec(rule)![0]
  const grouped = (named: (rule: string) => boolean, made: (rule: string) => string | null): string[][] =>
    [...new Set(rules.filter(named).map(kind))].map((k) => rules.filter((rule) => named(rule) && kind(rule) === k)
      .flatMap((rule) => made(rule) ?? [])).filter((group) => group.length > 0)
  const whole = rules.filter((rule) => !perVerb(rule) && !perCommand(rule)).flatMap((rule) => fill(rule) ?? [])
  return [...(whole.length ? [whole] : []),
    ...HARNESS_AGENT_VERBS.flatMap((verb) => grouped(perVerb, (rule) => has(rule, verb) ? fill(rule, verb) : null)),
    ...HARNESS_AGENT_COMMANDS.flatMap((words) => grouped(perCommand, (rule) => fill(rule, undefined, words)))]
}

/**
 * Add a group of `rules` to the list at `[table, list]` (`permissions.allow`), creating what is missing and keeping
 * every other rule. A shape Harness does not know is left as it is: the person's rules are never rewritten to fit.
 * None of the group is added where one of the person's `unless` lists (`deny`, `ask`) touches any of it, and the
 * group's own rules already there are taken out: a deny added after them in another spelling would not stop the
 * engine running the command on ours. The person's other rules for the same command stay.
 */
function withRules(settings: Settings, [table, list]: readonly [string, string], rules: readonly string[], unless: readonly string[],
  platform: NodeJS.Platform): boolean {
  const at = settings[table] ?? {}
  if (!at || typeof at !== 'object' || Array.isArray(at)) return false
  const lists = at as Record<string, unknown>
  const current = lists[list] ?? []
  if (!Array.isArray(current)) return false
  const theirs = unless.flatMap((name) => Array.isArray(lists[name]) ? (lists[name] as unknown[]).filter((rule): rule is string => typeof rule === 'string') : [])
  if (rules.some((rule) => theirs.some((other) => touches(other, rule, platform)))) return withoutRules(settings, [table, list], rules)
  const missing = rules.filter((rule) => !current.includes(rule))
  if (!missing.length) return false
  settings[table] = { ...at, [list]: [...current, ...missing] }
  return true
}

/** [rules] out of the list at `[table, list]`, every other rule kept; a shape Harness does not know is left as it is. */
function withoutRules(settings: Settings, [table, list]: readonly [string, string], rules: readonly string[]): boolean {
  const at = settings[table]
  if (!at || typeof at !== 'object' || Array.isArray(at)) return false
  const current = (at as Record<string, unknown>)[list]
  if (!Array.isArray(current)) return false
  const kept = current.filter((rule) => !rules.includes(rule))
  if (kept.length === current.length) return false
  settings[table] = { ...at, [list]: kept }
  return true
}

/**
 * Whether the person's rule names the same command as ours, a broader one or a narrower one: with the closing
 * parenthesis and a trailing wildcard left off, one starts with the other. `Bash(harness:*)`, `Bash(harness close
 * --now)`, `Bash` and `mcp__harness` all touch `Bash(harness close:*)` or `mcp__harness__harness_close`; an unrelated
 * prefix such as `Bash(har*)` does too, which only leaves an allow out. The person's rule counts as written, and with
 * its program word by its name alone: the last part of its path, out of quotes, and on Windows ([platform]), which
 * finds a program in any case and without its suffix, in lower case and without `.exe`, `.cmd`, `.bat` or `.com`. So
 * `Bash(~/.local/bin/harness close)` touches it, and on Windows `Bash(Harness.exe:*)` and `Bash(C:/…/harness.exe close)`.
 */
function touches(theirs: string, ours: string, platform: NodeJS.Platform): boolean {
  const stem = (rule: string) => rule.replace(/\)$/, '').replace(/(:\*|\s*\*)$/, '').trimEnd()
  const b = stem(ours)
  const meets = (a: string) => a.length > 0 && (b.startsWith(a) || a.startsWith(b))
  const named = stem(theirs).replace(/^([A-Za-z]*\()("[^"]*"|'[^']*'|\S*)/, (_, open: string, word: string) => {
    const last = word.replace(/^["']|["']$/g, '').split(/[\\/]/).pop()!
    return open + (platform === 'win32' ? last.toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '') : last)
  })
  return meets(stem(theirs)) || meets(named)
}

/** How Harness's rules file begins in every release: the commands the header lists after it change from one to the
 *  next, so uninstall knows a file an earlier release wrote by this alone. */
export const RULES_OPENING = '# Written by Harness, which rewrites it: do not edit.'
/** Each way a release began that file, the first release's whole line included (CLI 0.3.74 to 0.3.79): uninstall
 *  takes out a file that begins with one, and keeps any other as the person's. */
export const RULES_OPENINGS: readonly string[] = [
  '# Written by Harness: agents in a tab with Agent Messages on reply with harness send. Do not edit.\n', RULES_OPENING]

/** The head of Harness's rules file: what it is for, and that Harness keeps it. */
export const RULES_HEADER = `${RULES_OPENING} Its agent commands (harness ${
  [...HARNESS_AGENT_VERBS, ...HARNESS_AGENT_COMMANDS.map((words) => words.join(' '))].join(', ')})\n`
  + "# need Harness's daemon, which Codex's sandbox cannot reach, so they run outside it without asking. What each\n"
  + '# may do is for Harness to decide: Settings > Experimental, and an agent gives work to and closes only what it started.\n'

/** A rules file Harness owns whole: written atomically, and only when it does not already say exactly this. */
function writeRulesFile(file: string, rules: string): void {
  const text = `${RULES_HEADER}${rules}\n`
  try { if (readFileSync(file, 'utf8') === text) return } catch { /* not written yet */ }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  atomicWriteFile(file, text, 'cache')
}

async function installNotifyHooks(settings: HookSettings, port: number, home: string, entry: { command: string; args?: string[] }, attempt: HookPreparationAttempt,
  platform: NodeJS.Platform): Promise<boolean> {
  const file = join(home, settings.fileName)
  // A path names the person's home: the file and the hook script by their hashes (facets/hooks.ts `messages`).
  const say = (line: string): string => line.replace(/\{(file|script|port)\}/g, (_, name: string) =>
    name === 'file' ? fileTag(file) : name === 'script' ? hashOf(HOOK_SCRIPT) : String(port))
  // Ours as this platform reads a hook: on Windows a line for its runner, or exec form (kit/notifyHooks.ts isManagedHook).
  const isOurs = (block: HookBlock): boolean => Array.isArray(block?.hooks) && block.hooks.some(hook => isManagedHook(hook, platform))
  // A hook already there is the current one when its line is. On Windows its arguments too: exec form keeps them in
  // `args`, so a check of `command` alone saw any port as current (B4.2 review), and there a line with a stray `args`
  // is drift. Off Windows the line alone decides, as it always has (mac/Linux unchanged).
  const sameHook = (hook: CommandHook | undefined): boolean => hook?.command === entry.command
    && ((platform !== 'win32' && entry.args === undefined) || JSON.stringify(hook.args) === JSON.stringify(entry.args))
  const { messages } = settings
  const observed = inspectHookFile(file)
  const current = (observed.content === null ? {} : JSON.parse(observed.content)) as Settings
  if (!current || typeof current !== 'object' || Array.isArray(current)
    || (current.hooks !== undefined && (!current.hooks || typeof current.hooks !== 'object' || Array.isArray(current.hooks)))) {
    throw new HookPreparationHeld('the hook settings do not have the declared object shape')
  }
  current.hooks ??= {}
  // The lists as they were: they find, by place, the review record of each line of ours that goes below.
  const pruned: Settings = { hooks: { ...current.hooks } }
  let changed = false
  let updated = false // true when an EXISTING block's command changed (path/port drift)

  for (const { event, matcher, timeout } of settings.events) {
    if (current.hooks[event] !== undefined && !Array.isArray(current.hooks[event])) throw new HookPreparationHeld('a hook event is not a list')
    const blocks = current.hooks[event] ?? []
    // Collapse any duplicate "ours" blocks (e.g. from an earlier path) down to a single one, and keep every
    // non-ours block untouched.
    const foreign = foreignHookBlocks(blocks, isOurs)
    const ours = blocks.filter(isOurs)
    // None yet, or duplicates to drop, in blocks of their own or in one.
    if (ours.flatMap((block) => block.hooks.filter((hook) => isOurs({ hooks: [hook] }))).length !== 1) changed = true
    const existing = ours[0]
    if (existing) {
      // A prior block with a different command (moved checkout / dev↔dist / changed port / interpreter) is
      // overwritten in place by the canonical one below.
      const existingHook = settings.upToDate.command === 'first-ours'
        ? existing.hooks?.find((h) => isOurs({ hooks: [h] }))
        : existing.hooks?.[0]
      if (!sameHook(existingHook)) { changed = true; updated = true }
      if (settings.upToDate.matcher && existing.matcher !== matcher) changed = true
    }
    // Ours where ours was, after what is left of a block it shared, else last: Codex keys a hook's review by its place, so
    // ours moved after the person's hooks would move theirs, and Codex would ask for their review again. Every block
    // before the first of ours is foreign.
    const at = existing ? blocks.indexOf(existing) + (existing.hooks.some((hook) => !isOurs({ hooks: [hook] })) ? 1 : 0) : foreign.length
    current.hooks[event] = [...foreign.slice(0, at), { ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: entry.command, ...(entry.args ? { args: entry.args } : {}), timeout: timeout ?? settings.timeout }] }, ...foreign.slice(at)]
  }
  // Ours out of every event this release does not declare: one it dropped, or one a newer release added before a
  // rollback. Everyone else's blocks stay, Agent Messages' too.
  const declared = new Set(settings.events.map(({ event }) => event))
  if (withoutOwnHooks(current.hooks, isOurs, (event) => !declared.has(event))) changed = true

  const next = changed ? JSON.stringify(current, null, 2) + '\n' : observed.content!
  const reviewed = settings.reviewed ? prepareReviewed(settings.reviewed, home, file, JSON.parse(next) as Settings, entry.command, platform, pruned) : null
  reviewed?.verify()
  // Agent Messages' script before this stage's first write, which keeps the block an earlier install wrote: only once
  // every check above has passed, so an install they hold writes nothing. Its failure is said where the block is
  // installed (installMessagesBlock), which tries again; until it is written no review record trusts the block.
  observed.prepare(next)
  if (settings.inbox) try { writeMessagesHook(env.HARNESS_AGENT_MESSAGES_DIR) } catch { /* said by installMessagesBlock */ }
  if (!changed) {
    const published = await observed.replace(next, attempt)
    console.log(say(messages.current))
    // Installed by an earlier start, or by a release before the engine asked: recorded now, as the file has it.
    const approval = await reviewed?.commit(attempt)
    published.verify(); approval?.verify()
    return true
  }

  const published = await observed.replace(next, attempt)
  console.log(say(updated && messages.updated ? messages.updated : messages.installed))
  console.log(say(messages.after))
  const approval = await reviewed?.commit(attempt)
  published.verify(); approval?.verify()
  return true
}
