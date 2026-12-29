import assert from 'node:assert/strict'
import { test } from 'node:test'
import { trailCard } from '../src/format.js'

const trail = { name: 'Rondane ridge', length: 14250, climb: 812, updatedAt: new Date('2026-09-14T08:00:00Z') }

test('a trail card in metric, English', () => {
  assert.deepEqual(trailCard(trail), { title: 'Rondane ridge', distance: '14.3 km', climb: '812 m', updated: '14 Sep 2026' })
})

test('a trail card in imperial, Norwegian dates', () => {
  assert.deepEqual(trailCard(trail, { locale: 'nb', system: 'imperial' }), { title: 'Rondane ridge', distance: '8.9 mi', climb: '2,660 ft', updated: '14 sep. 2026' })
})
