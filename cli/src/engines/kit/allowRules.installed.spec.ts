/**
 * Every path an engine's allow rule names is a file the install wrote.
 *
 * Each case lays out a throwaway home as its platform's installer writes it (scripts/install.sh; for install.ps1,
 * lib/windows/installLayout.ts), loads the daemon's modules against that home as a process started there would, writes
 * every engine's allow rules with the installer the daemon runs, and checks every absolute path in them against the
 * layout. The expected paths are the layout's, never the daemon's own resolution of them.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, sep, win32 } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HookSettings } from '../facets/hooks.js'

type Platform = 'darwin' | 'linux' | 'win32'

/** What an install wrote: the paths a rule may name, and every file it laid down. */
interface Install { launcher: string; node: string; cli: string; runtime: string; files: string[] }

interface Written {
  /** Each engine's allow rules as written: Claude Code's list, Codex's rules file without its comments. */
  rules: Record<string, string[]>
  /** Every absolute path the rules name, each once, sorted. */
  named: string[]
  /** What the install logged and warned. */
  lines: string[]
}

const PORT = 19473
/** Every variable that would put a folder in place of the installer's (config/env.ts): the defaults instead. */
const OVERRIDES = ['ADAPTER_CLI_DIR', 'ADAPTER_RUNTIME_DIR', 'HARNESS_BIN_DIR', 'HARNESS_AGENT_MESSAGES_DIR', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'CODEX_HOME']
/** A Windows host holds Windows' launcher path; a POSIX one cannot, since that path is spelled with backslashes. */
const WINDOWS_HOST = sep === '\\'

let root = ''
const saved: Record<string, string | undefined> = {}
const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

afterEach(() => {
  vi.restoreAllMocks()
  Object.defineProperty(process, 'platform', hostPlatform)
  for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value
  if (root) rmSync(root, { recursive: true, force: true })
  root = ''
})

const write = (file: string, text: string, mode?: number): string => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  if (mode !== undefined) chmodSync(file, mode)
  return file
}

/**
 * [platform]'s install in [home], as its installer lays it down. install.sh: the launcher in ~/.local/bin, cli.js,
 * notify.mjs and package.json in the data root's cli folder, the managed Node under the state root's runtime folder and
 * current-node naming it; on a fresh Linux the XDG roots, the data root marked. install.ps1: harness.exe and
 * harness-launch.exe in ~\.harness\bin, the bundle in cli\<version>\ with cli\current naming it and the stable
 * cli\notify.mjs, node.exe under runtime\ and current-node naming it, each pointer one line ending in CRLF.
 */
function install(platform: Platform, home: string, { launcher = true, currentNode = true } = {}): Install {
  const files: string[] = []
  const lay = (file: string, text = '', mode?: number): string => { files.push(write(file, text, mode)); return file }
  if (platform === 'win32') {
    const top = join(home, '.harness')
    const runtime = join(top, 'runtime')
    const node = lay(join(runtime, 'node-v24.11.0-win-x64', 'node.exe'), 'MZ', 0o755)
    if (currentNode) lay(join(runtime, 'current-node'), `${node}\r\n`)
    const cli = lay(join(top, 'cli', '0.5.0', 'cli.js'))
    lay(join(top, 'cli', '0.5.0', 'notify.mjs'))
    lay(join(top, 'cli', '0.5.0', 'package.json'), '{"type":"module"}\n')
    lay(join(top, 'cli', 'current'), '0.5.0\r\n')
    lay(join(top, 'cli', 'notify.mjs'))
    lay(join(top, 'bin', 'harness-launch.exe'), 'MZ')
    const command = join(top, 'bin', 'harness.exe')
    if (launcher) lay(command, 'MZ')
    return { launcher: command, node, cli, runtime, files }
  }
  const data = platform === 'linux' ? join(home, '.local', 'share', 'harness') : join(home, '.harness')
  const state = platform === 'linux' ? join(home, '.local', 'state', 'harness') : join(home, '.harness')
  if (platform === 'linux') lay(join(data, '.harness-root'), '1\n', 0o600)
  const runtime = join(state, 'runtime')
  const node = lay(join(runtime, `node-v24.11.0-${platform}-x64`, 'bin', 'node'), '#!/bin/sh\n', 0o755)
  if (currentNode) lay(join(runtime, 'current-node'), `${node}\n`, 0o600)
  const cli = lay(join(data, 'cli', 'cli.js'))
  lay(join(data, 'cli', 'notify.mjs'))
  lay(join(data, 'cli', 'package.json'), '{"type":"module"}\n')
  const command = join(home, '.local', 'bin', 'harness')
  if (launcher) lay(command, '#!/bin/sh\n', 0o755)
  return { launcher: command, node, cli, runtime, files }
}

