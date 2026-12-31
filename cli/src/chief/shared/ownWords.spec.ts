// Two of the person's computers, each with the real reading of its own agents (listen/own/own.ts) and the real words between
// them (words.ts) on one folder, as Listen's process and the devices' have it: what the first writes is what the second gives.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Kept } from '../listen/kept.js'
import { openOutside, type Outside } from '../listen/own/outside.js'
import { openOwn, type Conversation, type Own } from '../listen/own/own.js'
import { openStates, STATES_PACE, type States } from '../listen/own/states.js'
import { redact } from '../listen/redact.js'
import { FakeComputer } from '../listen/testing/fakeHarness.js'
import { KEYS } from '../listen/testing/keys.js'
import { outsideId, outsideRow, putOutside } from '../listen/testing/outsideRows.js'
import type { ChiefMessage } from '../types.js'
import { keepStates, openStatesFile, type StatesFile } from './statesFile.js'
import { Words } from './words.js'

/** What went to the disk for good, and which words were written, in their order. */
const disk = vi.hoisted((): string[] => [])
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const fsyncSync: typeof real.fsyncSync = (fd) => { disk.push('flushed'); real.fsyncSync(fd) }
  const appendFileSync: typeof real.appendFileSync = (path, ...rest) => { if (String(path).includes('events')) disk.push('words'); real.appendFileSync(path, ...rest) }
  return { ...real, fsyncSync, appendFileSync, default: { ...real, fsyncSync, appendFileSync } }
})

interface Page { words?: { run: string; from: number; to: number; newest: number } }
let root: string, net: Computer[], logged: string[], given: Page[], clock: number

class Computer {
  readonly folder: string
  forgotten: string | undefined
  own: Own
  words: Words
  /** Its daemon, how its agents stand by that, and the file of it as each process has it. */
  readonly daemon: FakeComputer
  states: States
  /** The agents outside Harness, by the file of them; with none there Harness's own are as they are alone. */
  private outside: Outside
  private keeping: { close(): void }
  private file: StatesFile
  private talks: Conversation[] = []
  private changed = (): void => {}
  constructor(readonly id: string) {
    this.folder = join(root, id)
    mkdirSync(this.folder)
    this.daemon = new FakeComputer(id)
    this.words = this.openWords()
    this.file = this.openFile()
    this.outside = this.openOutside()
    this.own = this.openOwn()
    this.states = this.openStates()
    this.keeping = keepStates(this.states, { folder: this.folder, log: (line) => { logged.push(line) } })
    net.push(this)
  }

