import assert from 'node:assert/strict'
import { test } from 'node:test'
import { playtime } from '../src/playtime.js'

test('says how long a save has been played', () => {
  assert.equal(playtime(40), '0m')
  assert.equal(playtime(9 * 60 + 59), '9m')
  assert.equal(playtime(185 * 60), '185m')
})
