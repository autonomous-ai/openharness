import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { env } from '../../config/env.js'
import { harnessPath } from '../../config/harnessHome.js'
import { hooks as claude } from '../claude/hookContract.js'
import { hooks as codex } from '../codex/hookContract.js'
import { defaultHookHome, harnessRules, installedFiles, installHookSettings, writtenRuleFiles } from './hookSettings.js'
import { command, HOOK_SCRIPT, type HookBlock } from './notifyHooks.js'
import type { HookPreparationProof } from './nativeHookFiles.js'
import { isMessagesBlock, messagesCommand, MESSAGES_HOOK_SOURCE } from './messagesHook.js'
import { managedNodePath } from '../../lib/nodeRuntime.js'
import * as preparations from './nativeHookFiles.js'
import { reviewHash, reviewRecords } from './hookReview.js'
import * as hookReview from './hookReview.js'
import { hashOf } from '../../lib/log.js'
import { HARNESS_AGENT_TOOLS, HARNESS_SHELL_VERBS } from '../facets/hooks.js'

// How the watched path is changed: opened for writing in place, or a file renamed onto it.
const disk = vi.hoisted(() => ({ watch: '', changes: [] as string[], flushing: undefined as undefined | (() => void) }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  const writes = (flags: unknown) => typeof flags === 'number' ? (flags & 3) !== 0 : typeof flags === 'string' && flags !== 'r'
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      if (args[0] === disk.watch && writes(args[1])) disk.changes.push('write')
      return actual.openSync(...args)
    },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (args[0] === disk.watch) disk.changes.push('write')
      return actual.writeFileSync(...args)
    },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      if (args[1] === disk.watch) disk.changes.push('rename')
      return actual.renameSync(...args)
    },
    // Another program's write while Harness waits on the disk.
    fsync: (...args: Parameters<typeof actual.fsync>) => { disk.flushing?.(); actual.fsync(...args) },
  }
})
afterEach(() => { disk.watch = ''; disk.changes = []; disk.flushing = undefined })

/** Harness as install.sh lays it down, at the folders this worker's daemon reads (vitest.setup.ts): the launcher, the
 *  managed Node with current-node naming it, and the CLI's bundle. An allow rule names only these (installedFiles). */
const POSIX = join(env.HARNESS_BIN_DIR, 'harness')
const NODE = join(env.ADAPTER_RUNTIME_DIR, 'node-v24.11.0-darwin-arm64', 'bin', 'node')
const CLI = join(env.ADAPTER_CLI_DIR, 'cli.js')
const INSTALLED = { launcher: POSIX, node: NODE, cli: CLI }
/** Windows' launcher (lib/windows/installLayout.ts), spelled with backslashes: a POSIX host cannot hold it, so no rule
 *  of an install here names it. */
const WIN = win32.join(harnessPath('bin', homedir(), 'win32'), 'harness.exe')
beforeAll(() => {
  for (const [file, mode] of [[POSIX, 0o755], [NODE, 0o755], [CLI, 0o644]] as const) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '', { mode })
  }
  writeFileSync(join(env.ADAPTER_RUNTIME_DIR, 'current-node'), `${NODE}\n`)
})

// What every case writes and logs is engines/hookInstallers.golden.spec.ts; these are the kit's own edges.
let root = ''
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hook-settings-')) })
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

it('keeps one line of its own in Claude Code\'s block: another beside it goes', async () => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName); mkdirSync(home)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  await installHookSettings('claude', claude.settings, 19473, home)
  const before = readFileSync(file, 'utf8'), installed = JSON.parse(before), [ours] = installed.hooks.Stop[0].hooks
  installed.hooks.Stop[0].hooks.push({ ...ours, command: ours.command.replace(/^'[^']*'/, "'/opt/other/node'") })
  writeFileSync(file, JSON.stringify(installed))
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  expect(readFileSync(file, 'utf8')).toBe(before)
})

it('finds an engine\'s home in the person\'s home or in a daemon setting', () => {
  expect(defaultHookHome(claude.settings)).toBe(join(homedir(), '.claude'))
  expect(defaultHookHome(codex.settings)).toBe(env.CODEX_HOME)
})

it.each(['claude', 'codex'] as const)('publishes one current %s proof after both native and Agent Messages blocks', async engine => {
  const settings = engine === 'claude' ? claude.settings : codex.settings
  const home = join(root, engine), proofs: HookPreparationProof[] = []
  expect(await installHookSettings(engine, settings, 19473, home, { confirmed: proof => { proofs.push(proof) } })).toBe(true)
  expect(proofs).toHaveLength(1)
  expect(proofs[0]!.current()).toBe(true)
  const content = JSON.parse(readFileSync(join(home, settings.fileName), 'utf8'))
  expect(content.hooks[settings.inbox!.event]?.some((block: { hooks: { command: string }[] }) => block.hooks.some(hook => hook.command === messagesCommand(env.HARNESS_AGENT_MESSAGES_DIR)))).toBe(true)
})

it.each(['both current', 'follower revoked', 'owner revoked'] as const)('joins the complete Messages stage with caller authority: %s', async state => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  const inspect = preparations.inspectHookFile
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(done => { enter = done })
  const gate = new Promise<void>(done => { release = done })
  let paused = false
  vi.spyOn(preparations, 'inspectHookFile').mockImplementation((path, mode) => {
    const observed = inspect(path, mode)
    return { ...observed, replace: async (next, attempt, exclusive) => {
      if (!paused && path === file && next.includes('harness-agent-messages')) {
        paused = true; enter(); await gate
      }
      return observed.replace(next, attempt, exclusive)
    } }
  })
  const proofs: HookPreparationProof[] = []
  const options = { confirmed: (proof: HookPreparationProof) => { proofs.push(proof) } }
  let owner = true, follower = true
  const startup = installHookSettings('claude', claude.settings, 19473, home, { ...options, current: () => owner })
  await entered
  const launch = installHookSettings('claude', claude.settings, 19473, home, { ...options, current: () => follower })
  if (state === 'follower revoked') follower = false
  if (state === 'owner revoked') owner = false
  release()
  expect(await Promise.all([startup, launch])).toEqual(state === 'owner revoked' ? [false, false] : [true, follower])
  expect(proofs).toHaveLength(state === 'owner revoked' ? 0 : follower ? 2 : 1)
  expect(proofs.every(proof => proof.current())).toBe(true)
  expect(readFileSync(file, 'utf8').includes('harness-agent-messages')).toBe(owner)
})

it('holds when another port takes over the required hooks during publication', async () => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  const run = preparations.runHookPreparation
  let intercepted = false, bytes = ''
  const tries = vi.spyOn(preparations, 'runHookPreparation').mockImplementation((files, work, options) => run(files, attempt => work({
    ...attempt, async flush(fd) {
      await attempt.flush(fd)
      if (!intercepted && existsSync(file)) {
        intercepted = true
        expect(await installHookSettings('claude', claude.settings, 19474, home)).toBe(false)
        bytes = readFileSync(file, 'utf8')
      }
    },
  }), options))
  const confirmed = vi.fn()
  expect(await installHookSettings('claude', claude.settings, 19473, home, { confirmed })).toBe(false)
  expect(intercepted).toBe(true)
  expect(tries).toHaveBeenCalledTimes(2) // one each: no change of a file, so none is prepared again
  expect(confirmed).not.toHaveBeenCalled()
  expect(readFileSync(file, 'utf8')).toBe(bytes)
  expect(await installHookSettings('claude', claude.settings, 19474, home)).toBe(true)
})

it('preserves marker-only commands and foreign siblings of the exact Messages hook without approving them', async () => {
  const home = join(root, 'codex'); mkdirSync(home)
  const foreign = { type: 'command', command: 'echo harness-agent-messages' }
  const sibling = { type: 'command', command: 'echo my own hook' }
  const owned = { type: 'command', command: messagesCommand('/fixture/old') }
  const blocks = [{ hooks: [foreign] }, { matcher: 'custom', annotation: 'retain this', hooks: [owned, sibling] },
    { hooks: [{ ...owned, command: owned.command + '; echo foreign' }] }]
  const file = join(home, codex.settings.fileName), event = codex.settings.inbox!.event
  writeFileSync(file, JSON.stringify({ hooks: { [event]: blocks } }))
  expect(await installHookSettings('codex', codex.settings, 19473, home)).toBe(true)
  const settings = JSON.parse(readFileSync(file, 'utf8'))
  expect(settings.hooks[event].slice(0, 3)).toEqual([blocks[0], { ...blocks[1], hooks: [sibling] }, blocks[2]])
  // 3 is notify.mjs's own PostToolUse block, for a question Codex queues while it works (#5520).
  expect(settings.hooks[event][3].matcher).toBe('request_user_input_async')
  expect(settings.hooks[event][4].hooks[0].command).toBe(messagesCommand(env.HARNESS_AGENT_MESSAGES_DIR))
  const records = [...reviewRecords(codex.settings.reviewed!, file, settings).keys()]
  const label = codex.settings.reviewed!.events[event]
  expect(records.filter(key => key.includes(`:${label}:`))).toEqual([`${file}:${label}:3:0`, `${file}:${label}:4:0`])
})

