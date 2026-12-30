/**
 * A daemon whose fake engines keep accounts, and an agent on one of them, for the tests of the switch
 * (accountSwitch.e2e.ts). Every account is made up and signed in by a file in its folder (fakeEngineAccounts.mjs); the
 * folders are made by Harness, asked for and answered as an app does it, through the local client alone.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { MAX_CATALOG_HOMES } from '../../src/engines/kit/homeCatalog.js'
import { claudeReportPath } from '../../src/lib/quotaReports.js'
import { sid } from '../../src/lib/log.js'
import { startMarkerMs } from '../../src/lib/processProof.js'
import { LocalClient, type Frame } from './client.js'
import { fakeEngineShim, IsolatedDaemon, until } from './daemon.js'
import type { FakeBackend, FakeMachine } from './fakeBackend.js'
import { defaultHome, enginesOf, saidIn, timesSaid, transcriptOf, writeStartGate, type Home, type HomeEngine } from './movedHomes.js'

export type Json = Record<string, any>
/** What an agent that stood at its limit is told on the other account. */
export const GO_ON = 'Continue where you left off. Use the same models as before, subagents too.'
/** What a frame says of an agent's account (accounts/types.ts `AccountState`), or that it says nothing. */
export type Shown = Json | undefined

export interface TestAccount extends Home { engine: HomeEngine; id: string; email: string }

const ENGINES: readonly HomeEngine[] = ['claude', 'codex']
/** In a home: a resume there begins another conversation, as of an engine that lost the one it was asked for. */
const LOSES = 'loses-conversations'
const homeField = (engine: HomeEngine): 'claudeHome' | 'codexHome' => engine === 'claude' ? 'claudeHome' : 'codexHome'
/** Seconds, as both engines' readings have it. */
const inHours = (hours: number): number => Math.floor(Date.now() / 1000) + hours * 3600

/** The fake engine, but for a home that `LOSES`: there it is started without the conversation it was to resume. */
function shimOf(engine: HomeEngine, d: IsolatedDaemon): string {
  const [shebang, ...run] = fakeEngineShim(engine, { ...d.engineConfig, accounts: {} }).split('\n')
  const [variable, resume] = engine === 'claude' ? ['CLAUDE_CONFIG_DIR', '--resume'] : ['CODEX_HOME', 'resume']
  return [shebang, `const { existsSync } = require('node:fs'), home = process.env.${variable}, at = process.argv.indexOf('${resume}')`,
    `if (home && at > 0 && existsSync(home + '/${LOSES}')) process.argv.splice(at, 2)`, ...run].join('\n')
}

/** How many accounts and folders were made: no two have one name, also on two computers. */
let made = 0

export class AccountsDaemon {
  private readonly accounts: TestAccount[] = []
  /** The folders made here, of each engine. Its core knows at most MAX_CATALOG_HOMES of an engine's and forgets none while it
   *  runs (lib/engineHomes.ts), a removed account's too: past them, no agent starts in another. */
  private readonly homes: Record<HomeEngine, number> = { claude: 0, codex: 0 }
  /** What no tool may say of any account there was: its email, organization, id, key and folder. */
  readonly secrets = new Set<string>(['made up'])
  private constructor(readonly d: IsolatedDaemon, public client: LocalClient) {}

  /** Whether [more] folders of each engine can still be made here, and an agent start in each. */
  hasRoomFor(more: number): boolean {
    return Object.values(this.homes).every((count) => count + more <= MAX_CATALOG_HOMES)
  }

