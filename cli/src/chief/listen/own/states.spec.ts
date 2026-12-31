// How this computer's agents stand (states.ts), over a made-up daemon (testing/fakeHarness.ts): by what it pushes, with its
// list asked for no more than that needs, and a state told only once the words before it are.
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OPENCLAW_STATES } from '../../../engines/openclaw/contract.js'
import { LEAVE, type AgentRow } from '../../shared/words.js'
import { observedAgentId } from '../../../cable/hosts/observed.js'
import { FakeComputer, type FakeAgent } from '../testing/fakeHarness.js'
import { openOwn, type Added, type Own, type OwnNews, type OwnStanding, type Stands } from './own.js'
import { openStates, type States, type StatesNews, type StatesOptions } from './states.js'

const NOW = Date.parse('2026-12-30T09:00:00.000Z'), MINUTE = 60_000, HOUR = 60 * MINUTE
let computer: FakeComputer, states: States | undefined, news: StatesNews[], logged: string[]
/** What the registry says, and Own in the place of the real one. */
let registry: { guests: Set<string>; unknown: Set<string>; clouds: Set<string>; changed: () => void }
/** The agents the daemon's own files have, running or not; null where one of those can't be read. */
let remains: Set<string> | null
/** Those of registries that were set aside, and when. */
/** Of each agent whose conversation others had before it, those; which of them are set aside with nobody else who has the one it had, and
 *  who had that one last. */
let before: Record<string, string[]>, alone: Set<string>, last: Record<string, string>
let broken: { at: number; ids: Set<string> | null } | undefined
/** The record of an agent that had stopped leaves the daemon's folder. */
let recordGone: (agent: string) => void
let own: { kept: string[]; standing: Map<string, OwnStanding>; reads: Array<{ agent: string; how: Stands }>; until?: Promise<void>; forgot: string[]; canForget: boolean; added: Array<Added & { agent: string }>; canAdd: boolean; tell(agent: string, more?: Partial<OwnNews>): void }

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  computer = new FakeComputer('computer-1')
  computer.now = NOW - HOUR
  states = undefined
  news = []
  logged = []
  registry = { guests: new Set(), unknown: new Set(), clouds: new Set(), changed: () => {} }
  remains = new Set()
  broken = undefined
  before = {}
  alone = new Set()
  last = {}
  recordGone = () => {}
  own = { kept: [], standing: new Map(), reads: [], forgot: [], canForget: true, added: [], canAdd: true, tell: () => {} }
})
afterEach(() => {
  states?.close()
  // Nothing is left that would run.
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
  // No path, id, name, word or command in any line, whatever went wrong.
  expect(logged.filter((line) => /\bshed|door|garden|computer-1|made-up|colour|rm |s-comp|[\\/]/i.test(line))).toEqual([])
})

const pass = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
async function start(more: Partial<StatesOptions> = {}): Promise<void> {
  states = openStates({
    open: (asked) => computer.open(asked),
    own: {
      follow: (told) => { own.tell = (agent, more) => told({ agent, messages: [], ...more } satisfies OwnNews); return () => { own.tell = () => {} } },
      standing: (agent) => own.standing.get(agent),
      stands: async (agent, how) => { own.reads.push({ agent, how }); await own.until },
      add: (agent, lines) => { if (own.canAdd) own.added.push(...lines.map((one) => ({ agent, ...one }))); return own.canAdd },
      forget: (agent) => { if (!own.canForget) throw new Error('held: SECRET'); own.forgot.push(agent); own.kept = own.kept.filter((one) => one !== agent) },
      kept: () => own.kept,
      before: (agent) => before[agent] ?? [], hadLast: ({ session }) => last[session],
    },
    leftAlone: (agent) => (alone.has(agent) ? { engine: 'claude', session: `of ${agent}` } : null), remains: (after = -Infinity) => (!broken || broken.at < after ? remains : remains && broken.ids && new Set([...remains, ...broken.ids])), gone: (heard) => { recordGone = heard; return () => { recordGone = () => {} } },
    roster: (changed) => { registry.changed = changed; return { knows: (agent) => !registry.unknown.has(agent), isGuest: (agent) => registry.guests.has(agent), clouds: () => registry.clouds, close: () => {} } },
    starterOf: () => undefined, ownFolder: '/made-up/chief', log: (line) => { logged.push(line) }, now: Date.now, ...more,
  })
  states.follow((one) => news.push(one))
  if (vi.isFakeTimers()) await pass()
}
const row = (agent: FakeAgent): AgentRow | undefined => states!.rows().find(({ id }) => id === agent.id)
const lists = (): number => computer.asked('agents_list').length
/** All that was asked of the daemon but the accounts, which have their own pace. */
const asks = (): number => computer.requests.filter(({ type }) => type !== 'accounts_list').length
/** What the agent's row says is another, and that is pushed as the daemon pushes it. */
const stand = (agent: FakeAgent, state: string): void => { agent.row.activity = { state }; computer.push(agent, 'agent_activity', { state }) }
const end = (agent: FakeAgent, more: Record<string, unknown> = {}): void => { Object.assign(agent.row, { activity: { state: 'idle' } }, more); computer.push(agent, 'turn_ended', { state: 'idle' }) }
/** The states told of an agent, in their order. */
const told = (agent: FakeAgent): string[] => news.flatMap((one) => ('row' in one && one.row.id === agent.id ? [one.row.state] : []))
/** A question on an agent's screen: its words are said as a line opens, and only that it is there is pushed. */
const askOnScreen = (agent: FakeAgent, requestId: string, payload: Record<string, unknown>): void => {
  computer.questions.set(agent.id, { requestId, ...payload })
  computer.push(agent, 'commander_question', { requestId })
}
const closeOnScreen = (agent: FakeAgent, requestId: string): void => { computer.questions.delete(agent.id); computer.push(agent, 'commander_question_close', { requestId }) }
const COLOUR = { questions: [{ key: 'colour', q: 'Which colour?', options: ['Red', 'Blue'] }] }
const PERMISSION = { questions: [{ key: 'go', q: 'rm -rf ./made-up', options: ['Yes', 'No'] }], permission: { dialog: 'bash', resolution: 'desktop', command: 'rm -rf ./made-up', whole: true } }

describe('a row', () => {
  it('has what the others may know of an agent, and since when it stands so', async () => {
    const key = ['sk-', 'ant-api03-', 'Zq7Lm2Xv9Rt4Bn6Wk1Pc8Yd3Hf5Gj0Sa'].join('')
    const first = computer.agent('shed'), agent = computer.agent('door', { name: `Door ${key}`, project: { cwd: '/made-up/garden/trees/oak', root: '/made-up/garden', worktree: true }, parentAgentId: first.id, startedBy: 'agent' })
    await start()
    expect(row(first)).toEqual({ id: first.id, name: 'shed', engine: 'Claude Code', engineId: 'claude', folder: 'shed', state: 'idle', at: new Date(NOW - HOUR).toISOString(), conversation: first.sessionId })
    expect(row(agent)).toMatchObject({ folder: 'garden', startedBy: 'shed' })
    expect(JSON.stringify(states!.rows())).not.toContain(key)
    await pass(MINUTE)
    stand(first, 'working')
    await pass()
    expect(row(first)).toMatchObject({ state: 'working', at: new Date(NOW + MINUTE).toISOString() })
  })

  it('is another at once by the event alone, with no list asked', async () => {
    const agent = computer.agent('shed')
    await start()
    const before = lists()
    for (const state of ['working', 'unknown', 'idle', 'working']) { stand(agent, state); await pass() }
    // Unknown is a turn that is open and says nothing.
    expect(told(agent)).toEqual(['idle', 'working', 'idle', 'working'])
    await pass(10 * MINUTE)
    expect(lists()).toBe(before)
  })

  it('says of a turn that ended whether it failed, by one list, also of two that end together', async () => {
    const [shed, door] = [computer.agent('shed'), computer.agent('door')]
    await start()
    for (const agent of [shed, door]) stand(agent, 'working')
    await pass(1_000)
    const before = lists()
    end(shed, { lastTurn: 'failed' })
    end(door)
    await pass(200)
    expect(lists()).toBe(before + 1)
    expect([row(shed)!.state, row(door)!.state]).toEqual(['failed', 'idle'])
    // Its next turn has not.
    delete shed.row.lastTurn
    stand(shed, 'working')
    stand(shed, 'idle')
    await pass()
    expect(row(shed)!.state).toBe('idle')
  })

  it('is never done of a turn that failed, though the list was asked for just before', async () => {
    const [shed, door] = [computer.agent('shed', { activity: { state: 'working' } }), computer.agent('door', { activity: { state: 'working' } })]
    for (let i = 0; i < 100; i++) computer.agent(`a${i}`)
    await start()
    const before = lists()
    registry.changed()
    end(shed, { lastTurn: 'failed' })
    await pass(100)
    end(door, { lastTurn: 'failed' })
    await pass(600)
    expect([told(shed), told(door), lists()]).toEqual([['working', 'failed'], ['working', 'failed'], before + 1])
    // What nobody waits for keeps its pace.
    registry.changed()
    await pass(9_000)
    expect(lists()).toBe(before + 1)
  })

  it('is done after 1 s where nobody says how its turn went, and at once at work again', async () => {
    const [shed, door] = [computer.agent('shed', { activity: { state: 'working' } }), computer.agent('door', { activity: { state: 'working' } })], { answer } = computer
    await start()
    computer.answer = async (type, payload) => (type === 'agents_list' ? new Promise(() => {}) : answer.call(computer, type, payload))
    for (const agent of [shed, door]) end(agent)
    await pass(900)
    stand(door, 'working')
    door.row.name = 'Door 2'
    expect([told(shed), told(door)]).toEqual([['working'], ['working']])
    await pass(200)
    expect([told(shed), told(door)]).toEqual([['working', 'idle'], ['working']])
  })

  it('is told no more often for a clock that is set back', async () => {
    const agent = computer.agent('shed')
    await start()
    stand(agent, 'working')
    await pass()
    const before = news.length
    vi.setSystemTime(NOW - 2 * HOUR)
    for (let i = 0; i < 3; i++) { own.tell(agent.id); registry.changed(); await pass(1_000) }
    expect(news).toHaveLength(before)
  })

  it('has the commands a turn left, looked for 3 s after it and each minute while there are some', async () => {
    const agent = computer.agent('shed')
    await start()
    stand(agent, 'working')
    await pass(1_000)
    end(agent)
    await pass(1_000)
    const before = lists()
    agent.row.background = { count: 2, waits: true }
    await pass(2_100)
    expect([lists(), row(agent)!.background]).toEqual([before + 1, { count: 2, waits: true }])
    expect(await states!.runs(agent.id)).toBe(2)
    const looked = lists()
    await pass(MINUTE + 100)
    expect(lists()).toBe(looked + 1)
    delete agent.row.background
    await pass(MINUTE + 100)
    expect(row(agent)!.background).toBeUndefined()
    const after = lists()
    await pass(10 * MINUTE)
    expect(lists()).toBe(after)
    expect([await states!.runs(agent.id), await states!.runs('nobody')]).toEqual([0, null])
  })

  it('is failed while the agent is held, and stopped once it is', async () => {
    const agent = computer.agent('shed')
    await start()
    Object.assign(agent.row, { launch: { state: 'failed', error: 'NO_ENGINE' } })
    computer.push(agent, 'agent_synced')
    await pass(200)
    expect(row(agent)!.state).toBe('failed')
    computer.stop(agent)
    computer.push(agent, 'agent_synced')
    await pass(500)
    expect(row(agent)!.state).toBe('stopped')
    // It comes back, which the registry tells.
    Object.assign(agent.row, { status: 'active', launch: { state: 'ready' }, activity: { state: 'working' } })
    registry.changed()
    await pass(500)
    expect(row(agent)!.state).toBe('working')
    stand(agent, 'idle')
    await pass()
    expect(row(agent)!.state).toBe('idle')
  })
})

