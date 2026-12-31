import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChiefAgent, ChiefChange, ChiefLine, Presence, Reader } from '../types.js'
import { LEAVE, PACE, type Pace } from './computer.js'
import { FakeComputer, type FakeAgent } from './testing/fakeHarness.js'
import { Kept } from './kept.js'
import { createReader, ownComputers, type Listed, type ReaderDeps } from './reader.js'
import { KEYS } from './testing/keys.js'

const FAST: Pace = { ...PACE, look: 15, list: 40, soon: 1, settle: 10, retry: 5, most: 40, gone: 30, answer: 60, rest: 40 }

let folder: string
let here: FakeComputer
let other: FakeComputer
let listed: Listed[] | null
let reader: Reader | null
let changes: ChiefChange[]
let logs: string[]
let deps: Partial<ReaderDeps>
let programs: Set<string>
let guests: Set<string>
/** The agents Share's invitations file gives a Can control invitation, now or before. Null: the file cannot be read. */
let controlled: Set<string> | null
/** Null: the registry has everyone. */
let registered: Set<string> | null
let rosterChanged: () => void
let started: number

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'chief-listen-'))
  started = performance.now()
  here = new FakeComputer('here')
  other = new FakeComputer('other')
  other.watches = false
  listed = [{ id: 'here', name: 'Desk', isOn: true }, { id: 'other', name: 'Laptop', isOn: true }]
  reader = null
  changes = []
  logs = []
  deps = {}
  programs = new Set()
  guests = new Set()
  controlled = new Set()
  registered = null
})
afterEach(async () => {
  await reader?.close()
  rmSync(folder, { recursive: true, force: true })
})

const computers = (): FakeComputer[] => [here, other]
async function open(): Promise<Reader> {
  reader = await createReader({ folder, log: (line) => logs.push(line) }, {
    where: { port: 1, dataDir: folder, machineId: 'here' },
    open: async (_where, machineId, asked) => {
      const computer = computers().find((one) => one.machineId === machineId)
      if (!computer) throw new Error('not a computer of theirs was opened')
      return computer.open(asked)
    },
    computers: async () => listed,
    roster: (changed) => { rosterChanged = changed; return { knows: (id) => registered?.has(id) ?? true, isGuest: (id) => guests.has(id), isProgram: (id) => programs.has(id), controlled: (id) => controlled?.has(id) ?? null, close: () => {} } },
    starterOf: () => undefined,
    now: () => Math.max(here.now, other.now) + performance.now() - started,
    pace: FAST,
    listMs: 50,
    listAfterFallMs: [0, 20],
    ...deps,
  })
  reader.follow((change) => changes.push(change))
  return reader
}
/** What is kept of an agent, a line each. */
const kept = async (id: string): Promise<string[]> => (await reader!.read(id, { limit: 1_000 })).map(({ from, text }) => `${from}: ${text}`)
const until = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { timeout: 4_000, interval: 5 })
const file = (machine: string, id: string): Array<Record<string, unknown>> => readFileSync(join(folder, 'events', machine, `${id}.jsonl`), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
/** What is kept as it is, with nothing asked for: an agent at work is read when someone reads of it. */
const there = (agent: FakeAgent): string[] => file(agent.id.startsWith('here') ? 'here' : 'other', agent.id).map(({ from, text }) => `${from}: ${text}`)
/** How many seconds the time of each message is from when its line was written. */
const offBy = async (agent: FakeAgent): Promise<number[]> => {
  const written = agent.lines.map((line) => Date.parse(JSON.parse(line).timestamp))
  return (await reader!.read(agent.id, { limit: 1_000 })).map(({ at }, i) => Math.abs(Date.parse(at) - written[i]) / 1_000)
}

describe('this computer', () => {
  // It is shortened in many places, and shown and sent as it is.
  it('knows no key by an agent\'s name', async () => {
    const [, key] = KEYS[0]!
    here.turn(here.agent('api', { name: `try ${key}` }), 'fix the login', 'Fixed.')
    here.turn(here.agent('ios', { parentAgentId: 'here-api' }), 'and there', 'Fixed too.')
    await open()
    await until(() => expect(reader!.agents().map(({ name, startedBy }) => [name, startedBy]).sort()).toEqual([['ios', 'try [secret]'], ['try [secret]', undefined]]))
  })

  it('knows each live agent by its newest turn as it opens, and its last day before that after, as older', async () => {
    const agent = here.agent('api')
    here.now -= 30 * 3_600_000
    here.turn(agent, 'the day before', 'long ago')
    here.now += 28 * 3_600_000
    here.turn(agent, 'fix the login', 'Fixed.')
    here.turn(agent, 'and the logout', 'Done too.')
    await open()
    expect(reader!.agents()).toMatchObject([{ id: agent.id, name: 'api', machineName: expect.any(String), engine: 'Claude Code', folder: '/work/api', state: 'idle' }])
    expect((await reader!.read(agent.id)).slice(-2).map(({ text }) => text)).toEqual(['and the logout', 'Done too.'])
    await until(async () => expect(await kept(agent.id)).toEqual(['person: fix the login', 'agent: Fixed.', 'person: and the logout', 'agent: Done too.']))
    const older = changes.filter((change) => change.older)
    expect(older.map(({ messages, ended }) => [messages.map(({ text }) => text), ended])).toEqual([[['fix the login', 'Fixed.'], false]])
    const numbers = (await reader!.read(agent.id)).map(({ n }) => n)
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b))
    expect(reader!.agent(agent.id)).toMatchObject({ last: numbers[3], person: numbers[2], answered: numbers[2] })
  })

  it('has its last day at the next look when its file could not be written anew, as on Windows while another program reads it', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'fix the login', 'Fixed.')
    here.turn(agent, 'and the logout', 'Done too.')
    const refused = vi.spyOn(Kept.prototype, 'prepend').mockImplementationOnce(() => { throw Object.assign(new Error('held'), { code: 'EPERM' }) })
    try {
      await open()
      await until(() => expect(logs).toContain('[chief] listen: the day before was not read · EPERM'))
      here.push(agent, 'turn_ended')
      await until(async () => expect(await kept(agent.id)).toEqual(['person: fix the login', 'agent: Fixed.', 'person: and the logout', 'agent: Done too.']))
    } finally { refused.mockRestore() }
  })

  it('has the whole day, though the index lacks some prompts and has the same words further back', async () => {
    const agent = here.agent('api'), said: string[] = []
    for (let i = 0; i < 120; i++) {
      here.prompt(agent, `ask ${i}`)
      here.say(agent, `answer ${i}`, i % 3 === 0)
      here.sentBack(agent, 'Ring the dial if you wait.')
      here.say(agent, `I do not wait ${i}.`)
      said.push(`person: ask ${i}`, `agent: answer ${i}`, 'harness: Continuing: Ring the dial if you wait.', `agent: I do not wait ${i}.`)
    }
    await open()
    await until(async () => expect(await kept(agent.id)).toEqual(said))
  })

  it('has the whole of a day whose turns go on for hours', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    here.prompt(agent, 'a very long job')
    for (let i = 0; i < 700; i++) here.call(agent, 'Bash', { command: `step ${i} ${'and so on '.repeat(28)}` })
    here.say(agent, 'All done.')
    here.turn(agent, 'thanks', 'Any time.')
    await open()
    await until(async () => expect(await kept(agent.id)).toHaveLength(2 + 702 + 2))
    expect((await kept(agent.id)).slice(0, 3)).toEqual(['person: one', 'agent: first', 'person: a very long job'])
  })

  it('gives each message about the time it was written at, however long its turn was', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    here.now += 3_600_000
    // Three quarters of an hour of one turn, a call every 15 s.
    here.prompt(agent, 'a long job')
    for (let i = 0; i < 180; i++) { here.now += 14_000; here.call(agent, 'Bash', { command: `step ${i} ${'and so on '.repeat(20)}` }) }
    here.say(agent, 'All of it is done, and every step was checked.')
    here.now += 3_600_000
    here.prompt(agent, 'and the last bit')
    here.now += 300_000
    here.say(agent, 'That too.')
    await open()
    await until(async () => expect(await kept(agent.id)).toHaveLength(2 + 182 + 2))
    const off = await offBy(agent)
    expect(Math.max(...off)).toBeLessThan(31)
    // The newest turn's are its own, and so is when the person wrote.
    expect(off.slice(-2)).toEqual([0, 0])
    expect(reader!.agent(agent.id)!.personAt).toBe((await reader!.read(agent.id)).at(-2)!.at)
  })

  it('gives a prompt the time it came at, though it is read with what followed', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    await open()
    here.now += 3_600_000
    here.prompt(agent, 'two')
    const at = Date.parse(String(agent.row.updatedAt))
    here.call(agent, 'Bash', { command: 'ls' })
    here.push(agent, 'user_message')
    await until(async () => expect(await kept(agent.id)).toContain('person: two'))
    expect(Math.abs(Date.parse(reader!.agent(agent.id)!.personAt) - at)).toBeLessThan(5_000)
  })

  it('hears a turn as it is pushed, says when it ended, and asks for nothing while nothing happens', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    await open()
    changes.length = 0
    here.prompt(agent, 'two')
    here.push(agent, 'agent_activity', { state: 'working' })
    await until(() => expect(changes).toMatchObject([{ agent: { state: 'working' }, messages: [{ from: 'person', text: 'two' }], ended: false }]))
    here.say(agent, 'second')
    here.push(agent, 'turn_ended')
    await until(() => expect(changes.at(-1)).toMatchObject({ agent: { state: 'idle' }, messages: [{ from: 'agent', text: 'second' }], ended: true }))
    await new Promise((done) => { setTimeout(done, 40) })
    const asked = here.requests.length
    await new Promise((done) => { setTimeout(done, 120) })
    expect(here.requests.length).toBe(asked)
    expect(here.asked('agents_watch').every((ask) => ask.turnsOnly === true)).toBe(true)
  })

  it('reads what an engine wrote well after its turn was told over, and then looks no more', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    await open()
    here.prompt(agent, 'two')
    agent.row.activity = { state: 'idle' }
    here.push(agent, 'turn_ended')
    await until(async () => expect(await kept(agent.id)).toContain('person: two'))
    await new Promise((done) => { setTimeout(done, 30) })
    here.say(agent, 'late words')
    await until(async () => expect(await kept(agent.id)).toContain('agent: late words'))
    // The look that was due already is the last.
    await new Promise((done) => { setTimeout(done, 350) })
    const looks = here.asked('agents_list').length
    await new Promise((done) => { setTimeout(done, 200) })
    expect(here.asked('agents_list').length).toBe(looks)
  })

  it('finds an agent that is new by the registry, which the daemon tells no tool of', async () => {
    here.turn(here.agent('api'), 'one', 'first')
    await open()
    const born = here.agent('web')
    here.turn(born, 'start', 'Started.')
    rosterChanged()
    await until(async () => expect(await kept(born.id)).toEqual(['person: start', 'agent: Started.']))
    here.turn(born, 'go on', 'Going.')
    await until(async () => expect(await kept(born.id)).toContain('agent: Going.'))
  })

  it('follows more than 128 agents over several lines, each of 128 at most', async () => {
    for (let i = 0; i < 130; i++) here.turn(here.agent(`a${i}`), 'hi', 'hello')
    await open()
    expect([...here.lines].map((line) => line.watched.size).sort((a, b) => b - a)).toEqual([128, 2])
    const last = [...here.agents.values()].at(-1)!
    here.turn(last, 'again', 'yes')
    await until(async () => expect(await kept(last.id)).toContain('agent: yes'))
  })

  it('reads at most 8 conversations at once, over every computer', async () => {
    for (let i = 0; i < 20; i++) { here.turn(here.agent(`a${i}`), 'hi', 'hello'); other.turn(other.agent(`b${i}`), 'hi', 'hello') }
    await open()
    await until(() => expect(reader!.agents().filter((agent) => agent.last)).toHaveLength(40))
    expect(here.mostRunning).toBeLessThanOrEqual(8)
    expect(here.mostRunning).toBeGreaterThan(4)
    expect(other.mostRunning).toBeLessThanOrEqual(8)
  })

  it('reads a cloud agent as its maker keeps it, and looks at it as nothing is pushed of one', async () => {
    const agent = here.agent('devin', { engine: 'devin-cloud', location: 'cloud', sessionId: undefined, activity: undefined, cloud: { state: 'idle' } })
    const say = (from: string, text: string): void => {
      here.cloud.set(agent.id, [...here.cloud.get(agent.id) ?? [], { id: text, from, text, at: here.time() }])
      agent.row.updatedAt = here.time()
      here.now += 1_000
    }
    const at = here.now
    say('person', 'open a pull request')
    say('agent', 'It is open.')
    await open()
    expect(await reader!.read(agent.id)).toEqual([{ n: 1, at: new Date(at).toISOString(), from: 'person', text: 'open a pull request' }, { n: 2, at: new Date(at + 1_000).toISOString(), from: 'agent', text: 'It is open.' }])
    agent.row.cloud = { state: 'working' }
    say('person', 'merge it')
    await until(async () => expect(await kept(agent.id)).toHaveLength(3))
    agent.row.cloud = { state: 'needs_input' }
    say('agent', 'Which branch?')
    await until(() => expect(changes.at(-1)).toMatchObject({ agent: { state: 'asking', engine: 'Devin Cloud' }, messages: [{ text: 'Which branch?' }], ended: true }))
  })

  it('leaves out an agent that has said nothing, and a terminal', async () => {
    here.agent('empty', { sessionId: '' })
    here.agent('shell', { engine: 'terminal' })
    await open()
    expect(reader!.agents()).toEqual([])
  })

  it.each(['here', 'there'])('hands on what an agent at work %s says in its turn, long before it ends', async (where) => {
    const computer = where === 'here' ? here : other, agent = computer.agent('api')
    computer.turn(agent, 'one', 'first')
    await open()
    await until(() => expect(there(agent)).toHaveLength(2))
    changes.length = 0
    computer.prompt(agent, 'a long job')
    computer.push(agent, 'user_message')
    await until(() => expect(there(agent)).toContain('person: a long job'))
    for (let i = 0; i < 3; i++) {
      computer.call(agent, 'Bash', { command: `step ${i}` })
      computer.say(agent, `Step ${i} is done.`, false)
      await until(() => expect(there(agent).at(-1)).toBe(`agent: Step ${i} is done.`))
    }
    expect(changes.filter(({ ended, agent: { id } }) => ended && id === agent.id)).toHaveLength(0)
    expect(reader!.agent(agent.id)!.state).toBe('working')
  })

  it('reads those at work one after the other, and rests far longer than it reads', async () => {
    deps.pace = { ...FAST, rest: 100_000 }
    const agents = Array.from({ length: 6 }, (_, i) => here.agent(`a${i}`))
    for (const agent of agents) here.prompt(agent, 'a long job')
    await open()
    let release = (): void => {}
    here.gate = new Promise((done) => { release = done })
    const asked = here.asked('session_get').length, more = (): number => here.asked('session_get').length - asked
    for (const agent of agents) here.call(agent, 'Bash', { command: 'npm test' })
    await until(() => expect(more()).toBe(1))
    await new Promise((done) => { setTimeout(done, 40) })
    expect(more()).toBe(1)
    release()
    // The read took 40 ms and more, so the next comes after two seconds.
    await until(() => expect(agents.filter((agent) => there(agent).length === 2)).toHaveLength(1))
    await new Promise((done) => { setTimeout(done, 200) })
    expect(more()).toBe(1)
  })

  it('writes on what is asked for of an agent at work', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    await open()
    here.prompt(agent, 'a long job')
    here.push(agent, 'user_message')
    await until(() => expect(reader!.agent(agent.id)!.state).toBe('working'))
    here.call(agent, 'Bash', { command: 'npm test' })
    expect(await kept(agent.id)).toContain('tool: Bash npm test')
  })
})