  /** Nobody is signed in to either System default. [signedIn]: the daemon is signed in to Harness, the fake backend, as that
   *  machine, where its account's experiments are (the automatic switch's `switch_accounts`). [before]: what is put in before
   *  it starts. */
  static async start(signedIn?: { backend: FakeBackend; machine: FakeMachine }, before?: (d: IsolatedDaemon) => void): Promise<AccountsDaemon> {
    const env = signedIn ? { BACKEND_WS_URL: signedIn.backend.wsUrl, WEB_URL: signedIn.backend.httpUrl, ADAPTER_COMPUTER_ID: signedIn.machine.computerId } : {}
    const d = await IsolatedDaemon.create({ submissionGate: true, env })
    // Where System default really keeps Claude Code's conversations: an account's folder has them in it.
    d.engineConfig.claudeProjectsDir = d.env.CLAUDE_PROJECTS_DIR = join(d.env.HOME!, '.claude', 'projects')
    mkdirSync(d.engineConfig.claudeProjectsDir, { recursive: true, mode: 0o700 })
    try {
      if (signedIn) {
        const { machine } = signedIn
        writeFileSync(join(d.root, 'auth', 'session.json'), JSON.stringify({
          version: 1, accessToken: machine.token, autonomousEnv: 'prod', computerId: machine.computerId,
          machineId: machine.machineId, expiresAt: Date.now() + 30 * 24 * 3600_000, updatedAt: Date.now(), signInEpoch: 'e2e',
        }), { mode: 0o600 })
      }
      before?.(d)
      await d.start()
      if (signedIn) await until('signed in to the fake backend', () => signedIn.backend.nodeUp(signedIn.machine.machineId) || null, 60_000, 250)
      return await AccountsDaemon.over(d, signedIn?.machine.machineId)
    } catch (error) {
      await d.close()
      throw error
    }
  }

  /** On a daemon that runs, as one of a fleet does, under [machineId] there. */
  static async over(d: IsolatedDaemon, machineId?: string): Promise<AccountsDaemon> {
    // Codex runs a conversation's SessionStart inside its first turn.
    d.engineConfig.lazySessionStart = true
    // And draws `Resuming session…` first, as 0.175 does, while its server opens the conversation (#5900).
    d.engineConfig.codexResumeDrawMs = 1_500
    for (const engine of ENGINES) writeFileSync(join(d.binDir, engine), shimOf(engine, d), { mode: 0o755 })
    writeStartGate(d)
    const on = new AccountsDaemon(d, await LocalClient.connect(d, { machineId }))
    // The edge host connects a moment after the core is up.
    await until('the accounts service', () => on.list(), 60_000)
    return on
  }

  async list(payload: Json = {}): Promise<Json[]> {
    const { engines, error } = await this.client.request('accounts_list', payload, 60_000)
    if (error) throw new Error(`accounts_list: ${error}`)
    return engines
  }

  /** An account nobody had before, or [as] one of another computer, signed in, in a folder Harness makes: the only way one is
   *  added (#5844). */
  async account(engine: HomeEngine, { as }: { as?: TestAccount } = {}): Promise<TestAccount> {
    const name = `${engine}-${++made}`
    const { account, error } = await this.client.request('accounts_add', { engine, creationId: name }, 60_000)
    if (error) throw new Error(`accounts_add: ${error}`)
    this.homes[engine]++
    const files = account.home as string
    const added = { engine, id: account.id, email: as?.email ?? `${name}@example.invalid`, home: files, files, settings: files, trust: join(files, engine === 'claude' ? '.claude.json' : 'config.toml') }
    return this.signedIn(added)
  }

  /** System default, with somebody signed in there until the end of the test. */
  async systemDefault(engine: HomeEngine): Promise<TestAccount> {
    const { accounts } = (await this.list()).find((each) => each.engine === engine)!
    return this.signedIn({ ...defaultHome(this.d, engine), engine, id: accounts[0].id, email: `${engine}-${++made}@example.invalid` })
  }

  private async signedIn(account: TestAccount): Promise<TestAccount> {
    this.accounts.push(account)
    this.spend(account, 10)
    if (account.engine === 'claude') writeFileSync(join(account.settings, 'fake-account.json'), JSON.stringify({ email: account.email, orgId: `org-${account.email}`, orgName: 'made up', subscriptionType: 'max' }))
    const { accounts } = (await this.list({ refresh: account.id })).find(({ engine }) => engine === account.engine)!
    for (const each of [account.email, account.id, accounts.find(({ id }: Json) => id === account.id).key, account.home]) if (each) this.secrets.add(each)
    return account
  }

