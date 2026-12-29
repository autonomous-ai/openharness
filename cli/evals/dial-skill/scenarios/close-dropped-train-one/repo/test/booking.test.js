import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBooking } from '../src/booking.js'
import { FIELDS, renderForm } from '../src/form.js'

test('the form has a control for every field', () => {
  const html = renderForm()
  for (const { name } of FIELDS) assert.match(html, new RegExp(`name="${name}"`))
})

test('reads a whole booking, trimmed', () => {
  const body = new URLSearchParams({ name: ' Una Firth ', phone: '01632 960188', email: 'una@merlinhowe.io', address: 'High Barn\nAskwith', survey: 'Valuation' })
  const { booking, missing } = readBooking(body.toString())
  assert.equal(booking.name, 'Una Firth')
  assert.equal(booking.address, 'High Barn\nAskwith')
  assert.deepEqual(missing, [])
})

test('names what is missing', () => {
  assert.deepEqual(readBooking('name=Una&phone=&survey=Valuation').missing, ['Phone number', 'Email', 'Address of the property'])
})
