import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signatureMatches, timestampFresh } from '../src/brisklabel/signature.js'
import { loadDelivery, SANDBOX_SECRET } from './helpers.js'

const signed = (delivery) => ({
  body: delivery.body,
  timestamp: delivery.headers['brisklabel-timestamp'],
  signature: delivery.headers['brisklabel-signature'],
})

test('matches the signature of each recorded delivery', () => {
  for (const name of ['tracking-updated.json', 'tracking-delivered.json']) {
    assert.equal(signatureMatches({ ...signed(loadDelivery(name)), secret: SANDBOX_SECRET }), true, name)
  }
})

test('matches while a secret is being rolled and the header carries two signatures', () => {
  const delivery = signed(loadDelivery('tracking-updated.json'))
  const both = { ...delivery, signature: `sha256=${'0'.repeat(64)},${delivery.signature}` }
  assert.equal(signatureMatches({ ...both, secret: SANDBOX_SECRET }), true)
})

test('refuses a timestamp moved after signing', () => {
  const delivery = signed(loadDelivery('tracking-updated.json'))
  const moved = { ...delivery, timestamp: String(Number(delivery.timestamp) + 60) }
  assert.equal(signatureMatches({ ...moved, secret: SANDBOX_SECRET }), false)
})

test('refuses a missing signature header', () => {
  const delivery = signed(loadDelivery('tracking-updated.json'))
  assert.equal(signatureMatches({ ...delivery, signature: undefined, secret: SANDBOX_SECRET }), false)
})

test('keeps a timestamp within 300 seconds either way', () => {
  const now = 1_795_011_727_000
  assert.equal(timestampFresh('1795011727', now), true)
  assert.equal(timestampFresh('1795011427', now), true)
  assert.equal(timestampFresh('1795011426', now), false)
  assert.equal(timestampFresh('1795012028', now), false)
  assert.equal(timestampFresh(undefined, now), false)
})
