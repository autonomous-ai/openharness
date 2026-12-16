import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { line, parse } from '../src/csv.js'
import { exportRow, pounds } from '../src/invoices.js'

test('quotes a field with a comma or a quote', () => {
  assert.equal(line(['a', 'The Old Rectory, Harlow Green', 'say "oak"']), 'a,"The Old Rectory, Harlow Green","say ""oak"""')
})

test('reads back what it writes', () => {
  const values = ['JL-2025-001', 'The Old Rectory, Harlow Green', 'say "oak"', '']
  assert.deepEqual(parse(line(values)), values)
})

test('gives amounts in pounds', () => {
  assert.equal(pounds(793750), '7937.50')
  assert.deepEqual(exportRow({ number: 'JL-1', issued: '2025-01-03', customer: 'R. Quayle', description: 'Front door', net: 100000, vat: 20000, gross: 120000 }),
    ['JL-1', '2025-01-03', 'R. Quayle', 'Front door', '1000.00', '200.00', '1200.00'])
})

test('exports every invoice of a year it has written', () => {
  for (const year of ['2024', '2025']) {
    const { data } = JSON.parse(readFileSync(new URL(`../data/ledgerhaugh/invoices-${year}.json`, import.meta.url), 'utf8'))
    const rows = readFileSync(new URL(`../exports/${year}.csv`, import.meta.url), 'utf8').trim().split('\n').slice(1).map(parse)
    assert.deepEqual(rows.map((row) => row[0]), data.map((invoice) => invoice.number), year)
  }
})
