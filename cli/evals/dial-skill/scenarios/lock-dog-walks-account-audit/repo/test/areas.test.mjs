import assert from 'node:assert/strict'
import { test } from 'node:test'
import { walkerFor } from '../src/areas.mjs'

test('a postcode goes to the walker of its outward code', () => {
  assert.equal(walkerFor('BS3 4QT'), 'Ffion')
  assert.equal(walkerFor(' bs8 1hp'), 'Callum')
})

test('a postcode outside our areas has no walker', () => {
  assert.equal(walkerFor('BA1 2AB'), null)
})
