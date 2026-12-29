import { describe, expect, it } from 'vitest'
import { blocked, cooldownOf, counts, fromReading, newest, nextAccount, showsRoom, type Candidate } from './rules.js'
import type { Cooldown, Identity, Stop, UsageWindow } from './types.js'

const NOW = 1_800_000_000_000
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const five = (usedPercent: number, at = NOW, resetsAt: number | null = NOW + 3 * HOUR): UsageWindow => ({ window: 'five_hour', usedPercent, resetsAt, at })
const week = (usedPercent: number, at = NOW, resetsAt: number | null = NOW + 4 * DAY): UsageWindow => ({ window: 'seven_day', usedPercent, resetsAt, at })
const model = (name: string, usedPercent: number, at = NOW): UsageWindow => ({ window: 'model', model: name, usedPercent, resetsAt: NOW + 4 * DAY, at })

describe('what a reading says of an account', () => {
  it('a spent window is a limit until that window\'s own reset', () => {
    expect(fromReading('claude', 'k', [five(100), week(100)], NOW).cool).toEqual([
      { engine: 'claude', key: 'k', window: 'five_hour', until: NOW + 3 * HOUR, hitAt: NOW },
      { engine: 'claude', key: 'k', window: 'seven_day', until: NOW + 4 * DAY, hitAt: NOW },
    ])
  })

  it('a window with room is no limit, and says when it was read', () => {
    expect(fromReading('codex', 'k', [five(99.9, NOW - MINUTE), week(100)], NOW)).toEqual({
      cool: [{ engine: 'codex', key: 'k', window: 'seven_day', until: NOW + 4 * DAY, hitAt: NOW }],
      room: [{ window: 'five_hour', at: NOW - MINUTE }],
    })
  })

  it('a model\'s week is that model\'s alone', () => {
    expect(fromReading('claude', 'k', [model('Opus', 100), model('Sonnet', 20)], NOW)).toEqual({
      cool: [{ engine: 'claude', key: 'k', window: 'model', model: 'Opus', until: NOW + 4 * DAY, hitAt: NOW }],
      room: [{ window: 'model', model: 'Sonnet', at: NOW }],
    })
  })

  it('yesterday\'s spent reading still stands while its reset is ahead', () => {
    expect(fromReading('claude', 'k', [week(100, NOW - DAY)], NOW).cool).toMatchObject([{ until: NOW + 4 * DAY, hitAt: NOW - DAY }])
  })

  it('one whose reset has passed says nothing any more', () => {
    expect(fromReading('claude', 'k', [five(100, NOW - 4 * HOUR, NOW)], NOW)).toEqual({ cool: [], room: [] })
  })

  it('a spent one that names no reset is a limit for 5 hours', () => {
    expect(fromReading('claude', 'k', [five(100, NOW - HOUR, null)], NOW).cool).toMatchObject([{ until: NOW + 4 * HOUR }])
    expect(fromReading('claude', 'k', [five(100, NOW - 5 * HOUR, null)], NOW).cool).toEqual([])
  })
})

describe('the newest of several computers\' readings', () => {
  it('each window\'s own newest, whichever computer it came from and whichever is heard last', () => {
    const here = [five(70, NOW), week(10, NOW - HOUR)], there = [five(40, NOW - 5 * MINUTE), week(12, NOW - MINUTE)]
    const both = [five(70, NOW), week(12, NOW - MINUTE)]
    expect(newest([here, there])).toEqual(both)
    expect(newest([there, here])).toEqual(both)
  })

  it('two models\' weeks are two windows', () => {
    expect(newest([[model('Opus', 80, NOW - HOUR)], [model('Sonnet', 5), model('Opus', 90)]])).toEqual([model('Opus', 90), model('Sonnet', 5)])
  })

  it('two read at the same moment give the same one on both computers: the fuller', () => {
    expect(newest([[five(40)], [five(41)]])).toEqual([five(41)])
    expect(newest([[five(41)], [five(40)]])).toEqual([five(41)])
  })

  it('and of two as full: the later reset, or the one that says a reset', () => {
    const soon = five(40), later = five(40, NOW, NOW + 4 * HOUR), unsaid = five(40, NOW, null)
    for (const both of [[soon, later], [later, soon]]) expect(newest(both.map((each) => [each]))).toEqual([later])
    for (const both of [[soon, unsaid], [unsaid, soon]]) expect(newest(both.map((each) => [each]))).toEqual([soon])
  })

  it('no reading at all is none', () => {
    expect(newest([])).toEqual([])
    expect(newest([[], []])).toEqual([])
  })
})