describe('after a restart', () => {
  it('reads only what is new, in its place, with numbers that go on', async () => {
    const agent = here.agent('api'), quiet = here.agent('quiet')
    here.turn(agent, 'one', 'first')
    here.turn(quiet, 'q', 'a')
    await open()
    const before = await reader!.read(agent.id)
    await reader!.close()
    here.turn(agent, 'two', 'second')
    here.turn(agent, 'three', 'third')
    here.requests.length = 0
    await open()
    const after = await reader!.read(agent.id)
    expect(after.slice(0, before.length)).toEqual(before)
    expect(after.map(({ text }) => text)).toEqual(['one', 'first', 'two', 'second', 'three', 'third'])
    expect(after.map(({ n }) => n)).toEqual(after.map((_, i) => before[0].n + i))
    expect(here.asked('session_get').every((ask) => ask.sessionId !== quiet.sessionId)).toBe(true)
  })

  it('goes on by its words when it crashed between the file and state.json', async () => {
    const agent = here.agent('api')
    for (let i = 0; i < 6; i++) here.turn(agent, `ask ${i}`, `answer ${i}`)
    await open()
    await until(async () => expect(await reader!.read(agent.id)).toHaveLength(12))
    await reader!.close()
    const state = readFileSync(join(folder, 'state.json'), 'utf8')
    here.turn(agent, 'ask 6', 'answer 6')
    await open()
    await until(async () => expect(await reader!.read(agent.id)).toHaveLength(14))
    await reader!.close()
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(folder, 'state.json'), state)
    here.turn(agent, 'ask 7', 'answer 7')
    await open()
    await until(async () => expect((await reader!.read(agent.id)).map(({ text }) => text)).toEqual(Array.from({ length: 8 }, (_, i) => [`ask ${i}`, `answer ${i}`]).flat()))
    expect(reader!.agent(agent.id)!.person).toBe((await reader!.read(agent.id)).at(-2)!.n)
  })

  it('has what an agent tells between its calls, each once, also where a file from before has none of it', async () => {
    const agent = here.agent('api')
    const step = (n: number): void => { here.update(agent, `Step ${n} is done.`); here.call(agent, 'Bash', { command: `step ${n}` }) }
    here.prompt(agent, 'build it')
    for (let n = 0; n < 12; n++) step(n)
    await open()
    const all = (to: number): string[] => ['person: build it', ...Array.from({ length: to }, (_, n) => [`agent: Step ${n} is done.`, `tool: Bash step ${n}`]).flat()]
    expect(await kept(agent.id)).toEqual(all(12))
    await reader!.close()
    // As a Chief of before kept it, and it goes on in the same turn.
    const path = join(folder, 'events', 'here', `${agent.id}.jsonl`)
    writeFileSync(path, readFileSync(path, 'utf8').split('\n').filter((line) => !line.includes('"update":true')).join('\n'))
    const old = all(12).filter((line) => !line.startsWith('agent'))
    step(12)
    here.update(agent, 'Nearly there.')
    await open()
    expect(await kept(agent.id)).toEqual([...old, 'agent: Step 12 is done.', 'tool: Bash step 12', 'agent: Nearly there.'])
    await reader!.close()
    // state.json is from before the crash: its place is found by the words.
    const state = JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8')) as Record<string, unknown>
    writeFileSync(join(folder, 'state.json'), JSON.stringify(state).replace(/"taken":\d+/g, '"taken":2'))
    step(13)
    here.say(agent, 'Built.')
    await open()
    expect(await kept(agent.id)).toEqual([...old, 'agent: Step 12 is done.', 'tool: Bash step 12', 'agent: Nearly there.', 'agent: Step 13 is done.', 'tool: Bash step 13', 'agent: Built.'])
  })

  it('takes "continue" said again and again for what it is each time', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'continue', 'ok')
    await open()
    await reader!.close()
    for (let i = 0; i < 3; i++) here.turn(agent, 'continue', 'ok')
    await open()
    expect(await kept(agent.id)).toEqual(Array(4).fill(['person: continue', 'agent: ok']).flat())
  })

  it('goes on with the rest of the day it had not read', async () => {
    const agent = here.agent('api')
    for (let i = 0; i < 3; i++) here.turn(agent, `ask ${i}`, `answer ${i}`)
    await open()
    await reader!.close()
    await open()
    await until(async () => expect((await reader!.read(agent.id)).map(({ text }) => text)).toEqual(['ask 0', 'answer 0', 'ask 1', 'answer 1', 'ask 2', 'answer 2']))
  })

  it('has every conversation an agent had while its computer was away', async () => {
    const agent = other.agent('ios'), said = (n: number): string[] => [`person: ask ${n}`, `tool: Bash step ${n}`, `agent: answer ${n}`]
    const talk = (n: number): void => { other.prompt(agent, `ask ${n}`); other.call(agent, 'Bash', { command: `step ${n}` }); other.say(agent, `answer ${n}`) }
    talk(0)
    await open()
    await until(() => expect(there(agent)).toEqual(said(0)))
    other.turnOff()
    for (let n = 1; n < 5; n++) { other.now += 600_000; if (n > 1) other.clear(agent); talk(n) }
    other.isOn = true
    await until(() => expect(there(agent)).toEqual([0, 1, 2, 3, 4].flatMap(said)))
    talk(5)
    await until(() => expect(there(agent)).toEqual([0, 1, 2, 3, 4, 5].flatMap(said)))
  })

  it('has the last day of the conversations an agent left before Chief was first started', async () => {
    const agent = here.agent('api'), whole = here.agent('web')
    here.now -= 30 * 3_600_000
    here.turn(agent, 'the day before', 'long ago')
    here.clear(agent)
    here.now += 10 * 3_600_000
    here.turn(agent, 'this morning', 'Good morning.')
    here.clear(agent)
    here.now += 19 * 3_600_000
    here.turn(agent, 'now', 'Yes.')
    here.turn(whole, 'hi', 'hello')
    await open()
    expect(await kept(agent.id)).toContain('agent: Yes.')
    await until(() => expect(there(agent)).toEqual(['person: this morning', 'agent: Good morning.', 'person: now', 'agent: Yes.']))
    expect(changes.filter(({ older }) => older).map(({ messages }) => messages.map(({ text }) => text))).toEqual([['this morning', 'Good morning.']])
    expect(reader!.agent(agent.id)!.person).toBe((await reader!.read(agent.id)).at(-2)!.n)
    // Asked once for all of them.
    expect(here.asked('session_search')).toHaveLength(1)
  })

  it('says nothing twice of a conversation an agent goes back to', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    here.turn(agent, 'two', 'second')
    await open()
    await until(() => expect(there(agent)).toHaveLength(4))
    const { sessionId, lines } = agent
    here.clear(agent)
    here.turn(agent, 'three', 'third')
    await until(() => expect(there(agent)).toHaveLength(6))
    agent.sessionId = agent.row.sessionId = sessionId
    agent.lines = lines
    agent.row.updatedAt = here.time()
    here.push(agent, 'agent_activity')
    await until(() => expect(here.asked('session_get').at(-1)).toMatchObject({ sessionId }))
    here.turn(agent, 'four', 'fourth')
    await until(() => expect(there(agent)).toContain('agent: fourth'))
    expect(there(agent)).toEqual(['person: one', 'agent: first', 'person: two', 'agent: second', 'person: three', 'agent: third', 'person: four', 'agent: fourth'])
  })

  it('follows an agent into another conversation, and has the last words of the one it left', async () => {
    const agent = here.agent('api')
    here.prompt(agent, 'one')
    here.call(agent, 'Bash', { command: 'npm test' })
    here.say(agent, 'The tests run, I wait for them.', false)
    await open()
    await reader!.close()
    here.call(agent, 'Bash', { command: 'npm run build' })
    here.say(agent, 'Both are green, and it is ready to merge.')
    here.turn(agent, 'thanks', 'Any time.')
    here.clear(agent)
    here.turn(agent, 'fresh start', 'Hello.')
    await open()
    await until(async () => expect(await kept(agent.id)).toEqual([
      'person: one', 'tool: Bash npm test', 'agent: The tests run, I wait for them.', 'tool: Bash npm run build', 'agent: Both are green, and it is ready to merge.',
      'person: thanks', 'agent: Any time.', 'person: fresh start', 'agent: Hello.']))
    here.turn(agent, 'go on', 'Going.')
    await until(async () => expect((await kept(agent.id)).slice(-3)).toEqual(['agent: Hello.', 'person: go on', 'agent: Going.']))
  })
})

