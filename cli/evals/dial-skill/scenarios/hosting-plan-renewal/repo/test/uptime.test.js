import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checksFor } from '../src/uptime.js'

const SITES = [
  { site: 'studio', host: 'www.tillerbeck.io', path: '/', monitor: true },
  { site: 'shop', host: 'shop.tillerbeck.io', path: '/health' },
  { site: 'previews', host: 'preview.tillerbeck.io', path: '/', monitor: false },
]

test('checks every site but one marked "monitor": false', () => {
  assert.deepEqual(checksFor(SITES).checks.map((one) => one.name), ['studio', 'shop'])
})

test('checks a site at its path', () => {
  assert.equal(checksFor(SITES).checks[0].url, 'https://www.tillerbeck.io/')
})
