/**
 * A daemon whose processes a test ends at a step of an agent's switch to another account (accountSwitchEdges.e2e.ts).
 * System default's account is the one that comes to its limit, and an added one has room. The engines are the fakes
 * (fakeEngine.mjs) and each account is made up: nobody signs in to anything.
 */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect } from 'vitest'
import type { AccountState, SwitchRecord } from '../../src/accounts/types.js'
import { harnessPath } from '../../src/config/harnessHome.js'
import { LocalClient } from './client.js'
import { fakeEngineShim, IsolatedDaemon, until } from './daemon.js'
import { defaultHome, enginesOf, resumesOf, saidIn, timesSaid, transcriptOf, type Home, type HomeEngine } from './movedHomes.js'

export type Json = Record<string, any>
export const ENGINES: readonly HomeEngine[] = ['claude', 'codex']
const MESSAGE = 'Continue where you left off. Use the same models as before, subagents too.'

/** What a test ends. */
export type Process = 'the edge host' | 'the whole daemon'

/** Where a switch is, as its record on the disk says: `said` once the message was left for the core, `over` once there is no
 *  record. */
export type Step = SwitchRecord['step'] | 'said' | 'over'

/**
 * The accounts service held at a step of a switch: once that step is in `accounts-state.json` and before anything of it is
 * done, or just before it is written there. So whatever is ended then is ended at that step, however fast the computer is.
 * Each process of the daemon loads this by NODE_OPTIONS, and it changes nothing but that one file's rename, which only the
 * accounts service makes. What is held stays so until the test ends its process, or lets it go (`release`).
 */
export class StepGate {
  private constructor(private readonly folder: string) {}

  /** Before the daemon starts. */
  static install(d: IsolatedDaemon): StepGate {
    const folder = join(d.root, 'step-gate'), preload = join(folder, 'preload.mjs')
    mkdirSync(folder, { mode: 0o700 })
    writeFileSync(preload, `import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import promises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
const armed = ${JSON.stringify(join(folder, 'armed'))}, held = ${JSON.stringify(join(folder, 'held'))}, released = ${JSON.stringify(join(folder, 'released'))}
const read = (file) => { try { return readFileSync(file, 'utf8') } catch { return null } }
const stepIn = (file) => {
  const [record] = JSON.parse(read(file) ?? '{}').switches ?? []
  return !record ? 'over' : record.said ? 'said' : record.step
}
const { rename } = promises
promises.rename = async (from, to) => {
  const [when, step] = String(to).endsWith('/accounts-state.json') ? read(armed)?.split(' ') ?? [] : []
  if (!step || stepIn(from) !== step || stepIn(to) === step) return rename(from, to)
  rmSync(armed)
  if (when === 'after') await rename(from, to)
  writeFileSync(held, String(process.pid))
  while (!existsSync(released)) await new Promise((done) => setTimeout(done, 20))
  if (when === 'before') await rename(from, to)
}
syncBuiltinESMExports()
`)
    d.env.NODE_OPTIONS = `--import=${pathToFileURL(preload).href}`
    return new StepGate(folder)
  }

  /** Holds the next switch that comes to [step]. */
  arm(when: 'before' | 'after', step: Step): void {
    rmSync(join(this.folder, 'released'), { force: true })
    writeFileSync(join(this.folder, 'held'), '')
    writeFileSync(join(this.folder, 'armed'), `${when} ${step}`)
  }

  /** The process that is held, once it is. */
  held(): Promise<number> {
    return until('the switch to be held at its step', () => Number(readFileSync(join(this.folder, 'held'), 'utf8')), 60_000, 5)
  }

  /** It goes on from there. */
  release(): void { writeFileSync(join(this.folder, 'released'), '') }
}

/** The accounts service held at a rename of the move of an earlier release's Codex conversations (src/accounts/codexHistory.ts),
 *  as StepGate holds it at a step. */
export class MoveGate {
  private constructor(private readonly folder: string) {}

