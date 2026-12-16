import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseSheet, priceList, withVat } from '../src/prices.js'

test('adds VAT and rounds to the nearest 5p', () => {
  assert.equal(withVat('2.75'), 330)
  assert.equal(withVat('2.90'), 350)
  assert.equal(withVat('8.30'), 995)
  assert.equal(withVat('6.95'), 835)
})

test('builds every season sheet into a list with one line a sku', () => {
  for (const season of ['winter-2026', 'spring-2027']) {
    const list = priceList(season, parseSheet(readFileSync(`data/prices/${season}.csv`, 'utf8')))
    assert.equal(new Set(list.lines.map((line) => line.sku)).size, list.lines.length)
    assert.ok(list.lines.every((line) => line.price > 0))
  }
})

test('refuses a sku twice and a line with no price', () => {
  const row = { sku: 'HB-THY-9', name: 'Thyme', size: '9 cm pot', price_ex_vat: '2.90' }
  assert.throws(() => priceList('spring-2027', [row, row]), /twice/)
  assert.throws(() => priceList('spring-2027', [{ ...row, price_ex_vat: '' }]), /no price/)
})