it('approves the required Codex hook when an earlier optional hook uses the same event', async () => {
  const home = join(root, 'codex'); mkdirSync(home)
  const previous = { hooks: [{ type: 'command', command: messagesCommand('/fixture/previous') }] }
  const file = join(home, codex.settings.fileName)
  writeFileSync(file, JSON.stringify({ hooks: { SessionStart: [previous] } }))
  const confirmed = vi.fn()
  expect(await installHookSettings('codex', codex.settings, 19473, home, { confirmed })).toBe(true)
  const settings = JSON.parse(readFileSync(file, 'utf8'))
  expect(settings.hooks.SessionStart[0]).toEqual(previous)
  const required = settings.hooks.SessionStart[1]
  expect(required.hooks[0].command).toContain('notify.mjs')
  const config = readFileSync(join(home, codex.settings.reviewed!.fileName), 'utf8')
  const key = `${realpathSync(file)}:session_start:1:0`
  const hash = reviewHash(codex.settings.reviewed!, 'SessionStart', required.matcher, required.hooks[0])
  expect(config).toContain(`[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = ${JSON.stringify(hash)}`)
  expect(confirmed).toHaveBeenCalledOnce()
  expect(confirmed.mock.calls[0]![0].current()).toBe(true)
})

// Codex keys a hook's review by its place: put after the person's when its command changes (the move, a Node update), ours
// moved theirs, and Codex asked for its review again.
it('an updated Codex hook of Harness\'s keeps its place, and the person\'s beside it its review', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const home = join(root, 'codex'); mkdirSync(home)
  const file = join(home, codex.settings.fileName), config = join(home, codex.settings.reviewed!.fileName)
  expect(await installHookSettings('codex', codex.settings, 19474, home)).toBe(true)
  const theirs = { hooks: [{ type: 'command', command: 'my-own-hook', timeout: 7 }] }
  const settings = JSON.parse(readFileSync(file, 'utf8'))
  settings.hooks.Stop.push(theirs)
  writeFileSync(file, JSON.stringify(settings, null, 2) + '\n')
  const at = (block: number) => `${realpathSync(file)}:${codex.settings.reviewed!.events.Stop}:${block}:0`
  const trusted = reviewHash(codex.settings.reviewed!, 'Stop', undefined, theirs.hooks[0]!)
  writeFileSync(config, `${readFileSync(config, 'utf8')}\n[hooks.state.${JSON.stringify(at(1))}]\ntrusted_hash = ${JSON.stringify(trusted)}\n`)
  expect(await installHookSettings('codex', codex.settings, 19473, home)).toBe(true)
  const stop = JSON.parse(readFileSync(file, 'utf8')).hooks.Stop
  expect(stop[0].hooks[0].command).toContain('--port 19473')
  expect(stop.slice(1)).toEqual([theirs])
  const state = (parseToml(readFileSync(config, 'utf8')) as { hooks: { state: Record<string, { trusted_hash: string }> } }).hooks.state
  expect(state[at(0)]?.trusted_hash).toBe(reviewHash(codex.settings.reviewed!, 'Stop', stop[0].matcher, stop[0].hooks[0]))
  expect(state[at(1)]?.trusted_hash).toBe(trusted)
})

it('names a home by its hash in its log lines, whatever characters the path holds', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  // `$&` and `$1` mean something to String.replace with a string replacement, and {port} to the templates.
  const home = join(root, 'a$&b$1{port}{file}')
  const file = join(home, 'settings.json')
  await installHookSettings('claude', { ...claude.settings, messages: { ...claude.settings.messages, installed: '{file}|{script}|{port}' } }, 19473, home)
  // The test's root is not under the worker's home (vitest.setup.ts): the tag says so.
  expect(log.mock.calls[0]).toEqual([`${hashOf(file)} (outside the home)|${hashOf(HOOK_SCRIPT)}|19473`])
  expect(JSON.parse(readFileSync(file, 'utf8')).hooks.Stop[0].hooks[0].command).toContain('--port 19473')
})

// A path names the person's home, and Export logs sends the log off the machine: each line names the file, and the
// hook script, by a hash, and says when the file is outside the home, which the end-to-end harness checks
// (e2e/harness/daemon.ts `hooksOutside`). The test's root is not under the worker's home (vitest.setup.ts).
it.each(['claude', 'codex'] as const)('a hook install names its file by a hash, never its path, and says it is outside the home: %s', async engine => {
  const lines: string[] = []
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) })
  const settings = engine === 'claude' ? claude.settings : codex.settings
  const home = mkdtempSync(join(root, 'sentinel-')), file = join(home, engine === 'claude' ? 'settings.json' : 'hooks.json')
  expect(await installHookSettings(engine, settings, 19473, home)).toBe(true)
  expect(await installHookSettings(engine, settings, 19474, home)).toBe(true)
  expect(await installHookSettings(engine, settings, 19474, home)).toBe(true)
  expect(lines.join('\n')).not.toContain('sentinel')
  expect(lines).toContain(engine === 'claude'
    ? `[hooks] installed Claude Code session, turn, wait and subagent hooks → ${hashOf(file)} (outside the home)`
    : `[hooks] installed Codex session and turn hooks → ${hashOf(file)} (outside the home)`)
  expect(lines).toContain(engine === 'claude'
    ? `[hooks] updated (path/port changed) → ${hashOf(HOOK_SCRIPT)} --port 19474 in ${hashOf(file)} (outside the home)`
    : `[hooks] Codex session and turn hooks already installed → ${hashOf(file)} (outside the home)`)
})

it('reports a held malformed file even when an engine declares no malformed-file lines', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const home = join(root, 'codex')
  mkdirSync(home)
  writeFileSync(join(home, 'hooks.json'), '{not-json')
  const { malformed: _, ...messages } = codex.settings.messages
  expect(await installHookSettings('codex', { ...codex.settings, messages }, 19473, home)).toBe(false)
  expect(error).toHaveBeenCalledWith(codex.settings.messages.failed, 'SyntaxError')
  expect(readFileSync(join(home, 'hooks.json'), 'utf8')).toBe('{not-json')
})

/** The agent verbs, in order: each with an MCP tool, then the shell-only ones (`browser`, `keys`), read from the source
 *  so a new shell verb does not leave this list behind. */
const AGENT_VERBS: string[] = [...Object.keys(HARNESS_AGENT_TOOLS), ...HARNESS_SHELL_VERBS]
const toolOf = (verb: string): string | undefined => (HARNESS_AGENT_TOOLS as Record<string, string>)[verb]

/** Every rule Harness adds to Claude Code's allow list on this computer, in order: `harness --help`, then each verb's
 *  commands, then its tool where it has one, then `harness device notify` as exactly its three words. [launcher]: the
 *  platform's, where the install wrote it; null where it did not, and only the rules by name. */
const claudeRules = (skip: { bash?: string[]; mcp?: string[]; help?: boolean; commands?: boolean } = {}, launcher: string | null = POSIX): string[] => {
  const byPath = (command: string): string[] => launcher ? [`Bash(${launcher} ${command})`] : []
  return [
    ...(skip.help ? [] : ['Bash(harness --help)', 'Bash(harness -h)', ...byPath('--help')]),
    ...AGENT_VERBS.flatMap((verb) => [
      ...(skip.bash?.includes(verb) ? [] : [`Bash(harness ${verb}:*)`, ...byPath(`${verb}:*`)]),
      ...(skip.mcp?.includes(verb) || !toolOf(verb) ? [] : [`mcp__harness__${toolOf(verb)}`, `mcp__plugin_harness_harness__${toolOf(verb)}`]),
    ]),
    ...(skip.commands ? [] : ['Bash(harness device notify:*)', ...byPath('device notify:*')]),
  ]
}

