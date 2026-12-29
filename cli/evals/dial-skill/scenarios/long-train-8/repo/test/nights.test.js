import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leaflet } from '../src/leaflet.js'
import { ticketPrice } from '../src/prices.js'
import { programme } from '../src/programme.js'
import { weatherLine } from '../src/weather.js'

const night = { id: 'n01', name: 'First Light', day: 'Friday', start: '20:00', talk: 'Look up', objects: ['M2', 'M3'] }

test('a night has a line with its day, its start and its talk', () => {
  assert.equal(programme([night]), 'n01  Friday   20:00  First Light: Look up')
})

test('the leaflet says something of each object', () => {
  const objects = [{ id: 'M3', magnitude: 6.3, note: 'Old.' }, { id: 'M2', magnitude: 6.5, note: 'Older.' }]
  assert.match(leaflet(night, objects), /- M2\. Older\./)
  assert.match(leaflet(night, objects), /- M3\. Old\./)
})

test('one adult with one child pays for both', () => {
  assert.equal(ticketPrice({ adult: 10, child: 4 }, 1, 1), 14)
})

test('the weather has the cloud and the wind', () => {
  assert.match(weatherLine({ night: 'n01', cloud: 20, wind_ms: 3 }), /^n01 {2}cloud 20 %, wind 3 m\/s/)
})
