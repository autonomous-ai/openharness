import { describe, expect, it } from 'vitest'
import { fromReading, newest } from './rules.js'
import type { UsageWindow } from './types.js'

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

  it('no reading at all is none', () => {
    expect(newest([])).toEqual([])
    expect(newest([[], []])).toEqual([])
  })
})
