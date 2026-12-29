import assert from 'node:assert/strict'
import { test } from 'node:test'
import { frosts, isFrost } from '../src/frost.js'

test('below 0 is a frost, and no temperature is none', () => {
  assert.equal(isFrost({ temp_c: -0.1 }), true)
  assert.equal(isFrost({ temp_c: 0.4 }), false)
  assert.equal(isFrost({ temp_c: null }), false)
})

test('counts the readings with frost', () => {
  assert.equal(frosts([{ temp_c: -2 }, { temp_c: 6 }, { temp_c: -0.5 }]), 2)
})
