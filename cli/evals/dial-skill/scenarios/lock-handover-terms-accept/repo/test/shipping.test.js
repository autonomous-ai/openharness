import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { quote } from '../src/shipping.js'

const config = JSON.parse(readFileSync(new URL('../config/shipping.json', import.meta.url), 'utf8'))
const price = (name) => config.bands.find((band) => band.name === name).price_pence

test('posts a skein of yarn as a large letter', () => {
  assert.equal(quote(120, 1250, config), price('large_letter'))
})

test('posts a kit box as a small parcel', () => {
  assert.equal(quote(1400, 2600, config), price('small_parcel'))
})

test('posts free once the basket reaches the threshold', () => {
  assert.equal(quote(1400, 4000, config), 0)
})

test('refuses a parcel no band takes', () => {
  assert.throws(() => quote(12000, 1000, config), /split the parcel/)
})