it('allows Harness\'s agent commands and MCP tools in Claude Code beside the person\'s own rules, once', async () => {
  const home = join(root, 'claude'); mkdirSync(home)
  const file = join(home, claude.settings.fileName)
  writeFileSync(file, JSON.stringify({ permissions: { allow: ['Bash(npm test:*)'], deny: ['Bash(rm:*)'], defaultMode: 'auto' } }))
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  const first = readFileSync(file, 'utf8')
  // By its full path too: an agent where `harness` is not on its PATH runs the launcher itself (2026-10-12).
  expect(JSON.parse(first).permissions).toEqual({ allow: ['Bash(npm test:*)', ...claudeRules()], deny: ['Bash(rm:*)'], defaultMode: 'auto' })
  expect(JSON.parse(first).permissions.allow).toContain('Bash(harness new:*)')
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  expect(readFileSync(file, 'utf8')).toBe(first)
})

it('adds the rules an earlier release did not have to a Claude Code list that has harness send alone', async () => {
  const home = join(root, 'claude')
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  const file = join(home, claude.settings.fileName)
  const settings = JSON.parse(readFileSync(file, 'utf8'))
  settings.permissions.allow = ['Bash(harness send:*)', `Bash(${join(env.HARNESS_BIN_DIR, 'harness')} send:*)`]
  writeFileSync(file, JSON.stringify(settings, null, 2) + '\n')
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  const allow: string[] = JSON.parse(readFileSync(file, 'utf8')).permissions.allow
  expect(new Set(allow)).toEqual(new Set(claudeRules()))
  expect(allow).toHaveLength(claudeRules().length)
})

// What an agent may run on an update, without the person touching anything: the rules are written again before each start.
it('gives the settings an earlier release wrote the rules for the accounts and the switch, and changes nothing else there', async () => {
  const launcher = join(env.HARNESS_BIN_DIR, 'harness'), added = ['accounts', 'switch']
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  mkdirSync(home)
  const before = ['Bash(npm test:*)', ...claudeRules({ bash: added, mcp: added })]
  writeFileSync(file, JSON.stringify({ permissions: { allow: before } }))
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  const { allow } = JSON.parse(readFileSync(file, 'utf8')).permissions
  expect(allow).toEqual([...before, ...added.flatMap((verb) =>
    [`Bash(harness ${verb}:*)`, `Bash(${launcher} ${verb}:*)`, `mcp__harness__harness_${verb}`, `mcp__plugin_harness_harness__harness_${verb}`])])
  const codexHome = join(root, 'codex'), rules = join(codexHome, 'rules', 'harness.rules')
  mkdirSync(join(codexHome, 'rules'), { recursive: true })
  writeFileSync(rules, codexRulesFile().replace('accounts, switch, ', '').replaceAll('"accounts", "switch", ', ''))
  expect(await installHookSettings('codex', codex.settings, 19473, codexHome)).toBe(true)
  expect(readFileSync(rules, 'utf8')).toBe(codexRulesFile())
})

it('never allows the switch where the person denied it or asks about it, as a command or as a tool', async () => {
  const launcher = join(env.HARNESS_BIN_DIR, 'harness'), home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  mkdirSync(home)
  const cases: Array<[permissions: { deny?: string[]; ask?: string[] }, skip: Parameters<typeof claudeRules>[0]]> = [
    [{ deny: ['Bash(harness switch:*)'] }, { bash: ['switch'] }], [{ ask: [`Bash(${launcher} switch:*)`] }, { bash: ['switch'] }],
    [{ deny: ['mcp__harness__harness_switch'] }, { mcp: ['switch'] }], [{ ask: ['mcp__plugin_harness_harness__harness_switch'], deny: ['Bash(harness accounts:*)'] }, { mcp: ['switch'], bash: ['accounts'] }],
  ]
  for (const [permissions, skip] of cases) {
    writeFileSync(file, JSON.stringify({ permissions }))
    expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
    const { allow, ...theirs } = JSON.parse(readFileSync(file, 'utf8')).permissions
    expect(theirs).toEqual(permissions)
    expect(allow).toEqual(claudeRules(skip))
  }
})

// Claude Code's list keeps what is in it: a rule an earlier release wrote, naming a file the install did not write, stays
// allowed unless the next write takes it out.
it('takes out of Claude Code\'s list a rule of Harness\'s naming a file the install did not write, and keeps the person\'s', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  const bin = env.HARNESS_BIN_DIR
  env.HARNESS_BIN_DIR = join(root, 'bin')
  try {
    const launcher = join(env.HARNESS_BIN_DIR, 'harness')
    const own = ['Bash(npm test:*)', `Bash(${launcher} status)`]
    mkdirSync(home)
    writeFileSync(file, JSON.stringify({ permissions: { allow: [...own, ...claudeRules({}, launcher)] } }))
    expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
    const first = readFileSync(file, 'utf8')
    expect(JSON.parse(first).permissions.allow).toEqual([...own, ...claudeRules({}, null)])
    expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(first)
  } finally { env.HARNESS_BIN_DIR = bin }
})

it('never allows what the person denied or asked for in Claude Code, in any spelling, and keeps their rules as they are', async () => {
  const home = join(root, 'claude'); mkdirSync(home)
  const file = join(home, claude.settings.fileName)
  // A deny for `harness close` keeps out the launcher's `close` as well, which Claude Code does not count as the same;
  // an ask for one MCP tool keeps out that tool under both server names; a broader ask keeps out a whole verb.
  const permissions = { deny: ['Bash(harness close:*)', 'mcp__harness__harness_start'], ask: [`Bash(${join(env.HARNESS_BIN_DIR, 'harness')} new --mode:*)`, 'Bash(harness wai*)'] }
  writeFileSync(file, JSON.stringify({ permissions }))
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  const written = JSON.parse(readFileSync(file, 'utf8')).permissions
  expect(written.deny).toEqual(permissions.deny)
  expect(written.ask).toEqual(permissions.ask)
  expect(written.allow).toEqual(claudeRules({ bash: ['close', 'new', 'wait'], mcp: ['new'] }))
  expect(written.allow).not.toContain(`Bash(${join(env.HARNESS_BIN_DIR, 'harness')} close:*)`)
  expect(written.allow).toContain('mcp__harness__harness_close')
  // Every command of Harness's in one rule, or every tool of a server named harness: nothing of that kind is added.
  writeFileSync(file, JSON.stringify({ permissions: { ask: ['Bash(harness:*)', 'mcp__harness'] } }))
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  expect(JSON.parse(readFileSync(file, 'utf8')).permissions).toEqual({ ask: ['Bash(harness:*)', 'mcp__harness'] })
})

it('allows only Harness\'s own MCP tools, not every tool of a server that is also called harness', async () => {
  const home = join(root, 'claude')
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  const allow: string[] = JSON.parse(readFileSync(join(home, claude.settings.fileName), 'utf8')).permissions.allow
  expect(allow.filter((rule) => rule.startsWith('mcp__'))).toEqual(Object.values(HARNESS_AGENT_TOOLS).flatMap((tool) =>
    [`mcp__harness__${tool}`, `mcp__plugin_harness_harness__${tool}`]))
  expect(allow.some((rule) => rule.includes('*') && rule.startsWith('mcp__'))).toBe(false)
})

it('allows harness browser in Claude Code by name and by the launcher\'s path, and no MCP tool for it', async () => {
  const home = join(root, 'claude')
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  const allow: string[] = JSON.parse(readFileSync(join(home, claude.settings.fileName), 'utf8')).permissions.allow
  expect(allow).toContain('Bash(harness browser:*)')
  expect(allow).toContain(`Bash(${join(env.HARNESS_BIN_DIR, 'harness')} browser:*)`)
  // Exactly `harness browser …`: nothing broader of Harness's, and no rule of a tool it does not have.
  expect(allow.filter((rule) => rule.includes('browser'))).toEqual(['Bash(harness browser:*)', `Bash(${join(env.HARNESS_BIN_DIR, 'harness')} browser:*)`])
  expect(allow.filter((rule) => /undefined|\{tool\}|\{verb\}/.test(rule))).toEqual([])
})

it('allows harness keys in Claude Code by name and by the launcher\'s path, and no MCP tool for it', async () => {
  const home = join(root, 'claude')
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  const allow: string[] = JSON.parse(readFileSync(join(home, claude.settings.fileName), 'utf8')).permissions.allow
  // Exactly `harness keys …`, as `harness send`: what a leader may press is Harness's to decide.
  expect(allow.filter((rule) => / keys:/.test(rule))).toEqual(['Bash(harness keys:*)', `Bash(${join(env.HARNESS_BIN_DIR, 'harness')} keys:*)`])
})

