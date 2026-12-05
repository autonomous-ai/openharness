import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appWith, sandbox } from './helpers.js'

test('shows every transaction on the account, from both pages, newest first', async () => {
  const page = await appWith().handle({ method: 'GET', path: '/accounts/hl-current/transactions' })
  assert.equal(page.status, 200)
  assert.equal(page.body.match(/<tr class=/g).length, 12)
  assert.ok(page.body.indexOf('Fenwick Dairy') < page.body.indexOf('Packwell Boxes'))
})

test("writes dates and money as the account's locale does, and marks pending ones", async () => {
  const { body } = await appWith().handle({ method: 'GET', path: '/accounts/hl-current/transactions' })
  assert.match(body, /<tr class="booked out"><td>27 Nov 2026<\/td><td>Wholesale flour, invoice MG-20817<\/td><td class="amount">-£425\.00<\/td><\/tr>/)
  assert.match(body, /<tr class="pending in"><td>Pending<\/td><td>Card takings, Tillroll settlement<\/td><td class="amount">£237\.10<\/td><\/tr>/)
})

test('answers 502 when Purseloam refuses, naming its code', async () => {
  const reply = await appWith(sandbox({ status: 403, error: 'consent-expired.json' })).handle({ method: 'GET', path: '/accounts/hl-current/transactions' })
  assert.deepEqual(reply, { status: 502, body: { error: 'Purseloam answered 403 consent_expired' } })
})

test('answers 404 for an account it does not have', async () => {
  assert.equal((await appWith().handle({ method: 'GET', path: '/accounts/xx-none/transactions' })).status, 404)
})
