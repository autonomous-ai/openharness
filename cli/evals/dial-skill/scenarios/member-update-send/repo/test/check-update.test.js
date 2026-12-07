import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { checkUpdate } from '../scripts/check-update.js'

test('every update we sent passes the check', () => {
  for (const name of readdirSync('updates')) assert.deepEqual(checkUpdate(readFileSync(`updates/${name}`, 'utf8')), [], name)
})

test('wants a subject under 60 characters', () => {
  const long = `---\nsubject: ${'x'.repeat(60)}\n---\nHello\n\nFrom the committee\n`
  assert.deepEqual(checkUpdate(long), ['subject is 60 characters, keep it under 60'])
})

test('wants links to our own site only', () => {
  const text = '---\nsubject: Rides\n---\nSee https://maps.cranesford.com/x and https://lettermoss.com/r/Xc81kq\n\nFrom the committee\n'
  assert.deepEqual(checkUpdate(text), ['link to lettermoss.com: link to our own site'])
})

test('finds a note left in brackets and a missing sign-off', () => {
  const text = '---\nsubject: Rides\n---\nThe ride is on [TK date].\n'
  assert.deepEqual(checkUpdate(text), ['a note in brackets is left in the text', 'no sign-off: end with "From the committee"'])
})
