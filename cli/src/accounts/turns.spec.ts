import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentClientError, type Daemon } from '../agentClient/daemon.js'
import { createTurnWatch } from './turns.js'

type Watch = NonNullable<Daemon['watch']>
/** The lines that were opened: whom each follows, and what its daemon does. */
interface Line { ids: string[][]; options: unknown[]; closed: boolean; tell(agentId: string, type: string, payload?: Record<string, unknown>): void; cut(): void }
let lines: Line[], opens: (() => Promise<void>)[], answers: (boolean | Promise<boolean>)[]
let ended: string[], rested: string[], worked: string[], back: number, added: string[][], logged: string[]
let turns: ReturnType<typeof createTurnWatch>

const open = async (): Promise<Daemon> => {
  await opens.shift()?.()
  let heard: Parameters<Watch>[1], lost: Parameters<Watch>[2]
  const line: Line = {
    ids: [], options: [], closed: false,
    tell: (agentId, type, payload = {}) => heard(agentId, { type, payload }),
    cut: () => lost!(new AgentClientError('DISCONNECTED', 'gone')),
  }
  lines.push(line)
  return {
    machineId: 'm', request: vi.fn(), close: () => { line.closed = true },
    watch: async (ids, listener, gone, options) => { heard = listener; lost = gone; line.ids.push(ids); line.options.push(options); return answers.shift() ?? true },
  } as Daemon
}

const heard = {
  open, ended: (agentId: string) => { ended.push(agentId) }, rests: (agentId: string) => { rested.push(agentId) },
  caughtUp: (ids: string[]) => { back++; added.push(ids) }, log: (line: string) => { logged.push(line) },
}
beforeEach(() => {
  vi.useFakeTimers()
  lines = []; opens = []; answers = []; ended = []; rested = []; worked = []; back = 0; added = []; logged = []
  turns = createTurnWatch(heard)
})
afterEach(() => { vi.useRealTimers() })
const settled = () => vi.advanceTimersByTimeAsync(0)

