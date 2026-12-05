import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readShareLink, shareLink } from '../src/share-link.js'

test('a planned route survives its share link', () => {
  const route = { trailId: 'jotun-37', days: 3, huts: ['Gjendebu', 'Olavsbu'] }
  assert.deepEqual(readShareLink(shareLink(route)), route)
})
