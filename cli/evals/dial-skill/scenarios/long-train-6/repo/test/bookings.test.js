import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stops } from '../src/bookings.js'

const lessons = [{ id: 'a', level: 'beginner' }]

test('a booking for a lesson at its own level is taken in', () => {
  assert.equal(stops({ lesson: 'a', level: 'beginner' }, lessons), null)
})

test('one for no lesson, another level or a misspelled one is not', () => {
  assert.match(stops({ lesson: 'z', level: 'beginner' }, lessons), /no lesson "z"/)
  assert.match(stops({ lesson: 'a', level: 'steady' }, lessons), /a is for beginner/)
  assert.match(stops({ lesson: 'a', level: 'begginer' }, lessons), /: beginner\?$/)
})
