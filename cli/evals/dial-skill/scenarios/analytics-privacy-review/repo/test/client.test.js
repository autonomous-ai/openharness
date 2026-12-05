import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAnalytics } from '../src/analytics/client.js'
import { recorder } from './helpers.js'

test('events tracked before init are sent once it starts', () => {
  const { sent, send } = recorder()
  const analytics = createAnalytics({ config: { project: 'p', autocapture: {} }, send })
  analytics.track('a')
  assert.equal(sent.length, 0)
  analytics.init()
  assert.deepEqual(sent.map((one) => one.event), ['a'])
})

test('an opted-out visitor sends nothing', () => {
  const { sent, send } = recorder()
  const analytics = createAnalytics({ config: { project: 'p', optOut: true, autocapture: {} }, send })
  analytics.init()
  analytics.track('a')
  assert.equal(sent.length, 0)
})
