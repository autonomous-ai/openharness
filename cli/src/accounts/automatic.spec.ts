import { beforeEach, describe, expect, it } from 'vitest'
import type { AgentView } from '../core/api.js'
import { createAutomatic, FOLLOWED_MAX, QUEUE_MAX, type AutomaticDeps } from './automatic.js'
import type { Look } from './coreDoor.js'
import type { Cooldown, Stop, SwitchEnd } from './types.js'

const NOW = 1_790_000_000_000, HOUR = 3_600_000
const K = 'k'.repeat(16), L = 'l'.repeat(16)
const IDLE: Look = { state: 'idle', dialog: null, commands: 0 }
const WORKING: Look = { ...IDLE, state: 'working' }

type Want = Parameters<AutomaticDeps['switcher']['ask']>[0]
/** One switch the automatic setting asked for, and how it ends. `closing`: it restarts its agent, so nothing drops it. */
interface Asked { want: Want; open: boolean; closing?: boolean; end(how: SwitchEnd): void }

let now = NOW
let asked: Asked[], dropped: number, taken: Set<string>, logged: string[]
/** The agents here, each on the key of its account. */
let agents: { row: AgentView; key: string | null }[]
let looks: Record<string, Look | Error>, picked: Record<string, number>, limits: Cooldown[]
let heard: Parameters<AutomaticDeps['turns']>[0], followed: string[], agentsFail: Error | null
let automatic: ReturnType<typeof createAutomatic>
/** What the account says of the setting when it is asked, before each move. */
let stillOn: boolean

const row = (agentId: string, over: Partial<AgentView> = {}): AgentView =>
  ({ agentId, engine: 'claude', active: true, model: 'claude-opus-5-5', sessionId: `s-${agentId}`, ...over }) as AgentView
const on = (agentId: string, key: string | null = K, over: Partial<AgentView> = {}) => ({ row: row(agentId, over), key })
const limit = (over: Partial<Cooldown> = {}): Cooldown => ({ engine: 'claude', key: K, window: 'five_hour', until: NOW + HOUR, hitAt: NOW - 1_000, ...over })
const stopOf = (agentId: string, over: Partial<Stop> = {}): Stop =>
  ({ id: `stop-${agentId}`, agentId, engine: 'claude', window: 'five_hour', model: null, resetsAt: NOW + HOUR, at: NOW - 1_000, ...over })
/** The store has [entry], and the automatic setting hears of it. */
const cools = (entry = limit()): void => {
  limits = [...limits.filter((each) => each !== entry), entry]
  automatic.cooled(entry)
}
/** What is waited for has come: every promise that was settled went on. */
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((resolve) => { setImmediate(resolve) }) }
const open = (): Asked[] => asked.filter((each) => each.open)
const ids = (): string[] => asked.map(({ want }) => want.row.agentId)
/** The open switch ends, and the next one is asked for. */
const done = async (how: SwitchEnd = 'done'): Promise<void> => {
  const [one] = open()
  const moved = agents.find(({ row }) => row.agentId === one.want.row.agentId)
  if (moved && how === 'done') moved.key = L
  one.end(how)
  await settle()
}

/** The test's parts, but for [over]. */
function parts(over: Partial<AutomaticDeps> = {}): AutomaticDeps {
  return {
    switcher: {
      ask: (want) => {
        if (taken.has(want.row.agentId) || open().some((each) => each.want.row.agentId === want.row.agentId)) return { error: 'ALREADY' }
        let finish!: (how: SwitchEnd) => void
        const ended = new Promise<SwitchEnd>((resolve) => { finish = resolve })
        const one: Asked = { want, open: true, end: (how) => { one.open = false; finish(how) } }
        asked.push(one)
        return { state: 'moving', ended }
      },
      dropAutomatic: () => {
        dropped++
        for (const each of open()) if (!each.closing) each.end('refused')
      },
    },
    agents: async (engine) => {
      if (agentsFail) throw agentsFail
      return agents.filter(({ row }) => row.engine === engine).map((each) => ({ ...each }))
    },
    look: async ({ agentId }) => {
      const look = looks[agentId] ?? IDLE
      if (look instanceof Error) throw look
      return look
    },
    cooldowns: (at) => limits.filter((each) => each.until > at && each.ended === undefined),
    pickedAt: (agentId) => picked[agentId] ?? 0,
    turns: (hear) => {
      heard = hear
      return { follow: (agentIds) => { followed = [...agentIds] } }
    },
    stillOn: async () => stillOn,
    now: () => now,
    log: (line) => { logged.push(line) },
    ...over,
  }
}

