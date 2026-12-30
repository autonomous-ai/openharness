/**
 * The dial plugin's step as `harness uninstall` wires it, in a throwaway home, with `CLAUDE_PATH` and `CODEX_PATH` at
 * scripts that answer as the engines do and record the homes they were pointed at and the folder they ran in: a wrong
 * home here would take the plugin out of the account's own ~/.claude or ~/.codex, and a wrong folder edit the settings
 * of the repository the person is in. The real engines and folders are never touched.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { harnessPath } from '../../config/harnessHome.js'
import { readSetup, writeSetup } from '../../devices/dialSkillFiles.js'
import { recordRunning } from '../../testing/engineRunRecord.js'
import { writeExecutable } from '../../testing/executableFixture.js'

const PLUGIN = 'harness-device@openharness'
const onWindows = process.platform === 'win32'

interface Call { engine: string; args: string; out: boolean; cwd: string; home: string; claude?: string; codex?: string }

/** Both engines: each answers what the step asks and changes what the real one does, in the home it was pointed at. */
const ENGINE = String.raw`
const { appendFileSync, fstatSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const [engine, log] = ENGINE_AND_LOG
const args = process.argv.slice(2).join(' ')
const { HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex } = process.env
appendFileSync(log, JSON.stringify({ engine, args, out: fstatSync(1).isFile(), cwd: process.cwd(), home, claude, codex }) + '\n')
const settings = join(claude ?? join(home, '.claude'), 'settings.json')
const read = () => JSON.parse(readFileSync(settings, 'utf8'))
const change = (edit) => { const now = read(); edit(now); writeFileSync(settings, JSON.stringify(now)) }
const id = 'harness-device@openharness'
if (args === '--version') console.log(engine === 'claude' ? '2.1.332 (Claude Code)' : 'codex-cli 0.172.0')
else if (engine === 'codex') {
  const config = join(codex ?? join(home, '.codex'), 'config.toml')
  const gone = args.startsWith('plugin marketplace remove') ? /\[marketplaces\.openharness\]\n.*\n.*\n/ : /\[plugins\..*\]\n.*\n/
  writeFileSync(config, readFileSync(config, 'utf8').replace(gone, ''))
} else if (args === 'plugin list --json') console.log(JSON.stringify(Object.entries(read().enabledPlugins).map(([id, enabled]) => ({ id, scope: 'user', enabled }))))
else if (args === 'plugin marketplace list --json') console.log(JSON.stringify(Object.entries(read().extraKnownMarketplaces).map(([name, { source }]) => ({ name, ...source }))))
else if (args.startsWith('plugin uninstall')) change((now) => { delete now.enabledPlugins[id] })
else if (args.startsWith('plugin disable')) change((now) => { now.enabledPlugins[id] = false })
else if (args.startsWith('plugin marketplace remove')) change((now) => { delete now.extraKnownMarketplaces.openharness })
`

let home = ''
beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'uninstall-deps-')))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.doUnmock('../engineBin.js')
  vi.resetModules()
  rmSync(home, { recursive: true, force: true })
})

/** [engine]'s script, as the lookup takes it: on Windows npm's own shim, which Harness starts as the program it runs. */
function script(engine: 'claude' | 'codex', log: string): string {
  const source = ENGINE.replace('ENGINE_AND_LOG', () => JSON.stringify([engine, log]))
  if (!onWindows) {
    const file = join(home, engine)
    writeExecutable(file, `#!${process.execPath}\n${source}`)
    return file
  }
  const program = join(home, 'node_modules', '@openai', engine, 'bin', 'codex.js')
  mkdirSync(dirname(program), { recursive: true })
  writeFileSync(program, source)
  const shim = join(home, `${engine}.cmd`)
  writeFileSync(shim, readFileSync(join(import.meta.dirname, '..', 'windows', 'fixtures', 'npm-codex.cmd'), 'utf8').replace('@openai\\codex', () => `@openai\\${engine}`))
  return shim
}

