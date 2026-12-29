import { describe, expect, it } from 'vitest'
import { APP_LIMIT, AppRings, DialRing, RING_PLACES, pagesOf } from './select.js'
import type { HostAgent } from './types.js'

function agent(id: string, over: Partial<HostAgent> = {}): HostAgent {
  return {
    id,
    engine: 'claude',
    name: id,
    host: 'terminal', app: 'terminal',
    state: 'idle',
    lastActivityAt: 0,
    unseenDone: false,
    ...over,
  }
}

const ids = (rows: HostAgent[]) => rows.map((a) => a.id)

/** `a1`…`an` (or from another number): each one's last activity is its number, so a1 is idle the longest. */
const row = (n: number, prefix = 'a', from = 1): HostAgent[] =>
  Array.from({ length: n }, (_, i) => agent(`${prefix}${from + i}`, { lastActivityAt: from + i }))
const needs = (a: HostAgent): HostAgent => ({ ...a, state: 'needs-you' })
const working = (a: HostAgent): HostAgent => ({ ...a, state: 'working' })

describe('DialRing', () => {
  it('an agent keeps its place whatever its state and activity do', () => {
    const ring = new DialRing()
    const [a, b, c, d] = row(4)
    expect(ids(ring.select([a, b, c, d]).rows)).toEqual(['a1', 'a2', 'a3', 'a4'])
    // What used to move an agent: a question, a turn, an answer not yet seen, fresh activity. And the registry's order.
    const moved: HostAgent[] = [{ ...working(d), lastActivityAt: 99 }, { ...c, state: 'done', unseenDone: true }, needs(b), a]
    const again = ring.select(moved)
    expect(ids(again.rows)).toEqual(['a1', 'a2', 'a3', 'a4'])
    // The rows are this pass's own objects: the host reads each one's source by it.
    expect(again.rows[1]).toBe(moved[2])
  })

  it('a new agent enters at the end', () => {
    const ring = new DialRing()
    ring.select(row(2))
    expect(ids(ring.select([agent('n', { lastActivityAt: 99 }), ...row(2)]).rows)).toEqual(['a1', 'a2', 'n'])
  })

  it('an agent that ends leaves and the others close up; under a new id it is a new agent', () => {
    const ring = new DialRing()
    const [a, b, c, d] = row(4)
    ring.select([a, b, c, d])
    expect(ids(ring.select([a, c, d]).rows)).toEqual(['a1', 'a3', 'a4'])
    expect(ids(ring.select([a, agent('a3b'), d]).rows)).toEqual(['a1', 'a4', 'a3b'])
  })

  it('sixteen places, the firmware\'s; total is every agent', () => {
    expect(RING_PLACES).toBe(16)
    const first = new DialRing().select(row(20))
    expect(first.rows).toHaveLength(16)
    expect(first.total).toBe(20)
  })

  it('the first ring: the registry\'s order, cut to those that need the person, then the most recent activity', () => {
    const list = row(18)
    list[0] = needs(list[0])
    // a1 is idle the longest and waits on the person: it stays. a2 and a3 are cut.
    expect(ids(new DialRing().select(list).rows)).toEqual(['a1', ...ids(row(15, 'a', 4))])
  })

  // A resting row has no process: CTerm's sleeping agents, the desktop apps' own sessions (#6331).
  describe('resting rows on a full ring', () => {
    const rest = (a: HostAgent): HostAgent => ({ ...a, state: 'idle', resting: true })

    it('a new resting row takes no running agent\'s place, only the one of the resting row idle the longest', () => {
      const ring = new DialRing()
      const live = row(16)
      ring.select(live)
      expect(ids(ring.select([...live, rest(agent('s', { lastActivityAt: 99 }))]).rows)).toEqual(ids(live))
      const mixed = new DialRing()
      const held = [...row(14), rest(agent('s1', { lastActivityAt: 50 })), rest(agent('s2', { lastActivityAt: 60 }))]
      mixed.select(held)
      expect(ids(mixed.select([...held, rest(agent('s3', { lastActivityAt: 99 }))]).rows)).toEqual([...ids(row(14)), 's2', 's3'])
    })

    it('a new running agent takes a resting row\'s place before that of one that runs, whichever was idle the longest', () => {
      const ring = new DialRing(() => 1_000)
      // No known activity: it counts from when it entered, later than every running agent's.
      const held = [...row(15), rest(agent('s'))]
      ring.select(held)
      expect(ids(ring.select([...held, agent('n', { lastActivityAt: 99 })]).rows)).toEqual([...ids(row(15)), 'n'])
    })

    it('one outside the ring that wakes enters as a new agent does', () => {
      const ring = new DialRing()
      const held = [...row(15), rest(agent('s1', { lastActivityAt: 50 }))]
      const out = rest(agent('s2', { lastActivityAt: 40 }))
      expect(ids(ring.select([...held, out]).rows)).toEqual(ids(held))
      expect(ids(ring.select([...held, working({ ...out, resting: undefined })]).rows)).toEqual([...ids(row(15)), 's2'])
    })

    // Orca's chats rest too, and are followed while they work or wait.
    it('one that waits on the person, or a new one mid-turn, enters as a running agent does, and shuts no other out', () => {
      const chat = (state: HostAgent['state']): HostAgent => ({ ...rest(agent('c')), state })
      const ring = new DialRing()
      const held = row(16)
      ring.select([...held, chat('idle')])
      expect(ids(ring.select([...held, chat('needs-you'), agent('n')]).rows)).toEqual([...ids(row(14, 'a', 3)), 'c', 'n'])
      const other = new DialRing()
      other.select(held)
      expect(ids(other.select([...held, chat('working')]).rows)).toEqual([...ids(row(15, 'a', 2)), 'c'])
    })

    it('one met before that starts a turn stays outside, as a running agent met before does', () => {
      const ring = new DialRing()
      const held = row(16)
      ring.select([...held, rest(agent('c'))])
      expect(ids(ring.select([...held, { ...rest(agent('c')), state: 'working' }]).rows)).toEqual(ids(held))
    })

    it('at sixteen or fewer resting and running rows keep one order: none leaves, and one that sleeps or wakes stays put', () => {
      const ring = new DialRing()
      const list = row(14).map((a, i) => (i % 2 ? rest(a) : a))
      const order = ids(list)
      expect(ids(ring.select(list).rows)).toEqual(order)
      // Each runs where it rested and rests where it ran, in another order of the sources.
      const turned = list.map((a) => (a.resting ? working({ ...a, resting: undefined }) : rest(a)))
      expect(ids(ring.select([...turned].reverse()).rows)).toEqual(order)
      const full = [...turned, rest(agent('s')), agent('n')]
      expect(ids(ring.select(full).rows)).toEqual([...order, 's', 'n'])
      expect(ids(ring.select([...full].reverse()).rows)).toEqual([...order, 's', 'n'])
    })

    it('the first ring takes the running agents before the resting ones', () => {
      const list = [...Array.from({ length: 10 }, (_, i) => rest(agent(`s${i}`, { lastActivityAt: 100 + i }))), ...row(10)]
      const held = ids(new DialRing().select(list).rows)
      expect(held).toHaveLength(16)
      expect(held.filter((id) => id.startsWith('a'))).toEqual(ids(row(10)))
    })
  })

  it('a full ring: a new agent takes the place of the one idle the longest, and goes to the end', () => {
    const ring = new DialRing()
    const held = row(16)
    ring.select(held)
    const next = ring.select([...held, agent('n')])
    expect(ids(next.rows)).toEqual([...ids(row(15, 'a', 2)), 'n'])
    expect(next.total).toBe(17)
  })

  it('a full ring: an agent with no known activity counts from when it entered, not as idle the longest', () => {
    let now = 100
    const ring = new DialRing(() => now)
    const observed = agent('o', { host: 'observed', lastActivityAt: 50 })
    const busy = row(14).map(working)
    ring.select([observed, ...busy])
    now = 200
    // A Harness agent whose activity nobody has reported yet: 0 says nothing about how long it has rested.
    const harness = agent('h', { host: 'harness' })
    ring.select([observed, ...busy, harness])
    now = 300
    expect(ids(ring.select([observed, ...busy, harness, agent('n', { lastActivityAt: 250 })]).rows)).toEqual([...ids(busy), 'h', 'n'])
  })

  it('a full ring: an agent with no known activity keeps its entry time while it stays, and gets a new one when it comes back', () => {
    const observed = agent('o', { host: 'observed', lastActivityAt: 150 })
    const busy = row(14).map(working)
    const harness = agent('h', { host: 'harness' })
    const newcomer = agent('n', { lastActivityAt: 250 })
    const pass = (leaves: boolean) => {
      let now = 100
      const ring = new DialRing(() => now)
      ring.select([observed, ...busy, harness])
      now = 160
      if (leaves) ring.select([observed, ...busy])
      ring.select([observed, ...busy, harness])
      now = 300
      return ids(ring.select([observed, ...busy, harness, newcomer]).rows)
    }
    // It stayed since 100, before o's last activity at 150: it is the one idle the longest.
    expect(pass(false)).toEqual(['o', ...ids(busy), 'n'])
    // It ended and came back at 160, after o's last activity: o goes.
    expect(pass(true)).toEqual([...ids(busy), 'h', 'n'])
  })

  it('a full ring: an agent seen before stays outside until it needs the person', () => {
    const ring = new DialRing()
    const list = row(17)
    ring.select(list)
    const inRing = ids(row(16, 'a', 2))
    const withFirst = (a1: HostAgent): HostAgent[] => [a1, ...list.slice(1)]
    expect(ids(ring.select(withFirst({ ...working(list[0]), lastActivityAt: 999 })).rows)).toEqual(inRing)
    expect(ids(ring.select(withFirst({ ...list[0], state: 'done', unseenDone: true, lastActivityAt: 999 })).rows)).toEqual(inRing)
    expect(ids(ring.select(withFirst(needs(list[0]))).rows)).toEqual([...ids(row(15, 'a', 3)), 'a1'])
  })

  it('a ring agent that needs the person is never replaced', () => {
    const ring = new DialRing()
    const held = row(16)
    held[0] = needs(held[0])
    ring.select(held)
    expect(ids(ring.select([...held, agent('n')]).rows)).toEqual(['a1', ...ids(row(14, 'a', 3)), 'n'])
  })

  it('a working ring agent is never replaced, however long it has been silent; an answer not yet seen is idle', () => {
    const ring = new DialRing()
    const held = row(16)
    held[0] = working(held[0])
    held[1] = { ...held[1], state: 'done', unseenDone: true }
    ring.select(held)
    // a1 has the oldest activity of all and is mid-turn: it stays. a2, done, is the one idle the longest.
    expect(ids(ring.select([...held, agent('n')]).rows)).toEqual(['a1', ...ids(row(14, 'a', 3)), 'n'])
  })

  it('no ring agent is idle: a newcomer waits outside, and is no longer new', () => {
    const ring = new DialRing()
    const held = row(16).map((a, i) => (i % 2 ? needs(a) : working(a)))
    ring.select(held)
    const n = agent('n', { lastActivityAt: 99 })
    expect(ids(ring.select([...held, n]).rows)).toEqual(ids(held))
    // One that needs the person waits too: nobody in the ring may go.
    expect(ids(ring.select([...held, needs(n)]).rows)).toEqual(ids(held))
    // a5's turn ended. The newcomer has been seen: being there takes no place.
    const rested = held.map((a): HostAgent => (a.id === 'a5' ? { ...a, state: 'done' } : a))
    expect(ids(ring.select([...rested, n]).rows)).toEqual(ids(held))
    // Once it needs the person it takes the one place that may go.
    expect(ids(ring.select([...rested, needs(n)]).rows)).toEqual([...ids(held).filter((id) => id !== 'a5'), 'n'])
  })

  it('a free place goes to one that needs the person, before the most recent activity', () => {
    const ring = new DialRing()
    const list = row(19)
    ring.select(list)
    // a1, a2 and a3 were cut. a16 ends as a1 starts to wait: a1 takes its place, and nobody is replaced for it.
    const next = list.filter((a) => a.id !== 'a16').map((a) => (a.id === 'a1' ? needs(a) : a))
    expect(ids(ring.select(next).rows)).toEqual([...ids(row(12, 'a', 4)), 'a17', 'a18', 'a19', 'a1'])
  })

  it('with nobody waiting, a free place goes to the most recent activity', () => {
    const ring = new DialRing()
    const list = row(19)
    ring.select(list)
    expect(ids(ring.select(list.filter((a) => a.id !== 'a16')).rows)).toEqual([...ids(row(12, 'a', 4)), 'a17', 'a18', 'a19', 'a3'])
  })

  it('an id is forgotten once its source stops listing it: back again, it is new', () => {
    const ring = new DialRing()
    const list = row(17)
    ring.select(list)
    ring.select(list.slice(1))
    expect(ids(ring.select(list).rows)).toEqual([...ids(row(15, 'a', 3)), 'a1'])
  })

  it('several enter in one pass: they go to the end in the registry\'s order', () => {
    const ring = new DialRing()
    const [a, b] = row(2)
    ring.select([a, b])
    const pass = [agent('x', { lastActivityAt: 1 }), a, needs(agent('y')), b, agent('z', { lastActivityAt: 9 })]
    expect(ids(ring.select(pass).rows)).toEqual(['a1', 'a2', 'x', 'y', 'z'])
  })

  it('more new agents than places in one pass: the ring changes once, and no further on the next pass', () => {
    const ring = new DialRing()
    const held = row(16)
    held[0] = needs(held[0])
    ring.select(held)
    // Twenty sessions a scan found together. Fifteen places may go: the one that needs the person takes the first,
    // old as its activity is, and the fourteen most recent the rest. Nobody that entered is replaced; a1 still waits.
    const scan = row(20, 's', 101)
    scan[0] = needs(scan[0])
    const after = ['a1', 's101', ...ids(row(14, 's', 107))]
    expect(ids(ring.select([...held, ...scan]).rows)).toEqual(after)
    // s102 to s106 found no place and are no longer new: the same list again moves nobody.
    expect(ids(ring.select([...held, ...scan]).rows)).toEqual(after)
  })

  it('equal activity: the place nearest the front goes, and the registry\'s order says who enters', () => {
    const level = (list: HostAgent[]): HostAgent[] => list.map((a) => ({ ...a, lastActivityAt: 5 }))
    const ring = new DialRing()
    const held = level(row(16))
    ring.select(held)
    expect(ids(ring.select([...held, agent('n')]).rows)).toEqual([...ids(held).slice(1), 'n'])
    expect(ids(new DialRing().select(level(row(18))).rows)).toEqual(ids(row(16)))
  })

  it('an empty list, and an input left as it was', () => {
    expect(new DialRing().select([])).toEqual({ rows: [], total: 0 })
    const input = [agent('b', { lastActivityAt: 1 }), agent('a', { lastActivityAt: 2 })]
    new DialRing().select(input)
    expect(ids(input)).toEqual(['b', 'a'])
  })

  describe('with a rank', () => {
    /** Each id's place is its index here. */
    const rankOf = (...order: string[]): Map<string, number> => new Map(order.map((id, i) => [id, i]))

    it('a rank orders the ring when its members change: the ranked by place, the unranked after them in ring order', () => {
      const ring = new DialRing()
      const [a, b, c, d] = row(4)
      const rank = rankOf('a3', 'a2', 'a1')
      expect(ids(ring.select([a, b, c], rank).rows)).toEqual(['a3', 'a2', 'a1'])
      const n = agent('n', { lastActivityAt: 99 })
      expect(ids(ring.select([a, b, c, d, n], rank).rows)).toEqual(['a3', 'a2', 'a1', 'a4', 'n'])
      expect(ids(ring.select([a, c, d, n], rank).rows)).toEqual(['a3', 'a1', 'a4', 'n'])
    })

    it('a new rank object orders the ring again; the same object does not, whatever it holds by then', () => {
      const ring = new DialRing()
      const list = row(3)
      const rank = rankOf('a1', 'a2', 'a3')
      expect(ids(ring.select(list, rank).rows)).toEqual(['a1', 'a2', 'a3'])
      rank.set('a3', 0).set('a1', 2)
      expect(ids(ring.select(list, rank).rows)).toEqual(['a1', 'a2', 'a3'])
      expect(ids(ring.select(list, rankOf('a3', 'a2', 'a1')).rows)).toEqual(['a3', 'a2', 'a1'])
    })

    it('with the same members and the same rank the ring holds still: states, activity and the registry\'s order move nobody', () => {
      const ring = new DialRing()
      const [a, b, c] = row(3)
      const rank = rankOf('a2', 'a1')
      expect(ids(ring.select([a, b, c], rank).rows)).toEqual(['a2', 'a1', 'a3'])
      const moved: HostAgent[] = [{ ...working(c), lastActivityAt: 99 }, needs(b), { ...a, state: 'done', unseenDone: true }]
      expect(ids(ring.select(moved, rank).rows)).toEqual(['a2', 'a1', 'a3'])
    })

    it('the agent the dial shows keeps its row through a reorder', () => {
      const ring = new DialRing()
      const before = ids(ring.select(row(4)).rows)
      const pass = row(4).map((a) => ({ ...a }))
      const after = ring.select(pass, rankOf('a4', 'a3', 'a2', 'a1')).rows
      expect(ids(after)).toEqual(['a4', 'a3', 'a2', 'a1'])
      // Every row before is a row after, once, as the object this pass was given: only its place differs.
      expect([...ids(after)].sort()).toEqual([...before].sort())
      for (const r of after) expect(r).toBe(pass.find((a) => a.id === r.id))
    })

    it('equal places keep their ring order', () => {
      const ring = new DialRing()
      const list = row(4)
      ring.select(list)
      expect(ids(ring.select(list, new Map([['a4', 0], ['a3', 1], ['a1', 1]])).rows)).toEqual(['a4', 'a1', 'a3', 'a2'])
    })

    it('a full ring with a rank: the 16-place rules say who is in it, the rank only where', () => {
      const ring = new DialRing()
      const held = row(16)
      const tabs = ids(held).reverse()
      const rank = rankOf(...tabs.slice(0, 3), 'n', ...tabs.slice(3))
      expect(ids(ring.select(held, rank).rows)).toEqual(tabs)
      // a1 is idle the longest: the newcomer that needs the person takes its place, and stands at its own place.
      const next = ring.select([...held, needs(agent('n'))], rank)
      expect(ids(next.rows)).toEqual([...tabs.slice(0, 3), 'n', ...tabs.slice(3, 15)])
      expect(next.total).toBe(17)
    })
  })
})