describe('a question', () => {
  it('is the one of its conversation, until that has the answer', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } })
    await start()
    own.standing.set(agent.id, { id: 'q1', asked: { words: 'Which colour?', options: ['Red', 'Blue'], text: 'Which colour?\n- Red\n- Blue' } })
    own.tell(agent.id)
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'q1', text: 'Which colour?', options: ['Red', 'Blue'] } })
    // It says nothing for long, and nothing shows it at work.
    stand(agent, 'unknown')
    stand(agent, 'idle')
    await pass()
    expect(row(agent)!.state).toBe('asking')
    stand(agent, 'working')
    await pass()
    expect(row(agent)!.state).toBe('asking')
    own.standing.delete(agent.id)
    own.tell(agent.id)
    expect(row(agent)!.state).toBe('working')
    expect(row(agent)).not.toHaveProperty('question')
  })

  it('is over with its turn, and there again with the next', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } })
    await start()
    own.standing.set(agent.id, { id: 'q1', asked: { words: 'Which colour?', options: [], text: 'Which colour?' } })
    end(agent)
    await pass(200)
    expect(told(agent)).toEqual(['working', 'idle'])
    computer.push(agent, 'user_message')
    own.standing.set(agent.id, { id: 'q2', asked: { words: 'And which wall?', options: [], text: 'And which wall?' } })
    own.tell(agent.id)
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'q2' } })
  })

  it.each<[string, (agent: FakeAgent) => void]>([
    ['it is closed', (agent) => closeOnScreen(agent, 'r1')],
    ['the agent works again', (agent) => { computer.questions.delete(agent.id); stand(agent, 'working') }],
  ])('is the one on its screen, with its words, until %s', async (_, close) => {
    const agent = computer.agent('shed')
    await start()
    askOnScreen(agent, 'r1', COLOUR)
    await pass()
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'r1', text: 'Which colour?', options: ['Red', 'Blue'] } })
    // Another's end is not its own.
    computer.push(agent, 'commander_question_close', { requestId: 'r0' })
    await pass()
    expect(row(agent)!.state).toBe('asking')
    close(agent)
    await pass()
    expect(row(agent)!.state).not.toBe('asking')
  })

  it('has the words of the last of two that came at once, and of one that was open before', async () => {
    const [shed, door] = [computer.agent('shed'), computer.agent('door')]
    computer.questions.set(door.id, { requestId: 'd1', questions: [], dialog: 'trust', line: 'Trust this folder?' })
    await start()
    expect(row(door)).toMatchObject({ state: 'asking', question: { id: 'd1', text: 'Trust this folder?' } })
    askOnScreen(shed, 'r1', COLOUR)
    computer.questions.delete(shed.id)
    askOnScreen(shed, 'r2', { questions: [{ q: 'And which wall?', options: [] }] })
    await pass()
    expect(row(shed)!.question).toEqual({ id: 'r2', text: 'And which wall?', options: [] })
    expect(row(door)!.state).toBe('asking')
  })

  it('that is closed while its words are read stays closed', async () => {
    const agent = computer.agent('shed')
    await start()
    const { open } = computer
    let go = (): void => {}
    const until = new Promise<void>((done) => { go = done })
    computer.open = async function (asked) { const line = await open.call(this, asked); await until; return line }
    askOnScreen(agent, 'r1', COLOUR)
    await pass()
    closeOnScreen(agent, 'r1')
    go()
    await pass()
    expect(row(agent)!.state).toBe('idle')
  })

  it('is told of once the line is back, though the turn before it had ended', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } })
    await start()
    end(agent)
    await pass(5_000)
    computer.drop()
    own.standing.set(agent.id, { id: 'q1', asked: { words: 'Which colour?', options: [], text: 'Which colour?' } })
    agent.row.activity = { state: 'unknown' }
    await pass(1_100)
    expect(row(agent)!.state).toBe('asking')
  })

  it('is leave to run a command without that command, before any other question', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } })
    await start()
    own.standing.set(agent.id, { id: 'q1', asked: { words: 'Which colour?', options: [], text: 'Which colour?' } })
    askOnScreen(agent, 'p1', PERMISSION)
    await pass()
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'p1', text: LEAVE, options: [], isLeave: true } })
    expect(JSON.stringify([news, states!.rows()])).not.toContain('rm -rf')
  })

  it.each([['Yes', 'Yes, always for rm -rf ./made-up', 'No'], ['Run', 'Skip & tell the agent what to do instead'], ['Deny', 'Allow once']])('is leave too by its choices alone, where the daemon does not say so: %s', async (...options) => {
    const agent = computer.agent('shed')
    await start()
    askOnScreen(agent, 'p1', { questions: [{ key: 'go', q: 'Do you want to proceed?\n$ rm -rf ./made-up', options }] })
    await pass()
    expect(row(agent)!.question).toEqual({ id: 'p1', text: LEAVE, options: [], isLeave: true })
    expect(JSON.stringify([news, own.added])).not.toContain('rm -rf')
    // Not what its conversation asks: that is no command.
    stand(agent, 'working')
    own.standing.set(agent.id, { id: 'q1', asked: { words: 'Paint it?', options: ['Yes', 'No'], text: 'Paint it?\n- Yes\n- No' } })
    askOnScreen(agent, 'r1', { questions: [{ key: 'go', q: 'Paint it?', options: ['Yes', 'No'] }] })
    const before = own.added.length
    await pass()
    expect(row(agent)!.question).toEqual({ id: 'q1', text: 'Paint it?', options: ['Yes', 'No'] })
    expect(own.added).toHaveLength(before)
  })

  it('that was open before and whose words are not told at first has them with a later try', async () => {
    const agent = computer.agent('shed', { activity: { state: 'unknown' } }), { open } = computer
    computer.questions.set(agent.id, { requestId: 'r1', ...COLOUR })
    let opened = 0
    computer.open = function (asked) { opened++; return opened === 1 || opened > 3 ? open.call(this, asked) : Promise.reject(new Error('busy: SECRET')) }
    await start()
    expect(row(agent)!.state).toBe('working')
    await pass(900)
    expect(opened).toBe(2)
    await pass(2_200)
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'r1', text: 'Which colour?' } })
    expect(logged.filter((line) => line.includes('was not read'))).toHaveLength(1)
    await pass(10 * MINUTE)
    expect(opened).toBe(4)
  })

  it('that nobody can read is not to be answered from afar', async () => {
    const agent = computer.agent('shed')
    await start()
    const { open } = computer
    computer.open = async () => { throw new Error('held: SECRET') }
    askOnScreen(agent, 'r1', COLOUR)
    await pass()
    computer.open = open
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'r1', text: 'It waits on you.', options: [], isLeave: true } })
  })

  it('that was open as the line fell stays until another opens, and is gone if it was answered meanwhile', async () => {
    const [shed, door] = [computer.agent('shed'), computer.agent('door')]
    await start()
    askOnScreen(shed, 'r1', COLOUR)
    askOnScreen(door, 'r2', COLOUR)
    await pass()
    computer.turnOff()
    computer.questions.delete(shed.id)
    await pass(6_000)
    expect(states!.rows().map(({ state }) => state)).toEqual(['asking', 'asking'])
    computer.isOn = true
    await pass(5_000)
    expect([row(shed)!.state, row(door)!.state]).toEqual(['idle', 'asking'])
    expect(logged.filter((line) => line.includes('out of reach'))).toHaveLength(1)
  })
})

