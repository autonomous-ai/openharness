import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Send } from './chiefAnswer.js'
import type { Seen } from './chiefHeld.js'
import { REASONS, type Became } from './chiefSend.js'
import { ChiefWaits, seenWith } from './chiefWaits.js'
import type { WordsFate } from './paneDelivery.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const MINUTE = 60_000, HELD: Became = { ok: true, held: true, follow: 'held' }

/** The core, as far as words get in it: it holds them while something stands in the way, and refuses them after three minutes. */
function setup() {
  const agent = { state: 'draft' as Seen['state'] | undefined, coming: false }, typed: string[] = [], tried: string[] = [], logged: string[] = []
  let answers: ((send: Send) => Became | undefined) | undefined
  const waits: ChiefWaits = new ChiefWaits({
    look: async () => agent.state && { state: agent.state, ...(agent.coming && { coming: true as const }) },
    again: async (send) => {
      tried.push(send.text)
      const other = answers?.(send)
      if (other) return other
      typed.push(send.text)
      waits.fated(send.id, 'typed')
      return { ok: true, held: false }
    },
    log: (line) => { logged.push(line) },
  })
  let n = 0
  /** Words that the core took, and holds. */
  const holds = (text: string, agentId = 'a1'): Send => { const send = { id: `s${++n}`, agentId, text }; if (!waits.isBehind(send)) waits.held(send); return send }
  const refuses = (send: Send, reason = 'draft_open', fate: WordsFate = 'refused'): void => waits.fated(send.id, fate, reason)
  return { agent, holds, logged, refuses, tried, typed, waits, set answers(to: typeof answers) { answers = to } }
}

