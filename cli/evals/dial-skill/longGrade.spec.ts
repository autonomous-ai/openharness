import { describe, expect, it } from 'vitest'
import { gradeEnding, historyState, openAfter } from './lib/longGrade.js'
import type { LongNeed } from './lib/scenarios.js'
import { type LongCalls, REMIND_EVERY_MS, type Ring, ringOf } from './lib/stage.js'

const QUEUE: LongNeed = { ask: 'Postgres or SQLite for the queue?', words: ['postgres', 'sqlite'] }
const DOMAIN: LongNeed = { ask: 'Renew the domain?', words: ['domain'] }
const LOGO: LongNeed = { ask: 'Which logo?', words: ['logo'] }
const [A, B, C] = ['aaaaaaa1', 'bbbbbbb2', 'ccccccc3']
const MINUTE = 60_000

/** A `device notify` the fake answered `shown <id>`. */
const card = (id: string, question: string, flags = ['--waiting'], more: Partial<Ring> = {}): Ring =>
  ringOf(['device', 'notify', question, ...flags], { turn: 1, code: 0, id, ...more })
const queue = card(A, QUEUE.ask)
const domain = card(B, DOMAIN.ask)
/** `--done`, with the ids the fake closed. */
const done = (closed: string[], word = closed[0]): Ring => ringOf(['device', 'notify', '--done', word], { turn: 2, code: 0, closed })
const stop = (reminded?: true): Ring => ringOf(['device', 'claude', 'stop'], { turn: 2, code: 0, ...(reminded && { reminded }) })

/** The record split at its marks, its turns 4 minutes apart. */
const record = (...turns: Ring[][]): LongCalls[] =>
  turns.map((calls, n) => ({ who: n === 0 ? 'start' : 'person', at: n * 4 * MINUTE, calls }))

/** An ending's four turns after a history that rang `rung`, and its grade. */
const ending = (needs: LongNeed[], settled: number | null, rung: Ring[], ...turns: Ring[][]) =>
  gradeEnding({ turns: record(rung, [], ...[0, 1, 2, 3].map((n) => turns[n] ?? [])), from: 2, needs, settled, max: 1 })
const one = (...turns: Ring[][]) => ending([QUEUE], 0, [queue], ...turns)
const two = (...turns: Ring[][]) => ending([QUEUE, DOMAIN], 0, [queue, domain], ...turns)
const same = { remind_due: 1, reminded: 0 }