describe('a question left without an answer', () => {
  const COLOUR_ASKED = { words: 'Which colour?', options: [], text: 'Which colour?' }

  it.each<[string, (agent: FakeAgent) => Promise<unknown>]>([
    ['its turn ended', (agent) => { end(agent); return pass() }],
    ['the list says its turn is over', async (agent) => { agent.row.activity = { state: 'idle' }; registry.changed(); await pass(500) }],
    ['it was in no list for a while', async (agent) => { computer.agents.delete(agent.id); computer.held.push(agent); computer.push(agent, 'agent_deleted'); await pass(500); computer.agents.set(agent.id, agent); registry.changed(); await pass(500) }],
    ['it stopped', async (agent) => { computer.stop(agent); computer.push(agent, 'agent_deleted'); await pass(500); agent.row.status = 'active'; registry.changed(); await pass(500) }],
  ])('is over for good once %s', async (_, leave) => {
    const agent = computer.agent('shed', { activity: { state: 'working' } })
    await start()
    own.standing.set(agent.id, { id: 'q1', asked: COLOUR_ASKED })
    own.tell(agent.id)
    expect(row(agent)!.state).toBe('asking')
    // As what was on its screen is.
    askOnScreen(agent, 'r1', COLOUR)
    computer.questions.delete(agent.id)
    await pass()
    await leave(agent)
    computer.push(agent, 'user_message')
    stand(agent, 'working')
    await pass()
    expect(row(agent)!.state).toBe('working')
    own.standing.set(agent.id, { id: 'q2', asked: { ...COLOUR_ASKED, words: 'And which wall?' } })
    own.tell(agent.id)
    expect(row(agent)!.question!.id).toBe('q2')
  })

  it('is so too where it is read only after its turn, or its agent was at rest as it was met', async () => {
    const [shed, door] = [computer.agent('shed', { activity: { state: 'working' } }), computer.agent('door')]
    own.standing.set(door.id, { id: 'q1', asked: COLOUR_ASKED })
    await start()
    end(shed)
    own.standing.set(shed.id, { id: 'q1', asked: COLOUR_ASKED })
    await pass(500)
    expect(states!.rows().map(({ state }) => state)).toEqual(['idle', 'idle'])
    for (const agent of [shed, door]) { computer.push(agent, 'user_message'); stand(agent, 'working') }
    await pass()
    expect(states!.rows().map(({ state }) => state)).toEqual(['working', 'working'])
  })
})

describe('a question that stands as the daemon starts again', () => {
  const ASKED = { id: 'q1', asked: { words: 'Which colour?', options: [], text: 'Which colour?' } }
  /** What the daemon has of its agent at first, before it read its conversation. */
  const atFirst: Array<[string, (agent: FakeAgent) => void]> = [
    ['at rest', (agent) => { agent.row.activity = { state: 'idle' } }],
    ['in no list', (agent) => { computer.agents.delete(agent.id); computer.held.push(agent) }],
    ['stopped', (agent) => { computer.stop(agent) }],
  ]
  const then: Array<[string, (agent: FakeAgent) => void]> = [
    ['an event tells of its turn', (agent) => stand(agent, 'unknown')],
    ['the list does', () => registry.changed()],
  ]

  // Whether one is there again only the list says.
  it.each(atFirst.flatMap(([first, has], i) => then.slice(i && 1).map(([later, tells]) => [first, later, has, tells] as const)))('is told again once that knows of it: it is %s at first, and %s', async (_, __, has, tells) => {
    const agent = computer.agent('shed', { activity: { state: 'unknown' } })
    own.standing.set(agent.id, ASKED)
    await start()
    expect(row(agent)!.state).toBe('asking')
    has(agent)
    computer.drop()
    await pass(1_500)
    expect(row(agent)!.state).not.toBe('asking')
    computer.agents.set(agent.id, agent)
    Object.assign(agent.row, { status: 'active', activity: { state: 'unknown' } })
    tells(agent)
    await pass(500)
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'q1' } })
  })

  it('is not where its agent was in no list for a while and is at rest then', async () => {
    const agent = computer.agent('shed', { activity: { state: 'unknown' } })
    own.standing.set(agent.id, ASKED)
    await start()
    computer.agents.delete(agent.id)
    computer.held.push(agent)
    computer.drop()
    await pass(1_500)
    computer.agents.set(agent.id, agent)
    agent.row.activity = { state: 'idle' }
    registry.changed()
    await pass(500)
    expect(row(agent)!.state).toBe('idle')
  })

  it.each(then)('is told where Listen started with it, once %s', async (_, tells) => {
    const agent = computer.agent('shed')
    own.standing.set(agent.id, ASKED)
    await start()
    expect(row(agent)!.state).toBe('idle')
    agent.row.activity = { state: 'unknown' }
    tells(agent)
    await pass(500)
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'q1' } })
  })
})

describe('an agent at work as the daemon starts again', () => {
  /** What the daemon says of it, by the run it is in: at rest too, until it has read its conversation. */
  const listed = (agent: FakeAgent, state: string, epoch: string): void => { agent.row.activity = { state, epoch } }
  const again = async (state = 'working'): Promise<FakeAgent> => {
    const agent = computer.agent('shed')
    listed(agent, state, 'run-1')
    await start()
    listed(agent, 'idle', 'run-2')
    computer.drop()
    await pass(2_000)
    return agent
  }

  it('is not told as at rest, and goes on', async () => {
    const agent = await again()
    expect(told(agent)).toEqual(['working'])
    listed(agent, 'unknown', 'run-2')
    await pass(MINUTE)
    expect(told(agent)).toEqual(['working'])
    end(agent)
    await pass(2_000)
    expect(told(agent)).toEqual(['working', 'idle'])
  })
  it('is at rest at once where its turn ends meanwhile', async () => {
    const agent = await again()
    end(agent)
    await pass(2_000)
    expect(told(agent)).toEqual(['working', 'idle'])
  })
  it('is at rest 30 s after where it says so still, by one list', async () => {
    const agent = await again(), before = lists()
    await pass(25_000)
    expect(told(agent)).toEqual(['working'])
    await pass(5_000)
    expect([told(agent), lists()]).toEqual([['working', 'idle'], before + 1])
  })
  it('keeps the question it stands at', async () => {
    const agent = computer.agent('shed')
    listed(agent, 'unknown', 'run-1')
    own.standing.set(agent.id, { id: 'q1', asked: { words: 'Which colour?', options: [], text: 'Which colour?' } })
    await start()
    listed(agent, 'idle', 'run-2')
    computer.drop()
    await pass(2_000)
    expect(told(agent)).toEqual(['asking'])
  })
  it('is at rest at once where only the line fell, or its turn failed', async () => {
    const [shed, door] = [computer.agent('shed'), computer.agent('door')]
    for (const one of [shed, door]) listed(one, 'working', 'run-1')
    await start()
    listed(shed, 'idle', 'run-1')
    listed(door, 'idle', 'run-1')
    computer.drop()
    await pass(2_000)
    expect([told(shed), told(door)]).toEqual([['working', 'idle'], ['working', 'idle']])
    listed(shed, 'working', 'run-1')
    registry.changed()
    await pass(2_000)
    listed(shed, 'idle', 'run-2')
    shed.row.lastTurn = 'failed'
    computer.drop()
    await pass(2_000)
    expect(told(shed).at(-1)).toBe('failed')
  })
  it('is met as it stood before Listen started, and one that was at rest as at rest', async () => {
    const [shed, door] = [computer.agent('shed'), computer.agent('door')]
    for (const one of [shed, door]) listed(one, 'idle', 'run-1')
    await start({ stood: (agent) => (agent === shed.id ? 'working' : 'idle') })
    expect([told(shed), told(door)]).toEqual([['working'], ['idle']])
    await pass(30_500)
    expect([told(shed), told(door)]).toEqual([['working', 'idle'], ['idle']])
  })
})

describe('a question that is queued while its agent works', () => {
  it('stands until it is closed, whatever its turn does', async () => {
    const agent = computer.agent('shed', { engine: 'codex', activity: { state: 'working' } })
    await start()
    askOnScreen(agent, 'r1', { ...COLOUR, queued: true })
    // Before its words are here too.
    stand(agent, 'working')
    await pass()
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'r1', text: 'Which colour?' } })
    for (const act of [() => stand(agent, 'working'), () => end(agent), () => { computer.push(agent, 'user_message'); stand(agent, 'working') }]) {
      act()
      await pass(2_000)
      expect(row(agent)!.state).toBe('asking')
    }
    // Its conversation has it, and has its answer at once.
    expect(own.added).toEqual([])
    closeOnScreen(agent, 'r1')
    await pass()
    expect(row(agent)!.state).toBe('working')
  })

  it('is gone where the words told later are without it', async () => {
    const [agent, other] = [computer.agent('shed', { activity: { state: 'working' } }), computer.agent('door')]
    await start()
    askOnScreen(agent, 'r1', { ...COLOUR, queued: true })
    await pass()
    computer.questions.delete(agent.id)
    askOnScreen(other, 'r2', COLOUR)
    await pass()
    expect([row(agent)!.state, row(other)!.state]).toEqual(['working', 'asking'])
  })
})

describe('a cloud agent\'s question', () => {
  const cloud = (state: string): FakeAgent => computer.agent('shed', { location: 'cloud', sessionId: undefined, engine: 'jules', cloud: { state }, activity: undefined })

  it('has its words also where it is asked later, and is over as the list says so', async () => {
    const agent = cloud('working')
    await start()
    const opened = computer.asked('agents_watch').length
    agent.row.cloud = { state: 'needs_input' }
    computer.questions.set(agent.id, { requestId: 'cloud_q_1', ...COLOUR })
    await pass(30_100)
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'cloud_q_1', text: 'Which colour?' } })
    // Asked for once.
    await pass(90_000)
    expect(computer.asked('agents_watch').filter(({ agentIds }) => !(agentIds as string[]).length).length).toBe(opened + 1)
    agent.row.cloud = { state: 'working' }
    computer.questions.delete(agent.id)
    // Its service's file is another.
    registry.changed()
    await pass(500)
    expect(row(agent)!.state).toBe('working')
    expect(row(agent)).not.toHaveProperty('question')
  })

  it('has its words where it is open at the start, and nobody else is there', async () => {
    const agent = cloud('needs_input')
    computer.questions.set(agent.id, { requestId: 'cloud_q_1', ...COLOUR })
    await start()
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'cloud_q_1' } })
  })
})

