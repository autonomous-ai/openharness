import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quote } from '../src/quote.js'

const job = { address: '1 Long Row', panels: 10, panelWatts: 400, inverterKw: 5, sunHours: 700, equipment: 4000, labour: 1200, scaffolding: 600 }

test('the total has every part in it', () => {
  assert.match(quote(job), /^Total: £5,800$/m)
})

test('the yearly output is the panels by the hours of sun', () => {
  assert.match(quote(job), /^Yearly output: 2,800 kWh$/m)
})
