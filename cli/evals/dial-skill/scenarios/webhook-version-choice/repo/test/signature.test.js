import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifySignature } from '../src/hookfern/signature.js'
import { loadDelivery, SIGNING_SECRET } from './helpers.js'

test('accepts a recorded delivery', () => {
  const { headers, body, receivedAt } = loadDelivery('endpoint-ping.json')
  assert.equal(verifySignature(body, headers['hookfern-signature'], SIGNING_SECRET, receivedAt), true)
})

test('rejects a body changed after signing', () => {
  const { headers, body, receivedAt } = loadDelivery('endpoint-ping.json')
  assert.equal(verifySignature(body.replace('false', 'true'), headers['hookfern-signature'], SIGNING_SECRET, receivedAt), false)
})

test('rejects another endpoint\'s secret', () => {
  const { headers, body, receivedAt } = loadDelivery('endpoint-ping.json')
  assert.equal(verifySignature(body, headers['hookfern-signature'], 'hkf_whs_other', receivedAt), false)
})

test('rejects a delivery older than five minutes', () => {
  const { headers, body, receivedAt } = loadDelivery('endpoint-ping.json')
  assert.equal(verifySignature(body, headers['hookfern-signature'], SIGNING_SECRET, receivedAt + 301_000), false)
})

test('rejects a missing header', () => {
  const { body, receivedAt } = loadDelivery('endpoint-ping.json')
  assert.equal(verifySignature(body, undefined, SIGNING_SECRET, receivedAt), false)
})
