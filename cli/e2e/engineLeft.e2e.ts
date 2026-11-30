/**
 * A `codex plugin add` that did not end in time, left running, and the built CLI beside it
 * (docs/plans/2026-11-30-plugin-no-kill-design.md): it is never ended, it is listed and said, and no other plugin command
 * of Codex starts, from the command or from a daemon with a fake dial on the desk, its restart included. Claude Code's go
 * on. `harness uninstall` names it before the data folder goes, and takes the rest.
 *
 * Codex is a fake of this file's own, which notes each call and each signal that reaches it. The spec starts the command
 * itself, through the shared runner (lib/engineCommand.ts) on the daemon's data folder, and leaves it after 300 ms.
 */
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { MIN_CODEX } from '../src/devices/codexPlugin.js'
import { DIAL_PLUGIN_ID, DIAL_SKILL } from '../src/devices/dialSkill.js'
import { engineRunner } from '../src/lib/engineCommand.js'
import { outputFolder } from '../src/lib/engineRuns.js'
import { writeExecutable } from '../src/testing/executableFixture.js'
import { VERSION } from '../src/version.js'
import { CLI_ROOT, IsolatedDaemon, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import { fileBundle } from './harness/fileBundle.js'

// From the sources the CLI carries no plugin to set up.
const bundle = fileBundle()

const ADD = ['plugin', 'add', DIAL_PLUGIN_ID, 'wait']
const LINE = 'Codex has been working (plugin add) for 1 minute. Try again in a minute.\n'
/** LINE, however long the daemon's start and attach took. */
const ANY_MINUTES = /^Codex has been working \(plugin add\) for (1 minute|\d minutes)\. Try again in a minute\.\n$/
const INSTALL = `plugin install ${DIAL_PLUGIN_ID} --scope user`
const BUSY = '[device] codex plugin · codex · failed · busy'

const FAKE_CODEX = String.raw`
const { appendFileSync, existsSync } = require('node:fs')
const at = (name) => FOLDER + '/' + name
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGPIPE']) process.on(signal, () => appendFileSync(at('signals'), signal + '\n'))
const args = process.argv.slice(2)
appendFileSync(at('calls'), args.join(' ') + '\n')
if (args.includes('--version')) process.stdout.write('codex-cli VERSION\n')
else if (args.at(-1) !== 'wait') process.exitCode = 1
else {
  // Its folder gone, or too long after any test's time: it ends by itself, whatever became of the test.
  const giveUp = Date.now() + 600000
  const timer = setInterval(() => {
    if (!existsSync(FOLDER) || Date.now() > giveUp) process.exit(1)
    if (!existsSync(at('go'))) return
    clearInterval(timer)
    appendFileSync(at('ended'), 'by itself')
  }, 20)
}
`

const read = (file: string): string | null => existsSync(file) ? readFileSync(file, 'utf8') : null
const lines = (file: string): string[] => read(file)?.split('\n').filter(Boolean) ?? []
const json = (file: string): any => JSON.parse(readFileSync(file, 'utf8'))

/** One command of the fake Codex, left running. */
interface Left {
  pid: number
  /** Where the runner keeps its output. */
  output: string
  /** Every call the fake took, from anyone. */
  calls(): string[]
  /** Those of its plugin commands: a daemon also asks any Codex its version and its usage. */
  pluginCalls(): string[]
  /** Not over, and nothing reached it. */
  untouched(): boolean
  /** Lets it go, and waits until it has ended by itself. */
  end(): Promise<void>
  cleanup(): Promise<void>
}

describe('a command of Codex that was left running', () => {
  let daemon: IsolatedDaemon | undefined
  let desk: Desk | undefined
  let left: Left | undefined
  /** The masters a service ran, stopped at the test's end whatever happened. */
  const masters = new Set<number>()
  afterEach(async () => {
    await left?.cleanup()
    left = undefined
    for (const pid of masters) if (IsolatedDaemon.alive(pid)) process.kill(pid, 'SIGTERM')
    await until('the masters to go', () => [...masters].every((pid) => !IsolatedDaemon.alive(pid)), 10_000).catch(() => {
      for (const pid of masters) if (IsolatedDaemon.alive(pid)) process.kill(pid, 'SIGKILL')
    })
    masters.clear()
    await desk?.close()
    await daemon?.close()
    daemon = undefined
    desk = undefined
  })

  async function leave(d: IsolatedDaemon): Promise<Left> {
    const folder = join(d.root, 'fake-codex'), at = (name: string): string => join(folder, name)
    mkdirSync(folder)
    writeExecutable(d.env.CODEX_PATH!, `#!${process.execPath}\n${FAKE_CODEX.replaceAll('FOLDER', () => JSON.stringify(folder)).replace('VERSION', MIN_CODEX)}`)
    const run = engineRunner({ engine: 'codex', bin: d.env.CODEX_PATH!, env: d.env, dataDir: d.dataDir, maxBytes: 1024 * 1024 })
    const answer = await run(ADD, 300)
    expect(answer).toMatchObject({ code: null, timedOut: true, running: { engine: 'codex', words: 'plugin add', left: true } })
    const pid = answer.running!.pid!
    const ended = (): Promise<unknown> => until('the fake Codex to end', () => !IsolatedDaemon.alive(pid), 10_000, 20)
    const [{ id }] = json(join(d.dataDir, 'engine-runs.json'))
    left = {
      pid,
      output: outputFolder(d.dataDir, id),
      calls: () => lines(at('calls')),
      pluginCalls: () => lines(at('calls')).filter((call) => call.startsWith('plugin ')),
      untouched: () => IsolatedDaemon.alive(pid) && read(at('ended')) === null && read(at('signals')) === null,
      async end() {
        writeFileSync(at('go'), '')
        await ended()
        expect([read(at('ended')), read(at('signals'))]).toEqual(['by itself', null])
      },
      async cleanup() {
        // Never one that noted its end: its pid may be another process's by now.
        if (read(at('ended')) !== null) return
        writeFileSync(at('go'), '')
        await ended().catch(() => process.kill(pid, 'SIGKILL'))
      },
    }
    // A slow computer may have left it before it ran its first line.
    await until('the fake Codex to note its call', () => left!.calls().length > 0, 20_000, 20)
    return left
  }

  /** A command run to its end, with [env] alone. */
  async function command(d: IsolatedDaemon, node: string, argv: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string; err: string }> {
    const child = spawn(node, argv, { cwd: d.root, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
    return { code, out, err }
  }

  it('is listed and said, and Codex starts no other: from the command, a daemon with a dial, and its restart', async () => {
    const d = daemon = await IsolatedDaemon.create({ scriptPath: bundle.path, env: { CABLE_DISABLE: 'false' }, claudeVersion: '2.1.287' })
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })
    const device = (words: string[], env: Record<string, string> = {}) => command(d, process.execPath, [bundle.path, 'device', ...words], { ...d.env, ...env })
    const status = async (): Promise<any> => JSON.parse((await device(['codex', 'status', '--json'])).out)
    const removed = (): unknown => json(join(d.dataDir, 'dial-skill.json')).removed?.codex

    const codex = await leave(d)
    const LEFT = ADD.join(' ')
    expect(await status()).toMatchObject({ installed: true, running: [{ command: 'plugin add', pid: codex.pid, minutes: 1 }] })

    // No daemon runs yet: every call of the fake is a command's.
    const busy = { code: 1, out: '', err: LINE, started: [LEFT] }
    const said = async (verb: string, env: Record<string, string> = {}) => ({ ...await device(['codex', verb], env), started: codex.calls() })
    const other = { CODEX_HOME: join(d.env.HOME!, 'codex-other') }
    expect(await said('enable')).toEqual(busy)
    expect(await said('disable')).toEqual(busy)
    expect(removed()).toBe(true)
    expect(await said('enable', other)).toEqual(busy)
    expect(await said('disable', other)).toEqual(busy)
    // Its mark cleared, so that the daemon has Codex to set up.
    expect(await said('enable')).toEqual(busy)
    expect(removed()).not.toBe(true)

    const file = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = file
    writeFileSync(file, '[]')
    const theDesk = desk = new Desk(file)
    const busyCounts = (): number => d.log().split('\n').filter((line) => line.includes(BUSY)).length
    const claudeCalls = (): string[] => lines(join(d.root, 'claude-plugin-calls'))
    /** The daemon started, a dial plugged in, and Codex counted busy by the pass that its attach makes. */
    const attached = async (): Promise<void> => {
      const before = busyCounts()
      await d.start()
      const dial = await theDesk.plug('E2E-A', 'e2:e0:00:00:00:0a')
      await dial.next((m) => m.t === 'agents.end', 45_000, 'the first list')
      await until('Codex counted busy', () => busyCounts() > before, 45_000, 100)
      expect(codex.pluginCalls()).toEqual([LEFT])
    }
    await attached()
    // Claude Code's turn is its own: it is set up beside Codex's.
    await until('Claude Code\'s plugin recorded', () => json(join(d.dataDir, 'dial-setup.json')).plugin === VERSION, 45_000, 100)
    expect(claudeCalls()).toContain(INSTALL)

    await theDesk.unplug('E2E-A')
    await d.stop()
    expect(codex.untouched()).toBe(true)
    await attached()
    expect((await status()).running).toEqual([{ command: 'plugin add', pid: codex.pid, minutes: expect.any(Number) }])
    expect(await device(['codex', 'enable'])).toEqual({ code: 1, out: '', err: expect.stringMatching(ANY_MINUTES) })
    expect(codex.pluginCalls()).toEqual([LEFT])
    const claudeBefore = claudeCalls().length
    expect(await device(['claude', 'enable'], { CLAUDE_CONFIG_DIR: dirname(d.env.CLAUDE_PROJECTS_DIR!) })).toMatchObject({ code: 0, err: '' })
    expect(claudeCalls().length).toBeGreaterThan(claudeBefore)

    expect(codex.untouched()).toBe(true)
    await codex.end()
    expect(await status()).not.toHaveProperty('running')
  }, 300_000)

  it('is named by harness uninstall before the data folder goes, which takes the rest and leaves it running', async () => {
    const d = daemon = await IsolatedDaemon.create()
    const home = d.env.HOME!, harness = join(home, '.harness'), cliDir = join(harness, 'cli'), bin = join(home, '.local', 'bin')
    // Where an install has it, so that the uninstall takes the record.
    d.env.ADAPTER_DATA_DIR = join(cliDir, 'data')
    mkdirSync(d.dataDir, { recursive: true })
    // As the installer leaves them, as cli.e2e.ts does: the bundle, the managed Node (the run's, behind a link) and the launcher.
    const cli = join(cliDir, 'cli.js'), node = join(d.env.ADAPTER_RUNTIME_DIR!, 'node-e2e', 'bin', 'node')
    copyFileSync(bundle.path, cli)
    copyFileSync(join(dirname(bundle.path), 'notify.mjs'), join(cliDir, 'notify.mjs'))
    mkdirSync(dirname(node), { recursive: true })
    symlinkSync(process.env.E2E_NODE_PATH!, node)
    writeFileSync(join(d.env.ADAPTER_RUNTIME_DIR!, 'current-node'), `${node}\n`)
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'harness'), `#!/bin/sh\nexec '${node}' '${cli}' "$@"\n`, { mode: 0o755 })
    // The service managers are fakes, first on PATH: the real ones are never run.
    const fakes = join(d.root, 'platform-bin'), fake = pathToFileURL(join(CLI_ROOT, 'e2e', 'harness', 'fakePlatform.mjs')).href
    mkdirSync(fakes)
    for (const name of ['launchctl', 'systemctl', 'loginctl']) {
      writeFileSync(join(fakes, name), `#!${process.execPath}\nimport(${JSON.stringify(fake)}).then((m) => m.run(${JSON.stringify(name)}))\n`, { mode: 0o755 })
    }
    const env: NodeJS.ProcessEnv = {
      ...(await d.shellEnv()), PATH: `${fakes}:${d.env.PATH}`, XDG_CONFIG_HOME: join(home, '.config'), HARNESSD_TEST_PLATFORM: 'systemd',
    }
    writeFileSync(join(fakes, 'config.json'), JSON.stringify({ mode: 'platform', baseEnv: env }))
    const run = (...words: string[]) => command(d, node, [cli, ...words], env)

    const codex = await leave(d)
    expect(await run('service', 'install')).toMatchObject({ code: 0 })
    const master = Number(read(join(d.dataDir, 'adapter.pid')))
    expect(IsolatedDaemon.alive(master)).toBe(true)
    masters.add(master)
    // Something of Harness's in Codex: its skill. The plugin's turn is the left command's.
    expect(await run('device', 'codex', 'enable')).toEqual({ code: 1, out: '', err: LINE })
    const skill = join(d.env.CODEX_HOME!, 'skills', 'dial', 'SKILL.md')
    expect(read(skill)).toBe(DIAL_SKILL)

    const { code, out, err } = await run('uninstall', '--yes')
    expect(code, `${out}\n${err}`).toBe(1)
    expect(err).toContain('Harness is uninstalled, except:')
    expect(err).toContain(`\`codex plugin add\` is still running: let it end, then run \`codex plugin remove ${DIAL_PLUGIN_ID}\``)
    const [named, gone] = [/^· Codex has been working \(plugin add\) for \d minutes?\.$/m, /^✓ removed .*\.harness$/m].map((line) => out.search(line))
    expect(named, out).toBeGreaterThan(-1)
    expect(gone, out).toBeGreaterThan(named)
    await until('the daemon to go', () => !IsolatedDaemon.alive(master), 15_000)
    expect([harness, join(bin, 'harness'), join(home, '.config', 'systemd', 'user', 'harnessd.service')].filter(existsSync)).toEqual([])
    // Its home's files are left as they are while it may write them.
    expect(read(skill)).toBe(DIAL_SKILL)
    expect(codex.pluginCalls()).toEqual([ADD.join(' ')])

    expect(codex.untouched()).toBe(true)
    await codex.end()
    // Its starter saw its end: it removed the output files, and made nothing where the record was.
    await until('its output files to go', () => !existsSync(codex.output), 10_000, 20)
    expect(existsSync(harness)).toBe(false)
  }, 300_000)
})