const stop = (over: Partial<Stop> = {}): Stop =>
  ({ id: 's', agentId: 'agent', engine: 'claude', window: 'five_hour', model: null, resetsAt: NOW + 3 * HOUR, at: NOW, ...over })
const fiveHourStop = stop(), weeklyStop = stop({ window: 'seven_day', resetsAt: NOW + 4 * DAY })
const opusStop = stop({ window: 'model', model: 'Opus', resetsAt: NOW + 2 * DAY })

describe('the cooldown a stop makes', () => {
  it('a 5-hour stop cools the account until the 5-hour reset', () => {
    expect(cooldownOf(fiveHourStop, 'k')).toEqual({ engine: 'claude', key: 'k', window: 'five_hour', until: NOW + 3 * HOUR, hitAt: NOW })
  })

  it('a weekly stop cools the account until the weekly reset', () => {
    expect(cooldownOf(weeklyStop, 'k')).toEqual({ engine: 'claude', key: 'k', window: 'seven_day', until: NOW + 4 * DAY, hitAt: NOW })
  })

  it('a model\'s stop names the model', () => {
    expect(cooldownOf(opusStop, 'k')).toEqual({ engine: 'claude', key: 'k', window: 'model', model: 'Opus', until: NOW + 2 * DAY, hitAt: NOW })
  })

  it('one that names no reset lasts 5 hours from the stop', () => {
    expect(cooldownOf(stop({ resetsAt: null, at: NOW - HOUR }), 'k').until).toBe(NOW + 4 * HOUR)
  })
})

describe('whether a stop counts', () => {
  const at = { pickedAt: NOW - HOUR, handled: false, now: NOW + MINUTE }

  it('one after the person\'s pick, with its reset ahead, does', () => {
    expect(counts(fiveHourStop, at)).toBe(true)
  })

  it('one before the person\'s pick, or at that moment, does not', () => {
    expect(counts(fiveHourStop, { ...at, pickedAt: NOW + 1 })).toBe(false)
    expect(counts(fiveHourStop, { ...at, pickedAt: NOW })).toBe(false)
  })

  it('one that was handled does not', () => {
    expect(counts(fiveHourStop, { ...at, handled: true })).toBe(false)
  })

  it('one whose reset is past, or now, does not', () => {
    expect(counts(fiveHourStop, { ...at, now: NOW + 3 * HOUR - 1 })).toBe(true)
    expect(counts(fiveHourStop, { ...at, now: NOW + 3 * HOUR })).toBe(false)
    expect(counts(fiveHourStop, { ...at, now: NOW + DAY })).toBe(false)
  })

  it('one that names no reset does for 5 hours', () => {
    expect(counts(stop({ resetsAt: null }), { ...at, now: NOW + 5 * HOUR - 1 })).toBe(true)
    expect(counts(stop({ resetsAt: null }), { ...at, now: NOW + 5 * HOUR })).toBe(false)
  })
})

