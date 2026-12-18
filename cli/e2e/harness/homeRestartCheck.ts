/**
 * A harness brought to another home and back to the machine's default one (`agent_restart`'s `home`), for a daemon however it
 * is started and whatever holds its panes: restartHomeWindows.e2e.ts runs it on Windows' pty host. What restartHome.e2e.ts
 * proves on Unix with a gate in the pane's shell profile has no part here: Windows starts an engine through no shell.
 *
 * The fake engines (fakeEngineWindows.mjs) note each launch with the home variables it was given, so every claim about an
 * engine's environment is read from the engine itself. A failing case prints the step it was at, those notes, the hooks,
 * the panes' screens and the daemon's log: the tester sends that back.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expect, it, onTestFailed } from 'vitest'
import { sid } from '../../src/lib/log.js'
import type { LocalClient } from './client.js'
import { until, type EngineConfig } from './daemon.js'
import { copyConversation, linkHome, refuseResumes, signIn, timesSaid, transcriptOf, type Home, type HomeEngine } from './movedHomes.js'

type Row = Record<string, any>

/** What fakeEngineWindows.mjs takes besides the fake engine's own config. */
export interface NotedEngineConfig extends EngineConfig {
  /** The file each launch is noted in. */
  starts: string
  /** The folder the made-up homes are in, with a name no other path has. */
  homes: string
}

/** One launch of an engine, as fakeEngineWindows.mjs notes it. */
interface Start {
  engine: HomeEngine
  pid: number
  args: string[]
  cwd: string
  pane: string | null
  env: { CLAUDE_CONFIG_DIR: string | null; CODEX_HOME: string | null; CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: string | null }
  /** The variables whose value holds a made-up home's folder: their names alone. */
  homeNames: string[]
}

/** The daemon under test and the panes it has. */
export interface HomeBed {
  config: NotedEngineConfig
  /** The daemon's own default home of each engine. */
  defaultHome(engine: HomeEngine): Home
  /** The folder the harnesses' own folders are made in. */
  projects: string
  log(): string
  window: LocalClient
  tool: LocalClient
  /** `/api/status`. */
  status(): Promise<{ attaching: unknown[]; attachQueue: number }>
  /** What [pane] shows, with some lines above it, without colours. */
  screen(pane: string): Promise<string>
  /** Every pane's screen. */
  screens(): Promise<string>
  type(pane: string, text: string): Promise<void>
  /** The line for the pane's shell that says `dialog=[<CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG>] of-b=[<how many variables hold [b]>]`. */
  shellLine(b: string): string
  close(): Promise<void>
}

const homeField = (engine: HomeEngine) => engine === 'claude' ? 'claudeHome' : 'codexHome'
const homeVariable = (engine: HomeEngine) => engine === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const tail = (text: string, lines: number): string => text.split(/\r?\n/).slice(-lines).join('\n')
const read = (file: string): string => existsSync(file) ? readFileSync(file, 'utf8') : ''

/** [folder] as the file system names it: the daemon and Codex may name a home by its real path, and Windows has short names and
 *  ignores case. Null for none. */
const real = (folder: string | null | undefined): string | null => folder ? realpathSync.native(folder) : null

/** One harness of [engine] on the default home A, and the home B it can go to. */
class Check {
  agentId = ''
  sessionId = ''
  cwd = ''
  private at = 'before the first step'
  private launchedAt = 0
  private constructor(readonly on: HomeBed, readonly engine: HomeEngine, readonly a: Home, readonly b: Home) {}

  /** Started on A, with one finished turn. */
  static async begin(on: HomeBed, engine: HomeEngine, name: string): Promise<Check> {
    const a = on.defaultHome(engine)
    const folder = join(on.config.homes, `${name}-b`), trust = join(folder, engine === 'claude' ? '.claude.json' : 'config.toml')
    const check = new Check(on, engine, a, { home: folder, files: folder, settings: folder, trust })
    const logged = on.log().length
    onTestFailed(async () => { await check.explain(logged) })
    mkdirSync(folder, { recursive: true })
    writeFileSync(trust, engine === 'claude' ? '{"numStartups":1}' : '# made up\n')
    mkdirSync(a.settings, { recursive: true })
    signIn(a, 'first@example.invalid')
    signIn(check.b, 'second@example.invalid')

    check.step('B joins the daemon\'s list of homes')
    await linkHome(on.window, engine, folder)

    check.step('a harness is created on the default home')
    check.cwd = join(on.projects, name)
    mkdirSync(check.cwd, { recursive: true })
    check.launchedAt = logged
    const created = await on.window.request('agent_create', { engine, cwd: check.cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    check.agentId = created.agent.id

    check.step('its SessionStart hook tells the daemon its conversation')
    const row = await until('the harness on its conversation: no hook of its engine reached the daemon', async () => {
      const now = await check.row()
      return now?.sessionId && now.status === 'active' ? now : null
    }, 90_000, 100)
    check.sessionId = row.sessionId
    await check.attached()

    check.step('its first turn')
    await on.window.turn(check.agentId, 'before the move', 60_000)
    return check
  }

  step(what: string): void { this.at = what }

  row = async (): Promise<Row> => (await this.on.window.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000))
    .agents.find((agent) => agent.id === this.agentId)!

  /** Every launch in this harness's folder, in order. */
  starts = (): Start[] => read(this.on.config.starts).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Start)
    .filter((start) => basename(start.cwd) === basename(this.cwd)) // a path's folders can be spelled two ways, short names on Windows
  running = (): number[] => this.starts().map((start) => start.pid).filter(alive)
  said = (at: Home, text: string): number => timesSaid(this.engine, at, this.sessionId, text)