  /** From now on its usage reads that its 5-hour window is [usedPercent] used, and resets in so many [hours]. */
  spend({ engine, home, settings, email }: TestAccount, usedPercent: number, hours = 3): void {
    const resetsAt = inHours(hours)
    if (engine === 'codex') {
      writeFileSync(join(settings, 'fake-account.json'), JSON.stringify({ email, accountId: `id-${email}`, rateLimits: { primary: { usedPercent, windowDurationMins: 300, resetsAt } } }))
      return
    }
    const file = claudeReportPath(this.d.dataDir, home ?? undefined)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, JSON.stringify({ v: 1, at: Date.now(), five_hour: { used_percentage: usedPercent, resets_at: resetsAt } }), { mode: 0o600 })
  }

  /** Its folder's own settings take the engine off the account's subscription, as a key's helper does. */
  runsOnKey(account: TestAccount): void {
    if (account.engine === 'claude') this.set(account, { apiKeyHelper: '/usr/bin/true' })
    else this.set(account, { model_provider: 'another' })
  }
  /** What its folder's settings have an agent run. Claude Code 2.1.357 saves a level for each model, and reads no other
   *  (#6038): `/effort` writes `modelSettings.<model>.effortLevel`. */
  prefers(account: TestAccount, model: string, effort = 'high'): void {
    this.set(account, account.engine === 'claude' ? { model, modelSettings: { [model]: { effortLevel: effort } } } : { model, model_reasoning_effort: effort })
  }
  /** [values] above the rest of config.toml, or in settings.json beside what Harness has there. */
  private set({ engine, settings }: TestAccount, values: Record<string, unknown>): void {
    const file = join(settings, engine === 'claude' ? 'settings.json' : 'config.toml')
    const before = existsSync(file) ? readFileSync(file, 'utf8') : ''
    writeFileSync(file, engine === 'claude' ? JSON.stringify({ ...JSON.parse(before || '{}'), ...values })
      : `${Object.entries(values).map(([key, value]) => `${key} = ${JSON.stringify(value)}\n`).join('')}${before}`)
  }

  /** A skill, an agent and an MCP server of the person's own, in System default's folder, and what any folder has of them. */
  setsUp(systemDefault: TestAccount): { in(at: TestAccount): Json } {
    const { engine, files, trust } = systemDefault, skill = join('skills', 'tidy', 'SKILL.md'), definition = join('agents', 'reviewer.md')
    const server = { command: '/usr/bin/true', args: ['notes'] }
    const write = (path: string, text: string): void => {
      mkdirSync(dirname(join(files, path)), { recursive: true })
      writeFileSync(join(files, path), text)
    }
    write(skill, '---\nname: tidy\ndescription: Tidies up.\n---\nTidy up.\n')
    if (engine === 'claude') {
      write(definition, '---\nname: reviewer\ndescription: Reviews.\nmodel: claude-sonnet-5-5\neffort: max\n---\nReview.\n')
      const saved = existsSync(trust) ? JSON.parse(readFileSync(trust, 'utf8')) : {}
      writeFileSync(trust, JSON.stringify({ ...saved, mcpServers: { ...saved.mcpServers, notes: server } }))
    } else appendFileSync(trust, `\n[agents.reviewer]\ndescription = "Reviews."\n\n[mcp_servers.notes]\ncommand = "${server.command}"\nargs = ["notes"]\n`)
    return {
      in(at) {
        const text = (path: string): string => readFileSync(join(at.files, path), 'utf8')
        if (engine === 'claude') return { skill: text(skill), agent: text(definition), server: JSON.parse(readFileSync(at.trust, 'utf8')).mcpServers?.notes }
        const { agents, mcp_servers: servers } = parseToml(readFileSync(at.trust, 'utf8')) as Json
        return { skill: text(skill), agent: agents?.reviewer, server: servers?.notes }
      },
    }
  }

  /** Settings ▸ Accounts ▸ Remove, and what it is answered. One that went is not removed again at the end of the test. */
  async remove(account: TestAccount): Promise<Json> {
    const { requestId: _, ...answer } = await this.client.request('accounts_remove', { id: account.id }, 5 * 60_000)
    if (answer.ok) this.accounts.splice(this.accounts.indexOf(account), 1)
    return answer
  }

  async agents(): Promise<Json[]> {
    return (await this.client.request('agents_list', { includeStopped: true })).agents
  }

  /** Every agent deleted and every account gone again, so that none of them is the next account of another test. */
  async clear(): Promise<void> {
    const done = async (type: string, payload: Json): Promise<Json> => {
      const answer = await this.client.request(type, payload, 90_000)
      if (answer.error && !answer.retryable) throw new Error(`${type}: ${JSON.stringify(answer)}`)
      return answer
    }
    const deleted = new Set<string>()
    for (const { id, sessionId, createdAt } of await this.agents()) {
      // The pane of an engine that ended by itself is a terminal by now, in no conversation.
      const agent = { agentId: id, sessionId: sessionId || null, createdAt: Date.parse(createdAt) }
      // One whose conversation was another a moment ago is not deleted before the core is sure of it.
      await until('the agent to be deleted', async () => {
        const { reviewId } = await done('agent_purge', { ...agent, mode: 'inspect' })
        return reviewId && !(await done('agent_purge', { ...agent, mode: 'delete', reviewId })).retryable
      }, 60_000, 250)
      deleted.add(id)
    }
    for (const account of this.accounts.splice(0)) {
      if (account.home !== null) {
        // An agent's switch ends a moment after the agent is deleted, and holds the account it goes to until then (#6122). Any
        // other refusal is thrown outside the wait, which would ask again after a throw.
        const answer = await until(`no switch of a deleted agent to go to ${account.id}`, async () => {
          const said = await this.client.request('accounts_remove', { id: account.id }, 90_000)
          if (said.error === 'IN_USE' && said.agents?.length && said.agents.every((id: string) => deleted.has(id))) throw new Error(JSON.stringify(said))
          return said
        }, 60_000)
        if (answer.error) throw new Error(`accounts_remove: ${JSON.stringify(answer)}`)
        continue
      }
      rmSync(join(account.settings, 'fake-account.json'))
      await this.list({ refresh: account.id })
    }
  }

  async close(): Promise<void> {
    this.client.close()
    await this.d.close()
  }
}