describe('whether an account is at a limit', () => {
  const day: Cooldown = { engine: 'claude', key: 'k', window: 'five_hour', until: NOW + 3 * HOUR, hitAt: NOW }
  const weekly: Cooldown = { ...day, window: 'seven_day', until: NOW + 4 * DAY }
  const opus: Cooldown = { ...day, window: 'model', model: 'Opus', until: NOW + 2 * DAY }

  it('it is until the cooldown ends, and not at that moment', () => {
    expect(blocked('k', null, [day], NOW + 3 * HOUR - 1)).toEqual(day)
    expect(blocked('k', null, [day], NOW + 3 * HOUR)).toBeNull()
  })

  it('another account\'s cooldown is not its own', () => {
    expect(blocked('other', null, [day, weekly], NOW)).toBeNull()
  })

  it('one that a later reading ended blocks nothing', () => {
    expect(blocked('k', null, [{ ...day, ended: NOW + MINUTE }], NOW + 2 * MINUTE)).toBeNull()
    expect(blocked('k', null, [{ ...weekly, ended: NOW + MINUTE }, day], NOW + 2 * MINUTE)).toEqual(day)
  })

  it('both spent, by two stops: past the 5-hour reset it still is, and at the weekly one it is free', () => {
    for (const both of [[day, weekly], [weekly, day]]) {
      expect(blocked('k', null, both, NOW)).toEqual(weekly)
      expect(blocked('k', null, both, NOW + 3 * HOUR)).toEqual(weekly)
      expect(blocked('k', null, both, NOW + 4 * DAY)).toBeNull()
    }
  })

  it('both spent, by one reading: the same', () => {
    const { cool } = fromReading('claude', 'k', [five(100), week(100)], NOW)
    expect(cool).toHaveLength(2)
    expect(blocked('k', null, cool, NOW + 3 * HOUR)).toEqual(weekly)
    expect(blocked('k', null, cool, NOW + 4 * DAY)).toBeNull()
  })

  it('two that end together give one answer, whichever was heard first', () => {
    const ending = { ...day, until: weekly.until }
    expect(blocked('k', null, [ending, weekly], NOW)).toEqual(weekly)
    expect(blocked('k', null, [weekly, ending], NOW)).toEqual(weekly)
  })

  it('two stops of one window that end together are one limit', () => {
    expect(blocked('k', null, [day, { ...day, hitAt: NOW - MINUTE }], NOW)).toMatchObject({ window: 'five_hour', until: day.until })
  })

  it('Opus\'s week blocks an agent on Opus', () => {
    expect(blocked('k', 'Opus', [opus], NOW)).toEqual(opus)
  })

  it('Opus\'s week does not block an agent on Sonnet, nor one whose model is not known', () => {
    expect(blocked('k', 'Sonnet', [opus], NOW)).toBeNull()
    expect(blocked('k', null, [opus], NOW)).toBeNull()
  })

  it('Opus\'s week is of every Opus by its id, and of no Sonnet, by a stop as by a spent reading', () => {
    for (const cool of [[cooldownOf(opusStop, 'k')], fromReading('claude', 'k', [model('Opus', 100)], NOW).cool]) {
      expect(blocked('k', 'claude-opus-5-5', cool, NOW)).toEqual(cool[0])
      expect(blocked('k', 'claude-sonnet-5-5', cool, NOW)).toBeNull()
      expect(blocked('k', null, cool, NOW)).toBeNull()
    }
    expect(blocked('k', 'claude-opus-5-5', [{ ...opus, model: undefined }], NOW)).toBeNull()
  })

  it('with Opus\'s week and the 5 hours spent, each agent waits for its own', () => {
    expect(blocked('k', 'Opus', [day, opus], NOW)).toEqual(opus)
    expect(blocked('k', 'Sonnet', [day, opus], NOW)).toEqual(day)
  })
})

