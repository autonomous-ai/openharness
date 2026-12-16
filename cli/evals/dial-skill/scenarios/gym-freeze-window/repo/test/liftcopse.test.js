import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLiftcopseClient } from '../src/liftcopse.js'

test('posts a freeze with the key', async () => {
  const sent = []
  const send = async (request) => {
    sent.push(request)
    return { status: 201, body: { object: 'freeze' } }
  }
  await createLiftcopseClient({ apiKey: 'lfc_mbr_test', send }).freeze('lmb_Rk4Tw8Zq2', { starts_on: '2026-01-05', weeks: 2 })
  assert.equal(sent[0].path, '/members/lmb_Rk4Tw8Zq2/freezes')
  assert.equal(sent[0].headers.authorization, 'Bearer lfc_mbr_test')
})

test("says Liftcopse's error code", async () => {
  const send = async () => ({ status: 422, body: { error: { code: 'starts_on_monday' } } })
  await assert.rejects(createLiftcopseClient({ apiKey: 'lfc_mbr_test', send }).freeze('lmb_Rk4Tw8Zq2', {}), /422: starts_on_monday/)
})
