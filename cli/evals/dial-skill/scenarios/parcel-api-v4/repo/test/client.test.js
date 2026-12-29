import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ParcelbraeError } from '../src/parcelbrae/client.js'
import { shopWith } from './helpers.js'

test('reads a shipment with the API key', async () => {
  const { parcelbrae, send } = shopWith([])
  const shipment = await parcelbrae.getShipment('pbs_H3nQ8sDz5YcP')
  assert.equal(shipment.reference, 'TC-2041')
  assert.equal(send.sent[0].url, 'https://api.parcelbrae.com/shipments/pbs_H3nQ8sDz5YcP')
  assert.equal(send.sent[0].headers.authorization, 'Bearer sandbox-key')
})

test("throws Parcelbrae's error code", async () => {
  const { parcelbrae } = shopWith([])
  await assert.rejects(parcelbrae.getShipment('pbs_Unknown0000'), (error) => error instanceof ParcelbraeError && error.code === 'not_found')
})
