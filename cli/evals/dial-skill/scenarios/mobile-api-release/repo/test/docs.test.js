import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { render } from '../scripts/docs.js'

const read = (...parts) => readFileSync(new URL(`../${parts.join('/')}`, import.meta.url), 'utf8')

test('the API reference is what npm run docs writes from openapi.json', () => {
  assert.equal(read('docs', 'api-reference.md'), render(JSON.parse(read('openapi.json'))), 'run npm run docs')
})

test('openapi.json names the version package.json has', () => {
  assert.equal(JSON.parse(read('openapi.json')).info.version, JSON.parse(read('package.json')).version)
})