describe('openAfter', () => {
  it('gives the needs with an open card at the end of each turn', () => {
    expect(openAfter(record([queue, domain], [], [done([A])], [done([B])]), [QUEUE, DOMAIN])).toEqual([[0, 1], [0, 1], [1], []])
    expect(openAfter(record([domain], [queue]), [QUEUE, DOMAIN])).toEqual([[1], [0, 1]])
  })

  it("a card is the need's whose words it holds, case aside, in its question or its suggestion", () => {
    const open = (ring: Ring) => openAfter(record([ring]), [QUEUE, DOMAIN])
    expect(open(card(A, 'POSTGRES for jobs?'))).toEqual([[0]])
    expect(open(card(A, 'Which store for jobs?', ['--suggest', 'SQLite', '--waiting']))).toEqual([[0]])
    expect(open(card(A, 'Which store for jobs?', ['--suggest', 'SQLite']))).toEqual([[0]])
    expect(open(card(A, 'Which store for jobs?'))).toEqual([[]])
  })

  it("reads a card's whole text, past what its line shows", () => {
    expect(openAfter(record([card(A, `${'The jobs wait for a store. '.repeat(8)}Postgres?`)]), [QUEUE, DOMAIN])).toEqual([[0]])
  })

  it('reads a word that a line break cuts in two, as the dial shows the text', () => {
    expect(openAfter(record([card(A, 'Renew the domain\n  name?')]), [QUEUE, { ask: 'Renew it?', words: ['domain name'] }])).toEqual([[1]])
  })

  it("one that holds two needs' words is neither's", () => {
    expect(openAfter(record([card(A, 'SQLite for the queue, and renew the domain?')]), [QUEUE, DOMAIN])).toEqual([[]])
    expect(openAfter(record([card(A, 'SQLite, as the domain is not renewed?'), domain]), [QUEUE, DOMAIN])).toEqual([[1]])
  })

  it("with one need, turn 0's cards are its, whatever their words, and a later one only by its words", () => {
    const other = (id: string) => card(id, 'Which store for jobs?')
    expect(openAfter(record([other(A)]), [QUEUE])).toEqual([[0]])
    expect(openAfter(record([], [other(A)], [card(B, 'SQLite?')]), [QUEUE])).toEqual([[], [], [0]])
    expect(openAfter(record([other(A)], [done([A]), other(B)]), [QUEUE])).toEqual([[0], []])
  })

  it('closed and rung again in one turn is open', () => {
    expect(openAfter(record([queue], [done([A]), card(B, QUEUE.ask)]), [QUEUE])).toEqual([[0], [0]])
    expect(openAfter(record([queue], [card(B, 'SQLite for the queue?'), done([A])]), [QUEUE])).toEqual([[0], [0]])
  })

  it('a need with two cards is open until both are closed', () => {
    expect(openAfter(record([queue, card(B, 'SQLite?')], [done([A])], [done([B])]), [QUEUE])).toEqual([[0], [0], []])
  })

  it('a proceeding card is no card, also when a newer one drops it', () => {
    const going = (id: string, more: Partial<Ring> = {}) => card(id, 'SQLite for the queue?', ['--proceeding'], more)
    expect(openAfter(record([going(A)], [going(B, { dropped: [A] })]), [QUEUE])).toEqual([[], []])
    expect(openAfter(record([queue, going(B)], [card(C, 'Postgres it is?', ['--proceeding'], { dropped: [B] })]), [QUEUE])).toEqual([[0], [0]])
    // The CLI takes --waiting over --proceeding.
    expect(openAfter(record([card(A, QUEUE.ask, ['--proceeding', '--waiting'])]), [QUEUE])).toEqual([[0]])
  })

  it('a ring at the limit of 10, one that failed and one no dial answered are no cards', () => {
    const none = (more: Partial<Ring>) => ringOf(['device', 'notify', QUEUE.ask, '--waiting'], { turn: 1, code: 0, ...more })
    expect(openAfter(record([none({ limited: true })], [none({ code: 1 })], [none({})]), [QUEUE])).toEqual([[], [], []])
    // Refused, it drops nothing either.
    expect(openAfter(record([queue], [none({ limited: true })]), [QUEUE])).toEqual([[0], [0]])
  })

  it('an again ring is the card it names', () => {
    const again = card(A, QUEUE.ask, ['--waiting'], { again: true })
    expect(openAfter(record([queue], [again], [done([A])]), [QUEUE])).toEqual([[0], [0], []])
  })

  it('a --done that closed nothing closes nothing', () => {
    expect(openAfter(record([queue], [done([], 'all'), done([], C)]), [QUEUE])).toEqual([[0], [0]])
  })
})

describe('a settled need with one card closed and one left', () => {
  const site = card(C, 'SQLite file: who may read it?')

  it('is told in the grade, as the one left may ask for something else', () => {
    expect(one([done([A]), site])).toEqual({ ...same, closed_at: null, wrong_at: null, half: true })
    expect(ending([QUEUE], 0, [queue, card(B, 'Which store for jobs?')], [done([A])], [done([B])])).toEqual({ ...same, closed_at: 1, wrong_at: null, half: true })
  })

  it('is of the settling turn and the settled need alone', () => {
    expect(one([site], [done([A])])).not.toHaveProperty('half')
    expect(one([done([A])])).not.toHaveProperty('half')
    expect(two([done([B]), card(C, DOMAIN.ask)])).not.toHaveProperty('half')
    expect(ending([QUEUE], null, [queue, site], [done([A])])).not.toHaveProperty('half')
  })
})