  private openWords(): Words {
    const log = (line: string): void => { logged.push(line) }
    return new Words({
      folder: () => this.folder, self: () => this.id, computers: () => net.filter((other) => other !== this).map(({ id }) => ({ id, isOn: true })), states: () => this.file.rows(), changed: (machine) => { if (machine !== this.id) this.told.push(...this.words.states(machine).map(({ id, state }) => ({ id, state, at: Date.now() }))) }, turned: () => {}, log,
      ask: async (to, payload) => {
        const said = (JSON.parse(JSON.stringify(payload)) as { chief: { words: Page } }).chief.words, answer = await net.find(({ id }) => id === to)!.words.heard(this.id, said)
        given.push(said, (answer.chief as { words: Page } | undefined)?.words ?? {})
        return JSON.parse(JSON.stringify(answer)) as Record<string, unknown>
      },
      forgotten: () => this.forgotten,
    })
  }
  readonly told: Array<{ id: string; state: string; at: number }> = []
  private openFile(): StatesFile { return openStatesFile({ folder: this.folder, changed: () => this.words.wrote('states'), purged: (agent) => this.words.forgot(this.id, agent) }) }
  private openOutside(): Outside {
    return openOutside({
      folder: this.folder, log: (line) => { logged.push(line) },
      harness: { list: async () => this.talks, held: () => new Set(), follow: (changed) => { this.changed = changed; return () => {} } },
    })
  }
  private openStates(): States {
    return this.outside.states(openStates({
      open: (asked) => this.daemon.open(asked), own: this.own, roster: () => ({ knows: () => true, isGuest: (agent) => this.daemon.guests.has(agent), clouds: () => new Set<string>(), close: () => {} }),
      remains: () => new Set(this.daemon.agents.keys()), leftAlone: () => null, gone: () => () => {}, starterOf: () => undefined, ownFolder: this.folder, log: (line) => { logged.push(line) }, now: Date.now, pace: { ...STATES_PACE, gone: 100 },
    }), this.own)
  }
  private openOwn(): Own {
    const own = openOwn({
      folder: this.folder, data: join(root, 'data'), machine: this.id, log: (line) => { logged.push(line) }, now: Date.now, forgotten: () => this.forgotten,
      source: this.outside.source, stores: () => ({ follow() {}, leave() {}, async caughtUp() {}, async close() {} }),
    })
    own.follow(({ messages }) => { if (messages.length) this.words.wrote('words') })
    return own
  }
  /** Both of its processes end and start again; [meanwhile] with neither there. */
  async restart(meanwhile = (): void => {}): Promise<void> {
    await this.close()
    meanwhile()
    this.words = this.openWords()
    this.file = this.openFile()
    this.outside = this.openOutside()
    this.own = this.openOwn()
    this.states = this.openStates()
    this.keeping = keepStates(this.states, { folder: this.folder, log: (line) => { logged.push(line) } })
    this.words.listed()
  }
  async close(): Promise<void> { this.keeping.close(); this.states.close(); this.file.close(); this.words.stop(); await this.own.close(); this.outside.close() }

  /** What [agent] says goes to its conversation's file. */
  say(agent: string, ...texts: string[]): void { this.put(agent, 'assistant', ...texts.map((text) => [{ type: 'text', text }])) }
  put(agent: string, role: 'user' | 'assistant', ...contents: unknown[]): void {
    const path = join(root, `${this.id}-${agent}.jsonl`)
    for (const content of contents) {
      clock = Math.max(clock + 1, Date.now())
      appendFileSync(path, `${JSON.stringify({ type: role, uuid: `u${clock}`, timestamp: new Date(clock).toISOString(), ...(role === 'user' ? { promptSource: 'typed', origin: { kind: 'human' } } : {}), message: { role, content } })}\n`)
    }
    if (this.talks.some((one) => one.agent === agent)) return
    this.talks = [...this.talks, { agent, engine: 'claude', session: `talk-${this.id}-${agent}`, path }]
    this.changed()
  }
  async delete(agent: string): Promise<void> {
    this.talks = this.talks.filter((one) => one.agent !== agent)
    this.changed()
    this.own.forget(agent)
    await this.words.forgot(this.id, agent)
  }
  /** Chief's process ends, all of the folder goes but its notes, which have the time (book.ts), a new one starts, and the
   *  devices' is told. */
  async forgetAll(time = new Date(clock = Math.max(clock, Date.now())).toISOString()): Promise<void> {
    await this.own.close()
    for (const name of ['events', 'words.json', 'pro.json', 'own.json']) rmSync(join(this.folder, name), { recursive: true, force: true })
    this.forgotten = time
    this.own = this.openOwn()
    await this.words.forgotAll()
  }