describe('the ends of turns', () => {
  it('are told of the agents it follows, by one line, and nothing else they do is', async () => {
    turns.follow(['a', 'b'])
    await settled()
    expect(lines.map(({ ids }) => ids)).toEqual([[['a', 'b']]])
    lines[0].tell('a', 'agent_activity', { state: 'working' })
    lines[0].tell('a', 'commander_question')
    lines[0].tell('b', 'turn_ended')
    expect([ended, rested]).toEqual([['b'], []])
    // An answered question starts no turn of its own.
    lines[0].tell('a', 'commander_question_close')
    lines[0].tell('b', 'agent_activity', { state: 'idle' })
    expect([ended, rested]).toEqual([['b'], ['a', 'b']])
    expect(back).toBe(1)
  })

  it('others are followed on the same line, and it is closed with the last of them', async () => {
    turns.follow(['a'])
    turns.follow(['a', 'b'])
    turns.follow(['b', 'a', 'c'])
    await settled()
    // As it opened, they were all asked for.
    expect(lines.map(({ ids }) => ids)).toEqual([[['a', 'b', 'c']]])
    turns.follow(['c', 'b', 'a'])
    await settled()
    expect(lines[0].ids).toHaveLength(1)
    turns.follow(['a'])
    turns.follow(['a', 'd'])
    turns.follow(['d'])
    await settled()
    // The ones asked for while the daemon answers go together, after that.
    expect(lines[0].ids.slice(1)).toEqual([['a'], ['d']])
    turns.follow([])
    await settled()
    expect([lines.length, lines[0].closed]).toEqual([1, true])
    turns.follow(['a'])
    await settled()
    expect(lines).toHaveLength(2)
  })

  it('one that ended before its agent was followed is looked for, and not again for one that leaves', async () => {
    turns.follow(['a', 'b'])
    await settled()
    turns.follow(['a'])
    await settled()
    expect(back).toBe(1)
    turns.follow(['a', 'c'])
    await settled()
    expect(back).toBe(2)
  })

  it('a line that is cut is opened again, and what ended meanwhile is looked for', async () => {
    turns.follow(['a'])
    await settled()
    lines[0].cut()
    await vi.advanceTimersByTimeAsync(999)
    expect(lines).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(lines.map(({ ids }) => ids)).toEqual([[['a']], [['a']]])
    expect(back).toBe(2)
    expect(logged).toEqual(["[accounts] turns not followed · AgentClientError DISCONNECTED"])
  })

  it('a daemon that is away is tried six times, less and less often, and at once when it is back', async () => {
    opens = Array.from({ length: 7 }, () => async () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) })
    turns.follow(['a'])
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect([opens.length, logged.length, vi.getTimerCount()]).toEqual([0, 1, 0])
    turns.again()
    await settled()
    expect(lines.map(({ ids }) => ids)).toEqual([[['a']]])
    expect(back).toBe(1)
  })

  it('one that refuses, or is too old to tell them, is closed and tried again', async () => {
    answers = [false]
    turns.follow(['a'])
    await settled()
    expect([lines[0].closed, back, logged]).toEqual([true, 0, ['[accounts] turns not followed · WATCH_REFUSED']])
    await vi.advanceTimersByTimeAsync(1_000)
    expect([lines.length, back]).toEqual([2, 1])
  })

  it('a line that never says it is open is given up, and another is tried', async () => {
    opens = [() => new Promise<void>(() => {})]
    turns.follow(['a'])
    await vi.advanceTimersByTimeAsync(20_000)
    expect([lines.length, logged]).toEqual([0, ['[accounts] turns not followed · AgentClientError TIMEOUT']])
    await vi.advanceTimersByTimeAsync(1_000)
    expect([lines.length, back]).toEqual([1, 1])
  })

  it('nobody followed any more: nothing is tried, and a line that opens late is closed', async () => {
    let opened!: () => void
    opens = [() => new Promise<void>((resolve) => { opened = resolve })]
    turns.follow(['a'])
    await settled()
    turns.follow([])
    opened()
    await settled()
    expect([lines[0].closed, lines[0].ids]).toEqual([true, []])
    opens = [async () => { throw new Error('x') }]
    turns.follow(['a'])
    await settled()
    turns.follow([])
    expect(vi.getTimerCount()).toBe(0)
    turns.again()
    await settled()
    expect(lines).toHaveLength(1)
  })

  it('a line that is cut as its daemon answers is opened again', async () => {
    let cut = true
    turns = createTurnWatch({ rests: vi.fn(),
      open: async () => {
        const daemon = await open()
        return { ...daemon, watch: async (ids, heard, lost) => {
          const follows = await daemon.watch!(ids, heard, lost)
          if (cut) lines[0].cut()
          cut = false
          return follows
        } }
      }, ended: () => {}, caughtUp: () => { back++ }, log: () => {},
    })
    turns.follow(['a'])
    await settled()
    expect(back).toBe(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect([lines.length, back]).toEqual([2, 1])
    // The first one says once more that it is gone.
    lines[0].cut()
    expect([lines[1].closed, vi.getTimerCount()]).toEqual([false, 0])
  })

  it('128 agents at most, the first of those asked for: what one watch takes', async () => {
    turns.follow(Array.from({ length: 200 }, (_, i) => `agent-${i}`))
    await settled()
    expect(lines[0].ids[0]).toHaveLength(128)
    expect(lines[0].ids[0][0]).toBe('agent-0')
  })

  it('says whom it did not follow just before, and after a line that was cut all of them', async () => {
    turns.follow(['a', 'b'])
    await settled()
    turns.follow(['b', 'c'])
    await settled()
    // One that left and is back was not followed meanwhile.
    turns.follow(['a', 'b', 'c'])
    await settled()
    expect(added).toEqual([['a', 'b'], ['c'], ['a']])
    lines[0].cut()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(added.slice(3)).toEqual([['a', 'b', 'c']])
  })

  it('one that ends and runs again while the daemon answers is another run of it, and is looked for', async () => {
    turns.follow(['a'])
    await settled()
    let answer!: (follows: boolean) => void
    answers = [new Promise((resolve) => { answer = resolve })]
    turns.follow(['a', 'b'])
    await settled()
    turns.follow(['b'])
    turns.follow(['a', 'b'])
    answer(true)
    await settled()
    expect(added).toEqual([['a'], ['a', 'b']])
  })

  it('a turn\'s start is told to who asks for it, and is neither an end nor a rest', async () => {
    turns = createTurnWatch({ ...heard, works: (agentId) => { worked.push(agentId) } })
    turns.follow(['a', 'b'])
    await settled()
    lines[0].tell('a', 'agent_activity', { state: 'working' })
    lines[0].tell('b', 'agent_activity', { state: 'idle' })
    lines[0].tell('b', 'agent_activity', { state: 'unknown' })
    lines[0].tell('b', 'turn_ended', { state: 'idle' })
    expect([worked, ended, rested]).toEqual([['a'], ['b'], ['b']])
  })

  it('a prompt is told to who asks for it, and to nobody else', async () => {
    const prompted: string[] = []
    turns.follow(['a'])
    await settled()
    expect(() => lines[0].tell('a', 'user_message')).not.toThrow()
    turns = createTurnWatch({ ...heard, works: (agentId) => { worked.push(agentId) }, prompted: (agentId) => { prompted.push(agentId) } })
    turns.follow(['a', 'b'])
    await settled()
    lines[1].tell('b', 'user_message')
    lines[1].tell('a', 'agent_activity', { state: 'working' })
    expect([prompted, worked, ended, rested]).toEqual([['b'], ['a'], [], []])
  })

  it('asks the daemon for turns only when it is told to, and as any watch when not', async () => {
    turns.follow(['a'])
    await settled()
    expect(lines[0].options).toEqual([undefined])
    turns = createTurnWatch({ ...heard, turnsOnly: true })
    turns.follow(['a'])
    turns.follow(['a', 'b'])
    await settled()
    turns.follow(['b'])
    await settled()
    expect(lines[1].options).toEqual([{ turnsOnly: true }, { turnsOnly: true }])
  })

  it('names in the log whose line it is', async () => {
    opens = [async () => { throw new Error('x') }]
    turns = createTurnWatch({ ...heard, name: 'background' })
    turns.follow(['a'])
    await settled()
    expect(logged).toEqual(['[background] turns not followed · Error'])
  })
})
