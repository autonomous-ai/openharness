import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shown } from '../src/fares.js'

test('shows a fare in pounds', () => {
  assert.equal(shown('carSingle'), '£28.50')
  assert.equal(shown('footSingle'), '£4.20')
})

test('shows a free fare as free', () => {
  assert.equal(shown('child'), 'free')
})

test('refuses a fare it does not know', () => {
  assert.throws(() => shown('helicopter'))
})
