import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('every notice has a title and a body that fits the front page', () => {
  const notices = JSON.parse(readFileSync(new URL('../data/notices.json', import.meta.url), 'utf8'))
  for (const { title, body } of notices) {
    assert.ok(title && title.length <= 40, title)
    assert.ok(body && body.length <= 160, title)
  }
})