  /** Before the daemon starts. */
  static install(d: IsolatedDaemon): MoveGate {
    const folder = join(d.root, 'move-gate'), preload = join(folder, 'preload.mjs')
    mkdirSync(folder, { mode: 0o700 })
    writeFileSync(preload, `import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import promises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
const armed = ${JSON.stringify(join(folder, 'armed'))}, held = ${JSON.stringify(join(folder, 'held'))}
const read = (file) => { try { return readFileSync(file, 'utf8') } catch { return null } }
const { rename } = promises
promises.rename = async (from, to) => {
  const [when, name] = read(armed)?.split(' ') ?? []
  if (!name || !String(to).endsWith(name)) return rename(from, to)
  rmSync(armed)
  if (when === 'after') await rename(from, to)
  writeFileSync(held, String(process.pid))
  return new Promise(() => {})
}
syncBuiltinESMExports()
`)
    d.env.NODE_OPTIONS = `--import=${pathToFileURL(preload).href}`
    return new MoveGate(folder)
  }

  /** Holds the next rename to a path that ends in [name]. */
  arm(when: 'before' | 'after', name: string): void {
    writeFileSync(join(this.folder, 'held'), '')
    writeFileSync(join(this.folder, 'armed'), `${when} ${name}`)
  }

  /** The process that is held, once it is. */
  held(): Promise<number> {
    return until('the move to be held', () => Number(readFileSync(join(this.folder, 'held'), 'utf8')), 60_000, 5)
  }
}

/** Two accounts of one engine on a real daemon: System default's, `a`, and an added one, `b`. */
export class Accounts {
  /** A client as the Desktop's window is. */
  window!: LocalClient
  /** Each account's id here, and whose it is. */
  readonly ids = { a: '', b: '' }
  readonly keys = { a: '', b: '' }
  private constructor(readonly d: IsolatedDaemon, readonly engine: HomeEngine, readonly a: Home, readonly b: Home, private readonly machineId?: string) {}

  /** On a daemon of its own. [env]: more for it. [before]: what is put in before it starts. A service or a core that is ended
   *  is started again at once, however often it was. */
  static async on(engine: HomeEngine, { env = {}, before }: { env?: Record<string, string>; before?(d: IsolatedDaemon): void } = {}): Promise<Accounts> {
    const d = await IsolatedDaemon.create({ env: {
      HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '100', HARNESSD_SERVICE_MAX_BACKOFF_MS: '100', HARNESSD_SERVICE_PARK_CRASHES: '100', ...env,
    } })
    try {
      // Claude Code's conversations in its own folder, as on a person's computer: they belong to the account of that folder.
      d.env.CLAUDE_PROJECTS_DIR = d.engineConfig.claudeProjectsDir = join(d.env.HOME!, '.claude', 'projects')
      before?.(d)
      await d.start()
      return await Accounts.of(d, engine)
    } catch (error) {
      console.log(`---- daemon log\n${d.log().split('\n').slice(-100).join('\n')}`)
      await d.close()
      throw error
    }
  }

  /** On one that runs already. [a], [b]: whose the two are. `b` is added by a sign-in, in the folder Harness makes. */
  static async of(d: IsolatedDaemon, engine: HomeEngine, { a = 'ada', b = 'grace', machineId }:
    { a?: string; b?: string; machineId?: string } = {}): Promise<Accounts> {
    for (const each of ENGINES) {
      writeShim(d, each)
      signIn(defaultHome(d, each), a)
    }
    const added = homeAt(join(harnessPath(`${engine}-profiles`, d.env.HOME!), '1'))
    const its = new Accounts(d, engine, defaultHome(d, engine), added, machineId)
    await its.connect()
    await its.list()
    const { account } = await its.window.request('accounts_add', { engine, creationId: randomUUID() }, 60_000)
    expect(account.home).toBe(added.home)
    signIn(added, b)
    const [first, second] = await until('both to be signed in', async () => {
      const { accounts } = await its.list()
      return accounts.length === 2 && accounts.every((each: Json) => each.state === 'in') && accounts
    }, 60_000)
    expect(second.id).toBe(account.id)
    Object.assign(its.ids, { a: first.id, b: second.id })
    Object.assign(its.keys, { a: first.key, b: second.key })
    return its
  }

