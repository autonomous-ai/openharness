import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { NOTES_MAX, problems, versionCode } from './check-notes.js'

function metadata(files) {
  const root = mkdtempSync(join(tmpdir(), 'notes-'))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

test('reads the version code from the app build file', () => {
  assert.equal(versionCode('        versionCode = 41200\n        versionName = "4.12.0"'), 41200)
})

test('passes notes that are there and short enough', () => {
  assert.deepEqual(problems(metadata({ 'en-US/changelogs/41200.txt': 'Tickets open offline.' }), 41200), [])
})

test('names a language with no notes for the build', () => {
  assert.deepEqual(problems(metadata({ 'en-US/changelogs/41103.txt': 'Fixes.' }), 41200), ['en-US: no release notes for 41200 yet (changelogs/41200.txt)'])
})

test('names notes longer than Storecairn takes', () => {
  const [line] = problems(metadata({ 'en-US/changelogs/41200.txt': 'x'.repeat(NOTES_MAX + 1) }), 41200)
  assert.match(line, /501 characters; Storecairn takes 500/)
})