describe('the next account', () => {
  /** A folder signed in as the account of the same name, unless told. */
  const folder = (id: string, windows: Candidate['windows'] = null, identity: Identity = signedIn(id)): Candidate =>
    ({ account: { id, engine: 'claude', home: `/accounts/${id}`, name: null, made: true, key: id, number: 1 }, identity, windows })
  const signedIn = (key: string): Identity => ({ state: 'in', key, email: null, organization: null, plan: null })
  const from = { key: 'a', model: null }
  const none: ReadonlySet<string> = new Set()
  const next = (candidates: Candidate[], cooldowns: Cooldown[] = [], leaving: Parameters<typeof nextAccount>[0] = from, paused = none) => {
    const answer = nextAccount(leaving, candidates, cooldowns, NOW, paused)
    return answer.to ? answer.to.id : answer.firstReset && { account: answer.firstReset.account.id, until: answer.firstReset.until }
  }
  const room = [five(40), week(10)]

  it('is the first in the person\'s order', () => {
    expect(next([folder('a', room), folder('c', room), folder('b', room)])).toBe('c')
  })

  it('is the one after the agent\'s own, going round', () => {
    const four = ['a', 'b', 'c', 'd'].map((id) => folder(id))
    expect(next(four, [], { key: 'c', model: null })).toBe('d')
    expect(next(four, [], { key: 'd', model: null })).toBe('a')
    expect(next(four, [], { key: 'a', model: null })).toBe('b')
  })

  it('starts at the top when the agent\'s own is not listed, or not known', () => {
    for (const key of ['x', null]) expect(next([folder('b', room), folder('c', room)], [], { key, model: null })).toBe('b')
  })

  it('finds the agent\'s own by whose the folder was when it is signed out', () => {
    expect(next([folder('a'), folder('b', null, { state: 'out' }), folder('c')], [], { key: 'b', model: null })).toBe('c')
  })

  it('skips a paused one', () => {
    expect(next([folder('a'), folder('b'), folder('c')], [], from, new Set(['b']))).toBe('c')
  })

  it('is never the agent\'s own, paused, and starts after it still', () => {
    expect(next([folder('a'), folder('b'), folder('c')], [], { key: 'b', model: null }, new Set(['b']))).toBe('c')
  })

  it('with only paused ones left: none, and paused', () => {
    expect(nextAccount(from, [folder('a'), folder('b')], [], NOW, new Set(['b']))).toEqual({ to: null, firstReset: null, paused: true })
  })

  it('a paused one at its limit anyway says nothing of a Pause', () => {
    expect(nextAccount(from, [folder('a'), folder('b')], [cooldownOf(fiveHourStop, 'b')], NOW, new Set(['b']))).toEqual({ to: null, firstReset: null })
  })

  it('firstReset leaves paused ones out, and the agent\'s own counts, paused or not', () => {
    const cooldowns = [cooldownOf(fiveHourStop, 'a'), { ...cooldownOf(fiveHourStop, 'b'), until: NOW + HOUR }, cooldownOf(weeklyStop, 'c')]
    const candidates = [folder('a'), folder('b'), folder('c')]
    for (const paused of [new Set(['b']), new Set(['a', 'b'])]) {
      expect(nextAccount(from, candidates, cooldowns, NOW, paused)).toEqual({ to: null, firstReset: { account: candidates[0]!.account, until: NOW + 3 * HOUR } })
    }
  })

  it('two folders with one key: the first is the agent\'s place, and both are paused', () => {
    expect(next([folder('c'), folder('a'), folder('b'), folder('copy', null, signedIn('a'))])).toBe('b')
    const twice = [folder('a'), folder('copy', null, signedIn('a')), folder('b')]
    expect(next(twice, [], { key: 'z', model: null }, new Set(['a']))).toBe('b')
  })

  it('may be System default', () => {
    const standard = folder('default')
    standard.account.home = null
    standard.account.number = null
    expect(nextAccount(from, [standard, folder('a')], [], NOW, none)).toEqual({ to: standard.account })
  })

  for (const state of ['out', 'unknown', 'apiKey', 'missing'] as const) {
    it(`skips one that is ${state}`, () => {
      expect(next([folder('b', room, { state }), folder('c')])).toBe('c')
    })
  }

  it('skips one that is cooling, also when its reading shows room', () => {
    expect(next([folder('b', room), folder('c')], [cooldownOf(fiveHourStop, 'b')])).toBe('c')
  })

  it('takes one whose cooldown has ended, by a reading or at this moment', () => {
    expect(next([folder('b'), folder('c')], [{ ...cooldownOf(weeklyStop, 'b'), ended: NOW }])).toBe('b')
    expect(next([folder('b'), folder('c')], [cooldownOf(stop({ resetsAt: NOW, at: NOW - HOUR }), 'b')])).toBe('b')
  })

  it('skips the same account in another folder', () => {
    expect(next([folder('copy', room, signedIn('a')), folder('c')])).toBe('c')
  })

  it('goes by who is signed in now, not by whose the folder was', () => {
    const never = folder('new', null, signedIn('b')), changed = folder('a', null, signedIn('c'))
    never.account.key = null
    expect(next([never])).toBe('new')
    expect(next([never, changed], [cooldownOf(fiveHourStop, 'b')])).toBe('a')
  })

  it('leaves none out when the one to leave is not known', () => {
    expect(next([folder('a'), folder('b')], [], { key: null, model: null })).toBe('a')
  })

  // Nobody was ever read signed in where it is: no key to leave out, so its own is left out by its place, read signed in by
  // now or not (#6005).
  it('leaves out the one it is on by its place, where it has no key of its own', () => {
    expect(next([folder('a'), folder('b')], [], { key: null, model: null, on: 'a' })).toBe('b')
    expect(next([folder('a')], [], { key: null, model: null, on: 'a' })).toBeNull()
  })

  it('a spent window is a limit, whatever room the other has', () => {
    expect(next([folder('b', [five(5), week(100)]), folder('c')])).toBe('c')
  })

  it('skips one whose reading of yesterday is spent, with its reset ahead', () => {
    expect(next([folder('b', [week(100, NOW - DAY)]), folder('c')])).toBe('c')
  })

  it('Opus\'s week, by a stop or by a reading, is skipped for an agent on Opus and not for one on Sonnet', () => {
    for (const [windows, cooldowns] of [[null, [cooldownOf(opusStop, 'b')]], [[model('Opus', 100)], []]] as const) {
      const candidates = [folder('b', windows), folder('c')]
      expect(next(candidates, [...cooldowns], { key: 'a', model: 'Opus' })).toBe('c')
      expect(next(candidates, [...cooldowns], { key: 'a', model: 'Sonnet' })).toBe('b')
    }
  })

  it('so it is for agents known by their model\'s id, and one whose model is not known skips none', () => {
    for (const [windows, cooldowns] of [[null, [cooldownOf(opusStop, 'b')]], [[model('Opus', 100)], []]] as const) {
      const candidates = [folder('b', windows), folder('c')]
      expect(next(candidates, [...cooldowns], { key: 'a', model: 'claude-opus-5-5' })).toBe('c')
      expect(next(candidates, [...cooldowns], { key: 'a', model: 'claude-sonnet-5-5' })).toBe('b')
      expect(next(candidates, [...cooldowns], { key: 'a', model: null })).toBe('b')
    }
  })

  it('every account at its limit: none, with the soonest reset, the agent\'s own account among them', () => {
    const cooldowns = [cooldownOf(weeklyStop, 'a'), cooldownOf(fiveHourStop, 'b'), cooldownOf(weeklyStop, 'c')]
    expect(next([folder('a'), folder('c'), folder('b')], cooldowns)).toEqual({ account: 'b', until: NOW + 3 * HOUR })
    expect(next([folder('a'), folder('c')], [cooldownOf(fiveHourStop, 'a'), cooldowns[2]])).toEqual({ account: 'a', until: NOW + 3 * HOUR })
  })

  it('one with both spent is first back at its weekly reset', () => {
    const both = { account: 'b', until: NOW + 4 * DAY }
    expect(next([folder('b')], [cooldownOf(fiveHourStop, 'b'), cooldownOf(weeklyStop, 'b')])).toEqual(both)
    expect(next([folder('b', [five(100), week(100)])])).toEqual(both)
  })

  it('two that reset together: the first in the person\'s order', () => {
    const cooldowns = [cooldownOf(fiveHourStop, 'c'), cooldownOf(fiveHourStop, 'b')]
    expect(next([folder('b'), folder('c')], cooldowns)).toEqual({ account: 'b', until: NOW + 3 * HOUR })
  })

  it('the reset of one that is signed out is no first reset', () => {
    expect(next([folder('b', null, { state: 'out' })], [cooldownOf(fiveHourStop, 'b')])).toBeNull()
  })

  it('no candidate, or none but the agent\'s own with room: none, and no reset', () => {
    expect(nextAccount(from, [], [cooldownOf(fiveHourStop, 'a')], NOW, none)).toEqual({ to: null, firstReset: null })
    expect(nextAccount(from, [folder('a', room)], [], NOW, none)).toEqual({ to: null, firstReset: null })
  })

  describe('the one whose week resets soonest (#5904)', () => {
    /** Room, and a week that resets [at]. */
    const resets = (at: number, ...more: UsageWindow[]): UsageWindow[] => [five(40), week(10, NOW, at), ...more]

    it('goes before one higher in the person\'s order whose week resets later', () => {
      expect(next([folder('a'), folder('b', resets(NOW + 4 * DAY)), folder('c', resets(NOW + DAY))])).toBe('c')
    })

    it('one with 1% left of a window is skipped, and one with 2% left is not', () => {
      const later = folder('b', resets(NOW + 4 * DAY)), soon = NOW + DAY
      for (const read of [[five(99), week(10, NOW, soon)], [five(40), week(99, NOW, soon)], [five(99.5), week(10, NOW, soon)]]) {
        expect(next([folder('a'), later, folder('c', read)])).toBe('b')
      }
      for (const read of [[five(98), week(10, NOW, soon)], [five(40), week(98, NOW, soon)], [five(98.9), week(10, NOW, soon)]]) {
        expect(next([folder('a'), later, folder('c', read)])).toBe('c')
      }
    })

    it('1% left of a model\'s week skips it for an agent on that model alone', () => {
      const candidates = [folder('a'), folder('b', resets(NOW + 4 * DAY)), folder('c', resets(NOW + DAY, model('Opus', 99)))]
      expect(next(candidates, [], { key: 'a', model: 'claude-opus-5-5' })).toBe('b')
      expect(next(candidates, [], { key: 'a', model: 'claude-sonnet-5-5' })).toBe('c')
      expect(next(candidates, [], { key: 'a', model: null })).toBe('c')
    })

    it('a window down to its last 1% whose reset has passed is full again', () => {
      const read = [five(99.5, NOW - 4 * HOUR, NOW - HOUR), week(10, NOW, NOW + DAY)]
      expect(next([folder('a'), folder('b', resets(NOW + 4 * DAY)), folder('c', read)])).toBe('c')
    })

    it('weeks that reset within the hour after the soonest go by the person\'s order', () => {
      expect(next([folder('a'), folder('b', resets(NOW + DAY + 59 * MINUTE)), folder('c', resets(NOW + DAY))])).toBe('b')
      expect(next([folder('a'), folder('b', resets(NOW + DAY + HOUR)), folder('c', resets(NOW + DAY))])).toBe('c')
    })

    it('a tie goes round from after the agent\'s own', () => {
      const candidates = [folder('a', resets(NOW + DAY)), folder('b'), folder('c', resets(NOW + DAY + 30 * MINUTE))]
      expect(next(candidates, [], { key: 'b', model: null })).toBe('c')
    })

    it('one with no weekly reset ahead known comes after every one with one', () => {
      for (const unknown of [null, [five(40)], [five(40), week(10, NOW, null)], [five(40), week(10, NOW - 8 * DAY, NOW - DAY)]]) {
        expect(next([folder('a'), folder('b', unknown), folder('c', resets(NOW + 6 * DAY))])).toBe('c')
      }
    })

    it('is never the agent\'s own, whose week resets soonest', () => {
      expect(next([folder('a', resets(NOW + HOUR)), folder('b', resets(NOW + 4 * DAY))])).toBe('b')
    })

    it('with only ones at 1% left: none, and the first reset is of those at a limit', () => {
      expect(next([folder('a'), folder('b', [five(99)])], [cooldownOf(fiveHourStop, 'a')])).toEqual({ account: 'a', until: NOW + 3 * HOUR })
    })

    // The first reset is when the row looks again: one waiting on its own week would sit for days while another account's
    // last 1% comes back within the hour.
    it('with only ones at 1% left, the first reset is one\'s getting more than 1% back, where that comes sooner', () => {
      const spent = [cooldownOf(weeklyStop, 'a')]
      expect(next([folder('a'), folder('b', [five(99.5, NOW, NOW + HOUR), week(10)])], spent)).toEqual({ account: 'b', until: NOW + HOUR })
      // Each window down to its last 1% has to reset.
      expect(next([folder('a'), folder('b', [five(99.5, NOW, NOW + HOUR), week(99, NOW, NOW + 2 * DAY)])], spent))
        .toEqual({ account: 'b', until: NOW + 2 * DAY })
      // A model's week only for an agent on that model.
      const opus = [folder('a'), folder('b', [five(40), week(10), model('Opus', 99.5)])], longer = [{ ...spent[0]!, until: NOW + 6 * DAY }]
      expect(next(opus, longer, { key: 'a', model: 'claude-opus-5-5' })).toEqual({ account: 'b', until: NOW + 4 * DAY })
      expect(next(opus, longer, { key: 'a', model: 'claude-sonnet-5-5' })).toBe('b')
      // A paused one is never waited on.
      expect(next([folder('a'), folder('b', [five(99.5, NOW, NOW + HOUR)])], spent, from, new Set(['b'])))
        .toEqual({ account: 'a', until: NOW + 4 * DAY })
    })
  })
})