/** The process's environment as this home's, which has both engines' scripts. */
function stubHome(log: string, dataDir: string, claudeHome: string, codexHome: string): void {
  for (const [name, value] of Object.entries({
    HOME: home, USERPROFILE: home, ADAPTER_DATA_DIR: dataDir, CODEX_HOME: codexHome, CLAUDE_PROJECTS_DIR: join(claudeHome, 'projects'),
    CLAUDE_PATH: script('claude', log), CODEX_PATH: script('codex', log),
    // An Orca terminal's, where the command may be typed: not a home of the step's.
    CLAUDE_CONFIG_DIR: join(home, 'terminal'),
    // The system's alone, which hold no engine; on Windows the shim runs the node it finds there too.
    PATH: (onWindows ? [dirname(process.execPath), join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')] : ['/usr/bin', '/bin']).join(delimiter),
  })) vi.stubEnv(name, value)
  expect(homedir()).toBe(home)
}

it.each([false, true])('takes the dial plugin out of this home\'s Claude Code, Codex and Orca account, and reaches no other home (keepData %s)', async (keepData) => {
  const at = (...names: string[]): string => join(home, ...names)
  const [log, dataDir, claudeHome, codexHome, orca] = [at('calls.jsonl'), at('data'), at('.claude'), at('.codex'), at('orca')]
  stubHome(log, dataDir, claudeHome, codexHome)

  // Not recorded as Harness's in the default homes: the marketplace's folder is what says so.
  const folder = harnessPath('claude-marketplace', home)
  for (const dir of [folder, dataDir, join(claudeHome, 'plugins'), codexHome, orca, at('terminal')]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const settings = { enabledPlugins: { [PLUGIN]: true }, extraKnownMarketplaces: { openharness: { source: { source: 'directory', path: folder } } } }
  for (const dir of [claudeHome, orca]) writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings))
  symlinkSync(join(claudeHome, 'plugins'), join(orca, 'plugins'), 'junction')
  writeFileSync(join(codexHome, 'config.toml'), `[plugins."${PLUGIN}"]\nenabled = true\n[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(folder)}\n`)
  expect(writeSetup(dataDir, { dial: true, homes: { claude: [], codex: [] }, pluginHomes: [orca] })).toBeUndefined()

  // config/env.ts reads its folders as it loads: again, in this home. A copy of engineBin too, which counts the lookup
  // that reads the login shell's PATH (it starts no shell in a test).
  vi.resetModules()
  let lookups = 0
  vi.doMock('../engineBin.js', async (original) => {
    const actual = await original<typeof import('../engineBin.js')>()
    return { ...actual, agentCommandOwnershipSnapshotAsync: () => { lookups++; return actual.agentCommandOwnershipSnapshotAsync() } }
  })
  const { uninstallDeps } = await import('./deps.js')
  const tildify = (path: string): string => path.replace(home, '~').replaceAll(sep, '/')
  let started = 0
  const removal = await (await uninstallDeps({ tildify, ask: async () => 'n' })).removeDialPlugin(keepData, () => { started++ })

  expect(started).toBe(1)
  expect(removal.problems).toEqual([])
  expect(removal.done).toEqual([
    'turned the Harness Device plugin off in ~/orca',
    'removed the Harness Device plugin from Claude Code', "removed Harness's plugin marketplace from Claude Code",
    'removed the Harness Device plugin from Codex', "removed Harness's plugin marketplace from Codex",
  ])
  expect(JSON.parse(readFileSync(join(claudeHome, 'settings.json'), 'utf8'))).toEqual({ enabledPlugins: {}, extraKnownMarketplaces: {} })
  expect(JSON.parse(readFileSync(join(orca, 'settings.json'), 'utf8'))).toEqual({ ...settings, enabledPlugins: { [PLUGIN]: false } })
  expect(readFileSync(join(codexHome, 'config.toml'), 'utf8')).toBe('')
  expect(readSetup(dataDir).pluginHomes).toEqual([])

  const calls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Call)
  const pointedAt = (engine: string, home: (call: Call) => string | undefined) => new Set(calls.filter((call) => call.engine === engine).map(home))
  expect(pointedAt('claude', (call) => call.claude ?? join(call.home, '.claude'))).toEqual(new Set([orca, claudeHome]))
  expect(pointedAt('codex', ({ codex }) => codex)).toEqual(new Set([codexHome]))
  // Each in the home it was pointed at: `claude plugin marketplace remove` edits the project settings of where it runs.
  expect(calls.map(({ cwd }) => cwd)).toEqual(calls.map(({ engine, home: own, claude, codex }) => engine === 'codex' ? codex : claude ?? join(own, '.claude')))
  // Each is run to its own end, its output in a file (lib/engineCommand.ts): the marketplaces' commands too.
  expect(calls.filter(({ out }) => !out).map(({ engine, args }) => `${engine} ${args}`)).toEqual([])
  // Each engine is looked for as the devices do to set it up, and once, whatever the homes. Windows has no login shell.
  expect(lookups).toBe(onWindows ? 0 : 2)
  const account = userInfo().homedir
  const theirs = [account, join(account, '.claude'), join(account, '.codex')].map((path) => {
    try { return realpathSync.native(path) } catch { return path }
  })
  for (const { home: own, claude, codex } of calls) {
    for (const path of [own, claude, codex]) {
      if (path === undefined) continue
      const real = realpathSync.native(path)
      expect(real === home || real.startsWith(home + sep), path).toBe(true)
      expect(theirs).not.toContain(real)
    }
  }
})