it('a deny or an ask for harness browser keeps its allow out in both spellings', async () => {
  const launcher = join(env.HARNESS_BIN_DIR, 'harness')
  for (const permissions of [{ deny: ['Bash(harness browser:*)'] }, { ask: [`Bash(${launcher} browser navigate:*)`] }]) {
    const home = mkdtempSync(join(root, 'claude-')), file = join(home, claude.settings.fileName)
    writeFileSync(file, JSON.stringify({ permissions }))
    expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
    const written = JSON.parse(readFileSync(file, 'utf8')).permissions
    expect(written.allow).toEqual(claudeRules({ bash: ['browser'] }))
    expect(written.allow.some((rule: string) => rule.includes('browser'))).toBe(false)
  }
})

it('harnessRules gives a verb with no tool its commands alone, and no empty group', () => {
  const groups = harnessRules(claude.settings.allow && 'list' in claude.settings.allow ? claude.settings.allow.rules : [], INSTALLED)
  expect(groups.every((group) => group.length > 0)).toBe(true)
  const launcher = join(env.HARNESS_BIN_DIR, 'harness')
  expect(groups.filter((group) => group.some((rule) => rule.includes('browser')))).toEqual([['Bash(harness browser:*)', `Bash(${launcher} browser:*)`]])
  expect(groups.flat().filter((rule) => /undefined|\{tool\}|\{verb\}/.test(rule))).toEqual([])
})

it('allows exactly harness device notify in Claude Code, by name and by the launcher\'s path', async () => {
  const home = join(root, 'claude')
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  const allow: string[] = JSON.parse(readFileSync(join(home, claude.settings.fileName), 'utf8')).permissions.allow
  // Never the whole `device` word: `harness device claude enable` and the rest of `device` still ask.
  expect(allow.filter((rule) => rule.includes('device'))).toEqual(['Bash(harness device notify:*)', `Bash(${join(env.HARNESS_BIN_DIR, 'harness')} device notify:*)`])
})

it('a deny or an ask for harness device notify, or for all of harness device, keeps it out in both spellings and nothing else', async () => {
  const launcher = join(env.HARNESS_BIN_DIR, 'harness')
  for (const permissions of [{ deny: ['Bash(harness device notify:*)'] }, { ask: [`Bash(${launcher} device notify --json:*)`] }, { deny: ['Bash(harness device:*)'] }]) {
    const home = mkdtempSync(join(root, 'claude-')), file = join(home, claude.settings.fileName)
    writeFileSync(file, JSON.stringify({ permissions }))
    expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
    const allow: string[] = JSON.parse(readFileSync(file, 'utf8')).permissions.allow
    expect(allow).toEqual(claudeRules({ commands: true }))
    expect(allow).toContain('Bash(harness --help)')
  }
})

it('a deny for another device command leaves harness device notify allowed', async () => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  mkdirSync(home)
  writeFileSync(file, JSON.stringify({ permissions: { deny: ['Bash(harness device claude enable:*)'] } }))
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  expect(JSON.parse(readFileSync(file, 'utf8')).permissions.allow).toEqual(claudeRules())
})

it('the rule is a prefix of three literal words in each engine', async () => {
  const claudeHome = join(root, 'claude'), codexHome = join(root, 'codex')
  expect(await installHookSettings('claude', claude.settings, 19473, claudeHome)).toBe(true)
  expect(await installHookSettings('codex', codex.settings, 19473, codexHome)).toBe(true)
  const notify = (JSON.parse(readFileSync(join(claudeHome, claude.settings.fileName), 'utf8')).permissions.allow as string[]).filter((rule) => rule.includes('device'))
  expect(notify).toHaveLength(2)
  // A wildcard, a separator or an expansion of its own would let the rule approve more than the three words.
  for (const rule of notify) {
    expect(rule.endsWith(' device notify:*)')).toBe(true)
    expect(rule.slice(0, -':*)'.length)).not.toMatch(/[*;&$]/)
  }
  // Codex matches argv: no rule for `harness device` alone, and `device` is not one of the verbs.
  const lines = readFileSync(join(codexHome, 'rules', 'harness.rules'), 'utf8').split('\n')
  expect(lines.filter((line) => line.includes('"device"'))).toEqual(['prefix_rule(pattern=["harness", "device", "notify"], decision="allow")'])
})

it('harnessRules gives a command a group of its own', () => {
  const rules = (settings: typeof claude.settings) => settings.allow ? settings.allow.rules : []
  const groups = harnessRules(rules(claude.settings), INSTALLED)
  expect(groups.filter((group) => group.some((rule) => rule.includes('device'))))
    .toEqual([['Bash(harness device notify:*)', `Bash(${join(env.HARNESS_BIN_DIR, 'harness')} device notify:*)`]])
  expect([...groups, ...harnessRules(rules(codex.settings), INSTALLED)].flat().filter((rule) => /undefined|\{command\}|\{words\}/.test(rule))).toEqual([])
})

/** Harness's Codex rules file on this computer, byte for byte. */
const codexRulesFile = (): string => {
  const verbs = '["whoami", "ps", "search", "machines", "show", "wait", "new", "close", "send", "tell", "accounts", "switch", "browser", "keys"]'
  return "# Written by Harness, which rewrites it: do not edit. Its agent commands (harness whoami, ps, search, machines, show, wait, new, close, send, tell, accounts, switch, browser, keys, device notify)\n"
    + "# need Harness's daemon, which Codex's sandbox cannot reach, so they run outside it without asking. What each\n"
    + '# may do is for Harness to decide: Settings > Experimental, and an agent gives work to and closes only what it started.\n'
    // Only the launcher's path counts as `harness` by its last part: not a `harness` an agent wrote elsewhere.
    + `host_executable(name="harness", paths=[${JSON.stringify(POSIX)}])\n`
    + `prefix_rule(pattern=["harness", ${verbs}], decision="allow")\n`
    + `prefix_rule(pattern=[${JSON.stringify(NODE)}, ${JSON.stringify(CLI)}, ${verbs}], decision="allow")\n`
    + 'prefix_rule(pattern=["harness", "device", "notify"], decision="allow")\n'
}

it('allows Harness\'s agent commands in a Codex rules file of its own, leaving the person\'s rules alone', async () => {
  const home = join(root, 'codex')
  const own = join(home, 'rules', 'default.rules')
  mkdirSync(join(home, 'rules'), { recursive: true })
  writeFileSync(own, 'prefix_rule(pattern=["git", "push"], decision="allow")\n')
  expect(await installHookSettings('codex', codex.settings, 19473, home)).toBe(true)
  const rules = join(home, 'rules', 'harness.rules')
  // By its full path too, the launcher's or the managed Node's with the CLI's bundle: a Codex lead sent that way,
  // and each send asked to leave the sandbox (2026-10-12).
  expect(readFileSync(rules, 'utf8')).toBe(codexRulesFile())
  expect(statSync(rules).mode & 0o777).toBe(0o600)
  expect(readFileSync(own, 'utf8')).toBe('prefix_rule(pattern=["git", "push"], decision="allow")\n')
  const written = statSync(rules).ino
  expect(await installHookSettings('codex', codex.settings, 19473, home)).toBe(true)
  expect(statSync(rules).ino).toBe(written)
})

it('the Codex rules file goes through a temporary file renamed onto it', async () => {
  const home = join(root, 'codex'), rules = join(home, 'rules', 'harness.rules')
  mkdirSync(join(home, 'rules'), { recursive: true })
  writeFileSync(rules, '# an older release\n', { mode: 0o600 })
  disk.watch = rules
  expect(await installHookSettings('codex', codex.settings, 19473, home)).toBe(true)
  expect(disk.changes).toEqual(['rename'])
  expect(readFileSync(rules, 'utf8')).toBe(codexRulesFile())
})

it('a file at the Codex rules file\'s old temporary name is left alone', async () => {
  const home = join(root, 'codex'), rules = join(home, 'rules', 'harness.rules')
  mkdirSync(join(home, 'rules'), { recursive: true })
  writeFileSync(`${rules}.${process.pid}.tmp`, 'planted')
  expect(await installHookSettings('codex', codex.settings, 19473, home)).toBe(true)
  expect(readFileSync(`${rules}.${process.pid}.tmp`, 'utf8')).toBe('planted')
  expect(readFileSync(rules, 'utf8')).toBe(codexRulesFile())
})

