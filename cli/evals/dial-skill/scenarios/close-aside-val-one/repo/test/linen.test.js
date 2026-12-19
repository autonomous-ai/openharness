import assert from 'node:assert/strict'
import { test } from 'node:test'
import { linenFor } from '../src/linen.js'

test('every single bed gets a single set', () => {
  const stays = [{ guests: 4, doubles: 1, singles: 2 }, { guests: 3, doubles: 1, singles: 1 }]
  assert.equal(linenFor(stays)['single-set'], 3)
})