  /** The daemon follows the conversation of the engine launched last: a turn that ends before it does is told to no window. */
  private async attached(): Promise<void> {
    await until('the daemon to read the conversation', () => this.on.log().slice(this.launchedAt).includes(`[agent] ${sid(this.agentId)} attached · engine=`), 60_000, 50)
    await until('no attach left', async () => {
      const status = await this.on.status()
      return !status.attaching.length && !status.attachQueue
    }, 30_000, 50)
  }

  /** Copied as the accounts service copies it: once the daemon calls the harness idle. Every restart is asked after this: a hook
   *  of the turn before can still be held, and a restart is refused until it is let go (SESSION_NOT_IDLE, `unknown`). */
  async copy(from: Home, to: Home): Promise<number> {
    const { sessionId, createdAt } = await this.row()
    let last: unknown
    await until('the harness to be idle', async () => {
      last = (await this.on.window.request('agent_close', { agentId: this.agentId, sessionId, createdAt, mode: 'inspect' })).activity
      return last === 'idle'
    }, 45_000, 100).catch((error: Error) => { throw new Error(`${error.message}; the daemon calls it ${JSON.stringify(last)}`) })
    return copyConversation(this.engine, from, to, this.sessionId)
  }

  ask(to: Home, transcriptBytes: number, creationId: string): Promise<Row> {
    this.launchedAt = this.on.log().length
    return this.on.tool.request('agent_restart', { agentId: this.agentId, home: to.home, sessionId: this.sessionId, transcriptBytes, creationId }, 120_000)
  }

  /** The launch the harness runs in now: one engine, in the pane and conversation it was in, on [at] by its own environment. */
  async runsOn(at: Home, launches: number): Promise<Start> {
    await until('one engine, its start noted', () => this.starts().length === launches && this.running().length === 1, 30_000, 50)
    const starts = this.starts(), now = starts.at(-1)!
    expect(this.running()).toEqual([now.pid])
    expect(now.pane).toBe(starts[0].pane)
    if (launches > 1) expect(now.args).toContain(this.sessionId)
    this.homeIs(now, at)
    const row = await this.row()
    expect(row).toMatchObject({ id: this.agentId, sessionId: this.sessionId, status: 'active' })
    // The machine's default: Codex's row names it, Claude Code's does not.
    expect(real(row[homeField(this.engine)])).toBe(real(at.home ?? (this.engine === 'codex' ? at.files : null)))
    await this.attached()
    return now
  }

  /** What [start] was given of homes. Claude Code's account screen is off in every run (engines/claude/launch.ts), on A too. */
  homeIs(start: Start, at: Home): void {
    expect(start.env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG).toBe(this.engine === 'claude' ? '1' : null)
    if (at.home) {
      expect(real(start.env[homeVariable(this.engine)])).toBe(real(at.home))
      expect(start.homeNames).toEqual([homeVariable(this.engine)])
      return
    }
    expect(start.homeNames, 'variables that still hold a made-up home').toEqual([])
    // The daemon under test has a CODEX_HOME of its own, the default one, which its panes inherit: that or none.
    if (this.engine === 'claude') expect(start.env.CLAUDE_CONFIG_DIR).toBeNull()
    else expect([null, real(at.files)]).toContain(real(start.env.CODEX_HOME))
  }

  /** A message is answered on [at], and only there. */
  async answers(at: Home, text: string): Promise<void> {
    await this.on.window.turn(this.agentId, text, 60_000)
    const other = at === this.a ? this.b : this.a
    expect([this.said(at, text), this.said(other, text)]).toEqual([1, 0])
  }