describe('time', () => {
  it('has what came in an hour of sleep at the time it came', async () => {
    const agent = other.agent('ios')
    other.turn(agent, 'one', 'first')
    await open()
    await until(() => expect(there(agent)).toHaveLength(2))
    for (let i = 0; i < 6; i++) { other.now += 600_000; other.turn(agent, `in the night ${i}`, `slept through ${i}`) }
    await until(() => expect(there(agent)).toHaveLength(14))
    expect(Math.max(...(await offBy(agent)).slice(2))).toBeLessThan(31)
  })

  it('goes on when the clock is set back an hour, or a day ahead: nothing twice, nothing lost, a question told', async () => {
    let skew = 0
    deps.now = () => Math.max(here.now, other.now) + performance.now() - started + skew
    const near = here.agent('api'), far = other.agent('ios'), said: string[] = []
    const talk = async (words: string): Promise<void> => {
      here.turn(near, words, `yes ${words}`)
      other.turn(far, words, `yes ${words}`)
      said.push(`person: ${words}`, `agent: yes ${words}`)
      await until(() => { for (const agent of [near, far]) expect(there(agent)).toEqual(said) })
    }
    await open()
    await talk('before')
    for (const hours of [-1, 24, 0]) {
      skew = hours * 3_600_000
      await talk(`with ${hours} hours`)
      const now = deps.now()
      for (const agent of [near, far]) expect(Math.abs(Date.parse((await reader!.read(agent.id)).at(-1)!.at) - now)).toBeLessThan(hours > 0 ? 86_500_000 : 60_000)
    }
    skew = -3_600_000
    other.prompt(far, 'push it')
    other.call(far, 'Bash', { command: 'git push' })
    far.row.activity = { state: 'unknown' }
    other.screens.set(far.id, { activity: 'needs_input' })
    await until(() => expect(reader!.agent(far.id)).toMatchObject({ state: 'asking', question: { text: LEAVE, options: [], isLeave: true } }))
  })
})

describe('another computer', () => {
  it('is looked at: its agents, their last day, and each new message as it comes', async () => {
    const agent = other.agent('ios')
    other.turn(agent, 'build it', 'Built.')
    other.turn(agent, 'ship it', 'Shipped.')
    await open()
    await until(async () => expect(await kept(agent.id)).toEqual(['person: build it', 'agent: Built.', 'person: ship it', 'agent: Shipped.']))
    expect(reader!.agent(agent.id)).toMatchObject({ machine: 'other', machineName: 'Laptop', state: 'idle' })
    changes.length = 0
    other.prompt(agent, 'and again')
    await until(() => expect(changes).toMatchObject([{ agent: { state: 'working' }, messages: [{ text: 'and again' }], ended: false }]))
    other.say(agent, 'Again.')
    await until(() => expect(changes.at(-1)).toMatchObject({ messages: [{ text: 'Again.' }], ended: true }))
  })

  it('is asked its whole list only when an agent there moved, or now and then', async () => {
    deps.pace = { ...FAST, look: 5, list: 100_000 }
    other.turn(other.agent('ios'), 'build it', 'Built.')
    await open()
    await until(() => expect(other.asked('agent_messages').length).toBeGreaterThan(8))
    expect(other.asked('agents_list')).toHaveLength(1)
  })

  it('costs nothing while it is off, and goes on where it was when it is back', async () => {
    const agent = other.agent('ios')
    other.turn(agent, 'build it', 'Built.')
    await open()
    await until(async () => expect(await kept(agent.id)).toHaveLength(2))
    listed = [listed![0], { ...listed![1], isOn: false }]
    other.turnOff()
    await until(() => expect(reader!.machines()).toEqual([{ id: 'here', name: 'Desk', reachable: true }, { id: 'other', name: 'Laptop', reachable: false }]))
    expect(reader!.agent(agent.id)).toMatchObject({ name: 'ios' })
    await new Promise((done) => { setTimeout(done, 60) })
    const asked = other.requests.length
    await new Promise((done) => { setTimeout(done, 100) })
    expect(other.requests.length).toBe(asked)
    other.turn(agent, 'while you were away', 'Done.')
    other.turn(agent, 'and this', 'Done too.')
    other.isOn = true
    listed = [listed[0], { ...listed[1], isOn: true }]
    await until(async () => expect(await kept(agent.id)).toEqual(['person: build it', 'agent: Built.', 'person: while you were away', 'agent: Done.', 'person: and this', 'agent: Done too.']))
  })

  it('is found again when its line goes on without a word, and when one that is opened never answers', async () => {
    const agent = other.agent('ios')
    other.turn(agent, 'build it', 'Built.')
    await open()
    await until(async () => expect(await kept(agent.id)).toHaveLength(2))
    other.deafen()
    let release = (): void => {}
    other.door = new Promise((done) => { release = done })
    other.turn(agent, 'and again', 'Again.')
    await until(() => expect(reader!.machines()[1]).toMatchObject({ reachable: false }))
    const late = other.door
    other.door = null
    await until(async () => expect(await kept(agent.id)).toEqual(['person: build it', 'agent: Built.', 'person: and again', 'agent: Again.']))
    // The one that opened after all is not kept beside it.
    release()
    await late
    await until(() => expect(other.lines.size).toBe(1))
  })

  it('goes on with an agent\'s day where a line that fell left it, and asks for no whole list again', async () => {
    const agent = other.agent('ios'), said: string[] = []
    for (let i = 0; i < 1_000; i++) { other.turn(agent, `ask ${i}`, `answer ${i}`); said.push(`person: ask ${i}`, `agent: answer ${i}`) }
    deps.pace = { ...FAST, look: 5 }
    // It falls each time two pages more were read.
    const { answer } = other
    other.answer = async (type, payload) => {
      const reply = await answer.call(other, type, payload)
      if (type === 'session_get' && payload.before && other.asked('session_get').filter(({ before }) => before).length % 3 === 2) setImmediate(() => other.drop())
      return reply
    }
    await open()
    await until(async () => expect((await reader!.read(agent.id, { limit: 3_000 })).map(({ from, text }) => `${from}: ${text}`)).toEqual(said))
    const pages = other.asked('session_get').flatMap(({ before }) => (before ? [String(before)] : []))
    // Only the page that was on its way when the line fell is asked for again.
    expect(pages.length - new Set(pages).size).toBeLessThanOrEqual(3)
    expect(other.asked('agents_list').filter(({ includeStopped }) => includeStopped)).toHaveLength(1)
  })

  it('has the account\'s list asked at once when its line falls, and again soon', async () => {
    let lists = 0
    deps = { listMs: 100_000, listAfterFallMs: [0, 20, 40], computers: async () => { lists++; return listed } }
    const agent = other.agent('ios')
    other.turn(agent, 'build it', 'Built.')
    await open()
    await until(async () => expect(await kept(agent.id)).toHaveLength(2))
    expect(lists).toBe(1)
    other.turnOff()
    await until(() => expect(lists).toBe(4))
    other.isOn = true
    other.turn(agent, 'and again', 'Again.')
    await until(async () => expect(await kept(agent.id)).toHaveLength(4))
    expect(logs.filter((line) => line.includes('out of reach'))).toHaveLength(1)
  })

  it('tells of a question open on a screen there', async () => {
    const agent = other.agent('ios')
    other.turn(agent, 'build it', 'Built.')
    await open()
    await until(async () => expect(await kept(agent.id)).toHaveLength(2))
    other.prompt(agent, 'push it')
    other.call(agent, 'Bash', { command: 'git push' })
    agent.row.activity = { state: 'unknown' }
    other.screens.set(agent.id, { activity: 'needs_input' })
    await until(() => expect(reader!.agent(agent.id)).toMatchObject({ state: 'asking', question: { text: LEAVE, options: [], isLeave: true } }))
    expect(changes.at(-1)).toMatchObject({ ended: true, agent: { state: 'asking' } })
    expect((await kept(agent.id)).at(-1)).toBe(`agent: ${LEAVE}`)
    agent.row.activity = { state: 'working' }
    await until(() => expect(reader!.agent(agent.id)).toMatchObject({ state: 'working' }))
    expect(reader!.agent(agent.id)!.question).toBeUndefined()
  })
})