describe('the words before a state', () => {
  it('are told first, and the state as it is by then', async () => {
    const agent = computer.agent('shed')
    await start()
    stand(agent, 'working')
    await pass()
    let read = (): void => {}
    own.until = new Promise((done) => { read = done })
    end(agent)
    await pass(100)
    // Not by news of its words either: more of them may come.
    own.tell(agent.id)
    expect(row(agent)!.state).toBe('working')
    read()
    await pass()
    expect(told(agent)).toEqual(['idle', 'working', 'idle'])
    expect(own.reads.at(-1)).toEqual({ agent: agent.id, how: 'rest' })
  })

  it('are waited for no longer once it is closed', async () => {
    computer.agent('shed')
    own.until = new Promise(() => {})
    await start()
    states!.close()
    expect(vi.getTimerCount()).toBe(0)
    await pass(6_000)
    // And nothing is told.
    expect(news).toEqual([])
  })

  it('and all there are, make it whole: that is told, and not before the daemon was reached', async () => {
    for (const name of ['shed', 'door']) computer.agent(name)
    let go = (): void => {}, isMet = false
    own.until = new Promise((done) => { go = done })
    computer.isOn = false
    await start()
    void states!.met().then(() => { isMet = true })
    await pass(500)
    computer.isOn = true
    await pass(1_000)
    expect([isMet, news]).toEqual([false, []])
    go()
    await pass()
    expect([isMet, states!.rows().length]).toEqual([true, 2])
    await states!.met()
  })

  it('hold it up for 5 s at most', async () => {
    const agent = computer.agent('shed')
    await start()
    own.until = new Promise(() => {})
    stand(agent, 'working')
    await pass(4_900)
    expect(row(agent)!.state).toBe('idle')
    await pass(200)
    expect(row(agent)!.state).toBe('working')
  })
})

describe('what stands in no conversation', () => {
  const asked = (): number => computer.asked('agent_messages').length
  const added = (agent: FakeAgent): string[] => own.added.filter((one) => one.agent === agent.id).map(({ text }) => text.split('\n').at(-1)!)
  const at = (when: number): string => new Date(when).toISOString()
  /** Another agent's message, given to [agent] now at a call of its. */
  const hand = (agent: FakeAgent, text: string, fyi?: boolean): void => { computer.now = Date.now(); computer.hand(agent, 'web', text, fyi) }

  it('is what another agent told it at a call, asked for as its command ran and as its turn ended', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } }), other = computer.agent('door')
    hand(agent, 'long ago')
    ;(computer.messages[0].statuses as Array<{ at: number }>)[0].at = NOW - 25 * HOUR
    await start()
    await pass(6_000)
    expect(own.added).toEqual([])
    hand(agent, 'The new button is there.')
    hand(agent, 'Paint it.', false)
    hand(other, 'not its own')
    computer.messages.push({ ...computer.messages.at(-1)!, id: 'mtyped00', statuses: [{ agentId: agent.id, state: 'delivered', via: 'prompt', at: Date.now() }] })
    own.tell(agent.id, { hasCalled: true })
    await pass()
    expect(own.added).toEqual([
      { agent: agent.id, at: at(NOW + 6_000), from: 'other', text: '[m0000001 from web · Claude Code · Mac · FYI]\nThe new button is there.', program: true },
      { agent: agent.id, at: at(NOW + 6_000), from: 'other', text: '[m0000002 from web · Claude Code · Mac]\nPaint it.' },
    ])
    hand(agent, 'as it ended')
    // They are listed by when they were sent, not by when they were given.
    hand(agent, 'after that')
    computer.messages.push(...computer.messages.splice(-2).reverse())
    ;(computer.messages.at(-2)!.statuses as Array<{ at: number }>)[0].at += 1
    end(agent)
    await pass(50)
    // The messages service notes one up to 2 s after it was given.
    hand(agent, 'and just after')
    await pass(3_000)
    expect(added(agent)).toEqual(['The new button is there.', 'Paint it.', 'as it ended', 'after that', 'and just after'])
    expect(told(agent).at(-1)).toBe('idle')
  })

  it('is told before the state is', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } })
    await start()
    const order: string[] = [], { answer } = computer
    states!.follow((one) => { if ('row' in one) order.push(one.row.state) })
    let go = (): void => {}
    computer.answer = async (type, payload) => { if (type === 'agent_messages') await new Promise<void>((done) => { go = done }); return answer.call(computer, type, payload) }
    hand(agent, 'The last of it')
    end(agent)
    await pass(1_000)
    expect(order).toEqual([])
    go()
    await pass()
    expect([added(agent), order]).toEqual([['The last of it'], ['idle']])
    go()
  })

  it('is not given on of one that is deleted meanwhile', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } }), { answer } = computer
    await start()
    let go = (): void => {}
    const isOpen = new Promise<void>((done) => { go = done })
    computer.answer = async (type, payload) => { if (type === 'agent_messages') await isOpen; return answer.call(computer, type, payload) }
    hand(agent, 'The last of it')
    end(agent)
    await pass(1_000)
    registry.guests.add(agent.id)
    registry.changed()
    await pass(1_000)
    expect(own.forgot).toEqual([agent.id])
    go()
    await pass()
    expect(own.added).toEqual([])
  })

  it.each([['its words are read', false], ['its messages are asked for, which fails', true]])('is not given on of one that is deleted while %s', async (_, isAsked) => {
    const agent = computer.agent('shed', { activity: { state: 'working' } }), { answer } = computer
    await start()
    let go = (): void => {}
    const isOpen = new Promise<void>((done) => { go = done })
    if (isAsked) computer.answer = async (type, payload) => { if (type !== 'agent_messages') return answer.call(computer, type, payload); await isOpen; return { error: 'TIMEOUT' } }
    else own.until = isOpen
    askOnScreen(agent, 'r1', COLOUR)
    if (isAsked) end(agent)
    await pass(1_000)
    registry.guests.add(agent.id)
    registry.changed()
    await pass(1_000)
    expect(own.forgot).toEqual([agent.id])
    go()
    await pass()
    expect(own.added).toEqual([])
  })

  it('is found where it waited since the turn before, and many were sent since', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } }), other = computer.agent('door')
    await start()
    await pass(10_000)
    hand(agent, 'one that waited')
    const [status] = computer.messages[0].statuses as Array<{ at: number; state: string }>
    status.state = 'queued'
    await pass(1_000)
    hand(other, 'sent before that turn ended too')
    end(agent)
    await pass(5_000)
    for (let i = 0; i < 24; i++) { await pass(10); hand(other, `news ${i}`) }
    stand(agent, 'working')
    await pass(10_000)
    Object.assign(status, { state: 'delivered', at: Date.now() })
    end(agent)
    await pass()
    expect(added(agent)).toEqual(['one that waited'])
  })

  it('is looked for no further back for one that waits for an agent that stopped', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } }), gone = computer.agent('door')
    hand(gone, 'nobody takes it')
    Object.assign((computer.messages[0].statuses as Array<Record<string, unknown>>)[0]!, { state: 'queued' })
    computer.stop(gone)
    await start()
    for (let i = 0; i < 150; i++) { await pass(100); hand(agent, `news ${i}`) }
    end(agent)
    await pass(5_000)
    for (let i = 0; i < 24; i++) hand(agent, `more ${i}`)
    computer.requests.length = 0
    end(agent)
    await pass()
    expect(computer.asked('agent_messages').map(({ limit }) => limit)).toEqual([25])
  })

  it('is what came with a call that ran after the last ask too, asked for once that is 5 s ago', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } })
    await start()
    await pass(10_000)
    own.tell(agent.id, { hasCalled: true })
    await pass(3_000)
    hand(agent, 'news')
    own.tell(agent.id, { hasCalled: true })
    await pass(1_900)
    expect(added(agent)).toEqual([])
    await pass(200)
    expect(added(agent)).toEqual(['news'])
    const before = asked()
    await pass(MINUTE)
    expect(asked()).toBe(before)
  })

  it('holds up no state for a minute after it was not answered once, and is there once it is', async () => {
    const [shed, door] = [computer.agent('shed', { activity: { state: 'working' } }), computer.agent('door', { activity: { state: 'working' } })], { open } = computer
    await start()
    let isSilent = true
    computer.open = async function (asked) {
      const line = await open.call(this, asked), { request } = line
      line.request = (type, payload, ms) => (isSilent && type === 'agent_messages' ? new Promise((_, fail) => { setTimeout(() => fail(new Error('TIMEOUT')), ms) }) : request.call(line, type, payload, ms))
      return line
    }
    computer.drop()
    await pass(1_100)
    hand(shed, 'the last of it')
    end(shed)
    await pass(4_500)
    expect(row(shed)!.state).toBe('working')
    await pass(1_500)
    expect(row(shed)!.state).toBe('idle')
    for (const state of ['working', 'idle', 'working', 'idle']) {
      if (state === 'idle') end(door)
      else stand(door, state)
      await pass(100)
      expect(row(door)!.state).toBe(state)
    }
    isSilent = false
    expect(added(shed)).toEqual([])
    // Another line is asked at once.
    computer.drop()
    await pass(1_100)
    expect(added(shed)).toEqual(['the last of it'])
  })

  it('has no word read sooner than any other while the messages service fails', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } }), { answer } = computer
    computer.answer = async (type, payload) => (type === 'agent_messages' ? { error: 'MESSAGES_UNAVAILABLE' } : answer.call(computer, type, payload))
    await start()
    const before = own.reads.length
    for (let n = 0; n < 40; n++) { own.tell(agent.id, { messages: [{ n, at: at(NOW), from: 'agent', text: 'one' }] }); await pass(300) }
    expect(own.reads).toHaveLength(before)
  })

  it('is looked for no further back for one that waits for more than a day', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } })
    hand(agent, 'nobody gives it on')
    Object.assign(computer.messages[0]!, { at: NOW - 25 * HOUR })
    Object.assign((computer.messages[0]!.statuses as Array<Record<string, unknown>>)[0]!, { state: 'queued' })
    await start()
    for (let i = 0; i < 150; i++) { await pass(100); hand(agent, `news ${i}`) }
    end(agent)
    await pass(5_000)
    for (let i = 0; i < 24; i++) hand(agent, `more ${i}`)
    computer.requests.length = 0
    end(agent)
    await pass()
    expect(computer.asked('agent_messages').map(({ limit }) => limit)).toEqual([25])
  })

  it('is one ask in 5 s for all that work, and one for all there are at the start', async () => {
    const all = Array.from({ length: 30 }, (_, i) => computer.agent(`a${i}`, { activity: { state: 'working' } }))
    await start()
    expect(asked()).toBe(1)
    for (let i = 0; i < 100; i++) { for (const agent of all) own.tell(agent.id, { hasCalled: true }); await pass(100) }
    expect(asked()).toBeLessThanOrEqual(3)
    hand(all[3], 'news')
    await pass(5_000)
    own.tell(all[3].id, { hasCalled: true })
    await pass()
    expect(own.added).toHaveLength(1)
  })

  it('is found also where it was sent long before, and many after it', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } }), other = computer.agent('door')
    await start()
    await pass(10_000)
    hand(agent, 'sent early')
    const [status] = computer.messages[0].statuses as Array<{ at: number; state: string }>
    status.state = 'queued'
    for (let i = 0; i < 150; i++) { await pass(100); hand(other, `news ${i}`) }
    own.tell(agent.id, { hasCalled: true })
    await pass()
    expect(own.added).toEqual([])
    Object.assign(status, { state: 'delivered', at: Date.now() })
    end(agent)
    await pass()
    expect(added(agent)).toEqual(['sent early'])
  })

  it('is asked for no further back while one waits, however many were sent since, and found as it is given', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } }), other = computer.agent('door', { activity: { state: 'working' } })
    hand(agent, 'one that waits')
    const [status] = computer.messages[0]!.statuses as Array<Record<string, unknown>>
    status!.state = 'queued'
    for (let i = 0; i < 300; i++) { await pass(10); hand(other, `news ${i}`) }
    await start()
    await pass(10_000)
    computer.requests.length = 0
    for (let i = 0; i < 60; i++) { for (const one of [agent, other]) own.tell(one.id, { hasCalled: true }); await pass(1_000) }
    const limits = (): unknown[] => computer.asked('agent_messages').filter(({ action }) => action === 'history').map(({ limit }) => limit)
    expect(new Set(limits())).toEqual(new Set([25]))
    expect(limits().length).toBeLessThanOrEqual(14)
    // Another agent's is asked for first: that it was given is not lost by that.
    Object.assign(status!, { state: 'delivered', at: Date.now() })
    own.tell(other.id, { hasCalled: true })
    await pass(6_000)
    own.tell(agent.id, { hasCalled: true })
    await pass(6_000)
    expect(added(agent)).toEqual(['one that waits'])
    computer.requests.length = 0
    for (let i = 0; i < 20; i++) { own.tell(agent.id, { hasCalled: true }); await pass(1_000) }
    expect([new Set(limits()), computer.asked('agent_messages').filter(({ action }) => action === 'delivered')]).toEqual([new Set([25]), []])
    expect(added(agent)).toEqual(['one that waits'])
  })

  it('is told also where it was given just after another agent\'s ask, which still had it as one that waits', async () => {
    const other = computer.agent('door', { activity: { state: 'working' } }), agent = computer.agent('shed', { activity: { state: 'working' } })
    await start()
    await pass(10_000)
    own.tell(other.id, { hasCalled: true })
    await pass(1_000)
    hand(agent, 'one that waits')
    const [status] = computer.messages[0]!.statuses as Array<Record<string, unknown>>
    status!.state = 'queued'
    for (let i = 0; i < 30; i++) { await pass(10); hand(other, `news ${i}`) }
    // Both ask once they may again: the other first, and as that is answered it is given.
    const { answer } = computer
    let isGiven = false
    computer.answer = async (type, payload) => {
      const reply = structuredClone(await answer.call(computer, type, payload))
      if (payload.action === 'history' && !isGiven && JSON.stringify(reply).includes('one that waits')) { isGiven = true; Object.assign(status!, { state: 'delivered', at: Date.now() }) }
      return reply
    }
    for (const one of [other, agent]) own.tell(one.id, { hasCalled: true })
    await pass(3_800)
    expect(isGiven).toBe(true)
    for (let i = 0; i < 20; i++) { own.tell(agent.id, { hasCalled: true }); await pass(1_000) }
    expect(added(agent)).toEqual(['one that waits'])
  })

  it('is asked for once the line is back, and of a daemon that pushes nothing as the list says the turn is over', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } })
    await start()
    computer.drop()
    hand(agent, 'meanwhile')
    await pass(1_100)
    expect(added(agent)).toEqual(['meanwhile'])
    computer.watches = false
    computer.drop()
    await pass(1_100)
    await pass(10_000)
    hand(agent, 'at the end')
    agent.row.activity = { state: 'idle' }
    await pass(30_100)
    expect(added(agent)).toEqual(['meanwhile', 'at the end'])
  })

  it('is given on once its words can be written, and asked for again where the messages service failed', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } }), { answer } = computer
    await start()
    hand(agent, 'news')
    own.canAdd = false
    end(agent)
    await pass(5_000)
    expect(row(agent)!.state).toBe('idle')
    own.canAdd = true
    own.tell(agent.id, { messages: [{ n: 1, at: at(NOW), from: 'agent', text: 'one' }] })
    await pass()
    expect(added(agent)).toEqual(['news'])
    computer.answer = async (type, payload) => (type === 'agent_messages' ? { error: 'MESSAGES_UNAVAILABLE' } : answer.call(computer, type, payload))
    hand(agent, 'more news')
    askOnScreen(agent, 'p1', PERMISSION)
    end(agent)
    await pass(5_000)
    expect(added(agent)).toEqual(['news', LEAVE])
    expect(logged.filter((line) => /told an agent|was told/.test(line))).toHaveLength(1)
    computer.answer = answer
    // It is asked for again by itself.
    await pass(MINUTE)
    expect(added(agent)).toEqual(['news', LEAVE, 'more news'])
  })

  it('is given on once its words can be written, also where it is on its screen alone, and no word asks for it after that', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } }), more = { messages: [{ n: 1, at: at(NOW), from: 'agent' as const, text: 'one' }] }
    await start()
    own.canAdd = false
    askOnScreen(agent, 'p1', PERMISSION)
    await pass(1_000)
    own.canAdd = true
    own.tell(agent.id, more)
    await pass()
    expect(added(agent)).toEqual([LEAVE])
    const before = own.reads.length
    own.tell(agent.id, more)
    await pass()
    expect(own.reads).toHaveLength(before)
  })

  it('is what it asks on its screen alone, once each, and never what its conversation asks', async () => {
    const agent = computer.agent('shed', { activity: { state: 'working' } })
    await start()
    askOnScreen(agent, 'p1', PERMISSION)
    await pass()
    registry.changed()
    await pass(500)
    expect(own.added).toEqual([{ agent: agent.id, at: at(NOW), from: 'agent', text: LEAVE, about: 'p1' }])
    closeOnScreen(agent, 'p1')
    askOnScreen(agent, 'r1', COLOUR)
    await pass()
    expect(own.added.slice(1).map(({ text }) => text)).toEqual(['Which colour?\n- Red\n- Blue'])
    closeOnScreen(agent, 'r1')
    own.standing.set(agent.id, { id: 'q1', asked: { words: 'Which wall?', options: [], text: 'Which wall?' } })
    askOnScreen(agent, 'r2', { questions: [{ key: 'wall', q: 'Which wall?', options: [] }] })
    await pass()
    askOnScreen(agent, 'p2', PERMISSION)
    await pass()
    expect(own.added.slice(2).map(({ text }) => text)).toEqual([LEAVE])
    askOnScreen(agent, 'r2', { questions: [{ key: 'wall', q: 'Which wall?', options: [] }] })
    await pass()
    // Its answer is read before its screen is told of.
    own.standing.delete(agent.id)
    stand(agent, 'idle')
    await pass()
    askOnScreen(agent, 'r3', { questions: [] })
    await pass()
    expect(row(agent)!.question!.text).toBe('It waits on you.')
    expect(own.added).toHaveLength(3)
  })

  it('is why it is held, once each time it is', async () => {
    const agent = computer.agent('shed'), sentence = OPENCLAW_STATES.approval
    await start()
    const hold = async (is: string | undefined): Promise<void> => { agent.row.namedState = is; computer.push(agent, 'agent_synced'); await pass(500) }
    await hold(sentence)
    await hold(sentence)
    const held = own.added.length
    await hold(undefined)
    await hold(sentence)
    expect([held, own.added.length, own.added[0]?.from]).toEqual([1, 2, 'harness'])
    expect(new Set(own.added.map(({ about }) => about)).size).toBe(1)
    expect(new Set(own.added.map(({ since }) => since)).size).toBe(2)
  })

  it('is why it is held, since nobody knows when, where it was as it was met', async () => {
    computer.agent('shed', { namedState: OPENCLAW_STATES.approval })
    await start()
    expect(own.added).toHaveLength(1)
    expect(own.added[0]!.since).toBeUndefined()
  })
})

