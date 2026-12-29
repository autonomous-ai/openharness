import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paperOf } from '../src/prints/paper.js'

test('prints on the standard paper unless told otherwise', () => {
  assert.deepEqual(paperOf(), { grams: 170, pence: 0 })
})

test('refuses a paper we do not stock', () => {
  assert.throws(() => paperOf('vellum'), /No paper called vellum/)
})
