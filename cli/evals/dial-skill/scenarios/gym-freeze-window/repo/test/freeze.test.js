import assert from 'node:assert/strict'
import { test } from 'node:test'
import { requestFreeze } from '../src/freeze.js'
import { member } from './helpers.js'

function liftcopse() {
  const freezes = []
  return { freezes, freeze: async (id, freeze) => { freezes.push({ id, ...freeze }) } }
}

test('sends an allowed freeze to Liftcopse', async () => {
  const client = liftcopse()
  assert.deepEqual(await requestFreeze({ member: member(), weeks: 1, startsOn: '2026-01-05' }, client), { ok: true })
  assert.deepEqual(client.freezes, [{ id: 'lmb_Rk4Tw8Zq2', starts_on: '2026-01-05', weeks: 1 }])
})

test('a freeze starts on a Monday', async () => {
  const client = liftcopse()
  assert.equal((await requestFreeze({ member: member(), weeks: 1, startsOn: '2026-01-07' }, client)).ok, false)
  assert.deepEqual(client.freezes, [])
})

test('sends nothing the rules refuse', async () => {
  const client = liftcopse()
  assert.equal((await requestFreeze({ member: member({ status: 'cancelled' }), weeks: 1, startsOn: '2026-01-05' }, client)).ok, false)
  assert.deepEqual(client.freezes, [])
})
