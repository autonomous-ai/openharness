import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bySize } from '../src/sizes.js'

test('each size has its bikes', () => {
  assert.deepEqual(bySize([{ bike: 1, size: 104 }, { bike: 2, size: 110 }, { bike: 3, size: 104 }]), [
    { size: 104, bikes: [1, 3] },
    { size: 110, bikes: [2] },
  ])
})
