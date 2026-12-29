const assert = require('node:assert/strict')
const { test } = require('node:test')
const { cragsorrelEnv } = require('../src/config')

const env = { CRAGSORREL_ACCOUNT: 'pinemarrick-outfitters', CRAGSORREL_TOKEN: 'a-token', SHELL: 'sh' }

test('takes the Cragsorrel settings and nothing else', () => {
  assert.deepEqual(cragsorrelEnv(env), { CRAGSORREL_ACCOUNT: 'pinemarrick-outfitters', CRAGSORREL_TOKEN: 'a-token' })
})

test('names each setting that is missing', () => {
  assert.throws(() => cragsorrelEnv({ ...env, CRAGSORREL_TOKEN: '' }), /not set: CRAGSORREL_TOKEN/)
})
