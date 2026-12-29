import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ticket } from '../src/tickets.js'

test('the net weight is gross less tare, in tonnes', () => {
  const text = ticket({ ticket: 1, haulier: 'R. Penhale', product: 'Quarry dust', gross: 18.6, tare: 7.5 })
  assert.match(text, /^Ticket 1$/m)
  assert.match(text, /^Net 11\.10 t$/m)
})
