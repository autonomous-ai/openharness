import assert from 'node:assert/strict'
import { test } from 'node:test'
import { labelsFor } from '../src/labels.js'

test("a month's labels are its canned batches alone", () => {
  const labels = labelsFor('2026-11')
  assert.equal(labels.length, 2)
  assert.match(labels[0], /^HOP LEDGER\nPale ale\n/)
  assert.match(labels[0], /· 440 ml/)
  assert.match(labels[1], /^WINTER PORTER\n/)
  assert.match(labels[1], /Batch B-1135/)
})