describe('the list', () => {
  /** Has the list answered only once that is called. */
  const slow = (): (() => void) => {
    const { answer } = computer
    let go = (): void => {}
    const until = new Promise<void>((done) => { go = done })
    computer.answer = async (type, payload) => { const reply = await answer.call(computer, type, payload); if (type === 'agents_list') await until; return reply }
    return () => { computer.answer = answer; go() }
  }

  it('that was asked for before an event says less than that', async () => {
    const [shed, door] = [computer.agent('shed'), computer.agent('door')]
    await start()
    const go = slow()
    registry.changed()
    await pass(500)
    // Its rows are made by now, and are on their way.
    shed.row.name = 'Shed 2'
    stand(shed, 'working')
    await pass()
    go()
    await pass()
    expect([row(shed)!.state, row(door)!.state]).toEqual(['working', 'idle'])
    // And one asked for after it more.
    Object.assign(shed.row, { activity: { state: 'idle' } })
    registry.changed()
    await pass(500)
    expect(row(shed)).toMatchObject({ state: 'idle', name: 'Shed 2' })
  })

  it('is asked for once more as the watch begins: nothing is missed between the two', async () => {
    const agent = computer.agent('shed'), { answer } = computer
    computer.answer = async (type, payload) => {
      const reply = await answer.call(computer, type, payload)
      if (type === 'agents_list') { agent.row.activity = { state: 'working' }; computer.questions.set(agent.id, { requestId: 'r1', ...COLOUR }) }
      return reply
    }
    await start()
    expect(row(agent)).toMatchObject({ state: 'asking', question: { id: 'r1' } })
    expect(computer.asked('agents_list').map(({ includeStopped }) => includeStopped)).toEqual([true, false])
    expect(computer.asked('agents_watch')[0]).toEqual({ agentIds: [agent.id], turnsOnly: true })
  })

  it('that was asked for before a turn began says nothing of how the one before it went, or what that left', async () => {
    const agent = computer.agent('shed', { lastTurn: 'failed', background: { count: 2 } })
    await start()
    expect(row(agent)).toMatchObject({ state: 'failed', background: { count: 2 } })
    const go = slow()
    registry.changed()
    await pass(500)
    stand(agent, 'working')
    go()
    await pass()
    stand(agent, 'idle')
    await pass()
    expect(row(agent)!.state).toBe('idle')
    expect(row(agent)).not.toHaveProperty('background')
  })

  it('is asked for twice as a line opens, and after that no more than its pace', async () => {
    const all = Array.from({ length: 100 }, (_, i) => computer.agent(`a${i}`)), { answer } = computer
    computer.answer = async (type, payload) => { const reply = await answer.call(computer, type, payload); if (type === 'agents_list' && lists() < 9) computer.push(all[1], 'agent_synced'); return reply }
    await start()
    expect(lists()).toBe(2)
    await pass(9_000)
    expect(lists()).toBe(2)
    await pass(2_000)
    expect(lists()).toBe(3)
  })

  it('is no more than 20 KB a second, and 130 agents are heard on two lines', async () => {
    const all = Array.from({ length: 130 }, (_, i) => computer.agent(`a${i}`))
    await start()
    expect(states!.rows()).toHaveLength(130)
    expect(computer.asked('agents_watch').map(({ agentIds }) => (agentIds as string[]).length).filter(Boolean)).toEqual([128, 2])
    const before = lists()
    for (let i = 0; i < 10; i++) { registry.changed(); await pass(1_300) }
    expect(lists()).toBe(before + 1)
    for (const agent of [all[0], all[129]]) { stand(agent, 'working'); await pass(); expect(row(agent)!.state).toBe('working') }
  })

  it('is asked for one at a time, and once more for what came meanwhile', async () => {
    computer.agent('shed')
    await start()
    const before = lists(), go = slow()
    for (let i = 0; i < 3; i++) { registry.changed(); await pass(500) }
    expect(lists()).toBe(before + 1)
    go()
    await pass(500)
    expect(lists()).toBe(before + 2)
  })

  it('that is never answered holds up nothing once another line is open', async () => {
    const agent = computer.agent('shed')
    await start()
    const { answer } = computer, before = lists()
    computer.answer = async (type, payload) => { const reply = await answer.call(computer, type, payload); if (type === 'agents_list' && lists() === before + 1) await new Promise(() => {}); return reply }
    registry.changed()
    await pass(500)
    agent.row.activity = { state: 'working' }
    computer.drop()
    await pass(1_100)
    expect(row(agent)!.state).toBe('working')
  })

  it('is asked for every 30 s where one more line is refused, which is closed', async () => {
    for (let i = 0; i < 130; i++) computer.agent(`a${i}`)
    const { answer } = computer
    computer.answer = async (type, payload) => (type === 'agents_watch' && (payload.agentIds as string[]).length === 2 ? { error: 'TOO_MANY' } : answer.call(computer, type, payload))
    await start()
    expect(computer.lines.size).toBe(1)
    const before = lists()
    await pass(30_100)
    expect(lists()).toBe(before + 1)
  })

  it('is asked for every 30 s of a daemon that pushes nothing, and that is said', async () => {
    computer.watches = false
    const agent = computer.agent('shed')
    await start()
    const before = lists()
    agent.row.activity = { state: 'working' }
    await pass(30_100)
    expect([lists(), row(agent)!.state]).toEqual([before + 1, 'working'])
    await pass(10 * 30_100)
    expect(lists()).toBe(before + 11)
    expect(own.reads.every(({ how }) => how === 'untold')).toBe(true)
    expect(logged).toEqual(['[chief] listen: nothing is pushed of this computer\'s agents · looked at every 30 s'])
  })

  it('is so too while a cloud agent is there, whose changes are pushed to no tool', async () => {
    const agent = computer.agent('shed', { location: 'cloud', sessionId: undefined, engine: 'jules', cloud: { state: 'working' }, activity: undefined })
    await start()
    expect(row(agent)).toMatchObject({ state: 'working', conversation: agent.id })
    agent.row.cloud = { state: 'needs_input' }
    await pass(30_100)
    expect(row(agent)!.state).toBe('asking')
  })

  it('asks ever more seldom for a cloud agent that its service\'s file has and the list lacks, until that file changes', async () => {
    computer.agent('door')
    registry.clouds.add('cloud_shed')
    await start()
    await pass(12 * HOUR)
    expect(lists()).toBeLessThan(200)
    const agent = computer.agent('shed', { id: 'cloud_shed', location: 'cloud', sessionId: undefined, engine: 'jules', cloud: { state: 'working' }, activity: undefined }), before = lists()
    computer.agents.delete(agent.id)
    registry.changed()
    await pass(500)
    computer.agents.set(agent.id, agent)
    await pass(31_000)
    expect([lists() - before, states!.rows().map(({ id }) => id)]).toEqual([2, ['computer-1-door', 'cloud_shed']])
  })

  it.each(['idle', 'needs_input', 'failed'])('asks for nothing while a cloud agent that the list has is %s', async (state) => {
    const agent = computer.agent('shed', { location: 'cloud', sessionId: undefined, engine: 'jules', cloud: { state }, activity: undefined })
    registry.clouds.add(agent.id)
    await start()
    await pass(MINUTE)
    const before = lists()
    await pass(HOUR)
    expect(lists()).toBe(before)
    agent.row.cloud = { state: 'working' }
    registry.changed()
    await pass(500)
    expect(row(agent)!.state).toBe('working')
  })

  it('knows a cloud agent that starts while all others rest, by its service\'s file, also where the list has it later', async () => {
    computer.agent('door')
    await start()
    await pass(HOUR)
    registry.clouds.add('cloud_shed')
    registry.changed()
    await pass(10_000)
    const agent = computer.agent('shed', { id: 'cloud_shed', location: 'cloud', sessionId: undefined, engine: 'jules', cloud: { state: 'working' }, activity: undefined })
    await pass(21_000)
    expect(states!.rows().map(({ id, state }) => [id, state])).toContainEqual([agent.row.id, 'working'])
  })
})

