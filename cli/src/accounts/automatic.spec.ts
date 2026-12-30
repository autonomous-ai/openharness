import { beforeEach, describe, expect, it } from 'vitest'
import type { AgentView } from '../core/api.js'
import { createAutomatic, FOLLOWED_MAX, QUEUE_MAX, type AutomaticDeps } from './automatic.js'
import type { Look } from './coreDoor.js'
import type { Account, AccountState, Batch, Cooldown, Stop, SwitchEnd, SwitchWhy } from './types.js'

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
/** Agents the core has whose engine it doesn't see now: as it starts again, or stopped. */
let parked: Set<string>
/** What the switch's own check says of each agent going to the batch's account: null, that it can go. */
let checks: Record<string, { why: SwitchWhy } | null>
/** What each agent's switch came to, as the switcher's row says; and each batch the queue keeps, as it last said. */
let states: Record<string, AccountState>, kept: unknown[]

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
      state: (agentId) => states[agentId] ?? null,
      check: async (row) => checks[row.agentId] ?? null,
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
    isThere: async (agentId) => parked.has(agentId) || agents.some(({ row }) => row.agentId === agentId),
    turns: (hear) => {
      heard = hear
      return { follow: (agentIds) => { followed = [...agentIds] } }
    },
    stillOn: async () => stillOn,
    now: () => now,
    log: (line) => { logged.push(line) },
    kept: (batch) => { kept.push(batch) },
    ...over,
  }
}