beforeEach(() => {
  now = NOW; stillOn = true
  asked = []; dropped = 0; taken = new Set(); logged = []; agents = []; looks = {}; picked = {}; limits = []; followed = []; agentsFail = null
  automatic = createAutomatic(parts())
})

describe('the automatic setting', () => {
  it('off, or never said, moves nobody: neither at a stop nor at a limit', async () => {
    agents = [on('a'), on('b')]
    cools()
    automatic.stop(row('a'), stopOf('a'))
    await settle()
    automatic.on(true)
    automatic.on(false)
    cools(limit({ hitAt: NOW }))
    automatic.stop(row('b'), stopOf('b'))
    await settle()
    expect([asked, automatic.left('claude')]).toEqual([[], 0])
  })

  describe('at a stop that has a destination', () => {
    beforeEach(() => { automatic.on(true) })

    it('switches that agent with its stop, to the next account, and never ends its background commands', async () => {
      const stop = stopOf('a')
      automatic.stop(row('a'), stop)
      expect(asked.map(({ want }) => want)).toEqual([{ row: row('a'), stop, to: null, by: 'auto', mayEnd: 0 }])
      expect(automatic.left('claude')).toBe(1)
      expect(automatic.left('codex')).toBe(0)
      await done()
      expect(automatic.left('claude')).toBe(0)
    })

    it('asks once for one stop, however often its choice is made again', async () => {
      automatic.stop(row('a'), stopOf('a'))
      await done('refused')
      automatic.stop(row('a'), stopOf('a'))
      await settle()
      expect(ids()).toEqual(['a'])
      // A later stop of the same agent is another.
      automatic.stop(row('a'), stopOf('a', { id: 'later', at: NOW }))
      expect(ids()).toEqual(['a', 'a'])
    })

    it('not of a guest, nor of one the person picked an account for since', async () => {
      picked.b = NOW
      automatic.stop(row('a', { guest: 'guest-1' }), stopOf('a'))
      automatic.stop(row('b'), stopOf('b'))
      await settle()
      expect(asked).toEqual([])
    })

    it('goes with its stop when it waited in the queue for a limit, and is not moved twice', async () => {
      agents = [on('a'), on('b')]
      looks = { b: WORKING }
      cools()
      await settle()
      expect(ids()).toEqual(['a'])
      automatic.stop(row('b'), stopOf('b'))
      expect(asked.map(({ want }) => [want.row.agentId, want.stop?.id ?? null])).toEqual([['a', null], ['b', 'stop-b']])
      await done()
      await done()
      heard.ended('b')
      await settle()
      expect([ids(), automatic.left('claude')]).toEqual([['a', 'b'], 0])
    })
  })

  describe('at a limit, made here or heard', () => {
    beforeEach(() => { automatic.on(true) })

    it('moves the other agents on that account one after another, with no stop, and none on another', async () => {
      agents = [on('a'), on('b'), on('c', L), on('d', K, { engine: 'codex' })]
      cools()
      await settle()
      expect(asked.map(({ want }) => want)).toEqual([{ row: row('a'), stop: null, to: null, by: 'auto', mayEnd: 0 }])
      expect(automatic.left('claude')).toBe(2)
      await done()
      expect(open().map(({ want }) => want.row.agentId)).toEqual(['b'])
      await done()
      expect([ids(), automatic.left('claude')]).toEqual([['a', 'b'], 0])
    })

    it('moves a busy one once its turn ends, and the idle ones meanwhile', async () => {
      agents = [on('a'), on('b'), on('c')]
      looks = { a: WORKING, b: { ...IDLE, state: 'asks' } }
      cools()
      await settle()
      expect([ids(), followed]).toEqual([['c'], ['a', 'b']])
      await done()
      expect([ids(), automatic.left('claude')]).toEqual([['c'], 2])
      looks = {}
      heard.ended('a')
      await settle()
      expect(ids()).toEqual(['c', 'a'])
      await done()
      heard.rests('b')
      await settle()
      await done()
      expect([ids(), automatic.left('claude'), followed]).toEqual([['c', 'a', 'b'], 0, []])
    })

    it('looks again at one whose turn ended while it was looked at', async () => {
      agents = [on('a')]
      let answer!: (look: Look) => void, looked = 0
      const first = new Promise<Look>((resolve) => { answer = resolve })
      automatic = createAutomatic(parts({ look: async () => ++looked === 1 ? first : looked === 2 ? WORKING : IDLE }))
      automatic.on(true)
      cools()
      await settle()
      heard.ended('a')
      answer(WORKING)
      await settle()
      expect([looked, asked]).toEqual([2, []])
      heard.ended('a')
      await settle()
      expect([looked, ids()]).toEqual([3, ['a']])
    })

    it('one whose look fails waits for its turn to end, and the line says so by kind alone', async () => {
      agents = [on('a'), on('b')]
      looks = { a: Object.assign(new Error('gone'), { code: 'DISCONNECTED' }) }
      cools()
      await settle()
      await done()
      expect([ids(), logged]).toEqual([['b'], ['[accounts] automatic · agent not looked at · DISCONNECTED']])
      looks = {}
      heard.ended('a')
      await settle()
      expect(ids()).toEqual(['b', 'a'])
    })

    it('agents that cannot be read: one line, and nobody is moved', async () => {
      agents = [on('a')]
      agentsFail = Object.assign(new Error('no'), { code: 'EIO' })
      cools()
      await settle()
      expect([asked, logged, automatic.left('claude')]).toEqual([[], ['[accounts] automatic · agents not read · EIO'], 0])
    })

    it("a model's limit moves only the agents on that model", async () => {
      agents = [on('a'), on('b', K, { model: 'claude-sonnet-5-5' }), on('c', K, { model: null })]
      cools(limit({ window: 'model', model: 'Opus' }))
      await settle()
      await done()
      expect(ids()).toEqual(['a'])
    })

    it("an agent with an API key, a guest's, one on a local model and one picked by hand after the limit stay", async () => {
      agents = [on('a', null), on('b', K, { guest: 'guest-1' }), on('c', K, { grid: {} as AgentView['grid'] }), on('d'), on('e')]
      picked.d = NOW
      cools()
      await settle()
      await done()
      expect(ids()).toEqual(['e'])
    })

    it('moves them once for one limit, however often it is heard, and not for one met while it was off', async () => {
      automatic.on(false)
      agents = [on('a')]
      const before = limit()
      cools(before)
      automatic.on(true)
      cools(before)
      await settle()
      expect(asked).toEqual([])
      const next = limit({ key: L, hitAt: NOW })
      agents = [on('b', L)]
      cools(next)
      await settle()
      await done()
      cools({ ...next, until: next.until + HOUR })
      agents = [on('c', L)]
      await settle()
      expect(ids()).toEqual(['b'])
      // Once it is over, the next limit of that account is news.
      now = next.until + HOUR + 1
      cools(limit({ key: L, hitAt: now, until: now + HOUR }))
      await settle()
      expect(ids()).toEqual(['b', 'c'])
    })

    it('one that is on another account by the time its turn comes, or whose limit ended, stays', async () => {
      agents = [on('a'), on('b'), on('c'), on('d')]
      cools()
      await settle()
      agents[1].key = L
      await done()
      limits = []
      await done()
      expect([ids(), automatic.left('claude')]).toEqual([['a', 'c'], 0])
    })

    it('a tap, a pick or an agent\'s ask for that agent drops the automatic one', async () => {
      agents = [on('a'), on('b'), on('c'), on('d')]
      cools()
      await settle()
      // As they waited here: the person's own switch of one, and an account picked by hand for another.
      taken.add('b')
      picked.c = NOW
      // The person's switch takes the place of the one under way: the switcher ends the automatic one.
      await done('refused')
      expect(ids()).toEqual(['a', 'd'])
      await done()
      expect(automatic.left('claude')).toBe(0)
    })

    it('turned off midway: the one that restarts ends, and the rest stay', async () => {
      agents = [on('a'), on('b'), on('c')]
      looks = { b: WORKING, c: WORKING }
      cools()
      await settle()
      const [first] = open()
      first.closing = true
      expect(automatic.left('claude')).toBe(3)
      automatic.on(false)
      expect([dropped, open().map(({ want }) => want.row.agentId), automatic.left('claude')]).toEqual([1, ['a'], 1])
      first.end('done')
      heard.ended('b')
      await settle()
      expect([ids(), automatic.left('claude'), followed]).toEqual([['a'], 0, []])
    })

    // A Codex agent switches as a Claude Code one does (#5900): at its own stop, and for its account's limit.
    it('moves a Codex agent at its own stop, and the others on its account for its limit', async () => {
      agents = [on('x', K, { engine: 'codex' }), on('y', K, { engine: 'codex' })]
      const stop = stopOf('x', { engine: 'codex' })
      automatic.stop(row('x', { engine: 'codex' }), stop)
      expect(asked.map(({ want }) => want)).toEqual([{ row: row('x', { engine: 'codex' }), stop, to: null, by: 'auto', mayEnd: 0 }])
      await done()
      cools(limit({ engine: 'codex' }))
      await settle()
      expect(ids()).toEqual(['x', 'y'])
      expect(open().map(({ want }) => [want.row.engine, want.by, want.stop])).toEqual([['codex', 'auto', null]])
    })

    it('turned off on another computer: the account is asked before each move, and the rest stay', async () => {
      agents = [on('a'), on('b'), on('c')]
      cools()
      await settle()
      expect(ids()).toEqual(['a'])
      stillOn = false
      await done()
      await settle()
      expect([ids(), automatic.left('claude'), followed]).toEqual([['a'], 0, []])
    })

    it('200 idle agents move one at a time, and how many are left counts down', async () => {
      agents = Array.from({ length: 200 }, (_, i) => on(`agent-${i}`))
      cools()
      await settle()
      const lefts: number[] = []
      for (let i = 0; i < 200; i++) {
        expect(open()).toHaveLength(1)
        lefts.push(automatic.left('claude'))
        await done()
      }
      expect(lefts).toEqual(Array.from({ length: 200 }, (_, i) => 200 - i))
      expect([asked.length, automatic.left('claude')]).toEqual([200, 0])
    })

    it(`keeps ${QUEUE_MAX} at most, follows the turns of ${FOLLOWED_MAX} of them, and says how many it left out`, async () => {
      agents = Array.from({ length: QUEUE_MAX + 5 }, (_, i) => on(`agent-${i}`))
      looks = Object.fromEntries(agents.map(({ row: { agentId } }) => [agentId, WORKING]))
      cools()
      await settle()
      expect([automatic.left('claude'), followed.length, logged]).toEqual([QUEUE_MAX, FOLLOWED_MAX, ['[accounts] automatic · 5 agents left out']])
      // The turns of one that comes into the window may have ended before it: it is looked at again.
      looks['agent-0'] = IDLE
      heard.ended('agent-0')
      await settle()
      await done()
      expect(followed).toContain(`agent-${FOLLOWED_MAX}`)
      looks[`agent-${FOLLOWED_MAX}`] = IDLE
      heard.caughtUp()
      await settle()
      expect(ids()).toEqual(['agent-0', `agent-${FOLLOWED_MAX}`])
    })

    it('a line to the daemon that is back looks at every busy one again', async () => {
      agents = [on('a'), on('b')]
      looks = { a: WORKING, b: WORKING }
      cools()
      await settle()
      heard.caughtUp()
      await settle()
      expect(asked).toEqual([])
      looks = {}
      heard.caughtUp()
      await settle()
      expect(ids()).toEqual(['a'])
    })
  })
})