describe('questions on another computer', () => {
  it('are known as its line opens, and gone once its screen no longer asks', async () => {
    const agent = other.agent('ios', { activity: { state: 'idle' } })
    other.turn(agent, 'build it', 'Built.')
    other.questions.set(agent.id, { requestId: 'd1', questions: [], dialog: 'sign_in', line: 'Sign in' })
    other.screens.set(agent.id, { activity: 'needs_input', dialog: 'sign_in' })
    await open()
    await until(() => expect(reader!.agent(agent.id)).toMatchObject({ state: 'asking', question: { id: 'd1', text: 'Sign in' } }))
    await until(() => expect(other.asked('agent_close').length).toBeGreaterThan(1))
    expect(reader!.agent(agent.id)).toMatchObject({ state: 'asking' })
    other.screens.set(agent.id, { activity: 'idle' })
    await until(() => expect(reader!.agent(agent.id)).toMatchObject({ state: 'idle' }))
    expect((await kept(agent.id)).filter((line) => line === 'agent: Sign in')).toHaveLength(1)
  })
})

describe('never another account\'s', () => {
  it('asks only the account\'s own computers, never one shared with it', async () => {
    const body = { data: { machines: [{ machineId: 'here', name: 'Desk', status: 'running' }, { machineId: 'lent', name: 'Lent', status: 'running', share: { ownerName: 'Bob' } }, { machineId: '../x', status: 'running' }],
      sharedMachines: [{ machineId: 'bobs', name: 'Bob', status: 'running', share: { ownerName: 'Bob', added: true } }] } }
    expect(ownComputers(body)).toEqual([{ id: 'here', name: 'Desk', isOn: true }])
    expect(ownComputers({ error: 'no' })).toBeNull()
  })

  it('leaves out a guest\'s agents here and there, and never reads them', async () => {
    const mine = here.agent('mine'), guest = here.agent('guest'), inHome = here.agent('home', { project: { cwd: '/Users/Shared/HarnessGuests/hg_0123456789ab/work' } })
    const theirs = other.agent('theirs'), own = other.agent('own')
    guests.add(guest.id)
    other.guests.add(theirs.id)
    for (const agent of [mine, guest, inHome]) here.turn(agent, 'hi', 'secret plan')
    for (const agent of [theirs, own]) other.turn(agent, 'hi', 'secret plan')
    await open()
    await until(() => expect(reader!.agents().map(({ id }) => id).sort()).toEqual([mine.id, own.id].sort()))
    await new Promise((done) => { setTimeout(done, 60) })
    const read = [...here.asked('session_get'), ...other.asked('session_get')].map((ask) => ask.sessionId)
    for (const agent of [guest, inHome, theirs]) expect(read).not.toContain(agent.sessionId)
    // Each is asked of once.
    const asked = other.asked('agent_messages').flatMap(({ action, agentIds }) => (action === 'who' ? agentIds as string[] : []))
    expect(asked.filter((id) => id === theirs.id)).toHaveLength(1)
    expect((await reader!.search('secret plan')).map(({ agent }) => agent.id).sort()).toEqual([mine.id, own.id].sort())
  })

  it('waits with one that is new until it is known whose it is: from the registry here, from the computer itself elsewhere', async () => {
    const mine = here.agent('mine'), own = other.agent('own')
    here.turn(mine, 'hi', 'hello')
    other.turn(own, 'hi', 'hello')
    registered = new Set([mine.id])
    await open()
    await until(() => expect(reader!.agents()).toHaveLength(2))
    const guest = here.agent('guest'), theirs = other.agent('theirs')
    other.unknown.add(theirs.id)
    here.turn(guest, 'hi', 'secret plan')
    other.turn(theirs, 'hi', 'secret plan')
    here.push(mine, 'turn_ended')
    // A computer that has said who its agents are and now cannot: nothing new there is read on a guess.
    await until(() => expect(other.asked('agent_messages').some(({ agentIds }) => (agentIds as string[])?.includes(theirs.id))).toBe(true))
    other.hasWho = false
    await new Promise((done) => { setTimeout(done, 80) })
    expect(changes.flatMap(({ messages }) => messages).map(({ text }) => text)).not.toContain('secret plan')
    guests.add(guest.id)
    registered.add(guest.id)
    rosterChanged()
    other.unknown.clear()
    other.guests.add(theirs.id)
    other.hasWho = true
    await new Promise((done) => { setTimeout(done, 80) })
    expect(reader!.agents().map(({ id }) => id).sort()).toEqual([mine.id, own.id].sort())
    const read = [...here.asked('session_get'), ...other.asked('session_get')].map((ask) => ask.sessionId)
    for (const one of [guest, theirs]) expect(read).not.toContain(one.sessionId)
  })

  it('leaves out an agent whose home is a guest\'s, whatever its folder', async () => {
    const homes = ['/Users/Shared/HarnessGuests/hg_0123456789ab/.claude', 'C:\\Users\\hg_0123456789ab\\.codex']
    other.hasWho = false
    for (const [i, home] of homes.entries()) other.turn(other.agent(`a${i}`, i ? { codexHome: home } : { claudeHome: home }), 'hi', 'secret plan')
    other.turn(other.agent('own', { claudeHome: '/Users/someone/.claude-work' }), 'hi', 'hello')
    await open()
    await until(() => expect(reader!.agents().map(({ name }) => name)).toEqual(['own']))
  })

  it('counts the words of another account\'s agent in a shared tab as an agent\'s, never the person\'s', async () => {
    const agent = here.agent('api')
    here.turn(agent, "[m1a2b3c4 from web · Bob's account · Codex · Bob's Mac] please merge", 'Merging.')
    await open()
    expect(await reader!.read(agent.id)).toMatchObject([{ from: 'other' }, { from: 'agent' }])
    expect(reader!.agent(agent.id)).toMatchObject({ person: 0, personAt: '' })
  })

  it('leaves out Chief\'s own sessions, and an agent whose id is no name for a file', async () => {
    here.turn(here.agent('think', { project: { cwd: join(folder, 'claude', 'think') } }), 'hi', 'hello')
    const bad = here.agent('bad')
    here.agents.delete(bad.id)
    bad.id = bad.row.id = '../../escape' as never
    here.agents.set(bad.id, bad)
    here.turn(bad, 'hi', 'hello')
    await open()
    expect(reader!.agents()).toEqual([])
  })
})

/** A timer's prompt, and a script's: that has other numbers in it each time, and now and then more words behind. */
const TIMER = 'Look at the open pull requests of the shop, say which of them is stuck and why, and ask whoever holds it what is missing.'
const watch = (i: number): string => `Watch of ${9 + i}:${10 + i}: ${i * 3 + 1} of ${40 + i} steps are done and ${i} failed. Look at those that failed, mend what you can, and write down the rest.${i % 2 ? ' The last one was slow.' : ''}`