  async connect(): Promise<void> {
    this.window?.close()
    this.window = await LocalClient.connect(this.d, { machineId: this.machineId })
  }

  /** This engine's accounts. The edge host connects a moment after the core is up. */
  list(): Promise<Json> {
    return until('the accounts', async () =>
      (await this.window.request('accounts_list', {}, 60_000)).engines?.find((each: Json) => each.engine === this.engine) as Json | undefined, 60_000)
  }

  /** When the limit of `a` or `b` ends, as the list says it. Null: it is at none. */
  async limitedUntil(which: 'a' | 'b'): Promise<number | null> {
    return (await this.list()).accounts.find(({ id }: Json) => id === this.ids[which]).limitedUntil
  }

  /** What the service keeps of limits and switches. */
  kept(): { cooldowns: Json[]; switches: SwitchRecord[] } {
    return JSON.parse(readFileSync(join(this.d.dataDir, 'accounts-state.json'), 'utf8'))
  }

  /** Two others of the edge host's services, each with an answer of its own. */
  async othersAnswer(): Promise<void> {
    const [folder, usage] = await Promise.all(['fs_list_dir', 'usage_read'].map((type) => this.window.request(type, {}, 10_000)))
    expect(folder.entries, JSON.stringify(folder)).toEqual(expect.any(Array))
    expect(usage.providers, JSON.stringify(usage)).toContainEqual(expect.objectContaining({ provider: 'codex', outcome: 'answered' }))
  }

  /** The one process of the edge host, the accounts service in it. */
  host(): number {
    const pids = this.d.servicePids('edge')
    expect(pids).toHaveLength(1)
    return pids[0]
  }

  /** Ends the edge host alone, as a crash does, or the whole daemon at once, its master, its core and its services, as a
   *  computer that goes off does. The panes run on. At once: what is under way gets no further while this is waited for. */
  end(what: Process): void {
    if (what === 'the edge host') { process.kill(this.host(), 'SIGKILL'); return }
    this.window.close()
    IsolatedDaemon.killGroup(this.d.child!)
  }

  /** What was ended is up again, and the accounts with it. */
  async back(what: Process): Promise<void> {
    const { d } = this
    if (what === 'the whole daemon') {
      await until('the daemon to have ended', () => !d.child)
      await d.start()
      await this.connect()
    }
    await this.list()
  }

  /** The engines started from now on wait before their first hook, each with its conversation open already. */
  holdFirstHook(): { waiting(): Promise<unknown>; release(): void } {
    const { d, engine } = this, gate = join(d.root, `first-hook-${randomUUID()}`)
    writeShim(d, engine, { firstHookGate: gate })
    return {
      waiting: () => until('the engine to wait before its first hook', () => existsSync(`${gate}.waiting`), 60_000, 5),
      release: () => {
        writeFileSync(`${gate}.release`, '')
        writeShim(d, engine)
      },
    }
  }

  async close(): Promise<void> {
    this.window?.close()
    await this.d.close()
  }
}

/** One agent on `a`, and its switch to `b`. */
export class Switching {
  /** The limit it stopped at. */
  stop = ''
  private constructor(readonly on: Accounts, readonly id: string, readonly sessionId: string, private pane: string) {}

  /** Made as the window makes one, with one turn behind it. */
  static async begin(on: Accounts): Promise<Switching> {
    const { d, engine, window } = on, cwd = join(d.projectsDir, randomUUID())
    mkdirSync(cwd)
    const { agent, ...refused } = await window.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
    expect(agent, JSON.stringify(refused)).toBeDefined()
    const row = await until('the agent on its conversation', async () => {
      const its = await rowOf(window, agent.id)
      return its?.sessionId && its.status === 'active' ? its : null
    }, 60_000)
    const its = new Switching(on, agent.id, row.sessionId, row.tmuxPane)
    await its.turn('before the limit')
    return its
  }

