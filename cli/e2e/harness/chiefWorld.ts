/**
 * A person with Chief, for the end-to-end stories: their computer (or two), signed in to the fake backend, with the real
 * daemon, the real devices process and the real Chief process on it; agents in real panes; a Harness Pro on a fake cable
 * (harness/chiefPro.ts); and Chief's model and voice (harness/chiefRelay.ts), which the real Claude Code speaks to.
 *
 * Chief's own Claude Code is a real one (harness/chiefProgram.ts), with its own settings folder and its own model, here on 127.0.0.1.
 * The stories run where the person has one too, and are skipped elsewhere: a build from before Chief had its own ran on that.
 */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { b64e, newIdentity } from '../../src/lib/e2ee/core.js'
import { resolveBinaryOnPath } from '../../src/lib/binaryOnPath.js'
import { outweighs } from '../../src/chief/brain/decisions.js'
import { chiefFolder } from '../../src/chief/folder.js'
import { Book } from '../../src/chief/shared/book.js'
import { stepsFolder } from '../../src/chief/watch/store.js'
import type { Decision, Mode } from '../../src/chief/types.js'
import { tellDevices } from '../../src/devices/listenerClient.js'
import { ChiefPro, MACS } from './chiefPro.js'
import { giveProgram } from './chiefProgram.js'
import { ChiefRelay } from './chiefRelay.js'
import { ChiefTrainer } from './chiefTrainer.js'
import { LocalClient, type Frame } from './client.js'
import { CLI_ROOT, until, type DaemonOptions, type IsolatedDaemon } from './daemon.js'
import { FakeBackend } from './fakeBackend.js'
import { signedInDaemon, startFleet, writeE2ee, type Fleet } from './fleet.js'

/** The person's own Claude Code, by the worker's PATH; a developer's Mac keeps it in ~/.local/bin. */
export const REAL_CLAUDE = resolveBinaryOnPath('claude', { ...process.env, PATH: `${process.env.PATH}:${join(homedir(), '.local', 'bin')}` })

/** `E2E_STORIES=2/5`: of the stories that each have a world of their own, every fifth from the second on, one after another. So a long
 *  file runs in five processes: a world that starts or ends holds up every other one in its process, for seconds. */
const [MINE, OF] = (process.env.E2E_STORIES ?? '1/1').split('/').map(Number)
let stories = 0
export const isMine = (): boolean => stories++ % OF === MINE - 1
export const ONE_BY_ONE = process.env.E2E_STORIES !== undefined

/** No clip of Chief's counts so far. */
const QUIET_CLIP = 2 ** 31 - 1

const person = (letter: string, name: string) => ({
  machineId: `${letter}1`.repeat(16), computerId: `e2e-computer-0000-0000-00000000000${letter}`, name: `${name}-mac`, token: `e2e-token-machine-${letter}`,
  account: name, email: `${name}@acme.example`, identity: newIdentity(),
})
const MACHINE = person('a', 'kim'), COLLEAGUE = person('d', 'dee')

/** `CHIEF_MODE=advice`: the stories that say nothing of it go in that one, with a model of the person's own that would say yes to everything. What they
 *  hear is more than those stories expect; what is sent has to be the same. */
const MODE = process.env.CHIEF_MODE as Mode | undefined

export interface WorldOptions {
  /** A second computer of the person's, paired with the first: a Pro may be plugged into either. */
  second?: boolean
  /** The tester's key file, in place of the fake relay's: null for none. */
  key?: string | null
  env?: DaemonOptions['env']
  /** The computer's clock can be moved on (`later`): what takes Chief an hour is seen in a minute. */
  clock?: true
  /** The computer runs this build, an installed cli.js, in place of the checkout's. */
  build?: string
  /** Run before the computer's daemon first starts: what its home holds already. */
  before?(daemon: IsolatedDaemon): Promise<void> | void
  /** Nobody has ever spoken with Chief here: it says first who it is. */
  isNew?: true
  /** The Pro they have, where it is not the newest. */
  pro?: Omit<Parameters<typeof ChiefPro.open>[0], 'backend'>
  /** How Chief goes about what waits (chief/decide/mode.ts). Left out, with the question alone, as most stories are about something else; `null`: as it is
   *  where nobody ever chose. */
  mode?: Mode | null
  /** Others were heard here this week: whom words are for is weighed by it (brain/toWhom.ts). */
  isOfMany?: true
}

