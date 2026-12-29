import assert from 'node:assert/strict'
import { test } from 'node:test'
import { register } from '../src/register.js'

const lesson = { id: 'a', venue: 'Barn', day: 'Sat', start: '09:30', instructor: 'Isla' }

test('a register has its lesson, then one line a child', () => {
  const lines = register(lesson, [{ lesson: 'a', child: 'Wren Halloran', age: 5 }, { lesson: 'b', child: 'Max Ibbotson', age: 6 }]).split('\n')
  assert.equal(lines[0], 'Barn, Sat 09:30, Isla')
  assert.equal(lines.length, 2)
  assert.match(lines[1], /^\[ \] Wren Halloran\s+5\s+no phone$/)
})
