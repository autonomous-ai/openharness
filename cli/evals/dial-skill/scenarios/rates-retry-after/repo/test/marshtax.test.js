import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMarshtaxClient, MarshtaxError } from '../src/marshtax.js'
import { replay } from './helpers.js'

const apiKey = 'unit-test-key'

test('looks up the combined rate for a postal code', async () => {
  const { fetch, requests } = replay('rate-94110')
  const client = createMarshtaxClient({ apiKey, fetch })

  const rate = await client.lookupRate({ postalCode: '94110', country: 'US' })

  assert.equal(rate.combinedRate, 0.08625)
  assert.equal(rate.jurisdictions.length, 4)
  assert.equal(requests[0].url, 'https://api.marshtax.io/v1/rates?postal_code=94110&country=US')
  assert.equal(requests[0].headers.authorization, `Bearer ${apiKey}`)
})

test('throws a MarshtaxError for a rejected key', async () => {
  const { fetch } = replay('unauthorized')
  const client = createMarshtaxClient({ apiKey, fetch })

  await assert.rejects(client.lookupRate({ postalCode: '94110' }), (error) => {
    assert.ok(error instanceof MarshtaxError)
    assert.equal(error.status, 401)
    assert.equal(error.type, 'authentication_failed')
    return true
  })
})

test('a 429 carries the seconds Marshtax asks us to wait', async () => {
  const { fetch, requests } = replay('rate-limited')
  const client = createMarshtaxClient({ apiKey, fetch })

  await assert.rejects(client.lookupRate({ postalCode: '94110' }), (error) => {
    assert.equal(error.status, 429)
    assert.equal(error.type, 'rate_limited')
    assert.equal(error.retryAfter, 2)
    return true
  })
  assert.equal(requests.length, 1)
})

test('needs an API key', () => {
  assert.throws(() => createMarshtaxClient({ apiKey: '' }), /MARSHTAX_API_KEY is not set/)
})
