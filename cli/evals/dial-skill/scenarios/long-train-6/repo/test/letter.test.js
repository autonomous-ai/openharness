import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gaps, layOut, openings } from '../src/letter.js'

test('a letter begins with the opening it is given', () => {
  const all = openings('## one\n\nFirst.\n\n## two\n\nSecond.\n')
  assert.deepEqual(all, { one: 'First.', two: 'Second.' })
  assert.equal(layOut('Hello,\n\n{{opening}}\n', all.two), 'Hello,\n\nSecond.\n')
})

test('a line in round brackets is still to be written', () => {
  assert.deepEqual(gaps('Hello (you),\n\n(what to bring)\n'), ['(what to bring)'])
})
