/**
 * A harness brought back in another home of its engine (`agent_restart`'s `home`), end to end, for Claude Code and Codex:
 * the same conversation, pane and harness on the other home, or left running where it was. Asked as the accounts service
 * asks it, by a tool on the daemon's socket, once the test has copied the conversation's files; a window is open all along.
 * Made-up homes and sign-ins, and the fake engines, which ask about a folder's trust and draw Claude Code's account screen
 * as the real ones do (harness/fakeEngine.mjs).
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { harnessPath, thisComputer } from '../src/config/harnessHome.js'
import { HOLD_REFUSAL_TEXT } from '../src/lib/hostMove/gate.js'
import { sid } from '../src/lib/log.js'
import { AccountsDaemon } from './harness/accounts.js'
import { LocalClient, payloadOf, type Frame } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { below, copyConversation, copyNow, defaultHome, enginesOf, holdPaste, holdStart, linkedHomes, linkHome, makeHome, openTerminal, refuseResumes,
  resumesOf, signIn, timesSaid, transcriptOf, trustFolder, writeStartGate, type Home, type HomeEngine } from './harness/movedHomes.js'

type Row = Record<string, any>
const ENGINES: HomeEngine[] = ['claude', 'codex']
const FIRST = 'first@example.invalid', SECOND = 'second@example.invalid'
const ACCOUNT_SCREEN = 'This session belongs to another account'
const TRUST_QUESTION = /trust this folder/i

const homeField = (engine: HomeEngine) => engine === 'claude' ? 'claudeHome' : 'codexHome'
const rowOf = async (client: LocalClient, agentId: string): Promise<Row | undefined> =>
  (await client.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)).agents.find((agent) => agent.id === agentId)
const bound = (client: LocalClient, agentId: string): Promise<Row> => until('the harness on its conversation', async () => {
  const row = await rowOf(client, agentId)
  return row?.sessionId && row.status === 'active' ? row : null
}, 60_000, 50)

/** A daemon with both clients on it: the window open all along, and the tool that asks. With [accounts], the window is the
 *  accounts' own client (harness/accounts.ts), which adds an account as an app does: it writes the start gate itself. */
async function boot({ accounts = false } = {}): Promise<{ d: IsolatedDaemon; window: LocalClient; tool: LocalClient; accounts?: AccountsDaemon }> {
  const d = await IsolatedDaemon.create({ trustPrompt: true })
  if (!accounts) writeStartGate(d)
  await d.start()
  const kept = accounts ? await AccountsDaemon.over(d) : undefined
  return { d, window: kept?.client ?? await LocalClient.connect(d), tool: await LocalClient.connect(d, { tool: true }), accounts: kept }
}

/** One harness on home `a`, its first turn done, and a home `b` its conversation can go to. */
class Moving {
  agentId = ''
  sessionId = ''
  pane = ''
  cwd = ''
  /** Where the daemon's log was before the last launch. */
  launchedAt = 0
  private constructor(readonly engine: HomeEngine, readonly d: IsolatedDaemon, public window: LocalClient, public tool: LocalClient, readonly a: Home, readonly b: Home) {}

