import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { againMs, type Around, type Back, busyUntil, hasNoTime, isBusy, isNear, isWait, newsAndSaid, type Opening, openingSaid, openOpening, quietOverSaid, type Raised, restMs, wantsIt } from './opening.js'
import { openMoment, type Moment } from './moment.js'
import type { Waits } from './picking.js'

const topics: Record<string, string> = { a: 'Phone prices', b: 'Button edge', c: 'Mac 5' }
let open: string[], around: Around, begun: { raised: Map<string, Raised>; at: number; until: number; noAt: number; hush: number; times: number; shutAt: number }
let deadlines: Map<string, number>, moment: Moment
/** The agent they are talking with now (part 5). */
let talkingWith: string | undefined
let isStill: (id: string) => Promise<boolean>, ideas: Set<string>
let owed: Set<string>, urgent: Set<string>, news: Set<string>, leaves: Set<string>, moving: Set<string>, said: Array<{ ids: string[]; back?: Back }>, held: string[], isTaken: boolean, opening: Opening
/** Whether another app has the computer's microphone, as each look finds it; how many looks there were. */
let micHeld: () => Promise<boolean>, looks: number
const waits = (): Waits[] => open.map((id) => ({ id, topic: topics[id] ?? id, agent: id }))
const MINUTE = 60_000, HOUR = 60 * MINUTE
const start = (now = Date.now): Opening => opening = openOpening({
  now,
  waits, deadline: (id) => deadlines.get(id), isUrgent: (id) => urgent.has(id), isNews: (id) => news.has(id), isLeave: (id) => leaves.has(id), isStill: (id) => isStill(id), isIdea: (id) => ideas.has(id), isOwed: (id) => owed.has(id), withUntil: (id) => id === talkingWith ? Infinity : 0, around: () => around, begun: () => begun, moment,
  begin: async (ids, back) => {
    if (!isTaken) return undefined
    said.push({ ids, ...(back && { back }) })
    for (const id of ids) { const { times = 0, heard } = begun.raised.get(id) ?? {}; begun.raised.set(id, { times: times + 1, ...(heard && { heard }), at: Date.now(), due: Date.now() + againMs(times + 1 - (heard ?? 0)), isMissed: true }) }
    begun = { ...begun, at: Date.now(), times: begun.times + 1 }
    moment.spoke(Date.now(), moment.numbers(around.didAt))
    // Nobody says a word, and the talk is over.
    setTimeout(() => moment.ended('silence'), 20_000)
    return ids
  },
  held: (id, why) => { held.push(`${id}: ${why}`) },
  isMicHeld: () => { looks++; return micHeld() },
})
const opens = (id: string): void => { open.push(id); opening.changed() }
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** They said something to it, and left it open: it was no empty room. */
const answered = (id: string, more: Partial<Raised> = {}): void => {
  const was = begun.raised.get(id)!, heard = (was.heard ?? 0) + 1
  begun.raised.set(id, { ...was, isMissed: undefined, ...(more.isNotNow ? {} : { heard, due: Date.now() + restMs(heard) }), ...more })
  moment.ended(more.isNotNow || more.isTheirs ? 'no' : 'took')
  if (more.isNotNow) begun.noAt = Date.now()
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  open = []
  around = { pro: true, quiet: false, locked: false, there: true, didAt: 0, isTalking: false, endedAt: 0 }
  begun = { raised: new Map(), at: 0, until: 0, noAt: 0, hush: 0, times: 0, shutAt: 0 }
  deadlines = new Map()
  talkingWith = undefined
  urgent = new Set()
  news = new Set()
  owed = new Set()
  leaves = new Set()
  moving = new Set()
  ideas = new Set()
  isStill = async (id) => !moving.has(id)
  said = []
  held = []
  isTaken = true
  micHeld = async () => false
  looks = 0
  moment = openMoment()
  // The keyboard is known, and at rest.
  moment.hands({ touched: Date.now() - MINUTE, worked: Date.now() - MINUTE, keys: 0, mouse: 0 })
  start()
})
afterEach(() => { opening.close(); vi.useRealTimers() })