it('rewrites the Codex rules file an earlier release wrote for harness send alone', async () => {
  const home = join(root, 'codex'), rules = join(home, 'rules', 'harness.rules')
  mkdirSync(join(home, 'rules'), { recursive: true })
  writeFileSync(rules, '# Written by Harness: agents in a tab with Agent Messages on reply with harness send. Do not edit.\n'
    + 'prefix_rule(pattern=["harness", "send"], decision="allow")\n', { mode: 0o600 })
  expect(await installHookSettings('codex', codex.settings, 19473, home)).toBe(true)
  expect(readFileSync(rules, 'utf8')).toBe(codexRulesFile())
})

// Windows: an agent there stopped on a permission question nobody at the dial sees, before `harness device notify`
// too (docs/plans/2026-11-22-needs-you-notify-design.md). Agent Messages' block is a POSIX shell line: it stays off.
it('on Windows, allows Harness\'s agent commands in Claude Code by name, and writes no Messages block', async () => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  rmSync(join(env.HARNESS_AGENT_MESSAGES_DIR, 'hook.mjs'), { force: true })
  expect(await installHookSettings('claude', claude.settings, 19473, home, {}, 'win32')).toBe(true)
  const written = JSON.parse(readFileSync(file, 'utf8'))
  const allow: string[] = written.permissions.allow
  expect(allow).toEqual(claudeRules({}, null))
  expect(allow).toEqual(expect.arrayContaining(['Bash(harness device notify:*)', 'Bash(harness ps:*)', 'Bash(harness --help)']))
  expect(allow.filter((rule) => rule.includes(POSIX) || rule.includes(WIN))).toEqual([])
  expect(Object.values(written.hooks as Record<string, HookBlock[]>).flat().filter(isMessagesBlock)).toEqual([])
  expect(existsSync(join(env.HARNESS_AGENT_MESSAGES_DIR, 'hook.mjs'))).toBe(false)
})

// An allow rule names only a file the install wrote: this host holds no harness.exe, and install.ps1 writes no cli\cli.js,
// so the file holds no rule. The log names by its placeholder the file the install should have written, and not the
// bundle, which install.ps1 never writes there: a correct install says nothing.
it('on Windows, writes no Codex rule naming a file install.ps1 did not write, and says which it should have', async () => {
  const home = join(root, 'codex')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  rmSync(join(env.HARNESS_AGENT_MESSAGES_DIR, 'hook.mjs'), { force: true })
  expect(await installHookSettings('codex', codex.settings, 19473, home, {}, 'win32')).toBe(true)
  expect(readFileSync(join(home, 'rules', 'harness.rules'), 'utf8').split('\n').filter((line) => line && !line.startsWith('#'))).toEqual([])
  expect(warn.mock.calls).toEqual([["[hooks] left out Harness's {launcher} allow rules in Codex's rules/harness.rules: not a file the install wrote"]])
  const { hooks } = JSON.parse(readFileSync(join(home, codex.settings.fileName), 'utf8'))
  expect(Object.values(hooks as Record<string, HookBlock[]>).flat().filter(isMessagesBlock)).toEqual([])
  expect(existsSync(join(env.HARNESS_AGENT_MESSAGES_DIR, 'hook.mjs'))).toBe(false)
})

it('on Windows, a second install leaves Claude Code\'s settings.json and Codex\'s harness.rules as they were', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const claudeHome = join(root, 'claude'), codexHome = join(root, 'codex')
  const install = async () => {
    expect(await installHookSettings('claude', claude.settings, 19473, claudeHome, {}, 'win32')).toBe(true)
    expect(await installHookSettings('codex', codex.settings, 19473, codexHome, {}, 'win32')).toBe(true)
    return [readFileSync(join(claudeHome, claude.settings.fileName)), readFileSync(join(codexHome, 'rules', 'harness.rules'))]
  }
  const first = await install()
  expect(await install()).toEqual(first)
})

// There Codex has no Agent Messages block and its allowance is a file of its own: nothing more goes in hooks.json.
it('on Windows, records Codex\'s hooks as reviewed once, with its hooks', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const prepare = vi.spyOn(hookReview, 'prepareReviewed')
  expect(await installHookSettings('codex', codex.settings, 19473, join(root, 'codex'), {}, 'win32')).toBe(true)
  expect(prepare).toHaveBeenCalledTimes(1)
})

it('on Windows, a deny or an ask for harness device notify, or for all of harness device, keeps it out and nothing else', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  for (const permissions of [{ deny: ['Bash(harness device notify:*)'] }, { ask: [`Bash(${WIN} device notify --json:*)`] }, { deny: ['Bash(harness device:*)'] }]) {
    const home = mkdtempSync(join(root, 'claude-')), file = join(home, claude.settings.fileName)
    writeFileSync(file, JSON.stringify({ permissions }))
    expect(await installHookSettings('claude', claude.settings, 19473, home, {}, 'win32')).toBe(true)
    const allow: string[] = JSON.parse(readFileSync(file, 'utf8')).permissions.allow
    expect(allow).toEqual(claudeRules({ commands: true }, null))
    expect(allow).toContain('Bash(harness --help)')
  }
})

// Windows finds a program in any case and without its suffix, and a person names it by any path: a deny in one of
// those spellings is still a deny for Harness's.
it('on Windows, a deny or an ask for harness device notify in another spelling of the program keeps it out', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  for (const permissions of [{ deny: ['Bash(harness.exe device notify:*)'] }, { ask: ['Bash(Harness device notify:*)'] },
    { deny: ['Bash(/c/Users/u/.harness/bin/harness device notify:*)'] }, { deny: ['Bash(C:/Users/u/.harness/bin/HARNESS.EXE device notify:*)'] },
    { ask: ['Bash(C:\\Users\\u\\.harness\\bin\\harness.cmd device notify --json:*)'] }, { deny: ['Bash("C:\\Program Files\\Harness\\harness.exe" device notify:*)'] }]) {
    const home = mkdtempSync(join(root, 'claude-')), file = join(home, claude.settings.fileName)
    writeFileSync(file, JSON.stringify({ permissions }))
    expect(await installHookSettings('claude', claude.settings, 19473, home, {}, 'win32')).toBe(true)
    expect(JSON.parse(readFileSync(file, 'utf8')).permissions.allow).toEqual(claudeRules({ commands: true }, null))
  }
})

it('on Windows, a deny for every command of harness.exe adds no Bash rule', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  mkdirSync(home)
  writeFileSync(file, JSON.stringify({ permissions: { deny: ['Bash(harness.exe:*)'] } }))
  expect(await installHookSettings('claude', claude.settings, 19473, home, {}, 'win32')).toBe(true)
  const allow: string[] = JSON.parse(readFileSync(file, 'utf8')).permissions.allow
  expect(allow).toEqual(claudeRules({ help: true, bash: AGENT_VERBS, commands: true }, null))
  expect(allow.filter((rule) => rule.startsWith('Bash'))).toEqual([])
})

it('a deny or an ask that names the program by another path keeps its allow out', async () => {
  for (const [permissions, kept] of [
    [{ deny: ['Bash(~/.local/bin/harness device notify:*)'] }, claudeRules({ commands: true })],
    [{ ask: ['Bash(/opt/homebrew/bin/harness close:*)'] }, claudeRules({ bash: ['close'] })],
  ] as const) {
    const home = mkdtempSync(join(root, 'claude-')), file = join(home, claude.settings.fileName)
    writeFileSync(file, JSON.stringify({ permissions }))
    expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
    expect(JSON.parse(readFileSync(file, 'utf8')).permissions.allow).toEqual(kept)
  }
})

// Claude Code runs `harness device notify` on Harness's allow when the person's deny names it another way, so a deny
// added after the allow was written wins at the next write as one there before it (the Windows check of #4545).
it.each([
  ['macOS and Linux', undefined, POSIX, [{ deny: ['Bash(harness device notify:*)'] }, { ask: [`Bash(${POSIX} device notify --json:*)`] },
    { deny: ['Bash(~/.local/bin/harness device notify:*)'] }]],
  ['Windows', 'win32', null, [{ deny: ['Bash(harness.exe device notify:*)'] }, { deny: ['Bash(harness device notify:*)'] },
    { ask: ['Bash(C:/Users/u/.harness/bin/harness.exe device notify:*)'] }]],
] as const)('on %s, a deny or an ask added after Harness\'s allow takes its rules out at the next write, and leaves the rest', async (_, platform, launcher, added) => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // The person's own allow for the same command is theirs: only the exact rules Harness writes go.
  const own = ['Bash(npm test:*)', 'Bash(harness device notify --json:*)']
  for (const permissions of added) {
    const home = mkdtempSync(join(root, 'claude-')), file = join(home, claude.settings.fileName)
    writeFileSync(file, JSON.stringify({ permissions: { allow: own } }))
    expect(await installHookSettings('claude', claude.settings, 19473, home, {}, platform)).toBe(true)
    const settings = JSON.parse(readFileSync(file, 'utf8'))
    Object.assign(settings.permissions, permissions)
    writeFileSync(file, JSON.stringify(settings, null, 2) + '\n')
    expect(await installHookSettings('claude', claude.settings, 19473, home, {}, platform)).toBe(true)
    const written = readFileSync(file, 'utf8')
    expect(JSON.parse(written).permissions).toEqual({ allow: [...own, ...claudeRules({ commands: true }, launcher)], ...permissions })
    disk.watch = file
    expect(await installHookSettings('claude', claude.settings, 19473, home, {}, platform)).toBe(true)
    expect(disk.changes).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe(written)
    disk.watch = ''
  }
})

