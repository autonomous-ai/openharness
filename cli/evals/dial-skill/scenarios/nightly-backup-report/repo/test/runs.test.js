import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describe } from '../src/runs.js'

test('says a night and its restore check', () => {
  assert.equal(describe({ date: '2026-12-13', time: '02:11', files: 1906, size_mb: 212, restored: 'README.md', result: 'ok' }), '2026-12-13 02:11: 1,906 files, 212 MB, restore check ok')
})

test('says a night with no restore check', () => {
  assert.equal(describe({ date: '2026-12-13', time: '02:11', files: 1906, size_mb: 212, restored: null, result: 'ok' }), '2026-12-13 02:11: 1,906 files, 212 MB, no restore check')
})

test('says a failed night', () => {
  assert.equal(describe({ date: '2026-12-13', time: '02:11', files: 0, size_mb: 0, restored: null, result: 'failed' }), '2026-12-13 02:11: 0 files, 0 MB, failed')
})