describe('Chief begins a talk', () => {
  // Leave to run a command is answered on its computer: it is let be for two minutes, then told with those that come up with it, and once (part 8).
  it('tells of leave to run a command after two minutes, with another that came up meanwhile, and never again', async () => {
    const leave = (id: string): void => { news.add(id); leaves.add(id); opens(id) }
    leave('l1')
    await pass(10_000)
    leave('l2')
    await pass(109_000)
    expect(said).toEqual([])
    await pass(2_000)
    expect(said).toEqual([{ ids: ['l1', 'l2'] }])
    await pass(5 * HOUR)
    expect(said).toHaveLength(1)
  })

  it('tells of one that waits at its own screen though it began a talk of late, and not of each while nobody takes one up', async () => {
    const leave = (id: string): void => { news.add(id); leaves.add(id); opens(id) }
    news.add('n'); opens('n')
    await pass(20_100)
    expect(said).toEqual([{ ids: ['n'] }])
    news.add('n2'); opens('n2')
    leave('l1')
    await pass(2 * MINUTE + 100)
    // What came of an order goes with it, and by itself it waits.
    expect(said.slice(1)).toEqual([{ ids: ['n2', 'l1'] }])
    leave('l2')
    await pass(5 * MINUTE)
    expect(said).toHaveLength(2)
    await pass(HOUR)
    expect(said.slice(2)).toEqual([{ ids: ['l2'] }])
  })

  it('as a decision opens, once for all that open within twenty seconds', async () => {
    opens('a')
    await pass(15_000)
    expect(said).toEqual([])
    opens('b')
    await pass(5_100)
    expect(said).toEqual([{ ids: ['a', 'b'] }])
    for (const id of ['a', 'b']) answered(id)
    await pass(59 * MINUTE)
    opening.poke()
    await pass(30_000)
    expect(said).toHaveLength(1)
  })

  it.each([['as they come back', true], ['as it opens', false]])('once they are off LIVE, which nothing tells of: %s, and the welcome is kept for then', async (_, isBack) => {
    around.onLive = true
    opens('a')
    if (isBack) opening.back(0)
    await pass(5 * MINUTE)
    expect(said).toEqual([])
    around.onLive = false
    await pass(3_000)
    expect(said).toEqual([{ ids: ['a'], ...(isBack && { back: { finished: 0 } }) }])
  })

  it('again for what still waits, after an hour, then two, then four, and not when it is settled', async () => {
    opens('a')
    await pass(20_100)
    answered('a')
    const times = [Date.now()]
    for (let i = 0; i < 8 * 60; i++) { await pass(MINUTE); if (said.length > times.length) { times.push(Date.now()); answered('a') } }
    expect(times.slice(1).map((at, i) => Math.round((at - times[i]) / HOUR))).toEqual([1, 2, 4])
    open = []
    opening.changed()
    await pass(48 * HOUR)
    expect(said).toHaveLength(4)
  })

  it('with what waited as Chief started and was never brought, and not with what was', async () => {
    opening.close()
    open = ['a', 'b']
    begun.raised.set('b', { times: 1, at: Date.now() - MINUTE, due: Date.now() + 59 * MINUTE })
    start()
    await pass(20_100)
    expect(said).toEqual([{ ids: ['a'] }])
    answered('a')
    await pass(59 * MINUTE)
    // Brought again within the hour of each other: in one (part 13a).
    expect(said).toEqual([{ ids: ['a'] }, { ids: ['a', 'b'] }])
  })

  it('again for what nobody took up at a better moment, less often each time, also where it is urgent', async () => {
    urgent.add('b')
    for (const id of ['a', 'b']) {
      open = [id]
      opening.changed()
      const from = said.length
      await pass(30 * MINUTE)
      const soon = said.length - from
      await pass(150 * MINUTE)
      expect([soon > 0, soon < 4, said.length - from < 12], `${id}: ${soon}, then ${said.length - from}`).toEqual([true, true, true])
    }
  })

  it('not for one that was over before', async () => {
    opens('b')
    await pass(10_000)
    open = []
    opening.changed()
    await pass(MINUTE)
    expect(said).toEqual([])
  })

  it('at the time they said, also when that is sooner than ten minutes, and anew with one that was put off and is back', async () => {
    opens('a')
    await pass(20_100)
    answered('a', { due: Date.now() + 2 * MINUTE, isTheirs: true })
    begun.until = Date.now() + 2 * MINUTE
    around.endedAt = Date.now()
    opening.poke()
    await pass(2 * MINUTE - 1_000)
    expect(said).toHaveLength(1)
    await pass(2_000)
    expect(said).toHaveLength(2)
    answered('a')
    open = []
    opening.changed()
    await pass(3 * HOUR)
    opens('a')
    await pass(20_100)
    expect(said).toHaveLength(3)
  })

  it.each([
    ['no Pro is there', { pro: false }], ['the Pro is set quiet', { quiet: true }], ['the computer is locked', { locked: true }], ['they are away', { there: false }], ['they are talking', { isTalking: true }],
  ] as const)('not while %s, and once that is over', async (why, is) => {
    around = { ...around, ...is }
    opens('a')
    await pass(20_100)
    expect(said).toEqual([])
    expect(held).toEqual([`a: ${why}`])
    around = { pro: true, quiet: false, locked: false, there: true, didAt: 0, isTalking: false, endedAt: 0 }
    opening.poke()
    // A moment, for it to be known that they came back.
    await pass(1_900)
    expect(said).toEqual([])
    await pass(200)
    expect(said).toEqual([{ ids: ['a'] }])
  })

  it('with a new one as it comes, however short the last talk is ago, where they took that up', async () => {
    opens('a')
    await pass(20_100)
    expect(said).toEqual([{ ids: ['a'] }])
    answered('a')
    opens('b')
    await pass(19_000)
    expect(said).toHaveLength(1)
    await pass(1_100)
    expect(said.at(-1)).toEqual({ ids: ['b'] })
    // Nobody said a word to that one: what comes now waits with the next for the ten minutes.
    opens('c')
    await pass(5 * MINUTE)
    opens('d')
    await pass(4 * MINUTE)
    expect(said).toHaveLength(2)
    expect(held.at(-1)).toMatch(/: Chief began a talk less than ten minutes ago$/)
    await pass(2 * MINUTE)
    // And with it, as nobody had taken it up.
    expect(said.at(-1)).toEqual({ ids: ['a', 'b', 'c', 'd'] })
  })

  it('not for ten minutes after a talk they tapped shut, but with what is urgent, at the time they said, and as they come back', async () => {
    const shut = (): void => { begun.shutAt = around.endedAt = Date.now(); opening.poke() }
    shut()
    opens('a')
    await pass(9 * MINUTE)
    expect(said).toEqual([])
    expect(held.at(-1)).toBe('a: they tapped the last talk shut')
    await pass(MINUTE + 100)
    expect(said).toEqual([{ ids: ['a'] }])
    // Theirs to say when.
    answered('a', { due: Date.now() + 2 * MINUTE, isTheirs: true })
    shut()
    await pass(2 * MINUTE + 100)
    expect(said).toHaveLength(2)
    answered('a')
    shut()
    urgent.add('b')
    opens('b')
    await pass(MINUTE + 100)
    expect(said.at(-1)).toEqual({ ids: ['b'] })
    answered('b')
    shut()
    opens('c')
    await pass(2 * MINUTE)
    expect(said).toHaveLength(3)
    opening.back(0)
    await pass(2_100)
    expect(said.at(-1)).toMatchObject({ ids: ['c'], back: { finished: 0 } })
  })

  it('not within a minute of a talk, nor twice in ten minutes with what they have heard of, nor before they want one', async () => {
    around.endedAt = Date.now()
    opens('a')
    await pass(59_000)
    expect(said).toEqual([])
    await pass(1_100)
    expect(said).toHaveLength(1)
    answered('a')
    await pass(55 * MINUTE)
    opens('b')
    await pass(20_100)
    expect(said).toHaveLength(2)
    answered('b')
    // The hour of the first is over.
    await pass(5 * MINUTE)
    expect(said).toHaveLength(2)
    expect(held).toContain('a: Chief began a talk less than ten minutes ago')
    await pass(5 * MINUTE)
    // With it what is brought again within the hour (part 13a).
    expect(said.map(({ ids }) => ids)).toEqual([['a'], ['b'], ['a', 'b']])
    begun.until = Date.now() + 30 * MINUTE
    opens('d')
    await pass(30 * MINUTE - 1_000)
    expect(said).toHaveLength(3)
    expect(held.at(-1)).toBe('d: they said not now')
    await pass(2_000)
    expect(said).toHaveLength(4)
  })

  it('again with an urgent one at its time, however short the last talk is ago', async () => {
    urgent.add('a')
    opens('a')
    await pass(20_100)
    answered('a')
    await pass(55 * MINUTE)
    opens('b')
    await pass(5 * MINUTE)
    // With it what is brought again within the hour (part 13a).
    expect(said.map(({ ids }) => ids)).toEqual([['a'], ['b'], ['a', 'b']])
  })

  // A Pro takes nothing that Chief begins with while a finger is on it: a minute later nobody knew any more what had been touched.
  it('has said nothing where the Pro did not take it, and tries again in three seconds, then in six, and at last once in a minute', async () => {
    const tries = async (ms: number): Promise<number[]> => { const from = Date.now(), at: number[] = []; for (let n = held.length; Date.now() < from + ms;) { await pass(100); if (held.length > n) at.push(Math.round((Date.now() - from) / 1_000)); n = held.length } return at }
    isTaken = false
    opens('a')
    await pass(20_100)
    expect(held).toEqual(['a: the Pro did not take it'])
    expect(await tries(230_000)).toEqual([3, 9, 21, 45, 93, 153, 213])
    isTaken = true
    await pass(60_100)
    expect(said).toEqual([{ ids: ['a'] }])
    answered('a')
    isTaken = false
    opens('b')
    await pass(20_100)
    isTaken = true
    await pass(3_100)
    expect(said.map(({ ids }) => ids)).toEqual([['a'], ['b']])
  })

  // They were back for 40 ms, and swiped still: the Pro refused it, and as far as they knew nothing waited (2026-12-30, with the real firmware).
  it('as they come back with a touch: once the finger is off again', async () => {
    around.there = false
    opens('a')
    await pass(HOUR)
    around.there = true
    opening.back(0)
    await pass(1_900)
    expect(said).toEqual([])
    await pass(200)
    expect(said).toEqual([{ ids: ['a'], back: { finished: 0 } }])
  })

  it('as they come back: at once, with what is new and what nobody had answered, and not when nothing waits', async () => {
    opening.back(0)
    await pass(3_000)
    expect(said).toEqual([])
    opens('a')
    await pass(20_100)
    opens('b')
    await pass(10_000)
    opening.back(1)
    await pass(2_100)
    expect(said).toEqual([{ ids: ['a'] }, { ids: ['a', 'b'], back: { finished: 1 } }])
    // What they had heard waits for its hour: they know of it.
    answered('a')
    answered('b')
    opening.back(0)
    await pass(MINUTE)
    expect(said).toHaveLength(2)
    opening.back(2)
    await pass(2_100)
    expect(said[2]).toEqual({ ids: [], back: { finished: 2 } })
  })

  // 14.4: nothing of its own while quiet, whatever came up; as it ends, once, what still needs them.
  it('as quiet ends: at once, once, with all that waits, also what came up while it was quiet', async () => {
    opens('a')
    await pass(20_100)
    expect(said).toEqual([{ ids: ['a'] }])
    around = { ...around, quiet: true }
    opening.poke()
    opens('b')
    await pass(HOUR)
    expect([said, held.at(-1)]).toEqual([[{ ids: ['a'] }], 'b: the Pro is set quiet'])
    around = { ...around, quiet: false }
    opening.poke()
    await pass(2_100)
    expect(said.at(-1)).toEqual({ ids: ['a', 'b'], back: { finished: 0, isQuiet: true } })
    // Once: after that, each as it would be anyway.
    opening.poke()
    await pass(HOUR)
    expect(said.filter(({ back }) => back?.isQuiet)).toHaveLength(1)
  })

  it('not while another app has the microphone: one look as it would begin, again a minute later, and once free all that waited as after quiet', async () => {
    micHeld = async () => true
    opens('a')
    await pass(20_100)
    expect([said, held.at(-1), looks]).toEqual([[], "a: another app has the computer's microphone", 1])
    // Not polled: the next look is as it would begin again.
    await pass(50_000)
    opens('b')
    await pass(5_000)
    expect([said, looks]).toEqual([[], 2])
    micHeld = async () => false
    await pass(MINUTE)
    expect(said).toEqual([{ ids: ['a', 'b'], back: { finished: 0, isQuiet: true } }])
    await pass(HOUR)
    expect(said.filter(({ back }) => back?.isQuiet)).toHaveLength(1)
  })

  it('not where they set it quiet, begin to talk or answer it while the look is taken, which can be over a second', async () => {
    micHeld = () => new Promise((done) => setTimeout(() => done(false), 1_600))
    opens('a')
    await pass(20_500)
    expect(looks).toBe(1)
    around.quiet = true
    opening.poke()
    await pass(HOUR)
    expect([said, looks]).toEqual([[], 1])
    around.quiet = false
    opening.poke()
    while (looks < 2) await pass(100)
    around.isTalking = true
    await pass(2_000)
    expect(said).toEqual([])
    around = { ...around, isTalking: false, endedAt: Date.now() }
    opens('b')
    opening.poke()
    while (looks < 3) await pass(100)
    open = ['b']
    await pass(5_000)
    expect(said.map(({ ids }) => ids)).toEqual([['b']])
  })

  it('as today where the look fails', async () => {
    micHeld = async () => { throw new Error('no answer') }
    opens('a')
    await pass(20_100)
    expect([said, looks]).toEqual([[{ ids: ['a'] }], 1])
  })

  describe('with what came of something they asked for', () => {
    const comes = (id = 'n'): void => { news.add(id); owed.add(id); opens(id) }
    it.each([
      ['a talk that ended a moment ago', () => { around = { ...around, endedAt: Date.now() - 1_000 } }],
      ['one that they tapped shut', () => { around = { ...around, endedAt: Date.now() - 1_000 }; begun.shutAt = around.endedAt }],
      ['a talk that Chief began a minute ago', () => { begun = { ...begun, at: Date.now() - MINUTE, times: 1 } }],
      ['a no of a minute ago', () => { begun.noAt = Date.now() - MINUTE }],
    ])('at once, also after %s', async (_, was) => {
      was()
      comes()
      await pass(1_000)
      expect(said).toEqual([{ ids: ['n'] }])
    })
    it('as their hands rest, whatever moment that is, and not while they type', async () => {
      const types = (ms: number): void => moment.hands({ touched: Date.now() - ms, worked: Date.now() - ms, keys: 1, mouse: 0 })
      for (let i = 0; i < 60; i++) { types(0); await pass(1_000) }
      comes()
      for (let i = 0; i < 20; i++) { types(0); opening.moved(); await pass(1_000) }
      expect(said).toEqual([])
      await pass(6_000)
      expect(said).toEqual([{ ids: ['n'] }])
    })
    it('not into what people say to each other: until they are through, a minute at most', async () => {
      moment.voices(true)
      comes()
      await pass(50_000)
      expect(said).toEqual([])
      await pass(11_000)
      expect(said).toEqual([{ ids: ['n'] }])
    })
    it('by itself and before all else', async () => {
      news.add('m'); opens('m'); opens('a')
      await pass(5_000)
      comes()
      await pass(1_000)
      expect(said).toEqual([{ ids: ['n'] }])
    })
    it.each([['they asked for quiet', () => { around.quiet = true }], ['nobody is there', () => { around.there = false; around.isGone = true }], ['they said not now', () => { begun.until = Date.now() + HOUR }]])('and not where %s', async (_, was) => {
      was()
      comes()
      await pass(5 * MINUTE)
      expect(said).toEqual([])
    })
  })

  it('with other news, under the same rules: gathered with what else came up, and not twice in ten minutes', async () => {
    news = new Set(['n', 'm'])
    opens('n')
    await pass(12_000)
    opens('a')
    await pass(8_100)
    expect(said).toEqual([{ ids: ['n', 'a'] }])
    answered('n')
    answered('a')
    opens('m')
    await pass(9 * MINUTE)
    expect(said).toHaveLength(1)
    expect(held.at(-1)).toBe('m: Chief began a talk less than ten minutes ago')
    await pass(MINUTE + 1_000)
    expect(said.at(-1)).toEqual({ ids: ['m'] })
  })

  it('with that once: what nobody had answered once more as they come back, and then never', async () => {
    news = new Set(['n', 'm'])
    opens('n')
    await pass(20_100)
    // Nobody said a word, and it is no decision: it does not come again by itself, not after an hour and not after a day.
    await pass(26 * HOUR)
    opening.poke()
    await pass(MINUTE)
    expect(said).toEqual([{ ids: ['n'] }])
    opening.back(0)
    await pass(2_100)
    expect(said).toEqual([{ ids: ['n'] }, { ids: ['n'], back: { finished: 0 } }])
    opening.back(0)
    await pass(3 * HOUR)
    expect(said).toHaveLength(2)
    // One they had answered does not come again, also not when it was gone for a moment (its agent went on, or Chief started anew).
    opens('m')
    await pass(20_100)
    answered('m')
    open = ['n']
    opening.changed()
    opens('m')
    opening.back(0)
    await pass(3 * HOUR)
    expect(said.filter(({ ids }) => ids.includes('m'))).toHaveLength(1)
  })

  it('nothing for ten minutes after a no, a new one neither, but what is urgent, near its deadline or at their time', async () => {
    opens('a')
    await pass(20_100)
    answered('a', { isNotNow: true })
    opens('b')
    await pass(9 * MINUTE)
    // A prompt that went is a moment for all else, and coming back is one.
    moment.sent(Date.now()); opening.back(0)
    await pass(30_000)
    expect(said).toHaveLength(1)
    expect(held).toContain('b: they wanted none less than ten minutes ago')
    await pass(8 * MINUTE)
    expect(said).toHaveLength(2)
    for (const is of [(id: string) => { urgent.add(id) }, (id: string) => { deadlines.set(id, Date.now() + 8 * MINUTE) }]) {
      for (const id of [...open]) if (begun.raised.has(id)) answered(id, { isNotNow: true })
      const from = said.length, id = `new${from}`
      is(id)
      opens(id)
      await pass(5 * MINUTE)
      expect(said).toHaveLength(from + 1)
    }
  })

  // What Chief says by itself waits for a moment at which they would take it (moment.ts).
  describe('at a break in what they do', () => {
    const does = (): void => { around = { ...around, didAt: Date.now() } }
    /** They type on for so long: a line of the desk every five seconds. */
    const types = async (ms: number): Promise<void> => { for (const end = Date.now() + ms; Date.now() < end;) { moment.hands({ touched: Date.now(), worked: Date.now(), keys: 5, mouse: 0 }); opening.moved(); await pass(5_000) } }

    it('not while they type: as they stop', async () => {
      const stood = vi.fn(async () => true)
      isStill = stood
      opens('a')
      await types(5 * MINUTE)
      expect(said).toEqual([])
      expect(held).toContain('a: they are typing: it waits for a break')
      // No agent is asked anything at each key.
      expect(stood.mock.calls.length).toBeLessThan(12)
      await pass(90_000)
      expect(said).toEqual([{ ids: ['a'] }])
    })
    it('as a prompt of theirs went, five seconds later', async () => {
      opens('a')
      await types(MINUTE)
      moment.hands({ touched: Date.now(), worked: Date.now(), keys: 1, mouse: 0 })
      does()
      moment.sent(Date.now())
      opening.poke()
      await pass(4_000)
      expect(said).toEqual([])
      await pass(1_100)
      expect(said).toEqual([{ ids: ['a'] }])
    })
    it('with what came up meanwhile, in the same opening', async () => {
      opens('a')
      await types(30_000)
      opens('b')
      await types(30_000)
      await pass(MINUTE)
      expect(said).toEqual([{ ids: ['a', 'b'] }])
    })
    it('not while people talk near the Pro, and once they are through', async () => {
      moment.voices(true)
      opens('a')
      await pass(HOUR)
      expect(said).toEqual([])
      expect(held).toContain('a: people talk near the Pro: it waits until they are through')
      moment.voices(false)
      opening.moved()
      await pass(30_000)
      expect(said).toEqual([{ ids: ['a'] }])
    })
    // It was said into what they said to each other, as the minute came (2026-12-31).
    describe('but a time they set themselves', () => {
      const set = async (): Promise<void> => {
        opens('a')
        await pass(3 * MINUTE)
        answered('a', { due: Date.now() + 20 * MINUTE, isTheirs: true })
        await pass(19 * MINUTE)
        said = []
      }
      it('is kept while they type', async () => {
        await set()
        await types(62_000)
        expect(said).toEqual([{ ids: ['a'] }])
      })
      it('waits as people talk near the Pro, until they are through', async () => {
        await set()
        moment.voices(true)
        await pass(MINUTE + 30_000)
        expect(said).toEqual([])
        expect(held.at(-1)).toMatch(/^a: it is the time that was set, and people talk near the Pro/)
        moment.voices(false); opening.moved()
        await pass(1_000)
        expect(said).toEqual([{ ids: ['a'] }])
      })
      it('and a minute at most', async () => {
        await set()
        moment.voices(true)
        await pass(MINUTE + 59_000)
        expect(said).toEqual([])
        await pass(3_000)
        expect(said).toEqual([{ ids: ['a'] }])
      })
      it('and not where it is urgent', async () => {
        await set()
        urgent.add('a'); moment.voices(true)
        await pass(MINUTE + 3_000)
        expect(said).toEqual([{ ids: ['a'] }])
      })
    })
    // Without a keyboard it waited two minutes for a sign of them before it looked again, and that the call was over was the sign (2026-12-31).
    it('as another app frees the microphone, also where nobody can tell the keyboard', async () => {
      opening.close()
      moment = openMoment()
      micHeld = async () => true
      start()
      opens('a')
      await pass(18_000)
      does()
      moment.sent(Date.now())
      await pass(5_000)
      expect(held).toContain("a: another app has the computer's microphone")
      micHeld = async () => false
      await pass(63_000)
      expect(said).toEqual([{ ids: ['a'], back: { finished: 0, isQuiet: true } }])
    })
    it('and a minute after a talk that a call cut off, once the call is over', async () => {
      opening.close()
      moment = openMoment()
      start()
      opens('a')
      moment.back()
      await pass(20_100)
      expect(said).toHaveLength(1)
      answered('a', { due: Date.now() })
      around.endedAt = Date.now()
      micHeld = async () => true
      opening.taken()
      await pass(63_000)
      expect(said).toHaveLength(1)
      micHeld = async () => false
      await pass(63_000)
      expect(said.at(-1)).toEqual({ ids: ['a'], back: { finished: 0, isQuiet: true } })
      expect(said).toHaveLength(2)
      // It was over before Chief could begin anew: that is a moment then, too.
      answered('a', { due: Date.now() })
      around.endedAt = Date.now()
      opening.taken()
      await pass(63_000)
      expect(said).toHaveLength(3)
    })
    it('and not to who types on after the call, nor is the microphone looked at with each key', async () => {
      micHeld = async () => true
      opens('a')
      await pass(20_100)
      expect(looks).toBe(1)
      await types(10 * MINUTE)
      expect(looks).toBeLessThanOrEqual(11)
      micHeld = async () => false
      await types(5 * MINUTE)
      expect(said).toEqual([])
      const { length } = held
      expect(held[length - 1]).toBe('a: they are typing: it waits for a break')
      expect(looks).toBeLessThanOrEqual(12)
      await pass(2 * MINUTE)
      expect(said).toEqual([{ ids: ['a'], back: { finished: 0, isQuiet: true } }])
    })
    // A moment that is there was "not yet" by a millisecond, for as long as anybody waited: a clock goes on while it is asked (2026-12-31).
    it('though the clock goes on at each look at it', async () => {
      opening.close()
      let looked = 0
      const now = (): number => Date.now() + looked++, stood = vi.fn(async () => true)
      isStill = stood
      moment = openMoment(now)
      moment.hands({ touched: now() - MINUTE, worked: now() - MINUTE, keys: 0, mouse: 0 })
      start(now)
      opens('a')
      await pass(21_000)
      expect(said).toEqual([{ ids: ['a'] }])
      expect(stood.mock.calls.length).toBeLessThan(5)
    })
    it('any five seconds do once it has waited for two hours', async () => {
      opens('a')
      await types(HOUR)
      expect(said).toEqual([])
      await types(HOUR + MINUTE)
      expect(said).toEqual([{ ids: ['a'] }])
    })
    it('as they come back, and not within five seconds of a key', async () => {
      around = { ...around, there: false }
      opens('a')
      await pass(10 * MINUTE)
      around = { ...around, there: true }
      does()
      moment.hands({ touched: Date.now(), worked: Date.now(), keys: 1, mouse: 0 })
      opening.back(0)
      await pass(4_900)
      expect(said).toEqual([])
      await pass(200)
      expect(said).toEqual([{ ids: ['a'], back: { finished: 0 } }])
    })
    it('a key as Chief is about to speak still puts it off', async () => {
      micHeld = async () => { moment.hands({ touched: Date.now(), worked: Date.now(), keys: 1, mouse: 0 }); micHeld = async () => false; return false }
      opens('a')
      await pass(20_100)
      expect(said).toEqual([])
      await pass(15_000)
      expect(said).toEqual([{ ids: ['a'] }])
    })
    it('what is urgent goes at once', async () => {
      urgent.add('a')
      opens('a')
      await types(25_000)
      expect(said).toEqual([{ ids: ['a'] }])
    })
    it('and so does the time they said, though another waits for a break', async () => {
      begun.raised.set('b', { times: 1, at: Date.now(), due: Date.now() + 3 * MINUTE + 2_000, isTheirs: true })
      opening.close()
      open = ['b']
      start()
      opens('a')
      await types(3 * MINUTE)
      expect(said).toEqual([])
      await types(10_000)
      expect(said).toEqual([{ ids: ['b', 'a'] }])
    })
    it('leave to run a command waits for one as all else does', async () => {
      news.add('l')
      leaves.add('l')
      opens('l')
      await types(3 * MINUTE)
      expect(said).toEqual([])
      await pass(MINUTE)
      expect(said).toEqual([{ ids: ['l'] }])
    })
    it.each([['a question', () => {}], ['one with a time its agent set', () => { deadlines.set('a', Date.now() + 3 * HOUR) }], ['an idea', () => { news.add('a'); ideas.add('a') }]] as const)('%s that they wanted none of, with no time, comes again at a break, from ten minutes on', async (_, is) => {
      is()
      opens('a')
      await pass(20_100)
      expect(said).toHaveLength(1)
      answered('a', { isNotNow: true })
      opening.poke()
      await pass(9 * MINUTE)
      expect(said).toHaveLength(1)
      await pass(8 * MINUTE)
      expect(said).toHaveLength(2)
    })
  })

  // Part 6's table, by 13a: only an agent that stands still is spoken of by itself. One that asks and works on, or has something
  // running beside, is a row on the list, said as they come back.
  // Part 5: while they talk with an agent, Chief brings nothing of it, until they leave it; then at the next pause (13a).
  describe('of the agent they are talking with', () => {
    /** They write to [agent], and are with it from then on. */
    const writes = (agent: string): void => { talkingWith = agent; around = { ...around, didAt: Date.now() }; moment.sent(Date.now()); opening.poke() }

    it('nothing, for as long as they are with it, while the others go as before', async () => {
      writes('a')
      opens('a')
      await pass(2 * HOUR)
      expect(said).toEqual([])
      expect(held.at(-1)).toBe('a: they are talking with its agent: it waits until they leave it')
      opens('b')
      await pass(MINUTE + 20_100)
      expect(said).toEqual([{ ids: ['b'] }])
    })

    it('as they leave it: at the prompt they send to another', async () => {
      writes('a')
      opens('a')
      await pass(30 * MINUTE)
      writes('c')
      await pass(5_100)
      expect(said).toEqual([{ ids: ['a'] }])
    })

    it('as they leave it by going away: as they come back', async () => {
      writes('a')
      opens('a')
      await pass(5 * MINUTE)
      around = { ...around, there: false }
      talkingWith = undefined
      opening.poke()
      await pass(HOUR)
      expect(said).toEqual([])
      around = { ...around, there: true, didAt: Date.now() }
      opening.back(0)
      await pass(5_100)
      expect(said).toEqual([{ ids: ['a'], back: { finished: 0 } }])
    })

    it('not its leave to run a command either, until they leave it', async () => {
      writes('a')
      news.add('a'); leaves.add('a'); opens('a')
      await pass(30 * MINUTE)
      expect(said).toEqual([])
      writes('c')
      await pass(5_100)
      expect(said).toEqual([{ ids: ['a'] }])
    })

    it('what is urgent of it neither: they see it there', async () => {
      writes('a')
      urgent.add('a'); opens('a')
      await pass(HOUR)
      expect(said).toEqual([])
    })

    it('keeps the deadline for the agent they are talking with through a second row’s hold', async () => {
      writes('a')
      deadlines.set('a', Date.now() + 47 * MINUTE)
      moving.add('a')
      opens('a')
      await pass(22 * MINUTE)
      around.isTalking = true
      opens('b')
      await pass(MINUTE)
      around.isTalking = false
      await pass(9 * MINUTE)
      expect(said[0]?.ids[0]).toBe('a')
      await pass(15 * MINUTE)
      expect(said.filter(({ ids }) => ids.includes('a'))).toHaveLength(1)
    })

    it('but a deadline it set, once, at the last useful moment', async () => {
      writes('a')
      deadlines.set('a', Date.now() + 20 * MINUTE)
      opens('a')
      await pass(4 * MINUTE)
      expect(said).toEqual([])
      await pass(MINUTE + 100)
      expect(said).toEqual([{ ids: ['a'] }])
      await pass(HOUR)
      expect(said).toHaveLength(1)
    })

    it('at the time they said, as they asked', async () => {
      opens('a')
      await pass(20_100)
      answered('a', { due: Date.now() + 10 * MINUTE, isTheirs: true })
      writes('a')
      await pass(10 * MINUTE + 100)
      expect(said.map(({ ids }) => ids)).toEqual([['a'], ['a']])
    })
  })

  describe('of an agent that works on', () => {
    it('not: it waits on the list, and comes once the agent stands still', async () => {
      moving.add('a')
      opens('a')
      await pass(5 * MINUTE)
      expect(said).toEqual([])
      expect(held).toContain('a: its agent works on: it waits on the list')
      moving.delete('a')
      opening.changed()
      await pass(1_100)
      expect(said).toEqual([{ ids: ['a'] }])
    })
    it('not with the others: they go without it', async () => {
      moving.add('a')
      opens('a')
      opens('b')
      await pass(20_100)
      expect(said).toEqual([{ ids: ['b'] }])
    })
    it('as they come back, with the rest', async () => {
      moving.add('a')
      opens('a')
      await pass(5 * MINUTE)
      opening.back(0)
      await pass(2_100)
      expect(said).toEqual([{ ids: ['a'], back: { finished: 0 } }])
    })
    it('looked at again within a minute, where nothing tells that it stopped', async () => {
      moving.add('a')
      opens('a')
      await pass(30_000)
      moving.delete('a')
      await pass(61_000)
      expect(said).toEqual([{ ids: ['a'] }])
    })
  })

  describe('a deadline while the agent works on', () => {
    const due = (id: string, minutes = 10): void => {
      deadlines.set(id, Date.now() + minutes * MINUTE)
      moving.add(id)
      opens(id)
    }

    it('keeps its own clock when a second row waits for a pause after ten minutes without a sign', async () => {
      due('a', 47)
      await pass(22 * MINUTE)
      opens('b')
      open = ['b', 'a']
      await pass(2 * MINUTE)
      expect(said).toEqual([{ ids: ['b'] }])
      await pass(8 * MINUTE - 1)
      expect(said).toHaveLength(1)
      await pass(1)
      expect(said.at(-1)?.ids[0]).toBe('a')
      await pass(15 * MINUTE)
      expect(said.filter(({ ids }) => ids.includes('a'))).toHaveLength(1)
    })

    it.each(['talk', 'quiet', 'locked', 'away', 'no Pro'] as const)('keeps the warning armed through a hold for %s, even without another change of rows', async (why) => {
      due('a', 47)
      await pass(22 * MINUTE)
      around.isTalking = why === 'talk'
      around.quiet = why === 'quiet'
      around.locked = why === 'locked'
      around.there = why !== 'away'
      around.pro = why !== 'no Pro'
      opens('b')
      await pass(2 * MINUTE)
      expect(said).toEqual([])
      around = { ...around, isTalking: false, quiet: false, locked: false, there: true, pro: true }
      await pass(8 * MINUTE)
      expect(said[0]?.ids[0]).toBe('a')
    })

    it('makes time for a deadline even inside the minute after another talk', async () => {
      due('a', 1)
      around.endedAt = Date.now()
      await pass(30_000)
      expect(said).toEqual([{ ids: ['a'] }])
    })

    it('speaks once halfway through a short window, even if they return or other news comes', async () => {
      due('a')
      await pass(5 * MINUTE - 1)
      expect(said).toEqual([])
      await pass(1)
      expect(said).toEqual([{ ids: ['a'] }])
      opening.back(0)
      await pass(2_100)
      opens('b')
      await pass(2 * HOUR)
      expect(said.filter(({ ids }) => ids.includes('a'))).toHaveLength(1)
    })

    it('does not wait out a short deadline, or ask after it', async () => {
      due('a', 1)
      await pass(30_000)
      expect(said).toEqual([{ ids: ['a'] }])
      await pass(2 * MINUTE)
      opening.back(0)
      await pass(2_100)
      expect(said).toHaveLength(1)
    })

    it.each([[8, 4], [20, 10]] as const)('after a tap shut, a deadline in %i minutes is told at minute %i', async (minutes, heard) => {
      begun.shutAt = Date.now()
      around.endedAt = Date.now()
      due('a', minutes)
      await pass(heard * MINUTE - 1)
      expect(said).toEqual([])
      await pass(1)
      expect(said).toEqual([{ ids: ['a'] }])
    })

    // One lay there past its time: a talk had begun a few minutes before, and nobody had answered that one (2026-12-31).
    it('a near one is not held back as Chief began a talk within ten minutes, though nobody had answered that', async () => {
      opens('b')
      await pass(20_100)
      expect(said).toEqual([{ ids: ['b'] }])
      deadlines.set('a', Date.now() + 7 * MINUTE)
      open = ['b', 'a']; opening.changed()
      // Right after they let one go by it takes a better moment, and half of its time at most.
      await pass(3.5 * MINUTE + 100)
      expect(said.at(-1)?.ids).toEqual(['a'])
      expect(said).toHaveLength(2)
    })
    it('and one that is far off waits those ten minutes', async () => {
      opens('b')
      await pass(20_100)
      deadlines.set('a', Date.now() + 47 * MINUTE)
      open = ['b', 'a']; opening.changed()
      await pass(9 * MINUTE)
      expect(said).toEqual([{ ids: ['b'] }])
    })

    it('gives the full fifteen minutes when the agent gave twenty minutes notice', async () => {
      due('a', 20)
      await pass(5 * MINUTE - 1)
      expect(said).toEqual([])
      await pass(1)
      expect(said).toEqual([{ ids: ['a'] }])
    })

    it('gathers deadlines within fifteen minutes of each other, with fifteen minutes to act on the first', async () => {
      due('a', 30)
      due('b', 45)
      due('c', 46)
      await pass(15 * MINUTE - 1)
      expect(said).toEqual([])
      await pass(1)
      expect(said).toEqual([{ ids: ['a', 'b'] }])
      await pass(16 * MINUTE)
      expect(said).toEqual([{ ids: ['a', 'b'] }, { ids: ['c'] }])
    })

    it.each(['answered', 'expired', 'quiet'] as const)('does not speak when %s', async (how) => {
      if (how !== 'answered') around.quiet = true
      due('a')
      await pass(4 * MINUTE)
      if (how === 'answered') { open = []; opening.changed() }
      await pass(7 * MINUTE)
      expect(said).toEqual([])
      around.quiet = false
      opening.back(0)
      await pass(2_100)
      opens('b')
      await pass(2 * HOUR)
      expect(said.every(({ ids }) => !ids.includes('a'))).toBe(true)
    })

    it('checks again after a slow look, before it speaks', async () => {
      opening.close()
      let finish!: () => void
      opening = openOpening({
        waits, deadline: (id) => deadlines.get(id), isUrgent: () => false,
        around: () => around, begun: () => begun, moment, held: () => {},
        isStill: () => new Promise<boolean>((resolve) => { finish = () => resolve(true) }),
        begin: async (ids) => { said.push({ ids }); return ids },
      })
      due('a')
      await pass(20_100)
      open = []
      opening.changed()
      finish()
      await pass(MINUTE)
      expect(said).toEqual([])
    })
  })

  // Identical eight-hour fixtures on both sides of the change. Judge an opening by what happens afterwards, not by
  // the scheduler's inputs. Watching an agent is known to the fixture alone, as is an agent finishing by itself.
  it.each(['busy', 'quiet'] as const)('counts unsolicited openings on a made-up %s working day', async (day) => {
    const start = Date.now()
    const value = new Map<string, 'useful' | 'finished' | 'watching' | 'repeated'>()
    const count = { openings: 0, useful: 0, deadlines: 0, finished: 0, watching: 0, repeated: 0, working: 0 }
    const seen = new Set<string>()
    const record = (): void => {
      for (const { ids } of said.splice(0)) {
        count.openings++
        if (ids.some((id) => deadlines.has(id))) count.deadlines++
        const why = ids.find((id) => value.has(id))
        const reason = why === undefined ? 'working' : seen.has(why) ? 'repeated' : value.get(why)!
        count[reason]++
        for (const id of ids) seen.add(id)
      }
    }
    const clear = (): void => {
      record()
      open = []
      moving.clear()
      value.clear()
      opening.changed()
    }
    for (let hour = 0; hour < 8; hour++) {
      around.didAt = Date.now()
      const stopped = `stopped${hour}`, working = `working${hour}`, timed = `timed${hour}`
      if (day === 'busy' || hour % 4 === 0) {
        value.set(stopped, hour === 1 ? 'finished' : hour === 4 ? 'watching' : hour === 6 ? 'repeated' : 'useful')
        if (hour === 6) begun.raised.set(stopped, { times: 1, at: Date.now(), due: Date.now() + 20_000 })
        opens(stopped)
      }
      moving.add(working)
      opens(working)
      await pass(30_000)
      around.didAt = Date.now()
      opening.poke()
      await pass(hour === 1 ? MINUTE : 3 * MINUTE)
      clear()
      if (day === 'busy' || hour === 3) {
        value.set(timed, hour % 4 === 2 ? 'finished' : 'useful')
        deadlines.set(timed, Date.now() + 10 * MINUTE)
        moving.add(timed)
        opens(timed)
        if (hour % 4 === 2) {
          await pass(4 * MINUTE)
          clear()
        } else {
          await pass(9 * MINUTE)
          clear()
        }
      }
      await pass(start + (hour + 1) * HOUR - Date.now())
      record()
    }
    // Nobody answers one of them all day: two of those that wait for three minutes alone go by unsaid.
    expect(count).toEqual(day === 'busy'
      ? { openings: 12, useful: 10, deadlines: 6, finished: 1, watching: 1, repeated: 0, working: 0 }
      : { openings: 3, useful: 2, deadlines: 1, finished: 0, watching: 1, repeated: 0, working: 0 })
  })

  // Of several that are brought again, one opening: never one each (part 13a, the leader's point 2).
  it('again with all that are brought again within the hour, in one', async () => {
    opens('a')
    await pass(20_100)
    answered('a')
    await pass(30 * MINUTE)
    opens('b')
    await pass(20_100)
    answered('b')
    await pass(30 * MINUTE)
    expect(said.slice(2)).toEqual([{ ids: ['a', 'b'] }])
    await pass(3 * HOUR)
    expect(said.filter(({ ids }) => ids.length === 1).length).toBe(2)
  })

  it('to somebody who did something at a computer of theirs within the hour, whatever else they do since', () => {
    const at = Date.now(), ago = (ms: number) => ({ there: false, lastWord: new Date(at - ms).toISOString() })
    expect([ago(11 * MINUTE), ago(59 * MINUTE), ago(61 * MINUTE), { there: false, lastWord: '' }, { there: true, lastWord: '' }].map((one) => isNear(one, at))).toEqual([true, true, false, false, true])
  })

  it('to somebody at the desk alone, where that is known: its keyboard, its mouse or a Pro was touched in the last minute', () => {
    const now = Date.now(), touched = (ms: number, there: boolean) => ({ there, lastWord: new Date(now).toISOString(), deskAt: new Date(now - ms).toISOString() })
    expect([touched(59_000, true), touched(59_000, false), touched(MINUTE, true)].map((one) => isNear(one, now))).toEqual([true, true, false])
  })
})

