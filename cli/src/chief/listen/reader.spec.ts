// Listen, joined: this computer's agents by their own conversations and a made-up daemon (testing/fakeHarness.ts), the others' by a
// made-up peer (others.ts). What each part does by itself is in its own spec (own/own.spec.ts, own/states.spec.ts, agents.spec.ts).
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepOutside, type OutsideRow } from '../shared/outsideFile.js'
import type { ChiefAgent, ChiefChange, Presence, Reader } from '../types.js'
import type { AccountThere } from './accounts.js'
import { Kept } from './kept.js'
import type { openOthers } from './others.js'
import { harnessAgents } from './own/harness.js'
import { STATES_PACE } from './own/states.js'
import { openStores } from './own/stores.js'
import { createReader, type ReaderDeps } from './reader.js'
import { leftAlone, remainsIn, watchRoster, watchStopped } from './roster.js'
import { FakeComputer, type FakeAgent } from './testing/fakeHarness.js'
import { KEYS } from './testing/keys.js'
import { outsideId, outsideRow, putOutside } from './testing/outsideRows.js'

let work: string, folder: string, data: string, here: FakeComputer, reader: Reader | null, changes: ChiefChange[], logs: string[], wrote: number, forgotten: string | undefined
let guests: Set<string>
/** What the devices' process has written of the other computers, told of by hand. */
let peer: { name?: string; agents: ChiefAgent[]; machines: Array<{ id: string; name: string; reachable: boolean }>; accounts: Array<{ machine: string; accounts: AccountThere[] }>; lines: unknown[]; isClosed: boolean; tell(change: ChiefChange): void } & Partial<Parameters<typeof openOthers>[0]>

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'chief-listen-'))
  folder = join(work, 'chief')
  data = join(work, 'data')
  mkdirSync(folder)
  mkdirSync(join(data, 'stopped-agents'), { recursive: true })
  here = new FakeComputer('here')
  here.now = Date.now() - 3 * 3_600_000
  reader = null
  changes = []
  logs = []
  wrote = 0
  forgotten = undefined
  guests = new Set()
  peer = { agents: [], machines: [], accounts: [], lines: [], isClosed: false, tell: () => {} }
  register()
})
afterEach(async () => {
  await reader?.close()
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  expect(logs.filter((line) => /shed|door|here-|chief-listen-|[\\/]/.test(line))).toEqual([])
})

