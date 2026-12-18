import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ventTimes } from '../src/vents.js'
import { wateringList } from '../src/watering.js'

test('each house has a line with its times', () => {
  assert.deepEqual(ventTimes({ cactus: { opens: '09:00', closes: '16:30' } }), ['cactus  opens 09:00, closes 16:30'])
})

test('a bench gets its litres by its size', () => {
  assert.match(wateringList([{ name: 'Orchids', squareMetres: 5, litresPerMetre: 2.5 }])[0], /^Orchids  12\.5 l$/)
})
