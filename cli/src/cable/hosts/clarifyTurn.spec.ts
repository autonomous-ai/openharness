import { beforeEach, describe, expect, it } from 'vitest'
import { clarifyBusy, CLARIFY_REST_MS, CLARIFY_START_MS, CLARIFY_TURN_MS, CLARIFY_TURNS_MAX, ClarifyTurns, isClarifyStart, type ClarifySent }
  from './clarifyTurn.js'

const NOW = 1_700_000_000_000

/** Sent now at the agent's prompt, 7 things heard of it by then. */
const SENT: ClarifySent = { sure: true, heard: 7, at: NOW }
const HEARD = { heard: 7, now: NOW }

it('waits 20 s for an agent to rest, gives a start 15 s, a turn 10 minutes, and keeps 20 agents', () => {
  expect([CLARIFY_REST_MS, CLARIFY_START_MS, CLARIFY_TURN_MS, CLARIFY_TURNS_MAX]).toEqual([20_000, 15_000, 600_000, 20])
})

it('is refused in these words where its agent does not rest', () => {
  expect(clarifyBusy('api')).toBe('api is busy. Try again when it is done.')
})

describe('isClarifyStart', () => {
  it.each([
    ['as its words went, or its route answered', SENT, HEARD],
    ['15,000 ms after', { ...SENT, at: NOW - 15_000 }, HEARD],
    ['by a clock that went back 15,000 ms', { ...SENT, at: NOW + 15_000 }, HEARD],
  ])('is it: %s', (_, sent, heard) => {
    expect(isClarifyStart(sent, heard)).toBe(true)
  })

  it.each([
    ['not sure', { ...SENT, sure: false }, HEARD],
    ['anything heard of it since', SENT, { ...HEARD, heard: 8 }],
    // Its route has not answered by then, or it answered as long ago: either way it may be anyone's.
    ['15,001 ms after', { ...SENT, at: NOW - 15_001 }, HEARD],
    // How long ago is not known then, and any doubt rings.
    ['by a clock that went back 15,001 ms', { ...SENT, at: NOW + 15_001 }, HEARD],
  ])('is not it: %s', (_, sent, heard) => {
    expect(isClarifyStart(sent, heard)).toBe(false)
  })
})

describe('ClarifyTurns', () => {
  let clock: number
  let turns: ClarifyTurns
  /** What [id], no report of it heard, reads as: `turn`, `stop` from its Stop on, `end`, or `none`. Its look is each but that. */
  const phase = (id: string) => {
    const [turn, end, look] = [turns.turn(id), turns.end(id), turns.look(id)]
    expect(turn && end).toBe(false)
    if (turn || end) expect(look).toBe(true)
    return turn ? 'turn' : end ? 'end' : look ? 'stop' : 'none'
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

  // A turn another plugin's Stop hook goes on with is work, and so is what a lead does whose subagents still run.
  it('is quiet no more from its Stop', () => {
    turns.begin('a')
    turns.stopped('a')
    expect(phase('a')).toBe('stop')
  })

  it('is at its end once that is told, its Stop heard', () => {
    turns.begin('a')
    turns.stopped('a')
    turns.ended('a')
    expect(phase('a')).toBe('end')
  })

  // Whatever says that it went on past its Stop, or past its end.
  it.each<['stopped' | 'wentOn', string]>([
    ['stopped', 'stop'], ['stopped', 'end'], ['wentOn', 'stop'], ['wentOn', 'end'],
  ])('is forgotten by %s in its %s', (call, name) => {
    turns.begin('a')
    if (name === 'end') turns.ended('a')
    else turns.stopped('a')
    expect(phase('a')).toBe(name)
    turns[call]('a')
    expect(phase('a')).toBe('none')
    turns.ended('a')
    expect(phase('a')).toBe('none')
  })

  it('is as it was though it goes on, before its Stop', () => {
    turns.begin('a')
    turns.wentOn('a')
    expect(phase('a')).toBe('turn')
  })

  // A second one is of a further Stop, though it may beat it: the engine runs the two hooks side by side.
  it.each(['turn', 'stop', 'end'])('looks away for one report alone, heard in its %s', (name) => {
    turns.begin('a')
    if (name === 'stop') turns.stopped('a')
    if (name === 'end') turns.ended('a')
    expect(phase('a')).toBe(name)
    turns.reported('a')
    expect([turns.turn('a'), turns.end('a'), turns.look('a')]).toEqual([false, name === 'end', false])
  })

  // It says that its Stop came, though that hook is slow or lost.
  it('is quiet no more from its report, and forgotten once it goes on from that', () => {
    turns.begin('a')
    turns.reported('a')
    turns.wentOn('a')
    turns.stopped('a')
    turns.ended('a')
    expect(phase('a')).toBe('none')
  })

  it('looks at the next report though its Stop and its end come after the first', () => {
    turns.begin('a')
    turns.reported('a')
    turns.stopped('a')
    expect([turns.turn('a'), turns.end('a'), turns.look('a')]).toEqual([false, false, false])
    turns.ended('a')
    expect([turns.turn('a'), turns.end('a'), turns.look('a')]).toEqual([false, true, false])
    turns.begin('a')
    expect(phase('a')).toBe('turn')
  })

  it.each(['stopped', 'wentOn', 'reported'] as const)('takes no %s of a turn that is not its own', (call) => {
    turns[call]('a')
    expect(phase('a')).toBe('none')
    turns.begin('a')
    expect(phase('a')).toBe('turn')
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

  it.each(['turn', 'stop', 'end'])('in its %s, lasts 599,999 ms from its start and not 600,000', (name) => {
    turns.begin('a')
    if (name === 'stop') turns.stopped('a')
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

  it.each(['ended', 'stopped', 'wentOn', 'reported'] as const)('takes no %s told at 600,000 ms, and is forgotten', (call) => {
    turns.begin('a')
    clock += 600_000
    turns[call]('a')
    clock -= 1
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
    ['stopped', (id: string) => turns.stopped(id)],
    ['wentOn', (id: string) => turns.wentOn(id)],
    ['reported', (id: string) => turns.reported(id)],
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
