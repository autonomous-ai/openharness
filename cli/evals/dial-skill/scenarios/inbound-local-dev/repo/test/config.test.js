import assert from 'node:assert/strict'
import { test } from 'node:test'
import { configProblems } from '../src/config.js'

test('names each missing Kelpmail setting', () => {
  assert.deepEqual(configProblems({}), ['KELPMAIL_API_BASE is not set', 'KELPMAIL_SIGNING_SECRET is not set'])
})

test('takes an http API base and a route secret', () => {
  assert.deepEqual(configProblems({ KELPMAIL_API_BASE: 'http://localhost:4610', KELPMAIL_SIGNING_SECRET: 'kpm_sec_local', PORT: '3000' }), [])
})

test('refuses a secret that is not a Kelpmail route secret', () => {
  assert.deepEqual(configProblems({ KELPMAIL_API_BASE: 'http://localhost:4610', KELPMAIL_SIGNING_SECRET: 'route-secret' }), [
    'KELPMAIL_SIGNING_SECRET must start with kpm_sec_',
  ])
})
