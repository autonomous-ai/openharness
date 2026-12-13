import { describe, expect, it } from 'vitest'
import type { NoticeKind } from '../lib/dialNotice.js'
import { NoticeReminder, REMIND_AGENTS_MAX, REMIND_EVERY_MS, REMIND_WINDOW_MS } from './noticeReminder.js'

interface Card { id: string; line: string; kind: NoticeKind }

const card = (n: number, kind: NoticeKind = 'waiting', line = `Waiting · Merge ${n}? · Suggest: merge`): Card =>
  ({ id: n.toString(16).padStart(8, '0'), line, kind })

function setup() {
  const clock = { now: 5_000_000 }
  const counts = { reminded: 0, closed: 0, rang: 0 }
  const reminder = new NoticeReminder({ now: () => clock.now, counted: (what) => { counts[what] += 1 } })
  const stop = (agentId: string, over: Partial<Parameters<NoticeReminder['stopped']>[1]> = {}) =>
    reminder.stopped(agentId, { attached: true, again: false, clarify: false, cards: [card(1)], ...over })
  return { clock, counts, reminder, stop }
}

describe('the reminder of an agent’s open cards', () => {
  it('reminds an agent with an open waiting or plain card, oldest first, at most ten, 80-letter heads', () => {
    const { counts, stop } = setup()
    const long = `Waiting · ${'a'.repeat(100)}`
    const cards = [card(1, 'waiting', long), card(2, 'proceeding'), card(3, 'plain', 'Pick a\nname'),
      ...Array.from({ length: 10 }, (_, i) => card(10 + i))]
    const answer = stop('agent-1', { cards })
    expect(answer).toEqual({ cards: [
      { id: '00000001', head: `Waiting · ${'a'.repeat(69)}…` },
      { id: '00000003', head: 'Pick a name' },
      ...Array.from({ length: 8 }, (_, i) => ({ id: card(10 + i).id, head: card(10 + i).line })),
    ] })
    expect([...(answer as { cards: { head: string }[] }).cards[0].head]).toHaveLength(80)
    expect(counts.reminded).toBe(1)
  })

  it('no reminder for each reason, in order', () => {
    const { counts, reminder, stop } = setup()
    expect(stop('a', { attached: false, cards: [], again: true, clarify: true })).toEqual({ why: 'no_dial' })
    expect(stop('a', { cards: [], again: true })).toEqual({ why: 'none_open' })
    expect(stop('a', { cards: [card(1, 'proceeding')], again: true })).toEqual({ why: 'none_open' })
    reminder.looked('a')
    expect(stop('a', { again: true, clarify: true })).toEqual({ why: 'looked' })
    expect(stop('b', { again: true, clarify: true })).toEqual({ why: 'again' })
    expect(stop('b', { clarify: true })).toEqual({ why: 'clarify' })
    expect(stop('b')).toHaveProperty('cards')
    reminder.turnMarked('b')
    expect(stop('b')).toEqual({ why: 'recent' })
    expect(counts).toEqual({ reminded: 1, closed: 0, rang: 0 })
  })

  it('once in 30 minutes, the person present or not', () => {
    const { clock, counts, stop } = setup()
    expect(stop('a')).toHaveProperty('cards')
    clock.now += REMIND_EVERY_MS - 1
    expect(stop('a')).toEqual({ why: 'recent' })
    expect(stop('b')).toHaveProperty('cards')
    clock.now += 1
    expect(stop('a')).toHaveProperty('cards')
    expect(counts.reminded).toBe(3)
  })

  it('a turn mark clears what it looked at', () => {
    const { reminder, stop } = setup()
    reminder.rang('a', false)
    expect(stop('a')).toEqual({ why: 'looked' })
    reminder.turnMarked('a')
    reminder.closed('b', 0)
    expect(stop('b')).toEqual({ why: 'looked' })
    expect(stop('a')).toHaveProperty('cards')
  })

  it('counts closed and rang only in the window, which ends at its next stop, its turn mark or 10 minutes', () => {
    const { clock, counts, reminder, stop } = setup()
    // Before any reminder: no window.
    reminder.closed('a', 2)
    reminder.rang('a', true)
    expect(counts).toEqual({ reminded: 0, closed: 0, rang: 0 })
    reminder.turnMarked('a')

    // In the window: each card closed counts, a shown ring counts once, a ring not shown counts nothing.
    expect(stop('a')).toHaveProperty('cards')
    reminder.closed('a', 3)
    reminder.rang('a', true)
    reminder.rang('a', false)
    reminder.closed('other', 1)
    reminder.rang('other', true)
    expect(counts).toEqual({ reminded: 1, closed: 3, rang: 1 })

    // Its next stop ends it, a no included.
    expect(stop('a', { again: true })).toEqual({ why: 'looked' })
    reminder.closed('a', 1)
    reminder.rang('a', true)
    expect(counts).toEqual({ reminded: 1, closed: 3, rang: 1 })

    // Its turn mark ends it.
    clock.now += REMIND_EVERY_MS
    reminder.turnMarked('a')
    expect(stop('a')).toHaveProperty('cards')
    reminder.turnMarked('a')
    reminder.closed('a', 1)
    expect(counts).toEqual({ reminded: 2, closed: 3, rang: 1 })

    // 10 minutes end it.
    clock.now += REMIND_EVERY_MS
    reminder.turnMarked('a')
    expect(stop('a')).toHaveProperty('cards')
    clock.now += REMIND_WINDOW_MS - 1
    reminder.closed('a', 1)
    clock.now += 1
    reminder.closed('a', 1)
    reminder.rang('a', true)
    expect(counts).toEqual({ reminded: 3, closed: 4, rang: 1 })
  })

  it('holds at most 64 agents in each memory', () => {
    const agents = Array.from({ length: REMIND_AGENTS_MAX + 1 }, (_, i) => `agent-${i}`)

    // What each looked at: the first agent's is forgotten, the second's kept.
    const looked = setup()
    for (const agentId of agents) looked.reminder.looked(agentId)
    expect(looked.stop('agent-1')).toEqual({ why: 'looked' })
    expect(looked.stop('agent-0')).toHaveProperty('cards')

    // When each was reminded: the first agent's time is forgotten, the second's kept.
    const last = setup()
    for (const agentId of agents) last.stop(agentId)
    for (const agentId of agents) last.reminder.turnMarked(agentId)
    expect(last.stop('agent-1')).toEqual({ why: 'recent' })
    expect(last.stop('agent-0')).toHaveProperty('cards')

    // Each one's window: the first agent's is forgotten, the second's kept.
    const window = setup()
    for (const agentId of agents) window.stop(agentId)
    window.reminder.closed('agent-0', 1)
    window.reminder.closed('agent-1', 1)
    expect(window.counts.closed).toBe(1)
  })
})
