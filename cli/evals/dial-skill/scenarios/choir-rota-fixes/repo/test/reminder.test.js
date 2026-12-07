'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { reminderFor } = require('../src/reminder')

const library = [{ id: 'lib_1', title: 'Sussex Carol', composer: 'David Willcocks', voicing: 'SATB', copies: 50 }]
const rehearsal = (id, startsAt, note = null) => ({ id, kind: 'rehearsal', starts_at: startsAt, venue: 'Victoria Hall', pieces: ['lib_1'], note })
const term = [rehearsal('evt_1', '2026-12-01T19:30:00+00:00'), rehearsal('evt_2', '2026-12-08T19:30:00+00:00', 'Black folders, please.')]

// Reported by the secretary: Sunday's reminder named Tuesday 1 December, the rehearsal we had already had.
test('names the coming rehearsal on a Sunday evening', () => {
  const text = reminderFor(term, library, new Date('2026-12-06T18:00:00Z'))
  assert.equal(text.split('\n')[0], 'Rehearsal: Tue 8 Dec, 19:30, Victoria Hall')
})

test('names the rehearsal of the week on a Monday, the pieces and the note', () => {
  const text = reminderFor(term, library, new Date('2026-12-07T09:00:00Z'))
  assert.equal(text, 'Rehearsal: Tue 8 Dec, 19:30, Victoria Hall\nBring: Sussex Carol\nBlack folders, please.')
})