/** Each absolute path [rule] names: a Starlark string's contents (Codex), or the program a `Bash(…)` rule runs (Claude Code). */
const pathsIn = (rule: string): string[] => [...[...rule.matchAll(/"(?:[^"\\]|\\.)*"/g)].map(([text]) => JSON.parse(text) as string),
  ...(/^Bash\((\S+)/.exec(rule)?.slice(1) ?? [])].filter((word) => posix.isAbsolute(word) || win32.isAbsolute(word))

/**
 * Every engine's allow rules, written by the daemon's installer for [platform] in a home [lay] lays out. The modules load
 * again, as a process started in that home loads them (config/env.ts resolves its folders once), with [variables] of
 * the home set.
 */
async function written(platform: Platform, lay: (home: string) => Install, variables: (home: string) => Record<string, string> = () => ({})):
  Promise<Written & { install: Install }> {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'allow-rules-')))
  const home = join(root, 'home')
  const set = variables(home)
  for (const name of ['HOME', 'USERPROFILE', ...OVERRIDES, ...Object.keys(set)]) if (!(name in saved)) saved[name] = process.env[name]
  process.env.HOME = process.env.USERPROFILE = home
  for (const name of OVERRIDES) delete process.env[name]
  Object.assign(process.env, set)
  // Linux decides its roots by the XDG rule (config/harnessHome.ts); the other two keep everything in ~/.harness, which
  // the layout makes, so a POSIX host of either kind finds it there.
  if (platform === 'linux') Object.defineProperty(process, 'platform', { ...hostPlatform, value: 'linux' })
  const installed = lay(home)
  vi.resetModules()
  const { installHookSettings } = await import('./hookSettings.js')
  const { hookContracts } = await import('../hooks.js')
  const lines: string[] = []
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) })
  const rules: Record<string, string[]> = {}
  for (const [engine, { settings }] of Object.entries(hookContracts) as Array<[keyof typeof hookContracts, { settings: HookSettings }]>) {
    const { allow } = settings
    if (!allow) continue
    const at = join(root, 'engines', engine)
    expect(await installHookSettings(engine, settings, PORT, at, {}, platform)).toBe(true)
    rules[engine] = 'list' in allow
      ? (JSON.parse(readFileSync(join(at, settings.fileName), 'utf8')) as Record<string, Record<string, string[]>>)[allow.list[0]]?.[allow.list[1]] ?? []
      : readFileSync(join(at, allow.fileName), 'utf8').split('\n').filter((line) => line && !line.startsWith('#'))
  }
  const named = [...new Set(Object.values(rules).flat().flatMap(pathsIn))].sort()
  return { rules, named, lines, install: installed }
}

/** The paths [named] holds that the install did not write. */
const notInstalled = (named: string[], { files }: Install): string[] => named.filter((path) => !files.includes(path))
const leftOut = (lines: string[]): string[] => lines.filter((line) => line.includes('left out'))