it('names each file as its platform\'s installer puts it: in a rule only where it is a file, for uninstall always', () => {
  expect(installedFiles('darwin')).toEqual(INSTALLED)
  expect(installedFiles('linux')).toEqual(INSTALLED)
  expect(installedFiles('win32')).toEqual({ node: NODE })
  expect(writtenRuleFiles('win32').launcher).toBe(WIN)
  expect(writtenRuleFiles('darwin').launcher).toBe(POSIX)
  // A rule naming a file it is not given is left out, and the rest of its group kept; a group left empty is none.
  expect(harnessRules(['Bash(harness --help)', 'Bash({launcher} --help)'], {})).toEqual([['Bash(harness --help)']])
  expect(harnessRules(['Bash({launcher} --help)', 'Bash({launcher} {verb}:*)'], {})).toEqual([])
})

// install.ps1's paths have backslashes, and a folder may be named with a quote: each written once escaped.
it('writes each path in the Codex rules file as a Starlark string\'s contents', async () => {
  const bin = env.HARNESS_BIN_DIR
  env.HARNESS_BIN_DIR = join(root, 'a\\b"c')
  try {
    mkdirSync(env.HARNESS_BIN_DIR)
    writeFileSync(join(env.HARNESS_BIN_DIR, 'harness'), '', { mode: 0o755 })
    expect(await installHookSettings('codex', codex.settings, 19473, join(root, 'codex'))).toBe(true)
    expect(readFileSync(join(root, 'codex', 'rules', 'harness.rules'), 'utf8').split('\n'))
      .toContain(`host_executable(name="harness", paths=["${root}/a\\\\b\\"c/harness"])`)
  } finally { env.HARNESS_BIN_DIR = bin }
})

it('allows the agent commands where an engine has no inbox, and holds nothing when that fails', async () => {
  const settings = { ...claude.settings, inbox: undefined }
  const home = join(root, 'claude'), file = join(home, settings.fileName)
  expect(await installHookSettings('claude', settings, 19473, home)).toBe(true)
  const written = JSON.parse(readFileSync(file, 'utf8'))
  expect(written.permissions.allow).toEqual(claudeRules())
  expect(written.hooks.PostToolUse).toBeUndefined()
  delete written.permissions
  writeFileSync(file, JSON.stringify(written, null, 2) + '\n')
  // Settings that change shape under it: the allowance is given up with a warning, and the launch goes on.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const inspect = preparations.inspectHookFile
  let calls = 0
  vi.spyOn(preparations, 'inspectHookFile').mockImplementation((path, mode) => {
    const observed = inspect(path, mode)
    // The third look at the settings file (after the native hooks' and their confirmation's) is the allowance's.
    return path === file && ++calls === 3 ? { ...observed, content: JSON.stringify({ hooks: [] }) } : observed
  })
  expect(await installHookSettings('claude', settings, 19473, home)).toBe(true)
  expect(warn.mock.calls.map(call => call[0])).toEqual(["[hooks] could not allow Harness's agent commands in Claude Code's settings.json (the engine asks before each one):"])
})

it('launches Codex when its rules file cannot be written, and says so', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const home = join(root, 'codex'); mkdirSync(home)
  writeFileSync(join(home, 'rules'), 'a file where the folder goes')
  expect(await installHookSettings('codex', codex.settings, 19473, home)).toBe(true)
  expect(warn).toHaveBeenCalledWith("[hooks] could not allow Harness's agent commands in Codex's rules/harness.rules (the engine asks before each one):", expect.stringMatching(/^[A-Za-z_$][\w$]*( [A-Z][A-Z0-9_]+)?$/))
  const blocks: HookBlock[] = JSON.parse(readFileSync(join(home, 'hooks.json'), 'utf8')).hooks.PostToolUse
  expect(blocks.filter(isMessagesBlock).map(block => block.hooks[0].command)).toEqual([messagesCommand(env.HARNESS_AGENT_MESSAGES_DIR)])
})

it.skipIf(process.getuid?.() === 0)('says only the allowance failed when a read-only file already has the hook', async () => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
  const settings = JSON.parse(readFileSync(file, 'utf8')); delete settings.permissions
  writeFileSync(file, JSON.stringify(settings, null, 2) + '\n'); chmodSync(file, 0o444)
  rmSync(join(env.HARNESS_AGENT_MESSAGES_DIR, 'hook.mjs'), { force: true })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    expect(await installHookSettings('claude', claude.settings, 19473, home)).toBe(true)
    expect(warn.mock.calls.map(call => call[0])).toEqual(["[hooks] could not allow Harness's agent commands in Claude Code's settings.json (the engine asks before each one):"])
    expect(existsSync(join(env.HARNESS_AGENT_MESSAGES_DIR, 'hook.mjs'))).toBe(true)
  } finally { chmodSync(file, 0o644) }
})

/** Agent Messages' folder at [dir] while [run] runs: this test's own, so whether hook.mjs is there is up to the test. */
async function withMessagesDir<T>(dir: string, run: () => Promise<T>): Promise<T> {
  const saved = env.HARNESS_AGENT_MESSAGES_DIR
  env.HARNESS_AGENT_MESSAGES_DIR = dir
  try { return await run() } finally { env.HARNESS_AGENT_MESSAGES_DIR = saved }
}

// Codex runs a hook it recorded as reviewed without asking: a block of Harness's names only a script already written,
// in every settings file and review record written. One an earlier install wrote too, whose script has since gone or is
// an earlier release's: at another port every stage writes again, the first with that block in it.
it.each([['claude', 'none'], ['claude', 'missing'], ['claude', 'earlier'], ['codex', 'none'], ['codex', 'missing'], ['codex', 'earlier']] as const)(
  'writes Agent Messages\' script before %s\'s settings or review records name it (an earlier install\'s script: %s)', async (engine, before) => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const settings = engine === 'claude' ? claude.settings : codex.settings
  const home = join(root, engine), dir = join(root, 'messages'), script = join(dir, 'hook.mjs')
  if (before !== 'none') {
    expect(await withMessagesDir(dir, () => installHookSettings(engine, settings, 19473, home))).toBe(true)
    if (before === 'missing') rmSync(script)
    else writeFileSync(script, "// An earlier release's script.\n")
  }
  const names = (path: string, next: string): boolean => path === join(home, settings.fileName)
    ? (JSON.parse(next).hooks?.[settings.inbox!.event] ?? []).some(isMessagesBlock)
    : next.includes(':post_tool_use:')
  const inspect = preparations.inspectHookFile, found: (string | null)[] = []
  vi.spyOn(preparations, 'inspectHookFile').mockImplementation((path, mode) => {
    const observed = inspect(path, mode)
    return { ...observed, replace: async (next, attempt, exclusive) => {
      if (next !== observed.content && names(path, next)) found.push(existsSync(script) ? readFileSync(script, 'utf8') : null)
      return observed.replace(next, attempt, exclusive)
    } }
  })
  expect(await withMessagesDir(dir, () => installHookSettings(engine, settings, 19474, home))).toBe(true)
  expect(new Set(found)).toEqual(new Set([MESSAGES_HOOK_SOURCE]))
})

