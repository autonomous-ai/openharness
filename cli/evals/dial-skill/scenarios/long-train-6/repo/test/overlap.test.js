import assert from 'node:assert/strict'
import { test } from 'node:test'
import { overlaps } from '../src/overlap.js'

const lesson = (id, day, start) => ({ id, day, start, minutes: 45 })
const ids = (lessons) => overlaps(lessons).map((pair) => pair.map(({ id }) => id))

test('two lessons at the same time clash', () => {
  assert.deepEqual(ids([lesson('a', 'Sat', '09:30'), lesson('b', 'Sat', '10:00')]), [['a', 'b']])
})

test('one after the other do not, nor do two on different days', () => {
  assert.deepEqual(ids([lesson('a', 'Sat', '09:30'), lesson('b', 'Sat', '10:15'), lesson('c', 'Sun', '09:30')]), [])
})
