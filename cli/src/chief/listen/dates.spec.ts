import { beforeEach, describe, expect, it } from 'vitest'
import type { Daemon } from '../../agentClient/daemon.js'
import { Turns } from './dates.js'
import type { KeptLine } from './kept.js'
import { FakeComputer, type FakeAgent } from './testing/fakeHarness.js'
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

  it('is that of a long turn\'s row for what begins the row, and not for a call that is only made again there', async () => {
    const first = computer.now, long = 'and so on '.repeat(25)
    computer.prompt(agent, 'a long job')
    for (let i = 0; i < 60; i++) { computer.now += 59_000; computer.call(agent, 'Bash', { command: `step ${i} ${long}` }) }
    computer.call(agent, 'Bash', { command: 'git status' })
    computer.say(agent, 'Done.')
    const said = await all(), dates = await new Turns(line, agent.sessionId).datesOf(said, 0)
    expect(dates.size).toBeGreaterThan(3)
    for (const [i, at] of dates) expect((at - first) / 60_000).toBeCloseTo(i === 0 ? 0 : i - 1 + 59 / 60, 1)
    // The same call early on, which the index does not have there: it had been cut.
    said.splice(3, 0, { from: 'tool', text: 'Bash git status' })
    const again = await new Turns(line, agent.sessionId).datesOf(said, 0)
    expect(again.has(3)).toBe(false)
    expect(again.size).toBe(dates.size)
  })

  it('ends with the time asked for, also in the middle of a long turn', async () => {
    const long = 'and so on '.repeat(25)
    computer.turn(agent, 'the day before', 'ok')
    computer.prompt(agent, 'a long job')
    for (let i = 0; i < 60; i++) { computer.now += 59_000; computer.call(agent, 'Bash', { command: `step ${i} ${long}` }) }
    const said = await all(), until = computer.now - 30 * 60_000, turns = new Turns(line, agent.sessionId), dates = await turns.datesOf(said, until)
    expect(Math.min(...dates.values())).toBeGreaterThanOrEqual(until)
    expect(dates.size).toBeGreaterThan(1)
    expect(await turns.hasMore(until)).toBe(false)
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
    for (let i = 0; i < 3; i++) { computer.now += 3_600_000; computer.turn(agent, 'Hourly: look at the open pull requests and say what is stuck', `ok ${i}`) }
    computer.turn(agent, '[from lead · Codex · Mac 2, the harness that started you. It reads your answer itself.]\n\nmerge', 'ok')
    expect(await new Turns(line, agent.sessionId).lastFromPerson(100)).toBe(at)
  })

  it('is when they gave a long order again, whenever they wanted it', async () => {
    for (const minutes of [0, 130, 7, 45]) { computer.now += minutes * 60_000; computer.turn(agent, 'please run the whole test suite again and tell me what fails', 'ok') }
    expect(await new Turns(line, agent.sessionId).lastFromPerson(100)).toBe(computer.now - 2_000)
  })

  it('is never when they never did, and is looked for only so far', async () => {
    computer.turn(agent, 'make it blue', 'ok')
    for (let i = 0; i < 9; i++) computer.turn(agent, `[m1a2b3c4 from web · Codex · Mac 2]\n${i}`, 'ok')
    expect(await new Turns(line, agent.sessionId).lastFromPerson(5)).toBeNull()
    expect(await new Turns(line, 'nobody').lastFromPerson(5)).toBeNull()
  })
})

describe('what came after what is kept, in a conversation its agent left', () => {
  const kept = (...lines: string[]): KeptLine[] => lines.map((line, n) => ({ n, at: '', from: line.split(': ')[0] as KeptLine['from'], text: line.slice(line.indexOf(': ') + 2) }))
  const after = async (...lines: string[]): Promise<string[]> => (await new Turns(line, agent.sessionId).after(kept(...lines), computer.now)).map(({ ask, tools, answer }) => [ask, tools, answer].join(' / '))

  it('is what a turn went on to do and say, and every turn after it, whatever the time that is kept says', async () => {
    computer.turn(agent, 'one', 'The first answer.')
    computer.prompt(agent, 'two')
    computer.call(agent, 'Bash', { command: 'npm test' })
    computer.say(agent, 'The tests run.', false)
    computer.call(agent, 'Bash', { command: 'npm run build' })
    computer.say(agent, 'Both are green.')
    computer.turn(agent, 'three', 'The third answer.')
    const last = ['three /  / The third answer.']
    expect(await after('person: two', 'tool: Bash npm test', 'agent: The tests run.')).toEqual([' / Bash npm run build / Both are green.', ...last])
    expect(await after('agent: The tests run.', 'tool: Bash npm run build')).toEqual([' /  / Both are green.', ...last])
    expect(await after('agent: The first answer.', 'person: two')).toEqual([' / Bash npm test\nBash npm run build / The tests run.\nBoth are green.', ...last])
    expect(await after('person: one', 'agent: The first answer.')).toEqual(['two / Bash npm test\nBash npm run build / The tests run.\nBoth are green.', ...last])
    expect(await after('person: three', 'agent: The third answer.')).toEqual([])
  })

  it('is told by the time of a call that is made again and again, and by that alone where nothing is found', async () => {
    const at: number[] = []
    for (let i = 0; i < 4; i++) { at.push(computer.now); computer.prompt(agent, 'continue'); computer.call(agent, 'Bash', { command: 'npm test' }); computer.say(agent, 'ok'); computer.now += 600_000 }
    const said = async (lines: string[], time: number): Promise<number[]> => (await new Turns(line, agent.sessionId).after(kept(...lines), time)).map((turn) => (turn.at - at[0]) / 603_000)
    expect(await said(['person: continue', 'tool: Bash npm test', 'agent: ok'], at[1] + 2_000)).toEqual([2, 3])
    expect(await said(['person: continue'], at[1])).toEqual([1, 2, 3])
    expect(await said(['person: something else'], at[1] + 2_000)).toEqual([2, 3])
    // A clock that was a day behind as it was written: by the words all the same.
    computer.turn(agent, 'and now', 'The very last answer.')
    expect(await said(['person: and now', 'agent: The very last answer.'], at[0] - 86_400_000)).toEqual([])
  })
})