  /** The conversation [mib] MiB longer, by what tools answered: 16 KiB a line, as most of a long one is. */
  grow(mib: number): void {
    const { engine, a } = this.on, output = 'x'.repeat(16 * 1024), call_id = 'call_grown', timestamp = new Date().toISOString()
    const line = `${JSON.stringify(engine === 'claude'
      ? { type: 'user', timestamp, sessionId: this.sessionId, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call_id, content: output }] } }
      : { type: 'response_item', timestamp, payload: { type: 'function_call_output', call_id, output } })}\n`
    const file = transcriptOf(engine, a, this.sessionId)!
    for (let i = 0; i < mib; i++) appendFileSync(file, line.repeat(64))
  }

  turn(text: string): Promise<unknown> { return this.on.window.turn(this.id, text) }
  send(text: string): void { this.on.window.send('message', { agentId: this.id, content: text }) }
  row(): Promise<Json> { return rowOf(this.on.window, this.id).then((row) => row!) }
  /** Its switch as it is on the disk. */
  record(): SwitchRecord | undefined { return this.on.kept().switches.find(({ agentId }) => agentId === this.id) }

  /** Once its row says that. */
  shows(what: Partial<AccountState>, ms = 60_000): Promise<AccountState> {
    return until(`the row to say ${JSON.stringify(what)}`, async () => {
      const { accountState: state } = await this.row()
      if (!state || Object.entries(what).some(([name, value]) => state[name] !== value)) throw new Error(`it says ${JSON.stringify(state)}`)
      return state as AccountState
    }, ms, 50)
  }

  /** Stopped at its account's limit, and offered the other one. */
  async limited(): Promise<void> {
    this.send('!limit')
    this.stop = (await this.offered()).stop!
  }
  offered(): Promise<AccountState> { return this.shows({ show: 'choice', from: this.on.ids.a, to: this.on.ids.b, why: undefined }) }

  /** The person's tap on what it is offered, which begins a switch. */
  async tap(): Promise<void> {
    await until('the choice of that stop', async () =>
      (await this.on.window.request('accounts_choices')).choices.some(({ state }: Json) => state.stop === this.stop), 30_000, 50)
    expect(await this.on.window.request('accounts_switch', { agentId: this.id, stop: this.stop, action: 'switch', to: this.on.ids.b })).toMatchObject({ ok: true })
    await until('the switch to be on the disk', () => this.record(), 30_000, 1)
  }

  /** That account by its name, whatever the agent does: the answer, at once. */
  pick(to: 'a' | 'b' = 'b'): Promise<Json> { return this.on.window.request('accounts_switch', { agentId: this.id, to: this.on.ids[to] }) }

  /** How many times the conversation in that folder has the switch's own message, with what it may add of the background
   *  commands (#5926): after a process that ended meanwhile, that they may have stopped. */
  told(at: Home): number {
    return saidIn(this.on.engine, at, this.sessionId).filter((text) => text === MESSAGE || text.startsWith(`${MESSAGE} `)).length
  }

