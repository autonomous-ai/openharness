/**
 * Claude Code and Codex set up to ring the dial from its first attach (docs/plans/2026-11-17-dial-agents-always-on-design.md),
 * on the real daemon with a fake dial on the desk (harness/desk.ts), homes of the test's own and a fake Claude Code
 * recent enough for its plugin, whose `claude plugin` notes each call (harness/fakeEngine.mjs):
 * - a computer with no dial gets nothing; the first attach, with no command run, installs Claude Code's plugin from
 *   Harness's own marketplace folder and writes the skill in both default homes;
 * - a CLI update writes the folder at its own version, and Claude Code's update is counted;
 * - a Codex in another home gets the skill once the open scan sees the rollout it holds, and a file 0.6.58 wrote in the
 *   default home is brought current; a skill the person deletes stays deleted, `disable` removes every copy Harness
 *   wrote and leaves a person's own, and `enable` brings it back with no restart; a Codex in a home under the daemon's
 *   temporary folder gets nothing in the same scans;
 * - Claude Code's `disable` stays through an attach, and its `enable` brings the plugin and the skill back;
 * - the plugin uninstalled with Claude Code's own `claude plugin` is never installed again, and its skill goes;
 * - with the plugin not on, a Claude agent Harness runs brings Claude Code's skill
 *   (docs/plans/2026-11-22-needs-you-notify-design.md);
 * - with a real Codex binary (E2E_REAL_CODEX), the app-server that holds its rollout gives its home.
 *
 * The daemon's open scan sees only files under the test's root (harness/daemon.ts `create`): it reads every `codex` on
 * the computer, and would see another test's Codex, or one the developer runs, and write into its home.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { harnessPath, thisComputer } from '../src/config/harnessHome.js'
import { MIN_CODEX } from '../src/devices/codexPlugin.js'
import { DIAL_PLUGIN_ID, DIAL_SKILLS, DIAL_SKILL_NAMES } from '../src/devices/dialSkill.js'
import { readSetup, writeSetup } from '../src/devices/dialSkillFiles.js'
import { copyNode } from '../src/testing/placeNode.js'
import { killServer, startTimes } from '../src/testing/spawnedRuns.js'
import { VERSION } from '../src/version.js'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import type { FakeDial } from './harness/fakeDial.js'
import { fileBundle } from './harness/fileBundle.js'

// The daemons and the commands on a build: from the sources the CLI carries no plugin to set up.
const bundle = fileBundle()

/**
 * Codex 0.167.1's app-server as the scan sees it: a process named `codex`, with no terminal, holding one rollout open.
 * Node 24 names its main thread MainThread, which on Linux is the `comm` the scan reads: it takes back `codex`. On macOS
 * `lsof -c` reads the name of the file the kernel ran, so the holder is a copy of Node named `codex`: a link to Node is
 * still `node` there.
 */
const HOLDER = `
if (process.platform === 'linux') process.title = 'codex'
require('node:fs').openSync(process.argv[1], 'r')
process.stdout.write('held\\n')
process.stdin.on('end', () => process.exit(0)).resume()
`

/** The skill's file in [home], under [name]: most homes here are Codex's. */
const skillOf = (home: string, name = DIAL_SKILL_NAMES.codex): string => join(home, 'skills', name, 'SKILL.md')
const read = (file: string): string | null => existsSync(file) ? readFileSync(file, 'utf8') : null
const rollout = (folder: string): string => join(folder, `rollout-2026-11-16T00-00-00-${randomUUID()}.jsonl`)
const INSTALL = `plugin install ${DIAL_PLUGIN_ID} --scope user`
/** A skill file as 0.6.58 wrote it, its marker line the old one: Harness's own. */
const OLD_SKILL = '---\nname: dial\ndescription: older\n# Written by Harness. Turn off the agent in Harness Device to remove it.\n---\n\nOlder.\n'