const path = (agent: FakeAgent): string => join(work, `${agent.sessionId}.jsonl`)
/** The registry as the daemon writes it, and each conversation in its file. */
function register(): void {
  const next = join(data, 'registry.json.next')
  writeFileSync(next, JSON.stringify([...here.agents.values()].map((agent) => ({ agentId: agent.id, engine: 'claude', sessionId: agent.sessionId, transcriptPath: path(agent), ...(guests.has(agent.id) && { guest: 'someone' }) }))))
  renameSync(next, join(data, 'registry.json'))
}
const saved = new Map<FakeAgent, number>()
/** What it wrote since goes into its file. */
function save(agent: FakeAgent): void {
  const lines = agent.lines.slice(saved.get(agent) ?? 0)
  saved.set(agent, agent.lines.length)
  appendFileSync(path(agent), lines.map((line) => `${line}\n`).join(''))
}
function agent(name: string, ...turns: Array<[ask: string, answer: string]>): FakeAgent {
  const one = here.agent(name)
  for (const [ask, answer] of turns) here.turn(one, ask, answer)
  save(one)
  register()
  return one
}
/** A turn as it goes: the words in the file before the daemon says that it ended. */
async function turn(one: FakeAgent, ask: string, answer: string): Promise<void> {
  here.prompt(one, ask)
  save(one)
  here.push(one, 'agent_activity', { state: 'working' })
  await until(() => expect(reader!.agent(one.id)!.state).toBe('working'))
  here.say(one, answer)
  save(one)
  here.push(one, 'turn_ended', { state: 'idle' })
}
async function open(more: Partial<Parameters<typeof createReader>[0]> = {}, deps: Partial<ReaderDeps> = {}): Promise<Reader> {
  reader = await createReader({ folder, log: (line) => { logs.push(line) }, forgotten: () => forgotten, wrote: () => { wrote++ }, ...more }, {
    where: { dataDir: data, machineId: 'here' },
    open: (asked) => here.open(asked),
    source: harnessAgents(data),
    stores: openStores,
    roster: (changed) => watchRoster(data, changed),
    remains: (after) => remainsIn(data, after),
    leftAlone: (id) => leftAlone(data, id),
    gone: (heard) => watchStopped(data, heard),
    starterOf: () => undefined,
    others: (options) => {
      Object.assign(peer, options)
      return {
        name: () => peer.name, agents: () => peer.agents, machines: () => peer.machines, accounts: () => peer.accounts, runs: (id) => (peer.agents.some((one) => one.id === id) ? 3 : null),
        follow: (told) => { peer.tell = told; return () => { peer.tell = () => {} } }, line: (line) => { peer.lines.push(line) }, close: () => { peer.isClosed = true },
      }
    },
    now: Date.now,
    pace: { ...STATES_PACE, retry: 20, most: 100, gone: 100 },
    ...deps,
  })
  reader.follow((change) => { changes.push(change) })
  return reader
}
const until = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { timeout: 15_000, interval: 10 })
const kept = async (id: string): Promise<string[]> => (await reader!.read(id, { limit: 1_000 })).map(({ from, text }) => `${from}: ${text}`)
const told = (id: string): unknown[] => changes.filter((change) => change.agent.id === id).map(({ agent: { state }, messages, ended }) => [state, messages.map(({ text }) => text), ended])
/** An agent of another computer's, with [said] in its file as the devices' process writes it. */
function theirs(id: string, more: Partial<ChiefAgent> = {}, ...said: string[]): ChiefAgent {
  new Kept(folder).append('other', id, said.map((text) => ({ at: new Date().toISOString(), from: 'agent', text })))
  return { id, machine: 'other', machineName: 'Laptop', name: 'pond', engine: 'Codex', folder: 'garden', state: 'idle', last: said.length, answered: 0, person: 0, personAt: '', at: new Date().toISOString(), ...more }
}