describe('AppRings', () => {
  const at = (app: string) => (a: HostAgent): HostAgent => ({ ...a, app })
  const ringIds = (rings: AppRings, app: string) => ids(rings.ring(app).rows)

  it('the apps frame holds sixteen rows, the firmware\'s', () => {
    expect(APP_LIMIT).toBe(16)
  })

  it('one ring per app, each over its own agents only', () => {
    const rings = new AppRings()
    const [a1, a2, a3, a4] = row(4)
    rings.update([at('ghostty')(a1), at('orca')(a2), at('ghostty')(a3), at('orca')(a4)])
    expect(ringIds(rings, 'ghostty')).toEqual(['a1', 'a3'])
    expect(ringIds(rings, 'orca')).toEqual(['a2', 'a4'])
    expect(rings.ring('vscode')).toEqual({ rows: [], total: 0 })
  })

  it('inside a ring the order is fixed: a state change moves nobody, a new agent goes to the end, an ended one closes up', () => {
    const rings = new AppRings()
    const [a, b, c] = row(3).map(at('ghostty'))
    const others = row(2, 'o').map(at('orca'))
    rings.update([a, b, c, ...others])
    rings.update([{ ...working(c), lastActivityAt: 99 }, needs(b), a, needs(others[1])])
    expect(ringIds(rings, 'ghostty')).toEqual(['a1', 'a2', 'a3'])
    rings.update([at('ghostty')(agent('n')), a, b, c, ...row(3, 'o').map(at('orca'))])
    expect(ringIds(rings, 'ghostty')).toEqual(['a1', 'a2', 'a3', 'n'])
    rings.update([at('ghostty')(agent('n')), a, c])
    expect(ringIds(rings, 'ghostty')).toEqual(['a1', 'a3', 'n'])
  })

  it('each ring holds at most 16; total is the app\'s count', () => {
    const rings = new AppRings()
    rings.update([...row(20).map(at('ghostty')), ...row(3, 'o').map(at('orca'))])
    expect(rings.ring('ghostty').rows).toHaveLength(RING_PLACES)
    expect(rings.ring('ghostty').total).toBe(20)
    expect(ringIds(rings, 'orca')).toEqual(['o1', 'o2', 'o3'])
    expect(rings.ring('orca').total).toBe(3)
  })

  it('a ring is dropped when its app empties, and the app starts a new ring when it comes back', () => {
    const rings = new AppRings()
    const [a, b] = row(2).map(at('ghostty'))
    const o = at('orca')(agent('o'))
    rings.update([a, b, o])
    rings.update([b, a, o])
    expect(ringIds(rings, 'ghostty')).toEqual(['a1', 'a2'])
    rings.update([o])
    expect(rings.ring('ghostty')).toEqual({ rows: [], total: 0 })
    // The old ring would keep a1 first: a new one takes the registry's order.
    rings.update([b, a, o])
    expect(ringIds(rings, 'ghostty')).toEqual(['a2', 'a1'])
  })

  it('the apps keep their order: a new app at the end, a gone app closes up', () => {
    const rings = new AppRings()
    const g = at('ghostty')(agent('g'))
    const o = at('orca')(agent('o'))
    const v = at('vscode')(agent('v'))
    const order = () => rings.apps().map((x) => x.id)
    rings.update([o, g])
    expect(order()).toEqual(['orca', 'ghostty'])
    rings.update([v, g, o])
    expect(order()).toEqual(['orca', 'ghostty', 'vscode'])
    rings.update([v, o])
    expect(order()).toEqual(['orca', 'vscode'])
    rings.update([g, v, o])
    expect(order()).toEqual(['orca', 'vscode', 'ghostty'])
  })

  it('count, waiting and working follow the agents', () => {
    const rings = new AppRings()
    const list = [...row(18).map(at('ghostty')), at('orca')(agent('o'))]
    list[0] = needs(list[0])
    list[17] = needs(list[17])
    list[1] = working(list[1])
    list[2] = working(list[2])
    rings.update(list)
    expect(rings.apps()).toEqual([
      { id: 'ghostty', count: 18, waiting: 2, working: 2 },
      { id: 'orca', count: 1, waiting: 0, working: 0 },
    ])
    rings.update([needs(list[18]), list[1]])
    expect(rings.apps()).toEqual([
      { id: 'ghostty', count: 1, waiting: 0, working: 1 },
      { id: 'orca', count: 1, waiting: 1, working: 0 },
    ])
  })

  it('working counts the mid-turn agents of the same list as count, an ended or resting one too', () => {
    const rings = new AppRings()
    const g = (id: string, over: Partial<HostAgent>) => at('ghostty')(agent(id, over))
    rings.update([
      g('i', { state: 'idle' }),
      g('w', { state: 'working' }),
      g('n', { state: 'needs-you' }),
      g('d', { state: 'done' }),
      g('e', { state: 'error' }),
      g('k', { state: 'working', ended: true }),
      g('r', { state: 'idle', resting: true }),
    ])
    expect(rings.apps()).toEqual([{ id: 'ghostty', count: 7, waiting: 1, working: 2 }])
    for (const a of rings.apps()) {
      expect(a.working).toBeGreaterThanOrEqual(0)
      expect(a.working).toBeLessThanOrEqual(a.count)
    }
  })

  it('an agent whose app changes leaves its ring and joins the other at the end', () => {
    const rings = new AppRings()
    const s = agent('s', { lastActivityAt: 50 })
    const t = agent('t')
    const [g1, g2] = row(2, 'g').map(at('ghostty'))
    // The open scan lists s in terminal until its first hook says it runs in Ghostty.
    rings.update([s, t, g1, g2])
    expect(ringIds(rings, 'terminal')).toEqual(['s', 't'])
    rings.update([at('ghostty')(s), t, g1, g2])
    expect(ringIds(rings, 'terminal')).toEqual(['t'])
    expect(ringIds(rings, 'ghostty')).toEqual(['g1', 'g2', 's'])
    expect(rings.apps()).toEqual([
      { id: 'terminal', count: 1, waiting: 0, working: 0 },
      { id: 'ghostty', count: 3, waiting: 0, working: 0 },
    ])
  })

  it('agents not known yet: the list and the ring keep them', () => {
    const rings = new AppRings()
    const pending = row(3, 'p').map((a) => ({ ...a, appPending: true as const }))
    rings.update([...pending, agent('t'), ...row(2, 'g').map(at('ghostty'))])
    expect(rings.apps()).toContainEqual({ id: 'terminal', count: 4, waiting: 0, working: 0 })
    expect(ringIds(rings, 'terminal')).toEqual(['p1', 'p2', 'p3', 't'])
  })

  it('an agent that becomes known joins its app\'s ring at the end', () => {
    const rings = new AppRings()
    const p = agent('p', { appPending: true, lastActivityAt: 50 })
    const [g1, g2] = row(2, 'g').map(at('ghostty'))
    rings.update([p, g1, g2])
    // Its first hook says it runs in Ghostty, and the flag goes.
    rings.update([agent('p', { app: 'ghostty', lastActivityAt: 50 }), g1, g2])
    expect(ringIds(rings, 'ghostty')).toEqual(['g1', 'g2', 'p'])
    expect(rings.ring('terminal')).toEqual({ rows: [], total: 0 })
    expect(rings.apps()).toEqual([{ id: 'ghostty', count: 3, waiting: 0, working: 0 }])
  })

  describe('counts, of the agents given', () => {
    const pending = (n: number): HostAgent[] => row(n, 'p').map((a) => ({ ...a, appPending: true as const }))

    it('known leaves out the agents not known yet; all keeps them', () => {
      const { all, known } = new AppRings().counts([...pending(3), agent('t'), ...row(2, 'g').map(at('ghostty'))])
      expect([...all]).toEqual([['terminal', 4], ['ghostty', 2]])
      expect([...known]).toEqual([['terminal', 1], ['ghostty', 2]])
    })

    it('an app whose agents are all not known yet is absent from known', () => {
      const { all, known } = new AppRings().counts([...pending(2), at('ghostty')(agent('g'))])
      expect(all.get('terminal')).toBe(2)
      expect([...known]).toEqual([['ghostty', 1]])
    })

    it('an app outside the set counts as the unknown app', () => {
      expect([...new AppRings().counts(row(3).map((a, i) => at(`unknown-${i}`)(a))).all]).toEqual([['terminal', 3]])
    })

    it('not the last update\'s: the rings are left as they were', () => {
      const rings = new AppRings()
      const [g1, g2] = row(2, 'g').map(at('ghostty'))
      rings.update([g1, g2])
      expect([...rings.counts([g1, at('vscode')(agent('v'))]).all]).toEqual([['ghostty', 1], ['vscode', 1]])
      expect(rings.apps()).toEqual([{ id: 'ghostty', count: 2, waiting: 0, working: 0 }])
      expect(ringIds(rings, 'ghostty')).toEqual(['g1', 'g2'])
    })

    const resting = (id: string) => agent(id, { app: 'claude', host: 'claude', resting: true })

    it('known leaves out a resting agent; all and inFront keep it', () => {
      const { all, known, inFront } = new AppRings().counts([resting('c1'), resting('c2'), at('ghostty')(agent('g'))])
      expect([...all]).toEqual([['claude', 2], ['ghostty', 1]])
      expect([...inFront]).toEqual([['claude', 2], ['ghostty', 1]])
      expect([...known]).toEqual([['ghostty', 1]])
    })

    it('an app whose agents all rest is absent from known, and in inFront', () => {
      const { all, known, inFront } = new AppRings().counts([resting('c1')])
      expect(known.size).toBe(0)
      expect(all.get('claude')).toBe(1)
      expect(inFront.get('claude')).toBe(1)
    })

    it('inFront leaves out an agent not known yet, as known does', () => {
      const { all, known, inFront } = new AppRings().counts([agent('t', { appPending: true })])
      expect(known.size).toBe(0)
      expect(inFront.size).toBe(0)
      expect(all.size).toBe(1)
    })

    it('a resting agent is on its app\'s page and in its ring', () => {
      const rings = new AppRings()
      rings.update([resting('c1'), resting('c2')])
      expect(rings.apps()).toEqual([{ id: 'claude', count: 2, waiting: 0, working: 0 }])
      expect(ringIds(rings, 'claude')).toEqual(['c1', 'c2'])
    })
  })

  it('a rank for one app orders that ring only', () => {
    const rings = new AppRings()
    const [o1, o2, o3] = row(3, 'o').map(at('orca'))
    const [g1, g2] = row(2, 'g').map(at('ghostty'))
    rings.update([o1, g1, o2, o3, g2], new Map([['orca', new Map([['o3', 0], ['o1', 1], ['o2', 2]])]]))
    expect(ringIds(rings, 'orca')).toEqual(['o3', 'o1', 'o2'])
    expect(ringIds(rings, 'ghostty')).toEqual(['g1', 'g2'])
  })

  describe('the pages of an agent in tmux or herdr: its terminal app\'s and the multiplexer\'s (Diego, 2026-11-26)', () => {
    const pages = (agents: HostAgent[]) => {
      const rings = new AppRings()
      rings.update(agents)
      return rings.apps().map(({ id, count }) => [id, count])
    }
    // Diego's iTerm2: a plain, b in tmux, c and d in herdr.
    const diego = (): HostAgent[] => [
      agent('a', { app: 'iterm', host: 'iterm' }),
      agent('b', { app: 'iterm', host: 'tmux', nest: 'tmux' }),
      agent('c', { app: 'iterm', host: 'herdr', nest: 'herdr' }),
      agent('d', { app: 'iterm', host: 'herdr', nest: 'herdr' }),
    ]

    it('Diego\'s iTerm2 counts iterm 4, tmux 1, herdr 2; iTerm2\'s ring is a, b, c, d in entry order', () => {
      const rings = new AppRings()
      rings.update(diego())
      expect(rings.apps().map(({ id, count }) => [id, count])).toEqual([['iterm', 4], ['tmux', 1], ['herdr', 2]])
      expect(ringIds(rings, 'iterm')).toEqual(['a', 'b', 'c', 'd'])
      expect(ringIds(rings, 'tmux')).toEqual(['b'])
      expect(ringIds(rings, 'herdr')).toEqual(['c', 'd'])
    })

    it('each page lists an agent once, update after update', () => {
      const rings = new AppRings()
      rings.update(diego())
      rings.update(diego())
      for (const app of ['iterm', 'tmux', 'herdr']) {
        const listed = ringIds(rings, app)
        expect(new Set(listed).size, app).toBe(listed.length)
      }
    })

    it('tmux in VS Code\'s or Cursor\'s terminal is on its app\'s page and tmux\'s; an inherited TMUX_PANE with no nest stays on its app\'s only', () => {
      expect(pages([
        agent('v', { app: 'vscode', host: 'tmux', nest: 'tmux' }),
        agent('c', { app: 'cursor', host: 'tmux', nest: 'tmux' }),
        agent('i', { app: 'vscode', host: 'tmux' }),
      ])).toEqual([['vscode', 2], ['tmux', 2], ['cursor', 1]])
    })

    it('tmux and herdr in Orca are on Orca\'s page and their multiplexer\'s; tmux in Herdr.app on herdr\'s and tmux\'s', () => {
      expect(pages([
        agent('ot', { app: 'orca', host: 'tmux', nest: 'tmux' }),
        agent('oh', { app: 'orca', host: 'herdr', nest: 'herdr' }),
        agent('ht', { app: 'herdr', host: 'tmux', nest: 'tmux' }),
      ])).toEqual([['orca', 2], ['tmux', 2], ['herdr', 2]])
    })

    it('Ghostty holding only herdr panes has a ghostty row; a nested agent whose client is in no listed app is on its multiplexer\'s page alone', () => {
      expect(pages([
        agent('h1', { app: 'ghostty', host: 'herdr', nest: 'herdr' }),
        agent('h2', { app: 'terminal', host: 'herdr', nest: 'herdr' }),
        agent('t', { app: 'unknown-app', host: 'tmux', nest: 'tmux' }),
      ])).toEqual([['ghostty', 1], ['herdr', 2], ['tmux', 1]])
    })

    it('counts: a nested agent counts for its app\'s page and its multiplexer\'s in all, known and inFront', () => {
      const { all, known, inFront } = new AppRings().counts([
        agent('p', { app: 'iterm' }),
        agent('t', { app: 'iterm', host: 'tmux', nest: 'tmux' }),
      ])
      for (const counted of [all, known, inFront]) expect([...counted]).toEqual([['iterm', 2], ['tmux', 1]])
    })

    it('twenty agents in tmux across three terminals: one tmux ring of 16, count 20; each terminal counts its own', () => {
      const apps = ['iterm', 'ghostty', 'vscode']
      const rings = new AppRings()
      rings.update(row(20).map((a, i) => ({ ...a, app: apps[i % 3], host: 'tmux', nest: 'tmux' as const })))
      expect(rings.apps()).toEqual([
        { id: 'iterm', count: 7, waiting: 0, working: 0 },
        { id: 'tmux', count: 20, waiting: 0, working: 0 },
        { id: 'ghostty', count: 7, waiting: 0, working: 0 },
        { id: 'vscode', count: 6, waiting: 0, working: 0 },
      ])
      expect(rings.ring('tmux').rows).toHaveLength(RING_PLACES)
      expect(rings.ring('tmux').total).toBe(20)
    })
  })

  it('the map is bounded: 20 agents with 20 unknown app ids make one terminal ring', () => {
    const rings = new AppRings()
    rings.update(row(20).map((a, i) => at(`unknown-${i}`)(a)))
    expect(rings.apps()).toEqual([{ id: 'terminal', count: 20, waiting: 0, working: 0 }])
    expect(rings.ring('terminal').rows).toHaveLength(RING_PLACES)
    expect(rings.ring('terminal').total).toBe(20)
    expect(rings.ring('unknown-0')).toEqual({ rows: [], total: 0 })
  })
})

