import assert from 'node:assert/strict'
import { test } from 'node:test'
import { csvRow } from '../src/csv.js'

test('joins plain cells with commas', () => {
  assert.equal(csvRow(['a@flaxwarden.com', 'Ada', '2026-11-03T07:21:09Z']), 'a@flaxwarden.com,Ada,2026-11-03T07:21:09Z\n')
})

test('quotes a cell with a comma, a quote or a line break', () => {
  assert.equal(csvRow(['Reyes, Jr.', 'say "hi"', 'two\nlines']), '"Reyes, Jr.","say ""hi""","two\nlines"\n')
})

test('writes an empty cell for a missing value', () => {
  assert.equal(csvRow([null, undefined, '']), ',,\n')
})