describe('as they come back', () => {
  const asks = [{ id: 'a', topic: 'Phone prices', agent: 'Shop' }, { id: 'b', topic: 'Button edge', agent: 'Site' }, { id: 'c', topic: 'The logo', agent: 'Mail' }]
  const said = (rows: number, done: string[], more: Partial<Parameters<typeof openingSaid>[1]> = {}): string => openingSaid(asks.slice(0, rows), { times: 0, isBack: true, tongue: 'en', done, ...more })
  // "Phone prices came up" left out a finish beside it, and who asks.
  it.each([
    [1, ['Docs'], {}, 'Welcome back. Docs is done. Shop has a question about phone prices. Want to hear it?'],
    [1, ['Docs'], { tongue: 'vi' }, 'Về rồi à! Docs làm xong rồi. Shop hỏi về Phone prices. Nghe luôn không?'],
    [1, ['Docs', 'Site'], {}, 'Welcome back. Docs and Site are done. Shop has a question about phone prices. Want to hear it?'],
    [1, ['Docs', 'Site'], { tongue: 'vi' }, 'Về rồi à! Docs và Site đều làm xong rồi. Shop hỏi về Phone prices. Nghe luôn không?'],
    [1, ['Docs', 'Site', 'Mail'], {}, 'Welcome back. Three tasks are done. Shop has a question about phone prices. Want to hear it?'],
    [1, ['Docs', 'Site', 'Mail'], { tongue: 'vi' }, 'Về rồi à! Xong ba việc rồi. Shop hỏi về Phone prices. Nghe luôn không?'],
    [2, [], {}, "Welcome back. Two things need your attention. First up, Shop's question about phone prices."],
    [2, [], { isAgain: true }, "Welcome back. Two things still need your attention. First up, Shop's question about phone prices."],
    [2, [], { broken: ['Mail'] }, "Welcome back. Mail stopped because of an error. Two things need your attention. First up, Shop's question about phone prices."],
    [3, [], { tongue: 'vi' }, 'Về rồi à! Có ba việc cần quyết. Trước hết, Shop hỏi về Phone prices.'],
    [1, [], {}, 'Welcome back. Shop has a question about phone prices. Want to hear it?'],
    [1, [], { times: 1 }, 'There you are. Shop has a question about phone prices. Want to hear it?'],
    [0, ['Docs'], {}, 'Welcome back. Docs is done.'],
    [0, ['Docs'], { tongue: 'vi' }, 'Về rồi à! Docs làm xong rồi.'],
    [0, ['Docs', 'Site'], { isBack: false }, 'Docs and Site are done.'],
    [0, [], { stopped: ['Docs'] }, 'Welcome back. Docs has stopped.'],
    [0, [], { stopped: ['Docs'], tongue: 'vi' }, 'Về rồi à! Docs đã dừng.'],
    [1, ['Docs'], { stopped: ['Site', 'Mail'] }, 'Welcome back. Docs is done. Site and Mail have stopped. Shop has a question about phone prices. Want to hear it?'],
    [0, [], { stopped: ['Docs', 'Site', 'Mail'], tongue: 'vi' }, 'Về rồi à! Ba agent đã dừng.'],
    [0, [], { broken: ['Docs'] }, 'Welcome back. Docs stopped because of an error.'],
    [0, [], { broken: ['Docs'], tongue: 'vi' }, 'Về rồi à! Docs gặp lỗi nên đã dừng.'],
    [0, ['Site'], { broken: ['Docs', 'Mail'] }, 'Welcome back. Site is done. Docs and Mail stopped because of an error.'],
    [1, [], { broken: ['Shop'] }, 'Welcome back. Shop stopped because of an error. Want to hear it?'],
    [1, ['Docs'], { isBack: false }, 'Docs is done. Shop has a question about phone prices. Want to hear it?'],
  ] as Array<[number, string[], Partial<Parameters<typeof openingSaid>[1]>, string]>)('%s ask, %j are done, %j: "%s"', (rows, done, more, words) => {
    expect(said(rows, done, more)).toBe(words)
  })
})

