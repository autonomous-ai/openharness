import assert from 'node:assert/strict'
import { test } from 'node:test'
import { render } from '../src/messages.js'

test('fills in the patient, the therapist and the time', () => {
  const text = render('day_before', { first_name: 'Morag', therapist: 'Dev', time: '09:00' })
  assert.match(text, /^Hello Morag, /)
  assert.match(text, /with Dev tomorrow at 09:00\./)
})

test('refuses a kind it has no text for', () => {
  assert.throws(() => render('week_before', {}), /no reminder text for week_before/)
})