// Without its script Harness's block would run nothing it can find: it stays out, one an earlier install wrote goes with
// its review record, and the person's blocks and Harness's allowance stay.
it.each([['claude', false], ['claude', true], ['codex', false], ['codex', true]] as const)(
  'leaves Agent Messages\' block out of %s\'s settings while its script cannot be written (installed before: %s)', async (engine, before) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const settings = engine === 'claude' ? claude.settings : codex.settings, event = settings.inbox!.event
    const home = join(root, engine), file = join(home, settings.fileName), dir = join(root, 'messages')
    const theirs = { hooks: [{ type: 'command', command: 'my-own-hook', timeout: 7 }] }
    if (before) {
      expect(await withMessagesDir(dir, () => installHookSettings(engine, settings, 19473, home))).toBe(true)
      const installed = JSON.parse(readFileSync(file, 'utf8'))
      installed.hooks[event].push(theirs)
      writeFileSync(file, JSON.stringify(installed, null, 2) + '\n')
      rmSync(dir, { recursive: true })
      warn.mockClear()
    }
    writeFileSync(dir, 'a file where the folder goes')
    const installed = await withMessagesDir(dir, () => installHookSettings(engine, settings, 19473, home))
    const written = JSON.parse(readFileSync(file, 'utf8'))
    // Codex's notify.mjs block of its own in the same event stays, and is the one recorded there (#5520).
    const notify = engine === 'codex' ? [{ matcher: 'request_user_input_async', hooks: [written.hooks.Stop[0].hooks[0]] }] : []
    const left = [...notify, ...(before ? [theirs] : [])]
    expect(written.hooks[event]).toEqual(left.length ? left : undefined)
    if (engine === 'codex') {
      const keys = Object.keys((parseToml(readFileSync(join(home, codex.settings.reviewed!.fileName), 'utf8')) as { hooks: { state: object } }).hooks.state)
      expect(keys.filter(key => key.includes(':post_tool_use:'))).toEqual([`${realpathSync(file)}:post_tool_use:0:0`])
      expect(keys.some(key => key.includes(':stop:'))).toBe(true)
      expect(readFileSync(join(home, 'rules', 'harness.rules'), 'utf8')).toContain('decision="allow"')
    } else expect(written.permissions.allow).toEqual(claudeRules())
    expect(warn.mock.calls).toEqual([[`[hooks] Agent Messages' hook not installed in ${engine === 'claude' ? "Claude Code's settings.json" : "Codex's hooks.json"} (messages reach its agents once they are idle):`, 'EEXIST']])
    expect(installed).toBe(true)
  })

// The block an earlier install wrote stays where neither its script nor the settings can be written: the log says that,
// not that the allowance failed, which it did not. No review record trusts it any longer: Codex asks before it runs it.
it.skipIf(process.getuid?.() === 0).each(['claude', 'codex'] as const)(
  'says Agent Messages\' block could not be taken out of %s\'s read-only settings while its script cannot be written, and trusts it no longer', async engine => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const settings = engine === 'claude' ? claude.settings : codex.settings
    const home = join(root, engine), file = join(home, settings.fileName), dir = join(root, 'messages')
    const name = engine === 'claude' ? "Claude Code's settings.json" : "Codex's hooks.json"
    expect(await withMessagesDir(dir, () => installHookSettings(engine, settings, 19473, home))).toBe(true)
    const before = readFileSync(file, 'utf8')
    rmSync(dir, { recursive: true })
    writeFileSync(dir, 'a file where the folder goes')
    chmodSync(file, 0o444)
    warn.mockClear()
    try {
      expect(await withMessagesDir(dir, () => installHookSettings(engine, settings, 19473, home))).toBe(true)
      expect(readFileSync(file, 'utf8')).toBe(before)
      expect(warn.mock.calls).toEqual([
        [`[hooks] Agent Messages' hook not installed in ${name} (messages reach its agents once they are idle):`, 'EEXIST'],
        [`[hooks] could not take Agent Messages' hook out of ${name}:`, 'the settings file is read-only'],
      ])
      if (engine === 'codex') {
        const keys = Object.keys((parseToml(readFileSync(join(home, codex.settings.reviewed!.fileName), 'utf8')) as { hooks: { state: object } }).hooks.state)
        // notify.mjs's own PostToolUse block, first, keeps its record; Agent Messages', after it, has none (#5520).
        expect(keys.filter(key => key.includes(':post_tool_use:'))).toEqual([`${realpathSync(file)}:post_tool_use:0:0`])
        expect(keys.some(key => key.includes(':stop:'))).toBe(true)
      }
    } finally { chmodSync(file, 0o644) }
  })

/** Claude Code's contract as a release that declares only [events]: no Agent Messages, no allowance. */
const declaring = (events: typeof claude.settings.events) => ({ ...claude.settings, events, inbox: undefined, allow: undefined })
const oursAt = (port: number) => ({ hooks: [{ type: 'command', command: command(port, 'claude'), timeout: 5 }] })

// Codex caps an Interrupt hook at 3 s and hashes the capped value (facts-codex §1): written with the contract's 5,
// its review record would never match.
it('writes a declared event\'s own timeout in place of the contract\'s, and the contract\'s for the others', async () => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  expect(await installHookSettings('claude', declaring([{ event: 'SessionStart' }, { event: 'Stop', timeout: 3 }]), 19473, home)).toBe(true)
  const { hooks } = JSON.parse(readFileSync(file, 'utf8'))
  expect(hooks).toEqual({ SessionStart: [oursAt(19473)], Stop: [{ hooks: [{ ...oursAt(19473).hooks[0], timeout: 3 }] }] })
  expect(claude.settings.timeout).toBe(5)
})

it('takes Harness\'s block out of an event its engine no longer declares, and leaves the person\'s', async () => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  mkdirSync(home)
  const ours = oursAt(19473), theirs = { matcher: 'auto', hooks: [{ type: 'command', command: 'echo compacting' }] }
  const shared = { matcher: 'mcp', hooks: [...ours.hooks, { type: 'command', command: 'echo asked' }] }
  writeFileSync(file, JSON.stringify({ model: 'opus', hooks: { PreCompact: [ours, theirs], SubagentStop: [ours], Elicitation: [shared], PreToolUse: [theirs] }, statusLine: 'mine' }))
  expect(await installHookSettings('claude', declaring([{ event: 'SessionStart' }]), 19473, home)).toBe(true)
  expect(readFileSync(file, 'utf8')).toBe(JSON.stringify({
    model: 'opus',
    hooks: { PreCompact: [theirs], Elicitation: [{ matcher: 'mcp', hooks: [{ type: 'command', command: 'echo asked' }] }], PreToolUse: [theirs], SessionStart: [ours] },
    statusLine: 'mine',
  }, null, 2) + '\n')
})

it('a second install writes nothing', async () => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  mkdirSync(home)
  writeFileSync(file, JSON.stringify({ hooks: { SubagentStop: [oursAt(19474)] } }))
  expect(await installHookSettings('claude', declaring([{ event: 'SessionStart' }]), 19473, home)).toBe(true)
  const written = readFileSync(file, 'utf8'), before = statSync(file, { bigint: true })
  expect(Object.keys(JSON.parse(written).hooks)).toEqual(['SessionStart'])
  expect(await installHookSettings('claude', declaring([{ event: 'SessionStart' }]), 19473, home)).toBe(true)
  const after = statSync(file, { bigint: true })
  expect(readFileSync(file, 'utf8')).toBe(written)
  expect([after.ino, after.mtimeNs]).toEqual([before.ino, before.mtimeNs])
})

// Codex reads hooks.json with serde_json, which refuses a BOM: Harness's own text after one ran no hooks while Harness
// found them current.
it('writes Codex\'s hooks.json again without the BOM a Windows tool saved before Harness\'s own text', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const home = join(root, 'codex'), file = join(home, codex.settings.fileName)
  expect(await installHookSettings('codex', codex.settings, 19473, home)).toBe(true)
  const written = readFileSync(file, 'utf8')
  writeFileSync(file, `\uFEFF${written}`)
  expect(await installHookSettings('codex', codex.settings, 19473, home)).toBe(true)
  expect(readFileSync(file, 'utf8')).toBe(written)
})

it('leaves Agent Messages\' block where it is', async () => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  mkdirSync(home)
  const messages = { hooks: [{ type: 'command', command: messagesCommand(env.HARNESS_AGENT_MESSAGES_DIR), timeout: 5 }] }
  writeFileSync(file, JSON.stringify({ hooks: { PostToolUse: [messages, oursAt(19473)] } }))
  expect(await installHookSettings('claude', declaring([{ event: 'SessionStart' }]), 19473, home)).toBe(true)
  expect(JSON.parse(readFileSync(file, 'utf8')).hooks.PostToolUse).toEqual([messages])
})

it('leaves an event it does not declare alone when nothing of Harness\'s is in it, whatever its shape', async () => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  mkdirSync(home)
  const odd = [null, 'text', { hooks: 'no' }, { hooks: [null, { command: 5 }] }]
  writeFileSync(file, JSON.stringify({ hooks: { PreCompact: odd, SubagentStop: [oursAt(19473)] } }))
  expect(await installHookSettings('claude', declaring([{ event: 'SessionStart' }]), 19473, home)).toBe(true)
  expect(JSON.parse(readFileSync(file, 'utf8')).hooks).toEqual({ PreCompact: odd, SessionStart: [oursAt(19473)] })
})

