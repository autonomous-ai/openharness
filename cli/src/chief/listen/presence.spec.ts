import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChiefAgent, ChiefMessage, Decision, Presence } from '../types.js'
import { newSince, openPresence } from './presence.js'

const START = Date.parse('2026-12-29T09:00:00.000Z'), MINUTE = 60_000
const at = (minutes: number): string => new Date(START + minutes * MINUTE).toISOString()

describe('whether the person is there', () => {
  let told: Presence[]
  let person: ReturnType<typeof openPresence>
  beforeEach(() => {
    vi.useFakeTimers({ now: START })
    told = []
    person = openPresence((presence) => told.push(presence))
  })
  afterEach(() => { person.close(); vi.useRealTimers() })
  const pass = (minutes: number): void => { vi.advanceTimersByTime(minutes * MINUTE) }

  it('is known by what they do, and ten minutes after the last of it they are gone', () => {
    expect(person.now()).toEqual({ there: false, since: '', lastWord: '' })
    person.seen()
    expect(person.now()).toEqual({ there: true, since: at(0), lastWord: at(0) })
    pass(9)
    person.seen()
    pass(9)
    expect(told).toEqual([{ there: true, since: at(0), lastWord: at(0) }])
    expect(person.now()).toEqual({ there: true, since: at(0), lastWord: at(9) })
    pass(1)
    expect(told.at(-1)).toEqual({ there: false, since: at(9), lastWord: at(9) })
    pass(600)
    expect(told).toHaveLength(2)
  })

  it('is back once they do something again, with when they had gone', () => {
    person.seen()
    pass(30)
    person.seen()
    expect(told.at(-1)).toEqual({ there: true, since: at(30), lastWord: at(30), wentAt: at(0) })
    pass(5)
    expect(person.now()).toMatchObject({ there: true, wentAt: at(0) })
  })

  it('ends with the lock at once, and an unlock is a sign of them; away for a coffee is no coming back', () => {
    person.seen()
    pass(1)
    person.locked(true)
    expect(told.at(-1)).toEqual({ there: false, since: at(1), lastWord: at(0) })
    // From the phone, while the computer is locked: they are not at it.
    person.seen()
    expect(person.now()).toEqual({ there: false, since: at(1), lastWord: at(1) })
    pass(4)
    person.locked(false)
    expect(told.at(-1)).toEqual({ there: true, since: at(5), lastWord: at(5) })
    person.locked(true)
    pass(45)
    person.locked(false)
    expect(told.at(-1)).toEqual({ there: true, since: at(50), lastWord: at(50), wentAt: at(5) })
  })

  it('is away from the last thing they did anywhere: at another computer all along, with this one locked, is no coming back', () => {
    person.seen()
    person.locked(true)
    for (let i = 0; i < 5; i++) { pass(9); person.seen() }
    pass(5)
    person.locked(false)
    expect(told.at(-1)).toEqual({ there: true, since: at(50), lastWord: at(50) })
    // And from there on away: since they were last at the other, not since the lock.
    person.locked(true)
    pass(20)
    person.seen()
    pass(40)
    person.locked(false)
    expect(told.at(-1)).toEqual({ there: true, since: at(110), lastWord: at(110), wentAt: at(70) })
  })

  it('ends in a sleep with no lock, which moves the clock and no timer', () => {
    const sleep = (minutes: number): void => { vi.setSystemTime(Date.now() + minutes * MINUTE) }
    person.seen()
    sleep(12)
    expect(person.now()).toEqual({ there: false, since: at(0), lastWord: at(0) })
    person.seen()
    expect(told.at(-1)).toEqual({ there: true, since: at(12), lastWord: at(12), wentAt: at(0) })
    // Their first touch after it is a coming back, though nobody had asked in between.
    sleep(60)
    person.seen()
    expect(told.at(-1)).toEqual({ there: true, since: at(72), lastWord: at(72), wentAt: at(12) })
    // And with none, it is told within a minute of the wake.
    sleep(60)
    pass(1)
    expect(told.at(-1)).toEqual({ there: false, since: at(72), lastWord: at(72) })
  })

  it('takes the first word of the lock for what is, not for an unlock', () => {
    person.locked(false)
    expect(told).toEqual([])
    expect(person.now().there).toBe(false)
  })

  it('is by when they wrote, not by when that was read: of a computer that was away, or an hour ago', () => {
    person.wrote(START - 60 * MINUTE)
    expect(person.now()).toEqual({ there: false, since: at(-60), lastWord: at(-60) })
    person.wrote(START - 4 * MINUTE)
    expect(person.now()).toEqual({ there: true, since: at(-4), lastWord: at(-4) })
    person.wrote(START - 30 * MINUTE)
    expect(person.now().lastWord).toBe(at(-4))
    pass(6)
    expect(person.now().there).toBe(false)
    // A computer whose clock is ahead.
    person.wrote(START + 600 * MINUTE)
    expect(person.now()).toMatchObject({ there: true, lastWord: at(6) })
  })

  // Written on a phone it had Chief say "Welcome back" to an empty desk.
  describe('by the keyboard and the mouse of this computer, where these are told', () => {
    let touches: number[]
    const begin = (before?: Parameters<typeof openPresence>[1]): void => {
      person.close()
      told = []
      touches = []
      person = openPresence((presence) => told.push(presence), before, Date.now, () => touches.push(Date.now()))
    }
    beforeEach(() => { begin({ there: false, since: START - 60 * MINUTE, seenAt: START - 60 * MINUTE, deskAt: START - 60 * MINUTE }) })

    it('and not by what they write to an agent, which comes from anywhere', () => {
      person.touched(START)
      expect(told).toEqual([{ there: true, since: at(0), lastWord: at(-60), deskAt: at(0), wentAt: at(-60) }])
      pass(8)
      person.wrote(Date.now())
      pass(2)
      expect(told.at(-1)).toEqual({ there: false, since: at(0), lastWord: at(8), deskAt: at(0) })
      pass(20)
      person.wrote(Date.now())
      expect(told).toHaveLength(2)
      expect(person.now()).toEqual({ there: false, since: at(0), lastWord: at(30), deskAt: at(0) })
      // Back since they left the desk, not since the phone.
      pass(5)
      person.touched(Date.now())
      expect(told.at(-1)).toEqual({ there: true, since: at(35), lastWord: at(30), deskAt: at(35), wentAt: at(0) })
    })

    it('a touch of the Pro and an unlock are signs as well', () => {
      person.touched(START - 60 * MINUTE)
      expect(told).toEqual([])
      person.seen()
      expect(told).toEqual([{ there: true, since: at(0), lastWord: at(0), deskAt: at(0), wentAt: at(-60) }])
      person.locked(true)
      pass(30)
      person.locked(false)
      expect(told.at(-1)).toEqual({ there: true, since: at(30), lastWord: at(30), deskAt: at(30), wentAt: at(0) })
    })

    it('tells of a touch after a minute without, and of none while they go on', () => {
      person.touched(START)
      for (const _ of [1, 2, 3, 4]) { pass(0.5); person.touched(Date.now()) }
      expect(touches).toEqual([])
      pass(0.9)
      person.touched(Date.now())
      expect(touches).toEqual([])
      pass(1)
      person.touched(Date.now())
      expect(touches).toEqual([Date.now()])
      pass(3)
      person.seen()
      expect(touches).toEqual([START + 3.9 * MINUTE, Date.now()])
    })

    it('claims no coming back at its first start, and knows one after a restart', () => {
      begin({ there: false, since: START - 60 * MINUTE, seenAt: START - 60 * MINUTE })
      person.touched(START - 1_000)
      expect(told).toEqual([{ there: true, since: new Date(START - 1_000).toISOString(), lastWord: at(-60), deskAt: new Date(START - 1_000).toISOString() }])
      const kept = person.known()
      pass(60)
      begin(kept)
      person.touched(Date.now())
      expect(told.at(-1)).toMatchObject({ there: true, wentAt: new Date(START - 1_000).toISOString() })
    })

    it('by what they write again once nobody can tell', () => {
      person.touched(START)
      pass(30)
      person.untold()
      person.wrote(Date.now())
      expect(told.at(-1)).toEqual({ there: true, since: at(30), lastWord: at(30), wentAt: at(0) })
    })
  })

  it('is no coming back while little is known of before: Chief learns at its first start, agent by agent, when they last wrote', () => {
    person.wrote(START - 180 * MINUTE)
    pass(1)
    person.seen()
    expect(told).toEqual([{ there: true, since: at(1), lastWord: at(1) }])
  })

  it('is not by what turns out to be a program\'s: they are gone since the last thing they did themselves, and come back from there', () => {
    person.seen()
    pass(60)
    person.wrote(START + 60 * MINUTE)
    expect(told.at(-1)).toMatchObject({ there: true, wentAt: at(0) })
    person.tookBack(START + 60 * MINUTE, START - 30 * MINUTE)
    expect(told.at(-1)).toEqual({ there: false, since: at(0), lastWord: at(0) })
    // Found out only once they counted as gone again; and by a computer whose clock is ahead.
    person.wrote(START + 61 * MINUTE)
    pass(20)
    person.tookBack(START + 61 * MINUTE, START - 30 * MINUTE)
    expect(person.now()).toEqual({ there: false, since: at(0), lastWord: at(0) })
    pass(10)
    person.seen()
    expect(told.at(-1)).toEqual({ there: true, since: at(90), lastWord: at(90), wentAt: at(0) })
  })

  it('stays by what they did since, or had written since to another agent', () => {
    person.wrote(START)
    pass(1)
    person.seen()
    person.tookBack(START, 0)
    expect(person.now()).toEqual({ there: true, since: at(0), lastWord: at(1) })
    pass(1)
    person.wrote(START + 2 * MINUTE)
    const again = openPresence(() => {}, person.known())
    again.tookBack(START + 2 * MINUTE, START)
    // What they did at the Pro is known after a restart too.
    expect(again.now()).toMatchObject({ there: true, lastWord: at(1) })
    again.close()
  })

  it('goes on where it was after a restart', () => {
    person.wrote(START - 2 * MINUTE)
    const again = openPresence(() => { throw new Error('no news') }, person.known())
    expect(again.now()).toEqual({ there: true, since: at(-2), lastWord: at(-2) })
    again.close()
    pass(60)
    const later: Presence[] = [], after = openPresence((presence) => later.push(presence), person.known())
    expect(after.now()).toEqual({ there: false, since: at(-2), lastWord: at(-2) })
    after.seen()
    expect(later).toEqual([{ there: true, since: at(60), lastWord: at(60), wentAt: at(-2) }])
    after.close()
  })

  it('tells nothing after it is closed', () => {
    person.seen()
    person.close()
    person.seen()
    person.now()
    expect(vi.getTimerCount()).toBe(0)
    pass(60)
    expect(told).toHaveLength(1)
  })
})

