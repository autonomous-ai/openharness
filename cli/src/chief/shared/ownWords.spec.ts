// Two of the person's computers, each with the real reading of its own agents (listen/own/own.ts) and the real words between
// them (words.ts) on one folder, as Listen's process and the devices' have it: what the first writes is what the second gives.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Kept } from '../listen/kept.js'
import { openOwn, type Conversation, type Own } from '../listen/own/own.js'
import { openStates, STATES_PACE, type States } from '../listen/own/states.js'
import { FakeComputer } from '../listen/testing/fakeHarness.js'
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
  private openStates(): States {
    return openStates({
      open: (asked) => this.daemon.open(asked), own: this.own, roster: () => ({ knows: () => true, isGuest: (agent) => this.daemon.guests.has(agent), close: () => {} }),
      remains: () => new Set(this.daemon.agents.keys()), gone: () => () => {}, starterOf: () => undefined, ownFolder: this.folder, log: (line) => { logged.push(line) }, now: Date.now, pace: { ...STATES_PACE, gone: 100 },
    })
  }
  private openOwn(): Own {
    const own = openOwn({
      folder: this.folder, data: join(root, 'data'), machine: this.id, log: (line) => { logged.push(line) }, now: Date.now, forgotten: () => this.forgotten,
      source: { list: async () => this.talks, follow: (changed) => { this.changed = changed; return () => {} } }, stores: () => ({ follow() {}, leave() {}, async caughtUp() {}, async close() {} }),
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
    this.own = this.openOwn()
    this.states = this.openStates()
    this.keeping = keepStates(this.states, { folder: this.folder, log: (line) => { logged.push(line) } })
    this.words.listed()
  }
  async close(): Promise<void> { this.keeping.close(); this.states.close(); this.file.close(); this.words.stop(); await this.own.close() }

  /** What [agent] says goes to its conversation's file. */
  say(agent: string, ...texts: string[]): void {
    const path = join(root, `${this.id}-${agent}.jsonl`)
    for (const text of texts) {
      clock = Math.max(clock + 1, Date.now())
      appendFileSync(path, `${JSON.stringify({ type: 'assistant', uuid: `u${clock}`, timestamp: new Date(clock).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } })}\n`)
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