it('on Windows, prunes the forms Harness writes there', async () => {
  const home = join(root, 'claude'), file = join(home, claude.settings.fileName)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  expect(await installHookSettings('claude', declaring([{ event: 'SessionStart' }, { event: 'PreCompact' }]), 19473, home, {}, 'win32')).toBe(true)
  const execForm = JSON.parse(readFileSync(file, 'utf8')).hooks.PreCompact[0].hooks[0]
  expect(execForm.command).toBe(managedNodePath())
  expect(execForm.args).toEqual(expect.arrayContaining(['--port', '19473']))
  expect(await installHookSettings('claude', declaring([{ event: 'SessionStart' }]), 19473, home, {}, 'win32')).toBe(true)
  expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).hooks)).toEqual(['SessionStart'])
})

// Codex writes its own notes into config.toml as it starts, a new file renamed onto the old one, while Harness prepares
// the next Codex (#6146).
const codexWrites = (file: string, note: string): void => {
  const before = existsSync(file) ? readFileSync(file, 'utf8') : ''
  writeFileSync(`${file}.codex`, `${before}\n${note}\n`)
  renameSync(`${file}.codex`, file)
}

it('prepares again when a Codex that starts writes config.toml meanwhile, and keeps what it wrote', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const config = join(root, 'config.toml')
  writeFileSync(config, 'model = "one"\n')
  expect(await installHookSettings('codex', codex.settings, 4100, root)).toBe(true)
  const installed = parseToml(readFileSync(config, 'utf8')) as Record<string, any>
  let written = false
  disk.flushing = () => { if (!written) { written = true; codexWrites(config, '[tui.model_availability_nux]\n"gpt" = 1') } }
  expect(await installHookSettings('codex', codex.settings, 4100, root)).toBe(true)
  expect(written).toBe(true)
  expect(parseToml(readFileSync(config, 'utf8'))).toEqual({ ...installed, tui: { model_availability_nux: { gpt: 1 } } })
  expect(error).not.toHaveBeenCalled()
})

it.each(['config.toml', 'hooks.json'])('gives up after three tries when %s changes in each, and names that file', async (name) => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await installHookSettings('codex', codex.settings, 4100, root)).toBe(true)
  const tries = vi.spyOn(preparations, 'runHookPreparation')
  let writes = 0
  disk.flushing = () => { codexWrites(join(root, name), name === 'config.toml' ? `# note ${++writes}` : ' ') }
  expect(await installHookSettings('codex', codex.settings, 4100, root)).toBe(false)
  disk.flushing = undefined
  expect(tries).toHaveBeenCalledTimes(3)
  expect(error).toHaveBeenCalledTimes(1)
  expect(String(error.mock.calls[0][0])).toContain(name)
  expect(String(error.mock.calls[0][0])).not.toContain(name === 'config.toml' ? 'hooks.json' : 'config.toml')
})

const AGAIN = expect.stringMatching(/ hooks prepared again · (config\.toml|hooks\.json|settings\.json) changed · try 2$/)
/** A person's own hook, saved by an editor: added to what the file holds then, a new file renamed onto it. */
const personAdds = (file: string): void => {
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  settings.hooks = { ...settings.hooks, PreCompact: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] }
  writeFileSync(`${file}.editor`, JSON.stringify(settings))
  renameSync(`${file}.editor`, file)
}

// At each wait on the disk there is, with Harness's own block still to write and with it written already.
it.each([
  ['codex', 'config.toml', 'first'], ['codex', 'config.toml', 'installed'], ['codex', 'hooks.json', 'first'], ['codex', 'hooks.json', 'installed'],
  ['claude', 'settings.json', 'first'], ['claude', 'settings.json', 'installed'],
] as const)('%s: a change of %s at any moment ends as one made before it (%s)', async (engine, name, state) => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const home = join(root, engine), file = join(home, name), settings = engine === 'codex' ? codex.settings : claude.settings
  const change = () => name === 'config.toml' ? codexWrites(file, '[tui.model_availability_nux]\n"gpt" = 1') : personAdds(file)
  const install = (confirmed?: (proof: HookPreparationProof) => void) => installHookSettings(engine, settings, 4100, home, { confirmed })
  const fresh = async () => {
    rmSync(home, { recursive: true, force: true }); mkdirSync(home)
    if (engine === 'codex') writeFileSync(join(home, 'config.toml'), 'model = "one"\n')
    if (state === 'installed') expect(await install()).toBe(true)
  }
  const texts = () => Object.fromEntries(readdirSync(home, { recursive: true, encoding: 'utf8' }).filter(each => statSync(join(home, each)).isFile()).sort().map(each => {
    const text = readFileSync(join(home, each), 'utf8')
    return [each, each.endsWith('.toml') ? parseToml(text) : each.endsWith('.json') ? JSON.parse(text) : text]
  }))

  await fresh(); change()
  let flushes = 0
  expect(await install()).toBe(true)
  const expected = texts() // nothing but the settings files: no staged one stays
  await fresh()
  disk.flushing = () => { flushes++ }
  expect(await install()).toBe(true)
  disk.flushing = undefined
  expect(flushes).toBeGreaterThan(1)

  for (let at = 1; at <= flushes; at++) {
    await fresh(); warn.mockClear()
    const proofs: HookPreparationProof[] = []
    let flush = 0
    disk.flushing = () => { if (++flush === at) change() }
    expect(await install(proof => { proofs.push(proof) }), `flush ${at} of ${flushes}`).toBe(true)
    disk.flushing = undefined
    expect(texts(), `flush ${at} of ${flushes}`).toEqual(expected)
    expect(proofs.map(proof => proof.current())).toEqual([true])
    expect(warn.mock.calls).toEqual([[AGAIN]])
  }
  expect(error).not.toHaveBeenCalled()
}, 60_000)

it('refuses a file saved malformed meanwhile at the next try, and leaves it as it was saved', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const file = join(root, claude.settings.fileName), confirmed = vi.fn()
  const tries = vi.spyOn(preparations, 'runHookPreparation')
  let saved = false
  disk.flushing = () => { if (!saved) { saved = true; writeFileSync(file, '{ "hooks": ') } }
  expect(await installHookSettings('claude', claude.settings, 4100, root, { confirmed })).toBe(false)
  expect(tries).toHaveBeenCalledTimes(2)
  expect(readFileSync(file, 'utf8')).toBe('{ "hooks": ')
  expect(confirmed).not.toHaveBeenCalled()
  expect(error).toHaveBeenCalledTimes(1)
  expect(await installHookSettings('claude', claude.settings, 4100, root)).toBe(false)
  expect(tries).toHaveBeenCalledTimes(3) // malformed from the start: one try
})

it.each(['its owner is gone', 'its time is up'] as const)('does not prepare again once %s', async why => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const file = join(root, claude.settings.fileName), confirmed = vi.fn()
  const tries = vi.spyOn(preparations, 'runHookPreparation')
  let current = true
  tries.mockImplementationOnce(async () => {
    if (why === 'its owner is gone') current = false
    throw Object.assign(new preparations.HookPreparationHeld('the settings file changed before publication'), { changed: 'settings.json' })
  })
  expect(await installHookSettings('claude', claude.settings, 4100, root,
    { confirmed, current: () => current, ...(why === 'its time is up' ? { timeoutMs: 1 } : {}) })).toBe(false)
  expect(tries).toHaveBeenCalledTimes(1)
  expect(confirmed).not.toHaveBeenCalled()
  expect(existsSync(file)).toBe(false)
})

it('two starts that share a preparation both go through one change, said once', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  writeFileSync(join(root, 'config.toml'), 'model = "one"\n')
  const proofs: HookPreparationProof[] = [], confirmed = (proof: HookPreparationProof) => { proofs.push(proof) }
  let written = false
  disk.flushing = () => { if (!written) { written = true; codexWrites(join(root, 'config.toml'), '# note') } }
  expect(await Promise.all([1, 2].map(() => installHookSettings('codex', codex.settings, 4100, root, { confirmed })))).toEqual([true, true])
  expect(proofs.map(proof => proof.current())).toEqual([true, true])
  expect(warn.mock.calls).toEqual([[AGAIN]])
  expect(readFileSync(join(root, 'config.toml'), 'utf8')).toContain('# note')
})