  count(): { run: string; n: number } { return JSON.parse(readFileSync(join(this.folder, 'own.json'), 'utf8')) as { run: string; n: number } }
  /** What is here of [machine]'s agents, by agent. */
  has(machine: string): Record<string, ChiefMessage[]> {
    const kept = new Kept(this.folder), at = join(this.folder, 'events', machine)
    return Object.fromEntries((existsSync(at) ? readdirSync(at) : []).sort().map((name) => name.slice(0, -'.jsonl'.length)).map((agent) => [agent, kept.read(machine, agent, { limit: Infinity })]))
  }
  texts(machine: string): Record<string, string[]> { return Object.fromEntries(Object.entries(this.has(machine)).map(([agent, all]) => [agent, all.map(({ text }) => text)])) }
}
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 25_000, interval: 20 })
/** Two that know each other, a Pro at each. */
async function pair(): Promise<[Computer, Computer]> {
  const desk = new Computer('desk'), laptop = new Computer('laptop')
  for (const one of [desk, laptop]) { one.words.proCame(); one.words.proWent() }
  return [desk, laptop]
}

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'own-words-')); net = []; logged = []; given = []; clock = 0; disk.length = 0 })
afterEach(async () => {
  for (const one of net) await one.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  // An exchange that a forgetting met is said to have failed, with no name, path or word in it.
  expect(logged.filter((line) => /agent-|talk-|laptop|desk|own-words|meanwhile|[\\/]/.test(line))).toEqual([])
})

describe('what one computer reads of its own agents', () => {
  it('is at the other once and in order, by the count as it is written down, also after a restart', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'a1', 'a2')
    laptop.say('agent-b', 'b1')
    await until(() => expect(desk.texts('laptop')).toEqual({ 'agent-a': ['a1', 'a2'], 'agent-b': ['b1'] }))
    const { run } = laptop.count()
    await laptop.restart(() => laptop.say('agent-a', 'a3 meanwhile'))
    laptop.say('agent-b', 'b2')
    await until(() => expect(desk.texts('laptop')).toEqual({ 'agent-a': ['a1', 'a2', 'a3 meanwhile'], 'agent-b': ['b1', 'b2'] }))
    // As they are there: their numbers, their times, and no more of how far they were read.
    expect(desk.has('laptop')).toEqual(laptop.has('laptop'))
    expect(readFileSync(join(desk.folder, 'events', 'laptop', 'agent-a.jsonl'), 'utf8')).not.toContain('"p":')
    expect(laptop.count().run).toBe(run)
    expect(new Set(given.flatMap(({ words }) => words?.run ?? []))).toEqual(new Set([run]))
  }, 60_000)

  it('comes on where the count was lost and has other letters, nothing twice', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'a1', 'a2')
    await until(() => expect(desk.texts('laptop')).toEqual({ 'agent-a': ['a1', 'a2'] }))
    const { run } = laptop.count()
    await laptop.restart(() => rmSync(join(laptop.folder, 'own.json')))
    laptop.say('agent-a', 'a3')
    await until(() => expect(desk.texts('laptop')).toEqual({ 'agent-a': ['a1', 'a2', 'a3'] }))
    expect(laptop.count().run).not.toBe(run)
    expect(desk.has('laptop')).toEqual(laptop.has('laptop'))
  }, 60_000)

  it('has a number only once the count is on the disk for good, as another computer may have the words when this one has not', async () => {
    const laptop = new Computer('laptop')
    laptop.say('agent-a', 'a1')
    await until(() => expect(laptop.texts('laptop')).toEqual({ 'agent-a': ['a1'] }))
    expect(disk.indexOf('flushed')).toBeGreaterThanOrEqual(0)
    expect(disk.indexOf('flushed')).toBeLessThan(disk.indexOf('words'))
  })
})