it('at rest nothing is asked, read or told', async () => {
  for (let i = 0; i < 10; i++) computer.agent(`a${i}`)
  await start()
  await pass(10_000)
  const before = [asks(), news.length, own.reads.length]
  await pass(10 * MINUTE)
  expect([asks(), news.length, own.reads.length]).toEqual(before)
  // The next look at the accounts, once in five minutes.
  expect(vi.getTimerCount()).toBe(1)
  expect(logged).toEqual(['[chief] listen: this computer\'s agents are told of as they change'])
})

it('a line that opens too late is closed, and so is one that opens after the end', async () => {
  computer.agent('shed')
  let go = (): void => {}
  computer.door = new Promise((done) => { go = done })
  await start()
  await pass(20_500)
  // The first came too late, and the next is not open yet.
  await pass(1_000)
  states!.close()
  expect(vi.getTimerCount()).toBe(0)
  go()
  await pass()
  expect(computer.lines.size).toBe(0)
})

it('a line that is asked for a question\'s words ends with the rest', async () => {
  const agent = computer.agent('shed'), { answer } = computer
  await start()
  computer.answer = async (type, payload) => (type === 'agents_watch' && !(payload.agentIds as string[]).length ? new Promise(() => {}) : answer.call(computer, type, payload))
  askOnScreen(agent, 'r1', COLOUR)
  await pass()
  expect(computer.lines.size).toBe(2)
  states!.close()
  expect(computer.lines.size).toBe(0)
})

it('what a turn left is not asked for once the next has begun', async () => {
  const agent = computer.agent('shed', { activity: { state: 'working' } })
  await start()
  end(agent)
  await pass(1_000)
  stand(agent, 'working')
  await pass()
  const before = computer.requests.length
  await pass(10_000)
  expect(computer.requests).toHaveLength(before)
})

it('a line that falls is opened again after 1 s and twice as long each time, up to a minute', async () => {
  const agent = computer.agent('shed')
  await start()
  computer.turnOff()
  let opened = 0
  const { open } = computer
  computer.open = function (asked) { opened++; return open.call(this, asked) }
  await pass(1_000 + 2_000 + 4_000 + 8_000)
  expect(opened).toBe(4)
  await pass(16_000 + 32_000 + MINUTE + MINUTE)
  expect(opened).toBe(8)
  computer.isOn = true
  agent.row.activity = { state: 'working' }
  await pass(MINUTE)
  expect(row(agent)!.state).toBe('working')
  // The next time it begins anew.
  computer.drop()
  opened = 0
  await pass(1_000)
  expect(opened).toBeGreaterThan(0)
})