describe('the words it begins with', () => {
  const [one, two, three] = [1, 2, 3].map((n) => ['a', 'b', 'c'].slice(0, n).map((id) => ({ id, topic: topics[id], agent: id })))
  it('names an untitled question in Vietnamese on the first and the next opening', () => {
    const rows = [{ id: 'a', topic: "Nhãn's question", agent: 'Nhãn' }]
    expect(openingSaid(rows, { times: 0, tongue: 'vi' })).toBe('Nhãn có câu hỏi. Nghe luôn không?')
    expect(openingSaid(rows, { times: 0, tongue: 'vi', isAgain: true })).toBe('Nhãn vẫn đang chờ trả lời. Nghe câu hỏi nhé?')
  })
  it.each([
    ['Site', 'en', true, "Site's still waiting for an answer. Want to hear the question again?"], ['Docs', 'en', true, 'Docs is still waiting for an answer. Want to hear the question again?'], ['Site', 'vi', true, 'Site vẫn đang chờ trả lời. Nghe lại câu hỏi nhé?'],
    ['Site', 'en', false, "Site's still waiting for an answer. Want to hear the question?"], ['Site', 'vi', false, 'Site vẫn đang chờ trả lời. Nghe câu hỏi nhé?'],
  ] as const)('one question that comes back says who waits, and "again" where they have heard it (%s, %s, %s)', (agent, tongue, isHeard, words) => {
    for (const times of [0, 1]) expect(openingSaid([{ id: 'a', topic: 'the beta', agent }], { times, tongue, isAgain: true, isHeard })).toBe(words)
  })
  // The same line came each time (2026-12-31).
  it('and is not said twice running: every other time in other words', () => {
    for (const [tongue, isHeard, first, other] of [
      ['en', true, "Site's still waiting for an answer. Want to hear the question again?", 'Site still needs your answer. Want to hear it again?'], ['en', false, "Site's still waiting for an answer. Want to hear the question?", 'Site still needs your answer. Want to hear the question?'],
      ['vi', true, 'Site vẫn đang chờ trả lời. Nghe lại câu hỏi nhé?', 'Site vẫn đang chờ. Nghe lại câu hỏi nhé?'], ['vi', false, 'Site vẫn đang chờ trả lời. Nghe câu hỏi nhé?', 'Site vẫn đang chờ. Nghe câu hỏi nhé?'],
    ] as const) {
      const said: string[] = []
      for (let n = 0; n < 4; n++) said.push(openingSaid([{ id: 'a', topic: 'the beta', agent: 'Site' }], { times: n, tongue, isAgain: true, isHeard, before: said.at(-1) }))
      expect(said).toEqual([first, other, first, other])
    }
  })
  it('one that only told something waits for no answer', () => {
    expect(openingSaid([{ id: 'a', topic: 'the beta', agent: 'Site', isTold: true }], { times: 0, tongue: 'en', isAgain: true })).toBe('Back to the beta. Got a minute now?')
  })
  it('are warm and short, name what it is about, and are never the same twice in a row', () => {
    const other = [{ id: 'a', topic: 'Giá điện thoại', agent: 'Shop', question: 'Đổi giá điện thoại?' }], more = [...other, { id: 'b', topic: 'Kệ sách', agent: 'Site', question: 'Sắp lại kệ sách?' }]
    for (const times of [0, 1, 2]) {
      expect(openingSaid(other, { times, tongue: 'en' })).toBe('Shop has a question for you. Want to hear it?')
      expect(openingSaid([{ ...other[0]!, topic: 'Phone prices', question: 'Shall I change the phone prices?' }], { times, tongue: 'vi' })).toBe('Shop có câu hỏi. Nghe luôn không?')
      expect(openingSaid(more, { times, tongue: 'en' })).toBe("Two things need your attention. First up, Shop's question.")
      expect(openingSaid(more, { times, tongue: 'en', isAgain: true })).toBe("Two things still need your attention. First up, Shop's question.")
    }
    expect(openingSaid(other, { times: 0, isBack: true, tongue: 'en', done: ['Docs'] })).toBe('Welcome back. Docs is done. Shop has a question for you. Want to hear it?')
    expect(openingSaid([{ ...other[0]!, isTold: true }], { times: 0, tongue: 'en' })).toBe('Shop has something for you. Want to hear it?')
    const at = new Date(2026, 5, 1, 18).getTime()
    expect(openingSaid(other, { times: 0, tongue: 'en', by: at, now: at - 3_600_000 })).toBe('Shop needs your answer by 6 pm.')
    // The clock as it is said, the day it is on, and never the same line as the time before.
    const due = (all: Waits[], tongue: 'en' | 'vi', by: number, isAgain = false): string => openingSaid(all, { times: 0, tongue, by, now: at - 3_600_000, isAgain })
    expect([due(one, 'en', at + 1_800_000), due(one, 'en', at + 1_800_000, true), due(one, 'en', at + 15 * 3_600_000)]).toEqual(['a needs your answer about phone prices by 6:30 pm.', 'a still needs your answer about phone prices by 6:30 pm.', 'a needs your answer about phone prices by 9 am tomorrow.'])
    expect([due(other, 'en', at, true), due(other, 'vi', at), due(other, 'vi', at, true)]).toEqual(['Shop still needs your answer by 6 pm.', 'Shop cần câu trả lời về Giá điện thoại trước 6 giờ tối.', 'Shop vẫn cần câu trả lời về Giá điện thoại trước 6 giờ tối.'])
    expect(newsAndSaid('Docs is done.', other, { tongue: 'en' })).toBe('Docs is done. And Shop has a question for you. Got a minute?')
    expect(openingSaid(one, { times: 0, tongue: 'en' })).toBe('a has a question about phone prices. Got a minute?')
    expect(openingSaid(three, { times: 0, tongue: 'en' })).toBe("Three things need your attention. First up, a's question about phone prices.")
    expect(openingSaid(one, { times: 0, tongue: 'vi' })).toBe('a hỏi về Phone prices. Nghe luôn không?')
    expect(openingSaid(three, { times: 0, tongue: 'vi' })).toBe('Có ba việc cần quyết. Trước hết, a hỏi về Phone prices.')
    expect(openingSaid([{ ...one[0]!, isTold: true }, two[1]!], { times: 0, tongue: 'en' })).toBe("Two things need your attention. First up, a's news about phone prices.")
    for (const tongue of ['en', 'vi'] as const) for (const all of [one, three]) for (const isBack of [false, true]) for (let times = 0; times < 6; times++) {
      const said = openingSaid(all, { times, isBack, tongue })
      expect(said.length, said).toBeLessThanOrEqual(isBack ? 100 : 80)
      if (isBack) expect(said).not.toBe(openingSaid(all, { times: times + 1, isBack, tongue }))
      expect(said).toMatch(all === one ? /\?$/ : /First up|Trước hết/)
    }
  })

  it('as quiet ends, are how many still need them, leave to run a command by its own sentence, and the first question itself', () => {
    const LEAVE = "Docs needs permission to run a command on your MacBook. I can't approve it by voice.", ASK = 'Should Shop delay the release?'
    expect(quietOverSaid({ asks: 2, first: ASK, leave: '', leaves: 0, tongue: 'en' })).toBe(`Two things still need your attention. ${ASK}`)
    expect(quietOverSaid({ asks: 1, first: ASK, leave: '', leaves: 0, tongue: 'en' })).toBe(`One thing still needs your attention. ${ASK}`)
    expect(quietOverSaid({ asks: 1, first: ASK, leave: LEAVE, leaves: 1, tongue: 'en' })).toBe(`Two things still need your attention. ${LEAVE} ${ASK}`)
    expect(quietOverSaid({ asks: 0, leave: LEAVE, leaves: 1, tongue: 'en' })).toBe(`One thing still needs your attention. ${LEAVE}`)
    expect(quietOverSaid({ asks: 0, leave: '', leaves: 0, tongue: 'en' })).toBe('')
    expect(quietOverSaid({ asks: 2, first: 'Shop có nên dời bản phát hành không?', leave: '', leaves: 0, tongue: 'vi' })).toBe('Vẫn còn hai việc cần quyết. Shop có nên dời bản phát hành không?')
  })

  it('are the news itself, and then what needs them', () => {
    const all = (...topics: string[]): Waits[] => topics.map((topic) => ({ id: topic, topic, agent: 'Shelf' })), NEWS = 'Shelf is done: the new photo is up.'
    expect(newsAndSaid(NEWS, all(), { tongue: 'en' })).toBe(NEWS)
    expect(newsAndSaid(NEWS, all('Logo'), { tongue: 'en' })).toBe(`${NEWS} And the logo needs you. Got a minute?`)
    expect(newsAndSaid(NEWS, all('Phone prices'), { tongue: 'en' })).toBe(`${NEWS} And phone prices need you. Got a minute?`)
    expect(newsAndSaid(NEWS, all('Logo', 'Phone prices', 'Button edge'), { isBack: true, tongue: 'en' })).toBe(`Welcome back. ${NEWS} And three things need you, the logo first. Got a minute?`)
    expect(newsAndSaid('Shelf xong rồi: hình mới đã lên.', all('Giá điện thoại'), { tongue: 'vi' })).toBe('Shelf xong rồi: hình mới đã lên. Còn Giá điện thoại đang chờ. Rảnh không?')
    expect(newsAndSaid('Shelf xong rồi: hình mới đã lên.', all('Giá điện thoại', 'Nút'), { isBack: true, tongue: 'vi' })).toBe('Về rồi à! Shelf xong rồi: hình mới đã lên. Còn hai việc đang chờ, Giá điện thoại trước. Rảnh không?')
  })
  it('are answered with yes, what is it, or later', () => {
    for (const words of ['yes', 'sure', 'yeah what is it', "what's up", 'go on', 'tell me', 'Mhmm', 'about what?', 'ừ nói đi', 'gì vậy', 'có', 'nghe nè']) { expect(wantsIt(words), words).toBe(true); expect(isBusy(words), words).toBe(false) }
    for (const words of ['later', 'not now', "I'm busy", 'no', "I'm in a meeting", 'give me ten minutes', 'để sau nhé', 'đang bận', 'lát nữa']) { expect(isBusy(words), words).toBe(true); expect(wantsIt(words), words).toBe(false) }
    for (const words of ['how is Site', 'tell Docs to wait', 'hmm']) { expect(wantsIt(words), words).toBe(false); expect(isBusy(words), words).toBe(false) }
  })
})