describe('what was forgotten', () => {
  it('everywhere does not come back from either, read, written or given before, nor after a restart', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-a', 'l1')
    desk.say('agent-d', 'd1')
    await until(() => expect([desk.texts('laptop'), laptop.texts('desk')]).toEqual([{ 'agent-a': ['l1'] }, { 'agent-d': ['d1'] }]))
    const runs = net.map((one) => one.count().run)
    // Not read yet as the person says forget.
    laptop.say('agent-a', 'l2')
    desk.say('agent-d', 'd2')
    await laptop.forgetAll()
    // Said, and written, at the other before the notes have brought it there (share.ts): it goes with the folder, and is there
    // again from the new start's first reading, as it was said after the person's word.
    desk.say('agent-d', 'd3')
    await until(() => expect(desk.texts('desk')['agent-d']).toContain('d3'))
    await desk.forgetAll(laptop.forgotten)
    laptop.say('agent-a', 'l3')
    const both = (l: string[], d: string[]): Promise<void> => until(() => expect(net.map((one) => [one.texts('laptop'), one.texts('desk')])).toEqual(Array(2).fill([{ 'agent-a': l }, { 'agent-d': d }])))
    await both(['l3'], ['d3'])
    for (const one of net) await one.restart()
    laptop.say('agent-a', 'l4')
    desk.say('agent-d', 'd4')
    await both(['l3', 'l4'], ['d3', 'd4'])
    // Each count is another since, by its letters.
    for (const [i, one] of net.entries()) expect(one.count().run).not.toBe(runs[i])
  }, 60_000)

  it('of an agent that is deleted goes at the other too, and the next words are given though its number was the highest', async () => {
    const [desk, laptop] = await pair()
    laptop.say('agent-b', 'b1')
    await until(() => expect(desk.texts('laptop')).toEqual({ 'agent-b': ['b1'] }))
    laptop.say('agent-a', 'a1', 'a2')
    await until(() => expect(desk.texts('laptop')).toEqual({ 'agent-a': ['a1', 'a2'], 'agent-b': ['b1'] }))
    const { n } = desk.has('laptop')['agent-a']!.at(-1)!
    await laptop.delete('agent-a')
    await until(() => expect(desk.texts('laptop')).toEqual({ 'agent-b': ['b1'] }))
    await laptop.restart()
    laptop.say('agent-b', 'b2')
    await until(() => expect(desk.texts('laptop')).toEqual({ 'agent-b': ['b1', 'b2'] }))
    expect(desk.has('laptop')['agent-b']!.at(-1)!.n).toBeGreaterThan(n)
  }, 60_000)
})

describe('how one computer\'s agents stand', () => {
  it('is at the other within 2 s of the event, after the words before it, and never a guest\'s nor a command', async () => {
    const [desk, laptop] = await pair(), agent = laptop.daemon.agent('shed', { activity: { state: 'working' } }), guest = laptop.daemon.agent('door')
    laptop.daemon.guests.add(guest.id)
    await laptop.restart()
    const at = (): string | undefined => desk.words.states('laptop').find(({ id }) => id === agent.id)?.state
    await until(() => expect(at()).toBe('working'))
    laptop.daemon.questions.set(agent.id, { requestId: 'p1', questions: [{ key: 'go', q: 'rm -rf ./made-up', options: ['Yes', 'No'] }], permission: { dialog: 'bash', command: 'rm -rf ./made-up' } })
    const asked = Date.now()
    laptop.daemon.push(agent, 'commander_question', { requestId: 'p1' })
    await until(() => expect(at()).toBe('asking'))
    expect(Date.now() - asked).toBeLessThan(2_000)
    expect(desk.words.states('laptop')[0]!.question).toMatchObject({ isLeave: true })
    laptop.say(agent.id, 'All is painted.')
    laptop.daemon.questions.delete(agent.id)
    agent.row.activity = { state: 'idle' }
    const ended = Date.now()
    laptop.daemon.push(agent, 'commander_question_close', { requestId: 'p1' })
    laptop.daemon.push(agent, 'turn_ended', { state: 'idle' })
    await until(() => expect(at()).toBe('idle'))
    expect(Date.now() - ended).toBeLessThan(2_000)
    await until(() => expect(desk.texts('laptop')[agent.id]!.at(-1)).toBe('All is painted.'))
    expect(JSON.stringify([desk.told, logged])).not.toContain(guest.id)
    for (const one of net) for (const name of readdirSync(one.folder, { recursive: true, withFileTypes: true }).filter((file) => file.isFile())) {
      const text = readFileSync(join(name.parentPath, name.name), 'utf8')
      expect(text).not.toContain('rm -rf')
      expect(text).not.toContain(guest.id)
    }
  }, 60_000)

  it('is gone there once the agent is deleted, with its words, also where that is told of again', async () => {
    const [desk, laptop] = await pair(), agent = laptop.daemon.agent('shed'), other = laptop.daemon.agent('door')
    laptop.say(agent.id, 'a1')
    laptop.say(other.id, 'b1')
    await laptop.restart()
    await until(() => expect(desk.words.states('laptop')).toHaveLength(2))
    await until(() => expect(Object.keys(desk.texts('laptop'))).toHaveLength(2))
    laptop.daemon.agents.delete(agent.id)
    laptop.daemon.push(agent, 'agent_deleted')
    await until(() => expect(desk.texts('laptop')).toEqual({ [other.id]: ['b1'] }))
    await until(() => expect(desk.words.states('laptop').map(({ id }) => id)).toEqual([other.id]))
    await laptop.restart()
    laptop.say(other.id, 'b2')
    await until(() => expect(desk.texts('laptop')).toEqual({ [other.id]: ['b1', 'b2'] }))
  }, 60_000)
})

