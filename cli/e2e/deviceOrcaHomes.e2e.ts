/**
 * Orca's account homes on the dial (docs/plans/2026-11-17-new-user-onboarding-design.md, "C. Orca homes"), on the real
 * daemon with a fake dial on the desk (harness/desk.ts) and a fake `orca` (harness/fakeOrca.ts) that lists homes of the
 * test's own:
 * - Claude Code in an Orca account's home, where Harness put no hooks, is found by the open scan and named from that
 *   home's process record;
 * - with a dial attached, an Orca account's Codex home gets the dial skill, with no command run;
 * - with a dial attached, Claude Code's plugin is turned on in each Orca account's home and recorded, once: one the person
 *   turned off stays off; `harness device claude disable` turns every home off and `enable` turns them on again;
 * - with no answer from Orca, the default home's sessions are listed as before.
 * No log line names an account's home or email.
 *
 * The daemon's open scan sees only files under the test's root (harness/daemon.ts `create`): with a dial attached, it
 * would otherwise see a Codex the developer runs and write into their real home.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { DIAL_PLUGIN_ID, DIAL_SKILLS, DIAL_SKILL_NAMES } from '../src/devices/dialSkill.js'
import { orcaBinary } from '../src/devices/orcaHomes.js'
import { resolveBinaryOnPath } from '../src/lib/binaryOnPath.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import type { DialMessage, FakeDial } from './harness/fakeDial.js'
import { FakeOrca } from './harness/fakeOrca.js'
import { fileBundle } from './harness/fileBundle.js'
import { Outside } from './harness/outsideAgent.js'

/** The open scan's report of the one session it found: counts and its time, nothing else. */
const FOUND_ONE = /\[observed\] scan · 1 found · \d+ app known · \d+ named · \d+ answered · \d+ ms/

// The daemons and the commands on a build: from the sources the CLI carries no plugin to set up.
const bundle = fileBundle()
const INSTALL = `plugin install ${DIAL_PLUGIN_ID} --scope user`
const ENABLE = `plugin enable ${DIAL_PLUGIN_ID} --scope user`

/**
 * An Orca account's Claude Code home, as Orca makes one: its `projects` and `plugins` links to the default home's, its
 * settings and sessions its own.
 */
function orcaClaudeHome(d: IsolatedDaemon, name = 'orca-claude'): string {
  const home = join(d.env.HOME!, name)
  const plugins = join(dirname(d.env.CLAUDE_PROJECTS_DIR!), 'plugins')
  mkdirSync(home, { recursive: true })
  mkdirSync(plugins, { recursive: true })
  symlinkSync(d.env.CLAUDE_PROJECTS_DIR!, join(home, 'projects'))
  symlinkSync(plugins, join(home, 'plugins'))
  return home
}

const read = (file: string): string | null => existsSync(file) ? readFileSync(file, 'utf8') : null
/** Each `claude plugin` call the daemon's fake Claude Code and the command's took, one line of its words. */
const pluginCalls = (d: IsolatedDaemon): string[] => read(join(d.root, 'claude-plugin-calls'))?.split('\n').filter(Boolean) ?? []
const setupRecord = (d: IsolatedDaemon): { plugin?: string; pluginHomes?: string[] } | null => {
  const text = read(join(d.dataDir, 'dial-setup.json'))
  return text === null ? null : JSON.parse(text)
}
/** Whether the plugin is on in [claudeHome]'s user settings, Claude Code's own record. */
const pluginOn = (claudeHome: string): boolean =>
  JSON.parse(read(join(claudeHome, 'settings.json')) ?? '{}').enabledPlugins?.[DIAL_PLUGIN_ID] === true
/** Whether the plugin is installed in [claudeHome]'s `plugins`, as the fake Claude Code keeps it. */
const pluginInstalled = (claudeHome: string): boolean =>
  JSON.parse(read(join(claudeHome, 'plugins', 'fake-plugin-state.json')) ?? '{"installed":[]}').installed.includes(DIAL_PLUGIN_ID)
/** The Orca launcher a daemon on Linux finds on [d]'s PATH, `orca-ide` before `orca`, by the devices' own lookup. */
const linuxOrcaOn = (d: IsolatedDaemon): string | null =>
  orcaBinary({ platform: 'linux', onPath: (name, accept) => resolveBinaryOnPath(name, d.env, accept), exists: existsSync })

/**
 * A turn, so its conversation is on disk: the scan lists only a session with one. No hook of Harness's runs in an Orca
 * home, so the turn's end is read in its transcript, which the link puts in the default home's projects folder.
 */