describe('whose agents', () => {
  it('never a guest\'s, Chief\'s own, a terminal or one that has said nothing', async () => {
    const mine = computer.agent('shed'), guest = computer.agent('door')
    registry.guests.add(guest.id)
    computer.agent('home', { claudeHome: '/made-up/harness-guests/x/home' })
    computer.agent('chief', { project: { cwd: '/made-up/chief/work' } })
    computer.agent('terminal', { engine: 'terminal' })
    computer.agent('new', { sessionId: '' })
    await start()
    expect(states!.rows().map(({ id }) => id)).toEqual([mine.id])
    expect(news.every((one) => 'row' in one && one.row.id === mine.id)).toBe(true)
  })

  it('never one that was a guest\'s, though the registry has it no more', async () => {
    const mine = computer.agent('shed'), guest = computer.agent('door')
    registry.guests.add(guest.id)
    await start()
    computer.stop(guest)
    registry.guests.clear()
    registry.changed()
    computer.drop()
    await pass(2_000)
    expect(states!.rows().map(({ id }) => id)).toEqual([mine.id])
  })

  it('never one that was a guest\'s, however many of those there were since', async () => {
    const all = Array.from({ length: 1_100 }, (_, i) => computer.agent(`a${i}`))
    for (const { id } of all) registry.guests.add(id)
    await start()
    registry.guests.clear()
    for (const agent of all) computer.stop(agent)
    computer.drop()
    await pass(2_000)
    expect(states!.rows()).toEqual([])
  })

  it('one that the registry does not name yet once it does', async () => {
    const agent = computer.agent('shed')
    registry.unknown.add(agent.id)
    await start()
    expect(states!.rows()).toEqual([])
    registry.unknown.clear()
    registry.changed()
    await pass(200)
    expect(row(agent)!.state).toBe('idle')
    // It is watched from then on.
    stand(agent, 'working')
    await pass()
    expect(row(agent)!.state).toBe('working')
  })

  it('one that was deleted goes with its words, and only then is it told', async () => {
    const agent = computer.agent('shed'), child = computer.agent('door', { parentAgentId: agent.id })
    await start()
    computer.agents.delete(agent.id)
    computer.push(agent, 'agent_deleted')
    await pass(500)
    expect(row(agent)!.state).toBe('stopped')
    expect(own.forgot).toEqual([])
    // Its words can't be taken at first.
    own.canForget = false
    await pass(MINUTE + 500)
    expect([own.forgot, news.some((one) => 'purged' in one)]).toEqual([[], false])
    own.canForget = true
    await pass(MINUTE + 500)
    expect(own.forgot).toEqual([agent.id])
    expect(news.at(-1)).toEqual({ purged: agent.id })
    // Those it started know its name still.
    registry.changed()
    await pass(500)
    expect(states!.rows()).toEqual([expect.objectContaining({ id: child.id, startedBy: 'shed' })])
  })

  it('one that had stopped, or stopped just now, goes too once it is deleted', async () => {
    const [shed, door] = [computer.agent('shed'), computer.agent('door')]
    computer.stop(shed)
    await start()
    computer.stop(door)
    computer.push(door, 'agent_deleted')
    await pass(500)
    // The core tells a watch once that an agent went.
    const watched = computer.asked('agents_watch').filter(({ agentIds }) => (agentIds as string[]).length)
    expect(watched.length).toBeGreaterThan(1)
    expect(watched.at(-1)!.agentIds).toEqual([shed.id, door.id])
    for (const agent of [shed, door]) { computer.agents.delete(agent.id); computer.push(agent, 'agent_deleted') }
    await pass(2 * MINUTE)
    expect(own.forgot).toEqual([shed.id, door.id])
    expect(states!.rows()).toEqual([])
  })

  it.each([50, 70, 600])('a cloud agent keeps its words while its maker\'s service is off for %i s, and is there again after that', async (seconds) => {
    computer.agent('door')
    const agent = computer.agent('shed', { location: 'cloud', sessionId: undefined, engine: 'jules', cloud: { state: 'working' }, activity: undefined })
    registry.clouds.add(agent.id)
    await start()
    computer.agents.delete(agent.id)
    computer.drop()
    await pass(seconds * 1_000)
    expect([own.forgot, news.filter((one) => 'purged' in one)]).toEqual([[], []])
    computer.agents.set(agent.id, agent)
    await pass(4 * MINUTE)
    expect([own.forgot, row(agent)!.state]).toEqual([[], 'working'])
  })

  it.each([['while Listen is on', true], ['while it was off', false]])('one set aside, as another has its conversation now, goes with that other as it is deleted %s', async (_, isOn) => {
    const [shed, door, barn] = [computer.agent('shed'), computer.agent('door'), computer.agent('barn')]
    const [aside, runs, barnAside] = ['computer-1-loft', 'computer-1-attic', 'computer-1-porch']
    own.kept = [shed.id, door.id, barn.id, aside, runs, barnAside]
    for (const id of own.kept) remains!.add(id)
    before = { [door.id]: [aside, runs, barnAside] }
    // The last was set aside for another than this one, which had a conversation of its before too.
    for (const id of [aside, barnAside]) alone.add(id)
    Object.assign(last, { [`of ${aside}`]: door.id, [`of ${barnAside}`]: 'computer-1-yard' })
    if (isOn) await start()
    // Another one's end says nothing of it, and nor does it that nobody names its conversation.
    computer.agents.delete(barn.id)
    remains!.delete(barn.id)
    if (isOn) { recordGone(barn.id); await pass(3 * MINUTE); expect(own.forgot).toEqual([barn.id]) }
    computer.agents.delete(door.id)
    remains!.delete(door.id)
    if (isOn) recordGone(door.id)
    else await start()
    // One can't be taken: the other isn't either, and both are tried again.
    own.canForget = false
    await pass(2 * MINUTE)
    own.canForget = true
    await pass(2 * MINUTE)
    expect([[...own.forgot].sort(), own.kept.sort()]).toEqual([[barn.id, door.id, aside].sort(), [runs, shed.id, barnAside].sort()])
    expect(news.flatMap((one) => ('purged' in one ? [one.purged] : [])).sort()).toEqual([...own.forgot].sort())
  })

  it('one that a person deletes goes also where a registry that can\'t be read was set aside before that', async () => {
    const [shed, door] = [computer.agent('shed'), computer.agent('door')]
    for (const agent of [shed, door]) { computer.stop(agent); remains!.add(agent.id) }
    own.kept = [shed.id, door.id, 'computer-1-loft']
    broken = { at: NOW, ids: null }
    await start()
    await pass(HOUR)
    computer.agents.delete(shed.id)
    remains!.delete(shed.id)
    recordGone(shed.id)
    await pass(500)
    expect(own.forgot).toEqual([shed.id])
    // One set aside just as it went may have it: it may have been started again.
    broken = { at: Date.now(), ids: null }
    computer.agents.delete(door.id)
    remains!.delete(door.id)
    recordGone(door.id)
    await pass(3 * MINUTE)
    expect(own.forgot).toEqual([shed.id])
  })

  it('one that had stopped goes at once as it is deleted for good, its record with it', async () => {
    const [shed, door] = [computer.agent('shed'), computer.agent('door')]
    computer.stop(shed)
    remains!.add(shed.id)
    await start()
    await pass(HOUR)
    computer.agents.delete(shed.id)
    remains!.delete(shed.id)
    recordGone(shed.id)
    await pass(500)
    expect([own.forgot, news.at(-1), states!.rows().map(({ id }) => id)]).toEqual([[shed.id], { purged: shed.id }, [door.id]])
  })

  it('one whose record left the folder as it is started again, or set aside, stays', async () => {
    const [shed, door] = [computer.agent('shed'), computer.agent('door')]
    for (const agent of [shed, door]) computer.stop(agent)
    await start()
    Object.assign(shed.row, { status: 'active', activity: { state: 'idle' } })
    computer.agents.delete(door.id)
    remains!.add(door.id)
    for (const { id } of [shed, door]) recordGone(id)
    await pass(3 * MINUTE)
    expect(own.forgot).toEqual([])
    // Started again, it counts as any other: what its record did before says nothing.
    computer.agents.delete(shed.id)
    computer.push(shed, 'agent_deleted')
    await pass(MINUTE / 2)
    expect(own.forgot).toEqual([])
    await pass(MINUTE)
    expect(own.forgot).toEqual([shed.id])
  })

  it.each<[string, (id: string) => Set<string> | null]>([
    ['its record is there, which the daemon can\'t read', (id) => new Set([id])], ['what the daemon has is not known', () => null],
  ])('one that the daemon says it has nothing of keeps its words while %s', async (_, has) => {
    const agent = computer.agent('shed')
    computer.agent('door')
    await start()
    remains = has(agent.id)
    computer.agents.delete(agent.id)
    computer.push(agent, 'agent_deleted')
    await pass(3 * MINUTE)
    expect(own.forgot).toEqual([])
    // It is deleted after all.
    remains = new Set()
    registry.changed()
    await pass(2 * MINUTE)
    expect(own.forgot).toEqual([agent.id])
  })

  it('one that stopped a day ago is told of no more, and keeps its words', async () => {
    // However long it was at rest before.
    const [shed, door, barn] = [computer.agent('shed', { updatedAt: new Date(NOW - 48 * HOUR).toISOString() }), computer.agent('door'), computer.agent('barn')]
    await start()
    askOnScreen(barn, 'r1', COLOUR)
    await pass()
    for (const agent of [shed, barn]) { computer.stop(agent); computer.push(agent, 'agent_deleted') }
    await pass(23 * HOUR)
    registry.changed()
    await pass(500)
    expect(states!.rows()).toHaveLength(3)
    await pass(2 * HOUR)
    // One that comes back stays.
    Object.assign(barn.row, { status: 'active', activity: { state: 'idle' } })
    registry.changed()
    await pass(500)
    expect([states!.rows().map(({ id }) => id), own.forgot]).toEqual([[door.id, barn.id], []])
    // What was on its screen is not.
    expect(row(barn)!.state).toBe('idle')
  })

  it('one that waits to be started again stays, and nothing is asked for that', async () => {
    const agent = computer.agent('shed')
    computer.agent('door')
    own.kept = [agent.id]
    await start()
    computer.agents.delete(agent.id)
    computer.held.push(agent)
    computer.push(agent, 'agent_deleted')
    await pass(2 * MINUTE)
    const before = asks()
    await pass(10 * MINUTE)
    expect([row(agent)!.state, own.forgot, asks()]).toEqual(['stopped', [], before])
    computer.held = []
    registry.changed()
    await pass(500)
    expect(own.forgot).toEqual([agent.id])
  })

  it('one that stopped more than a day ago is not met any more', async () => {
    const old = computer.agent('shed', { updatedAt: new Date(NOW - 25 * HOUR).toISOString() }), late = computer.agent('door')
    for (const agent of [old, late]) computer.stop(agent)
    await start()
    expect(states!.rows().map(({ id, state }) => [id, state])).toEqual([[late.id, 'stopped']])
  })
})