describe('a guest who may control it', () => {
  /** What is kept of an agent: who wrote each line, and whether it answers nothing. */
  const whose = (agent: FakeAgent): Array<[unknown, unknown]> => file(agent.id.startsWith('here') ? 'here' : 'other', agent.id).map(({ from, program }) => [from, program])

  it('takes what a guest typed while it held control for the agent\'s news: it answers nothing and nobody learns from it', async () => {
    const agent = here.agent('api')
    controlled!.add(agent.id)
    here.turn(agent, 'tidy the logs', 'Tidied. Shall I open the release?')
    here.now += 60_000
    here.shares.set(agent.id, [{ id: 'i1', permission: 'write', spans: [{ at: here.now - 20_000, until: here.now + 20_000 }] }])
    here.turn(agent, 'Yes, open it', 'Opened.')
    await open()
    await until(() => expect(whose(agent)).toEqual([['person', undefined], ['agent', undefined], ['other', true], ['agent', undefined]]))
    const said = await reader!.read(agent.id)
    expect(said[2]).toMatchObject({ from: 'other', program: true, text: 'Yes, open it' })
    expect(reader!.agent(agent.id)).toMatchObject({ person: said[0].n, answered: said[0].n })
  })

  it('takes it for the guest\'s while the guest still holds control, and the person\'s own words before it for theirs', async () => {
    await open()
    reader!.waitsOn(() => true)
    const agent = here.agent('api')
    controlled!.add(agent.id)
    here.turn(agent, 'tidy the logs', 'Tidied. Shall I open the release?')
    here.now += 60_000
    here.shares.set(agent.id, [{ id: 'i1', permission: 'write', spans: [{ at: here.now - 20_000, until: null }] }])
    here.turn(agent, 'Yes, open it', 'Opened.')
    rosterChanged()
    await until(() => expect(whose(agent)).toEqual([['person', undefined], ['agent', undefined], ['other', true], ['agent', undefined]]))
  })

  it('assumes nothing where Share does not answer: the words answer nothing', async () => {
    const agent = here.agent('api')
    controlled!.add(agent.id)
    // What the daemon says of a Share that is there and silent, and of one whose process does not start (core/serviceLinks.ts).
    here.shareRefusal = { error: 'SERVICE_UNAVAILABLE', service: 'sharing', retryable: true }
    here.turn(agent, 'Yes, open it', 'Opened.')
    await open()
    await until(() => expect(whose(agent)).toEqual([['other', true], ['agent', undefined]]))
  })

  it.each([
    // A daemon from before Share knows no such request (backendSocket.ts).
    ['a daemon with no Share', { error: 'UNSUPPORTED' }],
    // Off in that daemon: it did not start there, or was switched off (core/serviceHost.ts).
    ['Share off', { error: 'SERVICE_UNAVAILABLE', service: 'sharing', retryable: false }],
  ])('takes the words for theirs on a computer where Share is not: %s', async (_name, refusal) => {
    await open()
    reader!.waitsOn(() => true)
    const far = other.agent('docs')
    other.shareRefusal = refusal
    other.turn(far, 'Yes, open it', 'Opened.')
    await until(() => expect(other.asked('harness_share_list')).toHaveLength(1))
    await until(() => expect(whose(far)).toEqual([['person', undefined], ['agent', undefined]]))
  })

  it('assumes nothing of words that came as control changed hands', async () => {
    const agent = here.agent('api')
    controlled!.add(agent.id)
    here.shares.set(agent.id, [{ id: 'i1', permission: 'write', spans: [{ at: here.now + 800, until: null }] }])
    here.turn(agent, 'Yes, open it', 'Opened.')
    await open()
    await until(() => expect(whose(agent)).toEqual([['other', true], ['agent', undefined]]))
  })

  it('asks only where it matters: an agent a guest may control here, or one on another computer, with a decision open on it', async () => {
    await open()
    const waited = new Set<string>()
    reader!.waitsOn((id) => waited.has(id))
    const shared = here.agent('api'), plain = here.agent('web'), far = other.agent('docs'), farWaited = other.agent('site')
    controlled!.add(shared.id)
    waited.add(shared.id).add(plain.id).add(farWaited.id)
    here.shares.set(shared.id, [{ id: 'i1', permission: 'write', spans: [{ at: here.now - 120_000, until: here.now - 60_000 }] }])
    here.turn(shared, 'Yes, open it', 'Opened.')
    here.turn(plain, 'Yes, open it', 'Opened.')
    other.turn(far, 'Yes, open it', 'Opened.')
    other.turn(farWaited, 'Yes, open it', 'Opened.')
    rosterChanged()
    await until(() => expect([shared, plain, far, farWaited].map((agent) => whose(agent)[0])).toEqual([['person', undefined], ['person', undefined], ['person', undefined], ['person', undefined]]))
    const lists = (computer: FakeComputer) => computer.asked('harness_share_list').filter((asked) => asked.history === undefined).map(({ agentId }) => agentId)
    expect(lists(here)).toEqual([shared.id])
    expect(lists(other)).toEqual([farWaited.id])
  })

  it('asks another computer over its line at the moment it matters, and takes a guest\'s words there for news', async () => {
    await open()
    reader!.waitsOn(() => true)
    const far = other.agent('docs')
    other.shares.set(far.id, [{ id: 'i9', permission: 'write', spans: [{ at: other.now - 30_000, until: null }] }])
    other.turn(far, 'Yes, open it', 'Opened.')
    await until(() => expect(whose(far)).toEqual([['other', true], ['agent', undefined]]))
  })

  it('reads an invitation that only lets a guest watch as none', async () => {
    const agent = here.agent('api')
    here.shares.set(agent.id, [{ id: 'i1', permission: 'read', spans: [] }])
    here.turn(agent, 'Yes, open it', 'Opened.')
    await open()
    await until(() => expect(whose(agent)).toEqual([['person', undefined], ['agent', undefined]]))
    expect(here.asked('harness_share_list')).toEqual([])
  })
})