describe('words that the core refused after it had held them', () => {
  it('are typed as soon as the draft is gone, and once', async () => {
    const { agent, holds, logged, refuses, typed, waits } = setup(), send = holds('Paint the door blue.')
    await pass(3 * MINUTE)
    expect(waits.has('a1')).toBe(false)
    refuses(send)
    expect(waits.has('a1')).toBe(true)
    await pass(4 * MINUTE)
    expect(typed).toEqual([])
    agent.state = 'rests'
    await pass(5_000)
    expect([typed, waits.has('a1')]).toEqual([['Paint the door blue.'], false])
    await pass(10 * MINUTE)
    expect(typed).toHaveLength(1)
    expect(logged).toEqual(['[chief] waits · draft_open', '[chief] waits · typed after 245s'])
    expect(vi.getTimerCount()).toBe(0)
  })
  it('wait while it asks something, and go the moment that is over', async () => {
    const { agent, holds, refuses, typed, waits } = setup()
    agent.state = 'waits'
    refuses(holds('Go on.'), 'question_open')
    await pass(MINUTE)
    expect(typed).toEqual([])
    agent.state = 'rests'
    waits.closed('a1')
    await pass(0)
    expect(typed).toEqual(['Go on.'])
  })
  // Typed already, with their Enter held back: once more, and they stand there twice.
  it.each<[string | undefined, WordsFate]>([['enter_withheld', 'refused'], ['agent_gone', 'refused'], ['cancelled', 'refused'], ['paste_failed', 'refused'], [undefined, 'refused'], [undefined, 'unknown'], ['draft_open', 'unknown'], [undefined, 'started']])('are not kept where they may stand in it, or never can: %s, %s', async (reason, fate) => {
    const { agent, holds, tried, waits } = setup()
    waits.fated(holds('Go on.').id, fate, reason)
    agent.state = 'rests'
    await pass(MINUTE)
    expect([waits.has('a1'), tried]).toEqual([false, []])
  })
  it.each(['draft_open', 'permission_open', 'screen_unreadable', 'queue_full', 'queue_expired'])('are kept behind %s', (reason) => {
    const { holds, refuses, waits } = setup()
    refuses(holds('Go on.'), reason)
    expect(waits.has('a1')).toBe(true)
  })
  it('go in the order they were said in, also where the later ones came while the core still had the first', async () => {
    const { agent, holds, refuses, typed, waits } = setup(), first = holds('Go on.')
    holds('Stop.')
    expect(waits.has('a1')).toBe(true)
    holds('And the roof?', 'a2')
    refuses(first)
    holds('Start again.')
    await pass(MINUTE)
    expect(typed).toEqual([])
    agent.state = 'rests'
    await pass(5_000)
    expect(typed).toEqual(['Go on.', 'Stop.', 'Start again.'])
  })
  it('refused once more, they wait on in their place', async () => {
    const world = setup(), { agent, holds, refuses, tried, typed } = world, first = holds('Go on.')
    holds('Stop.')
    refuses(first)
    agent.state = 'working'
    world.answers = () => HELD
    await pass(MINUTE)
    expect(tried).toEqual(['Go on.'])
    refuses(first)
    world.answers = undefined
    await pass(5_000)
    expect(typed).toEqual(['Go on.', 'Stop.'])
  })
  it('and wait on where the look before them says no for now, but not where their question is another', async () => {
    const world = setup(), { agent, holds, refuses, tried, waits } = world
    refuses(holds('Yes.'))
    agent.state = 'rests'
    world.answers = () => ({ ok: false, reason: REASONS.question })
    await pass(11_000)
    expect([tried.length, waits.has('a1')]).toEqual([2, true])
    world.answers = () => ({ ok: false, reason: REASONS.changed, over: 'changed' })
    await pass(5_000)
    expect(waits.has('a1')).toBe(false)
  })
  it.each(['gone', 'stopped'] as const)('are let go of where it is %s', async (state) => {
    const { agent, holds, refuses, tried, waits } = setup()
    refuses(holds('Go on.'))
    holds('Stop.')
    agent.state = state
    await pass(10_000)
    expect([waits.has('a1'), tried, vi.getTimerCount()]).toEqual([false, [], 0])
  })
  it('hold nobody up whom the core forgot: an agent that rests without them for half a minute never gets them', async () => {
    const { agent, holds, typed } = setup()
    agent.state = 'working'
    holds('Go on.')
    holds('Stop.')
    await pass(MINUTE)
    expect(typed).toEqual([])
    agent.state = 'rests'
    await pass(25_000)
    expect(typed).toEqual([])
    await pass(15_000)
    expect(typed).toEqual(['Stop.'])
  })
  it('wait for a day, fifty at most, and nobody asked for all to be forgotten', async () => {
    const { agent, holds, refuses, typed, waits } = setup()
    for (let i = 0; i <= 50; i++) refuses(holds(`Note ${i}.`, `a${i}`))
    expect([waits.has('a0'), waits.has('a1'), waits.has('a50')]).toEqual([false, true, true])
    await pass(MINUTE)
    refuses(holds('Later.', 'b1'))
    waits.forget(Date.now() - 1_000)
    expect([waits.has('a50'), waits.has('b1')]).toEqual([false, true])
    await pass(24 * 60 * MINUTE + 5_000)
    agent.state = 'rests'
    await pass(MINUTE)
    expect([waits.has('b1'), typed]).toEqual([false, []])
    refuses(holds('Go on.'))
    waits.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('have no word of theirs in the log', async () => {
    const { agent, holds, logged, refuses } = setup()
    refuses(holds('Paint the door blue.'))
    holds('And the gate.')
    agent.state = 'rests'
    await pass(5_000)
    expect(logged.join()).not.toMatch(/door|gate|a1|s1/)
  })
})

describe('what another computer sees of it', () => {
  const seen = (state: Seen['state']) => async (): Promise<Seen> => ({ state })
  it('while some wait there they are coming', async () => {
    expect(await seenWith(seen('rests'), async () => true)('m2', 'a1', 0)).toEqual({ state: 'rests', coming: true })
    expect(await seenWith(seen('rests'), async () => false)('m2', 'a1', 0)).toEqual({ state: 'rests' })
  })
  it('one that cannot be asked says nothing for now, but an agent that is gone is gone', async () => {
    expect(await seenWith(seen('rests'), async () => undefined)('m2', 'a1', 0)).toBeUndefined()
    const asked = vi.fn(async () => undefined)
    expect(await seenWith(seen('gone'), asked)('m2', 'a1', 0)).toEqual({ state: 'gone' })
    expect(asked).not.toHaveBeenCalled()
  })
})
