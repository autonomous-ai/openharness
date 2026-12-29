import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coneLabel } from '../src/labels.js'
import { readLot } from '../src/lots.js'
import { orderSheet } from '../src/sheet.js'
import { stockList } from '../src/stock.js'

test('the order sheet has the lot, its kilos and its cones', () => {
  assert.match(orderSheet(readLot('27')), /^lot 27  Shetland 2-ply\n60 kg on 48 cones\n/)
})

test('the cone label has the yarn and the lot', () => {
  assert.equal(coneLabel({ lot: '31', yarn: 'Wensleydale' }), 'Wensleydale · lot 31')
})

test('the stock list has a line a yarn', () => {
  assert.deepEqual(stockList('yarn,kg\nWensleydale,26\nMerino lace,9\n'), ['Wensleydale  26 kg', 'Merino lace  9 kg'])
})