describe('a key', () => {
  it('goes no way out of what is heard: not the folder, another computer or a log line', async () => {
    const [desk, laptop] = await pair(), { daemon } = laptop
    // No folder's name holds a slash.
    const all = KEYS.map(([name, key], i) => ({ name, key, mask: redact(key), agent: daemon.agent(`n${i}`, { name: `Shed ${key}`, project: { cwd: key.includes('/') ? '/work/barn' : `/work/barn ${key}` }, activity: { state: 'working' } }) }))
    const asks = (key: string): object => ({ questions: [{ question: `Is ${key} the one?`, header: 'Which', options: [{ label: `Yes, ${key}`, description: key }, { label: `No, not ${key}`, description: 'n' }] }] })
    const call = (id: string, name: string, input: object): object[] => [{ type: 'tool_use', id, name, input }]
    const back = (id: string, content: string): object[] => [{ type: 'tool_result', tool_use_id: id, content }]
    // A key lies over each place where words are cut: a program's and another agent's (theirs.ts), and long ones (history.ts).
    const over = (key: string, places: Array<[before: number, after: number]>): string[] => places.map(([before, after]) => `${'so '.repeat(before / 3)}${key} ${'on '.repeat(after / 3)}`)
    const theirs = (key: string): string[] => over(key, [[180, 900], [486, 900]]), long = (key: string): string[] => over(key, [[4_986, 6_000], [6_000, 2_985], [15_987, 18_000], [18_000, 15_984]])
    for (const { key, agent: { id } } of all) {
      laptop.put(id, 'user', `Paint with ${key} now.`)
      laptop.put(id, 'assistant', [{ type: 'text', text: `It took ${key}.` }], [{ type: 'thinking', thinking: `Now ${key} dries.`, signature: 'x' }], ...long(key).map((text) => [{ type: 'text', text }]),
        call('t1', 'Bash', { command: `paint --with ${key}` }))
      laptop.put(id, 'user', back('t1', `Painted with ${key}`))
      laptop.put(id, 'assistant', call('t2', 'CronCreate', { cron: '0 9 * * *', prompt: `Look at ${key} again` }))
      laptop.put(id, 'user', back('t2', 'ok'), `Look at ${key} again`)
      laptop.put(id, 'assistant', call('t3', 'AskUserQuestion', asks(key)))
      laptop.put(id, 'user', back('t3', `User has answered your questions: "Is ${key} the one?"="Yes, ${key}". You can now continue.`), `<task-notification>\n<summary>Done with ${key}</summary>\n</task-notification>`, ...theirs(key).map((text) => `<task-notification>\n${text}\n</task-notification>`))
      laptop.put(id, 'assistant', [{ type: 'text', text: `API Error: 401 the key ${key} is not valid` }], call('t4', 'AskUserQuestion', asks(key)))
      const agent = daemon.agents.get(id)!
      daemon.now = Date.now()
      daemon.hand(agent, `Shed ${key}`, `Take ${key} from me.`)
      for (const text of theirs(key)) daemon.hand(agent, 'Barn', text)
    }
    await laptop.restart()
    const at = (id: string): ReturnType<Words['states']>[number] | undefined => desk.words.states('laptop').find((row) => row.id === id)
    // What it asks in its conversation, then what is on its screen: words and choices, and leave to run a command.
    await until(() => { for (const { name, agent, mask } of all) expect(at(agent.id)?.question, name).toMatchObject({ text: `Is ${mask} the one?`, options: [`Yes, ${mask}`, `No, not ${mask}`] }) })
    for (const [i, { key, agent }] of all.entries()) {
      const isLeave = i % 2 === 1
      laptop.put(agent.id, 'user', back('t4', `User has answered your questions: "Is ${key} the one?"="${key}". You can now continue.`))
      daemon.questions.set(agent.id, { requestId: `p${i}`, questions: [{ key: 'go', q: `Paint it ${key}?`, options: [`With ${key}`, 'Not now'] }], ...(isLeave ? { permission: { dialog: 'bash', command: `paint ${key}` } } : {}) })
      daemon.push(agent, 'commander_question', { requestId: `p${i}` })
    }
    await until(() => { for (const [i, { name, agent, mask }] of all.entries()) expect(at(agent.id)?.question, name).toMatchObject(i % 2 ? { isLeave: true } : { text: `Paint it ${mask}?`, options: [`With ${mask}`, 'Not now'] }) })
    // Whoever is asked fails with one in its words.
    const { open } = daemon, { heard } = desk.words
    daemon.open = async () => { throw new Error(all[0]!.key) }
    desk.words.heard = async () => { throw new Error(all[1]!.key) }
    daemon.drop()
    laptop.say(all[0]!.agent.id, 'The last of it.')
    await until(() => expect(logged.filter((line) => /out of reach|failed/.test(line)).length).toBeGreaterThan(1))
    Object.assign(daemon, { open })
    Object.assign(desk.words, { heard })
    await until(() => expect(desk.texts('laptop')[all[0]!.agent.id]!.at(-1)).toBe('The last of it.'))

    for (const { name, agent, mask } of all) {
      const texts = desk.texts('laptop')[agent.id]!
      expect(at(agent.id), name).toMatchObject({ name: `Shed ${mask}` })
      for (const said of [`Paint with ${mask} now.`, `It took ${mask}.`, `Now ${mask} dries.`, `API Error: 401 the key ${mask} is not valid`]) expect(texts, name).toContain(said)
      expect(texts.some((text) => text.includes(`Take ${mask} from me.`)), name).toBe(true)
      expect(texts.filter((text) => text.startsWith('so so')), name).toHaveLength(4)
    }
    const files = net.flatMap((one) => readdirSync(one.folder, { recursive: true, withFileTypes: true }).filter((file) => file.isFile()).map((file) => readFileSync(join(file.parentPath, file.name), 'utf8')))
    const ways = { folders: files.join('\n'), computers: JSON.stringify(given), told: JSON.stringify([desk.told, desk.words.states('laptop'), laptop.states.rows()]), log: logged.join('\n') }
    // Nor a piece of one, but for what the mask leaves of any to say whose it is (they are made of the same letters).
    const marks = all.map(({ mask }) => mask).join('\n')
    const pieces = all.flatMap(({ name, key }) => Array.from({ length: key.length - 11 }, (_, i) => ({ name, piece: key.slice(i, i + 12) }))).filter(({ piece }) => !marks.includes(piece))
    expect(new Set(pieces.map(({ name }) => name)).size).toBe(KEYS.length)
    expect([...new Set(Object.entries(ways).flatMap(([way, text]) => pieces.filter(({ piece }) => text.includes(piece)).map(({ name, piece }) => `${name}: ${way} · ${text.slice(Math.max(0, text.indexOf(piece) - 60), text.indexOf(piece) + 20)}`)))]).toEqual([])
  }, 120_000)

  it('goes no way out of what is heard of an agent outside Harness either: its words, its question, its name, its folder and its app', async () => {
    const [desk, laptop] = await pair()
    const all = KEYS.map(([name, key], i) => ({ name, key, mask: redact(key), id: outsideId(i), path: join(root, `outside-${i}.jsonl`) }))
    const line = (role: string, content: unknown): string => `${JSON.stringify({ type: role, uuid: `u${++clock}`, timestamp: new Date(clock = Math.max(clock, Date.now())).toISOString(), message: { role, content } })}\n`
    const from = new Date(Date.now() - 60_000).toISOString()
    for (const { key, path } of all) {
      appendFileSync(path, line('user', `Paint with ${key} now.`) + line('assistant', [{ type: 'text', text: `It took ${key}.` }])
        + line('assistant', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: `paint --with ${key}` } }]) + line('user', [{ type: 'tool_result', tool_use_id: 't1', content: `Painted with ${key}` }])
        + line('assistant', [{ type: 'tool_use', id: 't2', name: 'AskUserQuestion', input: { questions: [{ question: `Is ${key} the one?`, options: [{ label: `Yes, ${key}`, description: key }, { label: 'No' }] }] } }]))
    }
    // The devices' process masks what it writes: here as one that doesn't would.
    putOutside(laptop.folder, ...all.map(({ key, id, path }, i) => outsideRow(i, { id, path, from, name: `Shed ${key}`, folder: `barn ${key.replaceAll('/', '')}`, app: `App ${key}`, state: 'asking', question: { id: `ask ${key}`, kind: i % 2 ? 'leave' : 'question' } })))
    const at = (id: string): ReturnType<Words['states']>[number] | undefined => desk.words.states('laptop').find((row) => row.id === id)
    await until(() => { for (const [i, { name, id, mask }] of all.entries()) expect(at(id)?.question, name).toMatchObject(i % 2 ? { text: 'It waits for leave to run a command.', options: [], isLeave: true } : { text: `Is ${mask} the one?`, options: [`Yes, ${mask}`, 'No'], isLeave: true }) })
    await until(() => { for (const [i, { name, id, mask }] of all.entries()) expect(desk.texts('laptop')[id], name).toEqual([`Paint with ${mask} now.`, `It took ${mask}.`, expect.stringContaining(`Is ${mask} the one?`), ...(i % 2 ? ['It waits for leave to run a command.'] : [])]) })
    // Its name, its folder and its app are there, and no key in them.
    for (const { name, id, key } of all) {
      const { name: its, folder, app } = at(id)!
      expect([its.startsWith('Shed'), folder.length > 0, app!.length > 0], name).toEqual([true, true, true])
      expect(JSON.stringify([its, folder, app]), name).not.toContain(key)
    }
    // But for the file between its own two processes, which has where each conversation is, and which this spec wrote.
    const files = net.flatMap((one) => readdirSync(one.folder, { recursive: true, withFileTypes: true }).filter((file) => file.isFile() && file.name !== 'outside.json').map((file) => readFileSync(join(file.parentPath, file.name), 'utf8')))
    const marks = all.map(({ mask }) => mask).join('\n'), ways = { folders: files.join('\n'), computers: JSON.stringify(given), told: JSON.stringify([desk.told, desk.words.states('laptop'), laptop.states.rows()]), log: logged.join('\n') }
    const pieces = all.flatMap(({ name, key }) => Array.from({ length: key.length - 11 }, (_, i) => ({ name, piece: key.slice(i, i + 12) }))).filter(({ piece }) => !marks.includes(piece))
    expect([...new Set(Object.entries(ways).flatMap(([way, text]) => pieces.filter(({ piece }) => text.includes(piece)).map(({ name }) => `${name}: ${way}`)))]).toEqual([])
    expect(Object.values(ways).filter((text) => text.includes(root))).toEqual([])
  }, 120_000)
})