/** What is there of Chief already: they spoke with it two days ago, and said how it goes about what waits. */
function knowsChief({ daemon, machineId }: { daemon: IsolatedDaemon; machineId: string }, { isNew, mode = MODE ?? 'ask' }: WorldOptions): void {
  if (isNew && mode === null) return
  const folder = chiefFolder(machineId, daemon.dataDir)!
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const book = new Book(folder)
  if (mode !== null) book.write('settings', { mode })
  if (!isNew) book.write('talk', { t: new Date(Date.now() - 48 * 60 * 60_000).toISOString(), heard: 'bye', said: 'Bye.' })
}

/** Somebody else was heard beside this Pro two days ago. */
function heardOthers({ daemon, machineId }: { daemon: IsolatedDaemon; machineId: string }): void {
  const folder = chiefFolder(machineId, daemon.dataDir)!
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  new Book(folder).write('talk', { t: new Date(Date.now() - 48 * 60 * 60_000).toISOString(), heard: '', said: '', over: true, many: true })
}

/** Claude Code as a Chief from before it had its own starts it is the real one; as an agent, in a pane, the suite's fake, as everywhere. One program by
 *  that name is on a computer, so which it is is told by the arguments only Chief gives. The fake can be made to hang
 *  (`hang`): a stopped process would not do, as tmux and its pane's shell set one going again. */
function realForChief(daemon: IsolatedDaemon): void {
  const file = join(daemon.binDir, 'claude'), [shebang, ...fake] = readFileSync(file, 'utf8').split('\n')
  writeFileSync(file, [
    shebang,
    `if (process.argv.includes('mcp__chief')) process.execve(${JSON.stringify(REAL_CLAUDE)}, ['claude', ...process.argv.slice(2)], process.env)`,
    `setInterval(() => { while (require('node:fs').existsSync(${JSON.stringify(join(daemon.root, 'hang'))})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50) }, 20).unref()`,
    ...fake,
  ].join('\n'))
}

/** A computer of [who]'s, signed in, with the identity its account knows it by. */
async function signIn(backend: FakeBackend, who: typeof MACHINE, env: DaemonOptions['env'] = {}): Promise<IsolatedDaemon> {
  backend.addMachine({ ...who, pub: b64e(who.identity.pub) })
  const daemon = await signedInDaemon(backend, who, env)
  await writeE2ee(daemon, { 'identity.json': { priv: b64e(who.identity.priv), pub: b64e(who.identity.pub) } })
  return daemon
}

/** What stands over a word of another agent's. */
export const BY_ITS_LEAD = '[from lead · Claude Code · kim-mac, the harness that started you. It reads your answer itself.]\n\n'

/** One of the person's computers. [dials]: the list of what is on its cable, in the person's hand. */
export interface Desk { readonly daemon: IsolatedDaemon; readonly machineId: string; window: LocalClient; readonly dials: string }

