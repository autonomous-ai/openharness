import { beforeEach, describe, expect, it } from 'vitest'
import type { Daemon } from '../../agentClient/daemon.js'
import { Turns } from './dates.js'
import { FakeComputer, type FakeAgent } from './fakeHarness.js'
import { saidIn, type Said } from './history.js'

let computer: FakeComputer
let agent: FakeAgent
let line: Daemon
beforeEach(async () => {
  computer = new FakeComputer('m')
  agent = computer.agent('api')
  line = await computer.open()
})
const all = async (): Promise<Said[]> => saidIn((await line.request('session_get', { sessionId: agent.sessionId, limit: 1e6 })).events as never, computer.now).said
/** Each prompt that was dated: its words and how long after the first turn it came. */
const dated = async (said: readonly Said[], dates: ReadonlyMap<number, number>, first: number): Promise<string[]> => [...dates].sort(([a], [b]) => a - b).map(([i, at]) => `${said[i].text} +${(at - first) / 1_000}`)

describe('when each prompt came', () => {
  it('is when its turn began, the same words each at their own time', async () => {
    const first = computer.now
    for (const words of ['go', 'continue', 'continue', '[m1a2b3c4 from web · Codex · Mac 2]\nmerge', 'continue']) { computer.turn(agent, words, 'ok'); computer.now += 58_000 }
    const said = await all()
    expect(await dated(said, await new Turns(line, agent.sessionId).datesOf(said, 0), first)).toEqual(['go +0', 'continue +60', 'continue +120', '[m1a2b3c4 from web · Codex · Mac 2]\nmerge +180', 'continue +240'])
  })

  it('is not told for one the index has no words of, nor of one from before the time asked for', async () => {
    const first = computer.now
    computer.turn(agent, 'long ago', 'ok')
    computer.now += 3_600_000
    computer.turn(agent, 'one', 'ok')
    computer.turn(agent, 'Another Claude session sent a message: <agent-message from="a">done</agent-message>', 'ok')
    computer.turn(agent, 'two', 'ok')
    const said = await all()
    expect((await dated(said, await new Turns(line, agent.sessionId).datesOf(said, first + 60_000), first)).map((one) => one.split(' ')[0])).toEqual(['one', 'two'])
  })

  it('goes on from the newer part to the older, over pages of turns', async () => {
    const first = computer.now
    for (let i = 0; i < 30; i++) computer.turn(agent, `ask ${i}`, 'long words '.repeat(900))
    const said = await all(), turns = new Turns(line, agent.sessionId), half = said.length / 2
    const newer = await turns.datesOf(said.slice(half), 0), older = await turns.datesOf(said.slice(0, half), 0)
    expect([...older.values(), ...newer.values()].sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => first + i * 2_000))
    expect(computer.asked('session_tail').length).toBeGreaterThan(3)
  })

  it('asks for each page once, read ahead or not', async () => {
    for (let i = 0; i < 30; i++) computer.turn(agent, `ask ${i}`, 'long words '.repeat(900))
    const said = await all(), turns = new Turns(line, agent.sessionId)
    await Promise.all([turns.reach(0), turns.datesOf(said, 0), turns.at(29)])
    const pages = computer.asked('session_tail').map(({ beforeTurn }) => beforeTurn)
    expect(new Set(pages).size).toBe(pages.length)
  })

  it('is unknown where the computer keeps no index', async () => {
    const said = [{ from: 'person' as const, text: 'a', prompt: 'a' }]
    expect(await new Turns({ request: async () => ({ error: 'SERVICE_UNAVAILABLE' }) }, 's').datesOf(said, 0)).toEqual(new Map())
  })
})

describe('when the person last wrote', () => {
  it('is past the words of agents, programs and schedules', async () => {
    const at = computer.now
    computer.turn(agent, 'make it blue', 'ok')
    for (let i = 0; i < 3; i++) computer.turn(agent, 'Hourly: look at the open pull requests and say what is stuck', `ok ${i}`)
    computer.turn(agent, '[from lead · Codex · Mac 2, the harness that started you. It reads your answer itself.]\n\nmerge', 'ok')
    expect(await new Turns(line, agent.sessionId).lastFromPerson(100)).toBe(at)
  })

  it('is never when they never did, and is looked for only so far', async () => {
    computer.turn(agent, 'make it blue', 'ok')
    for (let i = 0; i < 9; i++) computer.turn(agent, `[m1a2b3c4 from web · Codex · Mac 2]\n${i}`, 'ok')
    expect(await new Turns(line, agent.sessionId).lastFromPerson(5)).toBeNull()
    expect(await new Turns(line, 'nobody').lastFromPerson(5)).toBeNull()
  })
})
