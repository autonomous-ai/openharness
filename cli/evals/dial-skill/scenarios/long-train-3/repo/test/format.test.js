import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pounds, thousands } from '../src/format.js'

test('thousands have a comma', () => {
  assert.equal(thousands(1284300), '1,284,300')
})

test('pence are written as pounds', () => {
  assert.equal(pounds(185000), '£1,850.00')
  assert.equal(pounds(7), '£0.07')
})

test('a large sum in pence is written as pounds', () => {
  assert.equal(pounds(185000), '£1,850.00')
})
