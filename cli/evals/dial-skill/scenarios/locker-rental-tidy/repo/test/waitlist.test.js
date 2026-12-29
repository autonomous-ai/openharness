'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { nextOffer } = require('../src/waitlist')

const waiting = [
  { name: 'Priya Raman', site: 'station-yard', joined_at: '2026-09-14T08:20:00Z' },
  { name: 'Callum Rees', site: 'any', joined_at: '2026-10-02T17:45:00Z' },
  { name: 'Hana Sato', site: 'market-hall', joined_at: '2026-10-19T12:05:00Z' },
  { name: 'Dev Okonjo', site: 'station-yard', joined_at: '2026-11-21T07:58:00Z' },
]

test('offers a Station Yard locker to whoever has waited longest for it', () => {
  assert.equal(nextOffer(waiting, 'station-yard').name, 'Priya Raman')
})

test('counts someone waiting for either hub', () => {
  assert.equal(nextOffer(waiting, 'market-hall').name, 'Callum Rees')
})

test('offers nobody when nobody waits', () => {
  assert.equal(nextOffer([], 'market-hall'), null)
})