describe('this computer', () => {
  it('knows its agents and their last day as it opens, and hears a turn as it is written, its end last', async () => {
    const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
    await open()
    expect(reader!.agents()).toMatchObject([{ id: shed.id, name: 'shed', engine: 'Claude Code', engineId: 'claude', state: 'idle', last: expect.any(Number) }])
    expect(await kept(shed.id)).toEqual(['person: Paint the shed.', 'agent: It is blue now.'])
    expect(changes).toEqual([])
    await turn(shed, 'And the door?', 'The door too.')
    await until(() => expect(told(shed.id).at(-1)).toEqual(['idle', [], true]))
    expect(told(shed.id).flatMap((one) => (one as [string, string[]])[1])).toEqual(['And the door?', 'The door too.'])
    const { last, person, answered } = reader!.agent(shed.id)!
    expect([person, answered]).toEqual([last - 1, last - 1])
    expect(wrote).toBeGreaterThan(0)
  })

  it('has an agent that is new, with all it said before the daemon told of it', async () => {
    await open()
    const door = agent('door', ['Oil the door.', 'Oiled.'])
    await until(() => expect(told(door.id).flatMap((one) => (one as [string, string[]])[1])).toEqual(['Oil the door.', 'Oiled.']))
  })

  it('goes on after a restart where it was, with numbers that go on and nothing twice', async () => {
    const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
    await open()
    const { last, personAt } = reader!.agent(shed.id)!
    await reader!.close()
    here.turn(shed, 'And the door?', 'The door too.')
    save(shed)
    changes = []
    await open()
    expect(await kept(shed.id)).toEqual(['person: Paint the shed.', 'agent: It is blue now.', 'person: And the door?', 'agent: The door too.'])
    expect(reader!.agent(shed.id)!.last).toBeGreaterThan(last)
    expect(reader!.agent(shed.id)!.personAt > personAt).toBe(true)
  })

  it('says of none that was at work that it is done, as Harness and Listen start again', async () => {
    const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
    shed.row.activity = { state: 'working', epoch: 'run-1' }
    await open()
    expect(reader!.agent(shed.id)!.state).toBe('working')
    await reader!.close()
    here.say(shed, 'The first wall is dry.')
    save(shed)
    // As the daemon has it until it has read its conversation.
    shed.row.activity = { state: 'idle', epoch: 'run-2' }
    changes = []
    await open()
    await until(async () => expect((await kept(shed.id)).at(-1)).toBe('agent: The first wall is dry.'))
    expect(reader!.agent(shed.id)!.state).toBe('working')
    here.push(shed, 'agent_activity', { state: 'working' })
    here.say(shed, 'The second too.')
    save(shed)
    await until(async () => expect((await kept(shed.id)).at(-1)).toBe('agent: The second too.'))
    expect(changes.filter(({ ended }) => ended)).toEqual([])
    here.push(shed, 'turn_ended', { state: 'idle' })
    await until(() => expect(changes.filter(({ ended }) => ended).map(({ agent: its }) => its.state)).toEqual(['idle']))
  })

  it('goes on after the words a Chief of before kept', async () => {
    const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
    const at = JSON.parse(shed.lines[0]!).timestamp
    new Kept(folder).append('here', shed.id, [{ at, from: 'person', text: 'Paint the shed.' }, { at: JSON.parse(shed.lines[1]!).timestamp, from: 'agent', text: 'It is blue now.' }], 40)
    await open()
    await turn(shed, 'And the door?', 'The door too.')
    await until(async () => expect(await kept(shed.id)).toEqual(['person: Paint the shed.', 'agent: It is blue now.', 'person: And the door?', 'agent: The door too.']))
    expect(reader!.agent(shed.id)!.last).toBeGreaterThan(42)
  })

  it('has nothing of what was said before the person had everything forgotten', async () => {
    const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
    forgotten = new Date().toISOString()
    await open()
    expect(await kept(shed.id)).toEqual([])
  })

  it('leaves a guest\'s agents out', async () => {
    guests.add('here-shed')
    agent('shed', ['Paint the shed.', 'It is blue now.'])
    await open()
    expect(reader!.agents()).toEqual([])
    expect(new Kept(folder).files()).toEqual([])
  })

  it('takes an agent that was deleted away, with its words', async () => {
    const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
    await open()
    here.agents.delete(shed.id)
    register()
    here.push(shed, 'agent_deleted')
    await until(() => expect(changes.at(-1)).toMatchObject({ agent: { id: shed.id, state: 'gone' }, messages: [], ended: false }))
    expect([reader!.agents(), await kept(shed.id)]).toEqual([[], []])
  })

  it('hears a cloud agent by what its service writes here', async () => {
    const cloud = join(data, 'cloud'), says = (from: string, text: string): string => `${JSON.stringify({ id: text, from, text, at: new Date().toISOString() })}\n`
    mkdirSync(cloud)
    writeFileSync(join(cloud, 'cloud_pond.jsonl'), says('person', 'Fill the pond.') + says('agent', 'It is full.'))
    writeFileSync(join(cloud, 'harnesses.json'), JSON.stringify({ harnesses: [{ harness: { agentId: 'cloud_pond', state: 'idle' } }] }))
    here.agents.set('cloud_pond', { id: 'cloud_pond', sessionId: '', lines: [], row: { id: 'cloud_pond', name: 'pond', engine: 'cursor-cloud', location: 'cloud', status: 'active', activity: { state: 'idle' }, updatedAt: new Date().toISOString() } })
    await open()
    await until(async () => expect(await kept('cloud_pond')).toEqual(['person: Fill the pond.', 'agent: It is full.']))
    appendFileSync(join(cloud, 'cloud_pond.jsonl'), says('agent', 'And clean.'))
    await until(() => expect(told('cloud_pond').flatMap((one) => (one as [string, string[]])[1])).toContain('And clean.'))
  })

  it('opens with what it has where the daemon does not answer, and has the words all the same', async () => {
    const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
    await open()
    await reader!.close()
    here.isOn = false
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const opening = open()
      await vi.advanceTimersByTimeAsync(20_000)
      await opening
    } finally { vi.useRealTimers() }
    expect(reader!.agent(shed.id)).toMatchObject({ name: 'shed', last: expect.any(Number) })
    expect(reader!.machines()).toEqual([{ id: 'here', name: 'This computer', reachable: false }])
  })
})