describe('an answer to "Got a minute?", as people speak', () => {
  const GO = [
    'hi', 'Hi.', 'hello', 'hey', 'yo', 'hey there', 'hi chief', 'yeah?', 'yes?', 'yeah', 'yep', 'sure', 'ok', 'okay go', 'alright', 'mhm', 'uh-huh', 'huh?', 'hm?', 'what', 'what is it', "what's up", 'what now', 'what about it', 'about what', 'go', 'go on', 'go ahead', 'shoot', 'tell me', 'talk to me', "I'm here", "I'm listening", 'all ears', "let's hear it", 'say it',
    'make it quick', 'quickly', 'fine', 'come on', 'good morning', 'hi how are you', 'yeah what is it', 'hello yeah go ahead', 'sure what have you got', 'I have a minute', 'one minute, go', 'now is good', 'why not', 'oh hi', 'oh yeah?', 'what do you need', 'what happened', 'yes chief', 'okay okay go on', 'speak', "I'm back", 'right here', 'sup', 'im here now',
    'alo', 'a lô', 'ơi', 'gì', 'gì đó', 'gì vậy', 'gì thế em', 'sao', 'sao em', 'có gì không', 'có chuyện gì', 'chuyện gì đó', 'nói đi', 'nói đi em', 'nói nghe', 'nói lẹ đi', 'nghe nè', 'anh nghe', 'anh nghe đây', 'anh đây', 'dạ', 'ừ', 'ừ nói đi', 'ờ', 'được', 'rảnh', 'rảnh nè', 'có', 'kể đi', 'chào em', 'hả', 'vụ gì', 'về cái gì', 'cái gì đó', 'ơi gì vậy em', 'ok nói luôn đi', 'alo nghe nè', 'anh về rồi', 'anh về rồi nè',
  ]
  const NOT = [
    'later', 'not now', 'maybe later', 'not right now', "I'm busy", 'busy', 'kind of busy right now', 'in a meeting', "I'm in a meeting", "sorry I'm on a call", 'on the phone', "I'm driving", "can't talk", "I can't right now", 'no time', 'no', 'nope', 'no thanks', 'not a good time', 'bad time', 'another time', 'come back later', 'ask me later', 'give me ten minutes', 'in an hour', 'after lunch', 'not today', 'tomorrow', 'hi not now', 'yeah later', 'no not now', 'leave me alone', 'be quiet', 'stop', 'shh', "I'm eating",
    'để sau', 'để sau đi', 'lát nữa', 'lát nữa nha em', 'chút nữa', 'bận', 'đang bận', 'anh đang bận', 'bận rồi', 'đang họp', 'anh đang họp', 'đang nghe điện thoại', 'đang lái xe', 'không', 'không rảnh', 'chưa rảnh', 'thôi', 'khỏi', 'để mai', 'mai đi', 'khi khác', 'lúc khác', 'im đi', 'giờ không được', 'chưa được', 'alo đang bận', 'đang ăn',
  ]
  it.each(GO)('"%s" is to go on', (words) => { expect([wantsIt(words), isBusy(words)]).toEqual([true, false]) })
  it.each(NOT)('"%s" is not now', (words) => { expect([wantsIt(words), isBusy(words)]).toEqual([false, true]) })
  it.each([
    'is Shelf busy', 'how is Porch', 'tell Porch to wait', 'hmm', 'uh', '', 'the later version', 'what is the weather', 'what is it about the price that is wrong', 'who is there', 'stop Porch', 'no go on', 'he is in a meeting', 'hello this is about the printer', 'go to the shop', 'what is waiting', 'yes and tell Porch to stop',
    'Shelf bận không', 'nó đang làm gì', 'có gì chờ không', 'bảo Porch dừng', 'mai trời mưa', 'nói Porch dừng lại', 'gì mà lâu vậy',
  ])('"%s" is neither', (words) => { expect([wantsIt(words), isBusy(words)]).toEqual([false, false]) })
})

