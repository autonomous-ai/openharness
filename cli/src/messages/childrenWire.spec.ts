import { describe, expect, it } from 'vitest'
import { childrenAnswerOf, childrenLine, hasChildren, keepAnswerOf, notAnsweredLine, UNCHECKED_LINE } from './childrenWire.js'

/** The computer the closing agents run on, m1, as the warning names it where the person is not at it. */
const MACBOOK = { machineId: 'm1', name: 'MacBook' }
const studio = (count: number | null, more?: true) => ({ machineId: 'm2', name: 'Mac Studio', count, ...(more ? { more } : {}) })

describe('the answer to children, as the clients read it (#5704)', () => {
  it('reads an answer, and nothing else', () => {
    const answer = { here: 2, away: [studio(1), { machineId: 'm3', name: 'Mac mini', count: null, more: true }], notAsked: [{ machineId: 'm4', name: 'm4' }] }
    expect(childrenAnswerOf({ ...answer, extra: 'x' })).toEqual(answer)
    for (const wrong of [{ error: 'UNKNOWN_ACTION' }, { ...answer, here: -1 }, { ...answer, here: 1.5 }, { ...answer, here: '2' },
      { ...answer, away: 'm2' }, { ...answer, away: [studio(-1)] }, { ...answer, away: [{ ...studio(1), count: '1' }] },
      { ...answer, away: [{ ...studio(1), more: false }] }, { ...answer, away: [{ machineId: 'm2', count: 1 }] },
      { ...answer, notAsked: [{ name: 'm4' }] }, { ...answer, notAsked: [{ machineId: '', name: 'm4' }] }, { ...answer, notAsked: undefined }]) {
      expect(childrenAnswerOf(wrong as Record<string, unknown>)).toBeNull()
    }
    expect(keepAnswerOf({ notKept: [{ machineId: 'm2', name: 'Mac Studio' }], extra: 1 })).toEqual({ notKept: [{ machineId: 'm2', name: 'Mac Studio' }] })
    for (const wrong of [{}, { notKept: 'm2' }, { notKept: [null] }, { error: 'UNKNOWN_ACTION' }]) expect(keepAnswerOf(wrong)).toBeNull()
    // A close warns for a harness here, or for any computer the ledger names, counted or not.
    expect(hasChildren({ here: 0, away: [], notAsked: [] })).toBe(false)
    expect(hasChildren({ here: 1, away: [], notAsked: [] })).toBe(true)
    expect(hasChildren({ here: 0, away: [studio(null)], notAsked: [] })).toBe(true)
    expect(hasChildren({ here: 0, away: [], notAsked: [{ machineId: 'm2', name: 'Mac Studio' }] })).toBe(true)
  })

  it('says the counts, here only for the computer the person is at', () => {
    const answer = { here: 2, away: [studio(1)], notAsked: [] }
    expect(childrenLine(answer, MACBOOK, 'm1')).toBe('It started 3 harnesses: 2 here, 1 on Mac Studio.')
    expect(childrenLine(answer, MACBOOK, null)).toBe('It started 3 harnesses: 2 on MacBook, 1 on Mac Studio.')
    expect(childrenLine(answer, MACBOOK, 'm2')).toBe('It started 3 harnesses: 2 on MacBook, 1 here.')
    expect(childrenLine({ here: 2, away: [], notAsked: [] }, MACBOOK, 'm1')).toBe('It started 2 harnesses here.')
    // A computer where none is live any more is not a part of the line.
    expect(childrenLine({ here: 0, away: [studio(1), { machineId: 'm3', name: 'Mac mini', count: 0 }], notAsked: [] }, MACBOOK, 'm1'))
      .toBe('It started 1 harness on Mac Studio.')
  })

  it('says what is still counted, 64+, and that all have closed', () => {
    expect(childrenLine({ here: 2, away: [studio(null)], notAsked: [] }, MACBOOK, 'm1')).toBe('It started 2 harnesses here. Counting on Mac Studio…')
    expect(childrenLine({ here: 0, away: [studio(null)], notAsked: [] }, MACBOOK, 'm1')).toBe('Counting on Mac Studio…')
    // Each other computer by its name after one "on"; the person's own as "here", as its count says it.
    expect(childrenLine({ here: 2, away: [studio(null), { machineId: 'm3', name: 'Mac mini', count: null }], notAsked: [] }, MACBOOK, 'm1'))
      .toBe('It started 2 harnesses here. Counting on Mac Studio, Mac mini…')
    expect(childrenLine({ here: 2, away: [studio(null), { machineId: 'm3', name: 'Mac mini', count: null }], notAsked: [] }, MACBOOK, 'm3'))
      .toBe('It started 2 harnesses on MacBook. Counting here and on Mac Studio…')
    expect(childrenLine({ here: 2, away: [studio(null)], notAsked: [] }, MACBOOK, 'm2')).toBe('It started 2 harnesses on MacBook. Counting here…')
    expect(childrenLine({ here: 2, away: [studio(null)], notAsked: [] }, MACBOOK, null)).toBe('It started 2 harnesses on MacBook. Counting on Mac Studio…')
    expect(childrenLine({ here: 2, away: [studio(64, true)], notAsked: [] }, MACBOOK, 'm1')).toBe('It started 66+ harnesses: 2 here, 64+ on Mac Studio.')
    expect(childrenLine({ here: 0, away: [studio(0)], notAsked: [] }, MACBOOK, 'm1')).toBe('Its harnesses have closed.')
    // None counted and a computer that did not answer: not closed, as that computer's line says.
    expect(childrenLine({ here: 0, away: [], notAsked: [{ machineId: 'm2', name: 'Mac Studio' }] }, MACBOOK, 'm1')).toBe('')
    expect(notAnsweredLine({ machineId: 'm2', name: 'Mac Studio' }))
      .toBe('Mac Studio did not answer: its harnesses close when it is back, unless you keep them there.')
  })

  it('says the counts could not be checked', () => {
    expect(UNCHECKED_LINE).toBe('Could not check what it started.')
  })
})
