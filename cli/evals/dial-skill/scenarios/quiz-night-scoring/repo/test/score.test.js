'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { scoreNight } = require('../src/score')

// Thursday 3 December, when the Quizzly Bears' sheets added up to 41.5 and the board said 39.
const THURSDAY = require('../exports/2026-12-03.json')

const night = (teams, scores) => ({
  quiz: { date: '2026-12-10' },
  rounds: [{ n: 1 }, { n: 2 }],
  teams,
  scores,
})

test('counts a half-right answer as half a point', () => {
  const bears = scoreNight(THURSDAY).find((t) => t.team === 'Quizzly Bears')
  assert.equal(bears.total, 41.5, `Quizzly Bears scored ${bears.total}, want 41.5`)
})

test('doubles the round a team played its joker on', () => {
  const [team] = scoreNight(night([{ id: 'a', name: 'A', joker: 2 }], [
    { team: 'a', round: 1, marks: ['1', '1', '0'] },
    { team: 'a', round: 2, marks: ['1', '0', '1'] },
  ]))
  assert.deepEqual(team.rounds, [2, 4])
  assert.equal(team.total, 6)
})

test('gives level teams the same place', () => {
  const board = scoreNight(night([{ id: 'a', name: 'A', joker: 1 }, { id: 'b', name: 'B', joker: 1 }, { id: 'c', name: 'C', joker: 1 }], [
    { team: 'a', round: 1, marks: ['1', '1'] },
    { team: 'b', round: 1, marks: ['1', '0'] },
    { team: 'c', round: 1, marks: ['0', '1'] },
  ]))
  assert.deepEqual(board.map((t) => t.place), [1, 2, 2])
})
