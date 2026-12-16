import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jobFor, settingsOf } from '../src/queues.js'

test("gives a queue the default retries and wait, beside its own settings", () => {
  assert.deepEqual(settingsOf('manifest-sync'), { timeoutSeconds: 60, retries: 5, backoffSeconds: 30 })
})

test('refuses a queue that is not listed', () => {
  assert.throws(() => settingsOf('postcards'), /No queue called postcards/)
})

test('sends the retries with the job', () => {
  assert.deepEqual(jobFor('ticket-emails', { bookingId: 'BK-1' }).body, { payload: { bookingId: 'BK-1' }, retries: 5, backoffSeconds: 30 })
})
