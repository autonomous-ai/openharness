import assert from 'node:assert/strict'
import { test } from 'node:test'
import { careSheet } from '../src/care-sheet.js'

test('a care sheet names the pattern and how it matches', () => {
  const sheet = careSheet({ name: 'Rookery', width_cm: 68, repeat_cm: 76, match: 'straight' })
  assert.match(sheet, /^Rookery\nWidth 68 cm\. Pattern repeat 76 cm, straight match\./)
})
