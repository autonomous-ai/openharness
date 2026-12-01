import { beforeEach, describe, expect, it } from 'vitest'
import { CLARIFY_START_MS, CLARIFY_TURN_MS, CLARIFY_TURNS_MAX, ClarifyTurns, isClarifyStart, type ClarifySent } from './clarifyTurn.js'

const NOW = 1_700_000_000_000

/** Sent at the agent's prompt, after its 3rd start and 2 stops; not answered yet. */
const REST: ClarifySent = { sure: true, rest: true, begun: 3, stops: 2 }
/** Sent into the turn of its 3rd start. */
const WORK: ClarifySent = { ...REST, rest: false }
/** What was heard at rest, and at work with one stop since. */
const AT_REST = { begun: 3, stops: 2, stoppedAt: NOW - 60_000, now: NOW }
const AT_WORK = { begun: 3, stops: 3, stoppedAt: NOW, now: NOW }

it('gives a start 15 s, a turn 10 minutes, and keeps 20 agents', () => {
  expect([CLARIFY_START_MS, CLARIFY_TURN_MS, CLARIFY_TURNS_MAX]).toEqual([15_000, 600_000, 20])
})

describe('isClarifyStart', () => {
  it.each([
    ['at rest, before its route answered', REST, AT_REST],
    ['at rest, as its route answered', { ...REST, answeredAt: NOW }, AT_REST],
    ['at rest, 15,000 ms after', { ...REST, answeredAt: NOW - 15_000 }, AT_REST],
    ['at rest, by a clock that went back 15,000 ms', { ...REST, answeredAt: NOW + 15_000 }, AT_REST],
    ['at work, at a stop since', WORK, AT_WORK],
    ['at work, 15,000 ms after it', WORK, { ...AT_WORK, stoppedAt: NOW - 15_000 }],
    ['at work, after two stops since', WORK, { ...AT_WORK, stops: 4 }],
    ['at work, long after its route answered', { ...WORK, answeredAt: NOW - 600_000 }, AT_WORK],
    ['at work, by a clock that went back 15,000 ms', WORK, { ...AT_WORK, stoppedAt: NOW + 15_000 }],
  ])('is it: %s', (_, sent, heard) => {
    expect(isClarifyStart(sent, heard)).toBe(true)
  })

  it.each([
    ['not sure, at rest', { ...REST, sure: false }, AT_REST],
    ['not sure, at work', { ...WORK, sure: false }, AT_WORK],
    ['another start since, at rest', REST, { ...AT_REST, begun: 4 }],
    ['another start since, at work', WORK, { ...AT_WORK, begun: 4 }],
    ['at rest, 15,001 ms after its route answered', { ...REST, answeredAt: NOW - 15_001 }, AT_REST],
    ['at rest, a stop since', REST, { ...AT_REST, stops: 3, stoppedAt: NOW }],
    ['at rest, a stop since and its route answered', { ...REST, answeredAt: NOW }, { ...AT_REST, stops: 3, stoppedAt: NOW }],
    ['at work, no stop since', WORK, { ...AT_WORK, stops: 2 }],
    ['at work, 15,001 ms after the stop', WORK, { ...AT_WORK, stoppedAt: NOW - 15_001 }],
    // How long ago is not known then, and any doubt rings.
    ['at rest, by a clock that went back 15,001 ms', { ...REST, answeredAt: NOW + 15_001 }, AT_REST],
    ['at work, by a clock that went back 15,001 ms', WORK, { ...AT_WORK, stoppedAt: NOW + 15_001 }],
  ])('is not it: %s', (_, sent, heard) => {
    expect(isClarifyStart(sent, heard)).toBe(false)
  })
})