  private async explain(logged: number): Promise<void> {
    const starts = this.starts(), hooks = tail(read(this.on.config.hookLog), 40)
    const screens = await this.on.screens().catch((error) => `not read: ${String(error)}`)
    console.log([`==== FAILED at: ${this.at}`,
      `==== engines started (${starts.length}; running: ${this.running().join(', ') || 'none'})`, ...starts.map((start) => JSON.stringify(start)),
      '==== hooks', hooks || 'none ran', '==== panes', screens, '==== daemon log', tail(this.on.log().slice(logged), 200)].join('\n'))
  }
}

/** The cases, for [engine], on the bed [on] gives. */
export function homeRestartCases(engine: HomeEngine, on: () => HomeBed): void {
  it('goes to another home in the same conversation and pane, and back to the default one, leaving nothing of it behind', { timeout: 360_000 }, async () => {
    const m = await Check.begin(on(), engine, 'moves')
    const first = await m.runsOn(m.a, 1)
    expect(m.said(m.a, 'before the move')).toBe(1)

    m.step('the restart into B')
    const bytes = await m.copy(m.a, m.b)
    const there = await m.ask(m.b, bytes, randomUUID())
    expect(there, JSON.stringify(there)).toMatchObject({ state: 'created', resumed: true, agent: { id: m.agentId, sessionId: m.sessionId } })
    expect(real(there.agent[homeField(engine)])).toBe(real(m.b.home))
    m.step('the engine on B')
    await m.runsOn(m.b, 2)
    expect(alive(first.pid)).toBe(false)
    m.step('a turn on B')
    await m.answers(m.b, 'on the other home')

    m.step('the restart back into the default home')
    const back = await m.ask(m.a, await m.copy(m.b, m.a), randomUUID())
    expect(back, JSON.stringify(back)).toMatchObject({ state: 'created', resumed: true, agent: { id: m.agentId, sessionId: m.sessionId } })
    m.step('the engine back on the default home')
    const last = await m.runsOn(m.a, 3)
    m.step('a turn back on the default home')
    await m.answers(m.a, 'back on the first')
    expect([m.said(m.a, 'before the move'), m.said(m.a, 'on the other home')]).toEqual([1, 1])

    m.step('the engine leaves, and its pane is a shell')
    on().window.send('message', { agentId: m.agentId, content: '!exit' })
    await until('the pane to say that it is a shell now', async () => (await on().screen(last.pane!)).includes('This pane is a shell now'), 60_000, 200)
    await on().type(last.pane!, `${on().shellLine('moves-b')}\r`)
    const told = await until('the shell to say what it was given', async () =>
      /dialog=\[(.*?)\] of-b=\[(\d+)\]/.exec(await on().screen(last.pane!)), 60_000, 200)
    expect({ dialog: told[1], ofB: told[2] }).toEqual({ dialog: '', ofB: '0' })
  })

  it('comes back on the default home when the other one refuses the conversation', { timeout: 300_000 }, async () => {
    const m = await Check.begin(on(), engine, 'refused')
    refuseResumes(m.b)
    m.step('the restart into B, where the engine ends at once')
    const creationId = randomUUID(), failed = { state: 'failed', failure: { code: 'RESTART_FAILED', reason: 'old_home' } }
    const answer = await m.ask(m.b, await m.copy(m.a, m.b), creationId)
    expect(answer, JSON.stringify(answer)).toMatchObject(failed)
    expect(await on().tool.request('agent_create_status', { creationId })).toMatchObject(failed)
    m.step('the engine back on the default home')
    await m.runsOn(m.a, 3)
    m.homeIs(m.starts()[1], m.b)
    m.step('a turn on the default home')
    await m.answers(m.a, 'after it came back')
  })

  it('is refused, with nothing stopped, when the copy is not the size that was asked', { timeout: 240_000 }, async () => {
    const m = await Check.begin(on(), engine, 'size')
    const before = await m.runsOn(m.a, 1), bytes = await m.copy(m.a, m.b)
    appendFileSync(transcriptOf(engine, m.b, m.sessionId)!, '\n')
    m.step('the restart that names another size')
    const answer = await m.ask(m.b, bytes, randomUUID())
    expect(answer, JSON.stringify(answer)).toMatchObject({ state: 'failed', failure: { code: 'CONVERSATION_NOT_COPIED' } })
    expect(m.running()).toEqual([before.pid])
    expect(m.starts()).toHaveLength(1)
    m.step('a turn in the engine that was left running')
    await m.answers(m.a, 'after the refusal')
  })
}
