import test from 'node:test'
import assert from 'node:assert/strict'
import { parseFeed } from '../src/importSkus.js'

const HEADER = 'sku,name,price,stock'

test('reads a product row, price in pence', () => {
  const { rows } = parseFeed(`${HEADER}\nNDL-BAM-4,Bamboo needles 4mm,4.50,32`)
  assert.deepEqual(rows, [{ sku: 'NDL-BAM-4', name: 'Bamboo needles 4mm', pricePence: 450, stock: 32 }])
})

test('keeps a comma inside a quoted name', () => {
  const { rows } = parseFeed(`${HEADER}\nBTN-WD-12,"Wooden buttons, 12mm",3.10,45`)
  assert.equal(rows[0].name, 'Wooden buttons, 12mm')
})

test('skips a name the label printer cannot print', () => {
  const { rows, skipped } = parseFeed(`${HEADER}\nHOOK-LG,Crochet hook {large},2.50,4`)
  assert.deepEqual(rows, [])
  assert.deepEqual(skipped, ['HOOK-LG'])
})

// Added by the import agent on 2 December: see handover/2026-12-02-sku-import.md.
test('keeps a product whose name has an ampersand', () => {
  const { rows, skipped } = parseFeed(`${HEADER}\nTHR-CTN-SET,Cotton & linen thread set,11.40,9`)
  assert.deepEqual(skipped, [])
  assert.equal(rows[0].name, 'Cotton & linen thread set')
})
