import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { verifySignature } from '../src/webhook.js'

const secret = randomBytes(18).toString('base64url')
const body = '{"type":"tracking.updated","tracking_number":"GS1Z48810274","status":"in_transit"}'
const signed = createHmac('sha256', secret).update(body).digest('hex')

test('takes a delivery signed with the webhook secret', () => {
  assert.equal(verifySignature(body, signed, secret), true)
})

test('refuses a changed body, another secret or no signature', () => {
  assert.equal(verifySignature(body.replace('in_transit', 'delivered'), signed, secret), false)
  assert.equal(verifySignature(body, signed, `${secret}x`), false)
  assert.equal(verifySignature(body, undefined, secret), false)
})