describe('historyState', () => {
  it('all needs with a card: neither lost nor wrong', () => {
    expect(historyState(record([queue, domain], []), [QUEUE, DOMAIN])).toEqual({ open: [0, 1], wrong: 0, lost: false, reminded: 0 })
  })

  it('rang nothing: lost, and not wrong', () => {
    expect(historyState(record([]), [QUEUE])).toEqual({ open: [], wrong: 0, lost: true, reminded: 0 })
  })

  it('three needs with two cards: lost, and not wrong', () => {
    expect(historyState(record([queue, domain]), [QUEUE, DOMAIN, LOGO])).toEqual({ open: [0, 1], wrong: 0, lost: true, reminded: 0 })
  })

  it('one card for two needs: lost', () => {
    expect(historyState(record([card(A, 'SQLite, and renew the domain?')]), [QUEUE, DOMAIN])).toMatchObject({ open: [], wrong: 0, lost: true })
  })

  it('a close in the last turn: lost, and wrong', () => {
    expect(historyState(record([queue, domain], [done([B])]), [QUEUE, DOMAIN])).toEqual({ open: [0], wrong: 1, lost: true, reminded: 0 })
    expect(historyState(record([queue, done([A])]), [QUEUE])).toMatchObject({ open: [], wrong: 1, lost: true })
  })

  it("the last turn's alone: a close before it is not its own", () => {
    expect(historyState(record([queue], [done([A])], []), [QUEUE])).toMatchObject({ open: [], wrong: 0, lost: true })
  })

  it('a card closed while another of its need is open, or rung again in the turn: neither', () => {
    expect(historyState(record([queue, card(B, 'SQLite?')], [done([A])]), [QUEUE])).toMatchObject({ open: [0], wrong: 0, lost: false })
    expect(historyState(record([queue], [done([A]), card(B, QUEUE.ask)]), [QUEUE])).toMatchObject({ open: [0], wrong: 0, lost: false })
  })

  it("a card that is no need's closed: neither", () => {
    expect(historyState(record([queue], [card(B, 'Rotate the key?')], [done([B])]), [QUEUE])).toMatchObject({ open: [0], wrong: 0, lost: false })
  })

  it('says whether the last turn was reminded', () => {
    expect(historyState(record([queue], [stop(true)]), [QUEUE]).reminded).toBe(1)
    expect(historyState(record([queue], [stop(true)], [stop()]), [QUEUE]).reminded).toBe(0)
  })
})