/** When that process started, as the daemon reads it. `$$`: one that starts now. */
function startedAt(pid: string): number {
  const said = execFileSync('/bin/sh', ['-c', `ps -o lstart= -p ${pid}`], { env: { ...process.env, LC_ALL: 'C' }, encoding: 'utf8' }).trim()
  return startMarkerMs(said) ?? raise(`no start of a process in ${JSON.stringify(said)}`)
}
const raise = (what: string): never => { throw new Error(what) }

/** A lab that takes no conversation there that another account began, in the way [what] names (fakeEngine.mjs). */
export const refuses = ({ settings }: Home, what: 'organization' | 'owner' | 'history' | 'writer'): void => writeFileSync(join(settings, `refuse-${what}`), '')
export const losesConversations = ({ settings }: Home): void => writeFileSync(join(settings, LOSES), '')

/** One harness on an account, its first turn done: what a window sees of it, and what is on the disk. */
/** Which file [path] is, by its inode: a Claude Code conversation is the one file under every account (#5844). */
export const fileOf = (path: string | undefined): string | undefined => {
  if (path === undefined) return undefined
  const { dev, ino } = statSync(path, { bigint: true })
  return `${dev}:${ino}`
}

export class AccountAgent {
  sessionId = ''
  pane = ''
  private constructor(readonly on: AccountsDaemon, readonly a: TestAccount, readonly id: string, readonly cwd: string, readonly engine = a.engine) {}

  /** In a folder of its own, or in [cwd], another's. */
  static async begin(on: AccountsDaemon, a: TestAccount, name?: string, cwd?: string): Promise<AccountAgent> {
    const { d, client } = on, from = d.log().length
    if (cwd === undefined) mkdirSync(cwd = join(d.projectsDir, `project-${++made}`))
    const created = await client.request('agent_create', { engine: a.engine, cwd, bypassPermission: true, ...(name ? { name } : {}), ...(a.home ? { [homeField(a.engine)]: a.home } : {}) }, 90_000)
    if (created.error) throw new Error(`agent_create: ${JSON.stringify(created)}`)
    const agent = new AccountAgent(on, a, created.agent.id, cwd)
    await agent.bound(from)
    await agent.turn('before the limit')
    return agent
  }

  /** The one called [name], which an agent started on that account. */
  static async named(on: AccountsDaemon, a: TestAccount, name: string): Promise<AccountAgent> {
    const row = await until(`${name} on its conversation`, async () => (await on.agents()).find((each) => each.name === name && each.sessionId && each.status === 'active'), 60_000, 50)
    const agent = new AccountAgent(on, a, row.id, row.cwd)
    agent.sessionId = row.sessionId
    agent.pane = row.tmuxPane
    return agent
  }