describe('ClarifyTurns', () => {
  let clock: number
  let turns: ClarifyTurns
  /** What [id] reads as: `turn`, `end`, or `none`; look is either. */
  const phase = (id: string) => {
    const [turn, end, look] = [turns.turn(id), turns.end(id), turns.look(id)]
    expect(look).toBe(turn || end)
    expect(turn && end).toBe(false)
    return turn ? 'turn' : end ? 'end' : 'none'
  }

  beforeEach(() => {
    clock = NOW
    turns = new ClarifyTurns(() => clock)
  })

  it('knows nothing of an agent with none', () => {
    expect(phase('a')).toBe('none')
  })

  it('is quiet from its start', () => {
    turns.begin('a')
    expect(phase('a')).toBe('turn')
  })

  it('is at its end once that is told, and quiet no more', () => {
    turns.begin('a')
    turns.ended('a')
    expect(phase('a')).toBe('end')
  })

  it("takes no end of a turn that is not its own", () => {
    turns.ended('a')
    expect(phase('a')).toBe('none')
  })

  it('is told its end twice as once', () => {
    turns.begin('a')
    turns.ended('a')
    turns.ended('a')
    expect(phase('a')).toBe('end')
  })

  it('is forgotten when over in its turn', () => {
    turns.begin('a')
    turns.over('a')
    expect(phase('a')).toBe('none')
  })

  it('is forgotten when over after its end', () => {
    turns.begin('a')
    turns.ended('a')
    turns.over('a')
    expect(phase('a')).toBe('none')
  })

  it('takes no end after it was over', () => {
    turns.begin('a')
    turns.over('a')
    turns.ended('a')
    expect(phase('a')).toBe('none')
  })

  it('is over with none begun', () => {
    turns.over('a')
    expect(phase('a')).toBe('none')
  })

  it.each(['turn', 'end'])('in its %s, lasts 599,999 ms from its start and not 600,000', (name) => {
    turns.begin('a')
    if (name === 'end') turns.ended('a')
    clock += 599_999
    expect(phase('a')).toBe(name)
    clock += 1
    expect(phase('a')).toBe('none')
  })

  it.each(['turn', 'end', 'look'] as const)('answers no to %s alone at 600,000 ms', (asked) => {
    turns.begin('a')
    if (asked === 'end') turns.ended('a')
    clock += 600_000
    expect(turns[asked]('a')).toBe(false)
  })

  it('counts the 10 minutes of its end from its start', () => {
    turns.begin('a')
    clock += 599_999
    turns.ended('a')
    expect(phase('a')).toBe('end')
    clock += 1
    expect(phase('a')).toBe('none')
  })

  it('takes no end told at 600,000 ms', () => {
    turns.begin('a')
    clock += 600_000
    turns.ended('a')
    expect(phase('a')).toBe('none')
  })

  it('begun again at 599,999 ms, counts from there', () => {
    turns.begin('a')
    clock += 599_999
    turns.begin('a')
    clock += 599_999
    expect(phase('a')).toBe('turn')
    clock += 1
    expect(phase('a')).toBe('none')
  })

  it('begun again after its end, is quiet again', () => {
    turns.begin('a')
    turns.ended('a')
    turns.begin('a')
    expect(phase('a')).toBe('turn')
  })

  // Read again it would be quiet for longer than its 10 minutes, and a real notice swallowed.
  it.each(['turn', 'end'])('in its %s, is forgotten by a clock that went back behind its start', (name) => {
    turns.begin('a')
    if (name === 'end') turns.ended('a')
    clock -= 1
    expect(phase('a')).toBe('none')
    clock += 1
    expect(phase('a')).toBe('none')
  })

  it('takes no end told by a clock that went back behind its start, and is forgotten', () => {
    turns.begin('a')
    clock -= 1
    turns.ended('a')
    clock += 1
    expect(phase('a')).toBe('none')
  })

  describe('of 20 agents', () => {
    const ids = Array.from({ length: 20 }, (_, i) => `a${i}`)
    const kept = () => ids.filter((id) => phase(id) === 'turn')
    beforeEach(() => {
      for (const id of ids) {
        turns.begin(id)
        clock += 1
      }
    })

    it('keeps each', () => {
      expect(kept()).toEqual(ids)
    })

    it('drops the one begun longest ago for the 21st', () => {
      turns.begin('b')
      expect(phase('b')).toBe('turn')
      expect(kept()).toEqual(ids.slice(1))
    })

    it('counts one begun again as the newest, and drops none for it', () => {
      turns.begin('a0')
      expect(kept()).toEqual(ids)
      turns.begin('b')
      expect(phase('b')).toBe('turn')
      expect(kept()).toEqual(ids.filter((id) => id !== 'a1'))
    })

    it('counts one whose end was told, and not one that is over', () => {
      turns.ended('a0')
      turns.begin('b')
      expect(phase('a0')).toBe('none')
      expect(kept()).toEqual(ids.slice(1))
      turns.over('a5')
      turns.begin('c')
      expect(kept()).toEqual(ids.slice(1).filter((id) => id !== 'a5'))
    })
  })

  it.each([
    ['begin', (id: string) => turns.begin(id)],
    ['ended', (id: string) => turns.ended(id)],
    ['over', (id: string) => turns.over(id)],
    ['turn', (id: string) => turns.turn(id)],
    ['end', (id: string) => turns.end(id)],
    ['look', (id: string) => turns.look(id)],
  ])("leaves another agent's as it was: %s", (_, call) => {
    turns.begin('quiet')
    turns.begin('told')
    turns.ended('told')
    turns.begin('a')
    call('a')
    expect([phase('quiet'), phase('told'), phase('never')]).toEqual(['turn', 'end', 'none'])
  })
})