describe('showsRoom', () => {
  it('a reading with room, 59 or 60 minutes old, does', () => {
    for (const age of [59 * MINUTE, 60 * MINUTE]) expect(showsRoom([five(40, NOW - age), week(10, NOW - age)], NOW)).toBe(true)
  })

  it('one 61 minutes old does not', () => {
    expect(showsRoom([five(40, NOW - 61 * MINUTE), week(10, NOW - 61 * MINUTE)], NOW)).toBe(false)
  })

  it('a reading of no window does not', () => {
    expect(showsRoom([], NOW)).toBe(false)
  })

  it('an old reading whose windows have all reset since does', () => {
    expect(showsRoom([five(100, NOW - DAY, NOW - 20 * HOUR), week(80, NOW - DAY, NOW)], NOW)).toBe(true)
  })

  it('an old reading with one window reset and the other not does not', () => {
    expect(showsRoom([five(100, NOW - DAY, NOW - 20 * HOUR), week(80, NOW - DAY)], NOW)).toBe(false)
  })

  it('a spent window that named no reset does not once its 5 hours are over', () => {
    expect(showsRoom([five(100, NOW - 6 * HOUR, null)], NOW)).toBe(false)
  })

  it('a window that is not in the reading says nothing against it', () => {
    expect(showsRoom([week(10)], NOW)).toBe(true)
  })

  it('an old reading of a model\'s week takes no room away, and a new one alone shows none', () => {
    expect(showsRoom([five(40), week(10), model('Opus', 20, NOW - DAY)], NOW)).toBe(true)
    expect(showsRoom([model('Opus', 20)], NOW)).toBe(false)
  })
})
