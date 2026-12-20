import assert from 'node:assert/strict'
import { test } from 'node:test'
import { endOf, minutesOf } from '../src/times.js'

test('a time of day in minutes', () => {
  assert.equal(minutesOf('09:30'), 570)
})

test('a lesson ends its length later', () => {
  assert.equal(endOf('09:30', 45), '10:15')
  assert.equal(endOf('15:40', 45), '16:25')
})