describe('another computer', () => {
  it('has its agents, their words and its accounts from its own Listen, and is told of beside this one', async () => {
    const pond = theirs('other-pond', {}, 'The pond is full.')
    peer = { ...peer, name: 'Desk', agents: [pond], machines: [{ id: 'other', name: 'Laptop', reachable: true }], accounts: [{ machine: 'Laptop', accounts: [{ name: 'Work', engine: 'Codex', limits: [] }] }] }
    here.accounts = { labels: true, engines: [{ engine: 'claude', accounts: [{ label: 'Home', state: 'ready', readAt: Date.now() }] }] }
    const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
    await open()
    expect(reader!.agents().map(({ id, machineName }) => [id, machineName])).toEqual([[shed.id, 'Desk'], ['other-pond', 'Laptop']])
    expect(reader!.machines()).toEqual([{ id: 'here', name: 'Desk', reachable: true }, { id: 'other', name: 'Laptop', reachable: true }])
    expect(await kept('other-pond')).toEqual(['agent: The pond is full.'])
    expect((await reader!.search('pond')).map(({ agent: { id }, message }) => [id, message.text])).toEqual([['other-pond', 'The pond is full.']])
    await until(() => expect(reader!.accounts().map(({ name, machines }) => [name, machines])).toEqual([['Home', ['Desk']], ['Work', ['Laptop']]]))
    peer.tell({ agent: pond, messages: [], ended: true })
    expect(changes.at(-1)).toEqual({ agent: pond, messages: [], ended: true })
    reader!.line({ words: 'other', tookBack: [1] })
    expect(peer.lines).toEqual([{ words: 'other', tookBack: [1] }])
    expect([await reader!.runs(shed.id), await reader!.runs('other-pond'), await reader!.runs('nobody')]).toEqual([0, 3, null])
    await reader!.close()
    expect(peer.isClosed).toBe(true)
  })

  it('has this computer\'s name once it is told', async () => {
    const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
    await open()
    expect(reader!.agent(shed.id)!.machineName).toBe('This computer')
    peer.name = 'Desk'
    peer.moved!()
    expect([reader!.agent(shed.id)!.machineName, reader!.machines()[0]!.name]).toEqual(['Desk', 'Desk'])
  })

  it('is not asked for where this Listen runs alone', async () => {
    const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
    const desk = vi.fn(() => () => {})
    await open({ isAlone: true }, { desk, others: () => { throw new Error('it was opened') } })
    expect(desk).not.toHaveBeenCalled()
    expect(reader!.agents().map(({ id }) => id)).toEqual([shed.id])
    const { rows } = JSON.parse(readFileSync(join(folder, 'states.json'), 'utf8'))
    expect(rows).toMatchObject([{ id: shed.id, state: 'idle' }])
  })
})