describe('what is new since they went', () => {
  const agent = (name: string, more: Partial<ChiefAgent>): ChiefAgent => ({ id: name, machine: 'm', machineName: 'Desk', name, engine: 'Codex', folder: '', state: 'idle', last: 3, answered: 1, person: 1, personAt: at(-20), at: at(-5), ...more })
  const said = (...lines: Array<[n: number, minutes: number, from: ChiefMessage['from'], text: string]>): ChiefMessage[] => lines.map(([n, minutes, from, text]) => ({ n, at: at(minutes), from, text }))
  const reader = (agents: Array<[ChiefAgent, ChiefMessage[]]>): Parameters<typeof newSince>[0] => ({
    agents: () => agents.map(([one]) => one),
    read: async (id, { after, limit = 50 } = {}) => {
      const all = agents.find(([one]) => one.id === id)![1]
      return after !== undefined ? all.filter(({ n }) => n > after).slice(0, limit) : all.slice(-limit)
    },
  })
  const decision = (id: string, more: Partial<Decision>): Decision => ({ id, t: at(-5), kind: 'other', agent: 'a', machine: 'm', message: 1, question: '', options: [], facts: [], spoken: '', pick: 0, why: '', by: '', ...more })

  it('is what finished that they had asked for themselves, with their words and its last', async () => {
    const news = await newSince(reader([
      [agent('early', { at: at(-15) }), said([1, -20, 'person', 'fix the login'], [2, -16, 'tool', 'Bash'], [3, -15, 'agent', 'Fixed.'])],
      [agent('api', {}), said([1, -20, 'person', 'fix the login'], [2, -9, 'tool', 'Bash'], [3, -8, 'agent', 'Fixed, and tested.'])],
      [agent('web', { state: 'stopped' }), said([1, -20, 'person', 'new button'], [2, -6, 'tool', 'Bash'], [3, -5, 'agent', 'It is there.'])],
      [agent('busy', { state: 'working' }), said([1, -20, 'person', 'x'], [3, -5, 'agent', 'I go on.'])],
      [agent('asks', { state: 'asking' }), said([1, -20, 'person', 'x'], [3, -5, 'agent', 'Which one?'])],
      [agent('broken', { state: 'failed' }), said([1, -20, 'person', 'x'], [3, -5, 'harness', 'A limit.'])],
      // Its lead gave it more work since: what it finished is the lead's.
      [agent('helper', { answered: 2 }), said([1, -20, 'person', 'x'], [2, -9, 'other', 'and now this'], [3, -5, 'agent', 'Done.'])],
      [agent('own', { person: 0, answered: 0 }), said([3, -5, 'agent', 'Done.'])],
      [agent('silent', { last: 1 }), said([1, -5, 'person', 'x'])],
    ]), [], at(-10))
    expect(news.finished.map(({ agent: { name }, asked, said: last }) => [name, asked.text, last.text])).toEqual([['web', 'new button', 'It is there.'], ['api', 'fix the login', 'Fixed, and tested.']])
  })

  it('is what stopped on an error meanwhile, and not on a limit', async () => {
    const news = await newSince(reader([
      [agent('broken', { state: 'failed', at: at(-5) }), said([1, -20, 'person', 'x'], [3, -5, 'harness', 'API Error: 500'])],
      [agent('earlier', { state: 'failed', at: at(-15) }), said([1, -20, 'person', 'x'], [3, -15, 'harness', 'API Error: 500'])],
      [agent('limit', { state: 'failed', at: at(-5) }), said([1, -20, 'person', 'x'], [3, -5, 'harness', "You've hit your session limit · resets 3pm"])],
      [agent('held', { state: 'failed', at: at(-5), last: 1 }), said([1, -20, 'person', 'x'])],
      [agent('helper', { state: 'failed', at: at(-5), answered: 2 }), said([1, -20, 'person', 'x'], [2, -9, 'other', 'and this'], [3, -5, 'harness', 'API Error: 500'])],
    ]), [], at(-10))
    expect([news.finished, news.broken.map(({ agent: { name } }) => name)]).toEqual([[], ['broken']])
  })

  it('is what opened and waits, and what ended without them', async () => {
    const news = await newSince(reader([]), [
      decision('before', { t: at(-30) }),
      decision('left', { t: at(-30), how: 'moved_on', called: at(-3) }),
      decision('left before', { t: at(-30), how: 'moved_on', called: at(-20) }),
      decision('late', { t: at(-2) }),
      decision('new', { t: at(-8) }),
      decision('new and gone', { t: at(-7), how: 'moved_on', called: at(-1) }),
      decision('theirs', { t: at(-6), how: 'typed', called: at(-1) }),
      decision('put off', { t: at(-6), how: 'later', called: at(-1), until: at(60) }),
    ], at(-10))
    expect(news.opened.map(({ id }) => id)).toEqual(['new', 'late'])
    expect(news.decided.map(({ id }) => id)).toEqual(['left', 'new and gone'])
  })
})