beforeEach(() => {
  now = NOW; stillOn = true; parked = new Set(); checks = {}
  asked = []; states = {}; kept = []; dropped = 0; taken = new Set(); logged = []; agents = []; looks = {}; picked = {}; limits = []; followed = []; agentsFail = null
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

    // Its background commands are the switch's to end (switcher.ts, #5926): none is agreed to here.
    it('switches that agent with its stop, to the next account', async () => {
      const stop = stopOf('a')
      automatic.stop(row('a'), stop)
      expect(asked.map(({ want }) => want)).toEqual([{ row: row('a'), stop, to: null, by: 'auto' }])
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
      expect(asked.map(({ want }) => want)).toEqual([{ row: row('a'), stop: null, to: null, by: 'auto' }])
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
      expect(asked.map(({ want }) => want)).toEqual([{ row: row('x', { engine: 'codex' }), stop, to: null, by: 'auto' }])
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

// Use an account for the running agents too (#5820): the person's Move all puts the agents on other accounts in this one
// queue, each a hand switch to the account they picked, one after another, ahead of the automatic ones.
describe('Move all', () => {
  const TO: Account = { id: 'acc-l', engine: 'claude', home: '/h/l', name: 'vinkent', made: true, key: L, number: 2 }
  const move = (moveId = 'm1', over: Partial<Parameters<typeof automatic.moveAll>[0]> = {}) =>
    automatic.moveAll({ engine: 'claude', to: TO, moveId, at: NOW, now: false, ...over })

  it('asks for each agent on another account, as a tap to that account, one after another, whatever the automatic setting', async () => {
    agents = [on('a'), on('b', 'm'.repeat(16)), on('c', L)]
    expect(await move()).toBe(2)
    await settle()
    expect(asked.map(({ want }) => want)).toEqual([{ row: row('a'), stop: null, to: TO, by: 'tap', mayEnd: 0, named: true }])
    expect(automatic.batch('claude')).toMatchObject({ moveId: 'm1', to: 'acc-l', left: 2, moved: [], stayed: [] })
    await done()
    expect(ids()).toEqual(['a', 'b'])
    await done()
    expect(automatic.batch('claude')).toMatchObject({ left: 0, moved: ['a', 'b'], stayed: [] })
    expect(automatic.left('claude')).toBe(0)
    expect(logged).toEqual(['[accounts] move all · claude · started · 2', '[accounts] move all · claude · ended · 2 moved · 0 stayed'])
  })

  it('the same request twice moves each once; a new one takes the place of what has not begun', async () => {
    agents = [on('a'), on('b'), on('c')]
    void move(); await move()
    await settle()
    expect(ids()).toEqual(['a'])
    expect(await move('m2')).toBe(2)
    await done()
    await done()
    await done()
    expect(ids()).toEqual(['a', 'b', 'c'])
    expect(automatic.batch('claude')).toMatchObject({ moveId: 'm2', moved: ['b', 'c'] })
  })

  it('counts and moves none on that account, a guest\'s, one on an API key or a local model, nor another engine\'s', async () => {
    agents = [on('a', L), on('b', K, { guest: 'g' }), on('c', null), on('d', K, { grid: {} as AgentView['grid'] }), on('e', K, { engine: 'codex' })]
    expect(await move()).toBe(0)
    await settle()
    expect([asked, automatic.batch('claude')]).toEqual([[], null])
  })

  // Codex agents switch as Claude Code's (#5900): Move all of Codex moves them.
  it('moves a Codex agent in Codex\'s own batch', async () => {
    agents = [on('a', L), on('e', K, { engine: 'codex' })]
    expect(await automatic.moveAll({ engine: 'codex', to: { ...TO, engine: 'codex' }, moveId: 'm', at: NOW, now: false })).toBe(1)
  })

  it('one the switch leaves stays, with the switch\'s own reason: unsent text is never cleared', async () => {
    agents = [on('a'), on('b')]
    await move()
    await settle()
    states.a = { show: 'refused', why: 'draft' }
    await done('refused')
    states.b = { show: 'refused', why: 'commands', commands: 2 }
    await done('refused')
    expect(automatic.batch('claude')).toMatchObject({ left: 0, moved: [], stayed: [{ agentId: 'a', why: 'draft' }, { agentId: 'b', why: 'commands' }] })
  })

  // Codex refused one there (#5900): back where it was, the batch's line says so, and where; one left there, nowhere.
  it('one Codex refused on that account stays with the account it is back on, and one still there with none', async () => {
    agents = [on('a', K, { engine: 'codex' }), on('b', K, { engine: 'codex' })]
    expect(await automatic.moveAll({ engine: 'codex', to: { ...TO, engine: 'codex' }, moveId: 'm', at: NOW, now: false })).toBe(2)
    await settle()
    states.a = { show: 'refused', why: 'lab_refused', from: 'acc-k', to: TO.id, back: true }
    await done('went_back')
    states.b = { show: 'refused', why: 'lab_refused', from: 'acc-k', to: TO.id }
    await done('went_back')
    expect(automatic.batch('codex')?.stayed).toEqual([{ agentId: 'a', why: 'lab_refused', from: 'acc-k' }, { agentId: 'b', why: 'lab_refused' }])
  })

  it('goes past the background commands it read, as the person was told they stop', async () => {
    agents = [on('a'), on('b')]
    looks = { a: { ...IDLE, commands: 2 } }
    await move()
    await settle()
    await done()
    await done()
    expect(asked.map(({ want }) => want.mayEnd)).toEqual([2, 0])
  })

  it('Now: a working one is not waited for; its turn is stopped and it moves at once', async () => {
    agents = [on('a'), on('b')]
    looks = { a: { ...WORKING, commands: 1 }, b: { ...IDLE, state: 'asks' } }
    await move('m1', { now: true })
    await settle()
    expect(asked.map(({ want }) => want)).toEqual([{ row: row('a'), stop: null, to: TO, by: 'tap', mayEnd: 1, named: true, now: true }])
    await done()
    await done()
    expect([ids(), automatic.batch('claude')?.moved]).toEqual([['a', 'b'], ['a', 'b']])
  })

  it('a working one goes when its turn ends, the idle ones meanwhile', async () => {
    agents = [on('a'), on('b')]
    looks = { a: WORKING }
    await move()
    await settle()
    expect([ids(), followed]).toEqual([['b'], ['a']])
    await done()
    looks = {}
    heard.ended('a')
    await settle()
    await done()
    expect([ids(), automatic.batch('claude')?.moved]).toEqual([['b', 'a'], ['b', 'a']])
  })

  it('with that account at its limit midway, the rest stay and are not asked for', async () => {
    agents = [on('a'), on('b'), on('c')]
    await move()
    await settle()
    states.a = { show: 'refused', why: 'no_room' }
    await done('refused')
    expect(ids()).toEqual(['a'])
    expect(automatic.batch('claude')).toMatchObject({ left: 0, stayed: [{ agentId: 'a', why: 'no_room' }, { agentId: 'b', why: 'no_room' }, { agentId: 'c', why: 'no_room' }] })
  })

  it('Now, with that account signed out midway: no later agent\'s turn is stopped, and the rest stay', async () => {
    agents = [on('a'), on('b'), on('c')]
    looks = { a: WORKING, b: WORKING, c: WORKING }
    await move('m1', { now: true })
    await settle()
    states.a = { show: 'refused', why: 'signed_out' }
    await done('refused')
    expect(ids()).toEqual(['a'])
    expect(automatic.batch('claude')).toMatchObject({ left: 0, stayed: [{ agentId: 'a', why: 'signed_out' }, { agentId: 'b', why: 'signed_out' }, { agentId: 'c', why: 'signed_out' }] })
  })

  // #6398: the person was told that all of their work stops. Each want has the consent, given as its own move begins.
  describe('Now, with all of their work', () => {
    const names = (count: number): string[] => Array.from({ length: count }, (_, i) => `a${i + 1}`)
    const all = () => move('m1', { now: true, ...{ stopsWork: true } })
    const consents = (): boolean[] => asked.map(({ want }) => 'stopsWork' in want)
    const end = async (agentId: string, how: SwitchEnd = 'done'): Promise<void> => {
      if (how === 'done') agents.find(({ row: its }) => its.agentId === agentId)!.key = L
      open().find(({ want }) => want.row.agentId === agentId)!.end(how)
      await settle()
    }

    it('40 agents by one press: four side by side, each asked for once, whatever it does', async () => {
      const team = names(40), states: Look[] = [WORKING, { ...IDLE, state: 'asks' }, { ...IDLE, state: 'draft' }, { ...IDLE, commands: 3 }, { ...IDLE, state: 'unreadable' }]
      agents = team.map((agentId) => on(agentId))
      looks = Object.fromEntries(team.map((agentId, i) => [agentId, states[i % states.length]!]))
      expect(await all()).toBe(40)
      await settle()
      expect(automatic.batch('claude')).toMatchObject({ left: 40, moved: [], stayed: [] })
      const side: number[] = []
      while (open().length && asked.length <= 40) {
        side.push(open().length)
        await done()
      }
      expect([Math.max(...side), side.slice(0, 37).every((count) => count === 4)]).toEqual([4, true])
      expect([...ids()].sort()).toEqual([...team].sort())
      expect(asked.map(({ want }) => want)).toEqual(ids().map((agentId) => expect.objectContaining({ row: row(agentId), to: TO, by: 'tap', now: true, stopsWork: true })))
      expect(automatic.batch('claude')).toMatchObject({ left: 0, moved: expect.arrayContaining(team), stayed: [] })
    })

    it("each is checked as a switch that stops its work: what it does is no reason, and the place's own names it", async () => {
      const told: unknown[][] = [], parted = parts()
      automatic = createAutomatic({ ...parted, switcher: { ...parted.switcher, check: async (...args: unknown[]) => {
        told.push(args.slice(2))
        return checks[(args[0] as AgentView).agentId] ?? null
      } } })
      agents = names(3).map((agentId) => on(agentId))
      checks = { a2: { why: 'signed_out' } }
      await all()
      await settle()
      expect(told[0]).toEqual([expect.any(Number), 'tap', true])
      expect(automatic.batch('claude')!.stayed).toContainEqual({ agentId: 'a2', why: 'signed_out' })
      for (const each of open()) await end(each.want.row.agentId)
    })

    // The person said yes to what ran then (#6398).
    it.each<[string, () => void]>([
      ['in another conversation', () => { agents[4]!.row = { ...agents[4]!.row, sessionId: 'another' } }],
      ['another engine', () => { agents[4]!.row = { ...agents[4]!.row, processIdentity: { pid: 9, startMarker: 'later', executable: 'claude' } } }],
    ])('one that is %s as its turn comes is not stopped: it goes once it rests', async (_, becomes) => {
      agents = names(5).map((agentId) => on(agentId))
      looks = { a5: WORKING }
      await all()
      await settle()
      becomes()
      for (const agentId of names(4)) await end(agentId)
      expect([ids(), automatic.batch('claude')?.left]).toEqual([names(4), 1])
      looks = {}
      heard.ended('a5')
      await settle()
      expect([ids(), consents()]).toEqual([names(5), [true, true, true, true, false]])
      await end('a5')
    })

    it('one that could not be looked at, and waits, is not stopped later', async () => {
      agents = names(2).map((agentId) => on(agentId))
      looks = { a2: new Error('no answer') }
      await all()
      await settle()
      expect(ids()).toEqual(['a1'])
      await end('a1')
      looks = { a2: WORKING }
      heard.ended('a2')
      await settle()
      expect(ids()).toEqual(['a1'])
      looks = {}
      heard.ended('a2')
      await settle()
      expect([ids(), consents()]).toEqual([['a1', 'a2'], [true, false]])
      await end('a2')
    })

    it('one that was not reached is named with the reason, and the others go', async () => {
      agents = names(6).map((agentId) => on(agentId))
      looks = Object.fromEntries(names(6).map((agentId) => [agentId, WORKING]))
      await all()
      await settle()
      expect(ids()).toEqual(names(4))
      states.a2 = { show: 'refused', why: 'two_panes' }
      await end('a2', 'refused')
      for (const agentId of ['a4', 'a1', 'a3', 'a5', 'a6']) await end(agentId)
      expect(automatic.batch('claude')).toMatchObject({ left: 0, moved: ['a4', 'a1', 'a3', 'a5', 'a6'], stayed: [{ agentId: 'a2', why: 'two_panes' }] })
    })

    it('with that account signed out midway: the three beside it end by themselves, and the rest are not asked for', async () => {
      agents = names(6).map((agentId) => on(agentId))
      looks = Object.fromEntries(names(6).map((agentId) => [agentId, WORKING]))
      await all()
      await settle()
      expect(open()).toHaveLength(4)
      states.a1 = { show: 'refused', why: 'signed_out' }
      await end('a1', 'refused')
      expect(ids()).toEqual(names(4))
      for (const agentId of ['a2', 'a3', 'a4']) await end(agentId)
      const batch = automatic.batch('claude')!
      expect([batch.left, batch.moved, batch.stayed.map(({ agentId }) => agentId).sort()]).toEqual([0, ['a2', 'a3', 'a4'], ['a1', 'a5', 'a6']])
      expect(new Set(batch.stayed.map(({ why }) => why))).toEqual(new Set(['signed_out']))
    })

    it('agents that began after the press are not touched', async () => {
      agents = names(5).map((agentId) => on(agentId))
      await all()
      agents.push(on('later'))
      looks = { later: WORKING }
      await settle()
      while (open().length) await done()
      expect([...ids()].sort()).toEqual(names(5))
      expect(consents()).toEqual(Array(5).fill(true))
      expect(automatic.batch('claude')).toMatchObject({ left: 0, stayed: [] })
    })

    it('Stop drops what has not begun, and the four under way end', async () => {
      agents = names(6).map((agentId) => on(agentId))
      await all()
      await settle()
      automatic.stopAll('claude')
      expect(automatic.left('claude')).toBe(4)
      while (open().length) await done()
      expect([ids(), automatic.batch('claude')]).toEqual([names(4), expect.objectContaining({ left: 0, moved: names(4) })])
    })

    // The consent ends with the service: what is kept has none, and none of the four under way is lost.
    it('after a restart the rest wait for the ends of their turns: nothing kept is a consent', async () => {
      const team = names(6)
      agents = team.map((agentId) => on(agentId))
      looks = Object.fromEntries(team.map((agentId) => [agentId, WORKING]))
      await all()
      await settle()
      expect(open()).toHaveLength(4)
      const saved = JSON.parse(JSON.stringify(kept.at(-1))) as Batch
      expect([saved.now, 'stopsWork' in saved]).toEqual([false, false])
      // It names the four under way.
      expect([[...saved.asked!].sort(), saved.waiting]).toEqual([names(4), ['a5', 'a6']])
      asked = []
      automatic = createAutomatic(parts())
      automatic.restore(saved, TO)
      await settle()
      expect([ids(), [...followed].sort(), automatic.batch('claude')?.left]).toEqual([[], team, 6])
      looks = {}
      for (const agentId of team) heard.ended(agentId)
      await settle()
      while (open().length) await done()
      expect([[...ids()].sort(), consents()]).toEqual([team, Array(6).fill(false)])
    })

    // The switcher goes on by itself with a switch it had begun (switcher.ts `resume`).
    it('after a restart with four under way, none is started twice and each is named: moved, or staying with why', async () => {
      const saved = { engine: 'claude', moveId: 'm1', to: 'acc-l', at: NOW, now: false, waiting: ['a5'], asked: names(4), moved: [], stayed: [] } as unknown as Batch
      agents = [on('a1', L), ...['a2', 'a3', 'a4', 'a5'].map((agentId) => on(agentId))]
      states = { a2: { show: 'moving', to: 'acc-l' }, a3: { show: 'waiting', to: 'acc-l' } }
      automatic.restore(saved, TO)
      await settle()
      for (const agentId of ['a2', 'a3']) {
        states[agentId] = { show: 'moved', to: 'acc-l' }
        agents.find(({ row: its }) => its.agentId === agentId)!.key = L
        heard.ended(agentId)
      }
      await settle()
      while (open().length) await done()
      expect(ids()).toEqual(['a4', 'a5'])
      const { left, moved, stayed } = automatic.batch('claude')!
      expect([left, [...moved, ...stayed.map(({ agentId }) => agentId)].sort()]).toEqual([0, names(5)])
      expect(moved).toEqual(expect.arrayContaining(['a1', 'a4', 'a5']))
    })
  })

  // Its first agent's turn there was refused as the login could not be renewed (#6030): the switch's check reads it signed
  // out from then on, and none of the rest is asked for.
  it('Now, with that account\'s login found to no longer work midway: no later agent\'s turn is stopped, and the rest stay', async () => {
    agents = [on('a'), on('b'), on('c')]
    looks = { a: WORKING, b: WORKING, c: WORKING }
    await move('m1', { now: true })
    await settle()
    states.a = { show: 'refused', why: 'login_expired' }
    await done('refused')
    expect(ids()).toEqual(['a'])
    expect(automatic.batch('claude')).toMatchObject({
      left: 0, stayed: [{ agentId: 'a', why: 'login_expired' }, { agentId: 'b', why: 'login_expired' }, { agentId: 'c', why: 'login_expired' }],
    })
  })

  it('Now, with that account signed out already: no turn is stopped, as each is checked before it is asked for', async () => {
    agents = [on('a'), on('b')]
    looks = { a: WORKING, b: WORKING }
    checks = { a: { why: 'signed_out' }, b: { why: 'signed_out' } }
    await move('m1', { now: true })
    await settle()
    expect([ids(), automatic.batch('claude')]).toEqual([[], { moveId: 'm1', to: 'acc-l', left: 0, moved: [], stayed: [{ agentId: 'a', why: 'signed_out' }, { agentId: 'b', why: 'signed_out' }] }])
  })

  it('Now, one whose account keeps its own history stays with no turn stopped, and the others go (#6416)', async () => {
    agents = [on('a'), on('b')]
    looks = { a: WORKING, b: WORKING }
    checks = { a: { why: 'history_apart' } }
    await move('m1', { now: true })
    await settle()
    expect([ids(), automatic.batch('claude')]).toMatchObject([['b'], { left: 1, stayed: [{ agentId: 'a', why: 'history_apart' }] }])
  })

  it('a reason of the agent\'s own, or one of a moment, is the switch\'s to wait out: it is asked for still', async () => {
    agents = [on('a')]
    checks = { a: { why: 'busy' } }
    await move()
    await settle()
    expect(ids()).toEqual(['a'])
  })

  it('Stop drops what has not begun, and the one under way ends', async () => {
    agents = [on('a'), on('b'), on('c')]
    await move()
    await settle()
    automatic.stopAll('claude')
    expect(automatic.left('claude')).toBe(1)
    await done()
    expect([ids(), automatic.batch('claude')]).toEqual([['a'], expect.objectContaining({ left: 0, moved: ['a'] })])
    expect(logged).toContain('[accounts] move all · claude · stopped · 2')
  })

  it('one the person picked an account for since, one that is gone or already there, is left out; a tap meanwhile wins', async () => {
    agents = [on('a'), on('b'), on('c'), on('d')]
    taken.add('d')
    await move()
    picked.a = NOW + 1
    agents = agents.filter(({ row }) => row.agentId !== 'b')
    agents.find(({ row }) => row.agentId === 'c')!.key = L
    await settle()
    expect(ids()).toEqual([])
    expect(automatic.batch('claude')).toMatchObject({ left: 0, moved: ['c'], stayed: [] })
  })

  it('goes before the automatic moves', async () => {
    automatic.on(true)
    agents = [on('a'), on('b'), on('c', 'm'.repeat(16))]
    cools()
    await settle()
    expect(ids()).toEqual(['a'])
    await move()
    await done()
    expect(ids()).toEqual(['a', 'b'])
    expect(asked[1].want.by).toBe('tap')
  })

  it('agents that cannot be read, or one whose look fails, wait for a turn to end; one no longer that agent is left out', async () => {
    agentsFail = new Error('core gone')
    expect(await move()).toBe(0)
    expect([automatic.batch('claude'), logged]).toEqual([null, ['[accounts] move all · agents not read · Error']])
    agentsFail = null
    let reads = 0
    const parted = parts()
    automatic = createAutomatic({ ...parted, agents: async (engine) => { if (++reads === 2) throw new Error('core gone'); return parted.agents(engine) } })
    agents = [on('a'), on('b')]
    expect(await move()).toBe(2)
    // Asked again for the batch under way, it says the same.
    expect(await move()).toBe(2)
    await settle()
    expect([ids(), followed]).toEqual([['b'], ['a']])
    await done()
    looks = { a: new Error('look failed') }
    heard.ended('a')
    await settle()
    expect([ids(), followed]).toEqual([['b'], ['a']])
    looks = { a: { ...IDLE, state: 'unknown' } }
    heard.ended('a')
    await settle()
    automatic.stopAll('codex')
    expect([ids(), automatic.batch('claude')]).toEqual([['b'], { moveId: 'm1', to: 'acc-l', left: 0, moved: ['b'], stayed: [] }])
  })

  it(`keeps ${QUEUE_MAX} at most, and says how many it left out`, async () => {
    agents = Array.from({ length: QUEUE_MAX + 3 }, (_, i) => on(`a${i}`))
    expect(await move()).toBe(QUEUE_MAX)
    expect(logged).toContain('[accounts] move all · claude · 3 agents left out')
  })

  it('tells what it keeps at each change, and goes on with a batch kept before a restart', async () => {
    agents = [on('a'), on('b')]
    await move()
    await settle()
    await done()
    expect(kept.at(-1)).toEqual({ engine: 'claude', moveId: 'm1', to: 'acc-l', at: NOW, now: false, waiting: [], asked: ['b'], moved: ['a'], stayed: [] })
    const saved: Batch = { engine: 'claude', moveId: 'm1', to: 'acc-l', at: NOW, now: true, waiting: [], asked: ['b'], moved: ['a'], stayed: [] }
    looks = { b: WORKING }
    asked = []
    automatic = createAutomatic(parts())
    automatic.restore(saved, TO)
    await settle()
    // A Now batch goes on as Now.
    expect([ids(), asked.at(-1)?.want.now]).toEqual([['b'], true])
    await done()
    expect(automatic.batch('claude')).toMatchObject({ left: 0, moved: ['a', 'b'] })
    expect(kept.at(-1)).toMatchObject({ waiting: [], asked: [], moved: ['a', 'b'] })
  })

  it('after a restart, waits for an agent whose engine the core sees again a moment later, and moves it once it rests', async () => {
    const saved: Batch = { engine: 'claude', moveId: 'm1', to: 'acc-l', at: NOW, now: false, waiting: ['c'], asked: [], moved: [], stayed: [] }
    parked = new Set(['c'])
    automatic.restore(saved, TO)
    await settle()
    expect([ids(), automatic.batch('claude')?.left, followed]).toEqual([[], 1, ['c']])
    agents = [on('c')]
    heard.rests('c')
    await settle()
    expect(ids()).toEqual(['c'])
  })

  it('one the person or the agent picked an account for meanwhile, its switch under way, is theirs: not asked for again', async () => {
    agents = [on('a')]
    looks = { a: WORKING }
    await move()
    await settle()
    for (const show of ['waiting', 'moving'] as const) {
      states = { a: { show, to: 'acc-x' } }
      heard.ended('a')
      await settle()
    }
    expect([ids(), automatic.batch('claude')]).toEqual([[], { moveId: 'm1', to: 'acc-l', left: 0, moved: [], stayed: [] }])
  })

  it("one the core no longer has is the batch's no more", async () => {
    const saved: Batch = { engine: 'claude', moveId: 'm1', to: 'acc-l', at: NOW, now: false, waiting: ['c'], asked: [], moved: [], stayed: [] }
    automatic.restore(saved, TO)
    await settle()
    expect(automatic.batch('claude')).toMatchObject({ left: 0, moved: [], stayed: [] })
  })
})