/** What a tap on a row says of [spoken]: the question alone, with the row's name before it where that names nothing. The rest is for who asks for more. */
export const asTapped = (spoken: string): RegExp => new RegExp(`^(?:[^.?!:]+: )?${spoken.split(/(?<=[.!?]) /).at(-1)!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)

/** What cannot be taken back is read back whole before it goes: "Should I ask Docs to publish the guide now?", or what the agent told and its question once
 *  more, "Docs: the letter is written. Send it today?" (brain/second.ts). */
export const READ_BACK = /\bshould I (?:ask|tell)\b[^?]*\?$|^(?:\[\w+\] )?[^:.?]{2,40}: [^?]+\. [^?]+\?$/i

export class ChiefWorld {
  private words = 0
  /** Of each desk, an agent of the person's own that asks nothing: where they go on to something else. */
  private aside = new Map<Desk, string>()
  private readonly more: ChiefPro[] = []
  private readonly others: IsolatedDaemon[] = []
  private constructor(
    readonly backend: FakeBackend, readonly relay: ChiefRelay, readonly pro: ChiefPro,
    readonly desk: Desk, readonly second: Desk | null, private readonly own: string, private readonly fleet: Fleet | null,
  ) { pro.quiets = (is) => this.setQuiet(is) }

  static async start(options: WorldOptions = {}): Promise<ChiefWorld> {
    const folder = mkdtempSync(join(tmpdir(), 'chief-'))
    const dials = ['dials.json', 'dials-second.json'].map((name) => join(folder, name))
    for (const list of dials) writeFileSync(list, '[]')
    const relay = await ChiefRelay.start()
    const clock = join(folder, 'clock')
    writeFileSync(clock, '0')
    const [env, envB] = dials.map((list): Record<string, string> => ({
      CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: list,
      ...(options.clock && { NODE_OPTIONS: `--import ${join(CLI_ROOT, 'e2e/harness/clockShift.mjs')}`, E2E_CLOCK_SHIFT_FILE: clock }), ...options.env as Record<string, string>,
    }))
    const keep = async (daemon: IsolatedDaemon, machineId: string): Promise<void> => {
      realForChief(daemon)
      await giveProgram(daemon, machineId)
      if (options.key === null) return
      const config = join(daemon.env.HOME!, '.config', 'harness')
      mkdirSync(config, { recursive: true, mode: 0o700 })
      writeFileSync(join(config, 'pro-relay.key'), options.key ?? relay.keyFile, { mode: 0o600 })
    }
    let backend: FakeBackend | undefined, fleet: Fleet | null = null, pro: ChiefPro | undefined
    const daemons: IsolatedDaemon[] = []
    try {
      let desks: Array<{ daemon: IsolatedDaemon; machineId: string }>
      if (options.second) {
        fleet = await startFleet({ mutual: true, envA: env, envB })
        backend = fleet.backend
        desks = [fleet.a, fleet.b]
        for (const { daemon, machineId } of desks) await keep(daemon, machineId)
      } else {
        backend = await FakeBackend.start()
        const daemon = await signIn(backend, MACHINE, env)
        daemons.push(daemon)
        await keep(daemon, MACHINE.machineId)
        if (options.build) Object.assign(daemon['options'], { scriptPath: options.build })
        await options.before?.(daemon)
        await daemon.start()
        desks = [{ daemon, machineId: MACHINE.machineId }]
      }
      // Chief starts once a Pro is there.
      for (const desk of desks) knowsChief(desk, options)
      if (options.isOfMany) desks.forEach(heardOthers)
      // Its steps are kept, as for one who has watched it: what a story prints as it fails is read from them.
      for (const { daemon, machineId } of desks) mkdirSync(stepsFolder(chiefFolder(machineId, daemon.dataDir)!), { recursive: true, mode: 0o700 })
      const [desk, second] = await Promise.all(desks.map(async ({ daemon, machineId }, i) => ({ daemon, machineId, dials: dials[i], window: await LocalClient.connect(daemon, { machineId }) })))
      if (MODE) {
        backend.decides = new ChiefTrainer(true)
        // What a yes to the question takes, so that a bare yes is the same with its advice and without.
        backend.decides.picks = ({ options }) => ({ option: options.find((one) => /^(?:yes|có)\b/i.test(one)) ?? [...options].sort()[0]!, sure: 0.8 })
      }
      // As the owner's Pro is heard: while they speak, and not once all of it was uploaded. `CHIEF_FINAL_MS=300`: their last word is made
      // out as late as a real one is, by which the computer has begun on it and may have the microphone open again.
      backend.speechStream = { wordMs: 20, finalMs: Number(process.env.CHIEF_FINAL_MS ?? 20) }
      pro = await ChiefPro.open({ ...options.pro, backend })
      return new ChiefWorld(backend, relay, pro, desk, second ?? null, folder, fleet)
    } catch (error) {
      await pro?.close()
      await Promise.allSettled(daemons.map((daemon) => daemon.close()))
      await (fleet ?? backend)?.close()
      await relay.close()
      throw error
    }
  }

  get daemon(): IsolatedDaemon { return this.desk.daemon }
  get log(): string { return this.daemon.log() }

  /** The Pro goes on [desk]'s cable, and Chief is there: the light. `dim`: it is not to be, as there is no Chief. */
  async plug({ dim = false, desk = this.desk, pro = this.pro }: { dim?: boolean; desk?: Desk; pro?: ChiefPro } = {}): Promise<void> {
    writeFileSync(desk.dials, JSON.stringify([{ serial: 'E2E-PRO', path: pro.path }]))
    pro.dial.keepGreeting()
    const first = dim ? 'agents.end' : 'chief.ready'
    try { await pro.dial.next((m) => m.t === first, 60_000, first) } catch (error) {
      console.log(`---- daemon log\n${desk.daemon.log().split('\n').filter((line) => /chief|devices|cable: dial/i.test(line)).slice(-40).join('\n')}`)
      throw error
    }
  }
  async unplug(pro = this.pro): Promise<void> {
    for (const desk of [this.desk, this.second]) if (desk && readFileSync(desk.dials, 'utf8').includes(pro.path)) writeFileSync(desk.dials, '[]')
    await pro.lose()
  }
  /** The person has another Pro. */
  async anotherPro(): Promise<ChiefPro> {
    const pro = await ChiefPro.open({ mac: MACS.another, backend: this.backend })
    pro.quiets = (is) => this.setQuiet(is)
    this.more.push(pro)
    return pro
  }

  /** A colleague's computer, on another account, which they share with this person and this person has added. */
  async colleague(): Promise<Desk> {
    const daemon = await signIn(this.backend, COLLEAGUE)
    this.others.push(daemon)
    await daemon.start()
    const desk: Desk = { daemon, machineId: COLLEAGUE.machineId, dials: '', window: await LocalClient.connect(daemon, { machineId: COLLEAGUE.machineId }) }
    await until('both computers on the relay', () => (this.backend.nodeUp(COLLEAGUE.machineId) && this.backend.nodeUp(MACHINE.machineId)) || null, 30_000)
    const share = await until('sharing to be there', async () => { const answer = await desk.window.request('shared_machines', { action: 'set', emails: [], sameDomain: true }, 30_000); return answer.error ? null : answer }, 30_000, 500)
    if (share.sameDomain !== true) throw new Error(`not shared: ${JSON.stringify(share)}`)
    const added = await this.desk.window.request('shared_machines', { action: 'add', machineId: COLLEAGUE.machineId }, 30_000)
    if (added.ok !== true) throw new Error(`not added: ${JSON.stringify(added)}`)
    return desk
  }

  /** A window on [desk] again, after its daemon started again. What was heard before is the old one's. */
  async reconnect(desk: Desk = this.desk): Promise<void> {
    const seen = desk.window.frames
    desk.window.close()
    desk.window = await LocalClient.connect(desk.daemon, { machineId: desk.machineId })
    desk.window.frames.unshift(...seen)
  }

  /** An agent in a pane of [desk]'s, on a conversation of its own. */
  async agent(name: string, desk: Desk = this.desk, engine: 'claude' | 'codex' = 'claude'): Promise<string> {
    const cwd = join(desk.daemon.projectsDir, name)
    mkdirSync(cwd, { recursive: true })
    const created = await desk.window.request('agent_create', { engine, cwd, bypassPermission: true, name }, 90_000)
    if (created.error) throw new Error(`${name}: ${JSON.stringify(created)}`)
    await until(`${name} to have its conversation`, async () => {
      const { agents } = await desk.window.request<{ agents: Array<Record<string, any>> }>('agents_list', {}, 30_000)
      const agent = agents.find(({ id }) => id === created.agent.id)
      return agent?.sessionId && agent.status === 'active' ? agent : null
    }, 60_000, 250)
    return created.agent.id
  }

  /** The agent's turn ends with exactly [text]. Whoever is at its keyboard started it. */
  async says(agentId: string, text: string, desk: Desk = this.desk): Promise<void> {
    await (await this.works(agentId, desk))(text)
  }
  /** It goes on by itself, with no word of the person's: the agent it works for gave it something to do, and its turn ends with [text]. Chief begins with that by itself, and never
   *  with what comes from the agent that they are typing to. */
  async goesOn(agentId: string, text: string, desk: Desk = this.desk): Promise<void> {
    await (await this.works(agentId, desk, BY_ITS_LEAD))(text)
  }
  /** The person has the agent work, now, until it ends its turn with what the function is given: long after they left, it may be. */
  async works(agentId: string, desk: Desk = this.desk, header = '', tells: (content: string) => unknown = (content) => desk.window.send('message', { agentId, content })): Promise<(text: string) => Promise<void>> {
    const gate = `says-${++this.words}`
    const since = desk.window.frames.length
    await tells(`${header}!until ${gate} 240`)
    await desk.window.waitFor(isTurn('turn_started', agentId), 45_000, `${agentId}'s turn`, since)
    return async (text) => {
      // Whole or not at all: the engine looks for it many times a second, and takes an empty one for no words.
      const release = join(desk.daemon.root, `${gate}.release`)
      writeFileSync(`${release}.new`, text)
      renameSync(`${release}.new`, release)
      await desk.window.waitFor(isTurn('turn_ended', agentId), 45_000, `${agentId} to say it`, since)
    }
  }

  /** They go on to something else: a prompt to an agent of their own that asks nothing. A pause in what they do (part 13a), and
   *  they leave the agent they were with, whose asks Chief may bring from then on (part 5). */
  async elsewhere(desk: Desk = this.desk): Promise<void> {
    let notes = this.aside.get(desk)
    if (!notes) this.aside.set(desk, notes = await this.agent('notes', desk))
    await this.says(notes, 'Noted.', desk)
  }
  /** The same once Chief has opened a decision on each of [topics]: only what they do after that is a pause it may begin at. */
  async leaves(...topics: string[]): Promise<void> {
    await until(`${topics.join(', ')} to be open`, () => topics.every((topic) => this.decisions().some((d) => d.topic === topic && !d.how)) || null, 30_000, 50)
    await this.elsewhere()
  }
  /** In the middle of a turn that `works` began, the agent says what it is at and runs its next command, as Claude Code writes that down. */
  async writes(agentId: string, text: string): Promise<void> {
    const { agents } = await this.desk.window.request<{ agents: Array<Record<string, any>> }>('agents_list', {}, 30_000), { sessionId } = agents.find(({ id }) => id === agentId)!
    const root = this.daemon.env.CLAUDE_PROJECTS_DIR!, file = readdirSync(root, { recursive: true, encoding: 'utf8' }).find((name) => name.endsWith(`${sessionId}.jsonl`))
    if (!file) throw new Error(`no conversation of ${agentId} in ${root}`)
    const id = randomUUID(), now = new Date(Date.now() + Number(readFileSync(join(this.own, 'clock'), 'utf8'))).toISOString()
    const line = (record: object) => `${JSON.stringify({ parentUuid: null, isSidechain: false, userType: 'external', entrypoint: 'cli', sessionId, timestamp: now, uuid: randomUUID(), ...record })}\n`
    appendFileSync(join(root, file), line({ type: 'assistant', message: { id: `msg_${id}`, role: 'assistant', content: [{ type: 'text', text }, { type: 'tool_use', id: `toolu_${id}`, name: 'Bash', input: { command: 'make' } }], stop_reason: 'tool_use' } })
      + line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${id}`, content: 'done' }] } }))
  }
  /** [from] writes to [to] with Agent Messages, as an agent does with `harness send`: into its pane, with who it is from. */
  async sends(from: string, to: string, text: string): Promise<void> {
    const { window } = this.desk, list = async () => (await window.request<{ agents: Array<Record<string, any>> }>('agents_list', {}, 30_000)).agents
    if (!this.backend.agentMessages) {
      this.backend.agentMessages = { revision: 1, machines: [{ machineId: this.desk.machineId, name: 'kim-mac' }], tabs: [{ id: 'team', name: 'team', panes: (await list()).map(({ id }) => ({ machineId: this.desk.machineId, agentId: id })) }] }
      this.backend.setExperiment('agent_messages', true)
    }
    const all = await list(), [sender, taker] = [from, to].map((id) => all.find((agent) => agent.id === id)!)
    await until(`${taker.name} to get it`, async () => {
      const answer = await window.request<Record<string, any>>('agent_messages', { action: 'send', pane: sender.tmuxPane, to: [taker.name], text }, 40_000)
      return answer.error ? null : answer
    }, 60_000, 500)
    await this.given(to, text)
  }

  /** Waits for a turn of the agent's that was started by words holding [words]: what it was really given. */
  async given(agentId: string, words: string, desk: Desk = this.desk, ms = 45_000): Promise<string> {
    const frame = await desk.window.waitFor((f) => isTurn('turn_started', agentId)(f) && String(f.payload?.userMessage).includes(words), ms, `the agent to be given “${words}”`)
    return String(frame.payload!.userMessage)
  }
  /** Every message the agent was given, `says`'s own aside. */
  allGiven(agentId: string, desk: Desk = this.desk): string[] {
    return desk.window.frames.filter(isTurn('turn_started', agentId)).map((f) => String(f.payload?.userMessage)).filter((text) => !/^(?:\[from lead [^\]]*\]\s*)?!until says-/.test(text))
  }

  /** Every message in the agent's own conversation, also what it took while no window was there to see it: Harness started again. */
  async conversation(agentId: string, desk: Desk = this.desk): Promise<string[]> {
    const page = await desk.window.request<{ events?: Array<{ type: string; payload?: { content?: unknown } }>; error?: unknown }>('session_get', { sessionId: agentId, limit: 100 }, 60_000)
    if (!page.events) throw new Error(`no conversation of ${agentId}: ${JSON.stringify(page.error)}`)
    return page.events.filter(({ type }) => type === 'user_message').map(({ payload }) => String(payload?.content))
  }

  /** What the person says to Chief, heard as [words]; with a [gain] under 1 somebody further off. */
  tell(words: string, pro = this.pro, gain = 1): string {
    this.backend.speech = words
    this.said = { at: Date.now(), heard: pro.heard.length }
    return pro.speak(gain)
  }
  /** They told Chief to be quiet, for a year, or that time is over: as the devices have it from him, with no clip that would be heard. */
  setQuiet(is: boolean): void {
    const { daemon } = this.desk, until = new Date(is ? Date.now() + 365 * 86_400_000 : 0).toISOString()
    void tellDevices(daemon.dataDir, { type: 'chiefSay', id: QUIET_CLIP, text: 'Okay.', answers: 'nobody', quiet: until }, { timeoutMs: 10_000 })
  }
  /** Chief says nothing of its own from here. It reaches Chief a moment later and ends the talk that is on: what is begun
   *  before that would be cut by it. */
  async quiets(pro = this.pro): Promise<void> {
    const words = (): number => { try { return readFileSync(join(this.folderOn(this.desk), 'quiet.jsonl'), 'utf8').split('\n').length } catch { return 0 } }, before = words()
    pro.setQuiet(true)
    await until('quiet to reach Chief', () => words() > before || null, 10_000, 20)
    await new Promise((done) => setTimeout(done, 200))
  }
  /** They say it, and it goes: what cannot be taken back Chief reads back whole first, and it goes at their yes to that. What was read back, or ''. */
  async decides(words: string, pro = this.pro): Promise<string> {
    const since = pro.heard.length
    this.tell(words, pro)
    const { text } = await pro.says(since, 30_000)
    if (!READ_BACK.test(text)) return ''
    await until('it to listen', () => pro.isListening || null, 15_000, 20)
    this.tell('Yes.', pro)
    return text
  }
  private said = { at: 0, heard: 0 }
  /** Nothing more is to come to what they said last. The light alone does not tell: before a last word that is made out late it listens
   *  again, while Chief is still about to answer. */
  get isOver(): boolean {
    const isLate = (this.backend.speechStream?.finalMs ?? 0) > 100
    return this.pro.thinking === null && !this.pro.speaking && !this.pro.isPausing && (!isLate || this.pro.heard.length > this.said.heard || Date.now() - this.said.at > 7_000)
  }

  /** So much later on this computer: its clock is moved on, and [ms] of it pass in no time. */
  later(ms: number): void {
    const file = join(this.own, 'clock')
    writeFileSync(file, String(Number(readFileSync(file, 'utf8')) + ms))
    for (const pro of [this.pro, ...this.more]) pro.passes(ms)
  }
  /** Something at the desk is touched now, by the clock of the world: with keys, or clicks and scrolls, in so many seconds since the last time; without either the mouse was only moved. */
  async hands(did: { keys?: number; mouse?: number } = {}): Promise<void> { await this.desk.daemon.desk(-Number(readFileSync(join(this.own, 'clock'), 'utf8')), did) }
  /** They are at the desk for [ms] of the world's clock, and do that there, or until [isOver]. */
  async sits(ms: number, did: { keys?: number; mouse?: number } = {}, isOver: () => boolean = () => false): Promise<void> {
    for (let left = ms; left > 0 && !isOver(); left -= 4 * 60_000) {
      this.later(Math.min(left, 4 * 60_000))
      // Its clock moved on, so its cables are opened anew. They are there and at it all the while.
      for (let n = 0; n < 6 && !isOver(); n++) { await this.hands(did); await new Promise((done) => setTimeout(done, 3_000)) }
      // A talk in which the clock jumps loses its cable, and is no talk of theirs.
      if (this.pro.talk && !isOver()) await until('the talk to be over', () => !this.pro.talk || null, 40_000, 100)
    }
  }
  /** The computer slept for [ms], and they unlock it. Chief's timers stood still, and a touch alone has it look at nothing. */
  async wakes(ms: number): Promise<void> {
    this.later(ms)
    await this.lock(true)
    await this.lock(false)
  }
  /** They are back after [ms], and touch the Pro now and then: a computer whose clock moved on so far takes itself for one that
   *  slept, and opens its cables anew, and what is touched meanwhile it never hears of. Once Chief begins they listen: a touch would end
   *  its talk. */
  async back(ms: number): Promise<void> {
    const readies = (): number => this.pro.dial.messages.filter(({ t }) => t === 'chief.ready').length, before = readies()
    this.later(ms)
    await until('its cable to be open again', () => readies() > before || null, 16_000, 100).catch(() => {})
    for (const screen of ['live', 'light', 'decisions', 'light'] as const) {
      if (this.pro.talk) return
      this.pro.passes(60_000)
      this.pro.swipe(screen)
      await until('Chief to begin', () => this.pro.talk, 3_000, 20).catch(() => {})
    }
  }
  /** The computer is locked, or unlocked, as Harness Desktop tells the devices. */
  async lock(on: boolean, { daemon }: Desk = this.desk): Promise<void> {
    if (!await tellDevices(daemon.dataDir, { type: on ? 'lock' : 'unlock' }, { timeoutMs: 10_000 })) throw new Error(`the devices took no ${on ? 'lock' : 'unlock'}`)
  }

  /** Chief's own folder, whatever the account's is called. */
  get folder(): string { return this.folderOn(this.desk) }
  folderOn(desk: Desk): string {
    const root = join(desk.daemon.dataDir, 'chief')
    const accounts = readdirSync(root).filter((name) => statSync(join(root, name)).isDirectory())
    if (accounts.length !== 1) throw new Error(`Chief's folder holds ${accounts.join(', ') || 'nothing'}`)
    return join(root, accounts[0])
  }
  /** Each decision as it stands: what the person said to Chief, else the line that was written last. */
  decisions(desk = this.desk): Decision[] {
    let text = ''
    try { text = readFileSync(join(this.folderOn(desk), 'decisions.jsonl'), 'utf8') } catch { return [] }
    const stands = new Map<string, Decision>()
    for (const line of text.split('\n').filter(Boolean)) {
      const one = JSON.parse(line) as Decision, had = stands.get(one.id)
      if (!had || outweighs(one, had)) stands.set(one.id, one)
    }
    return [...stands.values()]
  }
  /** Every file Chief keeps on [desk], and its mode: name, permissions, text. */
  files(desk = this.desk): Array<{ path: string; mode: number; text: string; born: number }> {
    const all: ReturnType<ChiefWorld['files']> = []
    const walk = (path: string) => {
      const stat = statSync(path, { throwIfNoEntry: false })
      // A file on its way to its own name is there one moment and gone the next.
      if (!stat || path.endsWith('.tmp')) return
      if (stat.isDirectory()) {
        all.push({ path, mode: stat.mode & 0o777, text: '', born: stat.birthtimeMs })
        // Not Chief's own program: 350 MB read as text stop the story for seconds.
        for (const name of readdirSync(path)) if (name !== 'engine') walk(join(path, name))
      } else if (stat.isFile()) all.push({ path, mode: stat.mode & 0o777, text: readFileSync(path, 'utf8'), born: stat.birthtimeMs })
    }
    walk(join(desk.daemon.dataDir, 'chief'))
    return all
  }

  /** What Chief did last on [desk] and why, as whoever watches it reads that: a line for each step that code had a say in. */
  why(last = 14, desk = this.desk): string {
    try {
      const steps = new Map<string, { title?: string; code?: string[]; t?: string; at?: string }>()
      for (const { path, text } of this.files(desk)) if (/\/steps\/[^/]*\.jsonl$/.test(path)) for (const line of text.split('\n')) if (line) { const step = JSON.parse(line); steps.set(step.id, { ...steps.get(step.id), ...step }) }
      return [...steps.values()].filter(({ title, code }) => code?.length || /^(?:They said|Heard)/.test(title ?? '')).slice(-last).map(({ title, code = [], t, at }) => [`${(t ?? at ?? '').slice(14, 23)} ${title}`, ...code.map((line) => `    ${line}`)].join('\n')).join('\n')
    } catch (error) { return `not known: ${(error as Error).message}` }
  }

  private table(): Array<{ pid: number; ppid: number; command: string }> {
    return execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\n')
      .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter((row) => row !== null).map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }))
  }
  /** The one agent's engine: what runs in its pane, under the shell that started it. */
  async engine(): Promise<number> {
    const shell = Number((await this.daemon.tmux.run('list-panes', '-a', '-F', '#{pane_pid}')).trim())
    const engine = this.table().find(({ ppid }) => ppid === shell)
    if (!engine) throw new Error('no engine in the one pane')
    return engine.pid
  }
  /** Every agent's engine stands still while [on], as one that hangs: it reads no key and draws nothing. */
  hang(on: boolean): void {
    const file = join(this.daemon.root, 'hang')
    if (on) writeFileSync(file, '')
    else rmSync(file, { force: true })
  }
  /** Every process of [desk]'s daemon: what stops when that computer sleeps. */
  processes(desk: Desk): number[] {
    const rows = this.table(), all = new Set([desk.daemon.pid!])
    for (let grew = true; grew;) { grew = false; for (const row of rows) if (all.has(row.ppid) && !all.has(row.pid)) { all.add(row.pid); grew = true } }
    return [...all]
  }
  /** Chief's process, and the Claude Codes it runs: by whose child each is, never by name. */
  chiefPids(desk = this.desk): { chief: number[]; sessions: number[] } {
    const rows = this.table()
    const devices = new Set(desk.daemon.servicePids('devices'))
    const chief = rows.filter((row) => devices.has(row.ppid) && row.command.includes('__chief')).map((row) => row.pid)
    // Run from its sources it has a child more, tsx's compiler.
    return { chief, sessions: rows.filter((row) => chief.includes(row.ppid) && /claude/i.test(row.command)).map((row) => row.pid) }
  }

  async close(): Promise<void> {
    this.desk.window.close()
    this.second?.window.close()
    for (const pro of [this.pro, ...this.more]) await pro.close()
    await Promise.allSettled(this.others.map((daemon) => daemon.close()))
    if (this.fleet) await this.fleet.close()
    else {
      await this.daemon.close()
      await this.backend.close()
    }
    await this.relay.close()
    rmSync(this.own, { recursive: true, force: true })
  }
}

const isTurn = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId
