import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { render } from '../scripts/docs.js'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('docs/api-reference.md is what npm run docs writes from openapi.json', () => {
  assert.equal(read('docs/api-reference.md'), render(JSON.parse(read('openapi.json'))), 'run npm run docs')
})

test('openapi.json names the version package.json has', () => {
  assert.equal(JSON.parse(read('openapi.json')).info.version, JSON.parse(read('package.json')).version)
})