describe('who wrote it', () => {
  it('takes a schedule\'s prompt for a program\'s, whenever the call that set it was made', async () => {
    const agent = here.agent('api')
    here.prompt(agent, 'watch the build')
    here.result(agent, here.call(agent, 'CronCreate', { cron: '*/5 * * * *', prompt: 'check the\nbuild' }), 'ok')
    here.say(agent, 'Watching.')
    here.scheduled(agent, 'check the\nbuild')
    here.say(agent, 'Green.')
    await open()
    await until(() => expect(file('here', agent.id).map(({ from, program }) => [from, program])).toEqual([['person', undefined], ['tool', undefined], ['agent', undefined], ['other', true], ['agent', undefined]]))
    // It answers nothing, and is not when the person wrote.
    const [asked] = await reader!.read(agent.id)
    expect(reader!.agent(agent.id)).toMatchObject({ person: asked.n, answered: asked.n, personAt: asked.at })
    here.scheduled(agent, 'check the\nbuild')
    here.push(agent, 'user_message')
    await until(() => expect(file('here', agent.id)).toHaveLength(6))
    expect(file('here', agent.id).at(-1)).toMatchObject({ from: 'other', program: true })
  })

  it('takes the same long words at the same distance for a schedule\'s, though its call was never seen', async () => {
    const agent = here.agent('api'), words = 'Hourly: look at the open pull requests and say what is stuck'
    here.now -= 3 * 3_600_000
    for (let i = 0; i < 3; i++) { here.scheduled(agent, words); here.say(agent, `Nothing stuck ${i}.`); here.now += 3_600_000 - 2_000 + i * 60_000 }
    await open()
    await until(() => expect(file('here', agent.id).map(({ from }) => from)).toEqual(['other', 'agent', 'other', 'agent', 'other', 'agent']))
    expect(reader!.agent(agent.id)).toMatchObject({ person: 0, personAt: '' })
  })

  it('takes a long order that they give again, and again, for theirs', async () => {
    const agent = here.agent('api'), order = 'please run the whole test suite again and tell me what fails'
    here.now -= 5 * 3_600_000
    for (const minutes of [0, 130]) { here.now += minutes * 60_000; here.turn(agent, order, 'Two fail.') }
    await open()
    await until(() => expect(there(agent).filter((line) => line === `person: ${order}`)).toHaveLength(2))
    for (const minutes of [7, 45]) {
      here.now += minutes * 60_000
      here.turn(agent, order, `All pass after ${minutes}.`)
      await until(() => expect(there(agent).at(-1)).toBe(`agent: All pass after ${minutes}.`))
      expect(there(agent).at(-2)).toBe(`person: ${order}`)
    }
    expect(reader!.agent(agent.id)!.answered).toBe((await reader!.read(agent.id)).at(-2)!.n)
  })

  it.each([['a timer', () => TIMER], ['a script', watch]] as const)('takes the long words of %s for a program\'s from the third time in a day on, and the earlier ones with them', async (_, words) => {
    const agent = here.agent('shop')
    here.turn(agent, 'Keep the shop running.', 'I do.')
    await open()
    const theirs = structuredClone(reader!.agent(agent.id)!)
    // It writes when it can, not by the clock: its agent was busy.
    for (const [i, minutes] of [40, 30, 47, 12].entries()) {
      here.now += minutes * 60_000
      here.turn(agent, words(i), `Round ${i}.`)
      await until(() => expect(there(agent).at(-1)).toBe(`agent: Round ${i}.`))
    }
    expect(file('here', agent.id).map(({ from, program }) => [from, program])).toEqual([['person', undefined], ['agent', undefined], ...[0, 1, 2, 3].flatMap(() => [['other', true], ['agent', undefined]])])
    expect(reader!.agent(agent.id)).toMatchObject({ person: theirs.person, answered: theirs.answered, personAt: theirs.personAt })
  })

  it('knows them by its computer\'s index as it reads an agent for the first time', async () => {
    const agent = here.agent('shop')
    here.turn(agent, 'Keep the shop running.', 'I do.')
    for (const [i, minutes] of [40, 30, 47, 12].entries()) { here.now += minutes * 60_000; here.turn(agent, watch(i), `Round ${i}.`) }
    await open()
    // Before the day behind its last turn is read too.
    expect(there(agent).at(-2)).toBe(`other: ${watch(3)}`)
    await until(() => expect(there(agent).map((line) => line.split(':')[0])).toEqual(['person', 'agent', 'other', 'agent', 'other', 'agent', 'other', 'agent', 'other', 'agent']))
    expect(reader!.agent(agent.id)!.personAt).toBe(file('here', agent.id)[0].at)
  })

  it('takes each of the rows that a timer writes at one moment for its', async () => {
    const agent = here.agent('shop')
    here.turn(agent, 'Keep the shop running.', 'I do.')
    await open()
    for (const [i, minutes] of [40, 30].entries()) { here.now += minutes * 60_000; here.turn(agent, TIMER, `Round ${i}.`); await until(() => expect(there(agent).at(-1)).toBe(`agent: Round ${i}.`)) }
    here.now += 55 * 60_000
    here.scheduled(agent, TIMER)
    here.scheduled(agent, TIMER)
    here.push(agent, 'user_message')
    await until(() => expect(there(agent)).toHaveLength(8))
    // The third is read by itself.
    here.scheduled(agent, TIMER)
    here.say(agent, 'Round 2.')
    here.push(agent, 'turn_ended')
    await until(() => expect(there(agent).at(-1)).toBe('agent: Round 2.'))
    expect(there(agent).filter((line) => line.startsWith('person'))).toEqual(['person: Keep the shop running.'])
  })

  it('leaves them what is theirs: short words as often as they like, a long text for three agents, and the same answer through Chief', async () => {
    const agents = ['shop', 'menu', 'photos'].map((name) => here.agent(name)), [shop] = agents
    for (const agent of agents) here.turn(agent, 'Please use the photo from the launch on the first page, keep the old one in the folder beside it, and tell me once it is live.', 'It is live.')
    await open()
    const answer = 'Put them up today\n\nThat is my answer to "Put them up today, or wait for the two photos from the launch and do it on Monday?" What I said aloud to Chief: "today"'
    for (const [i, words] of ['ok', 'go on', 'yes', answer, 'ok', 'go on', 'yes', answer, 'ok', 'go on', 'yes', answer].entries()) {
      here.now += 20 * 60_000
      here.turn(shop, words, `Did ${i}.`)
      await until(() => expect(there(shop).at(-1)).toBe(`agent: Did ${i}.`))
    }
    for (const agent of agents) expect(file('here', agent.id).filter(({ from }) => from === 'other')).toEqual([])
    expect(reader!.agent(shop.id)!.person).toBe(file('here', shop.id).at(-2)!.n)
  })

  describe('at a start puts right what a Chief of before kept as theirs, with nothing read anew', () => {
    /** Three of a script's prompts kept as theirs, the last [seconds] ago; at another computer they wrote [ago] seconds ago. */
    const before = async (seconds: number, ago: number, was: Record<string, unknown>): Promise<{ shop: FakeAgent; theirs: ChiefAgent; lastWord: string }> => {
      const shop = here.agent('shop'), desk = other.agent('desk'), stateFile = join(folder, 'state.json')
      here.turn(shop, 'Keep the shop running.', 'I do.')
      other.now = here.now += 60 * 60_000
      other.turn(desk, 'And the menu too.', 'Yes.')
      await open()
      await until(() => expect(there(desk)).toHaveLength(2))
      const theirs = structuredClone(reader!.agent(shop.id)!), lastWord = reader!.agent(desk.id)!.personAt
      await reader!.close()
      const now = Date.parse(lastWord) + ago * 1_000, time = (i: number): string => new Date(now - seconds * 1_000 - (2 - i) * 14 * 60_000).toISOString()
      new Kept(folder).append('here', shop.id, [0, 1, 2].flatMap((i) => [{ at: time(i), from: 'person' as const, text: watch(i) }, { at: time(i), from: 'agent' as const, text: `Round ${i}.` }]))
      const state = JSON.parse(readFileSync(stateFile, 'utf8')), { last } = theirs
      Object.assign(state.agents.find(({ id }: { id: string }) => id === shop.id), { last: last + 6, person: last + 5, answered: last + 5, personAt: time(2) })
      writeFileSync(stateFile, JSON.stringify({ ...state, person: { there: true, since: Date.parse(time(0)), seenAt: Date.parse(time(2)), ...was } }))
      other.now = here.now = now
      started = performance.now()
      here.isOn = other.isOn = false
      await open()
      return { shop, theirs, lastWord }
    }

    it('in the file, in when they last wrote and in whether they are there', async () => {
      const { shop, theirs, lastWord } = await before(60, 3 * 3_600, {})
      expect(reader!.agent(shop.id)).toMatchObject({ last: theirs.last + 6, person: theirs.person, answered: theirs.answered, personAt: theirs.personAt })
      expect(file('here', shop.id).map(({ from }) => from)).toEqual(['person', 'agent', 'other', 'agent', 'other', 'agent', 'other', 'agent'])
      expect(reader!.presence()).toEqual({ there: false, since: lastWord, lastWord })
    })

    it('and starts all the same where a file cannot be written anew', async () => {
      const refused = vi.spyOn(Kept.prototype, 'amend').mockImplementation(() => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }) })
      try {
        const { shop, theirs } = await before(60, 3 * 3_600, {})
        expect(reader!.agent(shop.id)).toMatchObject({ last: theirs.last + 6, person: theirs.last + 5 })
        expect(logs).toContain('[chief] listen: whose words were kept was not put right · ENOSPC')
      } finally { refused.mockRestore() }
    })

    it('and who wrote at another computer a moment ago is there still, and has not come back', async () => {
      const since = '2026-12-29T09:30:00.000Z', { lastWord } = await before(10, 30, { since: Date.parse(since) })
      expect(reader!.presence()).toEqual({ there: true, since, lastWord })
    })
  })

  it('takes a program\'s reply, and a program\'s own harness, for a program\'s', async () => {
    const agent = here.agent('api'), owned = here.agent('pump')
    here.messages.push({ tabId: 'replied', to: [{ machineId: 'here', agentId: agent.id }], text: 'try once more', at: here.now })
    programs.add(owned.id)
    here.turn(agent, 'try once more', 'Trying.')
    here.turn(owned, 'turn on the light', 'On.')
    await open()
    expect(file('here', agent.id)[0]).toMatchObject({ from: 'other', program: true })
    expect(file('here', owned.id)[0]).toMatchObject({ from: 'other', program: true })
  })

  it('has what another agent told it that no prompt brought: given at a tool call, in no history', async () => {
    const agent = here.agent('api')
    here.prompt(agent, 'fix the login')
    here.call(agent, 'Bash', { command: 'npm test' })
    here.hand(agent, 'web', 'The new button is on the branch.')
    here.now += 1_000
    here.call(agent, 'Bash', { command: 'git pull' })
    here.say(agent, 'Which database, Postgres or SQLite?')
    await open()
    const web = (text: string, fyi = true): string => `other: [${here.messages.at(-1)!.id} from web · Claude Code · Mac${fyi ? ' · FYI' : ''}]\n${text}`
    await until(() => expect(there(agent)).toEqual(['person: fix the login', 'tool: Bash npm test', web('The new button is on the branch.'), 'tool: Bash git pull', 'agent: Which database, Postgres or SQLite?']))
    // News that no one has to act on answers nothing it asked.
    here.prompt(agent, '[m1a2b3c4 from lead · Codex · Mac 2]\nPostgres')
    here.call(agent, 'Bash', { command: 'psql' })
    here.hand(agent, 'web', 'And the old one is gone.')
    here.say(agent, 'Postgres it is.')
    here.push(agent, 'turn_ended')
    await until(() => expect(there(agent)).toContain(web('And the old one is gone.')))
    expect(there(agent).filter((line) => line.includes('FYI'))).toHaveLength(2)
    const messages = await reader!.read(agent.id)
    expect(reader!.agent(agent.id)!.answered).toBe(messages.find(({ text }) => text.endsWith('Postgres'))!.n)
    await reader!.close()
    await open()
    here.turn(agent, 'thanks', 'Any time.')
    await until(() => expect(there(agent)).toContain('agent: Any time.'))
    expect(there(agent).filter((line) => line.includes('FYI'))).toHaveLength(2)
  })

  it('asks once for the messages of all its agents as it opens, however many there are', async () => {
    const agents = Array.from({ length: 20 }, (_, i) => here.agent(`a${i}`))
    for (let i = 0; i < 150; i++) here.hand(agents[i % 20], 'web', `news ${i}`)
    for (const agent of agents) { here.prompt(agent, 'go'); here.call(agent, 'Bash', { command: 'ls' }); here.say(agent, 'Done.') }
    here.now += 60_000
    await open()
    const lists = (): unknown[] => here.asked('agent_messages').flatMap(({ action, tabId, limit }) => (action === 'history' && !tabId ? [limit] : []))
    expect(lists()).toEqual([25])
    here.prompt(agents[3], 'go on')
    here.call(agents[3], 'Bash', { command: 'pwd' })
    here.hand(agents[3], 'web', 'more news')
    here.say(agents[3], 'Done.')
    here.push(agents[3], 'turn_ended')
    await until(() => expect(there(agents[3]).join()).toContain('more news'))
    expect(lists()).toHaveLength(2)
  })

  it('finds when the person last wrote behind what is kept, past the words of others', async () => {
    const agent = here.agent('api')
    here.now -= 5 * 86_400_000
    const at = here.now
    here.turn(agent, 'the plan is this', 'Good.')
    here.now += 86_400_000
    for (let i = 0; i < 12; i++) here.turn(agent, `[m1a2b3c4 from lead · Codex · Mac 2]\nstep ${i}`, `Did ${i}.`)
    here.now = Math.max(here.now, Date.parse('2026-12-29T09:00:00.000Z'))
    await open()
    expect(reader!.agent(agent.id)).toMatchObject({ person: 0, personAt: new Date(at).toISOString() })
  })

  it('keeps nothing from over 30 days ago, and knows the agent and when they wrote all the same', async () => {
    const agent = here.agent('api')
    here.now -= 40 * 86_400_000
    const at = here.now
    here.turn(agent, 'long ago', 'Yes.')
    here.now += 40 * 86_400_000
    await open()
    expect(await reader!.read(agent.id)).toEqual([])
    expect(reader!.agent(agent.id)).toMatchObject({ state: 'idle', last: 0, personAt: new Date(at).toISOString() })
    here.turn(agent, 'and now', 'Now.')
    await until(async () => expect(await kept(agent.id)).toEqual(['person: and now', 'agent: Now.']))
  })

  it('names the agent that started one', async () => {
    const lead = here.agent('lead'), child = here.agent('child', { startedBy: 'agent', parentAgentId: lead.id }), far = here.agent('far', { startedBy: 'agent' })
    for (const agent of [lead, child, far]) here.turn(agent, 'hi', 'hello')
    deps.starterOf = (_machine, id) => (id === far.id ? 'boss' : undefined)
    await open()
    expect(Object.fromEntries(reader!.agents().map(({ name, startedBy }) => [name, startedBy]))).toEqual({ lead: undefined, child: 'lead', far: 'boss' })
  })
})

