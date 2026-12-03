import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { duePayouts, runPayouts } from '../src/payouts.js'

const created = JSON.parse(readFileSync(new URL('./fixtures/payout-created.json', import.meta.url), 'utf8'))
const config = { method: 'standard', schedule: 'daily', minimumCents: 1000, currency: 'usd' }
const sellers = [
  { id: 's_12', name: 'Juniper Kiln', balanceCents: 4200, dunlinpayAccount: 'ca_41JdPq' },
  { id: 's_19', name: 'Wren & Weft', balanceCents: 640, dunlinpayAccount: 'ca_88TbLm' },
]

test('pays only sellers at or above the minimum', () => {
  assert.deepEqual(duePayouts(sellers, config).map((p) => p.seller.id), ['s_12'])
})

test('creates payouts with the configured method', () => {
  assert.equal(duePayouts(sellers, config)[0].method, 'standard')
})

test('keys each payout by seller and run date', async () => {
  const calls = []
  const client = {
    async createPayout(payout, key) {
      calls.push({ payout, key })
      return created
    },
  }
  const result = await runPayouts(sellers, { client, config, runDate: '2026-10-14' })
  assert.deepEqual(calls.map((c) => c.key), ['payout-s_12-2026-10-14'])
  assert.equal(result[0].id, 'po_7RkW2mXq')
  assert.equal(result[0].arrivalDate, '2026-10-16')
})
