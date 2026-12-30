// Two of the person's computers, each with the real reading of its own agents (listen/own/own.ts) and the real words between
// them (words.ts) on one folder, as Listen's process and the devices' have it: what the first writes is what the second gives.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Kept } from '../listen/kept.js'
import { openOwn, type Conversation, type Own } from '../listen/own/own.js'
import type { ChiefMessage } from '../types.js'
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
  private talks: Conversation[] = []
  private changed = (): void => {}
  constructor(readonly id: string) {
    this.folder = join(root, id)
    mkdirSync(this.folder)
    this.words = this.openWords()
    this.own = this.openOwn()
    net.push(this)
  }

  private openWords(): Words {
    const log = (line: string): void => { logged.push(line) }
    return new Words({
      folder: () => this.folder, self: () => this.id, computers: () => net.filter((other) => other !== this).map(({ id }) => ({ id, isOn: true })), states: () => [], changed: () => {}, turned: () => {}, log,
      ask: async (to, payload) => {
        const said = (JSON.parse(JSON.stringify(payload)) as { chief: { words: Page } }).chief.words, answer = await net.find(({ id }) => id === to)!.words.heard(this.id, said)
        given.push(said, (answer.chief as { words: Page } | undefined)?.words ?? {})
        return JSON.parse(JSON.stringify(answer)) as Record<string, unknown>
      },
      forgotten: () => this.forgotten,
    })
  }
  private openOwn(): Own {
    const own = openOwn({
      folder: this.folder, data: join(root, 'data'), machine: this.id, log: (line) => { logged.push(line) }, now: Date.now, forgotten: () => this.forgotten,
      source: { list: async () => this.talks, follow: (changed) => { this.changed = changed; return () => {} } }, stores: () => ({ follow() {}, leave() {}, async close() {} }),
    })
    own.follow(({ messages }) => { if (messages.length) this.words.wrote('words') })
    return own
  }
  /** Both of its processes end and start again; [meanwhile] with neither there. */
  async restart(meanwhile = (): void => {}): Promise<void> {
    await this.close()
    meanwhile()
    this.words = this.openWords()
    this.own = this.openOwn()
    this.words.listed()
  }
  async close(): Promise<void> { this.words.stop(); await this.own.close() }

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