describe('whether the person is there', () => {
  it('hears another computer’s words without waking the Pro until its own desk is touched', async () => {
    const now = Date.now(), touched = vi.fn(), closed = vi.fn()
    const pond = theirs('other-pond', { personAt: new Date(now - 3_600_000).toISOString() })
    peer.agents = [pond]
    const desk = vi.fn<NonNullable<ReaderDeps['desk']>>(({ touched }) => {
      touched(now - 3_600_000)
      return closed
    })
    const listen = await open({}, { desk, now: () => now })
    const stop = listen.followDesk!(touched)
    const personAt = new Date(now).toISOString()
    peer.agents = [{ ...pond, personAt }]
    peer.tell({ agent: peer.agents[0]!, messages: [], ended: false })
    expect(listen.presence()).toMatchObject({ there: false, lastWord: personAt, deskAt: pond.personAt })
    expect(touched).not.toHaveBeenCalled()
    const local = desk.mock.calls[0]![0]
    local.touched(now)
    expect(listen.presence()).toMatchObject({ there: true, deskAt: personAt })
    expect(touched).toHaveBeenCalledOnce()
    stop()
    await listen.close()
    expect(closed).toHaveBeenCalledOnce()
  })

  it('tells how busy they are as its own desk does, until nobody asks any more', async () => {
    const did = vi.fn(), desk = vi.fn<NonNullable<ReaderDeps['desk']>>(() => () => {}), listen = await open({}, { desk })
    const stop = listen.followHands!(did), one = { touched: 2, worked: 1, keys: 3, mouse: 0 }
    desk.mock.calls[0]![0].hands(one)
    stop()
    desk.mock.calls[0]![0].hands(one)
    expect(did.mock.calls).toEqual([[one]])
  })

  it('is by what they write on any computer, what they do on their Pro and the lock, and outlives a restart', async () => {
    const presences: Presence[] = [], ago = new Date(Date.now() - 3_600_000).toISOString(), pond = theirs('other-pond', { personAt: ago }, 'The pond is full.')
    peer.agents = [pond]
    await open()
    reader!.followPresence((presence) => { presences.push(presence) })
    const personAt = new Date().toISOString()
    peer.agents = [{ ...pond, personAt }]
    peer.tell({ agent: peer.agents[0]!, messages: [], ended: false })
    expect(presences).toMatchObject([{ there: true, lastWord: personAt }])
    // It was a program's.
    peer.agents = [pond]
    peer.tookBack!(personAt)
    expect(reader!.presence().lastWord).toBe(ago)
    reader!.line({ seen: true })
    reader!.line({ locked: true })
    expect(presences.at(-1)).toMatchObject({ there: false })
    reader!.line({ locked: false })
    // The microphone opens by itself after what Chief says.
    const { lastWord } = reader!.presence()
    reader!.line({ speaking: true })
    expect(reader!.presence().lastWord).toBe(lastWord)
    // Nor are words that anybody in the room may have said (2027-01-01).
    await new Promise((done) => setTimeout(done, 5))
    reader!.line({ perhaps: { id: 'v1', text: 'Did you see' } })
    reader!.line({ heard: { id: 'v1', text: 'Did you see the game?' } })
    expect(reader!.presence().lastWord).toBe(lastWord)
    reader!.spoke(Date.now())
    const { lastWord: spokeAt } = reader!.presence()
    expect(spokeAt > lastWord).toBe(true)
    await reader!.close()
    await open()
    expect(reader!.presence().lastWord).toBe(spokeAt)
  })
})

it('goes on where one that follows fails', async () => {
  const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
  await open()
  reader!.follow(() => { throw new Error('made up') })
  await turn(shed, 'And the door?', 'The door too.')
  await until(() => expect(told(shed.id).at(-1)).toEqual(['idle', [], true]))
  expect(logs.some((line) => line.startsWith('[chief] listen: a change was not taken'))).toBe(true)
})

it('keeps state.json for whoever looks at Chief, for this person alone', async () => {
  const shed = agent('shed', ['Paint the shed.', 'It is blue now.'])
  await open()
  await reader!.close()
  const state = JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8'))
  expect(state.machines).toEqual([{ id: 'here', name: 'This computer', reachable: true }])
  expect(state.agents).toMatchObject([{ id: shed.id, machine: 'here', name: 'shed', state: 'idle' }])
  if (process.platform !== 'win32') expect([folder, join(folder, 'events', 'here'), join(folder, 'state.json'), join(folder, 'events', 'here', `${shed.id}.jsonl`)].map((one) => statSync(one).mode & 0o777)).toEqual([0o700, 0o700, 0o600, 0o600])
})