  /** A home made here is signed in and linked by hand; a [b] given is taken as it is. */
  static async begin(engine: HomeEngine, on: { d: IsolatedDaemon; window: LocalClient; tool: LocalClient }, name: string, a?: Home, b?: Home): Promise<Moving> {
    const { d, window, tool } = on
    const from = d.log().length
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().slice(from).split('\n').slice(-200).join('\n')}\n---- hooks\n${d.hookLog().split('\n').slice(-30).join('\n')}`) })
    const first = a ?? makeHome(d, engine, `${name}-a`), second = b ?? makeHome(d, engine, `${name}-b`)
    signIn(first, FIRST)
    if (!b) signIn(second, SECOND)
    for (const home of b ? [first] : [first, second]) if (home.home) await linkHome(window, engine, home.home)
    const moving = new Moving(engine, d, window, tool, first, second)
    moving.cwd = join(d.projectsDir, name)
    mkdirSync(moving.cwd)
    trustFolder(engine, first, moving.cwd)
    const created = await window.request('agent_create', { engine, cwd: moving.cwd, bypassPermission: true, ...(first.home ? { [homeField(engine)]: first.home } : {}) }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    moving.agentId = created.agent.id
    moving.launchedAt = from
    const row = await bound(window, moving.agentId)
    await moving.read()
    moving.sessionId = row.sessionId
    moving.pane = row.tmuxPane
    await window.turn(moving.agentId, 'before the move')
    return moving
  }

  row = async (): Promise<Row> => (await rowOf(this.window, this.agentId))!
  /** Copied once the daemon itself calls the harness idle, as the service waits for: a hook of the turn before can still be
   *  held when a window hears the turn's end, and a restart asked then is refused as `unknown`. */
  async copy(from = this.a, to = this.b): Promise<number> {
    const { sessionId, createdAt } = await this.row()
    await until('the harness to be idle', async () =>
      (await this.window.request('agent_close', { agentId: this.agentId, sessionId, createdAt, mode: 'inspect' })).activity === 'idle', 30_000, 50)
    return copyConversation(this.engine, from, to, this.sessionId)
  }
  said = (at: Home, text: string): number => timesSaid(this.engine, at, this.sessionId, text)

  /** The daemon reads the conversation of the engine launched last: a turn that ends before it does is told to no window. */
  async read(agentId = this.agentId): Promise<void> {
    await until('the transcript to be read', () => this.d.log().slice(this.launchedAt).includes(`[agent] ${sid(agentId)} attached · engine=`), 60_000, 20)
    await this.d.noAttachLeft('after the launch')
  }

  /** The tool's ask, of the conversation as it was copied. */
  ask(to: Home, transcriptBytes: number, more: Row = {}): Promise<Row> {
    this.launchedAt = this.d.log().length
    return this.tool.request('agent_restart', { agentId: this.agentId, home: to.home, sessionId: this.sessionId, transcriptBytes, ...more }, 100_000)
  }

  /** A tool's create in this harness's folder that names [home], run on System default: its row once its engine runs, and
   *  a turn, which System default's files hold. It is deleted then, so that it takes nothing of the harnesses after it.
   *  System default trusts the folder first: it asks nothing. */
  async createdOn(home: string): Promise<Row> {
    const standard = defaultHome(this.d, this.engine)
    trustFolder(this.engine, standard, this.cwd)
    this.launchedAt = this.d.log().length
    const created = await this.tool.request('agent_create', { engine: this.engine, cwd: this.cwd, bypassPermission: true, [homeField(this.engine)]: home }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const row = await bound(this.window, created.agent.id)
    await this.read(created.agent.id)
    await this.window.turn(created.agent.id, 'on System default')
    expect(timesSaid(this.engine, standard, row.sessionId, 'on System default')).toBe(1)
    const deleted = await this.window.request('agent_delete', { agentId: created.agent.id }, 90_000)
    expect(deleted.error, JSON.stringify(deleted)).toBeUndefined()
    return row
  }

  /** The window's own restart or resume, which names no home. */
  async relaunch(type: 'agent_restart' | 'agent_resume'): Promise<void> {
    this.launchedAt = this.d.log().length
    const answer = await this.window.request(type, { agentId: this.agentId }, 90_000)
    expect(answer.error, JSON.stringify(answer)).toBeUndefined()
    this.pane = (await bound(this.window, this.agentId)).tmuxPane
  }

  /** Asked, and held where the old engine has ended and the new one has not started. */
  async held(to: Home, more: Row = {}): Promise<{ answer: Promise<Row>; release(): void }> {
    const bytes = await this.copy()
    const start = holdStart(this.d, this.pane)
    const answer = this.ask(to, bytes, more)
    // A restart answered before its new shell reached the gate never comes to it: the test ends on that answer, at once.
    const early = await Promise.race([start.waiting().then(() => null), answer])
    expect(early, `answered before its new shell was held: ${JSON.stringify(early)}`).toBeNull()
    expect(enginesOf(this.d, this.sessionId)).toEqual([])
    return { answer, release: start.release }
  }

  /** Sent from the window while its harness is held: taken by the gate, typed nowhere yet. */
  async sendHeld(text: string): Promise<void> {
    const from = this.d.log().length
    this.window.send('message', { agentId: this.agentId, content: text })
    await until('the message to be held', () => this.d.log().slice(from).includes(`[inject] ${sid(this.agentId)} held`), 10_000, 10)
  }

  /** The turn [text] was sent for, begun and ended, in what came to the window since [from]. */
  async answered(text: string, from: number): Promise<void> {
    const started = await this.window.waitFor((f) => f.type === 'turn_started' && f.agentId === this.agentId && f.payload?.userMessage === text, 45_000, `turn_started (${text})`, from)
    await this.window.waitFor((f) => f.type === 'turn_ended' && f.agentId === this.agentId, 45_000, `turn_ended (${text})`, this.window.frames.indexOf(started) + 1)
  }

  /** The harness, its pane and its conversation are the ones they were, on [at], with one engine, which drew no question first. */
  async runsOn(at: Home, resumes: number): Promise<void> {
    const pane = await until(`an engine on ${at.home ?? 'the default home'}, its start announced`, async () => {
      const shown = await this.d.capture(this.pane)
      return shown.includes(ACCOUNT_SCREEN) || TRUST_QUESTION.test(shown) || enginesOf(this.d, this.sessionId).length ? shown : null
    }, 30_000, 50)
    expect(pane).not.toContain(ACCOUNT_SCREEN)
    expect(pane).not.toMatch(TRUST_QUESTION)
    expect(enginesOf(this.d, this.sessionId)).toHaveLength(1)
    const row = await this.row()
    // The machine's default: Codex's row names it, Claude Code's does not.
    expect(row[homeField(this.engine)]).toBe(at.home ?? (this.engine === 'codex' ? at.files : null))
    expect(row).toMatchObject({ id: this.agentId, sessionId: this.sessionId, tmuxPane: this.pane, status: 'active' })
    expect(resumesOf(this.d, this.sessionId)).toBe(resumes)
    await this.read()
  }

  /** Nothing was closed: the engine that ran before still runs, on its own home, and takes a turn there. */
  async untouched(pids: number[], text: string): Promise<void> {
    expect(enginesOf(this.d, this.sessionId)).toEqual(pids)
    expect((await this.row())[homeField(this.engine)]).toBe(this.a.home)
    await this.window.turn(this.agentId, text)
    expect(this.said(this.a, text)).toBe(1)
    expect(this.said(this.b, text)).toBe(0)
  }
}

describe.each(ENGINES)('%s: a harness brought back in another home', (engine) => {
  let on: Awaited<ReturnType<typeof boot>>, failed = false
  beforeAll(async () => { on = await boot() })
  afterAll(async () => { await on?.d.close() })
  // One daemon serves the file's tests. A test that failed may have left it, or its tmux server, in any state, which the
  // next test must not start on: it gets a daemon of its own.
  beforeEach(async () => {
    if (failed) { await on.d.close(); on = await boot(); failed = false }
    onTestFailed(() => { failed = true })
  })

  it('goes on there in the same conversation and pane, one engine, with a turn the open window sees answered', async () => {
    const m = await Moving.begin(engine, on, 'moves')
    expect(on.tool.frames.find((frame) => frame.type === 'connected')?.payload?.features).toContain('restart-home')
    const terminal = await openTerminal(m.window, m.agentId)
    const [old] = enginesOf(m.d, m.sessionId)
    const answer = await m.ask(m.b, await m.copy())
    expect(answer.error, JSON.stringify(answer)).toBeUndefined()
    expect(answer).toMatchObject({ resumed: true, agent: { id: m.agentId, sessionId: m.sessionId, [homeField(engine)]: m.b.home } })
    await m.runsOn(m.b, 1)
    expect(IsolatedDaemon.alive(old)).toBe(false)
    await m.window.turn(m.agentId, 'on the other home')
    expect([m.said(m.a, 'on the other home'), m.said(m.b, 'on the other home')]).toEqual([0, 1])
    await until('the window\'s terminal to show the answer', () => terminal.drawn().includes('answer 1: on the other home'), 10_000, 20)
    expect(m.window.frames.filter((frame) => frame.type === 'terminal_closed' && frame.payload?.streamId === terminal.streamId)).toEqual([])
  })

  it('asks nothing about the folder the first home trusts', async () => {
    const m = await Moving.begin(engine, on, 'trusts')
    const trusts = () => { try { return readFileSync(m.b.trust, 'utf8').includes(m.cwd) } catch { return false } }
    expect(trusts()).toBe(false)
    expect((await m.ask(m.b, await m.copy())).error).toBeUndefined()
    expect(trusts()).toBe(true)
    await m.runsOn(m.b, 1)
    expect(await m.d.capture(m.pane)).toContain(`session ${m.sessionId} (resumed)`)
  })

  it('gives a message sent meanwhile to the engine on the new home, once', async () => {
    const m = await Moving.begin(engine, on, 'message')
    const restart = await m.held(m.b)
    const from = m.window.frames.length
    await m.sendHeld('sent while it moved')
    restart.release()
    expect((await restart.answer).error).toBeUndefined()
    await m.answered('sent while it moved', from)
    await m.runsOn(m.b, 1)
    // A second delivery would come before this one.
    await m.window.turn(m.agentId, 'after it')
    expect([m.said(m.a, 'sent while it moved'), m.said(m.b, 'sent while it moved')]).toEqual([0, 1])
  })

  it('keeps what is typed into the composer meanwhile', async () => {
    const m = await Moving.begin(engine, on, 'typed')
    const terminal = await openTerminal(m.window, m.agentId)
    const restart = await m.held(m.b)
    for (const key of 'typed while it ') terminal.type(key)
    restart.release()
    expect((await restart.answer).error).toBeUndefined()
    await m.runsOn(m.b, 1)
    const from = m.window.frames.length
    for (const key of 'moved\r') terminal.type(key)
    await m.answered('typed while it moved', from)
    expect([m.said(m.a, 'typed while it moved'), m.said(m.b, 'typed while it moved')]).toEqual([0, 1])
  })

  it('keeps every key typed from the moment it is held, whichever engine is there at the end', async () => {
    const m = await Moving.begin(engine, on, 'keys')
    const terminal = await openTerminal(m.window, m.agentId)
    const bytes = await m.copy(), logged = m.d.log().length
    let answer: Row | undefined
    const asked = m.ask(m.b, bytes).then((reply) => { answer = reply })
    await until('the look at the held harness', () => m.d.log().slice(logged).includes(`[restart] ${sid(m.agentId)} home · look`), 45_000, 1)
    let typed = ''
    // A key with each look at the pane: from the look on, across the record, the stop and the start.
    while (!answer) {
      const key = String.fromCharCode(97 + typed.length % 26)
      terminal.type(key)
      typed += key
      await m.d.capture(m.pane)
    }
    await asked
    if (answer!.error) expect(answer).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'used' })
    const from = m.window.frames.length
    terminal.type('\r')
    await m.answered(typed, from)
    const at = answer!.error ? [1, 0] : [0, 1]
    expect([m.said(m.a, typed), m.said(m.b, typed)]).toEqual(at)
  })

  // Taken by the daemon before the restart began to hold what comes: nothing would give it to the next engine.
  it.each(['a message', 'a paste into the terminal'])('is refused while %s is on its way into the pane, which the engine there gets', async (what) => {
    const m = await Moving.begin(engine, on, what === 'a message' ? 'underway' : 'pasting')
    const terminal = await openTerminal(m.window, m.agentId)
    const running = enginesOf(m.d, m.sessionId), bytes = await m.copy()
    const from = m.window.frames.length
    const paste = await holdPaste(m.d)
    try {
      if (what === 'a message') m.window.send('message', { agentId: m.agentId, content: 'already on its way' })
      else terminal.paste('already on its way')
      await paste.waiting()
      expect(await m.ask(m.b, bytes)).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: expect.stringMatching(/^(used|working)$/) })
      expect(await m.d.capture(m.pane)).not.toContain('already on its way')
    } finally { await paste.release() }
    if (what !== 'a message') {
      await until('the paste in the box', async () => (await m.d.capture(m.pane)).includes('already on its way'), 15_000, 20)
      terminal.type('\r')
    }
    await m.answered('already on its way', from)
    expect(m.said(m.a, 'already on its way')).toBe(1)
    await m.untouched(running, 'after the refusal')
    expect(resumesOf(m.d, m.sessionId)).toBe(0)
  })

  it('is refused with text in the box, which stays there', async () => {
    const m = await Moving.begin(engine, on, 'draft')
    const running = enginesOf(m.d, m.sessionId), bytes = await m.copy()
    await m.d.tmux.run('send-keys', '-t', m.pane, '-l', 'not sent yet')
    await until('the text in the box', async () => (await m.d.capture(m.pane)).includes('not sent yet'), 10_000, 20)
    expect(await m.ask(m.b, bytes)).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'draft' })
    expect(await m.d.capture(m.pane)).toContain('not sent yet')
    const from = m.window.frames.length
    await m.d.tmux.run('send-keys', '-t', m.pane, 'Enter')
    await m.answered('not sent yet', from)
    await m.untouched(running, 'after the refusal')
    expect(resumesOf(m.d, m.sessionId)).toBe(0)
  })

  it('is refused for a turn begun after the copy, while it runs and after it, until the conversation is copied again', async () => {
    const m = await Moving.begin(engine, on, 'turn')
    const running = enginesOf(m.d, m.sessionId), before = await m.copy()
    const from = m.window.frames.length
    m.window.send('message', { agentId: m.agentId, content: '!until turn' })
    await until('the turn in the transcript', () => readFileSync(transcriptOf(engine, m.a, m.sessionId)!, 'utf8').includes('considering: !until turn'), 45_000, 20)
    expect(await m.ask(m.b, before)).toMatchObject({ error: 'AGENT_CHANGED' })
    const within = copyNow(engine, m.a, m.b, m.sessionId)
    expect(await m.ask(m.b, within)).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'working' })
    writeFileSync(join(m.d.root, 'turn.release'), '')
    await m.answered('!until turn', from)
    expect(await m.ask(m.b, within)).toMatchObject({ error: 'AGENT_CHANGED' })
    await m.untouched(running, 'after the refusals')
    expect(resumesOf(m.d, m.sessionId)).toBe(0)
    expect((await m.ask(m.b, await m.copy())).error).toBeUndefined()
    await m.runsOn(m.b, 1)
    expect(m.said(m.b, 'after the refusals')).toBe(1)
  })

  it('is refused once its engine resumed another conversation after the copy', async () => {
    const m = await Moving.begin(engine, on, 'resumed')
    const first = m.sessionId, running = enginesOf(m.d, first)
    m.window.send('message', { agentId: m.agentId, content: '!clear' })
    m.sessionId = (await until('the new conversation', async () => { const row = await m.row(); return row.sessionId !== first && row }, 30_000, 50)).sessionId
    await m.window.turn(m.agentId, 'in the new conversation')
    const bytes = await m.copy()
    m.window.send('message', { agentId: m.agentId, content: `!resume ${first}` })
    await until('the first conversation again', async () => (await m.row()).sessionId === first, 30_000, 50)
    expect(await m.ask(m.b, bytes)).toMatchObject({ error: 'AGENT_CHANGED' })
    m.sessionId = first
    await m.untouched(running, 'after the refusal')
  })

  it.runIf(engine === 'claude')('is refused while more background commands run than may end, and else they have ended', async () => {
    const m = await Moving.begin(engine, on, 'background')
    const running = enginesOf(m.d, m.sessionId), release = join(m.d.root, 'background.release')
    try {
      const commands: number[] = []
      for (const pid of [`${release}.1`, `${release}.2`]) {
        await m.window.turn(m.agentId, `!background echo $$ > "${pid}"; while [ ! -e "${release}" ]; do sleep 0.2; done`)
        commands.push(await until('the command', () => existsSync(pid) && Number(readFileSync(pid, 'utf8'))))
      }
      const bytes = await m.copy(), alive = () => commands.map((pid) => IsolatedDaemon.alive(pid))
      for (const may of [{}, { endBackground: 1 }]) {
        expect(await m.ask(m.b, bytes, may)).toMatchObject({ error: 'SESSION_NOT_IDLE', reason: 'background' })
        expect([enginesOf(m.d, m.sessionId), alive()]).toEqual([running, [true, true]])
      }
      expect((await m.ask(m.b, bytes, { endBackground: 2 })).error).toBeUndefined()
      await m.runsOn(m.b, 1)
      expect(alive()).toEqual([false, false])
    } finally { writeFileSync(release, '') }
  })

  // A switch names its target, and landing elsewhere would be a wrong switch. A create's home no longer listed (a removed
  // account's) starts on System default, as at a resume (#5895, #5896).
  it('is refused a folder that is not listed at a restart, and a create there starts on System default, and nothing is written there', async () => {
    const m = await Moving.begin(engine, on, 'unlisted')
    const running = enginesOf(m.d, m.sessionId), other = makeHome(m.d, engine, 'not-listed')
    const files = () => readdirSync(other.home!).map((name) => [name, readFileSync(join(other.home!, name), 'utf8')])
    const before = files()
    expect(await m.ask(other, await m.copy())).toMatchObject({ error: 'INVALID_HOME' })
    const from = m.d.log().length
    const row = await m.createdOn(other.home!)
    expect(m.d.log().slice(from)).toContain(`[launch] ${engine} home not listed · System default`)
    // The machine's default: Codex's row names it, Claude Code's does not.
    expect(row[homeField(engine)]).toBe(engine === 'codex' ? defaultHome(m.d, engine).files : null)
    expect(files()).toEqual(before)
    await m.untouched(running, 'after the refusal')
    expect(resumesOf(m.d, m.sessionId)).toBe(0)
  })

  // An old Desktop's "Add Claude account" names one and creates an agent there to `/login` before it links it, and Claude
  // Code makes the folder at that `/login`: on System default that `/login` would replace System default's sign-in.
  it.runIf(engine === 'claude')('is refused an unlisted claude-profiles folder at a create, there or not, and nothing is made', async () => {
    const m = await Moving.begin(engine, on, 'harness-folder')
    const profiles = harnessPath('claude-profiles', m.d.env.HOME!, process.platform, thisComputer(m.d.env))
    const there = join(profiles, '3'), named = join(profiles, '4')
    mkdirSync(there, { recursive: true })
    for (const claudeHome of [there, named]) {
      const created = await m.tool.request('agent_create', { engine, cwd: m.cwd, bypassPermission: true, claudeHome }, 90_000)
      expect(created, claudeHome).toMatchObject({ error: 'INVALID_CLAUDE_HOME' })
    }
    expect(readdirSync(there)).toEqual([])
    expect(existsSync(named)).toBe(false)
  })

  it('comes back on its own home when the new one refuses it, and reads what was sent meanwhile there', async () => {
    const m = await Moving.begin(engine, on, 'returns')
    refuseResumes(m.b)
    const creationId = randomUUID(), restart = await m.held(m.b, { creationId })
    const from = m.window.frames.length
    await m.sendHeld('sent while it moved')
    restart.release()
    const failed = { state: 'failed', failure: { code: 'RESTART_FAILED', reason: 'old_home' } }
    expect(await restart.answer).toMatchObject(failed)
    expect(await m.tool.request('agent_create_status', { creationId })).toMatchObject(failed)
    await m.answered('sent while it moved', from)
    // One start on each home, the second of them on its own.
    await m.runsOn(m.a, 2)
    await m.window.turn(m.agentId, 'after it')
    expect([m.said(m.a, 'sent while it moved'), m.said(m.b, 'sent while it moved')]).toEqual([1, 0])
  })

  it('says that none runs when both refuse it, gives back what was sent, and can be resumed', async () => {
    const m = await Moving.begin(engine, on, 'neither')
    const terminal = await openTerminal(m.window, m.agentId)
    refuseResumes(m.b)
    const allow = refuseResumes(m.a)
    const restart = await m.held(m.b), from = m.window.frames.length
    await m.sendHeld('sent while it moved')
    terminal.type('typed')
    restart.release()
    expect(await restart.answer).toMatchObject({ error: 'RESTART_FAILED', reason: 'none' })
    const refused = (type: string) => (frame: Frame) => frame.type === type && frame.payload?.message === HOLD_REFUSAL_TEXT.stopped
    await m.window.waitFor((frame) => refused('error')(frame) && frame.agentId === m.agentId, 10_000, 'the message refused', from)
    const keys = await m.window.waitFor(refused('terminal_error'), 10_000, 'the keys refused', from)
    expect(payloadOf(keys)).toMatchObject({ code: 'TERMINAL_INPUT_FAILED', streamId: terminal.streamId })
    expect(m.window.frames.slice(from).filter(refused('error'))).toHaveLength(1)
    expect(await m.row()).toMatchObject({ status: 'stopped', sessionId: m.sessionId, [homeField(engine)]: m.a.home })
    allow()
    await m.relaunch('agent_resume')
    await m.runsOn(m.a, 3)
    await m.window.turn(m.agentId, 'resumed')
    expect([m.said(m.a, 'resumed'), m.said(m.a, 'sent while it moved'), m.said(m.b, 'sent while it moved')]).toEqual([1, 0, 0])
  })

  it('stops when it is stopped meanwhile: no engine starts after it, and what was sent goes back', async () => {
    const m = await Moving.begin(engine, on, 'stopped')
    const restart = await m.held(m.b), from = m.window.frames.length
    await m.sendHeld('sent while it moved')
    const stopped = await m.window.request('agent_delete', { agentId: m.agentId }, 90_000)
    expect(stopped.error, JSON.stringify(stopped)).toBeUndefined()
    restart.release()
    expect(await restart.answer).toMatchObject({ error: 'AGENT_CHANGED' })
    expect(resumesOf(m.d, m.sessionId)).toBe(0)
    await m.window.waitFor((frame) => frame.type === 'error' && frame.agentId === m.agentId, 10_000, 'the message given back', from)
    await m.d.twoMorePasses('after the stop')
    expect(await m.row()).toMatchObject({ status: 'stopped', sessionId: m.sessionId })
    expect(resumesOf(m.d, m.sessionId)).toBe(0)
    expect(enginesOf(m.d, m.sessionId)).toEqual([])
    await m.relaunch('agent_resume')
    await m.runsOn(m.a, 1)
    await m.window.turn(m.agentId, 'resumed')
    expect([m.said(m.a, 'sent while it moved'), m.said(m.b, 'sent while it moved')]).toEqual([0, 0])
  })

  // Codex writes its home's real path, whatever the link it was given: the row names that folder.
  it.runIf(engine === 'codex')('goes to a home named through a link', async () => {
    const m = await Moving.begin(engine, on, 'linked')
    const link = join(m.d.env.HOME!, 'homes', 'a-link')
    symlinkSync(m.b.home!, link)
    const answer = await m.ask({ ...m.b, home: link }, await m.copy())
    expect(answer.error, JSON.stringify(answer)).toBeUndefined()
    await m.runsOn(m.b, 1)
    await m.window.turn(m.agentId, 'through the link')
    expect(m.said(m.b, 'through the link')).toBe(1)
    expect((await m.ask(m.a, await m.copy(m.b, m.a))).error).toBeUndefined()
    await m.runsOn(m.a, 2)
  })
})

describe('a harness that was brought to another home', () => {
  let on: Awaited<ReturnType<typeof boot>> | undefined
  afterEach(async () => { await on?.d.close(); on = undefined })

  // From the machine's default home. Claude Code's account screen would be drawn at each of these starts: the conversation is the
  // first account's, and the second is signed in on B. B is what each app links today: for Claude Code an account Harness made
  // and signed in (#5844), as a folder of the person's linked by hand leaves the list at the next start (below); for Codex the
  // Desktop's own field, a folder linked by hand, which stays on its list.
  it.each(ENGINES)('%s: stays there after the daemon restarts, at its next restart and in a fork, and goes back', async (engine) => {
    on = await boot({ accounts: engine === 'claude' })
    const { d } = on
    const made = await on.accounts?.account(engine)
    // A real sign-in leaves the file Claude Code keeps trust in, where the restart writes the first home's yes; the fake's
    // sign-in is a file of its own alone.
    if (made) writeFileSync(made.trust, '{"numStartups":1}')
    const m = await Moving.begin(engine, on, 'stays', defaultHome(d, engine), made)
    const { a, b } = m
    const field = homeField(engine)
    expect((await m.ask(b, await m.copy())).error).toBeUndefined()
    await m.runsOn(b, 1)
    await m.window.turn(m.agentId, 'on the other home')

    m.launchedAt = d.log().length
    await d.restart()
    m.window = await LocalClient.connect(d)
    m.tool = await LocalClient.connect(d, { tool: true })
    await d.twoMorePasses('with a copy in each home')
    await m.runsOn(b, 1)
    await m.window.turn(m.agentId, 'after the daemon')
    expect([m.said(a, 'after the daemon'), m.said(b, 'after the daemon')]).toEqual([0, 1])

    await m.relaunch('agent_restart')
    await m.runsOn(b, 2)
    if (engine === 'codex') expect(await linkedHomes(m.window, engine)).toContain(b.home)
    await m.window.turn(m.agentId, 'after its next restart')

    m.launchedAt = d.log().length
    const forked = await m.window.request('agent_fork', { agentId: m.agentId, name: 'a fork' }, 90_000)
    expect(forked.error, JSON.stringify(forked)).toBeUndefined()
    const fork = await bound(m.window, forked.agent.id)
    expect(fork[field]).toBe(b.home)
    expect(await d.capture(fork.tmuxPane)).not.toContain(ACCOUNT_SCREEN)
    await m.read(fork.id)
    await m.window.turn(fork.id, 'in the fork')
    expect(timesSaid(engine, b, fork.sessionId, 'in the fork')).toBe(1)

    const back = await m.ask(a, await m.copy(b, a))
    expect(back.error, JSON.stringify(back)).toBeUndefined()
    const starts = resumesOf(d, m.sessionId)
    await m.runsOn(a, starts)
    await m.window.turn(m.agentId, 'back on the first')
    expect([m.said(a, 'back on the first'), m.said(b, 'back on the first')]).toEqual([1, 0])
    expect([m.said(a, 'before the move'), m.said(a, 'on the other home'), m.said(a, 'after its next restart')]).toEqual([1, 1, 1])
    expect(transcriptOf(engine, b, m.sessionId)).toBeDefined()
  })

  // #5844 made an account one Harness made by a sign-in. A Claude Code folder of the person's that an earlier release linked by
  // hand leaves the list at the next start, once its stopped agents are on System default, and keeps every file (#5896).
  // Made as an earlier release left one: its conversations are System default's, through Harness's link to `projects` in it.
  it('claude: a folder linked by hand leaves the list at the next start, its stopped harness resumes on System default, and its files stay', async () => {
    const accounts = await AccountsDaemon.start()
    on = { d: accounts.d, window: accounts.client, tool: await LocalClient.connect(accounts.d, { tool: true }) }
    const { d } = on
    const standard = defaultHome(d, 'claude'), mine = makeHome(d, 'claude', 'by-hand-a'), link = join(mine.files, 'projects')
    symlinkSync(join(standard.files, 'projects'), link)
    const m = await Moving.begin('claude', on, 'by-hand', mine)
    const stopped = await m.window.request('agent_delete', { agentId: m.agentId }, 90_000)
    expect(stopped.error, JSON.stringify(stopped)).toBeUndefined()
    await until('the harness to stop', async () => (await m.row()).status === 'stopped', 60_000, 50)
    const files = below(mine.files).sort()
    expect(files).toContain(link)
    expect(files.length).toBeGreaterThan(1)
    expect(await linkedHomes(m.window, 'claude')).toContain(mine.home)

    const from = d.log().length
    await d.restart()
    m.window = await LocalClient.connect(d)
    m.tool = await LocalClient.connect(d, { tool: true })
    await until('the folder off the list', async () => !(await linkedHomes(m.window, 'claude')).includes(mine.home!), 60_000, 250)
    expect(d.log().slice(from)).toContain('[accounts] claude stopped agents to System default · 1')
    expect((await m.row()).claudeHome).toBeNull()
    // Every file of its own is there still; only Harness's link went.
    expect(below(mine.files).sort()).toEqual(files.filter((file) => file !== link))

    const resumes = resumesOf(d, m.sessionId)
    await m.relaunch('agent_resume')
    await m.runsOn(standard, resumes + 1)
    await m.window.turn(m.agentId, 'on System default')
    expect([m.said(standard, 'before the move'), m.said(standard, 'on System default')]).toEqual([1, 1])
  })
})
