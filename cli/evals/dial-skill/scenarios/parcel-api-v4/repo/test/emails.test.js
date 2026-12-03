import assert from 'node:assert/strict'
import { test } from 'node:test'
import { delayedEmail } from '../src/emails/delayed.js'
import { shippedEmail } from '../src/emails/shipped.js'
import { buyLabel } from '../src/shipping/labels.js'
import { refreshTracking } from '../src/shipping/tracking.js'
import { paidOrder, shippedOrder, shopWith } from './helpers.js'

test('the shipped email gives the tracking number, its page and the date', () => {
  const { subject, text } = shippedEmail(shippedOrder())
  assert.equal(subject, 'Your Teasel Cove order TC-2041 is on its way')
  assert.match(text, /It should arrive on Tuesday 8 December\./)
  assert.match(text, /Tracking number: PB4185509214/)
  assert.match(text, /https:\/\/track\.parcelbrae\.com\/PB4185509214/)
})

test('the shipped email for a new label waits for the date', async () => {
  const order = await buyLabel(shopWith([paidOrder()]), 'TC-2050')
  const { text } = shippedEmail(order)
  assert.match(text, /We will send its delivery date once the carrier has it\./)
  assert.match(text, /Tracking number: PB4185520937/)
})

test("the delayed email gives Parcelbrae's new date", async () => {
  const { order } = await refreshTracking(shopWith([shippedOrder()]), 'TC-2041')
  const { text } = delayedEmail(order)
  assert.match(text, /on Wednesday 9 December\./)
  assert.match(text, /Tracking number PB4185509214: https:\/\/track\.parcelbrae\.com\/PB4185509214/)
})