it('has no key of any form in a file, in what it tells or in what it gives, wherever in its agent it stood', async () => {
  const all = KEYS.map(([, key]) => key), [first, ...rest] = all, shed = agent('shed', ...rest.map((key): [string, string] => [`Use ${key} for the shed.`, `I used KEY=${key} there.`]))
  const pond = agent('pond', ['Fill it.', 'It is full.'])
  // An engine names an agent by how its first prompt begins.
  pond.row.name = `Use ${first}`
  pond.row.project = { cwd: join(work, `pond-${first}`) }
  await open()
  let asked: string | undefined
  for (const [i, key] of all.entries()) {
    here.questions.set(shed.id, { requestId: `q${i}`, questions: [{ key: 'go', q: `Is ${key} the one?`, options: [`Take ${key}`, 'No'] }] })
    here.push(shed, 'commander_question', { requestId: `q${i}` })
    await until(() => expect(reader!.agent(shed.id)!.question?.id).not.toBe(asked))
    asked = reader!.agent(shed.id)!.question!.id
    here.prompt(shed, `And ${key}?`)
    here.call(shed, 'Bash', { command: `curl -H 'X: ${key}' https://shed.example` })
    here.say(shed, `"${key}" was refused.`)
    save(shed)
  }
  here.say(shed, 'That was the last one.')
  save(shed)
  await until(async () => expect((await kept(shed.id)).at(-1)).toBe('agent: That was the last one.'))
  await until(() => expect(reader!.agent(pond.id)).toBeDefined())
  const given = [reader!.agents(), await reader!.read(shed.id, { limit: 1_000 }), await reader!.search('the one'), changes]
  expect(changes.filter(({ agent: { question } }) => question).length).toBeGreaterThanOrEqual(all.length)
  await reader!.close()
  const files = (readdirSync(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
  expect(files.length).toBeGreaterThan(3)
  const out = [JSON.stringify(given), ...files, ...logs].join('\n')
  expect(out).toContain('[secret]')
  expect(KEYS.filter(([, key]) => out.includes(key.slice(-12))).map(([name]) => name)).toEqual([])
})

it('tells another agent\'s message as its sender and how it begins, a schedule\'s prompt as one line, and neither as the person\'s', async () => {
  const shed = agent('shed', ['Paint the shed.', 'It is blue now.']), long = 'The door is done, and the handle too. '.repeat(40), hourly = `Look at the shed.\n\n${'Say what is new there. '.repeat(20)}`
  await open()
  const { person, personAt } = reader!.agent(shed.id)!
  here.call(shed, 'CronCreate', { cron: '0 * * * *', prompt: hourly })
  here.prompt(shed, `[m0000abc from Door · claude on Desk]\n${long}`)
  here.prompt(shed, hourly)
  save(shed)
  await until(async () => expect(await kept(shed.id)).toHaveLength(4))
  const [message, schedule] = (await reader!.read(shed.id)).slice(-2)
  expect(message).toMatchObject({ from: 'other', cut: true })
  expect(message!.text).toMatch(/^\[m0000abc from Door · claude on Desk\]\s+The door is done/)
  expect(message!.text.length).toBeLessThan(600)
  expect(schedule).toMatchObject({ from: 'other', program: true, cut: true })
  expect(schedule!.text).toMatch(/^Look at the shed\. Say what is new there\./)
  expect(schedule!.text.length).toBeLessThan(210)
  expect(reader!.agent(shed.id)).toMatchObject({ person, personAt })
})

describe('an agent in another app', () => {
  const file = (): string => join(work, 'talk-1.jsonl')
  const outside = (more: Partial<OutsideRow> = {}): void => putOutside(folder, outsideRow(1, { conversation: 'talk-1', path: file(), ...more }))
  const say = (ask: string, answer: string): void => {
    const app = new FakeComputer('app'), one = app.agent('elsewhere')
    app.now = here.now
    app.turn(one, ask, answer)
    writeFileSync(file(), one.lines.map((line) => `${line}\n`).join(''))
  }

  it('is known with its app and its words, and that they are told of it goes to who has the list', async () => {
    const apps = vi.fn()
    say('Paint the fence.', 'It is green now.')
    outside({ state: 'idle' })
    await open({ readsApps: apps })
    expect(reader!.readsOutside).toBe(true)
    await until(() => expect(reader!.agents()).toMatchObject([{ id: outsideId(1), name: 'shed', app: 'iTerm', state: 'idle' }]))
    await until(async () => expect((await kept(outsideId(1))).at(-1)).toBe('agent: It is green now.'))
    expect(apps).not.toHaveBeenCalled()
    reader!.readOutside!()
    expect(apps).toHaveBeenCalledOnce()
    outside({ app: 'Ghostty', state: 'working' })
    await until(() => expect(reader!.agent(outsideId(1))).toMatchObject({ app: 'Ghostty', state: 'working' }))
  })

  it('with a long day behind it is not read while they talk, until they speak of it: what is asked of it then waits for that', async () => {
    say('Paint the fence.', 'It is green now.')
    const lines = readFileSync(file(), 'utf8')
    writeFileSync(file(), `${JSON.stringify({ type: 'progress', text: 'x'.repeat(300_000) })}\n${lines}`)
    await open()
    reader!.line({ touch: 'talk' })
    outside({ state: 'idle' })
    await until(() => expect(reader!.agent(outsideId(1))).toBeDefined())
    expect(await kept(outsideId(1))).toEqual([])
    reader!.asksAbout!([outsideId(1)])
    expect((await kept(outsideId(1))).at(-1)).toBe('agent: It is green now.')
  })

  it('with a long day behind it is read once their talk is over', async () => {
    say('Paint the fence.', 'It is green now.')
    writeFileSync(file(), `${JSON.stringify({ type: 'progress', text: 'x'.repeat(300_000) })}\n${readFileSync(file(), 'utf8')}`)
    await open()
    reader!.line({ speaks: { id: 1, voice: 0, began: 0 } })
    outside({ state: 'idle' })
    await until(() => expect(reader!.agent(outsideId(1))).toBeDefined())
    expect(await kept(outsideId(1))).toEqual([])
    reader!.line({ over: 'silence' })
    await until(async () => expect((await kept(outsideId(1))).at(-1)).toBe('agent: It is green now.'))
  })

  it('has no key of any form in a file, in what it tells or in what it gives, wherever in its agent it stood', async () => {
    const app = new FakeComputer('app'), keeper = keepOutside({ folder, log: (line) => { logs.push(line) } })
    app.now = here.now
    keeper.tell(KEYS.map(([, key], i) => {
      const one = app.agent(`elsewhere-${i}`), path = join(work, `talk-${i}.jsonl`)
      app.turn(one, `Use ${key} for the fence.`, `I used KEY=${key} there.`)
      app.call(one, 'AskUserQuestion', { questions: [{ question: `Is ${key} the one?`, options: [{ label: `Take ${key}` }, { label: 'No' }] }] })
      writeFileSync(path, one.lines.map((line) => `${line}\n`).join(''))
      return outsideRow(i + 1, { conversation: `talk-${i}`, path, name: `Use ${key}`, folder: key.includes('/') ? 'fence' : `fence ${key}`, state: 'asking', question: { id: `q${i}`, kind: 'question' } })
    }))
    await keeper.close()
    await open()
    for (const i of KEYS.keys()) {
      await until(() => expect(reader!.agent(outsideId(i + 1))?.question).toMatchObject({ text: expect.stringContaining('the one?'), options: [expect.stringContaining('Take'), 'No'] }))
      await until(async () => expect((await kept(outsideId(i + 1))).length).toBeGreaterThanOrEqual(2))
    }
    const given = [reader!.agents(), await Promise.all([...KEYS.keys()].map((i) => reader!.read(outsideId(i + 1)))), await reader!.search('the one'), changes]
    await reader!.close()
    const files = (readdirSync(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
    const out = [JSON.stringify(given), ...files, ...logs].join('\n')
    expect(out).toContain('[secret]')
    expect(KEYS.filter(([, key]) => out.includes(key.slice(-12))).map(([name]) => name)).toEqual([])
  })
})