/** Each `claude plugin` call the daemon's fake Claude Code took, one line of its words. */
const pluginCalls = (d: IsolatedDaemon): string[] => read(join(d.root, 'claude-plugin-calls'))?.split('\n').filter(Boolean) ?? []
const setupRecord = (d: IsolatedDaemon): { dial?: boolean; plugin?: string; homes?: { claude: string[]; codex: string[] } } | null => {
  const text = read(join(d.dataDir, 'dial-setup.json'))
  return text === null ? null : JSON.parse(text)
}
/** Whether the plugin is on in [claudeHome]'s user settings, Claude Code's own record. */
const pluginOn = (claudeHome: string): boolean =>
  JSON.parse(read(join(claudeHome, 'settings.json')) ?? '{}').enabledPlugins?.[DIAL_PLUGIN_ID] === true
/** Harness's folder Claude Code adds as its marketplace, where the paths rule puts it for the daemon's home. */
const marketplaceFolder = (d: IsolatedDaemon): string => harnessPath('claude-marketplace', d.env.HOME!, process.platform, thisComputer(d.env))
/** The log's lines that hold [text]. */
const logLines = (d: IsolatedDaemon, text: string): string[] => d.log().split('\n').filter((line) => line.includes(text))
/** The setup's lines and the tally's say counts and fixed words, never a path. */
const noPathLogged = (d: IsolatedDaemon): void => {
  expect(logLines(d, 'dial s').filter((line) => line.includes(d.root))).toEqual([])
}

/** `lsof`'s field output as the daemon gets it, asked as its open scan asks, and read as it reads it, whatever lsof's
 *  status: 1 when a name asked for has no process, as `Codex` with no Codex app. */
const daemonLsofLines = (d: IsolatedDaemon, ...args: string[]): string[] =>
  spawnSync('lsof', ['-n', '-P', '-Fpn', ...args], { env: d.env, encoding: 'utf8' }).stdout.split('\n')
/** The open files `lsof` shows the daemon. */
const daemonLsof = (d: IsolatedDaemon, ...args: string[]): string[] =>
  daemonLsofLines(d, ...args).filter((line) => line.startsWith('n')).map((line) => line.slice(1))

