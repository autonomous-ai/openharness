import assert from 'node:assert/strict'
import { test } from 'node:test'
import { confirmation } from '../src/confirm.js'

test('a family reads where, when and for how long', () => {
  const text = confirmation({ child: 'Wren Halloran', phone: '01632 960 141' }, { venue: 'Barn', day: 'Sat', start: '09:30', weeks: 6 })
  assert.match(text, /^Wren has a place at Pedalknowe\.\nBarn, Sat at 09:30, for 6 weeks\.\n.*01632 960 141\.$/)
})