describe.each(['darwin', 'linux'] as const)('%s', (platform) => {
  it('an install as install.sh writes it: the launcher, the managed Node and cli.js, each a file the install wrote', async () => {
    const { rules, named, lines, install: done } = await written(platform, (home) => install(platform, home))
    expect(notInstalled(named, done)).toEqual([])
    expect(named).toEqual([done.launcher, done.node, done.cli].sort())
    // Codex counts `harness` by name only with the launcher's host_executable beside it (codex/hookContract.ts).
    expect(rules.codex).toContain(`host_executable(name="harness", paths=[${JSON.stringify(done.launcher)}])`)
    expect(rules.codex.some((rule) => rule.startsWith('prefix_rule(pattern=["harness", ['))).toBe(true)
    expect(leftOut(lines)).toEqual([])
  }, 30_000)

  it('no current-node: no rule names a Node, never the one the daemon runs on', async () => {
    const { rules, named, lines, install: done } = await written(platform, (home) => install(platform, home, { currentNode: false }))
    expect(notInstalled(named, done)).toEqual([])
    expect(named).not.toContain(process.execPath)
    // Codex names cli.js only after the Node, in one rule, which goes with it.
    expect(named).toEqual([done.launcher])
    expect(rules.codex.some((rule) => rule.startsWith('host_executable('))).toBe(true)
    expect(leftOut(lines)).toEqual(["[hooks] left out Harness's {node} allow rules in Codex's rules/harness.rules: not a file the install wrote"])
  }, 30_000)

  it('a current-node naming a file outside the runtime folder names no Node', async () => {
    const { named, install: done } = await written(platform, (home) => {
      const laid = install(platform, home, { currentNode: false })
      // A file the install did not write, outside the runtime folder.
      write(join(laid.runtime, '..', 'node'), '#!/bin/sh\n', 0o755)
      write(join(laid.runtime, 'current-node'), `${laid.runtime}${sep}..${sep}node\n`)
      return laid
    })
    expect(notInstalled(named, done)).toEqual([])
    expect(named).toEqual([done.launcher])
  }, 30_000)

  it('an ADAPTER_CLI_DIR the installer never wrote names no cli.js', async () => {
    const { named, lines, install: done } = await written(platform, (home) => {
      const laid = install(platform, home)
      mkdirSync(join(dirname(home), 'elsewhere'))
      return laid
    }, (home) => ({ ADAPTER_CLI_DIR: join(dirname(home), 'elsewhere') }))
    expect(notInstalled(named, done)).toEqual([])
    expect(named).toEqual([done.launcher])
    expect(leftOut(lines)).toEqual(["[hooks] left out Harness's {cli} allow rules in Codex's rules/harness.rules: not a file the install wrote"])
  }, 30_000)

  it('no launcher: Codex gets neither its host_executable nor a rule naming harness, and Claude Code keeps its rules by name', async () => {
    const { rules, named, lines, install: done } = await written(platform, (home) => install(platform, home, { launcher: false }))
    expect(notInstalled(named, done)).toEqual([])
    expect(named).toEqual([done.node, done.cli].sort())
    // Codex's rules by name go with the launcher's host_executable (codex/hookContract.ts).
    expect(rules.codex.filter((rule) => rule.startsWith('host_executable(') || rule.includes('"harness"'))).toEqual([])
    expect(rules.codex).toHaveLength(1)
    expect(rules.codex[0]!.startsWith(`prefix_rule(pattern=[${JSON.stringify(done.node)}, ${JSON.stringify(done.cli)}, [`)).toBe(true)
    // Claude Code matches the command's text, so `harness ps` by name stays allowed.
    expect(rules.claude).toEqual(expect.arrayContaining(['Bash(harness --help)', 'Bash(harness ps:*)', 'Bash(harness device notify:*)']))
    expect(rules.claude.filter((rule) => rule.includes(done.launcher))).toEqual([])
    expect(leftOut(lines)).toEqual([
      "[hooks] left out Harness's {launcher} allow rules in Claude Code's settings.json: not a file the install wrote",
      "[hooks] left out Harness's {launcher} allow rules in Codex's rules/harness.rules: not a file the install wrote",
    ])
  }, 30_000)
})

describe('win32', () => {
  it('an install as install.ps1 writes it: no rule names a cli.js beside the version folders, nor any other file it did not write', async () => {
    const { rules, named, lines, install: done } = await written('win32', (home) => install('win32', home))
    expect(notInstalled(named, done)).toEqual([])
    // Nothing said of the bundle, which install.ps1 never writes there; of the launcher only where this host cannot hold it.
    expect(leftOut(lines)).toEqual(WINDOWS_HOST ? [] : [
      "[hooks] left out Harness's {launcher} allow rules in Claude Code's settings.json: not a file the install wrote",
      "[hooks] left out Harness's {launcher} allow rules in Codex's rules/harness.rules: not a file the install wrote",
    ])
    // install.ps1 writes no cli\cli.js, so Codex's `{node} {cli}` rule is not written; the launcher is named where this
    // host can hold its path.
    expect(named).toEqual(WINDOWS_HOST ? [done.launcher] : [])
    expect(rules.codex.filter((rule) => rule.includes('cli.js'))).toEqual([])
    expect(rules.claude).toEqual(expect.arrayContaining(['Bash(harness --help)', 'Bash(harness ps:*)', 'Bash(harness device notify:*)']))
  }, 30_000)
})
