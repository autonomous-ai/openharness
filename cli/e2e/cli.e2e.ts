/**
 * `harness start`, `stop` and `status` as people run them: from the INSTALLED bundle, the
 * `~/.harness/cli/cli.js` the installer lays down, run on the managed Node it records, under a
 * throwaway home with its own data folder, port and private tmux server.
 *
 * Every other end-to-end file boots the master itself; these are the commands that start and stop it,
 * which `harness service install` changes (lib/platformDaemon.ts). Without the service nothing may
 * change and no platform may be asked; with it, start and stop go through launchd or systemd; and a
 * definition written for another data folder is not this daemon's.
 *
 * launchctl, systemctl and loginctl are fakes (harness/fakePlatform.mjs), first on PATH: they record
 * every call and fail loudly where none may be made, and where the platform is allowed they run the
 * master from the definition, as launchd and systemd would. The real ones are never run. Both
 * definitions run on any computer: HARNESSD_TEST_PLATFORM picks the one `harness service` uses.
 */
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { LAUNCHD_LABEL, SYSTEMD_UNIT, launchdPlist, systemdUnit } from '../src/harnessd/platform.js'
import { savedDaemonPort } from '../src/lib/daemonRecord.js'
import { assertNodeAlone } from '../src/testing/testNode.js'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, IsolatedDaemon, until, type DaemonOptions } from './harness/daemon.js'

type Platform = 'launchd' | 'systemd'
const uid = process.getuid!()

interface Machine {
  /** The throwaway machine: its environment, port, private tmux and fake engines. Never started
   *  itself: `harness start` starts the daemon here. */
  daemon: IsolatedDaemon
  /** The installed bundle, and the managed Node it runs on. */
  cli: string
  node: string
  /** What every `harness` command here runs with. */
  env: NodeJS.ProcessEnv
  /** The fake platform tools' folder. */
  fakes: string
  /** The platform `harness service` uses here, and where it writes the definition. */
  platform: Platform
  definition: string
}

let bundleDir: string | null = null
let bundle = ''
beforeAll(() => {
  // The run's bundle when there is one (E2E_BUNDLE=1), else one built for this file, as it ships.
  if (process.env.E2E_BUNDLE_PATH) { bundle = process.env.E2E_BUNDLE_PATH; return }
  bundleDir = mkdtempSync(join(tmpdir(), 'harness-cli-e2e-'))
  execFileSync(process.execPath, ['build-bundle.mjs'], { cwd: CLI_ROOT, env: { ...process.env, BUNDLE_OUT_DIR: bundleDir }, stdio: 'pipe' })
  bundle = join(bundleDir, 'cli.js')
}, 180_000)
afterAll(() => { if (bundleDir) rmSync(bundleDir, { recursive: true, force: true }) })

const alive = (pid: number | null | undefined): boolean => IsolatedDaemon.alive(pid ?? null)
const pidOf = (m: Machine): number | null => {
  try { return Number(readFileSync(join(m.daemon.dataDir, 'adapter.pid'), 'utf8').trim()) || null } catch { return null }
}
const calls = (m: Machine): string[][] => {
  const file = join(m.fakes, 'calls.jsonl')
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as string[]) : []
}
const platformPid = (m: Machine): number | null => {
  const file = join(m.fakes, 'state.json')
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { pid: number | null }).pid : null
}
const allow = (m: Machine, mode: 'forbidden' | 'platform') =>
  writeFileSync(join(m.fakes, 'config.json'), JSON.stringify({ mode, baseEnv: m.env }))

