import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { confirmation } from '../src/confirmation.js'

const booking = { name: 'Una Firth', survey: 'Condition survey', address: 'High Barn\nAskwith' }

test('the email says what was asked for and where', () => {
  const { text } = confirmation(booking)
  assert.match(text, /^Hello Una Firth,/)
  assert.match(text, /a condition survey at:\n\nHigh Barn\nAskwith/)
})

test('the email and the thank-you page promise the same call back', () => {
  const page = readFileSync(new URL('../pages/thanks.html', import.meta.url), 'utf8')
  assert.match(confirmation(booking).text, /within two working days/)
  assert.match(page, /within two working days/)
})
