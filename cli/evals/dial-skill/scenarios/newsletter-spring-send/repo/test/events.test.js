import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { upcoming } from '../src/events.js'

const EVENTS = JSON.parse(readFileSync(new URL('../data/events.json', import.meta.url), 'utf8'))

test('lists events from today on, soonest first', () => {
  assert.deepEqual(upcoming(EVENTS, '2026-12-12').map((event) => event.date), ['2026-12-17', '2027-01-21', '2027-02-04', '2027-03-11'])
})