it('what was brought for nothing rests ten minutes, and twice as long each time, a day at most', () => {
  expect([1, 2, 3, 4, 20].map((tries) => againMs(tries) / MINUTE)).toEqual([10, 20, 40, 80, 24 * 60])
})

describe('until when they want none of it', () => {
  const NOW = new Date(2026, 11, 29, 14, 0).getTime(), minutes = (words: string): number => Math.round(((busyUntil(words, NOW) ?? NaN) - NOW) / 6_000) / 10
  it('is their own time, two minutes for "hold on", and none for "later" or a no', () => {
    for (const [words, n] of [
      ['five minutes', 5], ['give me ten minutes', 10], ['half an hour', 30], ['in twenty minutes', 20], ['just five more minutes', 5], ['an hour', 60], ['5 phút nữa', 5], ['cho anh mười phút', 10], ['nửa tiếng nữa', 30],
      ['one second', 2], ['hold on', 2], ['wait', 2], ['just a moment', 2], ["I'll be right back", 2], ['yeah one sec', 2], ['chờ chút', 2], ['đợi xíu', 2],
      ['later', NaN], ['not now', NaN], ['busy', NaN], ['no', NaN], ["I'm in a meeting", NaN], ['để sau', NaN],
    ] as const) { expect(minutes(words), words).toBe(n); expect(isBusy(words), words).toBe(true); expect(wantsIt(words), words).toBe(false) }
  })
  it('and a yes with a condition is a yes, a "not really" a no', () => {
    for (const words of ['yes but make it short', 'I guess', 'only if it is quick', 'yeah, make it quick', 'one minute', 'nói nhanh thôi']) expect([wantsIt(words), isBusy(words)], words).toEqual([true, false])
    for (const words of ['not really', 'I do not have time', "I don't have time right now", "I'd rather not", "I'm good, thanks.", "I'm good", "We're all set, thank you."]) expect([wantsIt(words), isBusy(words)], words).toEqual([false, true])
    for (const words of ['wait until Monday', 'the page is back', 'tell Docs to wait', 'is it ready', 'five new pages']) expect(isWait(words), words).toBe(false)
  })
})

describe('a question that ends in a no is no "not now"', () => {
  it.each(['Vậy được không?', 'Vậy ok không em?', 'Được chưa em?', 'Đi không?', 'Rồi được chưa?', 'Được không vậy?', 'Chắc không?'])('"%s"', (words) => { expect([hasNoTime(words), isBusy(words)]).toEqual([false, false]) })
  it.each(['Để sau được không?', 'Để mai được không?', 'Lát nữa được không?', 'Chờ chút được không?', 'Đợi anh chút được không?', 'Mai được không?', 'Để tối nay được không?', 'Năm phút nữa được không?', 'Để sau được chưa?', 'Anh đang bận.', 'Không rảnh.', 'Để sau nhé?'])('"%s" is one all the same', (words) => { expect(hasNoTime(words)).toBe(true) })
})