describe('the dial set up from its first attach', () => {
  let daemon: IsolatedDaemon | undefined
  let desk: Desk | undefined
  const children: ChildProcess[] = []
  afterEach(async () => {
    for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await desk?.close()
    await daemon?.close()
    daemon = undefined
    desk = undefined
  })

  /** A daemon with a fake dial's port, started, whose fake Claude Code is [claudeVersion]: by default recent enough for
   *  its plugin. */
  const fresh = async (claudeVersion = '2.1.287'): Promise<{ d: IsolatedDaemon; desk: Desk }> => {
    const d = await IsolatedDaemon.create({ scriptPath: bundle.path, env: { CABLE_DISABLE: 'false' }, claudeVersion })
    daemon = d
    const file = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = file
    writeFileSync(file, '[]')
    const theDesk = new Desk(file)
    desk = theDesk
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })
    await d.start()
    return { d, desk: theDesk }
  }
  const plugged = async (theDesk: Desk): Promise<FakeDial> => {
    const dial = await theDesk.plug('E2E-A', 'e2:e0:00:00:00:0a')
    await dial.next((m) => m.t === 'agents.end', 45_000, 'the first list')
    return dial
  }

  /** The real command from the file's bundle, with the daemon's environment, or [env] beside it. */
  async function device(d: IsolatedDaemon, words: string[], env: Record<string, string> = {}): Promise<{ code: number | null; err: string }> {
    const child = spawn(process.execPath, [bundle.path, 'device', ...words], { cwd: d.root, env: { ...d.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] })
    children.push(child)
    let err = ''
    child.stderr!.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
    return { code, err }
  }

  /** A `codex` that holds [file] open, made under [d]'s root; resolves once it holds it. */
  async function hold(d: IsolatedDaemon, file: string): Promise<void> {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '')
    const codex = join(d.root, 'holder', 'codex')
    if (!existsSync(codex)) {
      mkdirSync(dirname(codex), { recursive: true })
      copyNode(codex)
    }
    // A session of its own: no terminal, as the app-server's.
    const child = spawn(codex, ['-e', HOLDER, file], { env: d.env, stdio: ['pipe', 'pipe', 'ignore'], detached: true })
    children.push(child)
    await new Promise<void>((resolve, reject) => {
      child.stdout!.once('data', () => resolve())
      child.once('exit', (code) => reject(new Error(`the holder exited (${code})`)))
    })
  }

  it('a dial\'s first attach sets Claude Code and Codex up, with no command run', async () => {
    const { d, desk } = await fresh()
    const claudeHome = dirname(d.env.CLAUDE_PROJECTS_DIR!)
    // With no dial, no devices' process runs (core/devicesWake.ts): once the other services are up, nothing is set up.
    await until('the services to connect', () => d.log().includes('[services] search connected'), 30_000, 100)
    expect(d.log()).not.toContain('[harnessd] service devices started')
    expect(setupRecord(d)).toBeNull()
    expect([read(skillOf(claudeHome, DIAL_SKILL_NAMES.claude)), read(skillOf(d.env.CODEX_HOME!))]).toEqual([null, null])
    expect(pluginCalls(d)).toEqual([])

    await plugged(desk)
    await until('Codex\'s skill', () => read(skillOf(d.env.CODEX_HOME!)) === DIAL_SKILLS.codex, 45_000, 100)
    // Written once the plugin is on: Claude Code's own settings say so.
    await until('Claude Code\'s skill', () => read(skillOf(claudeHome, DIAL_SKILL_NAMES.claude)) === DIAL_SKILLS.claude, 45_000, 100)
    expect(pluginCalls(d)).toContain(INSTALL)
    // Added from Harness's own folder, by its absolute path: no git, no GitHub.
    const folder = marketplaceFolder(d)
    expect(pluginCalls(d)).toContain(`plugin marketplace add ${folder}`)
    expect(pluginCalls(d).filter((call) => call.includes('--sparse') || call.includes('autonomous-ai/openharness'))).toEqual([])
    expect(existsSync(join(folder, '.claude-plugin', 'marketplace.json'))).toBe(true)
    // The hook Claude Code runs; Windows has no mode bits.
    if (process.platform !== 'win32') expect(statSync(join(folder, 'plugins', 'harness-device', 'hooks', 'asked')).mode & 0o777).toBe(0o700)
    expect(setupRecord(d)).toMatchObject({ dial: true, plugin: VERSION })
    await until('the day\'s tally', () => logLines(d, '[device] dial setup · day ').length > 0, 30_000, 50)
    noPathLogged(d)
  })

  it('a CLI update writes the plugin\'s folder at its version, and Claude Code\'s update is counted', async () => {
    const { d, desk } = await fresh()
    await plugged(desk)
    await until('the plugin recorded', () => setupRecord(d)?.plugin === VERSION, 45_000, 50)
    const manifest = join(marketplaceFolder(d), 'plugins', 'harness-device', '.claude-plugin', 'plugin.json')
    const built = JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }

    // As an older CLI left them: its version in the record and in the folder, which Claude Code reads its plugin from.
    await desk.unplug('E2E-A')
    await d.stop()
    const older = '0.0.0+00000000'
    expect(built.version).not.toBe(older)
    writeFileSync(manifest, `${JSON.stringify({ ...built, version: older }, null, 2)}\n`)
    const { unread, ...setup } = readSetup(d.dataDir)
    expect(unread).toBeUndefined()
    expect(writeSetup(d.dataDir, { ...setup, plugin: '0.0.0' })).toBeUndefined()
    const calls = pluginCalls(d).length
    await d.start()
    await plugged(desk)

    await until('the update counted', () => logLines(d, '[device] dial setup · claude · updated').length > 0, 45_000, 50)
    expect(JSON.parse(readFileSync(manifest, 'utf8'))).toEqual(built)
    expect(setupRecord(d)).toMatchObject({ plugin: VERSION })
    const since = pluginCalls(d).slice(calls)
    expect(since).toContain('plugin marketplace update openharness')
    expect(since).toContain(`plugin update ${DIAL_PLUGIN_ID} --scope user`)
    expect(since.filter((call) => call.startsWith('plugin marketplace add') || call === INSTALL)).toEqual([])
    noPathLogged(d)
  })

  it('a Codex in another home is set up once the scan sees it, and what the person removes stays removed', async () => {
    const { d, desk } = await fresh()
    const codexHome = d.env.CODEX_HOME!
    const other = join(d.env.HOME!, 'codex-other'), mine = join(d.env.HOME!, 'codex-mine'), old = join(d.env.HOME!, 'codex-old')
    const temporary = join(d.env.TMPDIR!, 'codex-temporary')
    const theirs = `---\nname: ${DIAL_SKILL_NAMES.codex}\ndescription: my own\n---\n\nMine.\n`
    mkdirSync(dirname(skillOf(mine)), { recursive: true })
    writeFileSync(skillOf(mine), theirs)
    // Where every release before #6075 wrote Codex's skill.
    mkdirSync(dirname(skillOf(codexHome, 'dial')), { recursive: true })
    writeFileSync(skillOf(codexHome, 'dial'), OLD_SKILL)
    const day = ['sessions', '2026', '11', '16']
    await hold(d, rollout(join(other, ...day)))
    await hold(d, rollout(join(mine, ...day)))
    await hold(d, rollout(join(old, 'archived_sessions')))
    await hold(d, rollout(join(temporary, ...day)))
    // What the scan will read: the four rollouts, each held.
    await until('the four rollouts held', () => daemonLsof(d, '-c', 'codex').filter((name) => name.includes('/rollout-')).length === 4, 30_000, 100)
    const recorded = (): string[] => [...setupRecord(d)?.homes?.codex ?? []].sort()
    const leftRemoved = (): number => logLines(d, '[device] dial setup · codex · left removed').length
    /** The passes that wrote a Codex skill, each over once it reports. */
    const wrote = (): number => logLines(d, 'dial skill: ').filter((line) => /codex wrote [1-9]/.test(line)).length
    /** A scan read the temporary home, said so once a process, and left it as its Codex made it. */
    const temporaryLeft = (): void => {
      expect(readdirSync(temporary)).toEqual(['sessions'])
      expect(logLines(d, '[device] dial setup · codex · skipped · temporary')).toHaveLength(1)
    }

    await plugged(desk)
    await until('0.6.58\'s file brought current', () => read(skillOf(codexHome)) === DIAL_SKILLS.codex, 45_000, 100)
    expect(existsSync(skillOf(codexHome, 'dial'))).toBe(false)
    await until('the skill in the other home', () => read(skillOf(other)) === DIAL_SKILLS.codex, 45_000, 100)
    // The attach's pass wrote the default home, the scan's the other: each pass reports once it is over, so every
    // owner the scan read was handled by then.
    await until('the scan\'s report', () => wrote() >= 2, 30_000, 50)
    expect(read(skillOf(mine))).toBe(theirs)
    expect(existsSync(join(old, 'skills'))).toBe(false)
    temporaryLeft()
    await until('both homes recorded', () => recorded().join() === [join(codexHome, 'skills'), join(other, 'skills')].sort().join(), 30_000, 50)

    // The person deletes the other home's skill: the next attach finds it gone and leaves it so.
    rmSync(join(other, 'skills', DIAL_SKILL_NAMES.codex), { recursive: true })
    await desk.unplug('E2E-A')
    await plugged(desk)
    await until('the deleted skill counted', () => leftRemoved() >= 1, 30_000, 50)
    expect(existsSync(skillOf(other))).toBe(false)

    // Taken before the disable: a scan may read the removal before the next attach does.
    const before = leftRemoved()
    expect(await device(d, ['codex', 'disable'])).toMatchObject({ code: 0, err: '' })
    expect(existsSync(skillOf(codexHome))).toBe(false)
    expect(existsSync(skillOf(other))).toBe(false)
    expect(read(skillOf(mine))).toBe(theirs)
    expect(JSON.parse(readFileSync(join(d.dataDir, 'dial-skill.json'), 'utf8'))).toEqual({ removed: { codex: true } })

    // Plugged in again: the removal is read (counted once, by this attach or a scan before it), and nothing is written.
    await desk.unplug('E2E-A')
    await plugged(desk)
    await until('the removal read', () => leftRemoved() > before && recorded().length === 0, 30_000, 50)
    expect(existsSync(skillOf(codexHome))).toBe(false)
    expect(existsSync(skillOf(other))).toBe(false)

    // Enabled, and an attach runs a scan: the same daemon, never restarted. The daemon's fake Codex is 0.160.0
    // (harness/fakeEngine.mjs), older than the plugin `enable` also sets up: the skill comes back, and the person is told.
    const wroteBefore = wrote()
    expect(await device(d, ['codex', 'enable'])).toMatchObject({ code: 1, err: `Codex ${MIN_CODEX} or later is needed.\n` })
    expect(read(skillOf(codexHome))).toBe(DIAL_SKILLS.codex)
    await desk.unplug('E2E-A')
    await plugged(desk)
    await until('the skill in the other home again', () => read(skillOf(other)) === DIAL_SKILLS.codex, 45_000, 100)
    // That scan's pass is over, so it read the temporary home too. The default home's skill is the one `enable` wrote:
    // the attach's pass writes nothing, and only the scan's reports.
    await until('that scan\'s report', () => wrote() > wroteBefore, 30_000, 50)
    temporaryLeft()
    expect(read(skillOf(mine))).toBe(theirs)
    noPathLogged(d)
  })

  it('Claude Code\'s disable stays through an attach, and its enable brings the plugin and the skill back', async () => {
    const { d, desk } = await fresh()
    const claudeHome = dirname(d.env.CLAUDE_PROJECTS_DIR!)
    // As the person would, from a shell whose Claude Code home is the daemon's.
    const shell = { CLAUDE_CONFIG_DIR: claudeHome }
    const leftRemoved = (): number => logLines(d, '[device] dial setup · claude · left removed').length
    await plugged(desk)
    await until('Claude Code\'s skill', () => read(skillOf(claudeHome, DIAL_SKILL_NAMES.claude)) === DIAL_SKILLS.claude, 45_000, 100)
    await until('the plugin recorded', () => setupRecord(d)?.plugin === VERSION, 30_000, 50)

    // Taken before the disable: a scan may read the removal before the next attach does.
    const before = leftRemoved()
    expect(await device(d, ['claude', 'disable'], shell)).toMatchObject({ code: 0, err: '' })
    expect(existsSync(skillOf(claudeHome, DIAL_SKILL_NAMES.claude))).toBe(false)
    expect(pluginOn(claudeHome)).toBe(false)
    const calls = pluginCalls(d)

    // Plugged in again: the removal is read, no `claude plugin` is run and no skill written.
    await desk.unplug('E2E-A')
    await plugged(desk)
    await until('the removal read', () => leftRemoved() > before && setupRecord(d)?.homes?.claude.length === 0, 30_000, 50)
    expect(pluginCalls(d)).toEqual(calls)
    expect(pluginOn(claudeHome)).toBe(false)
    expect(existsSync(skillOf(claudeHome, DIAL_SKILL_NAMES.claude))).toBe(false)

    expect(await device(d, ['claude', 'enable'], shell)).toMatchObject({ code: 0, err: '' })
    expect(pluginOn(claudeHome)).toBe(true)
    expect(read(skillOf(claudeHome, DIAL_SKILL_NAMES.claude))).toBe(DIAL_SKILLS.claude)
    expect(pluginCalls(d).filter((call) => call === INSTALL)).toEqual([INSTALL, INSTALL])
    noPathLogged(d)
  })

  it('Claude Code\'s plugin uninstalled with claude plugin stays uninstalled, and its skill goes', async () => {
    const { d, desk } = await fresh()
    const claudeHome = dirname(d.env.CLAUDE_PROJECTS_DIR!)
    await plugged(desk)
    await until('Claude Code\'s skill', () => read(skillOf(claudeHome, DIAL_SKILL_NAMES.claude)) === DIAL_SKILLS.claude, 45_000, 100)
    await until('the plugin recorded', () => !!setupRecord(d)?.plugin, 30_000, 50)

    // As the person would, from a shell whose Claude Code home is the daemon's.
    execFileSync(join(d.root, 'bin', 'claude'), ['plugin', 'uninstall', DIAL_PLUGIN_ID, '--scope', 'user'],
      { env: { ...d.env, CLAUDE_CONFIG_DIR: claudeHome }, stdio: 'ignore' })
    await desk.unplug('E2E-A')
    await plugged(desk)
    // The first pass that reads none once none has held a scan's minute (dialHomeSetup.ts NONE_HELD_MS), on a monotonic
    // clock no test moves: with scans a minute apart, 1-3 minutes after the attach.
    await until('Claude Code\'s skill gone', () => !existsSync(skillOf(claudeHome, DIAL_SKILL_NAMES.claude)), 150_000, 100)
    expect(pluginCalls(d).filter((call) => call === INSTALL)).toEqual([INSTALL])
    noPathLogged(d)
  }, 300_000)

  it('with the plugin not on, a Harness Claude agent brings Claude Code\'s skill', async () => {
    // Below MIN_CLAUDE (devices/claudePlugin.ts): the plugin's pass refuses this Claude Code, so its settings never read on.
    const { d, desk } = await fresh('2.1.200')
    const claudeHome = dirname(d.env.CLAUDE_PROJECTS_DIR!)
    const client = await LocalClient.connect(d)
    try {
      // As the desktop creates one.
      const cwd = join(d.projectsDir, 'in-harness')
      mkdirSync(cwd, { recursive: true })
      const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
      expect(created.error, JSON.stringify(created)).toBeUndefined()

      await plugged(desk)
      // The attach's pass, or the first scan a minute later when the devices' view of the agents landed after it.
      await until('Claude Code\'s skill', () => read(skillOf(claudeHome, DIAL_SKILL_NAMES.claude)) === DIAL_SKILLS.claude, 90_000, 100)
      expect(pluginCalls(d)).not.toContain(INSTALL)
      expect(pluginOn(claudeHome)).toBe(false)
      noPathLogged(d)
    } finally {
      client.close()
    }
  })

  it.runIf(!!process.env.E2E_REAL_CODEX)('a real Codex app-server\'s rollout gives its home', async () => {
    const codex = process.env.E2E_REAL_CODEX!
    const { d, desk: theDesk } = await fresh()
    const home = join(d.env.HOME!, 'codex-real'), work = join(d.root, 'work'), sessions = join(home, 'sessions')
    mkdirSync(home, { recursive: true })
    mkdirSync(work, { recursive: true })
    // No login and no model: the provider is a port where nothing listens.
    writeFileSync(join(home, 'config.toml'), `model_provider = "probe"

[model_providers.probe]
name = "probe"
base_url = "http://127.0.0.1:9/v1"
env_key = "PROBE_KEY"

[projects."${work}"]
trust_level = "trusted"
`)
    // A tmux server of the test's own, its socket under the root, and nothing of the developer's in the pane.
    const tmuxEnv = { HOME: d.env.HOME!, CODEX_HOME: home, PATH: d.tmux.env.PATH!, PROBE_KEY: 'none', TMUX_TMPDIR: d.root }
    const tmux = (...args: string[]): string => execFileSync('tmux', ['-L', 'dialskill', '-f', '/dev/null', ...args], { env: tmuxEnv }).toString()
    // Read before its server goes, and printed when the case fails.
    let screen = ''
    onTestFailed(() => { console.log(`---- the Codex pane\n${screen}`) })
    /** The app server Codex's pid file names, and its start read before the close. */
    let server: { pid: number; started: string | undefined } | undefined
    /** The updater Codex 0.172 records beside it, read the same way; null: Codex wrote no updater file. */
    let updater: { pid: number; started: string | undefined } | null | undefined
    try {
      tmux('new-session', '-d', '-s', 'codex', '-x', '200', '-y', '50', '-c', work, codex)
      // Its composer, `›` at a line's start, is drawn once Codex takes input; the banner comes before it.
      const composer = (): string[] => tmux('capture-pane', '-p', '-t', 'codex').split('\n').filter((line) => line.startsWith('› '))
      await until('Codex\'s composer', () => composer().length > 0, 30_000, 200)
      tmux('send-keys', '-t', 'codex', '-l', 'hi')
      await until('hi in the composer', () => composer().includes('› hi'), 10_000, 100)
      // Codex can read an Enter that follows typed keys closely as part of a paste, and keep `hi` in the composer: it
      // is pressed again while nothing is held, at most every 3 s.
      let entered = 0
      const held = await until('a rollout held under the Codex home', () => {
        if (Date.now() - entered >= 3_000) {
          tmux('send-keys', '-t', 'codex', 'Enter')
          entered = Date.now()
        }
        let pid = 0
        for (const line of daemonLsofLines(d, '-c', 'codex', '-c', 'Codex')) {
          if (line.startsWith('p')) pid = Number(line.slice(1))
          else if (line.startsWith(`n${sessions}/`) && /\/rollout-[^/]*\.jsonl$/.test(line)) return pid
        }
        return null
      }, 60_000, 250)
      const args = execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(held)]).toString()
      console.log(`the rollout's holder is an app-server: ${args.includes('app-server') ? 'yes' : 'no'}`)

      await plugged(theDesk)
      await until('the skill in the real Codex\'s home', () => read(skillOf(home)) === DIAL_SKILLS.codex, 45_000, 100)
      noPathLogged(d)
    } finally {
      try { screen = tmux('capture-pane', '-p', '-t', 'codex') } catch { /* gone */ }
      // Its pane, whose Codex writes into the daemon's root, gone before the daemon's close removes the root (#5028). One
      // still running is left to that close, which ends what names the root and fails on it: never this cleanup's error.
      await killServer(async (...args) => tmux(...args).trim()).catch(() => { /* left to the daemon's close */ })
      // Codex's app server outlives the pane: IsolatedDaemon.close() ends it through <home>/app-server-daemon/daemon.pid
      // (rootProcesses.ts), so the sweep is the one cleanup and this case proves it. Its start, read before, tells it
      // from a process given its pid since.
      // A pid file missing or cut short fails the case below, never this cleanup, which would hide the case's own error.
      try {
        const { pid } = JSON.parse(readFileSync(join(home, 'app-server-daemon', 'daemon.pid'), 'utf8')) as { pid: number }
        server = { pid, started: startTimes([pid]).get(pid) }
      } catch { /* no server read: the expect below says so */ }
      try {
        const { pid } = JSON.parse(readFileSync(join(home, 'app-server-daemon', 'daemon-updater.pid'), 'utf8')) as { pid: number }
        updater = { pid, started: startTimes([pid]).get(pid) }
      } catch (error) {
        // Missing: Codex wrote none. One cut short stays unread, and the expect below says so.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') updater = null
      }
      // The desk first: its close writes dials.json in the root the daemon's close removes. Each is cleared once closed, so
      // afterEach closes neither again.
      await theDesk.close()
      desk = undefined
      await d.close()
      daemon = undefined
    }
    expect(server?.started, 'the Codex app server its pid file names, running before the close').toBeDefined()
    expect(startTimes([server!.pid]).get(server!.pid), 'the Codex app server after the close').not.toBe(server!.started)
    // A Codex before 0.172 writes no updater file; one it recorded and that ran before the close is gone after it.
    if (updater !== null) {
      expect(updater, 'the Codex updater its pid file names').toBeDefined()
      if (updater!.started !== undefined) expect(startTimes([updater!.pid]).get(updater!.pid), 'the Codex updater after the close').not.toBe(updater!.started)
    }
  })
})
