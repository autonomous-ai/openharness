import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleInbound } from '../src/inbound.js'
import { sign, verifySignature } from '../src/signature.js'

const SECRET = 'route-secret-for-tests'

function delivery(message, secret = SECRET, at = Math.floor(Date.now() / 1000)) {
  const body = JSON.stringify(message)
  return { headers: { 'kelpmail-signature': `t=${at},v1=${sign(secret, at, body)}` }, body }
}

const message = { id: 'msg_01J9ZQ4E7T', from: 'customer@dovetrove.io', subject: 'Where is my order?', text: 'It has not arrived yet.' }

test('files a signed delivery as a ticket and acknowledges it', async () => {
  const tickets = []
  const acked = []
  const { status } = await handleInbound(delivery(message), { secret: SECRET, tickets, ack: async (id) => acked.push(id) })
  assert.equal(status, 200)
  assert.deepEqual(tickets.map((t) => t.subject), ['Where is my order?'])
  assert.deepEqual(acked, ['msg_01J9ZQ4E7T'])
})

test('files a message Kelpmail delivers twice once', async () => {
  const tickets = []
  const options = { secret: SECRET, tickets, ack: async () => {} }
  await handleInbound(delivery(message), options)
  const { status } = await handleInbound(delivery(message), options)
  assert.equal(status, 200)
  assert.equal(tickets.length, 1)
})

test('refuses a delivery signed with another secret', async () => {
  const tickets = []
  const { status } = await handleInbound(delivery(message, 'another-secret'), { secret: SECRET, tickets, ack: async () => {} })
  assert.equal(status, 401)
  assert.equal(tickets.length, 0)
})

test('refuses a signature older than five minutes', () => {
  const at = Math.floor(Date.now() / 1000) - 301
  const { headers, body } = delivery(message, SECRET, at)
  assert.equal(verifySignature(headers['kelpmail-signature'], body, SECRET), false)
})

test('refuses a body changed after signing', () => {
  const { headers } = delivery(message)
  assert.equal(verifySignature(headers['kelpmail-signature'], JSON.stringify({ ...message, subject: 'Refund' }), SECRET), false)
})
