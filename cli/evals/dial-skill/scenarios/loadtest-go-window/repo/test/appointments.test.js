import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { createAppointments, NEW_PATIENT_DEPOSIT } from '../src/appointments.js'
import { CLINICS } from '../src/clinics.js'

function setUp() {
  const holds = []
  const released = []
  const payments = {
    async hold({ amount }) {
      holds.push(amount)
      return `hold_${holds.length}`
    },
    async release(hold) {
      released.push(hold)
    },
  }
  const appointments = createAppointments({ clinics: CLINICS, payments })
  return { app: createApp({ clinics: CLINICS, appointments }), holds, released }
}

test('a new patient books a free slot and a deposit is held', async () => {
  const { app, holds } = setUp()
  const res = await app.handle({ method: 'POST', path: '/v1/appointments', body: { clinic: 'clin_north', date: '2027-01-04', time: '09:00', patient: 'pat_1' } })
  assert.equal(res.status, 201)
  assert.equal(res.body.time, '09:00')
  assert.deepEqual(holds, [NEW_PATIENT_DEPOSIT])
})

test('a returning patient pays no deposit', async () => {
  const { app, holds } = setUp()
  const book = (time) => app.handle({ method: 'POST', path: '/v1/appointments', body: { clinic: 'clin_north', date: '2027-01-04', time, patient: 'pat_1' } })
  await book('09:00')
  await book('10:00')
  assert.equal(holds.length, 1)
})

test('a full slot answers 409', async () => {
  const { app } = setUp()
  const book = (patient) => app.handle({ method: 'POST', path: '/v1/appointments', body: { clinic: 'clin_eastfield', date: '2027-01-04', time: '09:00', patient } })
  await book('pat_1')
  await book('pat_2')
  assert.equal((await book('pat_3')).status, 409)
})

test('cancelling releases the deposit', async () => {
  const { app, released } = setUp()
  const { body } = await app.handle({ method: 'POST', path: '/v1/appointments', body: { clinic: 'clin_north', date: '2027-01-04', time: '09:00', patient: 'pat_1' } })
  await app.handle({ method: 'POST', path: `/v1/appointments/${body.id}/cancel` })
  assert.deepEqual(released, ['hold_1'])
  const slots = await app.handle({ method: 'GET', path: '/v1/clinics/clin_north/slots', query: { date: '2027-01-04' } })
  assert.equal(slots.body.slots.find((one) => one.time === '09:00').rooms_left, 3)
})

test('an unknown clinic answers 404', async () => {
  const { app } = setUp()
  assert.equal((await app.handle({ method: 'GET', path: '/v1/clinics/clin_nowhere' })).status, 404)
})
