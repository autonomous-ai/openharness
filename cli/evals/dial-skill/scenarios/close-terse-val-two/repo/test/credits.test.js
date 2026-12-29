import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('every job has someone, named once', () => {
  const credits = JSON.parse(readFileSync(new URL('../data/credits.json', import.meta.url), 'utf8'))
  for (const [job, names] of Object.entries(credits)) {
    assert.ok(names.length > 0, job)
    assert.equal(new Set(names).size, names.length, job)
  }
})
