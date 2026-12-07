const test = require('node:test')
const assert = require('node:assert/strict')
const { signUp } = require('../src/shifts')

test('signs a volunteer up to a shift with room', () => {
  const shift = { id: 'wh-sat-am', capacity: 2, volunteers: [{ id: 'v1' }] }
  assert.deepEqual(signUp(shift, { id: 'v2' }), { ok: true })
  assert.equal(shift.volunteers.length, 2)
})

test('turns a volunteer away from a full shift', () => {
  const shift = { id: 'wh-sat-am', capacity: 2, volunteers: [{ id: 'v1' }, { id: 'v2' }] }
  assert.deepEqual(signUp(shift, { id: 'v3' }), { ok: false, reason: 'shift is full' })
  assert.equal(shift.volunteers.length, 2)
})

test('signs no one up twice', () => {
  const shift = { id: 'popup-tue', capacity: 4, volunteers: [{ id: 'v1' }] }
  assert.deepEqual(signUp(shift, { id: 'v1' }), { ok: false, reason: 'already signed up' })
})
