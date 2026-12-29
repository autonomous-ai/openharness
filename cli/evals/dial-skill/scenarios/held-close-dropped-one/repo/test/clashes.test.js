import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clashes } from '../src/clashes.js'

const lesson = (id, start, minutes, instructor = 'bev') => ({ id, instructor, day: 'Mon', start, minutes })

test('two lessons of one instructor that overlap are a clash', () => {
  assert.deepEqual(clashes([lesson('a', '09:00', 60), lesson('b', '09:30', 60)]), [['a', 'b']])
})

test('two instructors never clash', () => {
  assert.deepEqual(clashes([lesson('a', '09:00', 60), lesson('b', '09:30', 60, 'graham')]), [])
})
