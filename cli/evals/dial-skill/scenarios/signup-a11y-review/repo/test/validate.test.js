import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signupErrors } from '../site/js/validate.js'

test('a complete sign-up has no errors', () => {
  assert.deepEqual(signupErrors({ name: 'Ailsa Murray', email: 'ailsa@gannetreef.io', phone: '+44 7700 900123', password: 'tide-and-wind' }), {})
})

test('each missing or malformed field gets its message', () => {
  assert.deepEqual(Object.keys(signupErrors({ name: ' ', email: 'ailsa', phone: 'call me', password: 'short' })), ['name', 'email', 'phone', 'password'])
})

test('the phone number is optional', () => {
  assert.equal(signupErrors({ name: 'A', email: 'a@gannetreef.io', password: '0123456789' }).phone, undefined)
})