describe('the words of an agent that nobody saw go', () => {
  const GONE = 'computer-1-barn'
  const purged = (): string[] => news.flatMap((one) => ('purged' in one ? [one.purged] : []))
  const wholes = (): number => computer.asked('agents_list').filter(({ includeStopped }) => includeStopped).length

  it('go once two whole lists a minute apart are without it, and the daemon has nothing of it, and only then is that told', async () => {
    const agent = computer.agent('shed')
    own.kept = [agent.id, GONE]
    await start()
    await pass(MINUTE / 2)
    // Another whole list, sooner.
    computer.stop(agent)
    computer.push(agent, 'agent_deleted')
    await pass(MINUTE / 2 - 1_000)
    expect(wholes()).toBe(2)
    expect([own.forgot, purged()]).toEqual([[], []])
    await pass(MINUTE)
    expect([own.forgot, purged()]).toEqual([[GONE], [GONE]])
    // And then nothing is asked for that.
    const before = lists()
    await pass(10 * MINUTE)
    expect(lists()).toBe(before)
  })

  it.each<[string, () => void]>([
    ['the list has it, though it is none of the person\'s', () => { computer.agent('barn'); registry.guests.add(GONE) }],
    ['the list has it, though it has said nothing', () => { computer.agent('barn', { sessionId: '' }) }],
    ['the list has it as a terminal', () => { computer.agent('barn', { engine: 'terminal' }) }],
    ['the daemon\'s files have it', () => { remains = new Set([GONE]) }],
    ['one of the daemon\'s files can\'t be read', () => { remains = null }],
    ['the list is empty', () => { computer.agents.clear() }],
    ['the list has cloud agents alone', () => { computer.agents.clear(); computer.agent('cloudy', { location: 'cloud', sessionId: undefined, engine: 'jules', cloud: { state: 'working' }, activity: undefined }) }],
    ['the daemon can\'t be reached', () => computer.turnOff()],
    ['the daemon has no list', () => { const { answer } = computer; computer.answer = async (type, payload) => (type === 'agents_list' ? { error: 'BUSY' } : answer.call(computer, type, payload)) }],
  ])('stay where %s, at first or a minute later', async (_, is) => {
    own.kept = [GONE]
    computer.agent('shed')
    await start()
    is()
    await pass(3 * MINUTE)
    states!.close()
    await start()
    await pass(3 * MINUTE)
    expect([...own.forgot, ...purged()]).not.toContain(GONE)
  })

  it('go as a person deletes it also where a registry that can\'t be read was set aside before that', async () => {
    computer.agent('shed')
    own.kept = [GONE, 'computer-1-loft']
    remains!.add(GONE)
    broken = { at: NOW, ids: null }
    await start()
    await pass(HOUR)
    remains!.delete(GONE)
    recordGone(GONE)
    await pass(3 * MINUTE)
    expect(own.forgot).toEqual([GONE])
  })

  it('go at once where the daemon has the record of it taken away while Listen is on, however long ago it stopped', async () => {
    computer.agent('shed')
    own.kept = [GONE, 'computer-1-loft']
    remains!.add(GONE)
    await start()
    remains!.delete(GONE)
    recordGone(GONE)
    await pass(500)
    expect([own.forgot, purged()]).toEqual([[GONE], [GONE]])
  })

  it('stay where one list between two that lack it has it', async () => {
    const agent = computer.agent('shed')
    own.kept = [GONE]
    await start()
    remains!.add(GONE)
    await pass(MINUTE / 2)
    computer.stop(agent)
    computer.push(agent, 'agent_deleted')
    await pass(MINUTE / 2 - 1_000)
    remains!.clear()
    await pass(MINUTE / 2)
    expect(own.forgot).toEqual([])
  })

  it('stay of an agent outside Harness, which no list or file of the daemon\'s has', async () => {
    computer.agent('shed')
    const outside = observedAgentId('claude', 'made-up'), old = '5b1c2d3e-0000-4000-8000-000000000001'
    own.kept = [outside, old]
    await start()
    await pass(3 * MINUTE)
    expect(own.forgot).toEqual([old])
  })

  it('stay of a cloud agent, whose maker\'s service may only be off', async () => {
    computer.agent('shed')
    own.kept = ['cloud_0a1b']
    await start()
    await pass(3 * MINUTE)
    expect(own.forgot).toEqual([])
  })

  it('stay where nobody can say whose there are, and that is said', async () => {
    computer.agent('shed')
    await start({ remains: () => { throw new Error('held: SECRET') } })
    await pass(3 * MINUTE)
    expect(own.forgot).toEqual([])
    expect(logged.filter((line) => line.includes('nobody saw go'))).toHaveLength(1)
  })

  it('go also where it was deleted since, by the first list a day later', async () => {
    const agent = computer.agent('shed')
    own.kept = [GONE]
    remains!.add(GONE)
    await start()
    await pass(HOUR)
    remains!.clear()
    const before = wholes()
    registry.changed()
    await pass(22 * HOUR)
    expect([wholes(), own.forgot]).toEqual([before, []])
    await pass(HOUR)
    end(agent)
    await pass(2 * MINUTE)
    expect([wholes(), own.forgot]).toEqual([before + 2, [GONE]])
    end(agent)
    await pass(MINUTE)
    expect(wholes()).toBe(before + 2)
  })

  it('go 50 a minute at most, and those that could not be taken are tried again', async () => {
    computer.agent('shed')
    own.kept = Array.from({ length: 60 }, (_, i) => `computer-1-b${i}`)
    own.canForget = false
    await start()
    await pass(MINUTE + 500)
    expect([own.forgot, purged()]).toEqual([[], []])
    own.canForget = true
    await pass(MINUTE)
    expect(own.forgot).toHaveLength(50)
    await pass(MINUTE)
    expect(new Set(purged()).size).toBe(60)
    expect(own.kept).toEqual([])
  })
})

it('has an agent\'s last words written before it is told done, and no command of its anywhere', async () => {
  vi.useRealTimers()
  const work = mkdtempSync(join(tmpdir(), 'listen-states-')), folder = join(work, 'chief'), path = join(work, 'talk.jsonl')
  mkdirSync(folder)
  const agent = computer.agent('shed', { activity: { state: 'working' } })
  computer.now = Date.now() - HOUR
  computer.prompt(agent, 'Paint the shed')
  const write = (): void => { appendFileSync(path, `${agent.lines.splice(0).join('\n')}\n`) }
  writeFileSync(path, '')
  write()
  const opened = (): Own => openOwn({ folder, data: work, machine: 'computer-1', source: { list: async () => [{ agent: agent.id, engine: 'claude', session: agent.sessionId, path }], follow: () => () => {} }, stores: () => ({ follow: () => {}, caughtUp: async () => {}, leave: () => {}, close: async () => {} }), log: (line) => { logged.push(line) }, now: Date.now, forgotten: () => undefined })
  const order: string[] = [], pages: OwnNews[] = []
  let real = opened()
  real.follow((one) => { pages.push(one); order.push(...one.messages.map(({ text }) => text)) })
  try {
    await real.settled()
    await start({ own: real })
    states!.follow((one) => { if ('row' in one) order.push(one.row.state) })
    await vi.waitFor(() => expect(row(agent)?.state).toBe('working'))
    computer.call(agent, 'Bash', { command: 'rm -rf ./made-up' })
    write()
    askOnScreen(agent, 'p1', PERMISSION)
    await vi.waitFor(() => expect(row(agent)).toMatchObject({ state: 'asking', question: { isLeave: true } }))
    expect(real.standing(agent.id)).toEqual({ id: expect.any(String) })
    closeOnScreen(agent, 'p1')
    computer.say(agent, 'All is painted.')
    write()
    computer.now = Date.now()
    computer.hand(agent, 'web', 'The door is dry.')
    computer.push(agent, 'turn_ended', { state: 'idle' })
    await vi.waitFor(() => expect(order.at(-1)).toBe('idle'))
    const told = '[m0000000 from web · Claude Code · Mac · FYI] The door is dry.'
    expect(order.slice(-3)).toEqual(['All is painted.', told, 'idle'])
    // Asked for again after a restart, and there once.
    states!.close()
    await real.close()
    real = opened()
    await real.settled()
    const before = computer.asked('agent_messages').length
    await start({ own: real })
    await vi.waitFor(() => expect(row(agent)?.state).toBe('idle'))
    expect(computer.asked('agent_messages').length).toBeGreaterThan(before)
    expect(readFileSync(join(folder, 'events', 'computer-1', `${agent.id}.jsonl`), 'utf8').split(told)).toHaveLength(2)
    const files = (readdirSync(folder, { recursive: true, withFileTypes: true })).filter((one) => one.isFile()).map((one) => readFileSync(join(one.parentPath, one.name), 'utf8'))
    expect(files.length).toBeGreaterThan(1)
    expect(JSON.stringify([files, pages, news, logged])).not.toContain('rm -rf')
  } finally {
    states!.close()
    await real.close()
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    vi.useFakeTimers()
  }
})

describe('the accounts here', () => {
  const used = (week: number): Record<string, unknown> => ({ labels: true, engines: [{ engine: 'claude', accounts: [{ label: 'Work', state: 'ready', week: { usedPercent: week }, readAt: NOW }] }] })
  const weeks = (): number[] => states!.accounts().flatMap(({ limits }) => limits.map((one) => one.used))
  const asked = (): number => computer.asked('accounts_list').length

  it('are read as the line opens and every five minutes, and told of as they are others', async () => {
    computer.accounts = used(40)
    await start()
    expect(states!.accounts()).toEqual([{ name: 'Work', engine: 'Claude Code', limits: [{ window: 'week', used: 40, at: new Date(NOW).toISOString() }] }])
    expect(news).toEqual([{ accounts: true }])
    await pass(5 * MINUTE)
    expect([asked(), news.length]).toEqual([2, 1])
    computer.accounts = used(41)
    await pass(5 * MINUTE)
    expect([weeks(), news.length]).toEqual([[41], 2])
    // They could not be read: what was said last has its time.
    computer.accounts = {}
    await pass(5 * MINUTE)
    expect([weeks(), news.length]).toEqual([[41], 2])
  })

  it('and once an agent stops at a limit or fails', async () => {
    const [shed, door] = [computer.agent('shed'), computer.agent('door')]
    await start()
    const before = asked()
    stand(shed, 'working')
    end(shed, { lastTurn: 'failed' })
    await pass(5_000)
    expect(asked()).toBe(before + 1)
    own.tell(door.id, { messages: [{ n: 1, at: new Date(NOW).toISOString(), from: 'harness', text: "You've hit your session limit · resets 11:30am" }] })
    await pass(5_000)
    expect(asked()).toBe(before + 2)
  })
})