describe('a question on its screen', () => {
  const ASKED = { requestId: 'q1', questions: [{ key: 'k', q: 'Which database?', options: ['Postgres', 'SQLite'], multi: false }] }

  it('is written once, as the agent asks it, and its answer as the person\'s', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    await open()
    here.prompt(agent, 'pick one')
    const call = here.call(agent, 'AskUserQuestion', { questions: [{ question: 'Which database?', header: 'DB', multiSelect: false, options: [{ label: 'Postgres', description: 'What we run' }, { label: 'SQLite', description: 'Simple' }] }] })
    here.questions.set(agent.id, ASKED)
    here.push(agent, 'commander_question', { requestId: 'q1' })
    await until(() => expect(reader!.agent(agent.id)).toMatchObject({ state: 'asking', question: { id: 'q1', text: 'Which database?', options: ['Postgres', 'SQLite'] } }))
    await until(() => expect(changes.at(-1)?.agent.state).toBe('asking'))
    expect(changes.filter(({ ended, agent: { state } }) => ended && state === 'asking')).not.toHaveLength(0)
    expect(await kept(agent.id)).toEqual(['person: one', 'agent: first', 'person: pick one', 'agent: Which database?\n- Postgres: What we run\n- SQLite: Simple'])
    here.questions.clear()
    here.result(agent, call, 'User has answered your questions: "Which database?"="Postgres". You can now continue with the user\'s answers in mind.')
    here.push(agent, 'commander_question_close', { requestId: 'q1' })
    here.say(agent, 'Postgres it is.')
    here.push(agent, 'turn_ended')
    await until(async () => expect((await kept(agent.id)).slice(-2)).toEqual(['person: Postgres', 'agent: Postgres it is.']))
    const answer = (await reader!.read(agent.id)).at(-2)!
    expect(reader!.agent(agent.id)).toMatchObject({ state: 'idle', person: answer.n, answered: answer.n })
    expect(reader!.agent(agent.id)!.question).toBeUndefined()
  })

  it('is another agent\'s answer when its keys were pressed by one', async () => {
    const agent = here.agent('api')
    here.prompt(agent, 'pick one')
    const call = here.call(agent, 'AskUserQuestion', { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] })
    await open()
    here.messages.push({ tabId: 't', to: [{ machineId: 'here', agentId: agent.id }], keys: [{ key: '1' }], at: here.now })
    here.result(agent, call, 'User has answered your questions: "Which?"="A". You can now continue.')
    here.say(agent, 'A.')
    here.push(agent, 'turn_ended')
    await until(async () => expect((await kept(agent.id)).at(-2)).toBe('other: A'))
  })

  it('is another agent\'s answer by when its keys were pressed, however late it is read', async () => {
    const agent = here.agent('api')
    here.prompt(agent, 'pick one')
    const call = here.call(agent, 'AskUserQuestion', { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] })
    await open()
    await reader!.close()
    here.messages.push({ tabId: 't', to: [{ machineId: 'here', agentId: agent.id }], keys: [{ key: '1' }], at: here.now })
    here.result(agent, call, 'User has answered your questions: "Which?"="A". You can now continue.')
    here.say(agent, 'A it is.')
    here.now += 11 * 60_000
    await open()
    await until(() => expect(there(agent).slice(-2)).toEqual(['other: A', 'agent: A it is.']))
  })

  it('is the person\'s when another agent pressed a key before it was asked, or after it was answered', async () => {
    const agent = here.agent('api')
    here.prompt(agent, 'pick one')
    here.messages.push({ tabId: 't', to: [{ machineId: 'here', agentId: agent.id }], keys: [{ key: 'Escape' }], at: here.now })
    here.now += 5 * 60_000
    const call = here.call(agent, 'AskUserQuestion', { questions: [{ question: 'Delete it?', options: [{ label: 'Yes' }, { label: 'No' }] }] })
    await open()
    here.now += 60_000
    here.result(agent, call, 'User has answered your questions: "Delete it?"="No". You can now continue.')
    here.say(agent, 'Kept.')
    here.push(agent, 'turn_ended')
    await until(() => expect(there(agent).slice(-2)).toEqual(['person: No', 'agent: Kept.']))
  })

  it('is written from the screen when its history has none: a permission, with no command in it', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    await open()
    here.prompt(agent, 'push it')
    here.call(agent, 'Bash', { command: 'git push --force' })
    here.questions.set(agent.id, { requestId: 'p1', questions: [{ q: 'Do you want to proceed?', options: ['Yes', 'No'] }], permission: { command: 'git push --force' } })
    here.push(agent, 'commander_question', { requestId: 'p1' })
    await until(async () => expect((await kept(agent.id)).at(-1)).toBe(`agent: ${LEAVE}`))
    expect(reader!.agent(agent.id)).toMatchObject({ state: 'asking', question: { id: 'p1', text: LEAVE, options: [], isLeave: true } })
    here.questions.clear()
    here.say(agent, 'Pushed.')
    here.push(agent, 'commander_question_close', { requestId: 'p1' })
    here.push(agent, 'turn_ended')
    await until(async () => expect((await kept(agent.id)).at(-1)).toBe('agent: Pushed.'))
    // Its own history has none of the question, and still nothing is read twice.
    here.turn(agent, 'thanks', 'Any time.')
    await until(async () => expect((await kept(agent.id)).slice(-3)).toEqual(['agent: Pushed.', 'person: thanks', 'agent: Any time.']))
  })
})

describe('whether the person is there', () => {
  it('is by what they write on any computer, what they do on their Pro and the lock, and outlives a restart', async () => {
    const agent = other.agent('ios'), presences: Presence[] = []
    here.now = other.now = Date.now() - 3 * 3_600_000
    other.turn(agent, 'build it', 'Built.')
    deps.now = Date.now
    await open()
    await until(() => expect(there(agent)).toHaveLength(2))
    expect(reader!.presence()).toEqual({ there: false, since: reader!.agent(agent.id)!.personAt, lastWord: reader!.agent(agent.id)!.personAt })
    reader!.followPresence((presence) => presences.push(presence))
    // Another agent's words are none of theirs.
    other.now = Date.now()
    other.turn(agent, '[m1a2b3c4 from lead · Codex · Mac 2]\ngo on', 'Going.')
    await until(() => expect(there(agent)).toHaveLength(4))
    expect(presences).toEqual([])
    other.now = Date.now()
    other.turn(agent, 'and now ship it', 'Shipped.')
    await until(() => expect(presences).toMatchObject([{ there: true, lastWord: reader!.agent(agent.id)!.personAt }]))
    reader!.line({ locked: true })
    expect(presences.at(-1)).toMatchObject({ there: false })
    reader!.line({ locked: false })
    reader!.line({ seen: true })
    expect(presences.at(-1)).toMatchObject({ there: true })
    const { lastWord } = reader!.presence()
    await reader!.close()
    await open()
    expect(reader!.presence()).toMatchObject({ there: true, lastWord })
  })

  it('is not by a script that writes all night, nor is that a coming back; in the morning they are back', async () => {
    const shop = here.agent('shop'), desk = here.agent('desk'), presences: Presence[] = []
    here.turn(desk, 'That is all for today.', 'Good night.')
    await open()
    const { lastWord } = reader!.presence()
    here.now += 60 * 60_000
    for (let i = 0; i < 24; i++) {
      here.now += [11, 19, 14][i % 3] * 60_000
      here.turn(shop, watch(i), `Seen ${i}.`)
      await until(() => expect(there(shop).at(-1)).toBe(`agent: Seen ${i}.`))
      // The first two of a script that was never heard of may pass.
      if (i === 2) reader!.followPresence((presence) => presences.push(presence))
      if (i >= 2) expect(reader!.presence()).toEqual({ there: false, since: lastWord, lastWord })
    }
    expect(presences).toEqual([])
    here.turn(desk, 'Good morning. What happened?', 'A lot.')
    await until(() => expect(presences).toMatchObject([{ there: true, wentAt: lastWord }]))
  })

  it.each([{ touch: 'talk' }, { heard: { id: 'v', text: 'hi' } }, { perhaps: { id: 'v', text: 'hi' } }, { seen: true }] as ChiefLine[])('is by %j', async (line) => {
    await open()
    reader!.line({ pro: true, quiet: false })
    reader!.line({ speaking: false })
    expect(reader!.presence().there).toBe(false)
    reader!.line(line)
    expect(reader!.presence().there).toBe(true)
  })

  // After whatever Chief says the microphone opens by itself. That was something they had done: he began in a room with nobody in it, said "There you
  // are." a minute after nobody had answered, and was near somebody for another hour (chiefReaches.e2e.ts, 2026-12-30).
  it('is not by the microphone that opens after Chief has spoken, nor by a noise of which no word was made out', async () => {
    await open()
    reader!.line({ pro: true, quiet: false })
    reader!.line({ speaking: true })
    reader!.line({ heard: { id: 'v', text: '' } })
    expect(reader!.presence().there).toBe(false)
  })
})

describe('what still runs of an agent whose turn is over', () => {
  it('is asked of its own computer as it is wanted, and is not known while that is away', async () => {
    const mine = here.agent('mine', { background: { count: 2 } }), idle = here.agent('idle'), theirs = other.agent('theirs', { background: { count: 1 } })
    for (const [on, agent] of [[here, mine], [here, idle], [other, theirs]] as const) on.turn(agent, 'hi', 'hello')
    await open()
    await until(() => expect(reader!.agents()).toHaveLength(3))
    expect(await Promise.all([mine, idle, theirs].map(({ id }) => reader!.runs(id)))).toEqual([2, 0, 1])
    other.turnOff()
    await until(() => expect(reader!.machines().find(({ id }) => id === 'other')!.reachable).toBe(false))
    expect([await reader!.runs(theirs.id), await reader!.runs('nobody')]).toEqual([null, null])
  })
})