/** Run `harness <args>` the way a terminal does: the managed Node on the installed bundle. */
function harness(m: Machine, ...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(m.node, [m.cli, ...args], { cwd: m.daemon.root, env: m.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}
/** Run it as a person does, its stdout a terminal: a pane of this machine's private tmux server. */
async function inTerminal(m: Machine, ...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`
  const dir = mkdtempSync(join(m.daemon.root, 'terminal-'))
  const [errors, status] = [join(dir, 'stderr'), join(dir, 'status')]
  const env = Object.entries(m.env).flatMap(([name, value]) => value === undefined ? [] : ['-e', `${name}=${value}`])
  const pane = await m.daemon.tmux.run('new-session', '-d', '-P', '-F', '#{pane_id}', '-c', m.daemon.root, ...env, [
    `${[m.node, m.cli, ...args].map(quote).join(' ')} 2>${quote(errors)}`, `echo $? >${quote(`${status}.tmp`)}`,
    `mv ${quote(`${status}.tmp`)} ${quote(status)}`, 'sleep 600',
  ].join('; '))
  try {
    const code = await until('the command in the terminal to end', () => existsSync(status) ? readFileSync(status, 'utf8').trim() : null, 60_000)
    return { status: Number(code), stdout: await m.daemon.tmux.run('capture-pane', '-p', '-J', '-S', '-', '-t', pane), stderr: readFileSync(errors, 'utf8') }
  } finally { await m.daemon.tmux.run('kill-pane', '-t', pane) }
}
const said = (run: { stdout: string; stderr: string }) => `${run.stdout}\n${run.stderr}`

const row = async (client: LocalClient, agentId: string) =>
  ((await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents)
    .find((agent) => agent.id === agentId)
async function create(m: Machine, client: LocalClient, folder: string): Promise<Record<string, any>> {
  const cwd = join(m.daemon.projectsDir, folder)
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
  expect(created.error, JSON.stringify(created)).toBeUndefined()
  return until(`${folder} to bind its conversation`, async () => {
    const agent = await row(client, created.agent.id)
    return agent?.sessionId && agent.status === 'active' ? agent : null
  }, 60_000, 500)
}
/** A terminal tile in [folder], once it has its pane. */
async function tile(m: Machine, client: LocalClient, folder: string): Promise<Record<string, any>> {
  const cwd = join(m.daemon.projectsDir, folder)
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine: 'terminal', cwd }, 90_000)
  expect(created.error, JSON.stringify(created)).toBeUndefined()
  return until(`${folder} to have its pane`, async () => {
    const agent = await row(client, created.agent.id)
    return agent?.tmuxPane ? agent : null
  }, 60_000, 500)
}
const back = (client: LocalClient, agent: Record<string, any>) =>
  until(`${agent.id.slice(0, 8)} to be back`, async () => {
    const now = await row(client, agent.id)
    return now?.status === 'active' && now.sessionId === agent.sessionId ? now : null
  }, 60_000, 500)
const panes = (m: Machine) => m.daemon.tmux.run('list-panes', '-a', '-F', '#{pane_id} #{pane_pid}')
/** A process's command line, as ps prints it. */
const commandOf = (pid: number): string => execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The core a master starts on an installed bundle: from the core's entry in the lean bundle it carries,
 *  written out into the data folder. */
const leanCore = (m: Machine) => new RegExp(` ${escape(join(m.daemon.dataDir, 'lean'))}/[0-9a-f]{16}/harnessd-core\\.mjs __run$`)
/** The port this machine's daemon bound, as the daemon recorded it (`daemon-<configured>.json`): `harness start` runs
 *  it, so the harness never sees its output and cannot say which port it took. */
const portOf = (m: Machine): number => savedDaemonPort(m.daemon.dataDir, m.daemon.configuredPort)
const statusOf = async (m: Machine) => await (await fetch(`http://127.0.0.1:${portOf(m)}/api/status`)).json() as Record<string, any>

describe('harness start, stop and status from the installed bundle', () => {
  let machine: Machine | undefined
  /** Every master and core a test saw, stopped at its end whatever happened. */
  const seen = new Set<number>()
  afterEach(async () => {
    const m = machine
    machine = undefined
    if (!m) return
    for (const pid of [pidOf(m), platformPid(m), ...seen]) if (pid) seen.add(pid)
    for (const pid of seen) { try { process.kill(pid, 'SIGTERM') } catch { /* gone */ } }
    await until('every daemon process of the test to go', () => [...seen].every((pid) => !alive(pid)), 10_000).catch(() => {
      for (const pid of seen) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
    })
    seen.clear()
    await m.daemon.close()
  })

  async function install(platform: Platform = process.platform === 'darwin' ? 'launchd' : 'systemd', options: DaemonOptions = {}): Promise<Machine> {
    const daemon = await IsolatedDaemon.create(options)
    const home = daemon.env.HOME!
    // The bundle where the installer puts it, beside its hook script.
    const cliDir = join(home, '.harness', 'cli')
    mkdirSync(cliDir, { recursive: true })
    const cli = join(cliDir, 'cli.js')
    copyFileSync(bundle, cli)
    copyFileSync(join(dirname(bundle), 'notify.mjs'), join(cliDir, 'notify.mjs'))
    // The managed Node as the installer records it: a runtime folder, and current-node naming its binary. The link
    // names the run's Node (e2e/harness/testNode.ts), not the worker's: Node names itself by the real path behind a
    // link, and the product looks beside that path for engines (audit of 2026-11-16,
    // docs/plans/2026-11-16-e2e-isolation-3-design.md).
    const runtime = daemon.env.ADAPTER_RUNTIME_DIR!
    const node = join(runtime, 'node-e2e', 'bin', 'node')
    mkdirSync(dirname(node), { recursive: true })
    symlinkSync(process.env.E2E_NODE_PATH!, node)
    writeFileSync(join(runtime, 'current-node'), `${node}\n`)
    const fakes = join(daemon.root, 'platform-bin')
    mkdirSync(fakes)
    const fake = pathToFileURL(join(CLI_ROOT, 'e2e', 'harness', 'fakePlatform.mjs')).href
    for (const name of ['launchctl', 'systemctl', 'loginctl']) {
      writeFileSync(join(fakes, name), `#!${process.execPath}\nimport(${JSON.stringify(fake)}).then((m) => m.run(${JSON.stringify(name)}))\n`, { mode: 0o755 })
    }
    const env: NodeJS.ProcessEnv = {
      ...(await daemon.shellEnv()), PATH: `${fakes}:${daemon.env.PATH}`, XDG_CONFIG_HOME: join(home, '.config'), HARNESSD_TEST_PLATFORM: platform,
    }
    const definition = platform === 'launchd'
      ? join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)
      : join(home, '.config', 'systemd', 'user', SYSTEMD_UNIT)
    const m: Machine = { daemon, cli, node, env, fakes, platform, definition }
    allow(m, 'forbidden')
    machine = m
    onTestFailed(() => {
      const log = join(daemon.dataDir, 'harness.log')
      console.log(`---- platform calls\n${calls(m).map((call) => call.join(' ')).join('\n')}`)
      console.log(`---- daemon log\n${existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(-120).join('\n') : '(none)'}`)
    })
    return m
  }

  it('starts on an external Node reached through a managed-runtime symlink without relocating it', async () => {
    // Found by QA on a quiet machine: a Homebrew Node hard-linked under a daemon name aborted in dyld.
    // install() deliberately points this managed path at a Node outside the runtime folder: the run's.
    const m = await install()
    const started = await harness(m, 'start')
    expect(started.status, said(started)).toBe(0)
    seen.add(pidOf(m)!)
    expect((await fetch(`http://127.0.0.1:${portOf(m)}/api/health`)).ok).toBe(true)
    expect(existsSync(join(dirname(dirname(m.node)), 'libexec', 'harnessd', 'harnessd'))).toBe(false)
    const stopped = await harness(m, 'stop')
    expect(stopped.status, said(stopped)).toBe(0)
  })

  // The product looks for npm-installed engines beside the Node the daemon runs on, whatever PATH says
  // (lib/engineLaunch.ts `npmRuntimeBins`), and Node names itself by the real path behind the managed link: on a
  // developer's Mac that was a version manager's folder, with their real engines in it (audit of 2026-11-16,
  // docs/plans/2026-11-16-e2e-isolation-3-design.md). This reads one path and one listing, and makes no harness.
  it('runs its core on the run\'s Node, alone in its folder, behind the managed link', async () => {
    const m = await install()
    const started = await harness(m, 'start')
    expect(started.status, said(started)).toBe(0)
    const master = pidOf(m)!
    const core = (await statusOf(m)).corePid as number
    seen.add(master).add(core)
    // The core's line: the master starts the core on its own Node.
    const ran = commandOf(core).split(' ')[0]
    // A yes or a no: at the base the path is the developer's own Node.
    expect(ran === process.env.E2E_NODE_PATH, 'the core runs on the run\'s Node').toBe(true)
    // Only after it: a refusal here names the run's folder, never the developer's.
    expect(() => assertNodeAlone(ran)).not.toThrow()
    expect((await harness(m, 'stop')).status).toBe(0)
  })

  it('without the service: start runs a master and core, an agent outlives stop in tmux and is back on the next start, and no platform is asked', async () => {
    const m = await install()
    const started = await harness(m, 'start')
    expect(started.status, said(started)).toBe(0)
    expect(started.stdout).toContain('● started · this computer only (not signed in)')
    const master = pidOf(m)!
    expect(alive(master)).toBe(true)
    expect((await fetch(`http://127.0.0.1:${portOf(m)}/api/health`)).ok).toBe(true)
    const status = await statusOf(m)
    expect(status.pid).toBe(master)
    const core = status.corePid as number
    expect(core).not.toBe(master)
    seen.add(master).add(core)
    // harnessd's master, running the installed bundle's core: from the lean bundle that
    // bundle carries, written out into the data folder (src/harnessd/leanBundle.ts).
    expect(commandOf(master)).toMatch(/ __harnessd$/)
    expect(commandOf(core)).toMatch(leanCore(m))

    const running = await harness(m, 'status')
    expect(running.stdout).toMatch(/status +● running · this computer only \(not signed in\)/)
    expect(running.stdout).toMatch(new RegExp(`pid +${master}\\n`))
    expect(running.stdout).not.toContain('supervisor')

    // An agent made through the local socket, as the desktop app makes one.
    let client = await LocalClient.connect(m.daemon)
    const agent = await create(m, client, 'outlives-stop')
    client.close()
    const before = await panes(m)

    const stopped = await harness(m, 'stop')
    expect(stopped.stdout, said(stopped)).toContain(`machine stopped (pid ${master})`)
    await until('the master and its core to go', () => !alive(master) && !alive(core), 10_000)
    expect(pidOf(m)).toBeNull()
    expect(await panes(m), 'the agent lives on in tmux').toBe(before)
    expect((await harness(m, 'status')).stdout).toMatch(/status +○ stopped/)

    const again = await harness(m, 'start')
    expect(again.status, said(again)).toBe(0)
    seen.add(pidOf(m)!)
    client = await LocalClient.connect(m.daemon)
    await back(client, agent)
    client.close()
    expect(await panes(m)).toBe(before)
    expect((await harness(m, 'stop')).status).toBe(0)
    expect(calls(m), 'no platform tool was asked anything').toEqual([])
  })

  // A folder stands in for a computer-id Windows will not open: the core stays up in safe mode, its pid file claimed,
  // and every start said "started" or "already running" over it.
  // Only a terminal's start fails by it: Desktop and Harness Device capture its output (lib/startReport.ts).
  it('says a daemon that cannot work, at its start and beside it running: 1 in a terminal, 0 to a program that reads it', async () => {
    const m = await install()
    const id = join(m.daemon.env.HOME!, '.harness', 'computer-id')
    // The harness pins an id, which needs no file.
    delete m.env.ADAPTER_COMPUTER_ID
    m.env.ADAPTER_COMPUTER_ID_FILE = id
    rmSync(id, { force: true })
    mkdirSync(id)
    /** What the printed next step runs, as a person types it. */
    const advised = (run: { stderr: string }) => /run `harness ([^`]+)`/.exec(run.stderr)?.[1]!.split(' ') ?? []
    const cannotWork = (run: { status: number | null; stdout: string; stderr: string }, status: number) => {
      expect(run.status, said(run)).toBe(status)
      expect(run.stderr).toContain('✗ Harness started, but it cannot work: could not establish a computer id')
      expect(advised(run)[0]).toBe('start')
      expect(run.stdout).not.toContain('already running')
      expect(run.stdout).not.toContain('● started')
    }

    cannotWork(await harness(m, 'start'), 0)
    const first = pidOf(m)!
    seen.add(first)
    expect(alive(first), 'the daemon is up, in safe mode').toBe(true)

    cannotWork(await harness(m, 'start'), 0)
    cannotWork(await inTerminal(m, 'start'), 1)
    expect(pidOf(m), 'a start beside it leaves it alone').toBe(first)

    cannotWork(await harness(m, 'start', '--restart'), 0)
    const second = pidOf(m)!
    seen.add(second)
    expect(second).not.toBe(first)

    const restarted = await inTerminal(m, 'start', '--restart')
    cannotWork(restarted, 1)
    const third = pidOf(m)!
    seen.add(third)
    expect(third).not.toBe(second)

    // readState's own line about the file may come first on stderr.
    const made = await harness(m, 'new')
    expect(made.status, said(made)).toBe(1)
    expect(made.stderr).toContain('✗ computer-id cannot be read (EISDIR)')
    expect(said(made)).not.toContain('    at ')

    rmdirSync(id)
    // The safe-mode daemon is still up: the printed next step alone gets past it.
    const works = await inTerminal(m, ...advised(restarted))
    expect(pidOf(m)).not.toBe(third)
    seen.add(pidOf(m)!)
    expect(works.status, said(works)).toBe(0)
    expect(works.stdout).toContain('● started')
    expect(works.stderr).not.toContain('cannot work')
    expect((await harness(m, 'stop')).status).toBe(0)
  })

  // Another program's token, an agent's session and a provider key, as the shell that runs `harness start` may hold
  // them: made-up values (docs/plans/2026-11-17-daemon-minimal-env-design.md).
  it('starts the daemon with only the allowlist of the shell: a pane has none of its tokens, and the env file\'s variables', async () => {
    const m = await install(undefined, { envFile: { E2E_FROM_ENV_FILE: 'reaches-the-pane' } })
    const shell = { ...m.env, SENTINEL_TOKEN: 'sentinel-from-the-shell', CLAUDE_CODE_MESSAGING_TOKEN: 'agent-token', ANTHROPIC_API_KEY: 'kept-sentinel' }
    const started = await harness({ ...m, env: shell }, 'start')
    expect(started.status, said(started)).toBe(0)
    seen.add(pidOf(m)!)
    const client = await LocalClient.connect(m.daemon)
    const pane = (await tile(m, client, 'shell-env')).tmuxPane
    const env = await m.daemon.paneEnvironment(pane, 'shell-env')
    client.close()
    expect(env.SENTINEL_TOKEN).toBeUndefined()
    expect(env.CLAUDE_CODE_MESSAGING_TOKEN).toBeUndefined()
    expect(env.ANTHROPIC_API_KEY).toBe('kept-sentinel')
    expect(env.PATH).toContain(join(m.daemon.root, 'bin'))
    expect(env.E2E_FROM_ENV_FILE).toBe('reaches-the-pane')
    const log = readFileSync(join(m.daemon.dataDir, 'harness.log'), 'utf8')
    expect(log).toMatch(/\[env\] started with \d+ variables; [1-9]\d* left out \(docs\/cli\.md#the-daemons-environment\)/)
    expect(log.includes('SENTINEL_TOKEN') || log.includes('sentinel-from-the-shell'), 'the log names no variable').toBe(false)
    expect((await harness(m, 'stop')).status).toBe(0)
  })

  it.each(['launchd', 'systemd'] as const)('with the service installed for this data folder: start and stop go through %s, and status names it', async (platform) => {
    const m = await install(platform)
    allow(m, 'platform')
    const installed = await harness(m, 'service', 'install')
    expect(installed.status, said(installed)).toBe(0)
    expect(installed.stdout).toContain(`✓ harnessd runs under ${platform} (pid ${pidOf(m)})`)
    const first = pidOf(m)!
    seen.add(first)
    expect(platformPid(m), `${platform} runs the master`).toBe(first)
    expect(commandOf(first)).toMatch(/ __harnessd$/)
    const firstCore = (await statusOf(m)).corePid as number
    seen.add(firstCore)
    expect(commandOf(firstCore)).toMatch(leanCore(m))
    const definition = readFileSync(m.definition, 'utf8')
    expect(definition).toContain(m.node)
    expect(definition).toContain(m.cli)
    expect(definition).toContain(join(m.daemon.dataDir, 'harness.log'))

    const status = await harness(m, 'status')
    expect(status.stdout).toMatch(new RegExp(`supervisor +${platform} · starts at login, comes back if it dies`))
    expect(status.stdout).toMatch(new RegExp(`pid +${first}\\n`))

    let client = await LocalClient.connect(m.daemon)
    const agent = await create(m, client, 'under-the-platform')
    client.close()
    const before = await panes(m)

    let from = calls(m).length
    const stopped = await harness(m, 'stop')
    expect(stopped.stdout, said(stopped)).toContain(`machine stopped (pid ${first})`)
    expect(calls(m).slice(from)).toContainEqual(platform === 'launchd'
      ? ['launchctl', 'bootout', `gui/${uid}/${LAUNCHD_LABEL}`]
      : ['systemctl', '--user', 'kill', '--kill-who=main', '--signal=SIGTERM', SYSTEMD_UNIT])
    await until('the master to go', () => !alive(first), 10_000)
    expect(await panes(m), 'the agent lives on in tmux').toBe(before)
    expect((await harness(m, 'status')).stdout).toMatch(/status +○ stopped/)

    from = calls(m).length
    const again = await harness(m, 'start')
    expect(again.status, said(again)).toBe(0)
    expect(again.stdout).toMatch(new RegExp(`supervisor +${platform}`))
    expect(calls(m).slice(from)).toContainEqual(platform === 'launchd'
      ? ['launchctl', 'bootstrap', `gui/${uid}`, m.definition]
      : ['systemctl', '--user', 'start', SYSTEMD_UNIT])
    const second = pidOf(m)!
    seen.add(second)
    expect(second).not.toBe(first)
    expect(platformPid(m)).toBe(second)
    client = await LocalClient.connect(m.daemon)
    await back(client, agent)
    client.close()

    // Uninstalled, the daemon goes back to the usual way, and the platform is out of it.
    const removed = await harness(m, 'service', 'uninstall')
    expect(removed.status, said(removed)).toBe(0)
    expect(removed.stdout).toContain(`${platform} no longer runs harnessd`)
    expect(removed.stdout).toContain('starting it the usual way')
    expect(existsSync(m.definition)).toBe(false)
    const third = pidOf(m)!
    seen.add(third)
    expect(alive(second)).toBe(false)
    expect(third).not.toBe(second)
    allow(m, 'forbidden')
    from = calls(m).length
    expect((await harness(m, 'status')).stdout).not.toContain('supervisor')
    expect((await harness(m, 'stop')).stdout).toContain(`machine stopped (pid ${third})`)
    expect(calls(m).slice(from)).toEqual([])
    expect(await panes(m)).toBe(before)
  })

  // On a Linux desktop the login entry and Desktop may both run `harness start` at the same moment: the spawn lock, and
  // with the opt-in unit systemd, must leave one master per data folder (docs/plans/2026-11-19-dial-linux-design.md § 1.1a).
  // One machine for both halves: without the unit no platform is asked, whatever HARNESSD_TEST_PLATFORM names.
  it('two starts at once, as the login entry and Desktop: one master', async () => {
    const m = await install('systemd')
    // Of every process, as this check alone still reads them: a second master a start left to launchd is in no tree of
    // the test's own (testing/spawnedRuns.ts processTree).
    const masters = () => execFileSync('ps', ['-A', '-ww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\n').flatMap((line) => {
        const row = /^\s*(\d+)\s+(.*)$/.exec(line)
        return row && row[2]!.includes(`${m.daemon.root}/`) && row[2]!.endsWith(' __harnessd') ? [{ pid: Number(row[1]) }] : []
      })
    const together = async () => {
      const runs = await Promise.all([harness(m, 'start'), harness(m, 'start')])
      for (const run of runs) expect(run.status, said(run)).toBe(0)
      expect(runs.filter((run) => said(run).includes('already running')), 'one start found the other\'s master').toHaveLength(1)
      const master = pidOf(m)!
      seen.add(master)
      expect(alive(master)).toBe(true)
      expect(masters().map((row) => row.pid)).toEqual([master])
      return master
    }

    await together()
    expect((await harness(m, 'stop')).status).toBe(0)
    expect(calls(m), 'no platform tool was asked anything').toEqual([])

    allow(m, 'platform')
    expect((await harness(m, 'service', 'install')).status).toBe(0)
    seen.add(pidOf(m)!)
    expect((await harness(m, 'stop')).status).toBe(0)
    await until('the unit\'s master to go', () => masters().length === 0, 10_000)
    const master = await together()
    expect(platformPid(m), 'systemd runs it').toBe(master)
  })

  it.each(['launchd', 'systemd'] as const)('ignores a %s definition written for another data folder', async (platform) => {
    const m = await install(platform)
    const other = join(m.daemon.root, 'other-data')
    const def = { nodePath: m.node, scriptPath: m.cli, logFile: join(other, 'harness.log'), home: m.env.HOME!, env: { ADAPTER_DATA_DIR: other } }
    mkdirSync(dirname(m.definition), { recursive: true })
    writeFileSync(m.definition, platform === 'launchd' ? launchdPlist(def) : systemdUnit(def))

    const started = await harness(m, 'start')
    expect(started.status, said(started)).toBe(0)
    expect(started.stdout).not.toContain('supervisor')
    const master = pidOf(m)!
    seen.add(master)
    expect((await harness(m, 'status')).stdout).not.toContain('supervisor')
    expect((await harness(m, 'stop')).stdout).toContain(`machine stopped (pid ${master})`)
    expect(calls(m), 'no platform tool was asked anything').toEqual([])
    expect(readFileSync(m.definition, 'utf8'), 'and the other folder\'s definition is left as it was').toContain(other)
  })

  it.each(['launchd', 'systemd'] as const)('harness uninstall under %s: the harness, the service, the daemon, the hooks, the commands, the PATH line and ~/.harness go; a foreign hook stays', async (platform) => {
    const m = await install(platform)
    allow(m, 'platform')
    const home = m.daemon.env.HOME!
    // What install.sh leaves beside the bundle: the launchers and the PATH line (cli/scripts/install.sh ensure_rc).
    const bin = join(home, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'harness'), `#!/bin/sh\nexec '${m.node}' '${m.cli}' "$@"\n`, { mode: 0o755 })
    writeFileSync(join(bin, 'hn'), `#!/bin/sh\nexec '${join(bin, 'harness')}' tui "$@"\n`, { mode: 0o755 })
    writeFileSync(join(home, '.zshrc'), 'alias ll="ls -l"\n\n# added by harness installer\nexport PATH="$HOME/.local/bin:$PATH"\n')
    // Somebody else's hook beside the ones the daemon installs.
    const settings = join(home, '.claude', 'settings.json')
    mkdirSync(dirname(settings), { recursive: true })
    const foreign = { hooks: [{ type: 'command', command: '/usr/bin/true' }] }
    writeFileSync(settings, JSON.stringify({ hooks: { Stop: [foreign] } }))

    expect((await harness(m, 'service', 'install')).status).toBe(0)
    const master = pidOf(m)!
    seen.add(master)
    const client = await LocalClient.connect(m.daemon)
    const agent = await create(m, client, 'before-uninstall')
    // One turn, so its conversation has an opening a stop can read (a harness still starting is held, not stopped).
    const ended = client.next((frame) => frame.type === 'turn_ended' && frame.agentId === agent.id, 45_000, 'turn_ended')
    client.send('message', { agentId: agent.id, content: 'before the uninstall' })
    await ended
    client.close()
    await until('the hooks to be in Claude Code\'s settings', () => readFileSync(settings, 'utf8').includes('notify.mjs'), 30_000)
    // What this install owns, by the suite's own handles: the master, and the processes in its private tmux server.
    const owned = [master, ...(await panes(m)).split('\n').map((line) => Number(line.split(' ')[1])).filter(Boolean)]
    for (const pid of owned) seen.add(pid)

    const run = await harness(m, 'uninstall', '--yes')
    expect(run.status, said(run)).toBe(0)
    expect(run.stdout).toContain('✓ stopped 1 harness')
    expect(run.stdout).toContain(`✓ removed the Harness daemon from ${platform}`)
    expect(existsSync(m.definition)).toBe(false)
    await until('the master to go', () => !alive(master), 15_000)
    // launchd's bootout forgets the pid; the fake systemctl's disable keeps the last one, which must be dead.
    const unit = platformPid(m)
    expect(unit === null || !alive(unit), 'the platform has no live daemon').toBe(true)
    expect(JSON.parse(readFileSync(settings, 'utf8')).hooks.Stop).toEqual([foreign])
    expect(readFileSync(settings, 'utf8')).not.toContain('notify.mjs')
    expect(existsSync(join(m.daemon.env.CODEX_HOME!, 'hooks.json')) ? readFileSync(join(m.daemon.env.CODEX_HOME!, 'hooks.json'), 'utf8') : '').not.toContain('notify.mjs')
    expect(existsSync(join(bin, 'harness'))).toBe(false)
    expect(existsSync(join(bin, 'hn'))).toBe(false)
    expect(readFileSync(join(home, '.zshrc'), 'utf8')).toBe('alias ll="ls -l"\n')
    expect(existsSync(join(home, '.harness'))).toBe(false)
    // This test's data folder is outside the home (IsolatedDaemon): named, and left.
    expect(run.stdout).toContain(`· left ${m.daemon.dataDir}`)
    // Nothing of this throwaway install is left: no session in its private tmux server, none of its processes.
    expect(await panes(m).catch(() => ''), 'no pane is left in the private tmux server').toBe('')
    expect(await m.daemon.tmux.run('list-sessions').catch(() => ''), 'no Harness session is left').not.toMatch(/harness/i)
    await until('every process this install owned to go', () => owned.every((pid) => !alive(pid)), 15_000)
  })
})
