import { describe, expect, it } from 'vitest'
import { LIMITS } from './model.js'
import { REMOTE_SAFETY_MS, REMOTE_STATUS_MS, StatusAsks } from './statusAsks.js'

function clocked() {
  let clock = 1_000_000_000
  const asks = new StatusAsks(() => clock)
  return { asks, tick: (ms: number) => { clock += ms }, now: () => clock }
}

describe('StatusAsks', () => {
  it('asks a machine never asked at once, and every machine with every id as it wakes', () => {
    const { asks, now } = clocked()
    const waiting = [{ id: 'm1', at: now() }, { id: 'm2', at: now() - LIMITS.expiry }]
    expect(asks.due('mA', waiting, false)).toEqual({ kind: 'older', ids: ['m1', 'm2'] })
    asks.answered('mB', true)
    expect(asks.due('mB', waiting, false)).toBeNull()
    expect(asks.due('mB', waiting, true)).toEqual({ kind: 'wake', ids: ['m1', 'm2'] })
    expect(asks.due('mA', waiting, true)).toEqual({ kind: 'wake', ids: ['m1', 'm2'] })
  })

  it('asks a pushing machine every 15 minutes, about every id', () => {
    const { asks, tick, now } = clocked()
    asks.answered('mA', true)
    expect(asks.older('mA')).toBe(false)
    const waiting = [{ id: 'm1', at: now() }, { id: 'm2', at: now() - LIMITS.expiry }]
    tick(REMOTE_SAFETY_MS - 1_000)
    expect(asks.due('mA', waiting, false)).toBeNull()
    tick(1_000)
    expect(asks.due('mA', waiting, false)).toEqual({ kind: 'safety', ids: ['m1', 'm2'] })
    // Asked: not again until 15 minutes on.
    tick(REMOTE_STATUS_MS)
    expect(asks.due('mA', waiting, false)).toBeNull()
  })

  it('asks an older machine every 15 s', () => {
    const { asks, tick, now } = clocked()
    asks.answered('mA', false)
    expect(asks.older('mA')).toBe(true)
    const waiting = [{ id: 'm1', at: now() }]
    tick(REMOTE_STATUS_MS - 1)
    expect(asks.due('mA', waiting, false)).toBeNull()
    tick(1)
    expect(asks.due('mA', waiting, false)).toEqual({ kind: 'older', ids: ['m1'] })
    tick(REMOTE_STATUS_MS)
    expect(asks.due('mA', waiting, false)).toEqual({ kind: 'older', ids: ['m1'] })
  })

  it('asks an older machine about a message 7 days old only every 15 minutes, and a younger one there every 15 s', () => {
    const { asks, tick, now } = clocked()
    const waiting = [{ id: 'young', at: now() }, { id: 'old', at: now() - LIMITS.expiry }]
    expect(asks.due('mA', waiting, false)).toEqual({ kind: 'older', ids: ['young', 'old'] })
    // Each ask answered at once, as a near machine answers: the 15 s ask stays at 15 s.
    asks.answered('mA', false)
    let olds = 0
    for (let ms = REMOTE_STATUS_MS; ms < REMOTE_SAFETY_MS; ms += REMOTE_STATUS_MS) {
      tick(REMOTE_STATUS_MS)
      const ask = asks.due('mA', waiting, false)
      expect(ask).toEqual({ kind: 'older', ids: expect.arrayContaining(['young']) })
      if (ask!.ids.includes('old')) olds++
      asks.answered('mA', false)
    }
    expect(olds).toBe(0)
    tick(REMOTE_STATUS_MS)
    expect(asks.due('mA', waiting, false)).toEqual({ kind: 'older', ids: ['young', 'old'] })
    // Only the old one waiting: nothing to ask until 15 minutes on.
    tick(REMOTE_STATUS_MS)
    expect(asks.due('mA', [waiting[1]], false)).toBeNull()
  })

  it('starts a machine\'s clocks again at an answer it was not asked for, a hand-over\'s', () => {
    const { asks, tick, now } = clocked()
    const waiting = [{ id: 'm1', at: now() }]
    asks.answered('mA', true)
    tick(REMOTE_SAFETY_MS)
    expect(asks.due('mA', waiting, false)).toEqual({ kind: 'safety', ids: ['m1'] })
    tick(10 * 60_000)
    asks.answered('mA', true)
    tick(REMOTE_SAFETY_MS - 1)
    expect(asks.due('mA', waiting, false)).toBeNull()
    tick(1)
    expect(asks.due('mA', waiting, false)).toEqual({ kind: 'safety', ids: ['m1'] })
  })

  it('takes a machine out of the pushing set at an answer without pushes', () => {
    const { asks, tick, now } = clocked()
    asks.answered('mA', true)
    asks.answered('mA', false)
    expect(asks.older('mA')).toBe(true)
    tick(REMOTE_STATUS_MS)
    expect(asks.due('mA', [{ id: 'm1', at: now() }], false)).toEqual({ kind: 'older', ids: ['m1'] })
  })

  it('takes only a machine that answered without pushes for an older one, never one not heard from, nor one that pushed', () => {
    const { asks, tick, now } = clocked()
    // Asked at wake and not answered, as a machine away when this one restarted: not known to be older.
    expect(asks.due('mA', [{ id: 'm1', at: now() - LIMITS.expiry }], true)).toEqual({ kind: 'wake', ids: ['m1'] })
    expect(asks.older('mA')).toBe(false)
    asks.answered('mA', false)
    expect(asks.older('mA')).toBe(true)
    // Its push says it pushes, whatever it answered before.
    asks.pushed('mA')
    expect(asks.older('mA')).toBe(false)
    // A machine heard from first by its push is asked as one that pushes: now, then every 15 minutes.
    asks.pushed('mB')
    expect(asks.older('mB')).toBe(false)
    expect(asks.due('mB', [{ id: 'm2', at: now() }], false)).toEqual({ kind: 'safety', ids: ['m2'] })
    tick(REMOTE_STATUS_MS)
    expect(asks.due('mB', [{ id: 'm2', at: now() }], false)).toBeNull()
  })

  it('asks a machine told to be asked soon at the next look, once, even when an ask was out as it was told', () => {
    const { asks, tick, now } = clocked()
    const waiting = [{ id: 'm1', at: now() }]
    asks.answered('mA', true)
    tick(REMOTE_SAFETY_MS)
    expect(asks.due('mA', waiting, false)).toEqual({ kind: 'safety', ids: ['m1'] })
    // Told while that ask was out: its answer may not know what made it due.
    tick(1_000)
    asks.askSoon('mA')
    asks.answered('mA', true)
    tick(REMOTE_STATUS_MS)
    expect(asks.due('mA', waiting, false)).toEqual({ kind: 'safety', ids: ['m1'] })
    tick(REMOTE_STATUS_MS)
    expect(asks.due('mA', waiting, false)).toBeNull()
  })

  it('asks nothing of a machine with nothing waiting', () => {
    const { asks } = clocked()
    expect(asks.due('mA', [], true)).toBeNull()
    expect(asks.due('mA', [], false)).toBeNull()
  })

  it('forgets every machine the directory no longer lists', () => {
    const { asks, now } = clocked()
    asks.answered('mA', false)
    asks.answered('mB', false)
    asks.keepOnly(new Set(['mB']))
    // Forgotten, it is not heard from: never taken for an older machine.
    expect(asks.older('mA')).toBe(false)
    expect(asks.older('mB')).toBe(true)
    // Forgotten, it is a machine never asked: due at once.
    expect(asks.due('mA', [{ id: 'm1', at: now() }], false)).toEqual({ kind: 'older', ids: ['m1'] })
  })
})
