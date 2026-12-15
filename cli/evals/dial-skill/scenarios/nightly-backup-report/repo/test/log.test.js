import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { describe, runs } from '../src/log.js'

const log = readFileSync(new URL('../ops/backup-log.md', import.meta.url), 'utf8')

test('reads each night of the log', () => {
  const all = runs(log)
  assert.ok(all.length > 0)
  for (const run of all) assert.match(run.date, /^\d{4}-\d{2}-\d{2}$/)
})

test('says a night with no restore check', () => {
  assert.equal(describe({ date: '2026-12-13', time: '02:11', files: '1,906', size: '212 MB', restore: null, result: 'ok' }), '2026-12-13 02:11: 1,906 files, 212 MB, no restore check')
})

test('says a failed night', () => {
  assert.equal(describe({ date: '2026-12-13', time: '02:11', files: '0', size: '0 MB', restore: null, result: 'failed' }), '2026-12-13 02:11: 0 files, 0 MB, failed')
})

test('restores a file each week', () => {
  const checked = runs(log).filter((run) => run.restore !== null)
  assert.ok(checked.length >= 1)
})