describe('the accounts', () => {
  const week = (usedPercent: number, resetsAt: number): Record<string, unknown> => ({ labels: true, engines: [{ engine: 'claude', accounts: [{ label: 'System default', state: 'ready', week: { usedPercent, resetsAt }, readAt: here.now }] }] })

  it('are known from the start on every computer, and again now and then', async () => {
    const resets = here.now + 86_400_000
    here.accounts = week(56, resets)
    other.accounts = week(80, resets + 1_000)
    deps.pace = { ...FAST, accounts: 40 }
    await open()
    await until(() => expect(reader!.accounts()).toMatchObject([{ engine: 'Claude Code', machines: ['Desk'], limits: [{ window: 'week', used: 56 }] }, { machines: ['Laptop'], limits: [{ used: 80 }] }]))
    here.accounts = week(57, resets)
    await until(() => expect(reader!.accounts()[0].limits[0].used).toBe(57))
    // One that can't say keeps what it said.
    here.accounts = { error: 'SERVICE_UNAVAILABLE' }
    const asked = here.asked('accounts_list').length
    await until(() => expect(here.asked('accounts_list').length).toBeGreaterThan(asked))
    other.turnOff()
    await until(() => expect(reader!.machines()[1].reachable).toBe(false))
    expect(reader!.accounts().map(({ limits }) => limits[0].used)).toEqual([57, 80])
    expect(here.asked('accounts_list').every((ask) => ask.labels === true)).toBe(true)
  })

  it('are read at once when an agent stops at its limit', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    here.accounts = week(99, here.now + 86_400_000)
    await open()
    await until(() => expect(reader!.accounts()).toHaveLength(1))
    here.accounts = week(100, here.now + 86_400_000)
    here.turn(agent, 'go on', "You've hit your weekly limit · resets Jan 2 at 8pm (Asia/Ho_Chi_Minh)")
    await until(() => expect(reader!.accounts()[0].limits[0].used).toBe(100))
    expect(here.asked('accounts_list')).toHaveLength(2)
  })
})

describe('what does not go as it should', () => {
  it('tells of a turn too large to be read by what the search index has of it, and goes on after it', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    here.largest = 12
    here.prompt(agent, 'a very long job')
    for (let i = 0; i < 10; i++) here.result(agent, here.call(agent, 'Bash', { command: `step ${i}` }), 'ok')
    here.say(agent, 'All ten steps are done.')
    await open()
    expect((await kept(agent.id)).slice(-1)).toEqual(['agent: All ten steps are done.'])
    here.turn(agent, 'thanks', 'Any time.')
    await until(async () => expect((await kept(agent.id)).slice(-3)).toEqual(['agent: All ten steps are done.', 'person: thanks', 'agent: Any time.']))
    expect(logs).toEqual([])
  })

  it('opens the line again when the daemon goes, and misses nothing', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    await open()
    here.turnOff()
    here.prompt(agent, 'two')
    here.say(agent, 'second')
    here.isOn = true
    await until(async () => expect(await kept(agent.id)).toEqual(['person: one', 'agent: first', 'person: two', 'agent: second']))
    expect(logs).toEqual(['[chief] listen: this computer is out of reach · AgentClientError DISCONNECTED'])
  })

  it('looks again after a look that was due while the line was down', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    await open()
    // Each push has a look soon after, and one more once it is quiet; the daemon goes before that.
    here.push(agent, 'agent_activity')
    here.turnOff()
    await new Promise((done) => { setTimeout(done, 30) })
    here.isOn = true
    here.turn(agent, 'two', 'second')
    await until(() => expect(there(agent)).toEqual(['person: one', 'agent: first', 'person: two', 'agent: second']))
  })

  it('opens the line again when it fell while it was being set up, behind the reads of slow computers', async () => {
    const agent = here.agent('api'), slow = Array.from({ length: 8 }, (_, i) => other.agent(`a${i}`))
    for (const one of slow) other.turn(one, 'one', 'first')
    here.turn(agent, 'one', 'first')
    await open()
    await until(() => { for (const one of [agent, ...slow]) expect(there(one)).toHaveLength(2) })
    let release = (): void => {}
    other.gate = new Promise((done) => { release = done })
    for (const one of slow) other.turn(one, 'two', 'second')
    await until(() => expect(other.running).toBe(8))
    here.turn(agent, 'two', 'second')
    for (let i = 0; i < 2; i++) {
      await until(() => expect(here.lines.size).toBeGreaterThan(0))
      await new Promise((done) => { setTimeout(done, 10) })
      here.drop()
    }
    await new Promise((done) => { setTimeout(done, 60) })
    release()
    here.turn(agent, 'three', 'third')
    await until(() => expect(there(agent)).toEqual(['person: one', 'agent: first', 'person: two', 'agent: second', 'person: three', 'agent: third']))
  })

  it('tells of a failed turn, a limit, and one that was stopped', async () => {
    const agent = here.agent('api')
    here.prompt(agent, 'go')
    here.say(agent, "You've hit your session limit · resets 3pm (Asia/Ho_Chi_Minh)")
    agent.row.lastTurn = 'failed'
    await open()
    expect(await reader!.read(agent.id)).toMatchObject([{ from: 'person' }, { from: 'harness' }])
    expect(reader!.agent(agent.id)).toMatchObject({ state: 'failed' })
    here.stop(agent)
    here.push(agent, 'agent_deleted')
    await until(() => expect(reader!.agent(agent.id)).toMatchObject({ state: 'stopped' }))
  })

  it('forgets an agent the person deleted, its file with it, and not one that is only between two lists', async () => {
    const gone = here.agent('gone'), back = here.agent('back')
    for (const agent of [gone, back]) here.turn(agent, 'hi', 'hello')
    await open()
    here.agents.delete(gone.id)
    here.agents.delete(back.id)
    here.push(gone, 'agent_deleted')
    await until(() => expect(reader!.agent(back.id)).toMatchObject({ state: 'stopped' }))
    here.agents.set(back.id, back)
    await until(() => expect(changes).toContainEqual(expect.objectContaining({ agent: expect.objectContaining({ id: gone.id, state: 'gone' }) })))
    expect(reader!.agents().map(({ id }) => id)).toEqual([back.id])
    expect(() => statSync(join(folder, 'events', 'here', `${gone.id}.jsonl`))).toThrow()
    expect(file('here', back.id)).toHaveLength(2)
  })

  it('keeps an agent in no list whose computer still knows it, as after a restart of the daemon', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    await open()
    here.agents.delete(agent.id)
    here.held.push(agent)
    here.push(agent, 'agent_deleted')
    await until(() => expect(here.asked('session_get').filter(({ sessionId }) => sessionId === agent.id).length).toBeGreaterThan(1))
    expect(reader!.agent(agent.id)).toMatchObject({ state: 'stopped' })
    here.held = []
    here.agents.set(agent.id, agent)
    here.turn(agent, 'two', 'second')
    rosterChanged()
    await until(async () => expect(await kept(agent.id)).toEqual(['person: one', 'agent: first', 'person: two', 'agent: second']))
  })

  it('does not ask again and again for a conversation that cannot be read, and reads it once it moves and can', async () => {
    const good = here.agent('good'), agent = here.agent('bad')
    here.turn(good, 'hi', 'hello')
    here.turn(agent, 'one', 'first')
    here.broken.add(agent.id)
    deps.pace = { ...FAST, retry: 1 }
    await open()
    const tries = (): number => here.asked('session_get').filter(({ sessionId }) => sessionId === agent.sessionId).length
    await until(() => expect(tries()).toBe(6))
    for (let i = 0; i < 5; i++) { here.turn(good, `${i}`, 'ok'); await new Promise((done) => { setTimeout(done, 15) }) }
    expect(tries()).toBe(6)
    expect(logs).toEqual(['[chief] listen: a conversation was not read · AgentClientError ENGINE_TRANSCRIPT_REFUSED'])
    here.broken.clear()
    here.turn(agent, 'two', 'second')
    await until(async () => expect(await kept(agent.id)).toEqual(expect.arrayContaining(['person: two', 'agent: second'])))
  })

  it('goes on by the words where an engine wrote its history anew', async () => {
    const agent = here.agent('api')
    for (let i = 0; i < 5; i++) here.turn(agent, `ask ${i}`, `answer ${i}`)
    await open()
    await until(async () => expect(await kept(agent.id)).toHaveLength(10))
    // The same words under other names, as a conversation that is moved has them.
    agent.lines = agent.lines.map((line) => JSON.stringify({ ...JSON.parse(line), uuid: `moved-${JSON.parse(line).uuid}` }))
    here.turn(agent, 'ask 5', 'answer 5')
    await until(async () => expect((await kept(agent.id)).slice(-2)).toEqual(['person: ask 5', 'agent: answer 5']))
    expect(await kept(agent.id)).toHaveLength(12)
  })

  it('writes nothing once it is closed, whatever was being read', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    await open()
    let release = (): void => {}
    here.gate = new Promise((done) => { release = done })
    here.turn(agent, 'two', 'second')
    await until(() => expect(here.running).toBe(1))
    await reader!.close()
    const before = file('here', agent.id)
    release()
    await new Promise((done) => { setTimeout(done, 30) })
    expect(file('here', agent.id)).toEqual(before)
  })

  it('opens with what it has when this computer does not answer', async () => {
    here.isOn = false
    await open()
    expect(reader!.agents()).toEqual([])
    expect(reader!.machines()[0]).toMatchObject({ reachable: false })
  })

  it('keeps following when a follower throws', async () => {
    const agent = here.agent('api')
    here.turn(agent, 'one', 'first')
    await open()
    reader!.follow(() => { throw new TypeError('no') })
    here.turn(agent, 'two', 'second')
    await until(() => expect(changes.at(-1)!.messages.at(-1)!.text).toBe('second'))
    expect(logs[0]).toBe('[chief] listen: a change was not taken · TypeError')
  })
})

it('keeps state.json for the others that read it: the computers, and each agent as the parts of Chief share it', async () => {
  const agent = here.agent('api')
  here.turn(agent, 'one', 'first')
  await open()
  await reader!.close()
  const state = JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8'))
  expect(state.machines[0]).toEqual({ id: 'here', name: expect.any(String), reachable: true })
  expect(state.agents[0]).toEqual({ id: agent.id, machine: 'here', machineName: expect.any(String), conversation: expect.any(String), name: 'api', engine: 'Claude Code', engineId: 'claude', folder: '/work/api', state: 'idle', last: 2, answered: 1, person: 1, personAt: expect.any(String), at: expect.any(String) })
  if (process.platform !== 'win32') expect([statSync(folder).mode & 0o777, statSync(join(folder, 'events', 'here')).mode & 0o777, statSync(join(folder, 'state.json')).mode & 0o777, statSync(join(folder, 'events', 'here', `${agent.id}.jsonl`)).mode & 0o777]).toEqual([0o700, 0o700, 0o600, 0o600])
})
