import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL('src/icons/manifest.json', root), 'utf8'))

test('lists every exported icon in the manifest', () => {
  const exported = readdirSync(new URL('assets/icons/', root)).map((file) => file.replace(/\.json$/, '')).sort()
  assert.deepEqual(manifest.map((icon) => icon.name).sort(), exported)
})

test('points each manifest entry at a file that exists', () => {
  for (const icon of manifest) assert.ok(existsSync(new URL(icon.file, root)), icon.file)
})

test('gives each icon a label for screen readers', () => {
  for (const icon of manifest) assert.ok(icon.label && icon.label.trim() !== '', icon.name)
})