async function turn(d: IsolatedDaemon, engine: Outside): Promise<void> {
  engine.type('before the dial')
  const projects = d.env.CLAUDE_PROJECTS_DIR!
  await until('its answer in its transcript', () => readdirSync(projects, { recursive: true }).map(String)
    .filter((path) => path.endsWith(`${engine.sessionId}.jsonl`))
    .some((path) => readFileSync(join(projects, path), 'utf8').includes('"type":"assistant"')), 30_000, 100)
}

describe('Orca\'s account homes on the dial', () => {
  let daemon: IsolatedDaemon | undefined
  let desk: Desk | undefined
  const outside: Outside[] = []
  const children: ChildProcess[] = []
  afterEach(async () => {
    for (const engine of outside.splice(0)) await engine.close()
    for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await desk?.close()
    await daemon?.close()
    daemon = undefined
    desk = undefined
  })

  /** A daemon with a dial port on the desk. [claudeVersion]: its fake Claude Code's, one recent enough for the plugin. */
  const fresh = async (before: (d: IsolatedDaemon) => void = () => {}, claudeVersion?: string): Promise<{ d: IsolatedDaemon; desk: Desk }> => {
    const d = await IsolatedDaemon.create({ scriptPath: bundle.path, env: { CABLE_DISABLE: 'false' }, claudeVersion })
    daemon = d
    const file = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = file
    writeFileSync(file, '[]')
    const theDesk = new Desk(file)
    desk = theDesk
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })
    before(d)
    await d.start()
    // Claude Code started by hand reads its hooks once, as it starts: they must be in by then.
    await d.hooksInstalled(['claude'])
    return { d, desk: theDesk }
  }
  const plugged = async (theDesk: Desk): Promise<FakeDial> => {
    const dial = await theDesk.plug('E2E-A', 'e2:e0:00:00:00:0a')
    await dial.next((m) => m.t === 'agents.end', 45_000, 'the first list')
    return dial
  }
  /** The real command, with the daemon's environment and its Claude Code home, as the person would run it. */
  async function device(d: IsolatedDaemon, words: string[]): Promise<{ code: number | null; err: string }> {
    const env = { ...d.env, CLAUDE_CONFIG_DIR: dirname(d.env.CLAUDE_PROJECTS_DIR!) }
    const child = spawn(process.execPath, [bundle.path, 'device', ...words], { cwd: d.root, env, stdio: ['ignore', 'ignore', 'pipe'] })
    children.push(child)
    let err = ''
    child.stderr!.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
    return { code, err }
  }
  /**
   * Two Orca accounts' Claude Code homes, listed by the fake `orca`, and a dial plugged in: each home's plugin on.
   * [unplugged] runs on the started daemon before the dial comes.
   */
  type OrcaPlugins = { d: IsolatedDaemon; desk: Desk; a: string; b: string }
  const orcaPluginsOn = async (unplugged?: (d: IsolatedDaemon, b: string) => Promise<void>): Promise<OrcaPlugins> => {
    let a = '', b = ''
    const { d, desk } = await fresh((d) => {
      a = orcaClaudeHome(d, 'orca-a')
      b = orcaClaudeHome(d, 'orca-b')
      FakeOrca.install(d).accounts({ claude: [a, b] })
    }, '2.1.287')
    await unplugged?.(d, b)
    await plugged(desk)
    await until('the plugin on in both Orca homes', () => pluginOn(a) && pluginOn(b), 45_000, 100)
    await until('both Orca homes recorded', () => [...setupRecord(d)?.pluginHomes ?? []].sort().join() === [a, b].join(), 30_000, 50)
    return { d, desk, a, b }
  }
  /** Its row on the dial, once one is sent. */
  const listed = (dial: FakeDial, engine: Outside, what: string, test: (row: DialMessage) => boolean = () => true): Promise<DialMessage> =>
    dial.next((m) => m.t === 'agent' && m.id === engine.id && test(m), 45_000, what)

  it('Claude Code in an Orca account\'s home is found by the scan', async () => {
    let home = ''
    const { d, desk } = await fresh((d) => {
      home = orcaClaudeHome(d)
      FakeOrca.install(d).accounts({ claude: [home] })
    })
    // No dial yet, so no devices process, and no hook of Harness's in that home: only the scan can find it.
    const engine = await Outside.startIn(d, 'in-orca-home', home, {})
    outside.push(engine)
    await turn(d, engine)
    const dial = await plugged(desk)
    expect(await listed(dial, engine, 'the agent in the Orca home listed')).toMatchObject({ name: 'in-orca-home', engine: 'claude' })
    const log = d.log()
    expect(log).toContain('[observed] orca homes · 1 claude · 0 codex')
    expect(log).toMatch(FOUND_ONE)
    expect(log).not.toContain('example.invalid')
    expect(log).not.toContain(home)
  })

  it('the name the person gave it is read from that home\'s record', async () => {
    let home = ''
    const { d, desk } = await fresh((d) => {
      home = orcaClaudeHome(d)
      FakeOrca.install(d).accounts({ claude: [home] })
    })
    const engine = await Outside.startIn(d, 'in-orca-home', home, {})
    outside.push(engine)
    await turn(d, engine)
    await engine.named(d, 'Tho 7f3a91c2', { nameSource: 'user' })
    const dial = await plugged(desk)
    await listed(dial, engine, 'the agent by the name it was given', (row) => row.name === 'Tho 7f3a91c2')
    expect(d.log()).not.toContain('7f3a91c2')
  })

  it('with a dial attached, an Orca Codex home gets the dial skill', async () => {
    let home = ''
    const { d, desk } = await fresh((d) => {
      home = join(d.env.HOME!, 'orca-codex')
      mkdirSync(home, { recursive: true })
      FakeOrca.install(d).accounts({ codex: [home] })
    })
    // No command run: the dial's first attach sets Codex up (docs/plans/2026-11-17-dial-agents-always-on-design.md).
    await plugged(desk)
    const skill = join(home, 'skills', DIAL_SKILL_NAMES.codex, 'SKILL.md')
    await until('the skill in the Orca Codex home', () => existsSync(skill) && readFileSync(skill, 'utf8') === DIAL_SKILLS.codex, 45_000, 100)
    expect(d.log()).toContain('[observed] orca homes · 0 claude · 1 codex')
    expect(d.log()).not.toContain('example.invalid')
    expect(d.log()).not.toContain(home)
  })

  it('with no answer from Orca the default home\'s sessions are listed as before', async () => {
    // The harness's own `orca`, which exits 1 for everything.
    const { d, desk } = await fresh()
    const engine = await Outside.start(d, 'in-default-home', { TERM_PROGRAM: 'ghostty' })
    outside.push(engine)
    await turn(d, engine)
    const dial = await plugged(desk)
    expect(await listed(dial, engine, 'the agent in the default home listed')).toMatchObject({ name: 'in-default-home', engine: 'claude' })
    const log = d.log()
    expect(log).toContain('[observed] orca homes · not read · failed')
    expect(log).toMatch(FOUND_ONE)
  })

  // Orca's Linux .deb links /usr/bin/orca-ide, which a daemon on Linux takes before any `orca`, and /usr/bin is on the
  // daemon's PATH: the harness's refusing stub must answer to that name too.
  it('on Linux the daemon\'s PATH answers `orca-ide` with the harness\'s stub, never the computer\'s Orca', async () => {
    const d = await IsolatedDaemon.create()
    daemon = d
    const found = linuxOrcaOn(d)
    expect(found).toBe(join(dirname(d.env.CLAUDE_PATH!), 'orca-ide'))
    expect(realpathSync(found!)).toBe(realpathSync(d.env.HARNESS_ORCA_APP_BIN!))
  })

  // Every session here may run inside the real Orca: with no launcher on its PATH, a daemon on a Mac runs the Orca app's
  // own, and the harness names its fake as that app's (harness/daemon.ts). Linux has no app to fall back on.
  it('with no Orca launcher on its PATH the daemon asks the harness\'s Orca app, never the computer\'s', async (context) => {
    let home = ''
    let orca: FakeOrca | undefined
    const { d, desk } = await fresh((d) => {
      const link = join(dirname(d.env.CLAUDE_PATH!), 'orca')
      // Checked before anything starts: a daemon with no app of the harness's would run the computer's.
      expect(d.env.HARNESS_ORCA_APP_BIN).toBe(readlinkSync(link))
      home = join(d.env.HOME!, 'orca-codex')
      mkdirSync(home, { recursive: true })
      orca = FakeOrca.install(d)
      orca.accounts({ codex: [home] })
      rmSync(link)
      rmSync(join(dirname(link), 'orca-ide'))
      // With the harness's links gone, the rest of its PATH is the system's folders: on a Linux computer with Orca's
      // .deb, /usr/bin/orca-ide is a launcher there, and the daemon would ask the computer's Orca. Not this case.
      if (linuxOrcaOn(d) !== null) context.skip('an Orca launcher is in this computer\'s system folders')
    })
    await plugged(desk)
    if (process.platform === 'darwin') {
      const skill = join(home, 'skills', DIAL_SKILL_NAMES.codex, 'SKILL.md')
      await until('the skill in the Orca Codex home', () => existsSync(skill), 45_000, 100)
      expect(orca!.log().map((run) => run.argv.slice(1).join(' '))).toContain('account list --json')
    } else {
      await until('Orca not found', () => d.log().includes('[observed] orca homes · not read · no orca'), 45_000, 100)
    }
  })

  it('with a dial attached, the plugin is turned on in each Orca account\'s home and recorded', async () => {
    const { d, a, b } = await orcaPluginsOn()
    const claudeHome = dirname(d.env.CLAUDE_PROJECTS_DIR!)
    // The default home's install first: an Orca home's plugin is its files.
    expect(pluginOn(claudeHome)).toBe(true)
    expect(pluginCalls(d).filter((call) => call === INSTALL)).toEqual([INSTALL])
    expect(pluginCalls(d).filter((call) => call === ENABLE)).toEqual([ENABLE, ENABLE])
    expect(pluginCalls(d).indexOf(INSTALL)).toBeLessThan(pluginCalls(d).indexOf(ENABLE))
    const log = d.log()
    expect(log).toContain('[observed] orca homes · 2 claude · 0 codex')
    expect(log).not.toContain('example.invalid')
    expect(log).not.toContain(a)
    expect(log).not.toContain(b)
  })

  it('a home the person turned off stays off', async () => {
    // Two sessions in the other account, where Harness put no hooks, so only a scan lists one, and only once its first
    // turn is on disk. Both started before the dial: the scan's look at the processes is kept up to 5 s, and one started
    // after the attach's scan may be missing from the replug's; a pane opened after an unplug took the dial's
    // pseudo-terminal.
    let first: Outside | undefined
    let engine: Outside | undefined
    const { d, desk, a, b } = await orcaPluginsOn(async (started, home) => {
      first = await Outside.startIn(started, 'first-in-orca-home', home, {})
      outside.push(first)
      engine = await Outside.startIn(started, 'in-orca-home', home, {})
      outside.push(engine)
      await turn(started, first)
    })
    // A scan already started runs on after an unplug, and logs only when it lists a session: the attach's lists the
    // first session, so its line says it is over. The other's turn, taken after it, can then be listed by the replug's
    // scan alone.
    const scans = (): number => d.log().split('\n').filter((line) => FOUND_ONE.test(line)).length
    await until('the first attach\'s scan', () => scans() > 0, 45_000, 100)
    // As /plugin would, in that account's Claude Code.
    execFileSync(d.env.CLAUDE_PATH!, ['plugin', 'disable', DIAL_PLUGIN_ID, '--scope', 'user'], { env: { ...d.env, CLAUDE_CONFIG_DIR: a }, stdio: 'ignore' })
    expect(pluginOn(a)).toBe(false)
    const calls = pluginCalls(d).length
    await desk.unplug('E2E-A')
    await turn(d, engine!)
    const before = scans()
    await plugged(desk)
    // Its line comes once that scan's pass has run, and the attach's before it.
    await until('the attach\'s scan', () => scans() > before, 45_000, 100)
    expect(pluginOn(a)).toBe(false)
    expect(pluginOn(b)).toBe(true)
    expect(pluginCalls(d).slice(calls).filter((call) => call === ENABLE)).toEqual([])
  })

  it('disable turns every home off, and enable turns them on again', async () => {
    const { d, a, b } = await orcaPluginsOn()
    const claudeHome = dirname(d.env.CLAUDE_PROJECTS_DIR!)
    // The command's PATH is the daemon's: it asks the same fake `orca`.
    expect(await device(d, ['claude', 'disable'])).toMatchObject({ code: 0, err: '' })
    expect([pluginOn(a), pluginOn(b), pluginOn(claudeHome)]).toEqual([false, false, false])
    expect(pluginInstalled(claudeHome)).toBe(false)

    expect(await device(d, ['claude', 'enable'])).toMatchObject({ code: 0, err: '' })
    expect([pluginOn(a), pluginOn(b), pluginOn(claudeHome)]).toEqual([true, true, true])
    expect(d.log()).not.toContain(a)
  })
})
