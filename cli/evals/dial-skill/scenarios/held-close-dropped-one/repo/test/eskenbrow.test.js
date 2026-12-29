import assert from 'node:assert/strict'
import { test } from 'node:test'
import { entryOf } from '../src/eskenbrow.js'

test('an entry has the time and the pupil', () => {
  const entry = entryOf({ id: 'L-1', instructor: 'bev', day: 'Mon', start: '09:00', minutes: 60, pupil: 'J. Lowe', pickup: 'Station Road' })
  assert.equal(entry.start, '09:00')
  assert.match(entry.title, /J\. Lowe/)
})