describe('pagesOf: the app\'s page first, then the multiplexer\'s (Diego, 2026-11-26)', () => {
  it('a plain agent has one page', () => {
    expect(pagesOf(agent('a', { app: 'iterm', host: 'iterm' }))).toEqual(['iterm'])
  })

  it('b in tmux in iTerm2 is on iTerm2\'s and tmux\'s', () => {
    expect(pagesOf(agent('b', { app: 'iterm', host: 'tmux', nest: 'tmux' }))).toEqual(['iterm', 'tmux'])
  })

  it('a detached tmux agent is on tmux\'s alone', () => {
    expect(pagesOf(agent('t', { app: 'tmux', host: 'tmux', nest: 'tmux' }))).toEqual(['tmux'])
  })

  it('tmux in VS Code is on VS Code\'s and tmux\'s; an inherited TMUX_PANE with no nest is on its app\'s alone', () => {
    expect(pagesOf(agent('v', { app: 'vscode', host: 'tmux', nest: 'tmux' }))).toEqual(['vscode', 'tmux'])
    expect(pagesOf(agent('i', { app: 'vscode', host: 'tmux' }))).toEqual(['vscode'])
  })

  it('tmux in Orca and in Rex is on that app\'s page and tmux\'s', () => {
    expect(pagesOf(agent('o', { app: 'orca', host: 'tmux', nest: 'tmux' }))).toEqual(['orca', 'tmux'])
    expect(pagesOf(agent('r', { app: 'rex', host: 'tmux', nest: 'tmux' }))).toEqual(['rex', 'tmux'])
  })

  it('a Herdr.app terminal is on herdr\'s alone', () => {
    expect(pagesOf(agent('h', { app: 'herdr', host: 'herdr' }))).toEqual(['herdr'])
  })

  it('a nested agent with no listed app (appPending with none, an app outside the set) is on its multiplexer\'s alone', () => {
    expect(pagesOf(agent('p', { app: 'terminal', host: 'tmux', nest: 'tmux', appPending: true }))).toEqual(['tmux'])
    expect(pagesOf(agent('u', { app: 'unknown-app', host: 'herdr', nest: 'herdr' }))).toEqual(['herdr'])
  })

  it('a plain agent of an app outside the set is on the unknown app\'s page', () => {
    expect(pagesOf(agent('x', { app: 'unknown-app' }))).toEqual(['terminal'])
  })
})
