'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { freeSlots } = require('../src/slots.js')

const CLINICIANS = [{ name: 'Nell Garvock', role: 'hygienist', days: ['Mon'], slots: ['08:30', '09:15'] }]

test('lists a clinician on their days alone', () => {
  // 14 December 2026 is a Monday.
  const free = freeSlots(CLINICIANS, new Date(2026, 11, 14), 7)
  assert.deepStrictEqual(free.map((s) => `${s.date} ${s.time}`), ['2026-12-14 08:30', '2026-12-14 09:15'])
})

test('leaves out a booked slot', () => {
  const free = freeSlots(CLINICIANS, new Date(2026, 11, 14), 1, new Set(['Nell Garvock 2026-12-14 08:30']))
  assert.deepStrictEqual(free.map((s) => s.time), ['09:15'])
})
