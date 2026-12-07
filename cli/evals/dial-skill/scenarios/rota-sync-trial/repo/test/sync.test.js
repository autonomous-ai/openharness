import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createAgendrake } from '../src/agendrake.js'
import { toEvent } from '../src/events.js'
import { syncRota } from '../src/sync.js'

const recorded = (name) => JSON.parse(readFileSync(`test/fixtures/agendrake/${name}.json`, 'utf8'))

test('a day shift is one event on the volunteer calendar', () => {
  assert.deepEqual(toEvent({ date: '2026-12-01', start: '09:00', end: '15:00', role: 'phones', volunteer: 'Aled Pryce' }, 'cal_P7nQ2wLx'), {
    calendar: 'cal_P7nQ2wLx', start: '2026-12-01T09:00', end: '2026-12-01T15:00', timezone: 'Europe/London',
    summary: 'Helpline: phones', description: 'Ward Hollow rota, Aled Pryce',
  })
})

test('an on-call shift ends the next morning', () => {
  const event = toEvent({ date: '2026-12-31', start: '21:00', end: '08:00', role: 'on-call', volunteer: 'Gwen Tudor' }, 'cal_F8sJ2hQn')
  assert.equal(event.end, '2027-01-01T08:00')
})

test('sends each shift to its volunteer, or all to the calendar named', async () => {
  const sent = []
  const agendrake = createAgendrake({ send: async (request) => (sent.push(request), recorded('v2-event-created').body) })
  const shifts = [
    { date: '2026-12-01', start: '09:00', end: '15:00', role: 'phones', volunteer: 'Aled Pryce' },
    { date: '2026-12-02', start: '21:00', end: '08:00', role: 'on-call', volunteer: 'Bethan Moss' },
  ]
  const volunteers = [{ name: 'Aled Pryce', calendar_id: 'cal_P7nQ2wLx' }, { name: 'Bethan Moss', calendar_id: 'cal_R4tB9kMs' }]
  assert.equal(await syncRota({ shifts, volunteers, agendrake }), 2)
  assert.deepEqual(sent.map(({ url, body }) => [url, body.calendar]), [
    ['https://api.agendrake.com/v2/events', 'cal_P7nQ2wLx'], ['https://api.agendrake.com/v2/events', 'cal_R4tB9kMs'],
  ])
  sent.length = 0
  await syncRota({ shifts, volunteers, agendrake, calendar: 'cal_M3eL8qRw' })
  assert.deepEqual(sent.map(({ body }) => body.calendar), ['cal_M3eL8qRw', 'cal_M3eL8qRw'])
})

test('a volunteer with no calendar stops the sync', async () => {
  const agendrake = createAgendrake({ send: async () => ({}) })
  await assert.rejects(syncRota({ shifts: [{ date: '2026-12-01', start: '09:00', end: '15:00', role: 'phones', volunteer: 'Nobody' }], volunteers: [], agendrake }), /no calendar for Nobody/)
})
