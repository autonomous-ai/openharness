import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calendar, moorings, tideMonths, tides } from '../src/data.js'
import { eventFaults, mooringFaults, tideFaults } from '../src/shapes.js'

test('every mooring record has its fields', () => {
  for (const record of moorings()) assert.deepEqual(mooringFaults(record), [], record.buoy)
})

test('every calendar event has a date, a title and a known kind', () => {
  for (const event of calendar()) assert.deepEqual(eventFaults(event), [], event.title)
})

test('every tide table covers its month', () => {
  for (const month of tideMonths()) assert.deepEqual(tideFaults(tides(month), month), [], month)
})