it('asks the record in its own data folder: whose turn an engine\'s is before its first home, and what runs, of commands alone', async () => {
  const [log, dataDir, claudeHome, codexHome] = ['calls.jsonl', 'data', '.claude', '.codex'].map((name) => join(home, name))
  for (const dir of [dataDir, claudeHome, codexHome]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  stubHome(log, dataDir, claudeHome, codexHome)
  const config = `[plugins."${PLUGIN}"]\nenabled = true\n[marketplaces.openharness]\nsource_type = "local"\nsource = ${JSON.stringify(harnessPath('claude-marketplace', home))}\n`
  writeFileSync(join(codexHome, 'config.toml'), config)
  const record = join(dataDir, 'engine-runs.json')
  // Begun now: deps.ts's own copy of the record reads Windows' process table, where this process has run less than a minute.
  const undo = [recordRunning(dataDir, { engine: 'codex', words: 'plugin add', minutes: 0 })]
  try {
    // Another kind's, which another CLI can have written.
    const entries = JSON.parse(readFileSync(record, 'utf8')) as Array<Record<string, unknown>>
    writeFileSync(record, JSON.stringify([...entries, { ...entries[0], id: '0'.repeat(36), kind: 'read', engine: 'claude', words: 'another kind' }]))
    vi.resetModules()
    const { uninstallDeps } = await import('./deps.js')
    const deps = await uninstallDeps({ tildify: (path) => path.replace(home, '~').replaceAll(sep, '/'), ask: async () => 'n' })
    let started = 0
    const removal = await deps.removeDialPlugin(true, () => { started++ })
    expect(started).toBe(1)
    expect(removal).toEqual({
      done: [], notes: [], running: true,
      problems: [`\`codex plugin add\` is still running: let it end, then run \`codex plugin remove ${PLUGIN}\` if the Harness Device plugin is still there in ~/.codex`],
    })
    expect(existsSync(log)).toBe(false)
    expect(readFileSync(join(codexHome, 'config.toml'), 'utf8')).toBe(config)
    // Before its time is up too.
    undo.push(recordRunning(dataDir, { engine: 'claude', words: 'mcp list', minutes: 0, inTime: true }))
    expect(await deps.runningCommands()).toMatchObject([{ engine: 'codex', words: 'plugin add', left: true }, { engine: 'claude', words: 'mcp list', left: false }])
  } finally {
    for (const each of undo) each()
  }
})

it('takes Muse Code\'s hooks out with the others, and says nothing of Muse where it has none', async () => {
  const at = (...names: string[]): string => join(home, ...names)
  stubHome(at('calls.jsonl'), at('data'), at('.claude'), at('.codex'))
  vi.stubEnv('XDG_CONFIG_HOME', at('.config'))
  const settings = at('.config', 'muse', 'settings.json')
  const own = '{\r\n  "schema_version": 1,\r\n  "theme": "dark"\r\n}\r\n'
  mkdirSync(dirname(settings), { recursive: true })
  writeFileSync(settings, own)
  // The daemon's own folder, there before any hook of its is: on Windows a file in it holds the line's arguments.
  mkdirSync(at('data'), { recursive: true })
  vi.resetModules()
  const { uninstallDeps } = await import('./deps.js')
  const { installMuseHooks } = await import('../../devices/museHooks.js')
  const tildify = (path: string): string => path.replace(home, '~').replaceAll(sep, '/')
  const removed = async () => (await (await uninstallDeps({ tildify, ask: async () => 'n' })).removeHooks()).filter(({ file }) => file.includes('muse'))
  expect(await removed()).toEqual([])
  expect(await installMuseHooks(8765)).toBe(true)
  expect(await removed()).toEqual([expect.objectContaining({ file: settings, removed: 5 })])
  expect(readFileSync(settings, 'utf8')).toBe(own)
})