  /** The switch is over, and the agent goes on in folder [at] alone: one engine, in its pane and its conversation, with
   *  [messages] of the switch's own in all, and one more turn of the person's there. No copy is left half made, and the account
   *  with room is not taken for one at its limit. */
  async goesOn(at: 'a' | 'b', { messages, launches }: { messages: number; launches: number }): Promise<void> {
    const { d, engine, keys, a, b } = this.on, its = this.on[at], other = at === 'a' ? b : a
    // Codex's row names System default's folder too, Claude Code's does not.
    const home = its.home ?? (engine === 'codex' ? its.files : null), field = engine === 'codex' ? 'codexHome' : 'claudeHome'
    await until(`the switch to be over, and the agent on ${at}`, async () => {
      const row = await this.row(), record = this.record()
      if (record || (row[field] ?? null) !== home) throw new Error(`its folder is ${row[field]}, its switch ${JSON.stringify(record)}`)
      return true
    }, 90_000, 50)
    // Its row has no line for a switch that went through, and one for a switch that may not have gone on (#5852).
    if (at === 'b') await until('the row to say nothing of the switch, or that it may not have gone on', async () => {
      const { accountState: state } = await this.row()
      if (state && state.why !== 'unsure') throw new Error(`it says ${JSON.stringify(state)}`)
      return true
    }, 30_000, 50)
    expect(enginesOf(d, this.sessionId)).toHaveLength(1)
    // A second message would come before this one.
    await until('its last turn to have ended', async () => (await this.row()).activity?.state === 'idle', 30_000, 50)
    const text = `after it, on ${at}`
    await this.turn(text)
    // The conversation is one file under both accounts (#5844, #5900): what is told there is in it once, under each name.
    expect([a, b].map((each) => this.told(each))).toEqual([messages, messages])
    expect(timesSaid(engine, its, this.sessionId, text)).toBe(1)
    expect(sameFile(transcriptOf(engine, other, this.sessionId)!, transcriptOf(engine, its, this.sessionId)!)).toBe(true)

    const row = await this.row()
    expect(row).toMatchObject({ status: 'active', sessionId: this.sessionId, tmuxPane: this.pane })
    expect(row[field] ?? null).toBe(home)
    expect(enginesOf(d, this.sessionId)).toHaveLength(1)
    expect(resumesOf(d, this.sessionId)).toBe(launches)
    expect([a, b].flatMap(halves)).toEqual([])
    expect(this.on.kept().cooldowns.filter(({ key }) => key !== keys.a)).toEqual([])
  }

  /** Whether the conversation in that folder has [text] anywhere. */
  saidIn(at: 'a' | 'b', text: string): boolean { return readOf(this.on.engine, this.on[at], this.sessionId)?.includes(text) === true }

  /** Opened again by the person, once it is stopped: in a pane of its own. */
  async open(): Promise<void> {
    await until('the agent to be stopped', async () => (await this.row()).status === 'stopped', 60_000, 50)
    const { error } = await this.on.window.request('agent_resume', { agentId: this.id }, 90_000)
    expect(error).toBeUndefined()
    this.pane = (await this.row()).tmuxPane
  }

  /** The agent is ended, for the next one to have the daemon to itself. */
  async end(): Promise<void> {
    const { error } = await this.on.window.request('agent_delete', { agentId: this.id }, 60_000)
    expect(error).toBeUndefined()
  }
}

/** What that process holds in memory now. */
export const residentMiB = (pid: number): number => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' })) / 1024

/** What a copy that was cut short leaves in that folder. */
const halves = ({ files }: Home): string[] =>
  (readdirSync(files, { recursive: true }) as string[]).filter((name) => /\.harness-(?:part|aside)$/.test(name))

/** [x] and [y] are one file, by whichever links. */
export const sameFile = (x: string, y: string): boolean => {
  const [one, other] = [x, y].map((path) => statSync(path, { bigint: true }))
  return one.dev === other.dev && one.ino === other.ino
}
const readOf = (engine: HomeEngine, at: Home, sessionId: string): string | null => {
  const file = transcriptOf(engine, at, sessionId)
  return file === undefined ? null : readFileSync(file, 'utf8')
}

/** Renamed over the old one, as an upgrade lands: an engine that starts never reads half a file. */
const writeShim = (d: IsolatedDaemon, engine: HomeEngine, more: { firstHookGate?: string } = {}): void => {
  const file = join(d.binDir, engine)
  writeFileSync(`${file}.new`, fakeEngineShim(engine, { ...d.engineConfig, accounts: {}, lazySessionStart: true, ...more }), { mode: 0o755 })
  renameSync(`${file}.new`, file)
}

const homeAt = (folder: string): Home => ({ home: folder, files: folder, settings: folder, trust: '' })

const signIn = ({ settings }: Pick<Home, 'settings'>, name: string): void => {
  mkdirSync(settings, { recursive: true })
  writeFileSync(join(settings, 'fake-account.json'), JSON.stringify({ email: `${name}@example.invalid`, orgId: `org-${name}`, accountId: `account-${name}` }))
}

const rowOf = async (window: LocalClient, agentId: string): Promise<Json | undefined> =>
  (await window.request('agents_list', { includeStopped: true })).agents.find((agent: Json) => agent.id === agentId)