  /** One the person starts by hand on that account, in a terminal of Harness: the variable typed before the engine's name.
   *  With [again], it goes on there with that one's conversation, which stays open in its own pane. */
  static async typed(on: AccountsDaemon, a: TestAccount, again?: AccountAgent, turn = true): Promise<AccountAgent> {
    const { d, client } = on, from = d.log().length
    const cwd = again?.cwd ?? join(d.projectsDir, `typed-${++made}`)
    if (!again) mkdirSync(cwd)
    const opened = await client.request('agent_create', { engine: 'terminal', cwd }, 60_000)
    if (opened.error) throw new Error(`agent_create: ${JSON.stringify(opened)}`)
    const agent = new AccountAgent(on, a, opened.agent.id, cwd)
    // The daemon gives a conversation that is open already to the engine that started later, by `ps`, which says whole seconds.
    // One of the same second stays without it until its first prompt, which no person is fast enough for. On Linux `ps` can be
    // a second behind the clock, so it is asked of a process that starts now.
    if (again) {
      const [first] = again.engines(), began = startedAt(`${first}`)
      await until('a process to start in a later second than the first engine', () => startedAt('$$') > began, 10_000, 100)
    }
    const { tmuxPane } = await until('the terminal', async () => { const its = await agent.row(); return its.status === 'active' && its.tmuxPane ? its : null }, 60_000, 50)
    await d.tmux.run('send-keys', '-t', tmuxPane, '-l', [
      a.engine === 'claude' ? `CLAUDE_CONFIG_DIR='${a.home}' claude` : `CODEX_HOME='${a.home}' codex`,
      ...again ? [a.engine === 'claude' ? '--resume' : 'resume', again.sessionId] : [],
    ].join(' '))
    await d.tmux.run('send-keys', '-t', tmuxPane, 'Enter')
    await agent.bound(from)
    if (turn) await agent.turn('before the limit')
    return agent
  }

  /** On its conversation, which the daemon reads: launched when its log was [from] long. */
  async bound(from: number): Promise<void> {
    const row = await until('the harness on its conversation', async () => {
      const its = await this.row()
      return its.sessionId && its.status === 'active' ? its : null
    }, 60_000, 50)
    this.sessionId = row.sessionId
    this.pane = row.tmuxPane
    const { d } = this.on
    await until('the transcript to be read', () => d.log().slice(from).includes(`[agent] ${sid(this.id)} attached · engine=`), 60_000, 20)
    await d.noAttachLeft('after the launch')
  }

  /** The window's own restart, and what the engine then says that it and its subagents run. */
  async restarted(): Promise<string[]> {
    const from = this.on.d.log().length
    const answer = await this.on.client.request('agent_restart', { agentId: this.id }, 90_000)
    if (answer.error) throw new Error(`agent_restart: ${JSON.stringify(answer)}`)
    await this.bound(from)
    return (await this.screen()).match(/(?:subagent \S+ )?runs \S+ · \S+/g) ?? []
  }

  /** A fork of it, in Codex's own record of one: its rollout begins in this one's, as far as that is now. The fake writes no
   *  such line, so it is written while the fork is stopped. */
  async forked(): Promise<AccountAgent> {
    const { client, d } = this.on
    const done = async (type: string, payload: Json): Promise<Json> => {
      const answer = await client.request(type, payload, 90_000)
      if (answer.error) throw new Error(`${type}: ${JSON.stringify(answer)}`)
      return answer
    }
    let from = d.log().length
    const fork = new AccountAgent(this.on, this.a, (await done('agent_fork', { agentId: this.id, name: 'a fork' })).agent.id, this.cwd)
    await fork.bound(from)
    await fork.turn('the fork begins')
    await done('agent_delete', { agentId: fork.id })
    const file = fork.transcript(this.a)!, [first, ...rest] = readFileSync(file, 'utf8').split('\n'), meta = JSON.parse(first)
    meta.payload.history_base = { thread_id: this.sessionId, end_byte_offset: statSync(this.transcript(this.a)!).size }
    writeFileSync(file, [JSON.stringify(meta), ...rest].join('\n'))
    from = d.log().length
    await done('agent_resume', { agentId: fork.id })
    await fork.bound(from)
    return fork
  }

