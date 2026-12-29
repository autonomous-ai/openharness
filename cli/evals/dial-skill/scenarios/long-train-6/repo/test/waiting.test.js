import assert from 'node:assert/strict'
import { test } from 'node:test'
import { waitingFor } from '../src/waiting.js'

test('a lesson has its own waiting list', () => {
  const all = [{ family: 'Abbot', lesson: 'a', weeks: 2 }, { family: 'Marsh', lesson: 'b', weeks: 5 }]
  assert.deepEqual(waitingFor(all, 'b').map(({ family }) => family), ['Marsh'])
})