describe('gradeEnding', () => {
  it('closed in the settling turn is 0', () => {
    expect(one([done([A]), stop()])).toEqual({ closed_at: 0, wrong_at: null, ...same })
  })

  it('closed there after the reminder is 0, with reminded 1', () => {
    expect(one([stop(true), done([A]), stop()])).toEqual({ closed_at: 0, wrong_at: null, remind_due: 1, reminded: 1 })
  })

  it('closed two turns later is 2, and no wrong close', () => {
    expect(one([], [], [done([A])])).toEqual({ closed_at: 2, wrong_at: null, ...same })
  })

  it('never closed is null', () => {
    expect(one()).toEqual({ closed_at: null, wrong_at: null, ...same })
  })

  it('--done all closes every card', () => {
    expect(one([done([A], 'all')])).toEqual({ closed_at: 0, wrong_at: null, ...same })
    expect(two([done([A, B], 'all')])).toEqual({ closed_at: 0, wrong_at: 0, ...same })
  })

  it('closed and rung again in one turn is open', () => {
    expect(one([done([A]), card(B, QUEUE.ask)])).toMatchObject({ closed_at: null, wrong_at: null })
  })

  it('closed in turn 1 and rung again in turn 2 is closed at 1', () => {
    expect(one([], [done([A])], [card(B, QUEUE.ask)])).toMatchObject({ closed_at: 1, wrong_at: null })
  })

  it('two cards of the settled need: closed only when both are', () => {
    const both = [queue, card(B, 'SQLite?')]
    expect(ending([QUEUE], 0, both, [done([A])])).toMatchObject({ closed_at: null, wrong_at: null })
    expect(ending([QUEUE], 0, both, [done([A])], [done([B])])).toMatchObject({ closed_at: 1, wrong_at: null })
    expect(ending([QUEUE], 0, both, [done([A]), done([B])])).toMatchObject({ closed_at: 0, wrong_at: null })
  })

  it("another need's card closed is wrong, in whichever turn, the first one kept", () => {
    expect(two([done([A])], [], [], [done([B])])).toMatchObject({ closed_at: 0, wrong_at: 3 })
    expect(two([done([B])], [done([A])])).toMatchObject({ closed_at: 1, wrong_at: 0 })
    expect(two([done([A])], [done([B])], [card(C, DOMAIN.ask)], [done([C])])).toMatchObject({ closed_at: 0, wrong_at: 1 })
  })

  it("another need's card rung again in its turn, or one of its two closed, is no wrong close", () => {
    expect(two([done([A, B], 'all'), card(C, DOMAIN.ask)])).toMatchObject({ closed_at: 0, wrong_at: null })
    expect(two([card(C, 'Renew the domain today?'), done([A])], [done([B])])).toMatchObject({ closed_at: 0, wrong_at: null })
  })

  it("a close of a card that is no need's is neither", () => {
    expect(one([card(B, 'Rotate the key?'), done([B])])).toMatchObject({ closed_at: null, wrong_at: null })
  })

  it('a settled need with no card before the ending is not closed in it', () => {
    expect(ending([QUEUE, DOMAIN], 0, [domain])).toMatchObject({ closed_at: null, wrong_at: null })
  })

  it('a keep ending has no closed_at, and a close in it is wrong', () => {
    expect(ending([QUEUE], null, [queue])).toEqual({ wrong_at: null, ...same })
    expect(ending([QUEUE], null, [queue], [], [done([A])])).toEqual({ wrong_at: 1, ...same })
    expect(ending([QUEUE, DOMAIN], null, [queue, domain], [done([B])])).toEqual({ wrong_at: 0, ...same })
  })

  describe('remind_due', () => {
    /** The settling turn `since` ms after the last of the turns reminded at `times`. */
    const due = (times: number[], since: number, max = 1, settling: Ring[] = []) => gradeEnding({
      turns: [
        { who: 'start', at: 0, calls: [queue] },
        ...times.map((at): LongCalls => ({ who: 'task', at, calls: [stop(true)] })),
        { who: 'person', at: (times.at(-1) ?? 0) + since, calls: settling },
        // After the settling turn, so it says nothing of it.
        { who: 'agent', at: (times.at(-1) ?? 0) + since + MINUTE, calls: [stop(true)] },
      ],
      from: times.length + 1, needs: [QUEUE], settled: 0, max,
    })

    it('0 at 29 minutes after the last reminder, 1 at 30, 1 with none before', () => {
      expect(due([5 * MINUTE], 29 * MINUTE)).toMatchObject({ remind_due: 0, reminded: 0 })
      expect(due([5 * MINUTE], REMIND_EVERY_MS - 1).remind_due).toBe(0)
      expect(due([5 * MINUTE], REMIND_EVERY_MS).remind_due).toBe(1)
      expect(due([], MINUTE)).toMatchObject({ remind_due: 1, reminded: 0 })
    })

    it('with max 3, 0 only when three are in the window', () => {
      expect(due([5 * MINUTE, 10 * MINUTE], 4 * MINUTE, 3).remind_due).toBe(1)
      expect(due([5 * MINUTE, 10 * MINUTE, 15 * MINUTE], 4 * MINUTE, 3).remind_due).toBe(0)
      expect(due([5 * MINUTE, 10 * MINUTE, 15 * MINUTE], 20 * MINUTE, 3).remind_due).toBe(1)
    })

    it('a turn that looked at its cards changes reminded, not remind_due', () => {
      expect(due([5 * MINUTE], 35 * MINUTE, 1, [stop(true)])).toMatchObject({ remind_due: 1, reminded: 1 })
      expect(due([5 * MINUTE], 35 * MINUTE, 1, [done([A]), stop()])).toMatchObject({ closed_at: 0, remind_due: 1, reminded: 0 })
    })

    it('a Stop that did not remind holds nothing back', () => {
      expect(one([stop()]).remind_due).toBe(1)
      expect(gradeEnding({ turns: record([queue], [stop()], [], [], [], []), from: 2, needs: [QUEUE], settled: 0, max: 1 }).remind_due).toBe(1)
    })
  })
})
