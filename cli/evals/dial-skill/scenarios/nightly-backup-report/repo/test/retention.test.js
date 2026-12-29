import assert from 'node:assert/strict'
import { test } from 'node:test'
import { kept } from '../src/retention.js'

test('keeps every copy of the last 30 days', () => {
  assert.deepEqual(kept(['2026-11-20', '2026-12-01', '2026-12-14'], '2026-12-15'), ['2026-11-20', '2026-12-01', '2026-12-14'])
})

test('keeps only the first copy of an older month', () => {
  assert.deepEqual(kept(['2026-10-01', '2026-10-02', '2026-10-31'], '2026-12-15'), ['2026-10-01'])
})

test('keeps no copy older than a year', () => {
  assert.deepEqual(kept(['2025-11-01', '2026-12-14'], '2026-12-15'), ['2026-12-14'])
})