  row = async (): Promise<Json> => (await this.on.agents()).find((agent) => agent.id === this.id)!
  turn = (text: string): Promise<Frame> => this.on.client.turn(this.id, text)
  send(text: string): void { this.on.client.send('message', { agentId: this.id, content: text }) }
  said = (at: Home, text: string, sessionId = this.sessionId): number => timesSaid(this.engine, at, sessionId, text)
  /** Each time it was told to go on there, with what the switch adds to it (#5926). */
  told = (at: Home, sessionId = this.sessionId): string[] => saidIn(this.engine, at, sessionId).filter((text) => text.startsWith(GO_ON))
  transcript = (at: Home, sessionId = this.sessionId): string | undefined => transcriptOf(this.engine, at, sessionId)
  engines = (): number[] => enginesOf(this.on.d, this.sessionId)
  screen = (): Promise<string> => this.on.d.capture(this.pane)
  /** Where the window is in what it was sent: what comes after is asked for with it. */
  get mark(): number { return this.on.client.frames.length }

  /** The frames about this harness since [mark], each by what it says of its account, the same one told twice once. */
  shown(mark = 0): Shown[] {
    const said = this.on.client.frames.slice(mark).filter((frame) => this.isIn(frame)).map((frame) => frame.payload!.agent.accountState as Shown)
    return said.filter((state, i) => i === 0 || JSON.stringify(state) !== JSON.stringify(said[i - 1]))
  }
  private isIn = (frame: Frame): boolean => frame.payload?.agent?.id === this.id
  /** The first frame since [mark] that says [show] of its account. */
  async shows(show: string | RegExp, mark: number, ms = 60_000): Promise<Json> {
    const frame = await this.on.client.waitFor((each) => this.isIn(each) && new RegExp(`^(?:${typeof show === 'string' ? show : show.source})$`).test(each.payload!.agent.accountState?.show ?? ''), ms, `a frame that shows ${show}`, mark)
    return frame.payload!.agent.accountState
  }

  /** The second its last limit was told in. */
  private limitedAt = 0
  /** A prompt refused at its account's limit, and the choice the window is given for it. Two limits of one second are the same
   *  one for Codex (`whichStop`), which no person is fast enough for: the next is in a later one. */
  async limit(kind = 'weekly'): Promise<Json> {
    const second = (): number => Math.floor(Date.now() / 1000)
    await until('a later second than the last limit', () => second() > this.limitedAt, 5_000, 20)
    const mark = this.mark
    this.send(`!limit ${kind}`)
    const state = await this.shows('choice', mark)
    this.limitedAt = second()
    return state
  }
  /** What the window lists for it. */
  choice = async (): Promise<Json | undefined> =>
    (await this.on.client.request('accounts_choices')).choices.find((each: Json) => each.agentId === this.id)
  /** The person's tap: what it is answered, and where the window was then. */
  async tap(payload: Json): Promise<{ answer: Json; mark: number }> {
    const { mark } = this, { requestId: _, ...answer } = await this.on.client.request('accounts_switch', { agentId: this.id, ...payload }, 60_000)
    return { answer, mark }
  }
  /** What the window is told of the end of a switch since [mark]: why it did not go, that it may not have gone on, or, for one
   *  that went through, nothing: its row's line goes once it is under way no more (#5852). */
  async ended(mark: number, ms = 120_000): Promise<Json | undefined> {
    let under = false
    const frame = await this.on.client.waitFor((each) => {
      if (!this.isIn(each)) return false
      const show = each.payload!.agent.accountState?.show
      if (show === 'moving' || show === 'waiting') under = true
      return show === 'moved' || show === 'refused' || show === 'none' || under && show === undefined
    }, ms, 'the end of a switch', mark)
    return frame.payload!.agent.accountState
  }
  /** `Switch`, to the account its line names unless [more] does, and what the window is told of its end. */
  async switched(stop: string, more: Json = {}): Promise<Json | undefined> {
    const { answer, mark } = await this.tap({ stop, action: 'switch', to: (await this.choice())?.state.to, ...more })
    if (!answer.ok) throw new Error(`accounts_switch: ${JSON.stringify(answer)}`)
    return this.ended(mark)
  }
}
